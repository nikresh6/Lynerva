import "server-only";

import { and, desc, eq, isNull, lt, lte, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { acquireJobLease } from "@/lib/background/job-lease";
import { ProviderError } from "@/lib/providers/http";
import {
  marketListings,
  predictionResults,
  predictions,
  weeklyScorecardPicks,
} from "@/db/schema";
import { fetchKalshiMarketSettlement } from "@/lib/kalshi";
import { scorePredictionResult } from "./evaluation";
import { pendingContextTickers,gradeContextTicker,reuseKnownContextOutcomes } from "./context-research";
import { recommendedPredictionPerspective } from "./prediction-perspective";

const LOCKED_SETTLEMENT_RECHECK_MS = 60_000;
let lockedSettlementLastCheckedAt = 0;
let lockedSettlementInflight: Promise<{
  checked: number;
  settledMarkets: number;
  graded: number;
}> | null = null;

async function fetchSettlements(tickers: string[]) {
  const byTicker = new Map<
    string,
    Awaited<ReturnType<typeof fetchKalshiMarketSettlement>>
  >();

  // Kalshi has already rate-limited bursty NFL-series traffic in production.
  // Settlement checks are intentionally small and paced so stale scorecards do
  // not create a second request burst.
  for (let index = 0; index < tickers.length; index += 3) {
    const batch = tickers.slice(index, index + 3);
    const settlements = await Promise.allSettled(
      batch.map((ticker) => fetchKalshiMarketSettlement(ticker)),
    );
    settlements.forEach((settlement, batchIndex) => {
      if (settlement.status === "fulfilled" && settlement.value) {
        byTicker.set(batch[batchIndex]!, settlement.value);
      }
    });
    if (settlements.some(item => item.status === "rejected" && item.reason instanceof ProviderError && item.reason.status === 429)) {
      console.warn("[settlement] provider rate limited; deferring remaining tickers");
      break;
    }
    if (index + 3 < tickers.length) {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }

  return byTicker;
}

export async function recordPredictionResult(input: {
  predictionId: string;
  outcome: 0 | 1;
  settledAt: Date;
  settlementSource: string;
}) {
  const db = getDb();
  const [prediction] = await db
    .select({
      predictedProbabilityBps: predictions.predictedProbabilityBps,
      executablePriceBps: predictions.executablePriceBps,
      edgeBps: predictions.edgeBps,
      features: predictions.features,
    })
    .from(predictions)
    .where(eq(predictions.id, input.predictionId))
    .limit(1);
  if (!prediction) throw new Error("Prediction not found");
  const perspective = recommendedPredictionPerspective(prediction);
  const scores = scorePredictionResult(
    perspective.probabilityBps,
    input.outcome,
  );
  // Results are append-once. A later call cannot rewrite history after the
  // outcome becomes known.
  await db
    .insert(predictionResults)
    .values({
      predictionId: input.predictionId,
      outcome: input.outcome,
      settledAt: input.settledAt,
      settlementSource: input.settlementSource,
      ...scores,
    })
    .onConflictDoNothing({ target: predictionResults.predictionId });
  return scores;
}

async function gradeKnownPrediction(candidate: {
  id: string;
  predictedProbabilityBps: number;
  executablePriceBps: number;
  edgeBps: number;
  features: (typeof predictions.$inferSelect)["features"];
}, settlement: NonNullable<Awaited<ReturnType<typeof fetchKalshiMarketSettlement>>>) {
  const perspective = recommendedPredictionPerspective(candidate);
  const outcome = perspective.side === settlement.result ? 1 : 0;
  await getDb().insert(predictionResults).values({
    predictionId: candidate.id,
    outcome,
    settledAt: settlement.settledAt,
    settlementSource: "kalshi_market_result",
    ...scorePredictionResult(perspective.probabilityBps, outcome),
  }).onConflictDoNothing({ target: predictionResults.predictionId });
}

export async function settleLockedScorecardPredictions(options?: {
  force?: boolean;
}) {
  const nowMs = Date.now();
  if (
    !options?.force &&
    nowMs - lockedSettlementLastCheckedAt < LOCKED_SETTLEMENT_RECHECK_MS
  ) {
    return { checked: 0, settledMarkets: 0, graded: 0 };
  }
  if (lockedSettlementInflight) return lockedSettlementInflight;

  lockedSettlementInflight = (async () => {
    const lease = await acquireJobLease("locked-settlements", 300);
    if (!lease) return { checked: 0, settledMarkets: 0, graded: 0 };
    try {
    const db = getDb();
    const lockedCandidates = await db
      .select({
        id: predictions.id,
        normalizedMarketId: predictions.normalizedMarketId,
        predictedProbabilityBps: predictions.predictedProbabilityBps,
        executablePriceBps: predictions.executablePriceBps,
        edgeBps: predictions.edgeBps,
        features: predictions.features,
        predictedAt: predictions.predictedAt,
        ticker: marketListings.platformMarketId,
      })
      .from(weeklyScorecardPicks)
      .innerJoin(
        predictions,
        eq(predictions.id, weeklyScorecardPicks.predictionId),
      )
      .innerJoin(
        marketListings,
        eq(marketListings.id, predictions.listingId),
      )
      .leftJoin(
        predictionResults,
        eq(predictionResults.predictionId, predictions.id),
      )
      .where(
        and(
          eq(marketListings.platform, "kalshi"),
          isNull(predictionResults.predictionId),
          // Do not repeatedly query contracts for games that have just started.
          lte(weeklyScorecardPicks.lockedAt, new Date(Date.now() - 90 * 60_000)),
        ),
      )
      .orderBy(desc(weeklyScorecardPicks.season), desc(weeklyScorecardPicks.week), sql`md5(${predictions.id} || floor(extract(epoch from now()) / 120)::text)`)
      .limit(30);

    const uniqueTickers = [...new Set(lockedCandidates.map((row) => row.ticker))];
    const byTicker = await fetchSettlements(uniqueTickers);

    let graded = 0;
    for (const candidate of lockedCandidates) {
      const settlement = byTicker.get(candidate.ticker);
      if (!settlement) continue;
      await gradeKnownPrediction(candidate, settlement);
      await db
        .update(marketListings)
        .set({ status: "settled" })
        .where(eq(marketListings.platformMarketId, candidate.ticker));
      graded += 1;
    }

    lockedSettlementLastCheckedAt = Date.now();
    await lease.retryAfter(90);
    return {
      checked: lockedCandidates.length,
      settledMarkets: byTicker.size,
      graded,
    };
    } catch (error) {
      await lease.retryAfter(90).catch(() => undefined);
      throw error;
    }
  })();

  try {
    return await lockedSettlementInflight;
  } finally {
    lockedSettlementInflight = null;
  }
}

export async function settleKalshiPredictions() {
  const db = getDb();
  const now = new Date();

  // Settle permanent scorecard picks first so the broader prediction scan
  // cannot re-query the same locked prediction in the same cycle.
  const lockedSettlement = await settleLockedScorecardPredictions({ force: true });

  const candidates = await db
    .select({
      id: predictions.id,
      normalizedMarketId: predictions.normalizedMarketId,
      predictedProbabilityBps: predictions.predictedProbabilityBps,
      executablePriceBps: predictions.executablePriceBps,
      edgeBps: predictions.edgeBps,
      features: predictions.features,
      predictedAt: predictions.predictedAt,
      ticker: marketListings.platformMarketId,
    })
    .from(predictions)
    .innerJoin(marketListings, eq(marketListings.id, predictions.listingId))
    .leftJoin(
      predictionResults,
      eq(predictionResults.predictionId, predictions.id),
    )
    .where(
      and(
        eq(marketListings.platform, "kalshi"),
        isNull(predictionResults.predictionId),
        lt(marketListings.closesAt, now),
      ),
    )
    .orderBy(desc(predictions.predictedAt))
    .limit(1_500);

  const latestByMarket = new Map<string, (typeof candidates)[number]>();
  for (const candidate of candidates) {
    if (candidate.features.live === true) continue;
    if (!latestByMarket.has(candidate.normalizedMarketId)) {
      latestByMarket.set(candidate.normalizedMarketId, candidate);
    }
  }

  const selectedById = new Map<
    string,
    (typeof candidates)[number]
  >();
  // Share the existing 60-ticker broad-settlement budget with the shadow cohort.
  // Locked scorecards have already been prioritized above.
  const researchTickers=await reuseKnownContextOutcomes().then(()=>pendingContextTickers(12)).catch(()=>[] as string[]);
  for (const candidate of [...latestByMarket.values()].slice(0, 60-researchTickers.length)) {
    if (!selectedById.has(candidate.id)) {
      selectedById.set(candidate.id, candidate);
    }
  }
  const selected = [...selectedById.values()];
  const uniqueTickers = [...new Set([...selected.map((row) => row.ticker),...researchTickers])];
  const byTicker = await fetchSettlements(uniqueTickers);

  let graded = 0;
  for (const candidate of selected) {
    const settlement = byTicker.get(candidate.ticker);
    if (!settlement) continue;
    await gradeKnownPrediction(candidate, settlement);
    await db
      .update(marketListings)
      .set({ status: "settled" })
      .where(eq(marketListings.platformMarketId, candidate.ticker));
    graded += 1;
  }

  for(const ticker of researchTickers){
    const settlement=byTicker.get(ticker);
    if(settlement?.ticker===ticker)await gradeContextTicker(ticker,settlement.result,settlement.settledAt).catch(()=>undefined);
  }
  return {
    checked: lockedSettlement.checked + selected.length,
    settledMarkets: lockedSettlement.settledMarkets + byTicker.size,
    graded: lockedSettlement.graded + graded,
  };
}
