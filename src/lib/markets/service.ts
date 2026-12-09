import "server-only";
import { metricCount, metricMemory, metricOutcome, timedStage } from "@/lib/operations/metrics";
import { withJobTelemetry } from "@/lib/operations/job-telemetry";
import { SNAPSHOT_RETENTION_MS, snapshotMetadata, type SnapshotMetadata } from "./snapshot-policy";

import { sql } from "drizzle-orm";
import { gzipSync, gunzipSync } from "node:zlib";
import { getDb } from "@/db";
import { acquireJobLease } from "@/lib/background/job-lease";
import { recoverModelObservation, type ModelObservation } from "./model-observation";
import { BOARD_CACHE_ID, compactBoardPayload } from "./board-read-model";
import { collectGameContexts, contextKey } from "@/lib/nfl/context-observations";

import { fetchKalshiNflMarkets } from "@/lib/kalshi";
import { estimateMarket } from "@/lib/model";
import { blendConditionalWithDnpFairValueBps } from "@/lib/model/injury-availability";
import { getActiveNflSlateGames, type LiveNflGame } from "@/lib/nfl/live";
import { findCurrentRegularSeasonGame } from "@/lib/nfl/current-game";
import { loadNflSchedule } from "@/lib/nfl/schedule";
import {
  findEligibleScheduleGame,
  type NflScheduleGame,
} from "@/lib/nfl/schedule-match";
import { marketFixtures } from "./fixtures";
import { isPricedOpportunity, isSingleLegNflProviderMarket } from "./eligibility";
import {
  canonicalKeyWithoutRules,
  normalizeMarket,
  settlementRulesMatch,
} from "./normalize";
import {
  detectArbitrage,
  expectedRoi,
  freshnessFrom,
  opportunityScore,
  lynervaScore,
  riskReturn,
} from "./math";
import type {
  MarketOpportunity,
  MarketSide,
  ProviderMarket,
  ProviderResult,
} from "./types";

export interface MarketsPayload {
  opportunities: MarketOpportunity[];
  providers: ProviderResult[];
  fetchedAt: string;
  fixtureMode: boolean;
  /** True when displaying the latest saved feed while refreshing live quotes. */
  stale?: boolean;
  snapshot?: SnapshotMetadata;
  collectionKind?: "full" | "quotes";
}

interface NormalizedItem {
  market: ProviderMarket;
  canonical: NonNullable<ReturnType<typeof normalizeMarket>>;
  scheduleGame: NflScheduleGame | null;
  liveGame: LiveNflGame | null;
}

let warmSnapshot: { payload: MarketsPayload; storedAt: number } | null = null;
let refreshPromise: Promise<MarketsPayload> | null = null;

// Cold Vercel workers read the same recent, non-empty PostgreSQL snapshot.
let lastSnapshotObservation: { asOf: string; storedAt: number } | null = null;
const SHARED_SNAPSHOT_READ_INTERVAL_MS = 120_000;
const SHARED_SNAPSHOT_MAX_DECODE_BYTES = 128 * 1024 * 1024;

function summarizeMarketSnapshot(payload: MarketsPayload) {
  return {
    fetchedAt: payload.fetchedAt,
    ratedCount: payload.opportunities.length,
    providers: payload.providers.map(({ provider, fetchedAt, error }) => ({ provider, fetchedAt, error })),
  };
}

// PostgreSQL JSONB/TOAST compression is at rest only. Compress the actual
// database wire payload as well, preserving the complete market feed.
function encodeSharedMarketSnapshot(payload: MarketsPayload, kind: "full" | "board" = "full") {
  const json = JSON.stringify(payload);
  const compressed = gzipSync(json, { level: 6 });
  const envelope = JSON.stringify({ encoding: "gzip-base64-v1", data: compressed.toString("base64"), summary: summarizeMarketSnapshot(payload) });
  metricCount(kind === "board" ? "compactBoardRawBytes" : "snapshotRawBytes", Buffer.byteLength(json));
  metricCount(kind === "board" ? "compactBoardWireBytes" : "snapshotWireBytes", Buffer.byteLength(envelope));
  metricMemory();
  console.info("[markets-cache] snapshot bytes", JSON.stringify({ raw: Buffer.byteLength(json), wire: Buffer.byteLength(envelope) }));
  return envelope;
}

function decodeSharedMarketSnapshot(value: unknown): MarketsPayload | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (record.encoding === "gzip-base64-v1") {
    if (typeof record.data !== "string") return undefined;
    return JSON.parse(gunzipSync(Buffer.from(record.data, "base64"), { maxOutputLength: SHARED_SNAPSHOT_MAX_DECODE_BYTES }).toString("utf8")) as MarketsPayload;
  }
  // Read pre-deployment snapshots without dropping the current slate.
  return value as MarketsPayload;
}
let lastSharedSnapshotReadAt = 0;
let sharedSnapshotRead: Promise<void> | null = null;

async function restoreSharedMarketSnapshot(force = false): Promise<void> {
  if (sharedSnapshotRead) return sharedSnapshotRead;
  if (!force && Date.now() - lastSharedSnapshotReadAt < SHARED_SNAPSHOT_READ_INTERVAL_MS) { metricCount("snapshotCacheHits"); return; }
  lastSharedSnapshotReadAt = Date.now();
  sharedSnapshotRead = (async () => {
    try {
      const rows = await getDb().execute(
        sql`SELECT payload,
          payload->'summary' AS summary, stored_at FROM market_feed_cache WHERE id = 'global'
          AND stored_at >= now() - make_interval(secs => ${SNAPSHOT_RETENTION_MS / 1000})
          AND date_trunc('milliseconds', stored_at) > ${new Date(Math.max(warmSnapshot?.storedAt ?? 0, lastSnapshotObservation?.storedAt ?? 0)).toISOString()}::timestamptz`,
      );
      const record = rows[0] as Record<string, unknown> | undefined;
      const timestamp = record?.stored_at;
      const storedAt = timestamp instanceof Date ? timestamp.getTime() : Date.parse(String(timestamp ?? ""));
      metricCount("snapshotDbReads");
      const summary = record?.summary as { fetchedAt?: string } | undefined;
      if (typeof summary?.fetchedAt === "string" && Number.isFinite(storedAt)) lastSnapshotObservation = { asOf: summary.fetchedAt, storedAt };
      const payload = decodeSharedMarketSnapshot(record?.payload);
      if (!payload || !Array.isArray(payload.opportunities) || !payload.opportunities.length ||
          !Number.isFinite(storedAt) || storedAt > Date.now() + 60_000 ||
          Date.now() - storedAt > SNAPSHOT_RETENTION_MS) return;
      if (!warmSnapshot || storedAt > warmSnapshot.storedAt) warmSnapshot = { payload, storedAt };
      // Legacy and compressed snapshots are both readable. Reads never rewrite cache rows.
      lastSnapshotObservation = { asOf: payload.fetchedAt, storedAt };
    } catch (error) {
      console.warn("[markets-cache] read failed", error);
    }
  })().finally(() => { sharedSnapshotRead = null; });
  return sharedSnapshotRead;
}

async function persistSharedMarketSnapshot(payload: MarketsPayload): Promise<void> {
  if (!payload.opportunities.length) return;
  const compact = compactBoardPayload(payload);
  const board = encodeSharedMarketSnapshot(compact, "board");
  await getDb().execute(sql`
    INSERT INTO market_feed_cache (id, payload, stored_at)
    VALUES ('global', ${encodeSharedMarketSnapshot(payload)}::jsonb, now()),
           (${BOARD_CACHE_ID}, ${board}::jsonb, now())
    ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, stored_at = excluded.stored_at
  `);
}

const modelSnapshotCache = new Map<
  string,
  {
    estimate: Awaited<ReturnType<typeof estimateMarket>>;
    storedAt: number;
  }
>();

const MODEL_SNAPSHOT_CACHE_MAX = 250;
const MODEL_SNAPSHOT_CACHE_MAX_AGE_MS = 2 * 60_000;
function pruneModelSnapshotCache(now = Date.now()) {
  for (const [key, entry] of modelSnapshotCache) {
    if (now - entry.storedAt > MODEL_SNAPSHOT_CACHE_MAX_AGE_MS) {
      modelSnapshotCache.delete(key);
    }
  }

  if (modelSnapshotCache.size <= MODEL_SNAPSHOT_CACHE_MAX) return;
  const oldest = [...modelSnapshotCache.entries()]
    .sort((first, second) => first[1].storedAt - second[1].storedAt)
    .slice(0, modelSnapshotCache.size - MODEL_SNAPSHOT_CACHE_MAX);
  for (const [key] of oldest) modelSnapshotCache.delete(key);
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!items.length) return [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const runners = Array.from(
    { length: Math.min(Math.max(1, limit), items.length) },
    async () => {
      while (true) {
        const index = nextIndex++;
        if (index >= items.length) return;
        results[index] = await worker(items[index]!, index);
      }
    },
  );
  await Promise.all(runners);
  return results;
}

function scheduleGameFromEspn(game: LiveNflGame): NflScheduleGame | null {
  if (game.seasonType !== 2 || !game.seasonYear) return null;
  const kickoff = new Date(game.startsAt);
  if (Number.isNaN(kickoff.getTime())) return null;
  return {
    gameId: game.id,
    season: game.seasonYear,
    week: game.week,
    seasonType: "REG",
    gameday: kickoff.toISOString().slice(0, 10),
    kickoffAt: kickoff.toISOString(),
    homeTeam: game.home.team,
    awayTeam: game.away.team,
    stadium: null,
    roof: null,
  };
}

function moneylineYesSide(input: {
  probabilityBps: number | null;
  yesAskBps: number | null;
}) {
  if (
    input.probabilityBps === null ||
    input.yesAskBps === null ||
    input.yesAskBps <= 0 ||
    input.yesAskBps >= 10_000
  ) {
    return {
      side: null as MarketSide | null,
      probabilityBps: null,
      priceBps: null,
      edgeBps: null,
    };
  }

  return {
    side: "yes" as const,
    probabilityBps: input.probabilityBps,
    priceBps: input.yesAskBps,
    edgeBps: input.probabilityBps - input.yesAskBps,
  };
}

function bestExecutableSide(input: {
  probabilityBps: number | null;
  yesAskBps: number | null;
  noAskBps: number | null;
}) {
  if (input.probabilityBps === null) {
    return {
      side: null as MarketSide | null,
      probabilityBps: null,
      priceBps: null,
      edgeBps: null,
    };
  }

  const candidates: Array<{
    side: MarketSide;
    probabilityBps: number;
    priceBps: number;
    edgeBps: number;
  }> = [];

  if (
    input.yesAskBps !== null &&
    input.yesAskBps > 0 &&
    input.yesAskBps < 10_000
  ) {
    candidates.push({
      side: "yes",
      probabilityBps: input.probabilityBps,
      priceBps: input.yesAskBps,
      edgeBps: input.probabilityBps - input.yesAskBps,
    });
  }

  if (
    input.noAskBps !== null &&
    input.noAskBps > 0 &&
    input.noAskBps < 10_000
  ) {
    const probabilityBps = 10_000 - input.probabilityBps;
    candidates.push({
      side: "no",
      probabilityBps,
      priceBps: input.noAskBps,
      edgeBps: probabilityBps - input.noAskBps,
    });
  }

  const best = candidates.toSorted(
    (first, second) => second.edgeBps - first.edgeBps,
  )[0];

  return best
    ? best
    : {
        side: null as MarketSide | null,
        probabilityBps: null,
        priceBps: null,
        edgeBps: null,
      };
}

export type MarketCollectionOptions = {
  pregameSchedule?: NflScheduleGame[];
  quoteOnly?: boolean;
  modelMaxAgeMs?: number;
};
const OBSERVATION_REVISION = process.env.VERCEL_GIT_COMMIT_SHA ?? "scheduled-model-v1";
async function computeMarketOpportunities(
  options: MarketCollectionOptions = {},
): Promise<MarketsPayload> {
  // Live market keys include clock and score state. Without eviction, every
  // live refresh leaves a new model estimate resident forever.
  pruneModelSnapshotCache();


  const fixtureMode =
    process.env.NODE_ENV !== "production" &&
    process.env.USE_MARKET_FIXTURES === "true";

  const liveGamesPromise = options.quoteOnly ? Promise.resolve([] as LiveNflGame[]) : getActiveNflSlateGames();
  const providerPromise = fixtureMode
    ? Promise.resolve([
        {
          provider: "kalshi" as const,
          markets: marketFixtures.filter(
            (market) => market.platform === "kalshi",
          ),
          fetchedAt: new Date().toISOString(),
          error: null,
        },
      ])
    : Promise.all([fetchKalshiNflMarkets()]);

  const [providers, liveGames] = await Promise.all([
    providerPromise,
    liveGamesPromise,
  ]);

  // Never publish a partially fetched or preserved old provider response as new.
  if (!fixtureMode && providers.some(p => p.error || Date.now() - Date.parse(p.fetchedAt) > 5 * 60_000)) {
    throw new Error("Market provider unavailable or stale");
  }
  const coarseProviders = providers.map((provider) => ({
    ...provider,
    markets: provider.markets.filter(isSingleLegNflProviderMarket),
  }));

  const allProviderMarkets = coarseProviders.flatMap(
    (provider) => provider.markets,
  );
  const diagnostic = {
    rawProviderCounts: providers.map((provider) => ({
      provider: provider.provider,
      count: provider.markets.length,
      error: provider.error,
    })),
    eligibleProviderCounts: coarseProviders.map((provider) => ({
      provider: provider.provider,
      count: provider.markets.length,
    })),
    providerMarkets: 0,
    normalizedInitial: 0,
    normalizedAfterScheduleFallback: 0,
    executable: 0,
    modeled: 0,
    opportunities: 0,
    rated: 0,
    priced: 0,
  };
  const providerMarkets = allProviderMarkets;

  diagnostic.providerMarkets = providerMarkets.length;

  const marketGameDate = (market: ProviderMarket, fallback: string | null) => {
    const text = `${market.platformMarketId} ${market.eventTitle}`.toUpperCase();
    const match = text.match(/(?:^|[-_])(\d{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(\d{2})(?:[A-Z]|[-_]|$)/);
    if (match) {
      const months: Record<string, string> = {
        JAN: "01", FEB: "02", MAR: "03", APR: "04", MAY: "05", JUN: "06",
        JUL: "07", AUG: "08", SEP: "09", OCT: "10", NOV: "11", DEC: "12",
      };
      const month = months[match[2]!];
      if (month) return `20${match[1]}-${month}-${match[3]}`;
    }
    return fallback;
  };

  const isCurrentUpcomingPlayerMarket = (
    canonical: NonNullable<ReturnType<typeof normalizeMarket>>,
    market: ProviderMarket,
  ) => {
    if (
      ["moneyline", "spread", "game_total"].includes(canonical.family) ||
      !canonical.matchup
    ) {
      return false;
    }
    const gameDate = marketGameDate(market, canonical.settlementDate);
    if (!gameDate) return false;
    const timestamp = new Date(`${gameDate}T17:00:00Z`).getTime();
    const now = Date.now();
    const currentSeason = new Date(now).getUTCFullYear();
    return (
      gameDate.startsWith(`${currentSeason}-`) &&
      Number.isFinite(timestamp) &&
      timestamp >= now - 8 * 60 * 60 * 1_000 &&
      timestamp <= now + 7 * 24 * 60 * 60 * 1_000
    );
  };

  const normalizeWithSchedule = (
    scheduleGames: NflScheduleGame[] | null,
    allowPlayerFallback = false,
  ) => {
    const activeScheduleGames = (() => {
      if (!scheduleGames) return null;

      const rolloverCutoff = Date.now() - 8 * 60 * 60 * 1_000;
      const activeGame = scheduleGames
        .filter(
          (game) =>
            game.seasonType === "REG" &&
            game.week !== null &&
            new Date(game.kickoffAt).getTime() >= rolloverCutoff,
        )
        .toSorted(
          (first, second) =>
            new Date(first.kickoffAt).getTime() -
            new Date(second.kickoffAt).getTime(),
        )[0];

      if (!activeGame || activeGame.week === null) return scheduleGames;
      return scheduleGames.filter(
        (game) =>
          game.seasonType === "REG" &&
          game.season === activeGame.season &&
          game.week === activeGame.week,
      );
    })();

    const items: NormalizedItem[] = [];
    for (const market of providerMarkets) {
      const canonical = normalizeMarket(market);
      if (!canonical) continue;
      // Game-winner contracts are first-class Lynerva markets. Spreads and
      // totals stay intentionally excluded so the game-market surface remains
      // a clean two-outcome moneyline board.
      if (["spread", "game_total", "moneyline", "passing_interceptions"].includes(canonical.family)) {
        continue;
      }

      const liveGame = findCurrentRegularSeasonGame(
        canonical.matchup,
        liveGames,
      );
      const scheduleGame =
        (liveGame ? scheduleGameFromEspn(liveGame) : null) ??
        (activeScheduleGames
          ? findEligibleScheduleGame(canonical, activeScheduleGames)
          : null);
      const allowUnscheduledPlayerFallback =
        allowPlayerFallback &&
        !scheduleGames &&
        isCurrentUpcomingPlayerMarket(canonical, market);
      if (!scheduleGame && !allowUnscheduledPlayerFallback) {
        continue;
      }

      if (
        !liveGame &&
        scheduleGame &&
        new Date(scheduleGame.kickoffAt).getTime() <= Date.now()
      ) {
        continue;
      }

      items.push({
        market,
        canonical,
        scheduleGame,
        liveGame,
      });
    }
    return items;
  };

  let normalized = options.pregameSchedule ? providerMarkets.flatMap(market => {
    const canonical = normalizeMarket(market);
    if (!canonical || !canonical.matchup || ["spread","game_total","moneyline","passing_interceptions"].includes(canonical.family)) return [];
    const date = marketGameDate(market, canonical.settlementDate);
    if (!date) return [];
    // The stored NFL schedule is authoritative for the pregame collection window.
    const scheduleGame = findEligibleScheduleGame({ ...canonical, settlementDate: date }, options.pregameSchedule!.filter(game => game.gameday === date));
    if (!scheduleGame || Date.parse(scheduleGame.kickoffAt) <= Date.now()) return [];
    const match = findCurrentRegularSeasonGame(canonical.matchup, liveGames);
    const matchingDate = match && Math.abs(Date.parse(match.startsAt) - Date.parse(scheduleGame.kickoffAt)) <= 12 * 60 * 60_000;
    // A verified same-day schedule conflict must not lead to a post-kickoff model.
    if (matchingDate && (match.state !== "pre" || Math.abs(Date.parse(match.startsAt) - Date.parse(scheduleGame.kickoffAt)) > 5 * 60_000 || Date.parse(match.startsAt) <= Date.now())) return [];
    const liveGame = matchingDate ? match : null;
    return [{ market, canonical, scheduleGame: liveGame ? { ...scheduleGame, gameId: liveGame.id } : scheduleGame, liveGame }];
  }) : normalizeWithSchedule(null);
  diagnostic.normalizedInitial = normalized.length;

  const completeMoneylinePairs = (items: NormalizedItem[]) => {
    const byMatchup = new Map<string, NormalizedItem[]>();
    for (const item of items) {
      if (item.canonical.family !== "moneyline" || !item.canonical.matchup) {
        continue;
      }
      byMatchup.set(item.canonical.matchup, [
        ...(byMatchup.get(item.canonical.matchup) ?? []),
        item,
      ]);
    }

    const synthetic: NormalizedItem[] = [];
    for (const [matchup, rows] of byMatchup) {
      const teams = matchup.split("-").filter(Boolean);
      if (teams.length !== 2) continue;

      const represented = new Set(rows.map((row) => row.canonical.subject));
      const missing = teams.filter((team) => !represented.has(team));
      if (missing.length !== 1) continue;

      // Kalshi usually exposes one YES contract per team, but some binary game
      // events expose only one team contract and represent the opponent as NO.
      // In that case create an internal second outcome from the real executable
      // NO book. The source URL still opens the original Kalshi game contract.
      const source = rows.find(
        (row) =>
          row.market.noAskBps !== null &&
          row.market.noAskBps > 0 &&
          row.market.noAskBps < 10_000,
      );
      if (!source) continue;

      const opponent = missing[0]!;
      const original = source.market;
      const syntheticId = `${original.platformMarketId}::NO::${opponent}`;
      const syntheticMarket: ProviderMarket = {
        ...original,
        platformMarketId: syntheticId,
        platformOutcomeId: syntheticId,
        marketTitle: `${opponent} moneyline`,
        outcomeLabel: opponent,
        yesBidBps: original.noBidBps,
        yesAskBps: original.noAskBps,
        noBidBps: original.yesBidBps,
        noAskBps: original.yesAskBps,
        lastPriceBps:
          original.lastPriceBps === null
            ? null
            : 10_000 - original.lastPriceBps,
      };
      const syntheticCanonical = {
        ...source.canonical,
        key: `${source.canonical.key}:opponent:${opponent.toLowerCase()}`,
        subject: opponent,
        direction: "yes" as const,
      };

      synthetic.push({
        market: syntheticMarket,
        canonical: syntheticCanonical,
        scheduleGame: source.scheduleGame,
        liveGame: source.liveGame,
      });
    }

    return synthetic.length ? [...items, ...synthetic] : items;
  };

  // Some serverless hosts intermittently fail to reach ESPN even while the
  // market providers are healthy. Do not turn that transient scoreboard
  // outage into an empty Lynerva feed. Fall back to the public nflverse
  // regular-season schedule only when ESPN produced no usable mappings.
  if (!options.pregameSchedule && normalized.length === 0 && providerMarkets.length > 0) {
    try {
      normalized = normalizeWithSchedule(await loadNflSchedule(), true);
    } catch (error) {
      console.error("NFL schedule fallback unavailable", error);
      normalized = normalizeWithSchedule(null, true);
    }
  }

  diagnostic.normalizedAfterScheduleFallback = normalized.length;

  const executableNormalized = normalized.filter(
    (item) =>
      (item.market.yesAskBps ?? 0) > 0 ||
      (item.market.noAskBps ?? 0) > 0,
  );
  // Complete the pair after the executable-price gate. Kalshi can publish a
  // nominal second team outcome with no book while the opponent's NO side is
  // fully tradable. Treat that real NO book as the missing team's executable
  // moneyline rather than silently dropping one side of the game.
  diagnostic.executable = executableNormalized.length;
  const previousById = new Map((options.quoteOnly ? warmSnapshot?.payload.opportunities ?? [] : []).map(row => [marketKey(row), row]));
  const reusedById = new Map<string, NonNullable<ReturnType<typeof recoverModelObservation>>>();
  const modeled = completeMoneylinePairs(executableNormalized).filter(item => {
    if (!options.quoteOnly) return true;
    const key = marketKey(item.market);
    const kickoff = item.scheduleGame?.kickoffAt;
    if (!kickoff) return false;
    const reused = recoverModelObservation(previousById.get(key), item.canonical, kickoff, OBSERVATION_REVISION, Date.now(), options.modelMaxAgeMs ?? 0);
    if (!reused) { metricCount("deferredNewOrExpiredModels"); return false; }
    reusedById.set(key, reused);
    return true;
  });
  diagnostic.modeled = modeled.length;
  const accepted = new Set(
    modeled.map((item) => marketKey(item.market)),
  );
  const cleanProviders = coarseProviders.map((provider) => ({
    ...provider,
    markets: provider.markets.filter((market) =>
      accepted.has(marketKey(market)),
    ),
  }));

  const raw = modeled.map((item) => item.market);

  // Do not launch every prop model at once. A full NFL slate can contain
  // hundreds of contracts, and request-time injury/projection enrichment can
  // otherwise create enough simultaneous fetch/JSON work to exhaust the V8
  // heap and restart the Railway process.
  const uniqueGames=[...new Map(modeled.flatMap(item=>item.scheduleGame?[[contextKey(item.scheduleGame),item.scheduleGame] as const]:[])).values()];
  const contextIds=options.pregameSchedule&&!options.quoteOnly?await collectGameContexts(uniqueGames).catch(()=>new Map<string,string>()):new Map<string,string>();
  const models = await mapWithConcurrency(
    modeled,
    12,
    async (item) => {
      const reused = reusedById.get(marketKey(item.market));
      if (reused) { metricCount("reusedModelObservations"); return reused; }
      const started = new Date().toISOString();
      const liveKey =
        item.liveGame?.state === "in"
          ? `:${item.liveGame.period}:${item.liveGame.clock}:${item.liveGame.home.score}:${item.liveGame.away.score}`
          : ":pregame";
      // Model probability is intentionally independent from the current
      // executable market price. Odds changes should move edge/value, not
      // silently recompute Lynerva's own probability.
      const key = `${item.canonical.key}${liveKey}`;
      const cached = modelSnapshotCache.get(key);
      const playerMarket = ![
        "moneyline",
        "spread",
        "game_total",
      ].includes(item.canonical.family);
      const modelCacheTtl =
        item.liveGame?.state === "in"
          ? 15_000
          : playerMarket
            ? 90_000
            : 5 * 60_000;
      // A scheduled full cycle explicitly collects a new model observation.
      // Within the legacy path the short process-local cache remains available.
      const reusableCached = !options.pregameSchedule && cached && Date.now() - cached.storedAt < modelCacheTtl ? cached : null;
      const estimate = reusableCached?.estimate ?? await estimateMarket(item.canonical, item.scheduleGame, item.liveGame);
      if (!reusableCached) modelSnapshotCache.set(key, { estimate, storedAt: Date.now() });
      const observation: ModelObservation = {
        capturedAt: reusableCached ? new Date(reusableCached.storedAt).toISOString() : started,
        kickoffAt: item.scheduleGame?.kickoffAt ?? "",
        prePriceProbabilityBps: estimate.probabilityBps,
        prePriceFactorCount: estimate.factors.length,
        revision: OBSERVATION_REVISION,
        contextObservationId: item.scheduleGame ? contextIds.get(contextKey(item.scheduleGame))??null : null,
      };
      return { estimate, observation };
    },
  );

  pruneModelSnapshotCache();

  const groups = new Map<string, number[]>();
  modeled.forEach((item, index) => {
    const key = canonicalKeyWithoutRules(item.canonical);
    groups.set(key, [...(groups.get(key) ?? []), index]);
  });

  const comparison = new Map<
    number,
    Pick<
      MarketOpportunity,
      "discrepancyBps" | "equivalentPlatform" | "arbitrage"
    >
  >();

  for (const indexes of groups.values()) {
    const kalshiIndex = indexes.find(
      (index) => raw[index]?.platform === "kalshi",
    );
    const polymarketIndex = indexes.find(
      (index) => raw[index]?.platform === "polymarket",
    );
    if (kalshiIndex === undefined || polymarketIndex === undefined) continue;

    const first = modeled[kalshiIndex];
    const second = modeled[polymarketIndex];
    if (!first || !second) continue;

    const firstPrice = raw[kalshiIndex]?.yesAskBps;
    const secondPrice = raw[polymarketIndex]?.yesAskBps;
    const discrepancy =
      firstPrice !== null && secondPrice !== null
        ? Math.abs(firstPrice - secondPrice)
        : null;
    const arbitrage = detectArbitrage({
      canonicalKey: canonicalKeyWithoutRules(first.canonical),
      first: first.market,
      second: second.market,
      settlementRulesMatch: settlementRulesMatch(
        first.canonical,
        second.canonical,
      ),
    });

    comparison.set(kalshiIndex, {
      discrepancyBps: discrepancy,
      equivalentPlatform: "polymarket",
      arbitrage,
    });
    comparison.set(polymarketIndex, {
      discrepancyBps: discrepancy,
      equivalentPlatform: "kalshi",
      arbitrage,
    });
  }

  const now = Date.now();
  const opportunities = modeled.map(
    (item, index): MarketOpportunity => {
      const { estimate: model, observation } = models[index];
      const market = item.market;
      const live = item.liveGame?.state === "in";

      const injuryPlayBps =
        !live ? model.components?.injuryPlayProbabilityBps ?? null : null;
      const fantasyDnp = item.canonical.family === "fantasy_points";
      const currentFairYesBps = fantasyDnp ? 0 :
        market.yesBidBps !== null && market.yesAskBps !== null
          ? Math.round((market.yesBidBps + market.yesAskBps) / 2)
          : market.lastPriceBps ??
            market.yesAskBps ??
            market.yesBidBps ??
            model.probabilityBps;
      const dnpAdjustedProbabilityBps =
        blendConditionalWithDnpFairValueBps({
          conditionalProbabilityBps: model.probabilityBps,
          playProbabilityBps: injuryPlayBps,
          dnpFairValueBps: currentFairYesBps,
        });
      const pricedModel =
        injuryPlayBps !== null && model.components
          ? {
              ...model,
              probabilityBps: dnpAdjustedProbabilityBps,
              factors: [
                ...model.factors,
                fantasyDnp
                  ? "Kalshi fantasy-point DNP: zero points, so a positive over line resolves No."
                  : currentFairYesBps !== null
                  ? "Kalshi DNP branch: estimated at current fair value " +
                    (currentFairYesBps / 100).toFixed(1) +
                    "%. A true DNP is not modeled as an automatic binary loss; availability risk instead reduces the portion of the edge that depends on actual player statistics."
                  : "Kalshi DNP branch: no current fair-value estimate was available.",
              ],
              components: {
                ...model.components,
                injuryDnpSettlementBps: currentFairYesBps,
              },
            }
          : model;

      // Kalshi generally settles a true DNP at an Exchange-determined scalar
      // fair price rather than treating it as an automatic binary loss. The
      // injury model therefore prices the play branch from football usage and
      // uses the current fair market value as a neutral estimate for the DNP
      // branch. Once the player participates, actual accumulated stats govern.
      // KXNFLGAME lists one YES contract per team. For moneylines, price
      // that explicit team outcome only; the NO side is just the opponent's
      // duplicated moneyline and would create confusing duplicate picks.
      const side =
        item.canonical.family === "moneyline"
          ? moneylineYesSide({
              probabilityBps: dnpAdjustedProbabilityBps,
              yesAskBps: market.yesAskBps,
            })
          : bestExecutableSide({
              probabilityBps: dnpAdjustedProbabilityBps,
              yesAskBps: market.yesAskBps,
              noAskBps: market.noAskBps,
            });
      const spreadBps =
        market.yesAskBps !== null && market.yesBidBps !== null
          ? market.yesAskBps - market.yesBidBps
          : null;
      const ageSeconds = Math.max(
        0,
        (now - new Date(market.updatedAt).getTime()) / 1_000,
      );
      const peer = comparison.get(index);

      const roi =
        side.probabilityBps !== null && side.priceBps !== null
          ? expectedRoi(side.probabilityBps, side.priceBps)
          : null;
      const score = lynervaScore({
        probabilityBps: side.probabilityBps,
        edgeBps: side.edgeBps,
        priceBps: side.priceBps,
        expectedRoi: roi,
        reliabilityBps: model.reliabilityBps,
        seasonHits: model.evidence.seasonHits,
        seasonGames: model.evidence.seasonGames,
        last10Hits: model.evidence.last10Hits,
        sampleSize: model.evidence.sampleSize,
        roleAdjustedHitRateBps: model.components?.roleAdjustedHistoricalProbabilityBps ?? null,
        recommendedSide: side.side,
        liquidityCents: market.liquidityCents,
        volumeCents: market.volumeCents,
        spreadBps,
        ageSeconds,
      });

      return {
        ...market,
        scheduledKickoffAt: item.scheduleGame?.kickoffAt ?? null,
        modelObservation: observation,
        isLive: live,
        canonical: item.canonical,
        model: pricedModel,
        recommendedSide: side.side,
        recommendedProbabilityBps: side.probabilityBps,
        executablePriceBps: side.priceBps,
        edgeBps: side.edgeBps,
        expectedRoi: roi,
        riskReturn:
          side.priceBps === null ? null : riskReturn(side.priceBps),
        spreadBps,
        opportunityScore:
          side.edgeBps !== null && side.priceBps !== null
            ? opportunityScore({
                edgeBps: side.edgeBps,
                priceBps: side.priceBps,
                reliabilityBps: model.reliabilityBps,
                liquidityCents: market.liquidityCents,
                spreadBps,
                ageSeconds,
              })
            : null,
        lynervaScore: score?.score ?? null,
        scoreBreakdown: score?.breakdown ?? null,
        freshness: freshnessFrom(market.updatedAt, now),
        discrepancyBps: peer?.discrepancyBps ?? null,
        equivalentPlatform: peer?.equivalentPlatform ?? null,
        arbitrage: peer?.arbitrage ?? null,
      };
    },
  ).filter(row => !options.pregameSchedule || (!row.isLive && !!row.scheduledKickoffAt && Date.parse(row.scheduledKickoffAt) > Date.now()));

  diagnostic.opportunities = opportunities.length;
  diagnostic.rated = opportunities.filter(
    (market) => market.model.probabilityBps !== null,
  ).length;
  diagnostic.priced = opportunities.filter(isPricedOpportunity).length;
  console.info("[markets-diagnostic]", JSON.stringify(diagnostic));

  return {
    opportunities,
    providers: cleanProviders,
    fetchedAt: providers[0]?.fetchedAt ?? new Date().toISOString(),
    fixtureMode,
    collectionKind: options.quoteOnly ? "quotes" : "full",
  };
}

function emptySnapshot(maxAgeMs = 10 * 60_000): MarketsPayload {
  const snapshot = snapshotMetadata(lastSnapshotObservation?.asOf ?? null, lastSnapshotObservation?.storedAt ?? 0, maxAgeMs);
  return { opportunities: [], providers: [], fetchedAt: snapshot.asOf ?? new Date().toISOString(), fixtureMode: false, stale: true, snapshot };
}
function observedPayload(payload: MarketsPayload, storedAt: number, maxAgeMs: number, includeArchived = false): MarketsPayload {
  const snapshot = snapshotMetadata(payload.fetchedAt, storedAt, maxAgeMs, Date.now(), Boolean(payload.stale));
  const now = Date.now();
  const visible = snapshot.status !== "unavailable" && (includeArchived || snapshot.eligible);
  // Old cache rows without a proven kickoff are not current pregame evidence.
  const opportunities = visible ? payload.opportunities.filter(row => !row.isLive &&
    !!row.scheduledKickoffAt && Date.parse(row.scheduledKickoffAt) > now) : [];
  return { ...payload, stale: !snapshot.eligible, snapshot, opportunities };
}

async function refreshSnapshot(options: MarketCollectionOptions = {}): Promise<MarketsPayload> {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      // The ten-minute lease is longer than the maximum invocation duration.
      // Neither a cold browser nor the scheduler can launch overlapping builds.
      const lease = await acquireJobLease("markets", 600);
      if (!lease) {
        const previous = await getMarketOpportunities();
        return { ...previous, stale: true };
      }
      try {
        return await withJobTelemetry("market-refresh", async () => {
        if (options.quoteOnly) await restoreSharedMarketSnapshot();
        const payload = await timedStage("compute", () => computeMarketOpportunities(options));
        metricCount("marketRows", payload.opportunities.length);
        if (!payload.opportunities.length) {
          metricOutcome("skipped", "empty-provider-snapshot");
          await lease.retryAfter(120);
          const previous = await getMarketOpportunities();
          return { ...previous, stale: true, snapshot: previous.snapshot ? { ...previous.snapshot, eligible: false, status: previous.snapshot.status === "fresh" ? "stale" : previous.snapshot.status } : undefined };
        }
        await timedStage("publish", () => persistSharedMarketSnapshot(payload));
        warmSnapshot = { payload, storedAt: Date.now() };
        lastSnapshotObservation = { asOf: payload.fetchedAt, storedAt: warmSnapshot.storedAt };
        return observedPayload(payload, warmSnapshot.storedAt, 10 * 60_000);
        });
      } catch (error) {
        await lease.retryAfter(120).catch(() => undefined);
        throw error;
      }
    })().finally(() => { refreshPromise = null; });
  }
  return refreshPromise;
}

export async function getMarketOpportunities(maxAgeMs = 10 * 60_000, includeArchived = false, forceRead = false): Promise<MarketsPayload> {
  // A timestamp predicate keeps unchanged compressed snapshots out of the worker.
  // Poll the lightweight index even while the previous snapshot is usable.
  await restoreSharedMarketSnapshot(forceRead);
  if (warmSnapshot && Date.now() - warmSnapshot.storedAt <= SNAPSHOT_RETENTION_MS) {
    const observed = observedPayload(warmSnapshot.payload, warmSnapshot.storedAt, maxAgeMs, includeArchived);
    return { ...observed, opportunities: observed.opportunities.filter(market => market.canonical?.family !== "moneyline" && market.canonical?.family !== "passing_interceptions") };
  }
  // Never serve an expired slate or start expensive computation on a read.
  return emptySnapshot(maxAgeMs);
}

let compactSnapshot: { payload: MarketsPayload; storedAt: number } | null = null;
let compactRead: Promise<void> | null = null;
let compactCheckedAt = 0;
export async function getBoardMarketOpportunities(maxAgeMs = 10 * 60_000): Promise<MarketsPayload> {
  const now = Date.now();
  if (now - compactCheckedAt >= 30_000 || !compactCheckedAt) {
    if (!compactRead) {
      compactCheckedAt = now;
      compactRead = (async () => {
        try {
          const rows = await getDb().execute(sql`
            SELECT g.stored_at AS global_at, b.stored_at,
              CASE WHEN b.stored_at = g.stored_at AND date_trunc('milliseconds', b.stored_at) > ${new Date(compactSnapshot?.storedAt ?? 0).toISOString()}::timestamptz THEN b.payload ELSE NULL END AS payload
            FROM market_feed_cache g LEFT JOIN market_feed_cache b ON b.id = ${BOARD_CACHE_ID}
            WHERE g.id='global' AND g.stored_at >= now() - make_interval(secs => ${SNAPSHOT_RETENTION_MS / 1000})
          `);
          const row = rows[0];
          if (!row) { compactSnapshot=null; return; }
          const storedAt = Date.parse(String(row.stored_at));
          if (!Number.isFinite(storedAt) || storedAt !== Date.parse(String(row.global_at))) { compactSnapshot=null; return; }
          if (row.payload == null) return;
          const payload = decodeSharedMarketSnapshot(row.payload);
          if (payload && Array.isArray(payload.opportunities) && Number.isFinite(storedAt) && storedAt <= Date.now()+60_000) {
            compactSnapshot = { payload, storedAt };
          }
        } catch { console.warn("[board-cache] read failed"); }
      })().finally(() => { compactRead = null; });
    }
  }
  if (compactRead) await compactRead;
  if (compactSnapshot && Date.now()-compactSnapshot.storedAt <= SNAPSHOT_RETENTION_MS) {
    const observed = observedPayload(compactSnapshot.payload, compactSnapshot.storedAt, maxAgeMs, true);
    return { ...observed, opportunities: observed.opportunities.filter(m => m.canonical?.family !== "moneyline" && m.canonical?.family !== "passing_interceptions") };
  }
  // Upgrade compatibility only: no write, no external collection.
  return compactBoardPayload(await getMarketOpportunities(maxAgeMs, true));
}

// The public scheduler only needs a few fields to decide if maintenance is due.
// Do not transfer the full market snapshot for a heartbeat.
export async function getMarketSnapshotSummary(maxAgeMs = 10 * 60_000) {
  try {
    const rows = await getDb().execute(sql`
      SELECT payload->'summary' AS summary, stored_at
      FROM market_feed_cache WHERE id = 'global'
        AND stored_at >= now() - make_interval(secs => ${SNAPSHOT_RETENTION_MS / 1000})
    `);
    const row = rows[0] as Record<string, unknown> | undefined;
    if (!row) return { ...summarizeMarketSnapshot(emptySnapshot(maxAgeMs)), stale: true, snapshot: emptySnapshot(maxAgeMs).snapshot };
    const storedAt = row.stored_at instanceof Date ? row.stored_at.getTime() : Date.parse(String(row.stored_at ?? ''));
    const summary = row.summary as ReturnType<typeof summarizeMarketSnapshot> | undefined;
    if (summary && Number.isFinite(storedAt) && storedAt <= Date.now() + 60_000 &&
        typeof summary.fetchedAt === 'string' && typeof summary.ratedCount === 'number' && Array.isArray(summary.providers)) {
      const snapshot = snapshotMetadata(summary.fetchedAt, storedAt, maxAgeMs);
      return { ...summary, ratedCount: snapshot.status === "expired" || snapshot.status === "unavailable" ? 0 : summary.ratedCount, stale: !snapshot.eligible, snapshot };
    }
    // Compatibility with old snapshots; the normal restore path upgrades them.
    const payload = await getMarketOpportunities(maxAgeMs);
    return { ...summarizeMarketSnapshot(payload), stale: Boolean(payload.stale), snapshot: payload.snapshot };
  } catch (error) {
    console.warn('[markets-cache] summary read failed', error);
    return { ...summarizeMarketSnapshot(emptySnapshot(maxAgeMs)), stale: true, snapshot: emptySnapshot(maxAgeMs).snapshot };
  }
}

export async function getFreshMarketOpportunities(options: MarketCollectionOptions = {}) {
  return refreshSnapshot(options);
}

function normalizeMatchupKey(value: string) {
  return value
    .split(/[^A-Za-z]+/)
    .map((team) => team.trim().toUpperCase())
    .filter(Boolean)
    .map((team) =>
      team === "WSH" ? "WAS" : team === "JAC" ? "JAX" : team === "LA" ? "LAR" : team,
    )
    .toSorted()
    .join("-");
}

function filterPayloadToMatchup(
  payload: MarketsPayload,
  matchup: string,
): MarketsPayload {
  return {
    ...payload,
    opportunities: payload.opportunities.filter(
      (market) =>
        normalizeMatchupKey(market.canonical?.matchup ?? "") === matchup,
    ),
  };
}

export async function getMarketOpportunitiesForMatchup(matchup: string): Promise<MarketsPayload> {
  const key = normalizeMatchupKey(matchup);
  const payload = await getMarketOpportunities();
  return key ? filterPayloadToMatchup(payload, key) : { ...payload, opportunities: [] };
}

export function marketKey(market: ProviderMarket) {
  return `${market.platform}:${market.platformMarketId}:${market.platformOutcomeId ?? "yes"}`;
}
