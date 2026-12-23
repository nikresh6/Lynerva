/**
 * Fits the candidates' and baselines' parameters on a set of training snapshots, by each piece's own likelihood.
 * Research and the weekly forecast job only. Every grid below was fixed before validation was scored.
 */
import {
  RATE_FIELDS, YARD_FIELDS, coordinateFit, logBetaBinomial, logGammaSum, logNegBin, rateEstimate, shareEstimate,
  volumeEstimate, yardEstimate, type LeagueRates, type RateName, type RateParams, type ShareParams, type VolumeParams,
  type VolumeStat, type YardName, type YardParams,
} from "./components";
import type { Snapshot } from "./features";
import { BASELINES, STAT_FIELD, baselineMean, posOf, type BaselineName, type BaselineParams, type Pos, type PositionLeague, type Spec } from "./forecast";
import { FAMILY_POSITIONS, FAMILY_STATS, OPPORTUNITY, type Counting, type Family, type TeamGame } from "./types";

export type Row = { s: Snapshot; team: TeamGame; league: LeagueRates };

export const FAMILIES: readonly Family[] = ["receiving", "rushing", "passing"];
const ESTABLISHED: Record<Family, number> = { receiving: 1, rushing: 1, passing: 10 };

/** Primary population membership (protocol section 2), from facts known before kickoff. */
export function established(s: Snapshot, family: Family) {
  const recent = s.recent[OPPORTUNITY[family] as "targets" | "carries" | "attempts"];
  return recent.some((v) => v >= ESTABLISHED[family]);
}
export const evaluatedPosition = (s: Snapshot, family: Family) => {
  const pos = posOf(s.row.position);
  return pos !== null && FAMILY_POSITIONS[family]!.includes(pos);
};
export const trailingOpportunity = (s: Snapshot, family: Family) => {
  const r = s.recent[OPPORTUNITY[family] as "targets" | "carries" | "attempts"];
  return r.length ? r.reduce((a, b) => a + b, 0) / r.length : 0;
};
export const scorable = (s: Snapshot) => s.row.final && s.row.active && s.row.stats !== null && s.row.statusReliable;

const DECAY_GRID = [0, 1, 2, 3, 4, 5, 6, 7, 8] as const;
const TEAM_DECAY_GRID = [0, 1, 2, 3] as const;
const OPP_GRID = [0, 0.25, 0.5, 0.75, 1] as const;
const scaled = (base: number, f: readonly number[]) => f.map((x) => base * x);
const PRIOR_MULT = [0.6, 0.8, 0.9, 1, 1.1, 1.25, 1.5];

const posKey = (name: string, pos: Pos) => `${name}:${pos}`;

function familyRows(rows: readonly Row[], family: Family, pos: Pos) {
  return rows.filter((r) => posOf(r.s.row.position) === pos && established(r.s, family));
}

// ---------------------------------------------------------------- team volume

export function fitVolume(rows: readonly Row[], stat: VolumeStat, opponent: boolean): VolumeParams {
  const seen = new Set<string>();
  const teamRows = rows.filter((r) => {
    const k = `${r.s.row.gameId}|${r.s.row.team}`;
    if (seen.has(k) || !r.team.stats) return false;
    seen.add(k);
    return true;
  });
  const score = (p: VolumeParams) => teamRows.reduce((a, r) => a + logNegBin(r.team.stats![stat], volumeEstimate(r.s, stat, p, r.league), p.size), 0);
  return coordinateFit<VolumeParams>(
    { decay: 2, k: 4, opp: 0, home: 0, size: 40 },
    { decay: TEAM_DECAY_GRID, k: [1, 2, 4, 8, 16], opp: opponent ? OPP_GRID : [0], home: [0, 0.03, 0.06, 0.1], size: [10, 20, 30, 40, 60, 80, 120, 200] },
    score,
  ).params;
}

// ---------------------------------------------------------------- share

export function fitShare(rows: readonly Row[], family: Family, pos: Pos): ShareParams {
  const stat = OPPORTUNITY[family] as VolumeStat;
  const data = familyRows(rows, family, pos);
  const n = data.reduce((a, r) => a + r.team.stats![stat], 0);
  const x = data.reduce((a, r) => a + r.s.row.stats![stat], 0);
  const base = n > 0 ? x / n : 0.05;
  const score = (p: ShareParams) => data.reduce((a, r) => {
    const v = r.team.stats![stat];
    return a + logBetaBinomial(Math.min(v, r.s.row.stats![stat]), v, shareEstimate(r.s, stat, p), p.conc);
  }, 0);
  return coordinateFit<ShareParams>(
    { decay: 2, k: 2, prior: base, conc: 20 },
    { decay: DECAY_GRID, k: [0.5, 1, 2, 4, 8], prior: scaled(base, PRIOR_MULT), conc: [5, 10, 20, 40, 80, 160, 320] },
    score,
  ).params;
}

// ---------------------------------------------------------------- rates and yards

const RATE_FAMILY: Record<RateName, Family> = { catch: "receiving", recTd: "receiving", rushTd: "rushing", cmp: "passing", passTd: "passing", int: "passing" };
const YARD_FAMILY: Record<YardName, Family> = { recYds: "receiving", rushYds: "rushing", passYds: "passing" };
const STAT_OF_FIELD = Object.fromEntries(Object.entries(STAT_FIELD).map(([k, v]) => [v, k])) as Record<number, Counting>;

export function fitRate(rows: readonly Row[], name: RateName, pos: Pos, opponent: boolean): RateParams {
  const f = RATE_FIELDS[name];
  const succ = STAT_OF_FIELD[f.succ]!;
  const den = STAT_OF_FIELD[f.den]!;
  const data = familyRows(rows, RATE_FAMILY[name], pos).filter((r) => r.s.row.stats![den] > 0);
  const n = data.reduce((a, r) => a + r.s.row.stats![den], 0);
  const base = n > 0 ? data.reduce((a, r) => a + r.s.row.stats![succ], 0) / n : 0.05;
  const score = (p: RateParams) => data.reduce((a, r) => {
    const st = r.s.row.stats!;
    return a + logBetaBinomial(Math.min(st[succ], st[den]), st[den], rateEstimate(r.s, name, p, opponent ? r.league : undefined), p.conc);
  }, 0);
  const kGrid = name === "catch" || name === "cmp" ? [5, 10, 20, 40, 80, 160] : [20, 50, 100, 200, 400, 800];
  return coordinateFit<RateParams>(
    { decay: 3, k: kGrid[2]!, prior: base, conc: 100, opp: 0 },
    { decay: DECAY_GRID, k: kGrid, prior: scaled(base, PRIOR_MULT), conc: [10, 20, 50, 100, 200, 500, 2000, 1e5], opp: opponent ? OPP_GRID : [0] },
    score,
  ).params;
}

export function fitYards(rows: readonly Row[], name: YardName, pos: Pos, opponent: boolean): YardParams {
  const f = YARD_FIELDS[name];
  const yards = STAT_OF_FIELD[f.yards]!;
  const units = STAT_OF_FIELD[f.units]!;
  const data = familyRows(rows, YARD_FAMILY[name], pos).filter((r) => r.s.row.stats![units] > 0);
  const n = data.reduce((a, r) => a + r.s.row.stats![units], 0);
  const base = n > 0 ? data.reduce((a, r) => a + r.s.row.stats![yards], 0) / n : 5;
  const score = (p: YardParams) => data.reduce((a, r) => {
    const st = r.s.row.stats!;
    return a + logGammaSum(st[yards], st[units], yardEstimate(r.s, name, p, opponent ? r.league : undefined), p.shape, p.shift);
  }, 0);
  return coordinateFit<YardParams>(
    { decay: 3, k: 20, prior: base, shape: 1, shift: 2, opp: 0 },
    { decay: DECAY_GRID, k: [5, 10, 20, 40, 80, 160], prior: scaled(base, PRIOR_MULT), shape: [0.4, 0.55, 0.7, 0.85, 1, 1.25, 1.6, 2, 3], shift: [0, 1, 2, 3, 4, 6, 8, 12], opp: opponent ? OPP_GRID : [0] },
    score,
  ).params;
}

const RATES_FOR: Record<Family, RateName[]> = { receiving: ["catch", "recTd"], rushing: ["rushTd"], passing: ["cmp", "passTd", "int"] };
const YARDS_FOR: Record<Family, YardName> = { receiving: "recYds", rushing: "rushYds", passing: "passYds" };

export function fitSpec(rows: readonly Row[], name: string, opponent: boolean, redistribute: boolean, log: (m: string) => void = () => {}): Spec {
  const spec: Spec = { name, volume: {} as Spec["volume"], share: {}, rates: {}, yards: {}, opponent, redistribute };
  for (const stat of ["targets", "carries", "attempts"] as const) spec.volume[stat] = fitVolume(rows, stat, opponent);
  for (const family of FAMILIES) {
    for (const pos of FAMILY_POSITIONS[family] as Pos[]) {
      spec.share[posKey(family, pos)] = fitShare(rows, family, pos);
      for (const r of RATES_FOR[family]) spec.rates[posKey(r, pos)] = fitRate(rows, r, pos, opponent);
      spec.yards[posKey(YARDS_FOR[family], pos)] = fitYards(rows, YARDS_FOR[family], pos, opponent);
      log(`fitted ${name} ${family} ${pos}`);
    }
  }
  return spec;
}

// ---------------------------------------------------------------- baselines

const SIZE_GRID = [0.3, 0.5, 0.75, 1, 1.5, 2, 3, 5, 8, 13, 20, 40, 100, 1e4];
const actual = (r: Row, stat: Counting) => Math.max(0, r.s.row.stats![stat]);

/** Position averages per team-game before each week, for the opponent factor of baseline 5. */
export function positionLeague(rows: readonly Row[]): PositionLeague {
  const out: PositionLeague = {};
  for (const pos of ["QB", "RB", "WR", "TE"] as Pos[]) {
    const own = rows.filter((r) => posOf(r.s.row.position) === pos);
    const teamGames = new Set(rows.map((r) => `${r.s.row.gameId}|${r.s.row.team}`)).size || 1;
    out[pos] = Object.fromEntries((Object.keys(STAT_FIELD) as Counting[]).map((c) => [c, own.reduce((a, r) => a + r.s.row.stats![c], 0) / teamGames]));
  }
  return out;
}

export function fitBaselines(rows: readonly Row[], posLeague: PositionLeague): BaselineParams {
  const bp: BaselineParams = { prior: {}, size: {}, decay: {}, k: {} };
  for (const family of FAMILIES) {
    for (const pos of FAMILY_POSITIONS[family] as Pos[]) {
      const data = familyRows(rows, family, pos);
      for (const stat of FAMILY_STATS[family]!) {
        const key = `${stat}:${pos}`;
        bp.prior[key] = data.length ? data.reduce((a, r) => a + actual(r, stat), 0) / data.length : 0;
        const ll = (name: BaselineName, size: number) => data.reduce((a, r) => a + logNegBin(actual(r, stat), Math.max(1e-3, baselineMean(r.s, stat, name, bp, posLeague)), size), 0);
        const rk = `${key}:recency`;
        bp.decay[rk] = coordinateFit({ decay: 2 }, { decay: DECAY_GRID }, (p) => { bp.decay[rk] = p.decay; return ll("recency", 2); }).params.decay;
        const fitted = coordinateFit({ decay: 2, k: 2 }, { decay: DECAY_GRID, k: [0.5, 1, 2, 4, 8] }, (p) => {
          bp.decay[key] = p.decay; bp.k[key] = p.k; return ll("recencyPrior", 2);
        }).params;
        bp.decay[key] = fitted.decay; bp.k[key] = fitted.k;
        bp.size[key] = {};
        for (const name of BASELINES) {
          let best = SIZE_GRID[0]!;
          let bestLl = -Infinity;
          for (const size of SIZE_GRID) {
            const v = ll(name, size);
            if (v > bestLl) { bestLl = v; best = size; }
          }
          bp.size[key]![name] = best;
        }
      }
    }
  }
  return bp;
}
