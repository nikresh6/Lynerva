import { after } from "next/server";
import { and, gte, lte, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { nflGames } from "@/db/schema";
import type { MarketsPayload } from "@/lib/markets/service";
import { createHash } from "node:crypto";
import { acquireJobLease } from "@/lib/background/job-lease";
import { persistMarkets } from "@/lib/markets/persist";
import { getMarketOpportunities, getFreshMarketOpportunities, getMarketSnapshotSummary } from "@/lib/markets/service";
import { currentNflSeason, refreshNflHistoryIfDue } from "@/lib/nfl/nflverse";
import { isPricedOpportunity } from "@/lib/markets/eligibility";
import {
  expectedRoi,
  lynervaScore,
  opportunityScore,
  riskReturn,
} from "@/lib/markets/math";
import type { MarketOpportunity, MarketSide } from "@/lib/markets/types";
import { filterAndSortMarkets, parseMarketFilters } from "@/lib/markets/filters";
import { marketMatchesSearchIntent, parseMarketSearchQuery } from "@/lib/markets/search";
import { resultsPickKey } from "@/lib/model/results-pick-key";
import { refreshWeeklyScorecards } from "@/lib/model/scorecard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
let lastMaintenanceQueuedAt = 0;
let lastPredictionQueuedAt = 0;
let lastScorecardQueuedAt = 0;
// Cache expansion by immutable source row and cache serialized pages per snapshot.
// Bounded memory prevents unique searches from filling a warm worker.
let expandedRows = new WeakMap<MarketOpportunity, MarketOpportunity[]>();
let expandedSnapshot = "";
const pageCache = new Map<string, { body: string; etag: string }>();
let pageCacheBytes = 0;
const recentPages = new Map<string, { at: number; page: {body: string; etag: string} }>();
const PAGE_CACHE_MAX_BYTES = 16 * 1024 * 1024;

function cachedResponse(request: Request, page: {body: string; etag: string}, stale: boolean, live: boolean) {
  // Public board data contains no account or tracker records. Cache only healthy snapshots.
  const headers = { "Cache-Control": stale ? "private, no-store" : live ? "public, max-age=10, s-maxage=15" : "public, max-age=20, s-maxage=45", ETag: page.etag, "Content-Type": "application/json" };
  return request.headers.get("if-none-match") === page.etag
    ? new Response(null, { status: 304, headers })
    : new Response(page.body, { headers });
}

function marketKey(market: MarketOpportunity) {
  return `${market.platform}:${market.platformMarketId}:${market.platformOutcomeId ?? "yes"}`;
}

function groupKey(market: MarketOpportunity) {
  const canonical = market.canonical;
  if (!canonical) return marketKey(market);
  return [
    canonical.matchup,
    canonical.family,
    canonical.subject ?? "",
    canonical.statistic ?? "",
    market.recommendedSide ?? "",
  ].join(":");
}

function sideFacingOpportunity(
  market: MarketOpportunity,
  side: MarketSide,
): MarketOpportunity | null {
  if (market.model.probabilityBps === null) return null;

  const priceBps = side === "yes" ? market.yesAskBps : market.noAskBps;
  if (priceBps === null || priceBps <= 0 || priceBps >= 10_000) return null;

  const probabilityBps =
    side === "yes"
      ? market.model.probabilityBps
      : 10_000 - market.model.probabilityBps;
  const edgeBps = probabilityBps - priceBps;
  const roi = expectedRoi(probabilityBps, priceBps);
  const spreadBps =
    side === "yes"
      ? market.yesAskBps !== null && market.yesBidBps !== null
        ? market.yesAskBps - market.yesBidBps
        : market.spreadBps
      : market.noAskBps !== null && market.noBidBps !== null
        ? market.noAskBps - market.noBidBps
        : market.spreadBps;
  const ageSeconds = Math.max(
    0,
    (Date.now() - new Date(market.updatedAt).getTime()) / 1_000,
  );
  const score = lynervaScore({
    probabilityBps,
    edgeBps,
    priceBps,
    expectedRoi: roi,
    reliabilityBps: market.model.reliabilityBps,
    seasonHits: market.model.evidence.seasonHits,
    seasonGames: market.model.evidence.seasonGames,
    last10Hits: market.model.evidence.last10Hits,
    sampleSize: market.model.evidence.sampleSize,
    roleAdjustedHitRateBps: market.model.components?.roleAdjustedHistoricalProbabilityBps ?? null,
    recommendedSide: side,
    liquidityCents: market.liquidityCents,
    volumeCents: market.volumeCents,
    spreadBps,
    ageSeconds,
  });

  return {
    ...market,
    recommendedSide: side,
    recommendedProbabilityBps: probabilityBps,
    executablePriceBps: priceBps,
    edgeBps,
    expectedRoi: roi,
    riskReturn: riskReturn(priceBps),
    spreadBps,
    opportunityScore: opportunityScore({
      edgeBps,
      priceBps,
      reliabilityBps: market.model.reliabilityBps,
      liquidityCents: market.liquidityCents,
      spreadBps,
      ageSeconds,
    }),
    lynervaScore: score?.score ?? null,
    scoreBreakdown: score?.breakdown ?? null,
  };
}

function expandOverUnderSides(market: MarketOpportunity) {
  const direction = market.canonical?.direction;
  if (direction !== "over" && direction !== "under") return [market];

  return (["yes", "no"] as const)
    .map((side) => sideFacingOpportunity(market, side))
    .filter((row): row is MarketOpportunity => row !== null);
}

function normalizeMatchup(value: string) {
  return value.toUpperCase().split(/[^A-Z]+/).filter(Boolean)
    .map(team => team === "WSH" ? "WAS" : team === "JAC" ? "JAX" : team === "LA" ? "LAR" : team)
    .toSorted().join("-");
}

function readList(value: string | null): string[] {
  try {
    const parsed: unknown = JSON.parse(value ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string").slice(0, 150) : [];
  } catch { return []; }
}

// Share the same bounded prediction selection for a newly published feed
// and for a previously published snapshot. A 15-minute heartbeat otherwise
// only sees stale snapshots, so its prediction persistence branch never runs.
async function persistPregameSnapshot(snapshot: MarketsPayload) {
  const pregame = snapshot.opportunities.filter(market => !market.isLive &&
    market.canonical && market.model.probabilityBps !== null && market.executablePriceBps !== null);
  const sorted = pregame.toSorted((a,b) => (b.lynervaScore ?? -1) - (a.lynervaScore ?? -1));
  // Reserve coverage for every upcoming game rather than letting Sunday drown out TNF.
  const counts = new Map<string, number>();
  const keep = sorted.filter(market => {
    const key = market.canonical?.matchup ?? "";
    if (market.canonical?.family === "moneyline") return true;
    const count = counts.get(key) ?? 0;
    if (count >= 10) return false;
    counts.set(key, count + 1);
    return true;
  }).slice(0, 160);
  await persistMarkets({ ...snapshot, opportunities: keep }, { snapshotOnly: true });
}
type MarketWindow = "idle" | "early" | "near-or-live";
let scheduledWindow: { checkedAt: number; window: MarketWindow } | null = null;
async function marketWindow(): Promise<MarketWindow> {
  const now = Date.now();
  if (scheduledWindow && now - scheduledWindow.checkedAt < 120_000) return scheduledWindow.window;
  const rows = await getDb().select({ kickoffAt: nflGames.kickoffAt }).from(nflGames)
    .where(and(eq(nflGames.seasonType, "REG"),
      gte(nflGames.kickoffAt, new Date(now - 5 * 60 * 60_000)),
      lte(nflGames.kickoffAt, new Date(now + 12 * 60 * 60_000)))).limit(32);
  // Preserve the faster cadence whenever a game could be live or is close
  // to kickoff. Otherwise two 15-minute heartbeats share one market build.
  const window: MarketWindow = !rows.length ? "idle" :
    rows.some(row => row.kickoffAt.getTime() <= now + 2 * 60 * 60_000) ? "near-or-live" : "early";
  scheduledWindow = { checkedAt: now, window };
  return window;
}

async function readBoard(request: Request) {
  const params = new URL(request.url).searchParams;
  const board = params.get("board") === "1";
  const live = params.get("live") === "1";
  const game = normalizeMatchup(params.get("game") ?? "");
  const limit = Math.min(300, Math.max(30, Math.floor(Number(params.get("limit")) || 30)));
  // Pregame pages can rely on the five-minute background model refresh. Live
  // pages keep a much tighter refresh budget for score and pace context.
  const maxAgeMs = live ? 5 * 60_000 : 10 * 60_000;
  // Scheduled bare requests use only a small summary. Interactive reads still
  // load the full feed to preserve filtering, sorting, and market detail.
  const maintenanceRead = !board && params.get("full") !== "1";
  // A recently serialized public page can be returned without a database
  // round trip or loading the entire compressed market feed.
  const queryKey = JSON.stringify([...params.entries()].sort(([a],[b]) => a.localeCompare(b)));
  const early = board ? recentPages.get(queryKey) : undefined;
  if (early && Date.now() - early.at < (live ? 15_000 : 45_000)) return cachedResponse(request, early.page, false, live);
  const summary = maintenanceRead ? await getMarketSnapshotSummary(maxAgeMs) : null;
  const payload = maintenanceRead ? null : await getMarketOpportunities(maxAgeMs);
  const ageMs = Date.now() - Date.parse(summary?.fetchedAt ?? payload!.fetchedAt);
  const stale = summary?.stale ?? Boolean(payload?.stale);
  const ratedCount = summary?.ratedCount ?? payload!.opportunities.length;
  const needsRescue = !ratedCount || (stale && ageMs > 15 * 60_000);
  if ((maintenanceRead ? stale || !ratedCount : needsRescue) &&
      Date.now() - lastMaintenanceQueuedAt > 60_000) {
    lastMaintenanceQueuedAt = Date.now();
    // Next after() keeps the invocation alive after sending the quick response.
    // Persistent leases prevent concurrent clients from running duplicate work.
    after(async () => {
      try { await refreshNflHistoryIfDue(currentNflSeason()); }
      catch (error) { console.error("[nflverse-maintenance] failed", error); }
      try {
        // A scheduler heartbeat should not build thousands of markets on an
        // idle weekday. Interactive rescue still works on demand.
        if (maintenanceRead) {
          const window = await marketWindow();
          if (window === "idle") return;
          // Leave interactive rescue and live/near-kickoff cadence unchanged.
          // A 25-minute threshold on the 15-minute heartbeat gives a roughly
          // 30-minute cycle, within the 35-minute shared snapshot lifetime.
          if (window === "early" && ratedCount > 0 &&
              Number.isFinite(ageMs) && ageMs >= 0 && ageMs < 25 * 60_000) return;
        }
        const snapshot = await getFreshMarketOpportunities();
        if (!snapshot.stale && snapshot.opportunities.length) {
          const lease = await acquireJobLease("market-predictions", 600);
          if (lease) {
            try { await persistPregameSnapshot(snapshot); }
            catch (error) {
              await lease.retryAfter(120).catch(() => undefined);
              throw error;
            }
          }
        }
      } catch (error) { console.error("[market-maintenance] failed", error); }
    });
  }
  // Persist the actual recent pregame snapshot separately from the read response.
  // The public warmer replaced the old scheduler but was not recording predictions.
  if ((maintenanceRead || needsRescue) && !stale && ratedCount && Date.now() - lastPredictionQueuedAt > 60_000) {
    lastPredictionQueuedAt = Date.now();
    after(async () => {
      const lease = await acquireJobLease("market-predictions", 600);
      if (!lease) return;
      try {
        // Acquire the persistent lease before downloading any market data.
        const snapshot = payload ?? await getMarketOpportunities(maxAgeMs);
        if (snapshot.stale || !snapshot.opportunities.length) {
          await lease.retryAfter(120);
          return;
        }
        await persistPregameSnapshot(snapshot);
      } catch (error) {
        await lease.retryAfter(120).catch(() => undefined);
        console.error("[market-prediction-persistence] failed", error);
      }
    });
  }
  // The scheduler calls the bare route and only needs health metadata. Do not
  // expand every alternate line, score both sides or serialize the full board.
  if (summary) {
    // Existing external heartbeat also drives the small, leased scorecard job.
    if (Date.now() - lastScorecardQueuedAt >= 60_000) {
      lastScorecardQueuedAt = Date.now();
      after(async () => { try { await refreshWeeklyScorecards(); } catch (error) { console.error("[scorecard-heartbeat] failed", error); } });
    }
    return Response.json({ ...summary, displayedCount: Math.min(30, summary.ratedCount) },
      { headers: { "Cache-Control": "no-store" } });
  }
  if (!payload) return Response.json({ error: "Market snapshot unavailable" }, { status: 503 });
  const etag = `W/"markets-${payload.fetchedAt}"`;

  if (!board && request.headers.get("if-none-match") === etag) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        "Cache-Control": "no-store, max-age=0",
      },
    });
  }

  // Discard old prepared pages on each new snapshot, not each request.
  if (expandedSnapshot !== payload.fetchedAt) {
    expandedSnapshot = payload.fetchedAt;
    expandedRows = new WeakMap();
    pageCache.clear();
    recentPages.clear();
    pageCacheBytes = 0;
  }
  const cacheKey = board && payload.opportunities.length
    ? JSON.stringify([payload.fetchedAt, Boolean(payload.stale), [...params.entries()].sort(([a],[b]) => a.localeCompare(b))])
    : null;
  const hit = cacheKey ? pageCache.get(cacheKey) : undefined;
  if (hit) return cachedResponse(request, hit, Boolean(payload.stale), live);

  const filters = parseMarketFilters(Object.fromEntries(params));
  const scoped = board ? payload.opportunities.filter(market =>
    (!game || normalizeMatchup(market.canonical?.matchup ?? "") === game) &&
    (filters.status === "all" || (filters.status === "live") === market.isLive)
  ) : payload.opportunities;
  const rated = scoped.filter(
    (market) => market.model.probabilityBps !== null,
  );
  const priced = rated.filter(isPricedOpportunity);
  let selected = priced.flatMap(market => {
    const existing = expandedRows.get(market);
    if (existing) return existing;
    const rows = expandOverUnderSides(market).filter(isPricedOpportunity);
    expandedRows.set(market, rows);
    return rows;
  });
  let totalGroups = new Set(selected.map(groupKey)).size;
  if (board) {
    const intent = parseMarketSearchQuery(filters.query);
    const stars = new Set(readList(params.get("stars")));
    const resultsOnly = params.get("results") === "1";
    const roster = params.has("roster") ? new Set(readList(params.get("roster"))) : null;
    const browse = filters.family === "moneyline" || Boolean(intent.normalized) || Boolean(game);
    selected = selected.filter(market => {
      const key = resultsPickKey({ platform: market.platform, platformMarketId: market.platformMarketId,
        platformOutcomeId: market.platformOutcomeId, side: market.recommendedSide });
      return (resultsOnly ? stars.has(key) : browse || (market.edgeBps ?? 0) > 0) &&
        (!intent.normalized || marketMatchesSearchIntent(market, intent, roster));
    });
    const sorted = filterAndSortMarkets(selected, { ...filters, query: "" });
    const groups = new Map<string, MarketOpportunity[]>();
    for (const market of sorted) {
      const key = resultsOnly ? resultsPickKey({ platform: market.platform, platformMarketId: market.platformMarketId,
        platformOutcomeId: market.platformOutcomeId, side: market.recommendedSide }) : groupKey(market);
      const group = groups.get(key) ?? [];
      group.push(market);
      groups.set(key, group);
    }
    totalGroups = groups.size;
    selected = [...groups.values()].slice(0, limit).flat();
  }
  const opportunities = selected.map((market) => ({
      ...market,
      resolutionRules: null,
      model: {
        ...market.model,
        factors: [],
      },
    }));

  const body = {
      opportunities,
      providers: payload.providers.map((provider) => ({
        provider: provider.provider,
        count: payload.opportunities.filter(
          (market) => market.platform === provider.provider,
        ).length,
        fetchedAt: provider.fetchedAt,
        error: provider.error,
      })),
      ratedCount: rated.length,
      displayedCount: board ? Math.min(limit, totalGroups) : Math.min(30, totalGroups),
      totalGroups,
      fetchedAt: payload.fetchedAt,
      stale: payload.stale ?? false,
      snapshot: payload.snapshot,
    };
  if (cacheKey) {
    const serialized = JSON.stringify(body);
    const page = { body: serialized, etag: `W/"board-${createHash("sha256").update(serialized).digest("hex").slice(0, 24)}"` };
    const bytes = Buffer.byteLength(serialized);
    if (bytes <= PAGE_CACHE_MAX_BYTES) {
      while (pageCache.size >= 12 || pageCacheBytes + bytes > PAGE_CACHE_MAX_BYTES) {
        const oldest = pageCache.keys().next().value;
        if (oldest === undefined) break;
        pageCacheBytes -= Buffer.byteLength(pageCache.get(oldest)!.body);
        const evicted = pageCache.get(oldest);
        pageCache.delete(oldest);
        for (const [key, value] of recentPages) if (value.page === evicted) recentPages.delete(key);
      }
      pageCache.set(cacheKey, page);
      pageCacheBytes += bytes;
      if (!payload.stale) recentPages.set(queryKey, { at: Date.now(), page });
    }
    return cachedResponse(request, page, Boolean(payload.stale), live);
  }
  return Response.json(body, {
      headers: {
        // Injury and lineup context can change minutes before kickoff. Do not
        // let an edge cache keep serving a pre-news model after the server has
        // already recomputed it.
        "Cache-Control": "no-store, max-age=0",
        ...(board ? {} : { ETag: etag }),
      },
    },
  );
}

let routeSample = 0;
export async function GET(request: Request) {
  const start = performance.now();
  const cold = routeSample === 0;
  const sample = cold || ++routeSample % 20 === 0;
  if (cold) routeSample = 1;
  const reply = await readBoard(request);
  const duration = Math.round(performance.now() - start);
  reply.headers.set("Server-Timing", "huddlemark;dur=" + duration);
  if (sample || duration > 1000 || reply.status >= 500) {
    const params = new URL(request.url).searchParams;
    console.info("[huddlemark-route]", JSON.stringify({ route: params.get("board") === "1" ? "board" : "markets-summary-or-full", cold, durationMs: duration, status: reply.status, conditional: reply.status === 304 }));
  }
  return reply;
}
