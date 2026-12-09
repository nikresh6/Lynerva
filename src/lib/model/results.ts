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

  if(tickers.length){
   const known=await getDb().execute(sql`SELECT l.platform_market_id AS ticker,min(r.settled_at) AS settled_at,
   min(CASE WHEN p.features->>'recommendedSide'='no' THEN 1-r.outcome ELSE r.outcome END) AS lo,
   max(CASE WHEN p.features->>'recommendedSide'='no' THEN 1-r.outcome ELSE r.outcome END) AS hi
   FROM market_listings l JOIN predictions p ON p.listing_id=l.id JOIN prediction_results r ON r.prediction_id=p.id
   WHERE l.platform='kalshi' AND l.platform_market_id IN (${sql.join(tickers.map(t=>sql`${t}`),sql`, `)})
   AND p.features->>'probabilityPerspective'='recommended_side' AND p.features->>'recommendedSide' IN ('yes','no') AND r.outcome IN (0,1)
   AND r.settlement_source='kalshi_market_result' AND r.settled_at<=now() GROUP BY l.platform_market_id`).catch(()=>[]);
   const conflicts=new Set<string>();
   for(const row of known){const ticker=String(row.ticker);if(Number(row.lo)!==Number(row.hi)){conflicts.add(ticker);continue;}const settledAt=new Date(String(row.settled_at));if(Number.isFinite(settledAt.getTime()))byTicker.set(ticker,{ticker,result:Number(row.lo)===1?"yes":"no",settledAt});}
   tickers=tickers.filter(t=>!byTicker.has(t)&&!conflicts.has(t));
  }
  // Kalshi has already rate-limited bursty NFL-series traffic in production.
  // Settlement checks are intentionally small and paced so stale scorecards do
  // not create a second request burst.
  for (let index = 0; index < tickers.length; index += 3) {
    const batch = tickers.slice(index, index + 3);
    const settlements = await Promise.allSettled(
      batch.map((ticker) => fetchKalshiMarketSettlement(ticker)),
    );
    settlements.forEach((settlement, batchIndex) => {
      if (settlement.status === "fulfilled" && settlement.value && settlement.value.ticker===batch[batchIndex]) {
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
  predictedAt: Date;
}, settlement: NonNullable<Awaited<ReturnType<typeof fetchKalshiMarketSettlement>>>) {
  if(!Number.isFinite(settlement.settledAt.getTime())||settlement.settledAt<candidate.predictedAt||settlement.settledAt>new Date())return false;
  const perspective = recommendedPredictionPerspective(candidate);
  const outcome = perspective.side === settlement.result ? 1 : 0;
  await getDb().insert(predictionResults).values({
    predictionId: candidate.id,
    outcome,
    settledAt: settlement.settledAt,
    settlementSource: "kalshi_market_result",
    ...scorePredictionResult(perspective.probabilityBps, outcome),
  }).onConflictDoNothing({ target: predictionResults.predictionId });
  return true;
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
          lte(weeklyScorecardPicks.lockedAt, new Date(Date.now() - 180 * 60_000)),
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
      if(!await gradeKnownPrediction(candidate, settlement))continue;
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

export async function hasPendingSettlementRecovery(){
 const rows=await getDb().execute(sql`SELECT EXISTS(
 SELECT 1 FROM weekly_scorecard_picks w JOIN predictions p ON p.id=w.prediction_id JOIN market_listings l ON l.id=p.listing_id LEFT JOIN prediction_results r ON r.prediction_id=p.id
 WHERE l.platform='kalshi' AND r.prediction_id IS NULL AND w.locked_at<=now()-interval '3 hours' AND w.locked_at>=now()-interval '21 days'
 ) OR EXISTS(SELECT 1 FROM context_research_forecasts f LEFT JOIN context_research_outcomes o ON o.forecast_id=f.id LEFT JOIN context_research_attempts a ON a.ticker=f.ticker
 WHERE o.forecast_id IS NULL AND f.kickoff_at<=now()-interval '4 hours' AND f.kickoff_at>=now()-interval '21 days' AND (a.attempted_at IS NULL OR a.attempted_at<now()-interval '6 hours')) AS pending`);
 return rows[0]?.pending===true;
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
    if(!await gradeKnownPrediction(candidate, settlement))continue;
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
