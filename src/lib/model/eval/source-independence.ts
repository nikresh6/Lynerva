// How much independent information the projection sources really carry.
// Pure functions over graded projection errors (projected minus actual).
import { pearson } from "./metrics";

export interface SourceError {
  /** Same key for every source's projection of one player, stat and week. */
  key: string;
  source: string;
  error: number;
}

function byKey(rows: SourceError[], sources: readonly string[]) {
  const index = new Map(sources.map((source, i) => [source, i]));
  const table = new Map<string, Array<number | undefined>>();
  for (const row of rows) {
    const i = index.get(row.source);
    if (i === undefined) continue;
    const entry = table.get(row.key) ?? new Array<number | undefined>(sources.length);
    entry[i] = row.error;
    table.set(row.key, entry);
  }
  return [...table.values()];
}

function pairwise(rows: SourceError[], sources: readonly string[], measure: (x: number[], y: number[]) => number | null) {
  const table = byKey(rows, sources);
  const n = sources.length;
  const matrix: Array<Array<number | null>> = Array.from({ length: n }, () => new Array<number | null>(n).fill(null));
  const pairs: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i += 1) {
    for (let j = i; j < n; j += 1) {
      const x: number[] = [];
      const y: number[] = [];
      for (const entry of table) {
        if (entry[i] !== undefined && entry[j] !== undefined) {
          x.push(entry[i]!);
          y.push(entry[j]!);
        }
      }
      matrix[i]![j] = matrix[j]![i] = measure(x, y);
      pairs[i]![j] = pairs[j]![i] = x.length;
    }
  }
  return { matrix, pairs };
}

/** Pearson correlation of signed errors on the projections each pair shares. */
export function errorCorrelation(rows: SourceError[], sources: readonly string[]) {
  return pairwise(rows, sources, (x, y) => (x === y ? 1 : pearson(x, y)));
}

/** Mean of e_i * e_j on shared projections. Keeps bias, which matters for a combined projection. */
export function errorSecondMoments(rows: SourceError[], sources: readonly string[]) {
  return pairwise(rows, sources, (x, y) => (x.length ? x.reduce((sum, value, k) => sum + value * y[k]!, 0) / x.length : null));
}

/**
 * How many independent sources an equal-weight average is worth:
 * n^2 / (sum of all correlations). Unknown pairs take the mean known correlation.
 */
export function effectiveSourceCount(matrix: Array<Array<number | null>>) {
  const n = matrix.length;
  if (!n) return 0;
  const known: number[] = [];
  matrix.forEach((row, i) => row.forEach((value, j) => { if (i !== j && value !== null) known.push(value); }));
  const fallback = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 0;
  let total = 0;
  matrix.forEach((row, i) => row.forEach((value, j) => { total += i === j ? 1 : value ?? fallback; }));
  return Math.min(n, Math.max(1, (n * n) / total));
}

function solve(matrix: number[][], rhs: number[]) {
  const n = rhs.length;
  const a = matrix.map((row, i) => [...row, rhs[i]!]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let r = col + 1; r < n; r += 1) if (Math.abs(a[r]![col]!) > Math.abs(a[pivot]![col]!)) pivot = r;
    [a[col], a[pivot]] = [a[pivot]!, a[col]!];
    const p = a[col]![col]!;
    if (Math.abs(p) < 1e-12) return null;
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const factor = a[r]![col]! / p;
      for (let c = col; c <= n; c += 1) a[r]![c]! -= factor * a[col]![c]!;
    }
  }
  return a.map((row, i) => row[n]! / row[i]!);
}

/**
 * Weights that minimize the expected squared error of the combined projection,
 * given the sources' error second moments. Off-diagonal terms are shrunk toward
 * zero by `shrinkage` so a short history cannot produce extreme weights.
 * Sources that would get a negative weight are dropped and the rest re-solved.
 */
export function minimumVarianceWeights(moments: number[][], shrinkage = 0.5) {
  const n = moments.length;
  let active = moments.map((_, i) => i);
  for (let attempt = 0; attempt < n; attempt += 1) {
    const sub = active.map((i) => active.map((j) => (i === j ? moments[i]![j]! : (1 - shrinkage) * moments[i]![j]!)));
    const raw = solve(sub, active.map(() => 1));
    if (!raw) break;
    const total = raw.reduce((a, b) => a + b, 0);
    const weights = raw.map((w) => w / total);
    const worst = weights.reduce((low, w, k) => (w < weights[low]! ? k : low), 0);
    if (weights[worst]! >= 0) {
      const result = new Array<number>(n).fill(0);
      active.forEach((source, k) => { result[source] = weights[k]!; });
      return result;
    }
    active = active.filter((_, k) => k !== worst);
  }
  return new Array<number>(n).fill(1 / n);
}

/** Weighted projection over the sources that published, weights renormalized. */
export function combineProjection(values: Record<string, number>, weights: Record<string, number>) {
  let sum = 0;
  let total = 0;
  for (const [source, value] of Object.entries(values)) {
    const weight = weights[source] ?? 0;
    sum += weight * value;
    total += weight;
  }
  return total > 0 ? sum / total : null;
}
