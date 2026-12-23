import "server-only";

import { clamp } from "@/lib/utils";
import { findPublicPlayerHistory } from "@/lib/nfl/history";
import { getMatchupProjection } from "@/lib/nfl/team-history";
import { getCurrentSeasonMatchupProjection } from "@/lib/nfl/current-season-team";
import type { NflScheduleGame } from "@/lib/nfl/schedule-match";
import type { LiveNflGame } from "@/lib/nfl/live";
import { getLivePlayerState } from "@/lib/nfl/live-player-stats";
import { getPregamePlayerAvailability } from "@/lib/nfl/pregame-injuries";
import { canPublishPlayerProbability, empiricalPlayerProbability } from "./player-probability";
import { propDistribution, propOverProbability } from "./prop-distribution";
import {
  conditionalLivePlayerProbability,
  expectedOvertimeOpportunityFraction,
  liveBlowoutSubstitutionMultiplier,
  liveClockManagementMultiplier,
  liveGameScriptMultiplier,
  liveOvertimeProbability,
  liveInjuryAvailabilityMultiplier,
  livePossessionOpportunityMultiplier,
} from "./live-player-probability";
import { getExternalProjectionConsensus } from "./external-projections";
import { getEspnGameProbability } from "./game-projections";
import { estimatePlayerStatStdDev } from "./player-variance";
import { estimatePlayerRoleContext } from "./role-aware-history";
import {
  getTeammateContextAdjustment,
  projectionUnpricedFraction,
} from "./teammate-context";
import { getMoneylineInjuryInputs } from "./moneyline-injuries";
import { applyMoneylineInjuryScenarios } from "./moneyline-injury-scenarios";
import { getMoneylineSourceWeights } from "./moneyline-learning";
import {
  blendMoneylineSourceProbabilities,
  MONEYLINE_WEIGHT_PRIORS,
} from "./moneyline-weighting";
import { selfCalibrateProbability } from "./self-learning";
import { engineSettings } from "@/lib/learning/engine-settings";
import { historyBlendWeight } from "./history-blend";
import { weatherProbabilityAdjustment } from "./weather-adjustment";
import { getGameWeather } from "@/lib/weather";
import type {
  CanonicalMarket,
  HistoricalEvidence,
  ModelEstimate,
} from "@/lib/markets/types";

// v20: continuity correction for every integer stat at a whole-number line, and a frozen distribution record.
// Model version and switches come from the active learning registry (Phase 11, v21).
const ENGINE = engineSettings();
const MODEL_VERSION = ENGINE.modelVersion;

const emptyEvidence: HistoricalEvidence = {
  last5Hits: null,
  last10Hits: null,
  seasonHits: null,
  seasonGames: null,
  sampleSize: 0,
};

function isHit(value: number, threshold: number, direction: string) {
  return direction === "under" ? value < threshold : value >= threshold;
}

function hits(values: number[], threshold: number, direction: string) {
  return values.reduce(
    (count, value) => count + (isHit(value, threshold, direction) ? 1 : 0),
    0,
  );
}

function erf(value: number) {
  const sign = value < 0 ? -1 : 1;
  const x = Math.abs(value);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;
  const t = 1 / (1 + p * x);
  const y =
    1 -
    (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t) *
      Math.exp(-x * x);
  return sign * y;
}

function normalCdf(value: number, mean: number, stdDev: number) {
  return 0.5 * (1 + erf((value - mean) / (stdDev * Math.sqrt(2))));
}

function remainingGameFraction(game: LiveNflGame | null | undefined) {
  if (!game || game.state !== "in") return 1;
  if (game.period > 4) return 0.04;
  const [minutesRaw, secondsRaw] = game.clock.split(":");
  const clockSeconds =
    Number(minutesRaw || 0) * 60 + Number(secondsRaw || 0);
  const elapsed = Math.max(
    0,
    (Math.max(game.period, 1) - 1) * 900 + (900 - clockSeconds),
  );
  return clamp((3600 - elapsed) / 3600, 0.02, 1);
}

function playerScoreMargin(
  game: LiveNflGame | null | undefined,
  playerTeam: string | null | undefined,
) {
  if (!game || game.state !== "in" || !playerTeam) return null;
  if (playerTeam === game.home.team) return game.home.score - game.away.score;
  if (playerTeam === game.away.team) return game.away.score - game.home.score;
  return null;
}

function opponentTimeoutsRemaining(
  game: LiveNflGame | null | undefined,
  playerTeam: string | null | undefined,
) {
  if (!game || game.state !== "in" || !playerTeam) return null;
  if (playerTeam === game.home.team) return game.away.timeouts ?? null;
  if (playerTeam === game.away.team) return game.home.timeouts ?? null;
  return null;
}

function possessionTimeoutsRemaining(game: LiveNflGame | null | undefined) {
  if (!game || game.state !== "in" || !game.possession) return null;
  if (game.possession === game.home.team) return game.home.timeouts ?? null;
  if (game.possession === game.away.team) return game.away.timeouts ?? null;
  return null;
}

function possessionTerritory(game: LiveNflGame | null | undefined) {
  if (!game?.possession || !game.possessionText) return null;
  const territory = game.possessionText.trim().split(/\s+/)[0]?.toUpperCase();
  if (!territory) return null;
  if (territory === "50") return "midfield" as const;
  return territory === game.possession
    ? ("own" as const)
    : ("opponent" as const);
}

function baselineGameProjection(
  scheduleGame: NflScheduleGame,
  liveGame?: LiveNflGame | null,
) {
  const live = liveGame?.state === "in" ? liveGame : null;
  const remaining = remainingGameFraction(live);
  const currentHome = live?.home.score ?? 0;
  const currentAway = live?.away.score ?? 0;
  const currentMargin = currentHome - currentAway;
  const currentTotal = currentHome + currentAway;

  return {
    live,
    remaining,
    meanHomeMargin: live ? currentMargin + 1.5 * remaining : 1.5,
    meanTotal: live ? currentTotal + 44.5 * remaining : 44.5,
    marginStdDev: Math.max(2.5, 13.5 * Math.sqrt(remaining)),
    totalStdDev: Math.max(3, 13 * Math.sqrt(remaining)),
    factors: [
      live
        ? `Live baseline: ${live.away.team} ${live.away.score}, ${live.home.team} ${live.home.score}, ${live.status} ${live.clock}.`
        : "Current-season team sample is still too small, so this uses a low-confidence league baseline.",
    ],
  };
}

// Retained as a tested fallback implementation while current-season routing is
// being validated against the newer estimate path below.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function estimateGameFromDistribution(
  canonical: CanonicalMarket,
  scheduleGame: NflScheduleGame,
  input: {
    meanHomeMargin: number;
    meanTotal: number;
    marginStdDev: number;
    totalStdDev: number;
    reliability: number;
    factors: string[];
  },
): ModelEstimate {
  let probability: number | null = null;
  const factors = [...input.factors];

  if (canonical.family === "moneyline") {
    const subjectIsHome = canonical.subject === scheduleGame.homeTeam;
    const subjectIsAway = canonical.subject === scheduleGame.awayTeam;
    if (!subjectIsHome && !subjectIsAway) {
      return {
        probabilityBps: null,
        reliabilityBps: 0,
        version: MODEL_VERSION,
        evidence: emptyEvidence,
        factors: ["Could not identify the team represented by this moneyline."],
      };
    }
    const mean = subjectIsHome ? input.meanHomeMargin : -input.meanHomeMargin;
    probability = 1 - normalCdf(0, mean, input.marginStdDev);
    factors.push(
      `Projected ${canonical.subject} scoring margin: ${mean >= 0 ? "+" : ""}${mean.toFixed(1)}.`,
    );
  } else if (canonical.family === "spread" && canonical.threshold !== null) {
    const subjectIsHome = canonical.subject === scheduleGame.homeTeam;
    const subjectIsAway = canonical.subject === scheduleGame.awayTeam;
    if (!subjectIsHome && !subjectIsAway) {
      return {
        probabilityBps: null,
        reliabilityBps: 0,
        version: MODEL_VERSION,
        evidence: emptyEvidence,
        factors: ["Could not identify the team represented by this spread."],
      };
    }
    const mean = subjectIsHome ? input.meanHomeMargin : -input.meanHomeMargin;
    probability = 1 - normalCdf(canonical.threshold, mean, input.marginStdDev);
    factors.push(
      `Projected ${canonical.subject} margin: ${mean >= 0 ? "+" : ""}${mean.toFixed(1)} versus ${canonical.threshold >= 0 ? "+" : ""}${canonical.threshold.toFixed(1)}.`,
    );
  } else if (canonical.family === "game_total" && canonical.threshold !== null) {
    const over = 1 - normalCdf(canonical.threshold, input.meanTotal, input.totalStdDev);
    probability = canonical.direction === "under" ? 1 - over : over;
    factors.push(
      `Projected final total: ${input.meanTotal.toFixed(1)} versus ${canonical.threshold.toFixed(1)}.`,
    );
  }

  return {
    probabilityBps:
      probability === null
        ? null
        : Math.round(clamp(probability, 0.02, 0.98) * 10_000),
    reliabilityBps: Math.round(input.reliability * 10_000),
    version: MODEL_VERSION,
    evidence: emptyEvidence,
    factors:
      probability === null
        ? ["This game market could not be priced reliably."]
        : factors,
  };
}

async function estimateGameMarket(
  canonical: CanonicalMarket,
  scheduleGame: NflScheduleGame,
  liveGame?: LiveNflGame | null,
): Promise<ModelEstimate> {
  const currentWeek = scheduleGame.week ?? 1;
  const pregameSubjectIsHome = canonical.subject === scheduleGame.homeTeam;
  const pregameSubjectIsAway = canonical.subject === scheduleGame.awayTeam;
  const shouldLoadPregameMoneylineContext =
    canonical.family === "moneyline" &&
    liveGame?.state !== "in" &&
    (pregameSubjectIsHome || pregameSubjectIsAway);
  const [projection, espn, learnedMoneylineWeights, injuryInputs] = await Promise.all([
    getCurrentSeasonMatchupProjection(
      scheduleGame.homeTeam,
      scheduleGame.awayTeam,
      scheduleGame.season,
      currentWeek,
    ),
    liveGame?.id ? getEspnGameProbability(liveGame.id) : Promise.resolve(null),
    shouldLoadPregameMoneylineContext
      ? getMoneylineSourceWeights(scheduleGame.season, currentWeek)
      : Promise.resolve(null),
    shouldLoadPregameMoneylineContext
      ? getMoneylineInjuryInputs({
          subjectTeam: canonical.subject,
          opponentTeam: pregameSubjectIsHome
            ? scheduleGame.awayTeam
            : scheduleGame.homeTeam,
          season: scheduleGame.season,
          week: currentWeek,
          espnGameId: liveGame?.id ?? null,
        })
      : Promise.resolve([]),
  ]);

  const live = liveGame?.state === "in" ? liveGame : null;
  const remaining = remainingGameFraction(live);
  const currentHome = live?.home.score ?? 0;
  const currentAway = live?.away.score ?? 0;
  const currentMargin = currentHome - currentAway;
  const currentTotal = currentHome + currentAway;

  const baseline = baselineGameProjection(scheduleGame, liveGame);
  const projectedHomeMargin =
    projection?.projectedHomeMargin ?? baseline.meanHomeMargin;
  const projectedTotal = projection?.projectedTotal ?? baseline.meanTotal;
  const baseMarginStdDev =
    projection?.marginStdDev ?? baseline.marginStdDev;
  const baseTotalStdDev =
    projection?.totalStdDev ?? baseline.totalStdDev;

  const meanHomeMargin = live
    ? currentMargin + projectedHomeMargin * remaining
    : projectedHomeMargin;
  const meanTotal = live
    ? currentTotal + projectedTotal * remaining
    : projectedTotal;
  const marginStdDev = Math.max(
    2.5,
    baseMarginStdDev * Math.sqrt(remaining),
  );
  const totalStdDev = Math.max(
    3,
    baseTotalStdDev * Math.sqrt(remaining),
  );

  let probability: number | null = null;
  let statisticalProbability: number | null = null;
  let subjectProfile:
    | NonNullable<typeof projection>["home"]
    | NonNullable<typeof projection>["away"]
    | null = null;
  let opponentProfile:
    | NonNullable<typeof projection>["home"]
    | NonNullable<typeof projection>["away"]
    | null = null;
  const gameProjectionSources: Array<{
    source: string;
    probabilityBps: number;
  }> = [];
  const gameProjectionSourceWeights: NonNullable<
    NonNullable<ModelEstimate["components"]>["gameProjectionSourceWeights"]
  > = [];
  let moneylineInjuryResult: ReturnType<
    typeof applyMoneylineInjuryScenarios
  > | null = null;

  const factors = projection
    ? [
        `2026 regular-season team data only: ${projection.home.games} ${scheduleGame.homeTeam} game${projection.home.games === 1 ? "" : "s"} and ${projection.away.games} ${scheduleGame.awayTeam} game${projection.away.games === 1 ? "" : "s"}.`,
        `Current-season scoring model: ${projection.homePoints.toFixed(1)}-${projection.awayPoints.toFixed(1)} (${projection.projectedTotal.toFixed(1)} total).`,
      ]
    : [
        "Current-season team sample is incomplete, so the internal game model is using a low-confidence league baseline.",
      ];

  if (live) {
    factors.push(
      `Live state: ${live.away.team} ${live.away.score}, ${live.home.team} ${live.home.score}, ${live.status} ${live.clock}.`,
    );
  }

  if (canonical.family === "moneyline") {
    const subjectIsHome = canonical.subject === scheduleGame.homeTeam;
    const subjectIsAway = canonical.subject === scheduleGame.awayTeam;
    if (!subjectIsHome && !subjectIsAway) {
      return {
        probabilityBps: null,
        reliabilityBps: 0,
        version: MODEL_VERSION,
        evidence: emptyEvidence,
        factors: ["Could not identify the team represented by this moneyline."],
      };
    }

    const subjectMarginMean = subjectIsHome ? meanHomeMargin : -meanHomeMargin;
    const baselineStatisticalProbability =
      1 - normalCdf(0, subjectMarginMean, marginStdDev);
    moneylineInjuryResult = live
      ? null
      : applyMoneylineInjuryScenarios({
          baselineMargin: subjectMarginMean,
          marginStdDev,
          players: injuryInputs,
        });
    statisticalProbability =
      moneylineInjuryResult?.adjustedProbability ??
      baselineStatisticalProbability;

    const scoringSource = projection
      ? "nflverse_current_season_scoring"
      : "current_season_league_baseline";
    gameProjectionSources.push({
      source: scoringSource,
      probabilityBps: Math.round(statisticalProbability * 10_000),
    });

    const learnedRows = learnedMoneylineWeights?.rows ?? [];
    const learnedRow = (source: string) =>
      learnedRows.find((row) => row.source === source);
    const sourceWeight = (source: string, fallback: number) =>
      live ? fallback : learnedRow(source)?.weight ?? fallback;
    const weighted: Array<{
      source: string;
      probability: number;
      weight: number;
      priorWeight: number | null;
      sampleSize: number | null;
      brierScore: number | null;
    }> = [
      {
        source: scoringSource,
        probability: statisticalProbability,
        weight: sourceWeight(
          "nflverse_current_season_scoring",
          MONEYLINE_WEIGHT_PRIORS.nflverse_current_season_scoring,
        ),
        priorWeight: MONEYLINE_WEIGHT_PRIORS.nflverse_current_season_scoring,
        sampleSize:
          learnedRow("nflverse_current_season_scoring")?.sampleSize ?? null,
        brierScore:
          learnedRow("nflverse_current_season_scoring")?.brierScore ?? null,
      },
    ];

    if (projection) {
      subjectProfile = subjectIsHome ? projection.home : projection.away;
      opponentProfile = subjectIsHome ? projection.away : projection.home;
      const subjectWinRate =
        (subjectProfile.wins + subjectProfile.ties * 0.5 + 1.5) /
        (subjectProfile.games + 3);
      const opponentWinRate =
        (opponentProfile.wins + opponentProfile.ties * 0.5 + 1.5) /
        (opponentProfile.games + 3);
      const subjectHomeAdjustment = subjectIsHome ? 0.025 : -0.025;
      const recordProbability = clamp(
        0.5 +
          (subjectWinRate - opponentWinRate) * 0.42 +
          subjectHomeAdjustment,
        0.18,
        0.82,
      );
      weighted.push({
        source: "nflverse_current_season_record",
        probability: recordProbability,
        weight: sourceWeight(
          "nflverse_current_season_record",
          live ? 0.08 : MONEYLINE_WEIGHT_PRIORS.nflverse_current_season_record,
        ),
        priorWeight: MONEYLINE_WEIGHT_PRIORS.nflverse_current_season_record,
        sampleSize:
          learnedRow("nflverse_current_season_record")?.sampleSize ?? null,
        brierScore:
          learnedRow("nflverse_current_season_record")?.brierScore ?? null,
      });
      gameProjectionSources.push({
        source: "nflverse_current_season_record",
        probabilityBps: Math.round(recordProbability * 10_000),
      });
    }

    const espnPregameSubject =
      espn?.pregameHomeProbability === null ||
      espn?.pregameHomeProbability === undefined
        ? null
        : subjectIsHome
          ? espn.pregameHomeProbability
          : 1 - espn.pregameHomeProbability;
    const espnLiveSubject =
      espn?.liveHomeProbability === null ||
      espn?.liveHomeProbability === undefined
        ? null
        : subjectIsHome
          ? espn.liveHomeProbability
          : 1 - espn.liveHomeProbability;

    if (live && espnLiveSubject !== null) {
      weighted.push({
        source: "espn_live_win_probability",
        probability: espnLiveSubject,
        weight: 0.42,
        priorWeight: null,
        sampleSize: null,
        brierScore: null,
      });
      gameProjectionSources.push({
        source: "espn_live_win_probability",
        probabilityBps: Math.round(espnLiveSubject * 10_000),
      });
      factors.push(
        `ESPN live win model: ${(espnLiveSubject * 100).toFixed(1)}% for ${canonical.subject}.`,
      );
    } else if (espnPregameSubject !== null) {
      weighted.push({
        source: "espn_fpi",
        probability: espnPregameSubject,
        weight: sourceWeight(
          "espn_fpi",
          live ? 0.12 : MONEYLINE_WEIGHT_PRIORS.espn_fpi,
        ),
        priorWeight: MONEYLINE_WEIGHT_PRIORS.espn_fpi,
        sampleSize: learnedRow("espn_fpi")?.sampleSize ?? null,
        brierScore: learnedRow("espn_fpi")?.brierScore ?? null,
      });
      gameProjectionSources.push({
        source: "espn_fpi",
        probabilityBps: Math.round(espnPregameSubject * 10_000),
      });
      factors.push(
        `ESPN pregame projection: ${(espnPregameSubject * 100).toFixed(1)}% for ${canonical.subject}.`,
      );
    }

    const totalWeight = weighted.reduce((sum, point) => sum + point.weight, 0);
    probability = blendMoneylineSourceProbabilities(weighted);

    gameProjectionSourceWeights.push(
      ...weighted.map((point) => ({
        source: point.source,
        weightBps: Math.round((point.weight / totalWeight) * 10_000),
        priorWeightBps:
          point.priorWeight === null
            ? null
            : Math.round(point.priorWeight * 10_000),
        sampleSize: point.sampleSize,
        brierScore: point.brierScore,
      })),
    );

    factors.push(
      `Huddlemark current-season margin model: ${(statisticalProbability * 100).toFixed(1)}% for ${canonical.subject} (${subjectMarginMean >= 0 ? "+" : ""}${subjectMarginMean.toFixed(1)} projected margin).`,
    );
    if (moneylineInjuryResult?.scenarios.length) {
      factors.push(
        `Roster availability changed the internal scoring estimate from ${(baselineStatisticalProbability * 100).toFixed(1)}% to ${(moneylineInjuryResult.adjustedProbability * 100).toFixed(1)}%; ESPN's raw forecast was left untouched.`,
      );
      factors.push(
        ...moneylineInjuryResult.scenarios.slice(0, 3).map((scenario) =>
          `${scenario.player} (${scenario.status ?? "availability uncertain"}) is estimated at ${(scenario.playProbabilityBps / 100).toFixed(0)}% to play: ${(scenario.activeWinProbabilityBps / 100).toFixed(1)}% if active vs ${(scenario.inactiveWinProbabilityBps / 100).toFixed(1)}% if out.`,
        ),
      );
    }
    if (!live) {
      factors.push(
        `Pregame source weights used: ${gameProjectionSourceWeights.map((row) => `${row.source.replaceAll("_", " ")} ${(row.weightBps / 100).toFixed(0)}%`).join(", ")}.`,
      );
    }
  } else if (canonical.family === "spread" && canonical.threshold !== null) {
    const subjectIsHome = canonical.subject === scheduleGame.homeTeam;
    const subjectIsAway = canonical.subject === scheduleGame.awayTeam;
    if (!subjectIsHome && !subjectIsAway) {
      return {
        probabilityBps: null,
        reliabilityBps: 0,
        version: MODEL_VERSION,
        evidence: emptyEvidence,
        factors: ["Could not identify the team represented by this spread."],
      };
    }
    const subjectMarginMean = subjectIsHome ? meanHomeMargin : -meanHomeMargin;
    probability =
      1 -
      normalCdf(
        canonical.threshold,
        subjectMarginMean,
        marginStdDev,
      );
  } else if (
    canonical.family === "game_total" &&
    canonical.threshold !== null
  ) {
    const overProbability =
      1 - normalCdf(canonical.threshold, meanTotal, totalStdDev);
    probability =
      canonical.direction === "under" ? 1 - overProbability : overProbability;
  }

  if (probability === null) {
    return {
      probabilityBps: null,
      reliabilityBps: 0,
      version: MODEL_VERSION,
      evidence: emptyEvidence,
      factors: ["This game market could not be priced reliably."],
    };
  }

  const calibrated = ENGINE.selfCalibration
    ? await selfCalibrateProbability(clamp(probability, 0.01, 0.99), canonical.family)
    : { probability: clamp(probability, 0.01, 0.99), sampleSize: 0, learned: false };
  probability = calibrated.probability;

  const sampleSize = projection
    ? Math.min(projection.home.games, projection.away.games)
    : 0;
  const independentSourceBoost =
    gameProjectionSources.some((point) => point.source === "espn_fpi") ||
    gameProjectionSources.some(
      (point) => point.source === "espn_live_win_probability",
    )
      ? 0.10
      : 0;
  const injuryUncertaintyPenalty =
    moneylineInjuryResult?.reliabilityPenalty ?? 0;
  const reliability = clamp(
    0.42 +
      Math.min(sampleSize, 8) * 0.035 +
      independentSourceBoost +
      (live ? 0.07 : 0) +
      (gameProjectionSources.length >= 3 ? 0.04 : 0) -
      injuryUncertaintyPenalty,
    0.25,
    0.88,
  );

  const subjectWins = subjectProfile?.wins ?? null;
  const subjectGames = subjectProfile?.games ?? null;
  const recentResults = subjectProfile?.recentResults ?? [];
  const recentWins = recentResults.filter((result) => result === "W").length;

  return {
    probabilityBps: Math.round(clamp(probability, 0.01, 0.99) * 10_000),
    reliabilityBps: Math.round(reliability * 10_000),
    version: MODEL_VERSION,
    evidence: {
      last5Hits: recentResults.length ? recentWins : null,
      last10Hits: recentResults.length ? recentWins : null,
      seasonHits: subjectWins,
      seasonGames: subjectGames,
      sampleSize: subjectGames ?? sampleSize,
    },
    factors,
    components: {
      consensusProjection: null,
      consensusProbabilityBps:
        gameProjectionSources.find((point) => point.source === "espn_fpi")
          ?.probabilityBps ??
        gameProjectionSources.find(
          (point) => point.source === "espn_live_win_probability",
        )?.probabilityBps ??
        null,
      statisticalProbabilityBps:
        statisticalProbability === null
          ? null
          : Math.round(statisticalProbability * 10_000),
      contextAdjustmentBps: 0,
      projectionSourceCount: gameProjectionSources.length,
      projectionSources: [],
      gameProjectionSources,
      gameProjectionSourceWeights,
      moneylineWeightEffectiveWeek:
        learnedMoneylineWeights?.effectiveWeek ?? null,
      moneylineBaselineProbabilityBps:
        moneylineInjuryResult === null
          ? statisticalProbability === null
            ? null
            : Math.round(statisticalProbability * 10_000)
          : Math.round(moneylineInjuryResult.baselineProbability * 10_000),
      moneylineInjuryAdjustedProbabilityBps:
        moneylineInjuryResult === null
          ? statisticalProbability === null
            ? null
            : Math.round(statisticalProbability * 10_000)
          : Math.round(moneylineInjuryResult.adjustedProbability * 10_000),
      moneylineInjuryReliabilityPenaltyBps: Math.round(
        injuryUncertaintyPenalty * 10_000,
      ),
      moneylineInjuryScenarios: moneylineInjuryResult?.scenarios ?? [],
      currentSeasonTeamGames:
        subjectProfile && opponentProfile
          ? {
              subject: subjectProfile.games,
              opponent: opponentProfile.games,
            }
          : null,
      projectionSeason: scheduleGame.season,
      projectionWeek: scheduleGame.week,
      learnedSourceWeightWeek: null,
      learnedCalibrationSample: calibrated.sampleSize,
      learnedCalibrationActive: calibrated.learned,
    },
  };
}

export async function estimateMarket(
  canonical: CanonicalMarket | null,
  scheduleGame?: NflScheduleGame | null,
  liveGame?: LiveNflGame | null,
): Promise<ModelEstimate> {
  if (!canonical) {
    return {
      probabilityBps: null,
      reliabilityBps: 0,
      version: MODEL_VERSION,
      evidence: emptyEvidence,
      factors: ["This market could not be normalized."],
    };
  }

  if (
    ["moneyline", "spread", "game_total"].includes(canonical.family) &&
    scheduleGame
  ) {
    return estimateGameMarket(canonical, scheduleGame, liveGame);
  }

  if (
    canonical.threshold === null ||
    canonical.statistic === null
  ) {
    return {
      probabilityBps: null,
      reliabilityBps: 0,
      version: MODEL_VERSION,
      evidence: emptyEvidence,
      factors: ["This market type does not yet have a model-backed probability."],
    };
  }

  if (canonical.family === "fantasy_points" && liveGame?.state === "in") {
    return { probabilityBps: null, reliabilityBps: 0, version: MODEL_VERSION, evidence: emptyEvidence, factors: ["Live full-PPR scoring has not been validated."] };
  }
  try {
    const [history, external, livePlayerState, pregameAvailability] =
      await Promise.all([
        // Do not substitute nflverse standard fantasy scoring for Sleeper PPR.
        canonical.family === "fantasy_points"
          ? Promise.resolve({ playerName: null, values: [] as Awaited<ReturnType<typeof findPublicPlayerHistory>>["values"] })
          : findPublicPlayerHistory(canonical.subject, canonical.statistic),
        getExternalProjectionConsensus(
          canonical,
          scheduleGame?.week ?? null,
          scheduleGame?.season ?? 2026,
        ),
        liveGame?.state === "in"
          ? getLivePlayerState(
              liveGame.id,
              canonical.subject,
              canonical.statistic,
            )
          : Promise.resolve(null),
        liveGame?.state === "in"
          ? Promise.resolve(null)
          : getPregamePlayerAvailability({
              subject: canonical.subject,
              espnGameId: liveGame?.id ?? null,
            }),
      ]);
    const sample = history.values.slice(0, 20);
    const values = sample.map((row) => row.value);
    const threshold = canonical.threshold;
    const isLivePlayerMarket = liveGame?.state === "in";
    const liveStat = livePlayerState?.value ?? null;

    if (isLivePlayerMarket && liveStat === null) {
      return {
        probabilityBps: null,
        reliabilityBps: 0,
        version: MODEL_VERSION,
        evidence: {
          ...emptyEvidence,
          sampleSize: values.length,
          recentValues: values.slice(0, 10),
          recentGames: history.values.slice(0, 10).map((row) => ({
            season: row.season,
            week: row.week,
            value: row.value,
            team: row.team ?? null,
            opponent: row.opponent ?? null,
            passingAttempts: row.passingAttempts ?? null,
            rushingAttempts: row.rushingAttempts ?? null,
            targets: row.targets ?? null,
            receptions: row.receptions ?? null,
          })),
        },
        factors: [
          "Live player box-score data is unavailable, so Huddlemark will not price this in-game player prop from pregame inputs alone.",
        ],
      };
    }

    if (
      liveStat === null &&
      !canPublishPlayerProbability({
        hasExternalProjection: external.projection !== null,
        projectionSourceCount: external.points.length,
        minimumProjectionSources:
          canonical.family === "longest_reception" ? 3 : canonical.family === "fantasy_points" ? 2 : 1,
        historyCount: values.length,
      })
    ) {
      return {
        probabilityBps: null,
        reliabilityBps: 0,
        version: MODEL_VERSION,
        evidence: {
          ...emptyEvidence,
          sampleSize: values.length,
          recentValues: values.slice(0, 10),
          recentGames: history.values.slice(0, 10).map((row) => ({
            season: row.season,
            week: row.week,
            value: row.value,
            team: row.team ?? null,
            opponent: row.opponent ?? null,
            passingAttempts: row.passingAttempts ?? null,
            rushingAttempts: row.rushingAttempts ?? null,
            targets: row.targets ?? null,
            receptions: row.receptions ?? null,
          })),
        },
        factors: [
          "Huddlemark does not publish a player-prop probability when there is no independent weekly projection and fewer than four current-season results.",
        ],
        components: {
          consensusProjection: null,
          consensusProbabilityBps: null,
          statisticalProbabilityBps: null,
          contextAdjustmentBps: 0,
          projectionSourceCount: 0,
          projectionSources: [],
          projectionSeason: scheduleGame?.season ?? null,
          projectionWeek: scheduleGame?.week ?? null,
          learnedSourceWeightWeek: external.weightWeek,
          learnedCalibrationSample: 0,
          learnedCalibrationActive: false,
        },
      };
    }

    const historicalMean = values.length
      ? values.slice(0, 10).reduce((sum, value) => sum + value, 0) /
        Math.min(values.length, 10)
      : null;
    const rawBaselineProjection = external.projection ?? historicalMean;

    const teammateContext =
      !isLivePlayerMarket && external.projection !== null
        ? await getTeammateContextAdjustment({
            market: canonical,
            season: scheduleGame?.season ?? 2026,
            week: scheduleGame?.week ?? 1,
            baselineProjection: external.projection,
            position: external.position,
            projectionPoints: external.points,
            sourceWeights: external.sourceWeights,
            espnGameId: liveGame?.id ?? null,
          }).catch(() => null)
        : null;
    const baselineProjection =
      teammateContext?.adjustedProjection ?? rawBaselineProjection;

    const varianceEstimate = estimatePlayerStatStdDev({
      family: canonical.family,
      projection: baselineProjection ?? threshold,
      position: external.position,
      currentSeasonValues: values,
    });
    const playerStdDev = varianceEstimate.stdDev;

    const distribution = propDistribution(canonical.family, threshold);
    const probabilityFromProjection = (
      projection: number,
      stdDev = playerStdDev,
    ) => {
      const overProbability = propOverProbability({ family: canonical.family, threshold, mean: projection, stdDev });
      return canonical.direction === "under"
        ? 1 - overProbability
        : overProbability;
    };

    // The curve the published probability was finally read from.
    let distributionStdDevUsed = playerStdDev;
    let consensusProbability: number | null = null;
    if (external.projection !== null && baselineProjection !== null) {
      consensusProbability = probabilityFromProjection(baselineProjection);
    }

    const roleContext = estimatePlayerRoleContext({
      family: canonical.family,
      currentProjection: baselineProjection,
      threshold,
      direction: canonical.direction,
      games: sample,
    });

    let statisticalProbability: number | null = null;
    let recentHits: number | null = null;
    let seasonHitCount: number | null = null;

    if (values.length >= 4) {
      const last5 = values.slice(0, 5);
      const historicalHits = hits(values, threshold, canonical.direction);
      recentHits = hits(last5, threshold, canonical.direction);
      const average = last5.reduce((sum, value) => sum + value, 0) / last5.length;
      seasonHitCount = historicalHits;
      const ratioSensitive = ![
        "touchdowns",
        "rushing_touchdowns",
        "receiving_touchdowns",
        "passing_touchdowns",
        "passing_interceptions",
        "receptions",
      ].includes(canonical.family);
      statisticalProbability = empiricalPlayerProbability({
        historicalHitRate:
          roleContext.recencyWeightedHitRate ?? historicalHits / values.length,
        recentHitRate: recentHits / last5.length,
        // A yards-above-line ratio is useful context for continuous yardage
        // props, but it is badly scaled for low-count outcomes such as 0/1 TDs
        // or 1/2 interceptions. Those families rely on hit frequency instead.
        recentPerformanceRatio:
          ratioSensitive && threshold !== 0 ? average / threshold : 1,
        sampleSize: values.length,
      });
    }

    let probability =
      consensusProbability ??
      statisticalProbability ??
      0.5;
    const statisticalWeight = historyBlendWeight({
      historyBlend: ENGINE.historyBlend,
      hasCurve: consensusProbability !== null,
      hasHistory: statisticalProbability !== null,
      games: values.length,
      roleContinuity: roleContext.roleContinuity,
    });
    if (
      consensusProbability !== null &&
      statisticalProbability !== null &&
      statisticalWeight !== null
    ) {
      probability =
        consensusProbability * (1 - statisticalWeight) +
        statisticalProbability * statisticalWeight;
    }

    const roleAdjustedHistoricalProbability =
      statisticalProbability !== null && consensusProbability !== null
        ? statisticalProbability * roleContext.roleContinuity +
          consensusProbability * (1 - roleContext.roleContinuity)
        : statisticalProbability;

    let preInjuryProbability: number | null = null;
    let injuryAdjustedProjection: number | null = null;
    let injuryActiveProjection: number | null = null;
    let injuryUnpricedFraction: number | null = null;

    if (
      !isLivePlayerMarket &&
      pregameAvailability &&
      baselineProjection !== null
    ) {
      preInjuryProbability = probability;

      injuryUnpricedFraction =
        external.points.length === 0
          ? 1
          : projectionUnpricedFraction({
              points: external.points,
              sourceWeights: external.sourceWeights,
              eventAt: pregameAvailability.newsPublishedAt,
              risk: pregameAvailability.risk,
            });
      const residualUsageIfActive =
        1 -
        (1 - pregameAvailability.expectedUsageIfActive) *
          injuryUnpricedFraction;
      const activeProjection =
        baselineProjection * residualUsageIfActive;
      injuryActiveProjection = activeProjection;
      injuryAdjustedProjection =
        activeProjection * pregameAvailability.playProbability;

      const injuryVolatilityMultiplier =
        1 +
        (1 - pregameAvailability.finishProbabilityIfActive) * 0.35;
      distributionStdDevUsed = playerStdDev * injuryVolatilityMultiplier;
      const activeProjectionProbability = probabilityFromProjection(
        activeProjection,
        distributionStdDevUsed,
      );
      const activeConditionalProbability =
        statisticalProbability !== null && statisticalWeight !== null
          ? activeProjectionProbability * (1 - statisticalWeight) +
            statisticalProbability * statisticalWeight
          : activeProjectionProbability;

      // Conditional on taking the field, use the injury-adjusted workload.
      // Kalshi player markets can settle a true DNP at a scalar "last fair
      // price" instead of a binary 0/1, so the DNP branch is added later when
      // the executable market price is available in the opportunity layer.
      probability = activeConditionalProbability;
    }

    const remainingFraction = remainingGameFraction(liveGame);
    const injuryMultiplier = liveInjuryAvailabilityMultiplier(
      livePlayerState?.injuryStatus,
      livePlayerState?.injuryDetail,
    );
    const scoreMargin = playerScoreMargin(liveGame, livePlayerState?.team);
    const gameScriptMultiplier = liveGameScriptMultiplier(
      canonical.family,
      scoreMargin,
    );
    const playerHasPossession =
      livePlayerState?.team && liveGame?.possession
        ? livePlayerState.team === liveGame.possession
        : null;
    const opponentTimeouts = opponentTimeoutsRemaining(
      liveGame,
      livePlayerState?.team,
    );
    const possessionMultiplier = livePossessionOpportunityMultiplier(
      remainingFraction,
      livePlayerState?.team,
      liveGame?.possession,
    );
    const clockManagementMultiplier = liveClockManagementMultiplier(
      canonical.family,
      scoreMargin,
      remainingFraction,
      playerHasPossession,
      opponentTimeouts,
    );
    const blowoutMultiplier = liveBlowoutSubstitutionMultiplier(
      canonical.family,
      scoreMargin,
      remainingFraction,
      baselineProjection ?? 0,
    );
    const overtimeProbability = liveOvertimeProbability({
      playerScoreMargin: scoreMargin,
      remainingFraction,
      playerHasPossession,
      possessionYardLine: liveGame?.yardLine ?? null,
      possessionTerritory: possessionTerritory(liveGame),
      isRedZone: liveGame?.isRedZone ?? null,
      down: liveGame?.down ?? null,
      distance: liveGame?.distance ?? null,
      possessionTimeouts: possessionTimeoutsRemaining(liveGame),
    });
    const overtimeFraction =
      expectedOvertimeOpportunityFraction(overtimeProbability);
    const opportunityRemainingFraction = clamp(
      remainingFraction + overtimeFraction,
      remainingFraction,
      1,
    );
    const remainingRateMultiplier =
      injuryMultiplier *
      gameScriptMultiplier *
      possessionMultiplier *
      clockManagementMultiplier *
      blowoutMultiplier;
    const liveConditional =
      liveStat !== null && baselineProjection !== null
        ? conditionalLivePlayerProbability({
            family: canonical.family,
            direction: canonical.direction,
            threshold,
            currentValue: liveStat,
            baselineFullGameProjection: baselineProjection,
            fullGameStdDev: playerStdDev,
            remainingFraction,
            opportunityRemainingFraction,
            remainingRateMultiplier,
          })
        : null;

    if (isLivePlayerMarket && liveStat !== null && liveConditional === null) {
      return {
        probabilityBps: null,
        reliabilityBps: 0,
        version: MODEL_VERSION,
        evidence: {
          ...emptyEvidence,
          sampleSize: values.length,
          recentValues: values.slice(0, 10),
          recentGames: history.values.slice(0, 10).map((row) => ({
            season: row.season,
            week: row.week,
            value: row.value,
            team: row.team ?? null,
            opponent: row.opponent ?? null,
            passingAttempts: row.passingAttempts ?? null,
            rushingAttempts: row.rushingAttempts ?? null,
            targets: row.targets ?? null,
            receptions: row.receptions ?? null,
          })),
        },
        factors: [
          "Huddlemark has the live player stat but cannot safely condition this prop family yet, so it is hidden instead of using a stale pregame probability.",
        ],
      };
    }

    if (liveConditional) {
      probability = liveConditional.probability;
    }

    // Keep the model estimate independent from the executable market price.
    // Previously, a one-source player projection was shrunk 28% toward the
    // current market midpoint. A price tick could therefore move both the
    // market side of the edge and Lynerva's own probability at the same time,
    // amplifying ordinary odds movement into a larger score jump. Reliability
    // already discounts one-source estimates, so the market should not be
    // allowed to feed back into the model probability itself.

    let contextAdjustment = 0;
    const gameProjection =
      scheduleGame
        ? getMatchupProjection(
            scheduleGame.homeTeam,
            scheduleGame.awayTeam,
            scheduleGame.season,
            scheduleGame.week ?? 1,
          )
        : null;

    const indoor = Boolean(
      scheduleGame?.roof &&
      /dome|closed|indoor/i.test(scheduleGame.roof),
    );
    // v21: the additive weather and game-environment terms are off (never validated, never fired),
    // so the weather is not fetched either.
    const weather =
      ENGINE.additiveGameContext && scheduleGame && !indoor
        ? await getGameWeather({
            stadium: scheduleGame.stadium,
            kickoffAt: scheduleGame.kickoffAt,
          })
        : null;
    const weatherAdjustment = weatherProbabilityAdjustment({
      family: canonical.family,
      direction: canonical.direction,
      indoor,
      weather,
    });
    contextAdjustment += weatherAdjustment;

    if (gameProjection && ENGINE.additiveGameContext) {
      const environment =
        gameProjection.projectedTotal >= 49
          ? 0.012
          : gameProjection.projectedTotal <= 39
            ? -0.012
            : 0;
      const environmentSensitive = [
        "passing_yards",
        "passing_touchdowns",
        "passing_interceptions",
        "receiving_yards",
        "receptions",
        "longest_reception",
        "touchdowns",
        "rushing_touchdowns",
        "receiving_touchdowns",
      ].includes(canonical.family);
      if (environmentSensitive && environment !== 0) {
        contextAdjustment +=
          canonical.direction === "under" ? -environment : environment;
      }
    }

    if (liveConditional) {
      contextAdjustment *= remainingFraction;
    }
    probability = clamp(probability + contextAdjustment, 0.001, 0.999);
    const calibrated = liveConditional
      ? {
          probability,
          sampleSize: 0,
          learned: false,
        }
      : ENGINE.selfCalibration
        ? await selfCalibrateProbability(probability, canonical.family)
        : { probability, sampleSize: 0, learned: false };
    probability = calibrated.probability;

    const sourceCount = external.points.length;

    const dispersionPenalty =
      external.dispersion === null || external.projection === null
        ? 0
        : clamp(
            external.dispersion / Math.max(Math.abs(external.projection), 1),
            0,
            0.25,
          );
    const sourceReliability =
      sourceCount >= 6
        ? 0.83
        : sourceCount === 5
          ? 0.79
          : sourceCount === 4
            ? 0.74
            : sourceCount === 3
              ? 0.69
              : sourceCount === 2
                ? 0.62
                : sourceCount === 1
                  ? 0.50
                  : statisticalProbability !== null
                    ? 0.46
                    : 0.28;
    const historyBoost =
      values.length >= 4
        ? clamp(values.length / 40, 0.08, 0.22) * roleContext.roleContinuity
        : 0;
    const injuryUncertaintyPenalty =
      injuryMultiplier > 0 && injuryMultiplier < 1 ? 0.08 : 0;
    const pregameInjuryUncertaintyPenalty = pregameAvailability
      ? clamp(
          (1 - pregameAvailability.playProbability) * 0.18 +
            (1 - pregameAvailability.finishProbabilityIfActive) * 0.08,
          0,
          0.18,
        )
      : 0;
    const blowoutUncertaintyPenalty =
      blowoutMultiplier < 0.95 ? Math.min(0.12, (1 - blowoutMultiplier) * 0.16) : 0;
    const reliability = clamp(
      sourceReliability +
        historyBoost -
        dispersionPenalty +
        (liveConditional ? 0.08 : 0) -
        injuryUncertaintyPenalty -
        pregameInjuryUncertaintyPenalty -
        blowoutUncertaintyPenalty - (canonical.family === "fantasy_points" ? 0.12 : 0),
      0.30,
      liveConditional ? 0.92 : 0.88,
    );

    const factors = [
      ...(canonical.family === "fantasy_points" ? ["Sleeper full-PPR; native Sleeper projections and reconstructed component stats. Rare events missing from sources are unmodeled. Variance is a conservative prior, not yet historically calibrated."] : []),
      ...(liveConditional && liveStat !== null
        ? [
            "Live player state: " +
              canonical.subject +
              " has " +
              liveStat +
              " " +
              canonical.statistic.replaceAll("_", " ") +
              " with " +
              (remainingFraction * 100).toFixed(0) +
              "% of regulation remaining. Pace-adjusted full-game rate: " +
              liveConditional.paceAdjustedFullGameProjection.toFixed(1) +
              ". Conditional projected final: " +
              liveConditional.projectedFinal.toFixed(1) +
              ".",
          ]
        : []),
      external.projection !== null
        ? `Independent projection consensus: ${external.projection.toFixed(1)} from ${sourceCount} source${sourceCount === 1 ? "" : "s"} (${external.points.map((point) => point.source).join(", ")}).`
        : statisticalProbability !== null
          ? "Independent weekly projections are unavailable for this stat, so the estimate is carried by current-season regular-season results."
          : "Independent weekly projections are unavailable.",
      values.length >= 4
        ? `Four-game statistical model active using ${values.length} current-season regular-season games.`
        : `Statistical model locked until four current-season games; ${values.length} available now.`,
    ];
    if (roleContext.roleShift !== "stable") {
      factors.push(
        "Role-change model: " +
          roleContext.roleShift +
          " shift detected. Older 2026 hit-rate evidence is carrying " +
          (roleContext.roleContinuity * 100).toFixed(0) +
          "% of its normal weight while current projections carry more of the estimate. " +
          roleContext.reasons.join(" "),
      );
    }
    if (teammateContext) {
      factors.push(
        "Teammate availability context moved the working projection from " +
          (external.projection ?? baselineProjection ?? 0).toFixed(1) +
          " to " +
          (baselineProjection ?? 0).toFixed(1) +
          ". " +
          teammateContext.notes.join(" "),
      );
    }
    if (
      ["passing_yards", "rushing_yards", "receiving_yards", "receptions", "longest_reception"].includes(
        canonical.family,
      )
    ) {
      factors.push(
        "Volatility model: " +
          varianceEstimate.priorSeason +
          " projection/position prior SD " +
          varianceEstimate.priorStdDev.toFixed(1) +
          ", current working SD " +
          varianceEstimate.stdDev.toFixed(1) +
          (varianceEstimate.observedStdDev !== null
            ? ", player 2026 observed SD " +
              varianceEstimate.observedStdDev.toFixed(1) +
              " with " +
              (varianceEstimate.playerHistoryWeight * 100).toFixed(0) +
              "% player-specific weight."
            : ". Player-specific variance begins after four completed 2026 games."),
      );
    }
    if (pregameAvailability?.newsText) {
      factors.push(
        "Late injury reporting from " +
          pregameAvailability.sources.join(" + ") +
          " is included in availability: " +
          pregameAvailability.newsText.slice(0, 260),
      );
    }
    if (liveConditional && gameScriptMultiplier !== 1) {
      factors.push(
        "Live game script adjusted remaining opportunity by " +
          ((gameScriptMultiplier - 1) * 100).toFixed(0) +
          "% from the player's score margin.",
      );
    }
    if (liveConditional && possessionMultiplier !== 1) {
      factors.push(
        "Late-game possession adjusted remaining opportunity by " +
          ((possessionMultiplier - 1) * 100).toFixed(0) +
          "% because " +
          (liveGame?.possession === livePlayerState?.team
            ? "the player's offense currently has the ball."
            : "the player's offense is currently off the field."),
      );
    }
    if (liveConditional && clockManagementMultiplier !== 1) {
      factors.push(
        "Score, clock, possession, and timeout context adjusted remaining opportunity by " +
          ((clockManagementMultiplier - 1) * 100).toFixed(0) +
          "% for likely late-game play calling.",
      );
    }
    if (liveConditional && blowoutMultiplier < 0.98) {
      factors.push(
        "Blowout rotation risk reduced expected remaining starter usage by " +
          ((1 - blowoutMultiplier) * 100).toFixed(0) +
          "% based on score margin, time left, and normal projected role.",
      );
    }
    if (liveConditional && overtimeProbability > 0) {
      factors.push(
        "Estimated overtime chance: " +
          (overtimeProbability * 100).toFixed(0) +
          "%. That adds " +
          (overtimeFraction * 60).toFixed(1) +
          " expected minutes of extra opportunity after accounting for score, clock, possession, field position, down/distance, and timeouts.",
      );
    }
    if (
      liveConditional &&
      livePlayerState?.injuryDetail &&
      injuryMultiplier < 1
    ) {
      factors.push(
        "Live injury adjustment: " +
          livePlayerState.injuryDetail +
          ". Remaining opportunity multiplier " +
          injuryMultiplier.toFixed(2) +
          "x.",
      );
    }
    if (pregameAvailability) {
      factors.push(
        "Pregame injury model: " +
          (pregameAvailability.status ?? "injury listed") +
          ". Estimated chance to play " +
          (pregameAvailability.playProbability * 100).toFixed(0) +
          "%, chance to finish a near-normal role if active " +
          (pregameAvailability.finishProbabilityIfActive * 100).toFixed(0) +
          "%." +
          (injuryActiveProjection !== null &&
          baselineProjection !== null
            ? " Current source projection " +
              baselineProjection.toFixed(1) +
              ", residual active-role projection " +
              injuryActiveProjection.toFixed(1) +
              ". Only " +
              ((injuryUnpricedFraction ?? 1) * 100).toFixed(0) +
              "% of the generic injury workload haircut was applied because source movement can already price the injury."
            : ""),
      );
    }
    if (gameProjection) {
      factors.push(
        `Game context retained: projected scoring environment ${gameProjection.projectedTotal.toFixed(1)} points from current regular-season team data.`,
      );
    }
    if (weather) {
      factors.push(
        `Weather context: ${weather.windMph.toFixed(0)} mph wind, ${weather.precipitationProbability.toFixed(0)}% precipitation, ${weather.temperatureF.toFixed(0)}°F.`,
      );
    } else if (indoor) {
      factors.push("Weather context: indoor game, weather neutral.");
    }
    if (contextAdjustment !== 0) {
      factors.push(
        `Context layer adjusted probability by ${(contextAdjustment * 100).toFixed(1)} percentage points.`,
      );
    }
    if (external.weightWeek !== null) {
      factors.push(
        `Source weights learned from settled player-stat results are active from Week ${external.weightWeek}.`,
      );
    }
    if (calibrated.learned) {
      factors.push(
        `Self-calibration active using ${calibrated.sampleSize} settled predictions in this probability bucket.`,
      );
    }

    return {
      probabilityBps: Math.round(probability * 10_000),
      reliabilityBps: Math.round(reliability * 10_000),
      version: MODEL_VERSION,
      evidence: {
        last5Hits: recentHits,
        last10Hits:
          values.length >= 4
            ? hits(values.slice(0, 10), threshold, canonical.direction)
            : null,
        seasonHits: seasonHitCount,
        seasonGames: values.length || null,
        sampleSize: values.length,
        recentValues: values.slice(0, 10),
          recentGames: history.values.slice(0, 10).map((row) => ({
            season: row.season,
            week: row.week,
            value: row.value,
            team: row.team ?? null,
            opponent: row.opponent ?? null,
            passingAttempts: row.passingAttempts ?? null,
            rushingAttempts: row.rushingAttempts ?? null,
            targets: row.targets ?? null,
            receptions: row.receptions ?? null,
          })),
      },
      factors,
      components: {
        consensusProjection:
          external.projection !== null ? baselineProjection : external.projection,
        rawConsensusProjection: external.projection,
        teammateContextAdjustment: teammateContext?.adjustment ?? null,
        teammateContextNotes: teammateContext?.notes ?? [],
        projectionStdDev: playerStdDev,
        projectionStdDevPrior: varianceEstimate.priorStdDev,
        projectionStdDevObserved: varianceEstimate.observedStdDev,
        projectionStdDevPlayerWeight: varianceEstimate.playerHistoryWeight,
        consensusProbabilityBps:
          consensusProbability === null
            ? null
            : Math.round(consensusProbability * 10_000),
        statisticalProbabilityBps:
          statisticalProbability === null
            ? null
            : Math.round(statisticalProbability * 10_000),
        roleAdjustedHistoricalProbabilityBps:
          roleAdjustedHistoricalProbability === null
            ? null
            : Math.round(roleAdjustedHistoricalProbability * 10_000),
        roleContinuityBps: Math.round(roleContext.roleContinuity * 10_000),
        roleShift: roleContext.roleShift,
        roleRecentOpportunity: roleContext.recentOpportunityAverage,
        rolePriorOpportunity: roleContext.priorOpportunityAverage,
        historicalBlendWeightBps:
          statisticalWeight === null
            ? null
            : Math.round(statisticalWeight * 10_000),
        modelProjection:
          injuryActiveProjection ?? baselineProjection,
        contextAdjustmentBps: Math.round(contextAdjustment * 10_000),
        projectionSourceCount: sourceCount,
        projectionSources: external.points.map((point) => ({
          source: point.source,
          value: point.value,
          fetchedAt: point.fetchedAt,
          lastChangedAt: point.lastChangedAt ?? null,
          weight: external.sourceWeights?.[point.source] ?? null,
        })),
        distributionFamily: distribution.family,
        distributionMean: injuryActiveProjection ?? baselineProjection,
        distributionStdDev: distribution.family === "normal" ? distributionStdDevUsed : null,
        distributionBoundary: distribution.boundary,
        projectionSeason: scheduleGame?.season ?? null,
        projectionWeek: scheduleGame?.week ?? null,
        learnedSourceWeightWeek: external.weightWeek,
        learnedCalibrationSample: calibrated.sampleSize,
        learnedCalibrationActive: calibrated.learned,
        liveCurrentValue: liveStat,
        liveProjectedFinal: liveConditional?.projectedFinal ?? null,
        liveRemainingFraction: liveConditional ? remainingFraction : null,
        liveOvertimeProbabilityBps: liveConditional
          ? Math.round(overtimeProbability * 10_000)
          : null,
        preInjuryProbabilityBps:
          preInjuryProbability === null
            ? null
            : Math.round(preInjuryProbability * 10_000),
        injuryConditionalProbabilityBps: pregameAvailability
          ? Math.round(probability * 10_000)
          : null,
        injuryDnpSettlementBps: null,
        injuryAdjustedProjection,
        injuryActiveProjection,
        injuryUnpricedFractionBps:
          injuryUnpricedFraction === null
            ? null
            : Math.round(injuryUnpricedFraction * 10_000),
        injuryStatus: pregameAvailability?.status ?? null,
        injuryDetail: pregameAvailability?.detail ?? null,
        injuryBodyPart: pregameAvailability?.bodyPart ?? null,
        injuryPracticeParticipation:
          pregameAvailability?.practiceParticipation ?? null,
        injuryPlayProbabilityBps: pregameAvailability
          ? Math.round(pregameAvailability.playProbability * 10_000)
          : null,
        injuryFinishProbabilityBps: pregameAvailability
          ? Math.round(
              pregameAvailability.finishProbabilityIfActive * 10_000,
            )
          : null,
        injuryFullRoleProbabilityBps: pregameAvailability
          ? Math.round(pregameAvailability.fullRoleProbability * 10_000)
          : null,
        injuryExpectedUsageIfActiveBps: pregameAvailability
          ? Math.round(pregameAvailability.expectedUsageIfActive * 10_000)
          : null,
        injuryRisk: pregameAvailability?.risk ?? null,
        injurySources: pregameAvailability?.sources ?? [],
      },
    };
  } catch (error) {
    console.error("Model estimate failed", error);
    return {
      probabilityBps: null,
      reliabilityBps: 0,
      version: MODEL_VERSION,
      evidence: emptyEvidence,
      factors: ["Historical evidence is temporarily unavailable."],
    };
  }
}
