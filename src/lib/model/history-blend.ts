/**
 * Weight given to the player's own hit rate when it is mixed into the curve probability.
 * v20: 30% at four games, +5 points a game, at most 55%, scaled by role continuity.
 * v21 (Phase 11): 0. The blend did not improve log loss in two evaluations (docs/ENGINE_RESEARCH.md).
 * Null when there is no curve or no history to blend.
 */
export function historyBlendWeight(input: { historyBlend: boolean; hasCurve: boolean; hasHistory: boolean; games: number; roleContinuity: number }): number | null {
  if (!input.hasCurve || !input.hasHistory) return null;
  if (!input.historyBlend) return 0;
  return Math.min(0.55, Math.max(0.30, 0.30 + (input.games - 4) * 0.05)) * input.roleContinuity;
}
