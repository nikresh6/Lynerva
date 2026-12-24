/**
 * The private version's projection: outside sites and Huddlemark, weighted per statistic by how close each one has been.
 * Pure. Owner only, because the outside numbers are personal copies. The public site never reads any of this.
 */
import { mean, normalize, quantile, type Pmf } from "@/lib/independent/pmf";
import type { PlayerStat } from "./types";

export const MIX_VERSION = "source-mix-v1";
export const MIX_KEY = "desk:mix", MIX_RESULTS_KEY = "desk:mix:results";
export const mixWeekKey = (season: number, week: number) => `desk:mix:${season}-${week}`;

export const OURS = "huddlemark";
/** The sources in the mix. The outside ones are read once a day, and every six hours on game days. */
export const MIX_SOURCES = [OURS, "fantasypros", "rotoballer"] as const;
export type MixSource = (typeof MIX_SOURCES)[number];
export type OutsideSource = Exclude<MixSource, typeof OURS>;
export const SOURCE_NAME: Record<string, string> = {
  huddlemark: "Huddlemark", fantasypros: "FantasyPros", rotoballer: "RotoBaller", numberfire: "numberFire", espn: "ESPN",
  cbs: "CBS Sports", sleeper: "Sleeper", covers: "Covers", dimers: "Dimers",
};

export const MIX_STATS = ["passing_yards", "passing_touchdowns", "passing_interceptions", "rushing_yards", "rushing_touchdowns", "receiving_yards", "receiving_touchdowns", "receptions", "touchdowns"] as const;
export type MixStat = (typeof MIX_STATS)[number];
export const MIX_STAT_NAME: Record<MixStat, string> = {
  passing_yards: "Passing yards", passing_touchdowns: "Passing TDs", passing_interceptions: "Interceptions", rushing_yards: "Rushing yards", rushing_touchdowns: "Rushing TDs",
  receiving_yards: "Receiving yards", receiving_touchdowns: "Receiving TDs", receptions: "Receptions", touchdowns: "Any touchdown",
};
export const MIX_STAT: Record<PlayerStat, MixStat> = {
  passingYards: "passing_yards", passingTds: "passing_touchdowns", interceptions: "passing_interceptions", rushingYards: "rushing_yards",
  receivingYards: "receiving_yards", receptions: "receptions", anyTd: "touchdowns",
};

/** One projection in its own units: whole-number stats need more places than yards. */
export const sourceValue = (stat: MixStat, v: number) => v.toFixed(stat.endsWith("yards") || stat === "receptions" ? 1 : 2);

export type Values = Partial<Record<string, number>>;
/** One finished player-game: what each source said, and what happened. */
export type Graded = { week: number; name: string; stat: MixStat; said: Values; actual: number };
export type Weights = Record<MixSource, number>;

/** Typical miss. Squared first, so a source cannot look good on touchdowns by always saying zero. */
export const typicalMiss = (rows: readonly Graded[], source: string) => rows.length ? Math.sqrt(rows.reduce((a, r) => a + (r.said[source]! - r.actual) ** 2, 0) / rows.length) : null;

/** A source 10% closer than another earns about a third more weight. */
const POWER = 3;
/** Shared games where the record counts half. It never counts more than three quarters. */
const HALF = 100, MOST = 0.75;

/** Weights for one statistic. Sources are compared on the same players and weeks, so covering easy players earns nothing. */
export function learnWeights(rows: readonly Graded[], stat: MixStat): { weights: Weights; games: number; miss: Record<MixSource, number | null> } {
  const shared = rows.filter((r) => r.stat === stat && MIX_SOURCES.every((s) => r.said[s] !== undefined));
  const miss = Object.fromEntries(MIX_SOURCES.map((s) => [s, typicalMiss(shared, s)])) as Record<MixSource, number | null>;
  const trust = Math.min(MOST, shared.length / (shared.length + HALF)), even = 1 / MIX_SOURCES.length;
  const closeness = MIX_SOURCES.map((s) => (miss[s] === null ? 1 : Math.max(miss[s]!, 1e-6) ** -POWER)), sum = closeness.reduce((a, b) => a + b, 0);
  return { games: shared.length, miss, weights: Object.fromEntries(MIX_SOURCES.map((s, i) => [s, (1 - trust) * even + (trust * closeness[i]!) / sum])) as Weights };
}

export type MixPart = { source: MixSource; value: number; weight: number; at: string };
/** The weighted average of the sources that have a number for this player. Null without at least one outside number. */
export function mixMean(weights: Weights, said: readonly Omit<MixPart, "weight">[]): { mean: number; parts: MixPart[] } | null {
  if (!said.some((s) => s.source !== OURS) || !said.some((s) => s.source === OURS)) return null;
  const sum = said.reduce((a, s) => a + weights[s.source], 0);
  const parts = said.map((s) => ({ ...s, weight: weights[s.source] / sum }));
  return { mean: parts.reduce((a, s) => a + s.value * s.weight, 0), parts };
}

/** An outside number older than this is left out: it predates the latest news. */
export const MAX_OUTSIDE_AGE_MS = 48 * 3_600_000;

/** Sources further apart than this usually disagree about who is playing, so the market carries no grade. */
export const FAR_APART = 2.5;
export const farApart = (ours: number, mixed: number) => ours <= 0 || mixed / ours > FAR_APART || mixed / ours < 1 / FAR_APART;

/** Yards: every outcome is stretched by the same share. */
function stretch(d: Pmf, by: number): Pmf {
  const above = (t: number) => d.p.reduce((a, q, i) => a + q * Math.min(1, Math.max(0, d.offset + i + 0.5 - t)), 0);
  const lo = Math.floor((d.offset - 0.5) * by), hi = Math.ceil((d.offset + d.p.length - 0.5) * by), p: number[] = [];
  let prev = above((lo - 0.5) / by);
  for (let k = lo; k <= hi; k += 1) { const next = above((k + 0.5) / by); p.push(Math.max(0, prev - next)); prev = next; }
  return normalize({ offset: lo, p });
}
/** Counts: outcomes are reweighted, so zero touchdowns stays possible and nothing lands between whole numbers. */
function tilt(d: Pmf, to: number): Pmf {
  let lo = -12, hi = 12, out = d;
  for (let i = 0; i < 60; i += 1) {
    const mid = (lo + hi) / 2;
    out = normalize({ offset: d.offset, p: d.p.map((q, k) => q * Math.exp(mid * k)) });
    if (mean(out) < to) lo = mid; else hi = mid;
  }
  return out;
}
/** Our distribution, moved so its average is the mixed projection. */
export function moveTo(d: Pmf, to: number, stat: PlayerStat): Pmf {
  const from = mean(d);
  if (from <= 0 || to <= 0 || Math.abs(from - to) < 1e-6) return d;
  return stat.endsWith("Yards") ? stretch(d, to / from) : tilt(d, to);
}
export const rangeOf = (d: Pmf): [number, number] => [quantile(d, 0.1), quantile(d, 0.9)];

/** What the outside sites said this week, and our number beside them, held still once a game kicks off. */
export type MixWeek = {
  season: number; week: number;
  read: Partial<Record<OutsideSource, { at: string | null; players: number; tried: string; problem: string | null }>>;
  players: Record<string, { name: string; team: string; kickoff: string; said: Partial<Record<MixStat, Values>>; at: Partial<Record<OutsideSource, string>> }>;
};
export type SourceRecord = { source: string; games: number; miss: number; oursMiss: number | null; share: number | null };
export type MixSummary = {
  season: number; week: number; at: string; read: MixWeek["read"]; weeks: number[];
  stats: { stat: MixStat; games: number; weights: Weights; miss: Record<MixSource, number | null>; records: SourceRecord[]; history: { week: number; weights: Weights }[] }[];
};

/** The eight sites the private version began with, whether or not they may still be read. */
export const ORIGINAL_SOURCES = ["fantasypros", "rotoballer", "espn", "sleeper", "cbs", "numberfire", "dimers", "covers"] as const;
/** Each original site with its record on one statistic; the ones in the average first, then the closest to the results. */
export function originalSources(records: readonly SourceRecord[]) {
  const inMix = (s: string) => (MIX_SOURCES as readonly string[]).includes(s), off = (r?: SourceRecord) => (r?.oursMiss ? r.miss / r.oursMiss : Infinity);
  return ORIGINAL_SOURCES.map((source) => ({ source, inMix: inMix(source), record: records.find((r) => r.source === source) }))
    .sort((a, b) => Number(b.inMix) - Number(a.inMix) || (off(a.record) === off(b.record) ? 0 : off(a.record) - off(b.record)));
}

/** Everything the Sources tab shows, from the graded rows alone. */
export function summarize(rows: readonly Graded[], week: MixWeek, at: string): MixSummary {
  const weeks = [...new Set(rows.map((r) => r.week))].sort((a, b) => a - b);
  return { season: week.season, week: week.week, at, read: week.read, weeks, stats: MIX_STATS.map((stat) => {
    const mine = rows.filter((r) => r.stat === stat), now = learnWeights(mine, stat);
    const names = [...new Set(mine.flatMap((r) => Object.keys(r.said)))];
    const records = names.flatMap((source): SourceRecord[] => {
      const both = mine.filter((r) => r.said[source] !== undefined && r.said[OURS] !== undefined);
      return both.length ? [{ source, games: both.length, miss: typicalMiss(both, source)!, oursMiss: source === OURS ? null : typicalMiss(both, OURS), share: MIX_SOURCES.includes(source as MixSource) ? now.weights[source as MixSource] : null }] : [];
    });
    return { stat, ...now, records, history: [...weeks.map((w) => w + 1), week.week].filter((w, i, all) => all.indexOf(w) === i && w <= week.week).map((w) => ({ week: w, weights: learnWeights(mine.filter((r) => r.week < w), stat).weights })) };
  }) };
}
