import type { MarketOpportunity } from "./types";
import type { MarketsPayload } from "./service";
import { filterAndSortMarkets, parseMarketFilters } from "./filters";
import { isPricedOpportunity } from "./eligibility";
import {isInspectableOpportunity} from "./archive-policy";
import { marketMatchesSearchIntent, parseMarketSearchQuery } from "./search";
import { resultsPickKey } from "@/lib/model/results-pick-key";

export const BOARD_CACHE_ID = "global:board:v1";
export function compactBoardRow(row: MarketOpportunity): MarketOpportunity {
  const x = row.model.components;
  const e = row.model.evidence;
  return {
    ...row, resolutionRules: null, scoreMovement: undefined,
    model: {
      probabilityBps: row.model.probabilityBps, reliabilityBps: row.model.reliabilityBps,
      version: row.model.version, factors: [],
      evidence: { last5Hits: e.last5Hits, last10Hits: e.last10Hits, seasonHits: e.seasonHits, seasonGames: e.seasonGames, sampleSize: e.sampleSize },
      ...(x ? { components: {
        consensusProjection: x.consensusProjection, consensusProbabilityBps: x.consensusProbabilityBps,
        statisticalProbabilityBps: x.statisticalProbabilityBps, contextAdjustmentBps: x.contextAdjustmentBps,
        projectionSourceCount: x.projectionSourceCount, roleAdjustedHistoricalProbabilityBps: x.roleAdjustedHistoricalProbabilityBps,
        injuryRisk: x.injuryRisk, learnedCalibrationSample: x.learnedCalibrationSample,
        learnedCalibrationActive: x.learnedCalibrationActive, projectionSeason: x.projectionSeason, projectionWeek: x.projectionWeek,
      }} : {}),
    },
  };
}
export function compactBoardPayload(payload: MarketsPayload): MarketsPayload {
  return { ...payload, opportunities: payload.opportunities.map(compactBoardRow),
    providers: payload.providers.map(p => ({ ...p, markets: [] })) };
}
export function groupKey(m: MarketOpportunity) {
  const c = m.canonical;
  return c ? [c.matchup,c.family,c.subject,c.statistic ?? "",m.recommendedSide ?? ""].join(":") :
    [m.platform,m.platformMarketId,m.platformOutcomeId ?? "yes",m.recommendedSide ?? ""].join(":");
}
export function starKey(m: MarketOpportunity) {
  return resultsPickKey({ platform:m.platform, platformMarketId:m.platformMarketId, platformOutcomeId:m.platformOutcomeId, side:m.recommendedSide });
}
function matchup(value: string) {
  return value.toUpperCase().split(/[^A-Z]+/).filter(Boolean)
    .map(t => t==="WSH"?"WAS":t==="JAC"?"JAX":t==="LA"?"LAR":t).sort().join("-");
}
function readList(value: string | null) {
  try { const parsed:unknown=JSON.parse(value ?? "[]"); return Array.isArray(parsed) ? parsed.filter((v):v is string=>typeof v==="string").slice(0,150) : []; } catch { return []; }
}
// Limit groups, not contracts. Alternate lines and individually starred selections
// are preserved. All query-dependent work is performed on compact rows.
export function selectBoard(rows: MarketOpportunity[], params: URLSearchParams, stale: boolean) {
  const f = parseMarketFilters(Object.fromEntries(params));
  const game = matchup(params.get("game") ?? "");
  const intent = parseMarketSearchQuery(f.query);
  const starred = params.get("results")==="1";
  const stars = new Set(readList(params.get("stars")));
  const roster = params.has("roster") ? new Set(readList(params.get("roster"))) : null;
  const browse = f.family==="moneyline" || Boolean(intent.normalized) || Boolean(game);
  const scoped = rows.filter(m => (!game || matchup(m.canonical?.matchup ?? "")===game) &&
    (f.status==="all" || (f.status==="live")===m.isLive));
  const filtered = scoped.filter(m=> (stale?isInspectableOpportunity(m):isPricedOpportunity(m)) &&
    (starred ? stars.has(starKey(m)) : stale || browse || (m.edgeBps ?? 0)>0) &&
    (!intent.normalized || marketMatchesSearchIntent(m,intent,roster)));
  const groups = new Map<string,MarketOpportunity[]>();
  for (const row of filterAndSortMarkets(filtered,{...f,query:""})) {
    const key = starred ? starKey(row) : groupKey(row);
    const group = groups.get(key) ?? [];
    group.push(row); groups.set(key,group);
  }
  const limit = Math.min(300,Math.max(12,Math.floor(Number(params.get("limit"))||12)));
  return { opportunities:[...groups.values()].slice(0,limit).flat(), totalGroups:groups.size,
    displayedCount:Math.min(limit,groups.size), ratedCount:scoped.length };
}
export function normalizedBoardQuery(params: URLSearchParams) {
  const allowed = ["board","live","game","limit","q","platform","status","type","side","sort","results","stars","roster","priceMin","priceMax","modelMin","edgeMin","liquidityMin","hitRateMin"];
  const out = new URLSearchParams();
  for (const key of allowed) {
    const value = params.get(key);
    if (value !== null) out.set(key, key==="stars" || key==="roster" ? JSON.stringify([...new Set(readList(value))].sort()) : value);
  }
  out.sort(); return out.toString();
}
