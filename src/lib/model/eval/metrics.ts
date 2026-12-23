// Pure evaluation helpers. No database, no clock: every result is a function
// of the rows passed in, so the same code runs on the October export today
// and on authorized data later.
import { kalshiOrderReturn } from "@/lib/markets/math";

const EPSILON = 1e-4;

export function brierScore(probabilities: number[], outcomes: number[]) {
  if (!probabilities.length) return null;
  return probabilities.reduce((sum, p, i) => sum + (p - outcomes[i]!) ** 2, 0) / probabilities.length;
}

export function logLoss(probabilities: number[], outcomes: number[]) {
  if (!probabilities.length) return null;
  return (
    probabilities.reduce((sum, raw, i) => {
      const p = Math.min(1 - EPSILON, Math.max(EPSILON, raw));
      return sum - (outcomes[i] === 1 ? Math.log(p) : Math.log(1 - p));
    }, 0) / probabilities.length
  );
}

/** 95% Wilson score interval for k successes in n trials. */
export function wilsonInterval(k: number, n: number, z = 1.96): [number, number] {
  if (n === 0) return [0, 1];
  const p = k / n;
  const denominator = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denominator;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Percentile bootstrap 95% interval for a mean. Seeded so reports repeat exactly. */
export function bootstrapMeanInterval(values: number[], iterations = 2_000, seed = 1): [number, number] | null {
  if (values.length < 2) return null;
  const random = seededRandom(seed);
  const means: number[] = [];
  for (let i = 0; i < iterations; i += 1) {
    let sum = 0;
    for (let j = 0; j < values.length; j += 1) sum += values[Math.floor(random() * values.length)]!;
    means.push(sum / values.length);
  }
  means.sort((a, b) => a - b);
  return [means[Math.floor(iterations * 0.025)]!, means[Math.ceil(iterations * 0.975) - 1]!];
}

export interface CalibrationBin {
  low: number;
  high: number;
  n: number;
  meanProbability: number;
  hitRate: number;
  interval: [number, number];
}

export function calibrationBins(probabilities: number[], outcomes: number[], bins = 10): CalibrationBin[] {
  const buckets = Array.from({ length: bins }, () => ({ p: 0, y: 0, n: 0 }));
  probabilities.forEach((p, i) => {
    const bucket = buckets[Math.min(bins - 1, Math.max(0, Math.floor(p * bins)))]!;
    bucket.p += p;
    bucket.y += outcomes[i]!;
    bucket.n += 1;
  });
  return buckets.flatMap((bucket, i) =>
    bucket.n
      ? [{
          low: i / bins,
          high: (i + 1) / bins,
          n: bucket.n,
          meanProbability: bucket.p / bucket.n,
          hitRate: bucket.y / bucket.n,
          interval: wilsonInterval(bucket.y, bucket.n),
        }]
      : [],
  );
}

/** The grade ranges the Results screen uses (VISION section 10). */
export function gradeBand(grade: number | null) {
  if (grade === null) return "no grade";
  if (grade >= 90) return "90+";
  if (grade >= 80) return "80-89";
  if (grade >= 70) return "70-79";
  return "below 70";
}

/**
 * Return on money spent for one $10 taker order at the recorded price:
 * whole contracts, Kalshi fee included. -1 means everything spent was lost.
 */
export function orderReturn(priceBps: number, won: boolean) {
  const order = kalshiOrderReturn({ priceBps, stakeCents: 1_000, won });
  return order ? order.netCents / (order.costCents + order.feeCents) : null;
}

/** The latest prediction per market made at or before its cutoff. Later rows are ignored, never edited. */
export function lastBeforeCutoff<T>(
  rows: T[],
  marketOf: (row: T) => string,
  timeOf: (row: T) => number,
  cutoffOf: (row: T) => number | null,
) {
  const latest = new Map<string, T>();
  for (const row of rows) {
    const cutoff = cutoffOf(row);
    if (cutoff === null || timeOf(row) > cutoff) continue;
    const current = latest.get(marketOf(row));
    if (!current || timeOf(row) > timeOf(current)) latest.set(marketOf(row), row);
  }
  return [...latest.values()];
}

/** Calls evaluate once per week, in order, with only strictly earlier weeks as training data. */
export function walkForward<T, R>(rows: T[], weekOf: (row: T) => number, evaluate: (train: T[], test: T[], week: number) => R) {
  const weeks = [...new Set(rows.map(weekOf))].sort((a, b) => a - b);
  return weeks.map((week) => ({
    week,
    result: evaluate(rows.filter((row) => weekOf(row) < week), rows.filter((row) => weekOf(row) === week), week),
  }));
}

function ranks(values: number[]) {
  const order = values.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value);
  const result = new Array<number>(values.length);
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && order[j + 1]!.value === order[i]!.value) j += 1;
    for (let k = i; k <= j; k += 1) result[order[k]!.index] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return result;
}

export function pearson(x: number[], y: number[]) {
  const n = x.length;
  if (n < 3) return null;
  const mx = x.reduce((a, b) => a + b, 0) / n;
  const my = y.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i += 1) {
    sxy += (x[i]! - mx) * (y[i]! - my);
    sxx += (x[i]! - mx) ** 2;
    syy += (y[i]! - my) ** 2;
  }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : null;
}

export function spearman(x: number[], y: number[]) {
  return pearson(ranks(x), ranks(y));
}

export interface ScoredRow {
  /** Probability for the side the return is measured on. */
  p: number;
  /** 1 if that side won. */
  y: 0 | 1;
  /** Executable price paid for that side. */
  priceBps: number;
}

export interface GroupReport {
  group: string;
  n: number;
  hitRate: number;
  hitInterval: [number, number];
  meanProbability: number;
  brier: number | null;
  logLoss: number | null;
  meanReturn: number | null;
  returnInterval: [number, number] | null;
}

export function summarize(group: string, rows: ScoredRow[]): GroupReport {
  const wins = rows.filter((row) => row.y === 1).length;
  const returns = rows.map((row) => orderReturn(row.priceBps, row.y === 1)).filter((value): value is number => value !== null);
  return {
    group,
    n: rows.length,
    hitRate: rows.length ? wins / rows.length : 0,
    hitInterval: wilsonInterval(wins, rows.length),
    meanProbability: rows.reduce((sum, row) => sum + row.p, 0) / Math.max(rows.length, 1),
    brier: brierScore(rows.map((row) => row.p), rows.map((row) => row.y)),
    logLoss: logLoss(rows.map((row) => row.p), rows.map((row) => row.y)),
    meanReturn: returns.length ? returns.reduce((a, b) => a + b, 0) / returns.length : null,
    returnInterval: bootstrapMeanInterval(returns),
  };
}

export function groupReport<T extends ScoredRow>(rows: T[], groupOf: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(groupOf(row), [...(groups.get(groupOf(row)) ?? []), row]);
  return [...groups.entries()].map(([group, members]) => summarize(group, members)).sort((a, b) => a.group.localeCompare(b.group));
}
