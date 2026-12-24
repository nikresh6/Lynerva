/** Huddlemark's grade on a contract: the existing grade v1 formula, fed by the new forecasts. */
import { lynervaScore } from "@/lib/markets/math";
import type { DeskMarket, Quote, Rung } from "./types";

/** The formula is v1. The reliability input differs, so frozen rows name this version instead of plain v1. */
export const GRADE_VERSION = "grade-v1-desk";
/** The typical stored reliability of the older model (its median, rounded down). The new forecasts do not have their own yet. */
const RELIABILITY = 0.8;
export const MIN_GRADED_PRICE = 0.1, MAX_GRADED_PRICE = 0.9, MAX_GRADED_SPREAD_BPS = 1_000;

/**
 * Null when a grade would mislead: a long shot, a near lock, or a line without a tight price on both sides.
 * Small gaps look like huge returns at a few cents, which is what broke an earlier grade.
 */
export function gradeSide(o: { chance: number; price: number; activeChance: number | null; quote: Pick<Quote, "yesBid" | "yesAsk"> }): number | null {
  const { yesBid, yesAsk } = o.quote;
  if (o.price < MIN_GRADED_PRICE || o.price > MAX_GRADED_PRICE || yesBid === null || yesAsk === null || yesAsk - yesBid > MAX_GRADED_SPREAD_BPS) return null;
  const probabilityBps = Math.round(o.chance * 10_000), priceBps = Math.round(o.price * 10_000);
  return lynervaScore({
    probabilityBps, priceBps, edgeBps: probabilityBps - priceBps, expectedRoi: (probabilityBps - priceBps) / priceBps,
    reliabilityBps: Math.round(RELIABILITY * (o.activeChance ?? 1) * 10_000), recommendedSide: "yes",
    // These describe the listing or the older history blend. The v1 score does not use them.
    seasonHits: null, seasonGames: null, last10Hits: null, sampleSize: 0, liquidityCents: null, volumeCents: null, spreadBps: null, ageSeconds: 0,
  })?.score ?? null;
}

export type Headline = { market: DeskMarket; rung: Rung & { best: NonNullable<Rung["best"]> } };
export const byGrade = (a: Headline, b: Headline) => (b.rung.best.grade ?? -1) - (a.rung.best.grade ?? -1) || b.rung.best.edge - a.rung.best.edge || a.rung.ticker.localeCompare(b.rung.ticker);

/** The one line that stands for a market: its highest grade, then its best edge. Markets and Results use the same rule. */
export function headline(market: DeskMarket): Headline | null {
  return market.rungs.flatMap((r) => (r.best ? [{ market, rung: r as Headline["rung"] }] : [])).sort(byGrade)[0] ?? null;
}

/** A gap wider than this is far more often late news than a mispriced contract. */
export const WIDE_GAP = 0.2;
/**
 * A player market with only our own number. Kalshi mostly lists players whose role is growing, and our number alone ran low
 * on them in October (docs/EVAL.md, "Why nearly every pick was an under"). No grade and no bet until an outside source has one.
 */
export const alone = (m: Pick<DeskMarket, "playerId" | "mix">) => m.playerId !== null && !m.mix;
/** Markets where our forecast is probably missing something. They are listed apart from the graded ones. */
export const checkNews = (h: Headline) => !!h.market.unclear || !!h.market.mix?.apart || h.rung.best.edge > WIDE_GAP;

export const BANDS = [{ id: "90", label: "90 and up", min: 90, max: 100 }, { id: "80", label: "80 to 89", min: 80, max: 89 }, { id: "70", label: "70 to 79", min: 70, max: 79 }, { id: "60", label: "60 to 69", min: 60, max: 69 }, { id: "0", label: "Below 60", min: 0, max: 59 }] as const;
export const bandOf = (grade: number) => BANDS.find((b) => grade >= b.min)!;
