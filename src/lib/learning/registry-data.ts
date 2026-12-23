// The committed learning registry. Edited by a person after reading a research report,
// never by a running job. Evidence: docs/ENGINE_RESEARCH.md and docs/eval/phase11/report.json.
import type { Registry } from "./registry";

const REPORT = "docs/eval/phase11/report.json";
const WINDOW = { season: 2026, fromWeek: 3, toWeek: 8 };

export const REGISTRY: Registry = {
  entries: [
    // ---- source weighting ----
    { id: "weights-v20", component: "source-weighting", status: "active", method: "Per-statistic accuracy weights (calculateSourceWeights): equal share moved toward inverse robust error, at most 75%", trainingWindow: WINDOW, sampleSize: 6396, decidedAt: "2026-12-16", report: REPORT,
      reason: "Kept. Walk-forward it matched equal weights to four decimals on every statistic. No candidate met the promotion criteria." },
    { id: "weights-inverse-error", component: "source-weighting", status: "experimental", method: "Squared error relative to the equal consensus on the same rows, shrunk to equal by n/(n+100)", trainingWindow: WINDOW, sampleSize: 6396, decidedAt: "2026-12-16", report: REPORT,
      reason: "Inconclusive: gains under 0.1% of squared error." },
    { id: "weights-minimum-variance", component: "source-weighting", status: "rejected", method: "Minimum-variance weights from error covariance, off-diagonal shrunk 50%", trainingWindow: WINDOW, sampleSize: 6396, decidedAt: "2026-12-16", report: REPORT,
      reason: "Worse than equal weights on squared error for 5 of 8 statistics." },
    { id: "weights-bias-corrected", component: "source-weighting", status: "rejected", method: "Equal or inverse-error consensus minus its shrunk past bias", trainingWindow: WINDOW, sampleSize: 6396, decidedAt: "2026-12-16", report: REPORT,
      reason: "Worse on squared error for yards and anytime touchdowns; small gains elsewhere were inconclusive." },

    // ---- context ----
    { id: "context-v20", component: "context", status: "retired", method: "Teammate and injury unpriced-share adjustment, plus additive game-environment (+/-1.2 points) and weather probability terms", trainingWindow: null, sampleSize: 0, decidedAt: "2026-12-16", report: REPORT,
      reason: "The additive terms were 0 on all 3,645 stored predictions and were never validated.", params: { additiveGameContext: true } },
    { id: "context-v21", component: "context", status: "active", method: "Teammate and injury unpriced-share adjustment only. Additive game-environment and weather terms off", trainingWindow: null, sampleSize: 124, decidedAt: "2026-12-16", report: REPORT,
      reason: "Unsupported constants removed. The teammate and injury adjustment changed 4 of 124 evaluated player-games: no evidence either way, kept as a guarded mean adjustment.", params: { additiveGameContext: false } },
    { id: "context-residual-ridge", component: "context", status: "experimental", method: "Ridge (lambda 100) on the consensus residual: home, rest, recent usage, opponent allowed, recent form", trainingWindow: WINDOW, sampleSize: 6058, decidedAt: "2026-12-16", report: REPORT,
      reason: "Rejected or inconclusive for every statistic. One screen (recent form, receiving touchdowns) met the per-test criteria among 30 screens; expected by chance, kept experimental." },

    // ---- distribution ----
    { id: "distribution-v20", component: "distribution", status: "retired", method: "Player-specific normal or Poisson curve, mixed 30 to 55% with the player's own hit rate", trainingWindow: null, sampleSize: 0, decidedAt: "2026-12-16", report: REPORT,
      reason: "History blend raised log loss by 0.0062 on 453 matched markets (1 of 4 weeks no worse); Phase 2 found +0.008.", params: { modelVersion: "hybrid-consensus-learning-v20", historyBlend: true } },
    { id: "distribution-v21", component: "distribution", status: "active", method: "Player-specific normal (whole-number cut at N - 0.5) or Poisson around the consensus mean. Published probability is read from this curve", trainingWindow: null, sampleSize: 453, decidedAt: "2026-12-16", report: REPORT,
      reason: "Simpler model kept: the blend showed no benefit in two evaluations, counts history the sources already use, and made the published number differ from the drawn curve.", params: { modelVersion: "hybrid-consensus-learning-v21", historyBlend: false } },
    { id: "distribution-pooled-spread", component: "distribution", status: "rejected", method: "Walk-forward pooled spread per statistic (normal, or negative binomial for counts), and empirical residuals", trainingWindow: WINDOW, sampleSize: 453, decidedAt: "2026-12-16", report: REPORT,
      reason: "Log loss worse than the per-player spread by about 0.045, mostly on rushing yards." },

    // ---- calibration ----
    { id: "calibration-v20", component: "calibration", status: "retired", method: "Self-calibration by probability tenth once a tenth has 20 settled results", trainingWindow: null, sampleSize: 0, decidedAt: "2026-12-16", report: REPORT,
      reason: "Never active on a stored prediction and never validated; it could switch itself on as settlements accumulate.", params: { selfCalibration: true } },
    { id: "calibration-identity", component: "calibration", status: "active", method: "None: the curve probability is published as is", trainingWindow: null, sampleSize: 453, decidedAt: "2026-12-16", report: REPORT,
      reason: "Walk-forward Platt calibration did not lower log loss (+0.0014 on the final, +0.0021 on the curve).", params: { selfCalibration: false } },
    { id: "calibration-platt", component: "calibration", status: "experimental", method: "Logistic recalibration toward the identity (ridge 5, at least 100 earlier markets)", trainingWindow: WINDOW, sampleSize: 453, decidedAt: "2026-12-16", report: REPORT,
      reason: "No out-of-sample gain on 4 test weeks. Retest when prospective markets exist." },

    // ---- grade and strategy ----
    { id: "grade-v1", component: "grade", status: "active", method: "Stored grade v1 (mostly the gap to the market)", trainingWindow: null, sampleSize: 464, decidedAt: "2026-12-16", report: REPORT,
      reason: "Kept as stored. Rank correlation with return +0.10; high grades are too few (49 at 80+) to show they do better." },
    { id: "grade-fee-ev", component: "grade", status: "rejected", method: "Fee-adjusted expected value per dollar from the stored probability", trainingWindow: null, sampleSize: 464, decidedAt: "2026-12-16", report: REPORT,
      reason: "Rank correlation with return -0.19: larger claimed edges did worse." },
    { id: "strategy-paper", component: "strategy", status: "active", method: "Paper research only: hypothetical $10 taker orders after Kalshi fees. No execution", trainingWindow: null, sampleSize: 464, decidedAt: "2026-12-16", report: REPORT,
      reason: "No strategy is validated. Prospective tracking starts in Phase 12." },
  ],
};
