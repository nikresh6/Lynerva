/**
 * Scoring for the walk-forward research (protocol section 8). Point forecasts are the predictive mean.
 */
import { atLeast, centralInterval, logScore, mean, pit, rps, type Pmf } from "./pmf";
import type { Counting } from "./types";

export const LINES: Record<Counting, number[]> = {
  targets: [4, 6], receptions: [3, 5], receivingYards: [40, 60, 80], receivingTds: [1],
  carries: [10, 15], rushingYards: [40, 60, 80], rushingTds: [1],
  attempts: [30, 35], completions: [20, 23], passingYards: [225, 250, 275], passingTds: [2], interceptions: [1],
};

export type Score = { row: number; game: number; ls: number; rps: number; err: number; c50: boolean; c80: boolean; c90: boolean; pit: number; lines: number[]; x: number };

/** Small seeded generator so PIT randomization and the bootstrap are reproducible. */
export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function score(d: Pmf, x: number, stat: Counting, row: number, game: number, u: number): Score {
  const [l50, h50] = centralInterval(d, 0.5);
  const [l80, h80] = centralInterval(d, 0.8);
  const [l90, h90] = centralInterval(d, 0.9);
  return {
    row, game, x, ls: logScore(d, x), rps: rps(d, x), err: mean(d) - x,
    c50: x >= l50 && x <= h50, c80: x >= l80 && x <= h80, c90: x >= l90 && x <= h90,
    pit: pit(d, x, u), lines: LINES[stat].map((line) => atLeast(d, line)),
  };
}

export type Summary = {
  n: number; logScore: number; crps: number; mae: number; rmse: number; bias: number;
  coverage: { c50: number; c80: number; c90: number }; pit: number[];
  lines: { line: number; brier: number; logLoss: number; rate: number; reliability: { p: number; observed: number; n: number }[] }[];
};

export function summarize(scores: readonly Score[], stat: Counting): Summary | null {
  const n = scores.length;
  if (!n) return null;
  const avg = (f: (s: Score) => number) => scores.reduce((a, s) => a + f(s), 0) / n;
  const pitBins = new Array(10).fill(0);
  for (const s of scores) pitBins[Math.min(9, Math.floor(s.pit * 10))] += 1 / n;
  return {
    n, logScore: avg((s) => s.ls), crps: avg((s) => s.rps), mae: avg((s) => Math.abs(s.err)), rmse: Math.sqrt(avg((s) => s.err * s.err)), bias: avg((s) => s.err),
    coverage: { c50: avg((s) => +s.c50), c80: avg((s) => +s.c80), c90: avg((s) => +s.c90) },
    pit: pitBins.map((b) => round(b, 4)),
    lines: LINES[stat].map((line, i) => {
      const bins = Array.from({ length: 10 }, () => ({ p: 0, o: 0, n: 0 }));
      let brier = 0, ll = 0, rate = 0;
      for (const s of scores) {
        const p = Math.min(1 - 1e-6, Math.max(1e-6, s.lines[i]!));
        const o = s.x >= line ? 1 : 0;
        brier += (p - o) ** 2; ll += -(o ? Math.log(p) : Math.log(1 - p)); rate += o;
        const b = bins[Math.min(9, Math.floor(p * 10))]!;
        b.p += p; b.o += o; b.n += 1;
      }
      return {
        line, brier: round(brier / n, 5), logLoss: round(ll / n, 5), rate: round(rate / n, 4),
        reliability: bins.filter((b) => b.n > 0).map((b) => ({ p: round(b.p / b.n, 3), observed: round(b.o / b.n, 3), n: b.n })),
      };
    }),
  };
}

/**
 * Difference in mean log score (a minus b) over the same forecasts, with a 95 percent interval from resampling
 * whole games, so players in the same game are not treated as independent.
 */
export function pairedBootstrap(a: readonly Score[], b: readonly Score[], value: (s: Score) => number, draws = 2000, seed = 14) {
  if (a.length !== b.length || !a.length) return null;
  const byGame = new Map<number, { sum: number; n: number }>();
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]!.row !== b[i]!.row) throw new Error("paired scores are not aligned");
    const g = byGame.get(a[i]!.game) ?? { sum: 0, n: 0 };
    g.sum += value(a[i]!) - value(b[i]!);
    g.n += 1;
    byGame.set(a[i]!.game, g);
  }
  const games = [...byGame.values()];
  const total = games.reduce((t, g) => ({ sum: t.sum + g.sum, n: t.n + g.n }), { sum: 0, n: 0 });
  const r = rng(seed);
  const stats: number[] = [];
  for (let d = 0; d < draws; d += 1) {
    let sum = 0, n = 0;
    for (let i = 0; i < games.length; i += 1) {
      const g = games[Math.floor(r() * games.length)]!;
      sum += g.sum; n += g.n;
    }
    stats.push(sum / n);
  }
  stats.sort((x, y) => x - y);
  return { diff: total.sum / total.n, lo: stats[Math.floor(0.025 * draws)]!, hi: stats[Math.ceil(0.975 * draws) - 1]!, games: games.length, n: total.n };
}

export const round = (v: number, d = 4) => Math.round(v * 10 ** d) / 10 ** d;
