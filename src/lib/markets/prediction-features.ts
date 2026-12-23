import { fromOpportunity } from "@/lib/findings/adapters";
import { buildFindings } from "@/lib/findings/build";
import type { MarketOpportunity } from "./types";

/** One model_versions row per engine version. The old shared row is left as it is. */
export function modelVersionRowId(version: string) {
  return "model_" + version.toLowerCase().replace(/[^a-z0-9]+/g, "_");
}

/**
 * The frozen record stored with each prediction. Never edited after insert;
 * a new model or grade version writes new rows.
 */
export function predictionFeatures(opportunity: MarketOpportunity, fetchedAt: string, recommendedProbabilityBps: number) {
  // Player props before kickoff only. Frozen here so later data cannot change the story.
  const evidence = opportunity.isLive ? null : fromOpportunity(opportunity);
  return {
    findingsJson: evidence ? JSON.stringify(buildFindings(evidence)) : null,
    threshold: opportunity.canonical?.threshold ?? null,
    modelVersion: opportunity.model.version,
    kickoffAt: opportunity.kickoffAt ?? null,
    yesBidBps: opportunity.yesBidBps,
    yesAskBps: opportunity.yesAskBps,
    noBidBps: opportunity.noBidBps,
    noAskBps: opportunity.noAskBps,
    quoteObservedAt: opportunity.updatedAt,
    // Each source's own capture time, not the board's, so a later audit can
    // tell whether a source had already reacted to news.
    projectionSourcesJson: opportunity.model.components?.projectionSources?.length
      ? JSON.stringify(opportunity.model.components.projectionSources.map((point) => ({
          source: point.source,
          value: point.value,
          weight: point.weight ?? null,
          observedAt: point.fetchedAt ?? fetchedAt,
          changedAt: point.lastChangedAt ?? null,
        })))
      : null,
    distributionFamily: opportunity.model.components?.distributionFamily ?? null,
    distributionMean: opportunity.model.components?.distributionMean ?? null,
    // Standard deviation for a normal curve; Poisson has none beyond its mean.
    distributionDispersion: opportunity.model.components?.distributionStdDev ?? null,
    distributionBoundary: opportunity.model.components?.distributionBoundary ?? null,
    gradeVersion: "grade-v1",
    recommendedSide: opportunity.recommendedSide,
    recommendedProbabilityBps,
    modelYesProbabilityBps: opportunity.model.probabilityBps,
    probabilityPerspective: "recommended_side",
    lynervaScore: opportunity.lynervaScore ?? null,
    projectionSeason:
      opportunity.model.components?.projectionSeason ?? null,
    projectionWeek:
      opportunity.model.components?.projectionWeek ?? null,
    matchup: opportunity.canonical?.matchup ?? null,
    subject: opportunity.canonical?.subject ?? null,
    historicalSampleSize: opportunity.model.evidence.sampleSize,
    live: opportunity.isLive,
    consensusProjection:
      opportunity.model.components?.consensusProjection ?? null,
    modelProjection:
      opportunity.model.components?.modelProjection ?? null,
    projectionStdDev:
      opportunity.model.components?.projectionStdDev ?? null,
    consensusProbabilityBps:
      opportunity.model.components?.consensusProbabilityBps ?? null,
    statisticalProbabilityBps:
      opportunity.model.components?.statisticalProbabilityBps ?? null,
    roleAdjustedHistoricalProbabilityBps:
      opportunity.model.components?.roleAdjustedHistoricalProbabilityBps ?? null,
    roleContinuityBps:
      opportunity.model.components?.roleContinuityBps ?? null,
    historicalBlendWeightBps:
      opportunity.model.components?.historicalBlendWeightBps ?? null,
    roleShift:
      opportunity.model.components?.roleShift ?? null,
    contextAdjustmentBps:
      opportunity.model.components?.contextAdjustmentBps ?? 0,
    projectionSourceCount:
      opportunity.model.components?.projectionSourceCount ?? 0,
    gameProjectionSourcesJson:
      opportunity.model.components?.gameProjectionSources?.length
        ? JSON.stringify(
            opportunity.model.components.gameProjectionSources,
          )
        : null,
    gameProjectionSourceWeightsJson:
      opportunity.model.components?.gameProjectionSourceWeights?.length
        ? JSON.stringify(
            opportunity.model.components.gameProjectionSourceWeights,
          )
        : null,
    moneylineWeightEffectiveWeek:
      opportunity.model.components?.moneylineWeightEffectiveWeek ??
      null,
    moneylineBaselineProbabilityBps:
      opportunity.model.components?.moneylineBaselineProbabilityBps ??
      null,
    moneylineInjuryAdjustedProbabilityBps:
      opportunity.model.components
        ?.moneylineInjuryAdjustedProbabilityBps ?? null,
    moneylineInjuryReliabilityPenaltyBps:
      opportunity.model.components
        ?.moneylineInjuryReliabilityPenaltyBps ?? null,
    moneylineInjuryScenariosJson:
      opportunity.model.components?.moneylineInjuryScenarios?.length
        ? JSON.stringify(
            opportunity.model.components.moneylineInjuryScenarios,
          )
        : null,
    learnedCalibrationSample:
      opportunity.model.components?.learnedCalibrationSample ?? 0,
    learnedCalibrationActive:
      opportunity.model.components?.learnedCalibrationActive ?? false,
    };
}
