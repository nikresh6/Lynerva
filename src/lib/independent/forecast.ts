/**
 * Turns a point-in-time snapshot into full distributions, for the independent candidates and the baselines.
 *
 *   targets      = team targets (negative binomial) x beta-binomial share
 *   receptions   = targets x beta-binomial catch rate        (never more than targets)
 *   rec yards    = receptions x shifted-gamma yards per catch
 *   rec TDs      = targets x beta-binomial touchdown rate
 *   carries, rushing yards and TDs, and attempts, completions, passing yards, TDs and interceptions follow
 *   the same chain. Everything is exact compounding: no simulation noise.
 */
import {
  RATE_FIELDS, YARD_FIELDS, rateEstimate, shareEstimate, volumeEstimate, yardEstimate,
  type LeagueRates, type RateName, type RateParams, type ShareParams, type VolumeParams, type VolumeStat, type YardName, type YardParams,
} from "./components";
import { P, type Snapshot } from "./features";
import { betaBinomial, compound, gammaSum, negBin, type Pmf } from "./pmf";
import { OPPORTUNITY, type Counting, type Family } from "./types";

export type Pos = "QB" | "RB" | "WR" | "TE";
export const posOf = (position: string): Pos | null => (position === "FB" ? "RB" : (["QB", "RB", "WR", "TE"] as const).find((p) => p === position) ?? null);

export const FAMILIES_FOR: Record<Pos, Family[]> = { QB: ["passing", "rushing"], RB: ["receiving", "rushing"], WR: ["receiving"], TE: ["receiving"] };

export type Spec = {
  name: string;
  volume: Record<VolumeStat, VolumeParams>;
  share: Record<string, ShareParams>;
  rates: Record<string, RateParams>;
  yards: Record<string, YardParams>;
  opponent: boolean;
  redistribute: boolean;
};

/** Share of a team's volume held by teammates listed Out this week (by volume stat). */
export type Vacated = Partial<Record<VolumeStat, number>>;

export type Forecast = Partial<Record<Counting, Pmf>>;

const key = (a: string, pos: Pos) => `${a}:${pos}`;

export type Parts = {
  volume: Partial<Record<VolumeStat, { mean: number; size: number }>>;
  share: Partial<Record<VolumeStat, { mean: number; conc: number }>>;
  rates: Partial<Record<RateName, { mean: number; conc: number }>>;
  yards: Partial<Record<YardName, { mean: number; shape: number; shift: number }>>;
};

/** The parameters of one player's forecast. Stored with every forecast so a joint simulation can be rerun. */
export function parts(s: Snapshot, spec: Spec, league: LeagueRates, vacated: Vacated = {}): Parts | null {
  const pos = posOf(s.row.position);
  if (!pos) return null;
  const out: Parts = { volume: {}, share: {}, rates: {}, yards: {} };
  const opp = spec.opponent ? league : undefined;
  const vol = (stat: VolumeStat) => {
    const p = spec.volume[stat];
    const v = { ...p, opp: spec.opponent ? p.opp : 0 };
    out.volume[stat] = { mean: volumeEstimate(s, stat, v, league), size: p.size };
  };
  const share = (stat: VolumeStat, family: Family) => {
    const p = spec.share[key(family, pos)]!;
    let m = shareEstimate(s, stat, p);
    const gone = spec.redistribute ? vacated[stat] ?? 0 : 0;
    if (gone > 0) m = m / Math.max(0.2, 1 - gone);
    out.share[stat] = { mean: Math.min(0.97, Math.max(0.0005, m)), conc: p.conc };
  };
  const rate = (name: RateName) => {
    const p = spec.rates[key(name, pos)]!;
    out.rates[name] = { mean: rateEstimate(s, name, p, opp), conc: p.conc };
  };
  const yards = (name: YardName) => {
    const p = spec.yards[key(name, pos)]!;
    out.yards[name] = { mean: yardEstimate(s, name, p, opp), shape: p.shape, shift: p.shift };
  };
  for (const family of FAMILIES_FOR[pos]) {
    if (family === "receiving") { vol("targets"); share("targets", family); rate("catch"); rate("recTd"); yards("recYds"); }
    if (family === "rushing") { vol("carries"); share("carries", family); rate("rushTd"); yards("rushYds"); }
    if (family === "passing") { vol("attempts"); share("attempts", family); rate("cmp"); rate("passTd"); rate("int"); yards("passYds"); }
  }
  return out;
}

const bb = (n: number, m: { mean: number; conc: number }) => betaBinomial(n, m.conc * m.mean, m.conc * (1 - m.mean));

function chain(volume: { mean: number; size: number }, share: { mean: number; conc: number }) {
  return compound(negBin(volume.mean, volume.size), (v) => bb(v, share));
}

function yardsGiven(count: Pmf, y: { mean: number; shape: number; shift: number }) {
  const cache = new Map<number, Pmf>();
  return compound(count, (n) => {
    let d = cache.get(n);
    if (!d) { d = gammaSum(n, y.shape, (y.mean + y.shift) / y.shape, y.shift); cache.set(n, d); }
    return d;
  });
}

/** Full conditional-on-active distributions for every statistic the position supports. */
export function distributions(pp: Parts): Forecast {
  const out: Forecast = {};
  if (pp.volume.targets && pp.share.targets) {
    const targets = chain(pp.volume.targets, pp.share.targets);
    const receptions = compound(targets, (t) => bb(t, pp.rates.catch!));
    out.targets = targets;
    out.receptions = receptions;
    out.receivingYards = yardsGiven(receptions, pp.yards.recYds!);
    out.receivingTds = compound(targets, (t) => bb(t, pp.rates.recTd!));
  }
  if (pp.volume.carries && pp.share.carries) {
    const carries = chain(pp.volume.carries, pp.share.carries);
    out.carries = carries;
    out.rushingYards = yardsGiven(carries, pp.yards.rushYds!);
    out.rushingTds = compound(carries, (c) => bb(c, pp.rates.rushTd!));
  }
  if (pp.volume.attempts && pp.share.attempts) {
    const attempts = chain(pp.volume.attempts, pp.share.attempts);
    const completions = compound(attempts, (a) => bb(a, pp.rates.cmp!));
    out.attempts = attempts;
    out.completions = completions;
    out.passingYards = yardsGiven(completions, pp.yards.passYds!);
    out.passingTds = compound(attempts, (a) => bb(a, pp.rates.passTd!));
    out.interceptions = compound(attempts, (a) => bb(a, pp.rates.int!));
  }
  return out;
}

/** Share of each volume held by teammates listed Out who played within the last two weeks. */
export function vacatedFor(teammates: readonly Snapshot[], spec: Spec): Vacated {
  const v: Vacated = {};
  for (const t of teammates) {
    if (t.row.reportStatus !== "Out" || t.weeksSinceActive === null || t.weeksSinceActive > 2) continue;
    const pos = posOf(t.row.position);
    if (!pos) continue;
    for (const family of FAMILIES_FOR[pos]) {
      const stat = OPPORTUNITY[family] as VolumeStat;
      const p = spec.share[`${family}:${pos}`];
      if (p) v[stat] = (v[stat] ?? 0) + shareEstimate(t, stat, p);
    }
  }
  return v;
}

// ---------------------------------------------------------------- baselines

export const STAT_FIELD: Record<Counting, number> = {
  attempts: P.attempts, completions: P.completions, passingYards: P.passingYards, passingTds: P.passingTds, interceptions: P.interceptions,
  carries: P.carries, rushingYards: P.rushingYards, rushingTds: P.rushingTds, targets: P.targets, receptions: P.receptions,
  receivingYards: P.receivingYards, receivingTds: P.receivingTds,
};

export type BaselineName = "seasonAverage" | "lastThree" | "recency" | "recencyPrior" | "recencyPriorOpponent";
export const BASELINES: readonly BaselineName[] = ["seasonAverage", "lastThree", "recency", "recencyPrior", "recencyPriorOpponent"];

export type BaselineParams = {
  /** Per stat:position. */
  prior: Record<string, number>;
  size: Record<string, Partial<Record<BaselineName, number>>>;
  decay: Record<string, number>;
  k: Record<string, number>;
};

export type PositionLeague = Record<string, Partial<Record<Counting, number>>>;

export function baselineMean(s: Snapshot, stat: Counting, name: BaselineName, bp: BaselineParams, posLeague?: PositionLeague): number {
  const pos = posOf(s.row.position)!;
  const k = `${stat}:${pos}`;
  const f = STAT_FIELD[stat];
  const prior = bp.prior[k] ?? 0;
  const seasonGames = s.playerSum(P.games, "season");
  const fallback = () => (s.previousSeason && s.previousSeason[P.games]! > 0 ? s.previousSeason[f]! / s.previousSeason[P.games]! : prior);
  if (name === "seasonAverage") return seasonGames > 0 ? s.playerSum(f, "season") / seasonGames : fallback();
  if (name === "lastThree") {
    const last = s.lastGames.slice(-3);
    return last.length ? last.reduce((a, g) => a + g[f]!, 0) / last.length : fallback();
  }
  if (name === "recency") {
    const rd = bp.decay[`${k}:recency`] ?? 3;
    const g = s.playerSum(P.games, rd);
    return g > 0 ? s.playerSum(f, rd) / g : prior;
  }
  const d = bp.decay[k] ?? 3;
  const games = s.playerSum(P.games, d);
  const kk = bp.k[k] ?? 2;
  const shrunk = (kk * prior + s.playerSum(f, d)) / (kk + games);
  if (name === "recencyPrior") return shrunk;
  const league = posLeague?.[pos]?.[stat];
  const allowed = s.opponentPositionMean(stat, 1);
  if (!league || !Number.isFinite(allowed)) return shrunk;
  const oppGames = 4;
  const n = Math.min(s.opponentEvents, 34);
  const factor = ((oppGames * league + n * allowed) / (oppGames + n)) / league;
  return shrunk * factor;
}

export const baselinePmf = (mean: number, size: number): Pmf => negBin(Math.max(0, mean), size);

export { RATE_FIELDS, YARD_FIELDS };
