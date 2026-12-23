/** Small, deterministic ridge regression for offline candidates. No data access or promotion. */
export type TrainingExample = { x: readonly number[]; y: number };
export type Ridge = { center: number[]; scale: number[]; intercept: number; coefficients: number[]; n: number };
const avg = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

export function fitRidge(rows: readonly TrainingExample[], width: number, penalty: number, minimum: number, legacyPenalizeIntercept = false): Ridge | null {
  if (!Number.isInteger(width) || width < 0 || width > 40 || !Number.isFinite(penalty) || penalty <= 0 || !Number.isInteger(minimum) || minimum < 2) throw new Error("Invalid ridge specification");
  if (rows.some(r => r.x.length !== width || !r.x.every(Number.isFinite) || !Number.isFinite(r.y))) throw new Error("Invalid training row");
  if (rows.length < Math.max(minimum, width + 2)) return null;
  const center = Array.from({ length: width }, (_, j) => avg(rows.map(r => r.x[j]!)));
  const scale = center.map((c, j) => Math.sqrt(avg(rows.map(r => (r.x[j]! - c) ** 2))) || 1);
  const n = width + 1;
  const a = Array.from({ length: n }, (_, i) => Array.from({ length: n + 1 }, (_, j) => i === j && (i > 0 || legacyPenalizeIntercept) ? penalty : 0));
  for (const r of rows) {
    const x = [1, ...r.x.map((v, j) => (v - center[j]!) / scale[j]!)];
    for (let i = 0; i < n; i++) {
      a[i]![n]! += x[i]! * r.y;
      for (let j = 0; j < n; j++) a[i]![j]! += x[i]! * x[j]!;
    }
  }
  for (let i = 0; i < n; i++) {
    let pivot = i;
    for (let j = i + 1; j < n; j++) if (Math.abs(a[j]![i]!) > Math.abs(a[pivot]![i]!)) pivot = j;
    [a[i], a[pivot]] = [a[pivot]!, a[i]!];
    const v = a[i]![i]!;
    for (let k = i; k <= n; k++) a[i]![k]! /= v;
    for (let j = 0; j < n; j++) if (j !== i) {
      const v = a[j]![i]!;
      for (let k = i; k <= n; k++) a[j]![k]! -= v * a[i]![k]!;
    }
  }
  const beta = a.map(r => r[n]!);
  if (!beta.every(Number.isFinite)) throw new Error("Non-finite fit");
  return { center, scale, intercept: beta[0]!, coefficients: beta.slice(1), n: rows.length };
}
/** Only for reproducing studies frozen before the intercept correction. */
export function legacyRidge(rows: readonly TrainingExample[], width:number, penalty:number, minimum:number){
  return fitRidge(rows,width,penalty,minimum,true);
}
export function ridgePrediction(model: Ridge, x: readonly number[]): number {
  if (x.length !== model.coefficients.length || !x.every(Number.isFinite)) throw new Error("Invalid prediction row");
  return model.intercept + x.reduce((s, v, j) => s + model.coefficients[j]! * (v - model.center[j]!) / model.scale[j]!, 0);
}
