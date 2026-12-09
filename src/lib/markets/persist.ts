import "server-only";
import { withJobTelemetry } from "@/lib/operations/job-telemetry";
import { metricCount, metricMemory } from "@/lib/operations/metrics";

import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import {
  marketEvents,
  marketListings,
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

function stableId(prefix: string, value: string) {
  const hex = createHash("sha256").update(value).digest("hex");
  return `${prefix}_${hex.slice(0, 24)}`;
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

const MODEL_ID = "model_hybrid_consensus_learning_v6";
const WRITE_CHUNK_SIZE = 50;
const RECENT_ROW_LIMIT = 10_000;
const LISTING_MAX_AGE_MS = 60 * 60_000;
const PRIORITY_PREDICTION_MAX_AGE_MS = 5 * 60_000;
const PRIORITY_PREDICTION_COUNT = 160;

type PredictionState = {
  predictedProbabilityBps: number;
  executablePriceBps: number;
  predictedAt: Date;
};

const predictionStateByListing = new Map<string, PredictionState>();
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

export async function persistMarkets(payload: MarketsPayload, options: { snapshotOnly?: boolean; captureSourceProjections?: boolean } = {}) {
  return withJobTelemetry("prediction-persistence", () => persistMarketsInner(payload, options));
}

async function persistMarketsInner(payload: MarketsPayload, options: { snapshotOnly?: boolean; captureSourceProjections?: boolean }) {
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

  const eligiblePregameOpportunities = payload.opportunities.filter(
    (opportunity) =>
      !opportunity.isLive &&
      (!opportunity.scheduledKickoffAt || Date.parse(opportunity.scheduledKickoffAt) > now.getTime()) &&
      opportunity.model.probabilityBps !== null &&
      opportunity.executablePriceBps !== null &&
      opportunity.edgeBps !== null,
  );
  const priorityPredictionListingIds = new Set(
    eligiblePregameOpportunities
      .toSorted(
        (first, second) =>
          (second.lynervaScore ?? second.opportunityScore ?? -Infinity) -
          (first.lynervaScore ?? first.opportunityScore ?? -Infinity),
      )
      .slice(0, PRIORITY_PREDICTION_COUNT)
      .map((opportunity) =>
        stableId(
          "listing",
          `${opportunity.platform}:${opportunity.platformMarketId}:${opportunity.platformOutcomeId ?? "yes"}`,
        ),
      ),
  );

  // Moneylines are a tiny set but feed a separate learning loop. Keep one
  // current pregame record for them even when they are outside the top-board
  // cutoff. Everything else is deliberately not persisted as prediction
  // history.
  for (const opportunity of eligiblePregameOpportunities) {
    if (opportunity.canonical?.family !== "moneyline") continue;
    priorityPredictionListingIds.add(
      stableId(
        "listing",
        `${opportunity.platform}:${opportunity.platformMarketId}:${opportunity.platformOutcomeId ?? "yes"}`,
      ),
    );
  }

  await db
    .insert(modelVersions)
    .values({
      id: MODEL_ID,
      name: "Huddlemark hybrid player prop model",
      version: "hybrid-consensus-learning-v18",
      family: "player_props",
      coefficients: {
        consensusWeightEarly: 1,
        statisticalWeightAtFourGames: 0.30,
        statisticalWeightMax: 0.55,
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
    })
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

  for (const opportunity of options.captureSourceProjections === false ? [] : eligiblePregameOpportunities) {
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
  for (const opportunity of options.captureSourceProjections === false ? [] : eligiblePregameOpportunities) {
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

      const listingId = stableId(
        "listing",
        `${opportunity.platform}:${opportunity.platformMarketId}:${opportunity.platformOutcomeId ?? "yes"}`,
      );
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
      await db
        .insert(marketListings)
        .values(listingRowsToWrite)
        .onConflictDoUpdate({
          target: marketListings.id,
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
        });
      listingsStored += listingRowsToWrite.length;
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

    const predictionRows = [];

    for (const { opportunity, normalizedId, listingId } of prepared) {
      if (
        !normalizedId ||
        (opportunity.scheduledKickoffAt && Date.parse(opportunity.scheduledKickoffAt) <= Date.now()) ||
        opportunity.model.probabilityBps === null ||
        opportunity.executablePriceBps === null ||
        opportunity.edgeBps === null
      ) {
        continue;
      }

      const priorityPrediction = priorityPredictionListingIds.has(listingId);
      if (!priorityPrediction) continue;

      const latestPrediction = predictionStateByListing.get(listingId);
      const recommendedProbabilityBps =
        opportunity.recommendedProbabilityBps ??
        opportunity.model.probabilityBps;
      const predictionAgeMs = latestPrediction
        ? now.getTime() - latestPrediction.predictedAt.getTime()
        : Infinity;
      const materialPredictionChange =
        !!latestPrediction &&
        (Math.abs(
          latestPrediction.predictedProbabilityBps -
            recommendedProbabilityBps,
        ) >= 100 ||
          Math.abs(
            latestPrediction.executablePriceBps -
              opportunity.executablePriceBps,
          ) >= 100);
      const predictionChanged =
        !latestPrediction ||
        predictionAgeMs >= PRIORITY_PREDICTION_MAX_AGE_MS ||
        (materialPredictionChange &&
          predictionAgeMs >= PRIORITY_PREDICTION_MAX_AGE_MS);

      if (!predictionChanged) continue;

      predictionRows.push({
        id: crypto.randomUUID(),
        normalizedMarketId: normalizedId,
        listingId,
        modelVersionId: MODEL_ID,
        predictedProbabilityBps: recommendedProbabilityBps,
        executablePriceBps: opportunity.executablePriceBps,
        edgeBps: opportunity.edgeBps,
        reliabilityBps: opportunity.model.reliabilityBps,
        opportunityScore: opportunity.opportunityScore ?? 0,
        sampleSize: opportunity.model.evidence.sampleSize,
        features: {
          quoteObservedAt: opportunity.updatedAt,
          modelObservedAt: opportunity.modelObservation?.capturedAt ?? null,
          contextObservationId: opportunity.modelObservation?.contextObservationId ?? null,
          collectionKind: payload.collectionKind ?? null,
          threshold: opportunity.canonical?.threshold ?? null,
          recommendedSide: opportunity.recommendedSide,
          recommendedProbabilityBps,
          modelYesProbabilityBps: opportunity.model.probabilityBps,
          probabilityPerspective: "recommended_side",
          lynervaScore: opportunity.lynervaScore ?? null,
          projectionSeason:
            opportunity.model.components?.projectionSeason ?? null,
          projectionWeek:
            opportunity.model.components?.projectionWeek ?? null,
          matchup: opportunity.canonical?.matchup ?? null,
          subject: opportunity.canonical?.subject ?? null,
          historicalSampleSize: opportunity.model.evidence.sampleSize,
          live: opportunity.isLive,
          consensusProjection:
            opportunity.model.components?.consensusProjection ?? null,
          modelProjection:
            opportunity.model.components?.modelProjection ?? null,
          projectionStdDev:
            opportunity.model.components?.projectionStdDev ?? null,
          consensusProbabilityBps:
            opportunity.model.components?.consensusProbabilityBps ?? null,
          statisticalProbabilityBps:
            opportunity.model.components?.statisticalProbabilityBps ?? null,
          roleAdjustedHistoricalProbabilityBps:
            opportunity.model.components?.roleAdjustedHistoricalProbabilityBps ?? null,
          roleContinuityBps:
            opportunity.model.components?.roleContinuityBps ?? null,
          historicalBlendWeightBps:
            opportunity.model.components?.historicalBlendWeightBps ?? null,
          roleShift:
            opportunity.model.components?.roleShift ?? null,
          contextAdjustmentBps:
            opportunity.model.components?.contextAdjustmentBps ?? 0,
          projectionSourceCount:
            opportunity.model.components?.projectionSourceCount ?? 0,
          gameProjectionSourcesJson:
            opportunity.model.components?.gameProjectionSources?.length
              ? JSON.stringify(
                  opportunity.model.components.gameProjectionSources,
                )
              : null,
          gameProjectionSourceWeightsJson:
            opportunity.model.components?.gameProjectionSourceWeights?.length
              ? JSON.stringify(
                  opportunity.model.components.gameProjectionSourceWeights,
                )
              : null,
          moneylineWeightEffectiveWeek:
            opportunity.model.components?.moneylineWeightEffectiveWeek ??
            null,
          moneylineBaselineProbabilityBps:
            opportunity.model.components?.moneylineBaselineProbabilityBps ??
            null,
          moneylineInjuryAdjustedProbabilityBps:
            opportunity.model.components
              ?.moneylineInjuryAdjustedProbabilityBps ?? null,
          moneylineInjuryReliabilityPenaltyBps:
            opportunity.model.components
              ?.moneylineInjuryReliabilityPenaltyBps ?? null,
          moneylineInjuryScenariosJson:
            opportunity.model.components?.moneylineInjuryScenarios?.length
              ? JSON.stringify(
                  opportunity.model.components.moneylineInjuryScenarios,
                )
              : null,
          learnedCalibrationSample:
            opportunity.model.components?.learnedCalibrationSample ?? 0,
          learnedCalibrationActive:
            opportunity.model.components?.learnedCalibrationActive ?? false,
        },
        explanation: opportunity.model.factors,
        predictedAt: now,
      });

    }

    if (predictionRows.length) {
      await db.insert(predictions).values(predictionRows);
      predictionsStored += predictionRows.length;
      for (const row of predictionRows) {
        predictionStateByListing.set(row.listingId, {
          predictedProbabilityBps: row.predictedProbabilityBps,
          executablePriceBps: row.executablePriceBps,
          predictedAt: row.predictedAt,
        });
      }
    }
  }

  metricCount("listingsStored", listingsStored);
  metricCount("snapshotsStored", snapshotsStored);
  metricCount("predictionsStored", predictionsStored);
  metricCount("sourceProjectionsStored", sourceProjectionsStored);
  metricMemory();
  return {
    listingsStored,
    snapshotsStored,
    predictionsStored,
    sourceProjectionsStored,
  };
}
