import { createHash } from "node:crypto";
import { getBoardMarketOpportunities, getMarketSnapshotSummary } from "@/lib/markets/snapshot-store";
import { isPricedOpportunity } from "@/lib/markets/eligibility";
import {isInspectableOpportunity} from "@/lib/markets/archive-policy";
import type { MarketOpportunity } from "@/lib/markets/types";
import { expandOverUnderSides } from "@/lib/markets/client-payload";
import { groupKey, normalizedBoardQuery, selectBoard } from "@/lib/markets/board-read-model";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;
// Cache expansion by immutable source row and cache serialized pages per snapshot.
// Bounded memory prevents unique searches from filling a warm worker.
let expandedRows = new WeakMap<MarketOpportunity, MarketOpportunity[]>();
let expandedSnapshot = "";
const pageCache = new Map<string, { body: string; etag: string }>();
let pageCacheBytes = 0;
const PAGE_CACHE_MAX_BYTES = 4 * 1024 * 1024;

function cachedResponse(request: Request, page: {body: string; etag: string}, stale: boolean, live: boolean) {
  // Public board data contains no account or tracker records. Cache only healthy snapshots.
  const headers = { "Cache-Control": stale ? "private, no-store" : live ? "public, max-age=10, s-maxage=15" : "public, max-age=20, s-maxage=45", ETag: page.etag, "Content-Type": "application/json", ...(request.headers.get("if-none-match") === page.etag ? {} : { "Content-Length": String(Buffer.byteLength(page.body)) }) };
  return request.headers.get("if-none-match") === page.etag
    ? new Response(null, { status: 304, headers })
    : new Response(page.body, { headers });
}

async function readBoard(request: Request) {
  const params = new URL(request.url).searchParams;
  const board = params.get("board") === "1";
  const live = params.get("live") === "1";
  if (request.url.length > 16000) return Response.json({ error: "Query too long" }, { status: 414 });
  // Public requests are reads only. Saved pregame observations remain inspectable
  // on the board, but a stale observation is never offered to the builder.
  const maxAgeMs = live ? 5 * 60_000 : 10 * 60_000;
  const maintenanceRead = !board && params.get("full") !== "1";
  const summary = maintenanceRead ? await getMarketSnapshotSummary(maxAgeMs) : null;
  const observation=maintenanceRead?null:await getBoardMarketOpportunities(maxAgeMs);
  // Builder/tracker need scalar model inputs, not raw historical arrays.
  const payload=observation&&!board&&observation.stale?{...observation,opportunities:[]}:observation;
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
    ? JSON.stringify([payload.fetchedAt, payload.snapshot?.status ?? Boolean(payload.stale), payload.opportunities.length, normalizedBoardQuery(params)])
    : null;
  const hit = cacheKey ? pageCache.get(cacheKey) : undefined;
  if (hit) return cachedResponse(request, hit, Boolean(payload.stale), live);

  const rated = payload.opportunities.filter(market => market.model.probabilityBps !== null);
  const priced = rated.filter(payload.stale&&board?isInspectableOpportunity:isPricedOpportunity);
  // Preserve the captured side and original score in historical mode.
  const expanded = payload.stale&&board?priced:priced.flatMap(market => {
    const existing = board ? expandedRows.get(market) : undefined;
    if (existing) return existing;
    const rows = expandOverUnderSides(market, Date.parse(payload.fetchedAt)).filter(isPricedOpportunity);
    if (board) expandedRows.set(market, rows);
    return rows;
  });
  const result = board ? selectBoard(expanded, params, Boolean(payload.stale)) :
    { opportunities: expanded, totalGroups: new Set(expanded.map(groupKey)).size, ratedCount: rated.length, displayedCount: Math.min(30,new Set(expanded.map(groupKey)).size) };
  const selected = result.opportunities;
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
      ratedCount: result.ratedCount,
      displayedCount: result.displayedCount,
      totalGroups: result.totalGroups,
      fetchedAt: payload.fetchedAt,
      stale: payload.stale ?? false,
      snapshot: payload.snapshot,
    };
  if (cacheKey) {
    const serialized = JSON.stringify(body);
    const page = { body: serialized, etag: `W/"board-${createHash("sha256").update(serialized).digest("hex").slice(0, 24)}"` };
    const bytes = Buffer.byteLength(serialized);
    if (bytes <= PAGE_CACHE_MAX_BYTES) {
      while (pageCache.size >= 16 || pageCacheBytes + bytes > PAGE_CACHE_MAX_BYTES) {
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
  const serialized=JSON.stringify(body);
  return new Response(serialized, {
      headers: {"Content-Type":"application/json","Content-Length":String(Buffer.byteLength(serialized)),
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
  let reply:Response;
  try{reply=await readBoard(request);}catch{reply=Response.json({error:"Saved research temporarily unavailable"},{status:503,headers:{"Cache-Control":"no-store"}}); }
  const duration = Math.round(performance.now() - start);
  reply.headers.set("Server-Timing", "huddlemark;dur=" + duration);
  if (sample || duration > 1000 || reply.status >= 500) {
    const params = new URL(request.url).searchParams;
    console.info("[huddlemark-route]", JSON.stringify({ route: params.get("board") === "1" ? "board" : "markets-summary-or-full", cold, durationMs: duration, status: reply.status, conditional: reply.status === 304, responseBytes: Number(reply.headers.get("Content-Length") ?? 0) || null }));
  }
  return reply;
}
