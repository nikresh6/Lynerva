/**
 * Probability mass functions on whole numbers. Every forecast is one of these, so any line, push or
 * interval is read from the stored distribution without refitting anything.
 *
 * A pmf is an offset and an array: p[i] is the probability of the value offset + i.
 */

export type Pmf = { offset: number; p: number[] };

const TAIL = 1e-9;
const LOG_FLOOR = Math.log(1e-12);

export const point = (value: number): Pmf => ({ offset: Math.round(value), p: [1] });
export const total = (d: Pmf) => d.p.reduce((a, b) => a + b, 0);
export const mean = (d: Pmf) => d.p.reduce((a, q, i) => a + q * (d.offset + i), 0);
export function variance(d: Pmf) {
  const m = mean(d);
  return d.p.reduce((a, q, i) => a + q * (d.offset + i - m) ** 2, 0);
}
export const exactly = (d: Pmf, k: number) => d.p[k - d.offset] ?? 0;
/** P(X <= k) */
export function cdf(d: Pmf, k: number) {
  let s = 0;
  const end = Math.min(d.p.length - 1, k - d.offset);
  for (let i = 0; i <= end; i += 1) s += d.p[i]!;
  return Math.min(1, s);
}
/** P(X >= k): an "over" at a whole-number line. */
export const atLeast = (d: Pmf, k: number) => Math.max(0, 1 - cdf(d, k - 1));

export function normalize(d: Pmf): Pmf {
  const s = total(d);
  return s > 0 ? { offset: d.offset, p: d.p.map((q) => q / s) } : d;
}

/** Drops negligible tails and renormalizes. */
export function trim(d: Pmf, eps = TAIL): Pmf {
  let lo = 0;
  let hi = d.p.length - 1;
  while (lo < hi && d.p[lo]! < eps) lo += 1;
  while (hi > lo && d.p[hi]! < eps) hi -= 1;
  return normalize({ offset: d.offset + lo, p: d.p.slice(lo, hi + 1) });
}

export function quantile(d: Pmf, q: number) {
  let s = 0;
  for (let i = 0; i < d.p.length; i += 1) {
    s += d.p[i]!;
    if (s >= q - 1e-12) return d.offset + i;
  }
  return d.offset + d.p.length - 1;
}

/** Smallest central interval with at least `level` probability (equal tails). */
export const centralInterval = (d: Pmf, level: number): [number, number] => [quantile(d, (1 - level) / 2), quantile(d, 1 - (1 - level) / 2)];

/**
 * The shortest whole-number range that holds at least `level` of the probability. Ties go to the range holding more
 * probability (so a rare outcome such as -1 yards never replaces a likelier one), then to the lower start. Unlike the central interval it does not over-cover a distribution with a
 * large point mass at its low end (zero yards, zero catches): on Week 15 the central 80% interval held 84-97% of the mass.
 */
export function shortestInterval(d: Pmf, level: number): [number, number] {
  const n = d.p.length;
  const pre = new Array<number>(n + 1).fill(0);
  for (let i = 0; i < n; i += 1) pre[i + 1] = pre[i]! + d.p[i]!;
  const need = Math.min(level, pre[n]!) - 1e-12;
  let best: [number, number] = [d.offset, d.offset + n - 1];
  let bestWidth = n, bestHeld = -Infinity;
  let h = 0;
  for (let l = 0; l < n; l += 1) {
    if (h < l) h = l;
    while (h < n && pre[h + 1]! - pre[l]! < need) h += 1;
    if (h >= n) break;
    const width = h - l, held = pre[h + 1]! - pre[l]!;
    if (width < bestWidth || (width === bestWidth && held > bestHeld + 1e-12)) {
      best = [d.offset + l, d.offset + h]; bestWidth = width; bestHeld = held;
    }
  }
  return best;
}

export const logScore = (d: Pmf, x: number) => Math.max(LOG_FLOOR, Math.log(Math.max(0, exactly(d, Math.round(x)))));

/** Ranked probability score on whole numbers (CRPS for a discrete forecast). Lower is better. */
export function rps(d: Pmf, x: number) {
  const lo = Math.min(d.offset, Math.round(x));
  const hi = Math.max(d.offset + d.p.length - 1, Math.round(x));
  let s = 0;
  let F = 0;
  for (let k = lo; k <= hi; k += 1) {
    F += exactly(d, k);
    const step = x <= k ? 1 : 0;
    s += (F - step) ** 2;
  }
  return s;
}

/** Randomized PIT: uniform between F(x-1) and F(x), with a supplied uniform draw. */
export const pit = (d: Pmf, x: number, u: number) => cdf(d, x - 1) + u * exactly(d, x);

export function mixture(weights: readonly number[], parts: readonly Pmf[]): Pmf {
  const lo = Math.min(...parts.map((d) => d.offset));
  const hi = Math.max(...parts.map((d) => d.offset + d.p.length - 1));
  const p = new Array<number>(hi - lo + 1).fill(0);
  parts.forEach((d, j) => {
    const w = weights[j]!;
    if (!w) return;
    d.p.forEach((q, i) => { p[d.offset + i - lo] += w * q; });
  });
  return { offset: lo, p };
}

/** Sum over k of P(count = k) times the conditional pmf given k. */
export function compound(count: Pmf, given: (k: number) => Pmf, eps = 1e-12): Pmf {
  const weights: number[] = [];
  const parts: Pmf[] = [];
  count.p.forEach((q, i) => {
    if (q < eps) return;
    weights.push(q);
    parts.push(given(count.offset + i));
  });
  return parts.length ? mixture(weights, parts) : point(0);
}

export function fromSamples(values: readonly number[]): Pmf {
  const ints = values.map((v) => Math.round(v));
  const lo = Math.min(...ints);
  const p = new Array<number>(Math.max(...ints) - lo + 1).fill(0);
  for (const v of ints) p[v - lo] += 1 / ints.length;
  return { offset: lo, p };
}

// ---------------------------------------------------------------- special functions

const LANCZOS = [676.5203681218851, -1259.1392167224028, 771.3234287776531, -176.6150291621406, 12.507343278686905, -0.13857109526572012, 9.984369578019572e-6, 1.5056327351493116e-7];
export function lgamma(x: number): number {
  if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - lgamma(1 - x);
  const z = x - 1;
  let a = 0.9999999999998099;
  const t = z + 7.5;
  for (let i = 0; i < LANCZOS.length; i += 1) a += LANCZOS[i]! / (z + i + 1);
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

const lchoose = (n: number, k: number) => lgamma(n + 1) - lgamma(k + 1) - lgamma(n - k + 1);
const lbeta = (a: number, b: number) => lgamma(a) + lgamma(b) - lgamma(a + b);

/** Regularized lower incomplete gamma P(a, x) (series below a+1, continued fraction above). */
export function regGammaP(a: number, x: number): number {
  if (x <= 0) return 0;
  const lead = -x + a * Math.log(x) - lgamma(a);
  if (x < a + 1) {
    let sum = 1 / a;
    let term = sum;
    for (let n = 1; n < 500; n += 1) {
      term *= x / (a + n);
      sum += term;
      if (Math.abs(term) < Math.abs(sum) * 1e-15) break;
    }
    return Math.min(1, sum * Math.exp(lead));
  }
  let b = x + 1 - a;
  let c = 1e300;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 500; i += 1) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c;
    if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < 1e-15) break;
  }
  return Math.max(0, 1 - Math.exp(lead) * h);
}

/** CDF of a gamma(shape, scale) at x. */
export const gammaCdf = (shape: number, scale: number, x: number) => regGammaP(shape, x / scale);

// ---------------------------------------------------------------- families

export function binomial(n: number, p: number): Pmf {
  if (n <= 0) return point(0);
  const q = Math.min(1, Math.max(0, p));
  if (q === 0) return point(0);
  if (q === 1) return point(n);
  const out = new Array<number>(n + 1);
  const lp = Math.log(q);
  const lq = Math.log(1 - q);
  for (let k = 0; k <= n; k += 1) out[k] = Math.exp(lchoose(n, k) + k * lp + (n - k) * lq);
  return { offset: 0, p: out };
}

/** Beta-binomial(n, a, b): a binomial whose success chance is itself uncertain, Beta(a, b). */
export function betaBinomial(n: number, a: number, b: number): Pmf {
  if (n <= 0) return point(0);
  const out = new Array<number>(n + 1);
  const base = lbeta(a, b);
  for (let k = 0; k <= n; k += 1) out[k] = Math.exp(lchoose(n, k) + lbeta(k + a, n - k + b) - base);
  return normalize({ offset: 0, p: out });
}

/** Negative binomial with mean m and size r (variance m + m^2 / r), tail cut at 1e-9. */
export function negBin(m: number, r: number, maxK = 2000): Pmf {
  if (m <= 1e-9) return point(0);
  const p = r / (r + m);
  const out: number[] = [];
  let lp = r * Math.log(p);
  let acc = 0;
  for (let k = 0; k <= maxK; k += 1) {
    if (k > 0) lp += Math.log((k - 1 + r) / k) + Math.log(1 - p);
    const v = Math.exp(lp);
    out.push(v);
    acc += v;
    if (k > m && 1 - acc < TAIL) break;
  }
  return normalize({ offset: 0, p: out });
}

export function poisson(m: number): Pmf {
  if (m <= 1e-9) return point(0);
  const out: number[] = [];
  let lp = -m;
  let acc = 0;
  for (let k = 0; k <= 1000; k += 1) {
    if (k > 0) lp += Math.log(m / k);
    const v = Math.exp(lp);
    out.push(v);
    acc += v;
    if (k > m && 1 - acc < TAIL) break;
  }
  return normalize({ offset: 0, p: out });
}

/**
 * Yards from n plays, each gamma(shape, scale) minus `shift` (so short losses are possible),
 * discretized to whole yards. The sum of n is gamma(n * shape, scale) minus n * shift.
 */
export function gammaSum(n: number, shape: number, scale: number, shift = 0): Pmf {
  if (n <= 0) return point(0);
  const a = n * shape;
  const s = n * shift;
  const m = a * scale;
  const sd = Math.sqrt(a) * scale;
  const hi = Math.ceil(m + 9 * sd + 10);
  const lo = Math.floor(-s);
  // Bin for whole value y covers gamma values (y + s - 0.5, y + s + 0.5].
  const out = new Array<number>(hi - lo + 1).fill(0);
  let prev = 0;
  for (let y = lo; y <= hi; y += 1) {
    const upper = y + s + 0.5;
    const F = upper <= 0 ? 0 : gammaCdfFast(a, scale, upper);
    out[y - lo] = Math.max(0, F - prev);
    prev = F;
  }
  return trim({ offset: lo, p: out });
}

// The exact CDF is cheap enough for the first bins and for large shapes it converges fast.
const gammaCdfFast = (a: number, scale: number, x: number) => regGammaP(a, x / scale);
