import { KALSHI_TAKER_FEE_RATE, kalshiOrderReturn, kalshiTakerFeeBps } from "@/lib/markets/math";
import { atLeast, type Pmf } from "@/lib/independent/pmf";
import type { Quote, Rung, Side } from "./types";

/** Kalshi's taker fee for one contract, as a share of a dollar, before the per-order rounding. */
export const feePerContract = (price: number) => KALSHI_TAKER_FEE_RATE * price * (1 - price);

/** What one side is worth at its asking price: chance minus price minus fee, and that over the money spent. */
export function sideValue(chance: number, askBps: number | null) {
  if (askBps === null || askBps <= 0 || askBps >= 10_000) return null;
  const price = askBps / 10_000;
  const cost = price + feePerContract(price);
  return { price, chance, edge: chance - cost, roi: (chance - cost) / cost };
}

/** The better side after the fee. It can still be negative: most markets are priced fairly. */
export function bestSide(chance: number, q: Quote): Omit<NonNullable<Rung["best"]>, "grade"> | null {
  const yes = sideValue(chance, q.yesAsk), no = sideValue(1 - chance, q.noAsk);
  if (!yes && !no) return null;
  const side: Side = !no || (yes && yes.edge >= no.edge) ? "yes" : "no";
  const v = (side === "yes" ? yes : no)!;
  return { side, price: v.price, chance: v.chance, edge: v.edge, roi: v.roi };
}

/** A model never gets to claim certainty about a football game. */
export const boundChance = (p: number) => Math.min(0.995, Math.max(0.005, p));

/** Chance of at least `line`, from a stored forecast distribution. */
export const chanceAtLeast = (d: Pmf, line: number) => boundChance(atLeast(d, line));

/** Rushing and receiving touchdowns together. The two are treated as independent, which is close but not exact. */
export function addDistributions(a: Pmf, b: Pmf): Pmf {
  const p = Array<number>(a.p.length + b.p.length - 1).fill(0);
  a.p.forEach((x, i) => b.p.forEach((y, j) => { p[i + j]! += x * y; }));
  return { offset: a.offset + b.offset, p };
}

/**
 * Money on one settled bet. Kalshi settles between 0 and 1 when a player does not play, so the payout follows
 * the settlement value. Null when the stake cannot buy one contract.
 */
export function settleBet(o: { priceBps: number; stakeCents: number; side: Side; yesValueBps: number | null }) {
  const order = kalshiOrderReturn({ priceBps: o.priceBps, stakeCents: o.stakeCents, won: false });
  if (!order) return null;
  const spentCents = order.costCents + order.feeCents;
  const base = { contracts: order.contracts, spentCents, feeCents: order.feeCents };
  if (o.yesValueBps === null) return { ...base, payoutCents: null, netCents: null };
  const value = o.side === "yes" ? o.yesValueBps : 10_000 - o.yesValueBps;
  const payoutCents = Math.round((order.contracts * value) / 100);
  return { ...base, payoutCents, netCents: payoutCents - spentCents };
}

/** Profit if an open position were sold now at the buyers' price, after the fee to sell. */
export const sellNow = (contracts: number, bidBps: number, spentCents: number) => Math.round((contracts * bidBps) / 100) - (bidBps > 0 ? kalshiTakerFeeBps(bidBps, contracts) / 100 : 0) - spentCents;
