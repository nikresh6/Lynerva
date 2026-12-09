import { createHash } from "node:crypto";
import { getMarketOpportunities, getMarketSnapshotSummary } from "@/lib/markets/service";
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

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
// Cache expansion by immutable source row and cache serialized pages per snapshot.
// Bounded memory prevents unique searches from filling a warm worker.
let expandedRows = new WeakMap<MarketOpportunity, MarketOpportunity[]>();
let expandedSnapshot = "";
const pageCache = new Map<string, { body: string; etag: string }>();
let pageCacheBytes = 0;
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

async function readBoard(request: Request) {
  const params = new URL(request.url).searchParams;
  const board = params.get("board") === "1";
  const live = params.get("live") === "1";
  const game = normalizeMatchup(params.get("game") ?? "");
  const limit = Math.min(300, Math.max(30, Math.floor(Number(params.get("limit")) || 30)));
  // Public requests are reads only. Saved pregame observations remain inspectable
  // on the board, but a stale observation is never offered to the builder.
  const maxAgeMs = live ? 5 * 60_000 : 10 * 60_000;
  const maintenanceRead = !board && params.get("full") !== "1";
  const summary = maintenanceRead ? await getMarketSnapshotSummary(maxAgeMs) : null;
  const payload = maintenanceRead ? null : await getMarketOpportunities(maxAgeMs, board && !live);
  if (summary) return Response.json({ ...summary, displayedCount: Math.min(30, summary.ratedCount) }, { headers: { "Cache-Control": "no-store" } });
  if (!payload) return Response.json({ error: "Market snapshot unavailable" }, { status: 503 });
  const etag = `W/"markets-${payload.fetchedAt}-${payload.opportunities.length}-${Boolean(payload.stale)}"`;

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
    pageCacheBytes = 0;
  }
  const cacheKey = board && payload.opportunities.length
    ? JSON.stringify([payload.fetchedAt, Boolean(payload.stale), payload.opportunities.length, [...params.entries()].sort(([a],[b]) => a.localeCompare(b))])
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
      return (resultsOnly ? stars.has(key) : payload.stale || browse || (market.edgeBps ?? 0) > 0) &&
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
        pageCache.delete(oldest);
      }
      pageCache.set(cacheKey, page);
      pageCacheBytes += bytes;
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
