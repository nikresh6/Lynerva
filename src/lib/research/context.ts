// Context learning for Phase 11: factors are learned against the residual of the
// baseline forecast (actual minus consensus), so what sources already priced is not
// counted twice. Pure and deterministic.
import { seeded } from "@/lib/results/stats";

/**
 * A context factor. Its value must be computable from information available before the
 * forecast cutoff; the research runner builds values only from earlier games and the
 * schedule. A missing value contributes zero (no adjustment).
 */
export type ContextFactor<O = never> = {
  id: string;
  statistics: readonly string[];
  value: (o: O) => number | null;
  status: "experimental" | "validated" | "rejected" | "unavailable";
};

export function contextVector<O>(factors: readonly ContextFactor<O>[], statistic: string, o: O): number[] {
  return factors.filter((f) => f.statistics.includes(statistic)).map((f) => {
    const v = f.value(o);
    return v === null || !Number.isFinite(v) ? 0 : v;
  });
}

export type Ridge = { coef: number[] };

/** Ridge regression without intercept (residual targets are already centred by the bias step). */
export function fitRidge(X: number[][], y: number[], lambda: number): Ridge {
  const p = X[0]?.length ?? 0;
  if (!X.length || !p) return { coef: [] };
  const A = Array.from({ length: p }, (_, i) => Array.from({ length: p + 1 }, (_, j) => (i === j ? lambda : 0)));
  X.forEach((row, r) => {
    for (let i = 0; i < p; i += 1) {
      for (let j = 0; j < p; j += 1) A[i]![j]! += row[i]! * row[j]!;
      A[i]![p]! += row[i]! * y[r]!;
    }
  });
  for (let c = 0; c < p; c += 1) {
    let piv = c;
    for (let r = c + 1; r < p; r += 1) if (Math.abs(A[r]![c]!) > Math.abs(A[piv]![c]!)) piv = r;
    [A[c], A[piv]] = [A[piv]!, A[c]!];
    const d = A[c]![c]!;
    if (Math.abs(d) < 1e-15) return { coef: Array(p).fill(0) };
    for (let r = 0; r < p; r += 1) {
      if (r === c) continue;
      const f = A[r]![c]! / d;
      for (let j = c; j <= p; j += 1) A[r]![j]! -= f * A[c]![j]!;
    }
  }
  return { coef: A.map((row, i) => row[p]! / row[i]!) };
}

export const predictRidge = (m: Ridge, x: number[]) => m.coef.reduce((a, c, i) => a + c * (x[i] ?? 0), 0);

/** 95% interval for a mean, resampling whole clusters (games) so correlated outcomes are not counted as independent. */
export function clusteredBootstrapMean(values: number[], clusters: string[], iterations = 2000, seed = 1): [number, number] | null {
  const by = new Map<string, number[]>();
  values.forEach((v, i) => by.set(clusters[i]!, [...(by.get(clusters[i]!) ?? []), v]));
  const groups = [...by.keys()].sort().map((k) => by.get(k)!);
  if (groups.length < 2) return null;
  const rnd = seeded(seed);
  const means: number[] = [];
  for (let it = 0; it < iterations; it += 1) {
    let s = 0, n = 0;
    for (let g = 0; g < groups.length; g += 1) {
      const pick = groups[Math.floor(rnd() * groups.length)]!;
      for (const v of pick) { s += v; n += 1; }
    }
    means.push(s / n);
  }
  means.sort((a, b) => a - b);
  return [means[Math.floor(0.025 * iterations)]!, means[Math.min(iterations - 1, Math.floor(0.975 * iterations))]!];
}
