import type { MarketFamily } from "@/lib/markets/types";
import { poissonAtLeastProbability } from "./player-probability";

export type DistributionFamily = "normal" | "poisson";

const POISSON_FAMILIES = new Set<string>([
  "touchdowns", "rushing_touchdowns", "receiving_touchdowns", "passing_touchdowns", "passing_interceptions",
]);
// Box-score stats that only take whole numbers. Fantasy points do not.
const INTEGER_FAMILIES = new Set<string>([
  "passing_yards", "rushing_yards", "receiving_yards", "receptions", "longest_reception",
]);

/**
 * The curve a player-prop probability is read from. A whole-number line on an
 * integer stat means "at least N", so the normal curve is cut at N - 0.5.
 */
export function propDistribution(family: MarketFamily | string, threshold: number): { family: DistributionFamily; boundary: number } {
  if (POISSON_FAMILIES.has(family)) return { family: "poisson", boundary: threshold };
  return {
    family: "normal",
    boundary: INTEGER_FAMILIES.has(family) && Number.isInteger(threshold) ? threshold - 0.5 : threshold,
  };
}

function erf(value: number) {
  const sign = value < 0 ? -1 : 1;
  const x = Math.abs(value);
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-x * x);
  return sign * y;
}

export function normalCdf(value: number, mean: number, stdDev: number) {
  return 0.5 * (1 + erf((value - mean) / (stdDev * Math.SQRT2)));
}

/** P(stat reaches the line) for an "over" market. */
export function propOverProbability(input: { family: MarketFamily | string; threshold: number; mean: number; stdDev: number }) {
  const shape = propDistribution(input.family, input.threshold);
  return shape.family === "poisson"
    ? poissonAtLeastProbability(input.threshold, input.mean)
    : 1 - normalCdf(shape.boundary, input.mean, input.stdDev);
}
