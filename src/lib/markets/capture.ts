// Rules for what price and prediction history is worth keeping. Pure, so the
// storage volume can be reasoned about and tested without a database.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Nothing is stored twice for one listing inside this window. */
export const CAPTURE_MIN_GAP_MS = 5 * MINUTE;
const UNKNOWN_KICKOFF_INTERVAL_MS = 4 * HOUR;
const PRICE_MOVE_BPS = 100;
// A prediction row is about ten times a quote row, so it needs a bigger move.
// Quote snapshots keep the finer price history.
const PROBABILITY_MOVE_BPS = 200;
const PREDICTION_PRICE_MOVE_BPS = 300;
const GRADE_MOVE = 5;

/**
 * How often an unchanged value is re-recorded. Tighter near kickoff, when the
 * closing line matters. Null once the game has started: history is pregame only.
 */
export function captureIntervalMs(kickoffAt: Date | null, now: Date) {
  if (!kickoffAt || !Number.isFinite(kickoffAt.getTime())) return UNKNOWN_KICKOFF_INTERVAL_MS;
  const hours = (kickoffAt.getTime() - now.getTime()) / HOUR;
  if (hours <= 0) return null;
  if (hours > 72) return 12 * HOUR;
  if (hours > 24) return 4 * HOUR;
  if (hours > 6) return HOUR;
  if (hours > 1) return 15 * MINUTE;
  return CAPTURE_MIN_GAP_MS;
}

/** How often an unchanged prediction is re-recorded. Null after kickoff. */
export function predictionIntervalMs(kickoffAt: Date | null, now: Date) {
  if (!kickoffAt || !Number.isFinite(kickoffAt.getTime())) return 12 * HOUR;
  const hours = (kickoffAt.getTime() - now.getTime()) / HOUR;
  if (hours <= 0) return null;
  if (hours > 6) return 12 * HOUR;
  if (hours > 1) return 2 * HOUR;
  return 15 * MINUTE;
}

export type Quote = {
  yesBidBps: number | null;
  yesAskBps: number | null;
  noBidBps: number | null;
  noAskBps: number | null;
};
export type QuoteMark = Quote & { capturedAt: Date };

const moved = (before: number | null, after: number | null, threshold: number) =>
  before === null || after === null ? before !== after : Math.abs(before - after) >= threshold;

export function shouldSnapshot(
  previous: QuoteMark | undefined,
  quote: Quote,
  intervalMs: number,
  now: Date,
) {
  const prices = [quote.yesBidBps, quote.yesAskBps, quote.noBidBps, quote.noAskBps];
  if (prices.every((price) => price === null)) return false;
  if (!previous) return true;
  const age = now.getTime() - previous.capturedAt.getTime();
  if (age < CAPTURE_MIN_GAP_MS) return false;
  return (
    age >= intervalMs ||
    moved(previous.yesBidBps, quote.yesBidBps, PRICE_MOVE_BPS) ||
    moved(previous.yesAskBps, quote.yesAskBps, PRICE_MOVE_BPS) ||
    moved(previous.noBidBps, quote.noBidBps, PRICE_MOVE_BPS) ||
    moved(previous.noAskBps, quote.noAskBps, PRICE_MOVE_BPS)
  );
}

export type PredictionValues = {
  probabilityBps: number;
  priceBps: number;
  grade: number | null;
  side: string | null;
  modelVersion: string | null;
};
export type PredictionMark = PredictionValues & { predictedAt: Date };

export function shouldRecordPrediction(
  previous: PredictionMark | undefined,
  current: PredictionValues,
  intervalMs: number,
  now: Date,
) {
  if (!previous) return true;
  const age = now.getTime() - previous.predictedAt.getTime();
  if (age < CAPTURE_MIN_GAP_MS) return false;
  return (
    age >= intervalMs ||
    previous.side !== current.side ||
    previous.modelVersion !== current.modelVersion ||
    moved(previous.probabilityBps, current.probabilityBps, PROBABILITY_MOVE_BPS) ||
    moved(previous.priceBps, current.priceBps, PREDICTION_PRICE_MOVE_BPS) ||
    moved(previous.grade, current.grade, GRADE_MOVE)
  );
}

/** Two runs in the same window produce the same id, so the second is a no-op. */
export function captureId(kind: "snapshot" | "prediction", listingId: string, at: Date) {
  return `${kind}_${listingId}_${Math.floor(at.getTime() / CAPTURE_MIN_GAP_MS)}`;
}
