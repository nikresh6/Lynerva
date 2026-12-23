/**
 * The football-specific pieces of the independent model and their training likelihoods.
 *
 *   team volume   targets, carries and pass attempts a team will have
 *   share         the player's part of that volume
 *   rates         catch, touchdown, completion and interception rates
 *   yards         yards per catch, carry or completion, as a shifted gamma per play
 *
 * Every estimate is a recency-weighted history shrunk toward a prior: (k * prior + sum of successes) /
 * (k + sum of trials). k, the decay and the spread are fitted on training rows by each piece's own
 * likelihood, given the actual value of the piece below it (share given actual team volume, and so on).
 */
import { P, type Snapshot } from "./features";
import { lgamma } from "./pmf";
import type { Counting } from "./types";

export type ShareParams = { decay: number; k: number; prior: number; conc: number };
export type RateParams = { decay: number; k: number; prior: number; conc: number; opp: number };
export type YardParams = { decay: number; k: number; prior: number; shape: number; shift: number; opp: number };
export type VolumeParams = { decay: number; k: number; opp: number; home: number; size: number };

export type VolumeStat = "targets" | "carries" | "attempts";
export type RateName = "catch" | "recTd" | "rushTd" | "cmp" | "passTd" | "int";
export type YardName = "recYds" | "rushYds" | "passYds";

/** Numerator, denominator (player history fields) and team-level counterparts for each rate. */
export const RATE_FIELDS: Record<RateName, { succ: number; den: number; teamSucc: Counting; teamDen: Counting }> = {
  catch: { succ: P.receptions, den: P.targets, teamSucc: "receptions", teamDen: "targets" },
  recTd: { succ: P.receivingTds, den: P.targets, teamSucc: "receivingTds", teamDen: "targets" },
  rushTd: { succ: P.rushingTds, den: P.carries, teamSucc: "rushingTds", teamDen: "carries" },
  cmp: { succ: P.completions, den: P.attempts, teamSucc: "completions", teamDen: "attempts" },
  passTd: { succ: P.passingTds, den: P.attempts, teamSucc: "passingTds", teamDen: "attempts" },
  int: { succ: P.interceptions, den: P.attempts, teamSucc: "interceptions", teamDen: "attempts" },
};
export const YARD_FIELDS: Record<YardName, { yards: number; units: number; teamYards: Counting; teamUnits: Counting }> = {
  recYds: { yards: P.receivingYards, units: P.receptions, teamYards: "receivingYards", teamUnits: "receptions" },
  rushYds: { yards: P.rushingYards, units: P.carries, teamYards: "rushingYards", teamUnits: "carries" },
  passYds: { yards: P.passingYards, units: P.completions, teamYards: "passingYards", teamUnits: "completions" },
};
export const SHARE_FIELDS: Record<VolumeStat, { opp: number; team: number }> = {
  targets: { opp: P.targets, team: P.teamTargets },
  carries: { opp: P.carries, team: P.teamCarries },
  attempts: { opp: P.attempts, team: P.teamAttempts },
};

// ---------------------------------------------------------------- estimators

export function shareEstimate(s: Snapshot, stat: VolumeStat, p: ShareParams) {
  const f = SHARE_FIELDS[stat];
  return (p.k * p.prior + s.playerSum(f.opp, p.decay)) / (p.k + s.playerSum(f.team, p.decay));
}

/** League rate before the week (team level), used for the opponent factor. */
export type LeagueRates = Record<Counting | "plays", number>;

function opponentFactor(s: Snapshot, succ: Counting, den: Counting, league: LeagueRates, exponent: number, shrink = 60) {
  if (!exponent) return 1;
  const leagueRate = league[succ] / league[den];
  if (!(leagueRate > 0)) return 1;
  const allowed = (shrink * leagueRate * (league[den] || 1) + s.opponentAllowedSum(succ, 1)) / (shrink * (league[den] || 1) + s.opponentAllowedSum(den, 1));
  return (allowed / leagueRate) ** exponent;
}

export function rateEstimate(s: Snapshot, name: RateName, p: RateParams, league?: LeagueRates) {
  const f = RATE_FIELDS[name];
  const base = (p.k * p.prior + s.playerSum(f.succ, p.decay)) / (p.k + s.playerSum(f.den, p.decay));
  const factor = league ? opponentFactor(s, f.teamSucc, f.teamDen, league, p.opp, 2) : 1;
  return Math.min(0.995, Math.max(0.0005, base * factor));
}

export function yardEstimate(s: Snapshot, name: YardName, p: YardParams, league?: LeagueRates) {
  const f = YARD_FIELDS[name];
  const base = (p.k * p.prior + s.playerSum(f.yards, p.decay)) / (p.k + s.playerSum(f.units, p.decay));
  const factor = league ? opponentFactor(s, f.teamYards, f.teamUnits, league, p.opp, 2) : 1;
  return Math.max(0.5, base * factor);
}

export function volumeEstimate(s: Snapshot, stat: VolumeStat, p: VolumeParams, league: LeagueRates) {
  const L = league[stat];
  const team = (p.k * L + s.teamSum(stat, p.decay)) / (p.k + s.teamSum("games", p.decay));
  const allowed = (p.k * L + s.opponentAllowedSum(stat, p.decay)) / (p.k + s.opponentAllowedSum("games", p.decay));
  return team * (allowed / L) ** p.opp * Math.exp((s.row.home ? 0.5 : -0.5) * p.home);
}

// ---------------------------------------------------------------- likelihoods (training only)

const lchoose = (n: number, k: number) => lgamma(n + 1) - lgamma(k + 1) - lgamma(n - k + 1);
const lbeta = (a: number, b: number) => lgamma(a) + lgamma(b) - lgamma(a + b);

export function logBetaBinomial(x: number, n: number, mean: number, conc: number) {
  if (n <= 0) return x === 0 ? 0 : -30;
  if (x > n || x < 0) return -30;
  const m = Math.min(0.9995, Math.max(0.0005, mean));
  const a = conc * m;
  const b = conc * (1 - m);
  return lchoose(n, x) + lbeta(x + a, n - x + b) - lbeta(a, b);
}

export function logNegBin(x: number, mean: number, size: number) {
  const m = Math.max(1e-6, mean);
  return lgamma(x + size) - lgamma(size) - lgamma(x + 1) + size * Math.log(size / (size + m)) + x * Math.log(m / (size + m));
}

/** Log density of n plays of a gamma(shape, (mean + shift) / shape) minus n * shift at y (a whole number). */
export function logGammaSum(y: number, n: number, mean: number, shape: number, shift: number) {
  const a = n * shape;
  const scale = (mean + shift) / shape;
  const z = y + n * shift + 0.5;
  if (z <= 0) return -30;
  return Math.max(-30, (a - 1) * Math.log(z) - z / scale - lgamma(a) - a * Math.log(scale));
}

// ---------------------------------------------------------------- fitting

export type Grid<T> = { [K in keyof T]?: readonly T[K][] };

/** Coordinate ascent over grids: each round tries every value of one parameter holding the others. */
export function coordinateFit<T extends Record<string, number>>(start: T, grid: Grid<T>, score: (p: T) => number, rounds = 3): { params: T; score: number } {
  let best = { ...start };
  let bestScore = score(best);
  for (let r = 0; r < rounds; r += 1) {
    let improved = false;
    for (const key of Object.keys(grid) as (keyof T)[]) {
      for (const value of grid[key] ?? []) {
        if (value === best[key]) continue;
        const trial = { ...best, [key]: value };
        const s = score(trial);
        if (s > bestScore + 1e-9) { best = trial; bestScore = s; improved = true; }
      }
    }
    if (!improved) break;
  }
  return { params: best, score: bestScore };
}
