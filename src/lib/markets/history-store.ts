import "server-only";

import { and, desc, gt, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { marketPriceSnapshots, predictions } from "@/db/schema";
import type { PredictionMark, QuoteMark } from "./capture";
import { notQuarantined } from "@/lib/quarantine";

// Longer than the slowest capture interval, so "nothing found" really does
// mean the value is due to be recorded again.
const LOOKBACK_MS = 13 * 60 * 60_000;
// Neon's free project limit is 512 MB. Leave room for scores and settlement.
const DEFAULT_BUDGET_MB = 450;

export async function databaseOverBudget() {
  const budget = Number(process.env.HUDDLEMARK_DB_BUDGET_MB) || DEFAULT_BUDGET_MB;
  const [row] = await getDb().execute(sql`select pg_database_size(current_database()) as bytes`);
  return Number((row as { bytes: unknown }).bytes) >= budget * 1024 * 1024;
}

/** One row per listing, read through the (listing_id, captured_at) index. */
export async function latestQuotes(listingIds: string[], now: Date) {
  const latest = new Map<string, QuoteMark>();
  if (!listingIds.length) return latest;
  const rows = await getDb()
    .selectDistinctOn([marketPriceSnapshots.listingId], {
      listingId: marketPriceSnapshots.listingId,
      capturedAt: marketPriceSnapshots.capturedAt,
      yesBidBps: marketPriceSnapshots.yesBidBps,
      yesAskBps: marketPriceSnapshots.yesAskBps,
      noBidBps: marketPriceSnapshots.noBidBps,
      noAskBps: marketPriceSnapshots.noAskBps,
    })
    .from(marketPriceSnapshots)
    .where(and(
      inArray(marketPriceSnapshots.listingId, listingIds),
      gt(marketPriceSnapshots.capturedAt, new Date(now.getTime() - LOOKBACK_MS)),
    ))
    .orderBy(marketPriceSnapshots.listingId, desc(marketPriceSnapshots.capturedAt));
  for (const row of rows) latest.set(row.listingId, row);
  return latest;
}

/** Selects only the few values the change rules compare, never the full row. */
export async function latestPredictions(marketIds: string[], now: Date) {
  const latest = new Map<string, PredictionMark>();
  if (!marketIds.length) return latest;
  const rows = await getDb()
    .selectDistinctOn([predictions.listingId], {
      listingId: predictions.listingId,
      predictedAt: predictions.predictedAt,
      probabilityBps: predictions.predictedProbabilityBps,
      priceBps: predictions.executablePriceBps,
      grade: sql<string | null>`${predictions.features}->>'lynervaScore'`,
      side: sql<string | null>`${predictions.features}->>'recommendedSide'`,
      modelVersion: sql<string | null>`${predictions.features}->>'modelVersion'`,
    })
    .from(predictions)
    .where(and(
      inArray(predictions.normalizedMarketId, marketIds),
      notQuarantined(predictions.createdAt),
      gt(predictions.predictedAt, new Date(now.getTime() - LOOKBACK_MS)),
    ))
    .orderBy(predictions.listingId, desc(predictions.predictedAt));
  for (const row of rows) {
    latest.set(row.listingId, { ...row, grade: row.grade === null ? null : Number(row.grade) });
  }
  return latest;
}
