import { modelVersionRowId, predictionFeatures } from "./prediction-features";
import { engineSettings } from "@/lib/learning/engine-settings";
import "server-only";

import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import {
  marketEvents,
  marketListings,
  marketPriceSnapshots,
  modelVersions,
  normalizedMarkets,
  predictions,
  sourceHealth,
  sourceProjections,
} from "@/db/schema";
import { ensureSourceLearningSchema } from "@/lib/model/source-learning";
import { getWeeklyProjectionStatSnapshots } from "@/lib/model/external-projections";
import { normalizeLearningPlayer } from "@/lib/model/source-weighting";
import type { MarketsPayload } from "./service";
import {
  captureId,
  captureIntervalMs,
  predictionIntervalMs,
  shouldRecordPrediction,
  shouldSnapshot,
} from "./capture";
import { historyEnabled } from "./collect-policy";
import { databaseOverBudget, latestPredictions, latestQuotes } from "./history-store";

function stableId(prefix: string, value: string) {
  const hex = createHash("sha256").update(value).digest("hex");
  return `${prefix}_${hex.slice(0, 24)}`;
}

function listingIdFor(opportunity: MarketsPayload["opportunities"][number]) {
  return stableId(
    "listing",
    `${opportunity.platform}:${opportunity.platformMarketId}:${opportunity.platformOutcomeId ?? "yes"}`,
  );
}

// History is pregame only. Null means the game has started.
function intervalFor(
  opportunity: MarketsPayload["opportunities"][number],
  now: Date,
  rule: typeof captureIntervalMs = captureIntervalMs,
) {
  if (opportunity.isLive || !opportunity.canonical || opportunity.status !== "open") return null;
  return rule(opportunity.kickoffAt ? new Date(opportunity.kickoffAt) : null, now);
}

async function forEachChunk<T>(
  rows: T[],
  size: number,
  worker: (chunk: T[]) => Promise<void>,
) {
  for (let index = 0; index < rows.length; index += size) {
    await worker(rows.slice(index, index + size));
  }
}

const WRITE_CHUNK_SIZE = 50;
const RECENT_ROW_LIMIT = 10_000;
const LISTING_MAX_AGE_MS = 60 * 60_000;
const projectionValueById = new Map<string, number | null>();
const loadedProjectionWindows = new Set<string>();
const eventSignatureById = new Map<string, string>();
const normalizedSignatureById = new Map<string, string>();
const listingStateById = new Map<
  string,
  { signature: string; status: string; writtenAt: number }
>();

function stateSignature(parts: unknown[]) {
  return JSON.stringify(parts);
}

export async function persistMarkets(payload: MarketsPayload, options: { snapshotOnly?: boolean } = {}) {
  const db = getDb();
  const now = new Date();
  let listingsStored = 0;
  let snapshotsStored = 0;
  let predictionsStored = 0;
  let sourceProjectionsStored = 0;

  const startMemory = process.memoryUsage();
  console.info(
    "[market-memory]",
    JSON.stringify({
      stage: "persist-start",
      heapUsedMb: Math.round(startMemory.heapUsed / 1024 / 1024),
      rssMb: Math.round(startMemory.rss / 1024 / 1024),
      opportunities: payload.opportunities.length,
    }),
  );

  // Prediction indexes belong to the database schema, not the write path.
  // Avoid executing CREATE INDEX on every cold serverless worker.

  // Checked before writing: an over-budget database keeps its current prices
  // and source rows but stops accumulating history.
  const historySkipped = (await databaseOverBudget()) ? "database_over_budget" : null;
  if (historySkipped) console.error("[market-history] skipped:", historySkipped);
  const previousQuotes = historySkipped
    ? new Map()
    : await latestQuotes(payload.opportunities.map(listingIdFor), now);
  const previousPredictions = historySkipped
    ? new Map()
    : await latestPredictions(
        payload.opportunities.flatMap((opportunity) =>
          opportunity.canonical ? [stableId("market", opportunity.canonical.key)] : []),
        now,
      );

  // Each engine version gets its own row, so a stored prediction names the
  // version that produced it. Rows written before v20 all point at the older
  // shared row; their features.modelVersion, where present, is the true version.
  const engineVersions = [...new Set(payload.opportunities.map((opportunity) => opportunity.model.version))];
  const engine = engineSettings();
  if (engineVersions.length) await db
    .insert(modelVersions)
    .values(engineVersions.map((version) => ({
      id: modelVersionRowId(version),
      name: "Huddlemark hybrid player prop model",
      version,
      family: "player_props",
      coefficients: {
        consensusWeightEarly: 1,
        // Read from the active learning registry, so the row describes the engine that ran.
        statisticalWeightAtFourGames: engine.historyBlend ? 0.30 : 0,
        statisticalWeightMax: engine.historyBlend ? 0.55 : 0,
        additiveGameContext: engine.additiveGameContext ? 1 : 0,
        selfCalibration: engine.selfCalibration ? 1 : 0,
        onlineCalibrationMinBucketSamples: 20,
        sourceLearningMinSamples: 20,
        sourceLearningMaxWeight: 0.75,
        activeProjectionSources: 8,
        moneylineInjuryScenarioCapPoints: 12,
        moneylineInjuryReliabilityPenaltyMax: 0.18,
        moneylineScoringPriorWeight: 0.5,
        moneylineRecordPriorWeight: 0.15,
        moneylineEspnPriorWeight: 0.35,
      },
      calibrationNotes:
        "Independent projection ensemble with stat-specific source weights learned from settled player outcomes, plus game/weather context. Pregame moneylines apply role-aware roster-availability scenarios, with established QB1 replacement value and offensive-usage importance separated from backup and rotational-player risk, and learn bounded future-week source weights from frozen Brier grades. ESPN remains raw and betting prices never enter model probability.",
      active: true,
    })))
    .onConflictDoNothing({ target: modelVersions.id });

  const projectionSnapshots = new Map<
    string,
    {
      id: string;
      season: number;
      week: number;
      playerName: string;
      playerKey: string;
      statistic: string;
      source: string;
      projectedValue: number;
      capturedAt: Date;
      latestProjectedValue: number;
      latestCapturedAt: Date;
      observationCount: number;
    }
  >();

  for (const opportunity of payload.opportunities) {
    const components = opportunity.model.components;
    const season = components?.projectionSeason;
    const week = components?.projectionWeek;
    if (
      !opportunity.canonical ||
      opportunity.isLive ||
      !season ||
      !week ||
      !components?.projectionSources?.length
    ) {
      continue;
    }

    const playerName = opportunity.canonical.subject;
    const playerKey = normalizeLearningPlayer(playerName);
    if (!playerKey) continue;
    const statistic = opportunity.canonical.family;

    for (const point of components.projectionSources) {
      const id = stableId(
        "source_projection",
        `${season}:${week}:${playerKey}:${statistic}:${point.source}`,
      );
      projectionSnapshots.set(id, {
        id,
        season,
        week,
        playerName,
        playerKey,
        statistic,
        source: point.source,
        projectedValue: point.value,
        capturedAt: now,
        latestProjectedValue: point.value,
        latestCapturedAt: now,
        observationCount: 1,
      });
    }
  }

  const projectionWindows = new Map<string, { season: number; week: number }>();
  for (const opportunity of payload.opportunities) {
    const season = opportunity.model.components?.projectionSeason;
    const week = opportunity.model.components?.projectionWeek;
    if (!season || !week || opportunity.isLive) continue;
    projectionWindows.set(`${season}:${week}`, { season, week });
  }

  const activePregamePlayerKeys = new Set(
    payload.opportunities.flatMap((opportunity) => {
      if (opportunity.isLive || !opportunity.canonical?.subject) return [];
      const key = normalizeLearningPlayer(opportunity.canonical.subject);
      return key ? [key] : [];
    }),
  );

  for (const { season, week } of options.snapshotOnly ? [] : projectionWindows.values()) {
    const sourceStatLines = await getWeeklyProjectionStatSnapshots(season, week);
    for (const point of sourceStatLines) {
      // A weekly projection page can keep already-finished Sunday players
      // visible. After an outage, treating those rows as newly captured
      // pregame evidence would create hindsight contamination. Only capture
      // broad source rows for players who still have a current pregame market.
      if (!activePregamePlayerKeys.has(point.playerKey)) continue;
      const id = stableId(
        "source_projection",
        `${season}:${week}:${point.playerKey}:${point.statistic}:${point.source}`,
      );
      projectionSnapshots.set(id, {
        id,
        season,
        week,
        playerName: point.playerName,
        playerKey: point.playerKey,
        statistic: point.statistic,
        source: point.source,
        projectedValue: point.value,
        capturedAt: now,
        latestProjectedValue: point.value,
        latestCapturedAt: now,
        observationCount: 1,
      });
    }
  }

  const projectionRows = [...projectionSnapshots.values()];
  if (projectionRows.length) {
    await ensureSourceLearningSchema();
  }

  // Load each season/week projection window once per process. After that,
  // compare against memory so unchanged source projections cost zero DB reads
  // and zero DB writes.
  for (const { season, week } of projectionWindows.values()) {
    const windowKey = `${season}:${week}`;
    if (loadedProjectionWindows.has(windowKey)) continue;
    const existing = await db
      .select({
        id: sourceProjections.id,
        latestProjectedValue: sourceProjections.latestProjectedValue,
      })
      .from(sourceProjections)
      .where(
        and(
          eq(sourceProjections.season, season),
          eq(sourceProjections.week, week),
        ),
      )
      .limit(RECENT_ROW_LIMIT);
    for (const row of existing) {
      projectionValueById.set(row.id, row.latestProjectedValue);
    }
    loadedProjectionWindows.add(windowKey);
  }

  const projectionRowsToUpsert = [];
  for (const row of projectionRows) {
    const existingValue = projectionValueById.get(row.id);
    if (
      existingValue === undefined ||
      existingValue === null ||
      Math.abs(existingValue - row.latestProjectedValue) >= 0.001
    ) {
      projectionRowsToUpsert.push(row);
    }
  }

  await forEachChunk(projectionRowsToUpsert, 100, async (chunk) => {
    await db
      .insert(sourceProjections)
      .values(chunk)
      .onConflictDoUpdate({
        target: sourceProjections.id,
        set: {
          latestProjectedValue: sql`excluded.latest_projected_value`,
          latestCapturedAt: sql`excluded.latest_captured_at`,
          observationCount: sql`${sourceProjections.observationCount} + 1`,
          updatedAt: now,
        },
      });
    for (const row of chunk) {
      projectionValueById.set(row.id, row.latestProjectedValue);
    }
  });

  // Unchanged projection rows are intentionally not touched. Updating thousands
  // of identical rows every five minutes was consuming the Turso write quota
  // without adding information.
  sourceProjectionsStored = projectionRowsToUpsert.length;

  for (const provider of payload.providers) {
    await db
      .insert(sourceHealth)
      .values({
        provider: provider.provider,
        status: provider.error ? "unavailable" : "healthy",
        lastSuccessAt: provider.error ? null : now,
        lastFailureAt: provider.error ? now : null,
        lastError: provider.error,
      })
      .onConflictDoUpdate({
        target: sourceHealth.provider,
        set: {
          status: provider.error ? "unavailable" : "healthy",
          ...(provider.error
            ? { lastFailureAt: now, lastError: provider.error }
            : { lastSuccessAt: now, lastError: null }),
        },
      });
  }

  for (let start = 0; start < payload.opportunities.length; start += WRITE_CHUNK_SIZE) {
    const opportunities = payload.opportunities.slice(
      start,
      start + WRITE_CHUNK_SIZE,
    );

    const eventRows = new Map<
      string,
      {
        id: string;
        title: string;
        startsAt: Date | null;
        status: string;
      }
    >();
    const normalizedRows = [];
    const listingRows = [];
    const prepared = [];

    for (const opportunity of opportunities) {
      const eventId = stableId(
        "event",
        `${opportunity.eventTitle}:${opportunity.canonical?.settlementDate ?? opportunity.closesAt ?? "unknown"}`,
      );
      eventRows.set(eventId, {
        id: eventId,
        title: opportunity.eventTitle,
        startsAt: opportunity.closesAt ? new Date(opportunity.closesAt) : null,
        status: opportunity.status,
      });

      const normalizedId = opportunity.canonical
        ? stableId("market", opportunity.canonical.key)
        : null;
      if (opportunity.canonical && normalizedId) {
        normalizedRows.push({
          id: normalizedId,
          eventId,
          family: opportunity.canonical.family,
          statistic: opportunity.canonical.statistic,
          direction: opportunity.canonical.direction,
          threshold: opportunity.canonical.threshold,
          outcomeLabel: opportunity.outcomeLabel,
          resolutionKey: opportunity.canonical.key,
          settlementAt: opportunity.closesAt
            ? new Date(opportunity.closesAt)
            : null,
        });
      }

      const listingId = listingIdFor(opportunity);
      listingRows.push({
        id: listingId,
        normalizedMarketId: normalizedId,
        platform: opportunity.platform,
        platformMarketId: opportunity.platformMarketId,
        platformOutcomeId: opportunity.platformOutcomeId,
        eventTitle: opportunity.eventTitle,
        marketTitle: opportunity.marketTitle,
        outcomeLabel: opportunity.outcomeLabel,
        resolutionRules: opportunity.resolutionRules,
        status: opportunity.status,
        isLive: opportunity.isLive,
        yesBidBps: opportunity.yesBidBps,
        yesAskBps: opportunity.yesAskBps,
        noBidBps: opportunity.noBidBps,
        noAskBps: opportunity.noAskBps,
        lastPriceBps: opportunity.lastPriceBps,
        liquidityCents: opportunity.liquidityCents,
        volumeCents: opportunity.volumeCents,
        closesAt: opportunity.closesAt
          ? new Date(opportunity.closesAt)
          : null,
        sourceUpdatedAt: new Date(opportunity.updatedAt),
        fetchedAt: now,
      });
      prepared.push({ opportunity, normalizedId, listingId });
    }

    const events = [...eventRows.values()];
    const eventsToWrite = events.filter((row) => {
      const signature = stateSignature([
        row.title,
        row.startsAt?.toISOString() ?? null,
        row.status,
      ]);
      return eventSignatureById.get(row.id) !== signature;
    });
    if (eventsToWrite.length) {
      await db
        .insert(marketEvents)
        .values(eventsToWrite)
        .onConflictDoUpdate({
          target: marketEvents.id,
          setWhere: sql`(${marketEvents.title}, ${marketEvents.startsAt}, ${marketEvents.status}) is distinct from (excluded.title, excluded.starts_at, excluded.status)`,
          set: {
            title: sql`excluded.title`,
            startsAt: sql`excluded.starts_at`,
            status: sql`excluded.status`,
            updatedAt: now,
          },
        });
      for (const row of eventsToWrite) {
        eventSignatureById.set(
          row.id,
          stateSignature([
            row.title,
            row.startsAt?.toISOString() ?? null,
            row.status,
          ]),
        );
      }
    }

    const normalizedRowsToWrite = normalizedRows.filter((row) => {
      const signature = stateSignature([
        row.eventId,
        row.family,
        row.statistic,
        row.direction,
        row.threshold,
        row.outcomeLabel,
        row.settlementAt?.toISOString() ?? null,
      ]);
      return normalizedSignatureById.get(row.id) !== signature;
    });
    if (normalizedRowsToWrite.length) {
      await db
        .insert(normalizedMarkets)
        .values(normalizedRowsToWrite)
        .onConflictDoUpdate({
          target: normalizedMarkets.id,
          setWhere: sql`(${normalizedMarkets.eventId}, ${normalizedMarkets.threshold}, ${normalizedMarkets.outcomeLabel}, ${normalizedMarkets.settlementAt}) is distinct from (excluded.event_id, excluded.threshold, excluded.outcome_label, excluded.settlement_at)`,
          set: {
            eventId: sql`excluded.event_id`,
            family: sql`excluded.family`,
            statistic: sql`excluded.statistic`,
            direction: sql`excluded.direction`,
            threshold: sql`excluded.threshold`,
            outcomeLabel: sql`excluded.outcome_label`,
            settlementAt: sql`excluded.settlement_at`,
            updatedAt: now,
          },
        });
      for (const row of normalizedRowsToWrite) {
        normalizedSignatureById.set(
          row.id,
          stateSignature([
            row.eventId,
            row.family,
            row.statistic,
            row.direction,
            row.threshold,
            row.outcomeLabel,
            row.settlementAt?.toISOString() ?? null,
          ]),
        );
      }
    }

    const listingRowsToWrite = listingRows.filter((row) => {
      const signature = stateSignature([
        row.normalizedMarketId,
        row.eventTitle,
        row.marketTitle,
        row.outcomeLabel,
        row.resolutionRules,
        row.status,
        row.isLive,
        row.yesBidBps,
        row.yesAskBps,
        row.noBidBps,
        row.noAskBps,
        row.lastPriceBps,
        row.liquidityCents,
        row.volumeCents,
        row.closesAt?.toISOString() ?? null,
      ]);
      const previous = listingStateById.get(row.id);
      if (!previous) return true;
      if (previous.status !== row.status) return true;
      return (
        previous.signature !== signature &&
        now.getTime() - previous.writtenAt >= LISTING_MAX_AGE_MS
      );
    });
    if (listingRowsToWrite.length) {
      // Quotes are refreshed at most hourly (snapshots carry the history);
      // a status change is written immediately.
      const staleBefore = new Date(now.getTime() - LISTING_MAX_AGE_MS).toISOString();
      const written = await db
        .insert(marketListings)
        .values(listingRowsToWrite)
        .onConflictDoUpdate({
          target: marketListings.id,
          setWhere: sql`${marketListings.status} is distinct from excluded.status or ${marketListings.fetchedAt} < ${staleBefore}::timestamptz`,
          set: {
            normalizedMarketId: sql`excluded.normalized_market_id`,
            eventTitle: sql`excluded.event_title`,
            marketTitle: sql`excluded.market_title`,
            outcomeLabel: sql`excluded.outcome_label`,
            resolutionRules: sql`excluded.resolution_rules`,
            status: sql`excluded.status`,
            isLive: sql`excluded.is_live`,
            yesBidBps: sql`excluded.yes_bid_bps`,
            yesAskBps: sql`excluded.yes_ask_bps`,
            noBidBps: sql`excluded.no_bid_bps`,
            noAskBps: sql`excluded.no_ask_bps`,
            lastPriceBps: sql`excluded.last_price_bps`,
            liquidityCents: sql`excluded.liquidity_cents`,
            volumeCents: sql`excluded.volume_cents`,
            closesAt: sql`excluded.closes_at`,
            sourceUpdatedAt: sql`excluded.source_updated_at`,
            fetchedAt: sql`excluded.fetched_at`,
            updatedAt: now,
          },
        })
        .returning({ id: marketListings.id });
      listingsStored += written.length;
      for (const row of listingRowsToWrite) {
        listingStateById.set(row.id, {
          signature: stateSignature([
            row.normalizedMarketId,
            row.eventTitle,
            row.marketTitle,
            row.outcomeLabel,
            row.resolutionRules,
            row.status,
            row.isLive,
            row.yesBidBps,
            row.yesAskBps,
            row.noBidBps,
            row.noAskBps,
            row.lastPriceBps,
            row.liquidityCents,
            row.volumeCents,
            row.closesAt?.toISOString() ?? null,
          ]),
          status: row.status,
          writtenAt: now.getTime(),
        });
      }
    }

    const snapshotRows = historySkipped || !historyEnabled(process.env.HUDDLEMARK_KALSHI_HISTORY) ? [] : prepared.flatMap(({ opportunity, listingId }) => {
      const intervalMs = intervalFor(opportunity, now);
      if (intervalMs === null || !shouldSnapshot(previousQuotes.get(listingId), opportunity, intervalMs, now)) {
        return [];
      }
      return [{
        id: captureId("snapshot", listingId, now),
        listingId,
        capturedAt: now,
        yesBidBps: opportunity.yesBidBps,
        yesAskBps: opportunity.yesAskBps,
        noBidBps: opportunity.noBidBps,
        noAskBps: opportunity.noAskBps,
        liquidityCents: opportunity.liquidityCents,
        volumeCents: opportunity.volumeCents,
      }];
    });
    if (snapshotRows.length) {
      const inserted = await db
        .insert(marketPriceSnapshots)
        .values(snapshotRows)
        .onConflictDoNothing({ target: marketPriceSnapshots.id })
        .returning({ id: marketPriceSnapshots.id });
      snapshotsStored += inserted.length;
    }

    const predictionRows = [];

    for (const { opportunity, normalizedId, listingId } of prepared) {
      const intervalMs = intervalFor(opportunity, now, predictionIntervalMs);
      if (
        historySkipped ||
        intervalMs === null ||
        !normalizedId ||
        opportunity.model.probabilityBps === null ||
        opportunity.executablePriceBps === null ||
        opportunity.edgeBps === null
      ) {
        continue;
      }

      const recommendedProbabilityBps =
        opportunity.recommendedProbabilityBps ??
        opportunity.model.probabilityBps;
      const predictionChanged = shouldRecordPrediction(
        previousPredictions.get(listingId),
        {
          probabilityBps: recommendedProbabilityBps,
          priceBps: opportunity.executablePriceBps,
          grade: opportunity.lynervaScore ?? null,
          side: opportunity.recommendedSide,
          modelVersion: opportunity.model.version,
        },
        intervalMs,
        now,
      );
      if (!predictionChanged) continue;

      predictionRows.push({
        id: captureId("prediction", listingId, now),
        normalizedMarketId: normalizedId,
        listingId,
        modelVersionId: modelVersionRowId(opportunity.model.version),
        predictedProbabilityBps: recommendedProbabilityBps,
        executablePriceBps: opportunity.executablePriceBps,
        edgeBps: opportunity.edgeBps,
        reliabilityBps: opportunity.model.reliabilityBps,
        opportunityScore: opportunity.opportunityScore ?? 0,
        sampleSize: opportunity.model.evidence.sampleSize,
        features: predictionFeatures(opportunity, payload.fetchedAt, recommendedProbabilityBps),
        explanation: opportunity.model.factors,
        predictedAt: now,
      });

    }

    if (predictionRows.length) {
      const inserted = await db
        .insert(predictions)
        .values(predictionRows)
        .onConflictDoNothing({ target: predictions.id })
        .returning({ id: predictions.id });
      predictionsStored += inserted.length;
    }
  }

  return {
    listingsStored,
    snapshotsStored,
    predictionsStored,
    sourceProjectionsStored,
    historySkipped,
  };
}
