import {
  expectedRoi,
  lynervaScore,
  opportunityScore,
  riskReturn,
} from "@/lib/markets/math";
import { isPricedOpportunity } from "@/lib/markets/eligibility";
import type {
  MarketOpportunity,
  MarketSide,
} from "@/lib/markets/types";
import type { MarketsPayload } from "@/lib/markets/service";

function groupKey(market: MarketOpportunity) {
  const canonical = market.canonical;
  if (!canonical) {
    return `${market.platform}:${market.platformMarketId}:${market.platformOutcomeId ?? "yes"}`;
  }
  return [
    canonical.matchup,
    canonical.family,
    canonical.subject ?? "",
    canonical.statistic ?? "",
    market.recommendedSide ?? "",
  ].join(":");
}

export function sideFacingOpportunity(
  market: MarketOpportunity,
  side: MarketSide,
  now = Date.now(),
): MarketOpportunity | null {
  if (market.model.probabilityBps === null) return null;

  const priceBps = side === "yes" ? market.yesAskBps : market.noAskBps;
  if (priceBps === null || priceBps <= 0 || priceBps >= 10_000) return null;

  const probabilityBps =
    side === "yes"
      ? market.model.probabilityBps
      : 10_000 - market.model.probabilityBps;
  const edgeBps = probabilityBps - priceBps;
  const roi = expectedRoi(probabilityBps, priceBps);
  const spreadBps =
    side === "yes"
      ? market.yesAskBps !== null && market.yesBidBps !== null
        ? market.yesAskBps - market.yesBidBps
        : market.spreadBps
      : market.noAskBps !== null && market.noBidBps !== null
        ? market.noAskBps - market.noBidBps
        : market.spreadBps;
  const ageSeconds = Math.max(
    0,
    (now - new Date(market.updatedAt).getTime()) / 1_000,
  );
  const score = lynervaScore({
    probabilityBps,
    edgeBps,
    priceBps,
    expectedRoi: roi,
    reliabilityBps: market.model.reliabilityBps,
    seasonHits: market.model.evidence.seasonHits,
    seasonGames: market.model.evidence.seasonGames,
    last10Hits: market.model.evidence.last10Hits,
    sampleSize: market.model.evidence.sampleSize,
    roleAdjustedHitRateBps: market.model.components?.roleAdjustedHistoricalProbabilityBps ?? null,
    recommendedSide: side,
    liquidityCents: market.liquidityCents,
    volumeCents: market.volumeCents,
    spreadBps,
    ageSeconds,
  });

  return {
    ...market,
    recommendedSide: side,
    recommendedProbabilityBps: probabilityBps,
    executablePriceBps: priceBps,
    edgeBps,
    expectedRoi: roi,
    riskReturn: riskReturn(priceBps),
    spreadBps,
    opportunityScore: opportunityScore({
      edgeBps,
      priceBps,
      reliabilityBps: market.model.reliabilityBps,
      liquidityCents: market.liquidityCents,
      spreadBps,
      ageSeconds,
    }),
    lynervaScore: score?.score ?? null,
    scoreBreakdown: score?.breakdown ?? null,
  };
}

export function expandOverUnderSides(market: MarketOpportunity, now = Date.now()) {
  const direction = market.canonical?.direction;
  if (direction !== "over" && direction !== "under") return [market];

  return (["yes", "no"] as const)
    .map((side) => sideFacingOpportunity(market, side, now))
    .filter((row): row is MarketOpportunity => row !== null);
}

export function buildMarketClientPayload(payload: MarketsPayload) {
  const rated = payload.opportunities.filter(
    (market) => market.model.probabilityBps !== null,
  );
  const priced = rated.filter(isPricedOpportunity);
  const opportunities = priced
    .flatMap(market => expandOverUnderSides(market, Date.parse(payload.fetchedAt)))
    .filter(isPricedOpportunity)
    .map((market) => ({
      ...market,
      resolutionRules: null,
      model: {
        ...market.model,
        factors: [],
      },
    }));

  return {
    opportunities,
    providers: payload.providers.map((provider) => ({
      provider: provider.provider,
      count: payload.opportunities.filter(
        (market) => market.platform === provider.provider,
      ).length,
      fetchedAt: provider.fetchedAt,
      error: provider.error,
    })),
    ratedCount: rated.length,
    displayedCount: Math.min(30, new Set(opportunities.map(groupKey)).size),
    fetchedAt: payload.fetchedAt,
    stale: Boolean(payload.stale),
    snapshot: payload.snapshot,
  };
}
