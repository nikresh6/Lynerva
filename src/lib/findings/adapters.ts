// Turns a live market or a stored prediction row into the same Evidence shape.
// Nothing is filled in: a field that was not recorded stays null.
import { opportunityForGame } from "@/lib/model/role-aware-history";
import type { MarketFamily, MarketOpportunity } from "@/lib/markets/types";
import type { Evidence } from "./types";

const PROP_FAMILIES = new Set<string>([
  "passing_yards", "passing_touchdowns", "passing_interceptions", "rushing_yards", "rushing_touchdowns",
  "receiving_yards", "receiving_touchdowns", "receptions", "longest_reception", "touchdowns", "fantasy_points",
]);

const SOURCE_NAMES: Record<string, string> = {
  fantasypros: "FantasyPros", numberfire: "numberFire", espn: "ESPN", cbs: "CBS",
  rotoballer: "RotoBaller", sleeper: "Sleeper", covers: "Covers", dimers: "Dimers",
};
const sourceName = (id: string) => SOURCE_NAMES[id] ?? id;

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const bps = (v: unknown) => (num(v) === null ? null : num(v)! / 10_000);

/** Player props only. Game markets have different evidence and no templates yet. */
export function fromOpportunity(market: MarketOpportunity): Evidence | null {
  const { canonical, model } = market;
  if (!canonical?.subject || !PROP_FAMILIES.has(canonical.family)) return null;
  const c = model.components;
  const week = c?.projectionWeek ?? null;
  const all = model.evidence.recentGames ?? [];
  const season = c?.projectionSeason ?? all[0]?.season ?? new Date(market.updatedAt).getUTCFullYear();
  // Only games before the one being predicted.
  const games = all
    .filter((g) => week === null || g.season < season || g.week < week)
    .sort((a, b) => b.season - a.season || b.week - a.week)
    .map((g) => ({
      season: g.season, week: g.week, value: g.value, opponent: g.opponent ?? null,
      workload: opportunityForGame(canonical.family as MarketFamily, g),
    }));
  const team = all[0]?.team;
  const teams = canonical.matchup?.split("-") ?? [];
  const opponent = team && teams.includes(team) ? teams.find((t) => t !== team) ?? null : null;
  const playChance = bps(c?.injuryPlayProbabilityBps);
  return {
    player: canonical.subject, season, week, family: canonical.family,
    line: canonical.threshold, direction: canonical.direction, opponent,
    modelProbability: bps(model.probabilityBps), marketPrice: bps(market.yesAskBps),
    projection: num(c?.consensusProjection), rawProjection: num(c?.rawConsensusProjection),
    sources: (c?.projectionSources ?? []).map((s) => ({ name: sourceName(s.source), value: s.value })),
    sourceCount: c?.projectionSourceCount ?? 0,
    stdDev: num(c?.projectionStdDev),
    consensusProbability: bps(c?.consensusProbabilityBps),
    statisticalProbability: bps(c?.statisticalProbabilityBps),
    preInjuryProbability: bps(c?.preInjuryProbabilityBps),
    injury: c?.injuryStatus && playChance !== null ? { status: c.injuryStatus, playChance } : null,
    historyGames: model.evidence.sampleSize,
    recentWorkload: num(c?.roleRecentOpportunity), priorWorkload: num(c?.rolePriorOpportunity),
    games,
  };
}

export type StoredRow = { family: string; direction: string; features: Record<string, unknown>; priceBps?: number | null };

/** The YES side's price. A NO order's price implies the rest. */
function storedPrice({ features, priceBps }: StoredRow) {
  const paid = bps(priceBps);
  if (paid === null || !features.recommendedSide) return bps(features.yesAskBps);
  return features.recommendedSide === "no" ? Math.round((1 - paid) * 10_000) / 10_000 : paid;
}

/** For rows saved before findings were stored: only what `features` holds. */
export function fromStored(row: StoredRow): Evidence | null {
  const f = row.features;
  if (typeof f.subject !== "string" || !f.subject || !PROP_FAMILIES.has(row.family)) return null;
  const points = typeof f.projectionSourcesJson === "string"
    ? (JSON.parse(f.projectionSourcesJson) as Array<{ source: string; value: number }>)
    : [];
  return {
    player: f.subject, season: num(f.projectionSeason) ?? 2026, week: num(f.projectionWeek),
    family: row.family, line: num(f.threshold), direction: row.direction, opponent: null,
    modelProbability: bps(f.modelYesProbabilityBps), marketPrice: storedPrice(row),
    projection: num(f.consensusProjection), rawProjection: null,
    sources: points.map((p) => ({ name: sourceName(p.source), value: p.value })),
    sourceCount: num(f.projectionSourceCount) ?? points.length,
    stdDev: num(f.projectionStdDev),
    consensusProbability: bps(f.consensusProbabilityBps),
    statisticalProbability: bps(f.statisticalProbabilityBps),
    preInjuryProbability: null, injury: null,
    historyGames: num(f.historicalSampleSize) ?? 0,
    recentWorkload: null, priorWorkload: null, games: [],
  };
}
