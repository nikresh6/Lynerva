// Aggregations over evaluated records. Pure and isomorphic, so the server, the tests and the screen
// use identical maths. Money is in cents internally and dollars in the types below.
import { bootstrapMeanInterval, brierScore, calibrationBins, logLoss, wilsonInterval } from "@/lib/model/eval/metrics";
import type { EvalRecord } from "./types";

export const MIN_SCORED = 30;
const EPS = 1e-4;

export type Window = "all" | 4 | 2 | 1;

/** Records from the last N weeks that have any record. Weeks, not calendar days, because that is the unit of a slate. */
export function inWindow(records: EvalRecord[], window: Window) {
  if (window === "all" || !records.length) return records;
  const last = Math.max(...records.map((r) => r.week));
  return records.filter((r) => r.week > last - window);
}

export type Point = { index: number; record: EvalRecord; net: number; gross: number; fees: number; spent: number };

/** Running totals in game order. Records with no priceable order are skipped and counted by the caller. */
export function cumulative(records: EvalRecord[]): Point[] {
  let net = 0, gross = 0, fees = 0, spent = 0;
  const out: Point[] = [];
  for (const record of records) {
    if (!record.order) continue;
    const o = record.order;
    net += o.netCents; gross += o.payoutCents - o.costCents; fees += o.feeCents; spent += o.costCents + o.feeCents;
    out.push({ index: out.length, record, net: net / 100, gross: gross / 100, fees: fees / 100, spent: spent / 100 });
  }
  return out;
}

/** Largest fall from a running peak of cumulative net result, in dollars. The peak starts at zero. */
export function drawdown(points: Point[]) {
  let peak = 0, worst = 0, peakAt = -1, from = -1, to = -1;
  points.forEach((p, i) => {
    if (p.net > peak) { peak = p.net; peakAt = i; }
    if (peak - p.net > worst) { worst = peak - p.net; from = peakAt; to = i; }
  });
  return { amount: worst, from, to };
}

export function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** 95% bootstrap interval for total net over total spent. Seeded, so it repeats exactly. */
function roiInterval(orders: Array<{ net: number; spent: number }>, iterations = 1_000): [number, number] | null {
  if (orders.length < 10) return null;
  const rnd = seeded(7);
  const ratios: number[] = [];
  for (let i = 0; i < iterations; i += 1) {
    let n = 0, s = 0;
    for (let j = 0; j < orders.length; j += 1) { const o = orders[Math.floor(rnd() * orders.length)]!; n += o.net; s += o.spent; }
    ratios.push(n / s);
  }
  ratios.sort((a, b) => a - b);
  return [ratios[Math.floor(iterations * 0.025)]!, ratios[Math.ceil(iterations * 0.975) - 1]!];
}

export type Summary = {
  n: number; priced: number; wins: number; winRate: number | null; winInterval: [number, number] | null;
  gross: number; fees: number; net: number; spent: number; roi: number | null; roiInterval: [number, number] | null;
  maxDrawdown: number;
};

export function summarize(records: EvalRecord[]): Summary {
  const priced = cumulative(records);
  const last = priced.at(-1);
  const orders = records.flatMap((r) => (r.order ? [{ net: r.order.netCents, spent: r.order.costCents + r.order.feeCents }] : []));
  const wins = records.filter((r) => r.sideWon === 1).length;
  return {
    n: records.length, priced: priced.length, wins, winRate: records.length ? wins / records.length : null,
    winInterval: records.length ? wilsonInterval(wins, records.length) : null,
    gross: last?.gross ?? 0, fees: last?.fees ?? 0, net: last?.net ?? 0, spent: last?.spent ?? 0,
    roi: last && last.spent > 0 ? last.net / last.spent : null, roiInterval: roiInterval(orders), maxDrawdown: drawdown(priced).amount,
  };
}

export type Scoring = {
  n: number; enough: boolean;
  modelBrier: number | null; marketBrier: number | null; modelLogLoss: number | null; marketLogLoss: number | null;
  /** Model log loss minus market log loss, per market. Negative favours the model. */
  paired: { mean: number; interval: [number, number] | null } | null;
};

const ll = (p: number, yes: number) => -Math.log(Math.min(1 - EPS, Math.max(EPS, yes ? p : 1 - p)));

/** Scored on the YES side of every record so choosing a side cannot flatter either forecast. */
export function scoring(records: EvalRecord[]): Scoring {
  const n = records.length;
  const model = records.map((r) => r.modelYes), market = records.map((r) => r.marketYes), y = records.map((r) => r.yes);
  const enough = n >= MIN_SCORED;
  const diffs = records.map((r) => ll(r.modelYes, r.yes) - ll(r.marketYes, r.yes));
  return {
    n, enough,
    modelBrier: enough ? brierScore(model, y) : null, marketBrier: enough ? brierScore(market, y) : null,
    modelLogLoss: enough ? logLoss(model, y) : null, marketLogLoss: enough ? logLoss(market, y) : null,
    paired: enough ? { mean: diffs.reduce((a, b) => a + b, 0) / n, interval: bootstrapMeanInterval(diffs, 1_000) } : null,
  };
}

export type Group = { label: string; records: EvalRecord[]; summary: Summary; scoring: Scoring };

export function breakdown(records: EvalRecord[], keyOf: (r: EvalRecord) => string, order?: string[]): Group[] {
  const map = new Map<string, EvalRecord[]>();
  for (const r of records) map.set(keyOf(r), [...(map.get(keyOf(r)) ?? []), r]);
  const labels = [...map.keys()].sort((a, b) => (order ? order.indexOf(a) - order.indexOf(b) : a.localeCompare(b, undefined, { numeric: true })));
  return labels.map((label) => ({ label, records: map.get(label)!, summary: summarize(map.get(label)!), scoring: scoring(map.get(label)!) }));
}

export const GRADE_BANDS = ["90+", "80-89", "70-79", "below 70", "no grade"];
export function gradeBandOf(r: EvalRecord) {
  const g = r.grade;
  return g === null ? "no grade" : g >= 90 ? "90+" : g >= 80 ? "80-89" : g >= 70 ? "70-79" : "below 70";
}

export function calibration(records: EvalRecord[], which: "model" | "market") {
  return calibrationBins(records.map((r) => (which === "model" ? r.modelYes : r.marketYes)), records.map((r) => r.yes), 10);
}
