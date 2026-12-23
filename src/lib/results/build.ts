// Builds the evaluated records from stored rows. Pure: no database, no clock.
// The same population rules as scripts/evaluate-engine.ts (docs/EVAL.md):
// last stored prediction at or before kickoff, settled by Kalshi where stored, else by box score.
import { kalshiOrderReturn } from "@/lib/markets/math";
import { lastBeforeCutoff } from "@/lib/model/eval/metrics";
import { normalizeLearningPlayer } from "@/lib/model/source-weighting";
import { canonicalTeamCode } from "@/lib/nfl/current-game";
import type { EvalRecord, FunnelStep, PerformanceData } from "./types";

export type PredictionRow = {
  id: string; listingId: string; modelVersionId: string | null; predictedAt: number;
  probabilityBps: number; priceBps: number; features: Record<string, unknown>; family: string; threshold: number;
};
export type GameRow = { id: string; season: number; week: number; kickoff: number; home: string; away: string };
export type PlayerRow = { id: string; name: string };
export type StatRow = { playerId: string; gameId: string; values: Record<string, number | null> };
export type EvalInput = {
  season: number;
  predictions: PredictionRow[];
  settlements: Array<{ predictionId: string; outcome: number }>;
  games: GameRow[];
  players: PlayerRow[];
  stats: StatRow[];
  scorecardPredictionIds: string[];
  /** When each stored scorecard row was meant to lock and when it was actually written. Optional: fixtures carry none. */
  scorecardTiming?: Array<{ predictionId: string; lockedAt: number; writtenAt: number }>;
  /** All stored predictions, including those whose market is not a player prop. */
  totalPredictions: number;
  generatedAt: string;
};

export const PROP_FAMILIES = new Set([
  "passing_yards", "passing_touchdowns", "passing_interceptions", "rushing_yards", "rushing_touchdowns",
  "receiving_yards", "receiving_touchdowns", "receptions", "touchdowns",
]);

export const FAMILY_LABEL: Record<string, string> = {
  passing_yards: "Passing yards", passing_touchdowns: "Passing touchdowns", passing_interceptions: "Interceptions",
  rushing_yards: "Rushing yards", rushing_touchdowns: "Rushing touchdowns", receiving_yards: "Receiving yards",
  receiving_touchdowns: "Receiving touchdowns", receptions: "Receptions", touchdowns: "Anytime touchdown",
};

const num = (value: unknown) => (value === null || value === undefined || value === "" ? null : Number.isFinite(Number(value)) ? Number(value) : null);

export function statValue(family: string, values: Record<string, number | null>) {
  if (family === "touchdowns") return (values.rushing_touchdowns ?? 0) + (values.receiving_touchdowns ?? 0);
  return values[family] ?? null;
}

export function buildPerformance(input: EvalInput): PerformanceData {
  const gameByMatchup = new Map<string, GameRow>();
  // Kalshi writes the Rams as LAR, nflverse as LA: compare canonical codes.
  const matchupKey = (teams: string[]) => teams.map(canonicalTeamCode).sort().join("-");
  for (const g of input.games) gameByMatchup.set(`${g.season}|${g.week}|${matchupKey([g.home, g.away])}`, g);
  const playersByName = new Map<string, PlayerRow[]>();
  for (const p of input.players) {
    const key = normalizeLearningPlayer(p.name);
    playersByName.set(key, [...(playersByName.get(key) ?? []), p]);
  }
  const statsByPlayer = new Map<string, StatRow[]>();
  for (const s of input.stats) statsByPlayer.set(s.playerId, [...(statsByPlayer.get(s.playerId) ?? []), s]);
  const gamesWithStats = new Set(input.stats.map((s) => s.gameId));
  const kalshi = new Map(input.settlements.map((s) => [s.predictionId, s.outcome]));
  const scorecard = new Set(input.scorecardPredictionIds);
  const timing = new Map((input.scorecardTiming ?? []).map((t) => [t.predictionId, t]));

  const counts = { playerProps: 0, live: 0, noGame: 0, noPlayer: 0, didNotPlay: 0, noBoxScore: 0, settled: 0, kalshi: 0 };
  const candidates = input.predictions.flatMap((p) => {
    if (!PROP_FAMILIES.has(p.family)) return [];
    counts.playerProps += 1;
    if (p.features.live === true) { counts.live += 1; return []; }
    const season = Number(p.features.projectionSeason ?? input.season);
    const week = Number(p.features.projectionWeek);
    const matchup = matchupKey(String(p.features.matchup ?? "").split("-"));
    const game = gameByMatchup.get(`${season}|${week}|${matchup}`);
    if (!game) { counts.noGame += 1; return []; }
    return [{ p, game, kickoff: game.kickoff, at: p.predictedAt }];
  });
  const pregame = lastBeforeCutoff(candidates, (c) => c.p.listingId, (c) => c.at, (c) => c.kickoff);

  const records: EvalRecord[] = pregame.flatMap(({ p, game }) => {
    const f = p.features;
    const subject = String(f.subject ?? "");
    const side: "yes" | "no" = f.recommendedSide === "no" ? "no" : "yes";
    const named = playersByName.get(normalizeLearningPlayer(subject)) ?? [];
    const player = named.find((pl) => (statsByPlayer.get(pl.id) ?? []).some((s) => s.gameId === game.id)) ?? named[0];
    const gameStats = player ? (statsByPlayer.get(player.id) ?? []).find((s) => s.gameId === game.id) : undefined;
    const actual = gameStats ? statValue(p.family, gameStats.values) : null;
    const boxYes = actual === null ? null : actual >= p.threshold ? 1 : 0;
    const k = kalshi.get(p.id);
    const kalshiYes = k === undefined ? null : side === "yes" ? k : 1 - k;
    const yes = kalshiYes ?? boxYes;
    if (yes === null) {
      if (!gamesWithStats.has(game.id)) counts.noBoxScore += 1;
      else if (!player) counts.noPlayer += 1;
      // Kalshi settles a player who did not play at a last fair price, not 0 or 1. Left out and counted.
      else counts.didNotPlay += 1;
      return [];
    }
    counts.settled += 1;
    if (kalshiYes !== null) counts.kalshi += 1;
    const sideWon = (side === "yes" ? yes : 1 - yes) as 0 | 1;
    const modelYes = Number(f.modelYesProbabilityBps ?? p.probabilityBps) / 10_000;
    const price = p.priceBps;
    const yesBid = num(f.yesBidBps), yesAsk = num(f.yesAskBps), noAsk = num(f.noAskBps);
    const marketYes = yesBid !== null && yesAsk !== null ? (yesBid + yesAsk) / 20_000
      : side === "yes" ? price / 10_000 : noAsk !== null ? 1 - noAsk / 10_000 : 1 - price / 10_000;
    const order = kalshiOrderReturn({ priceBps: price, stakeCents: 1_000, won: sideWon === 1 });
    return [{
      id: p.id, week: game.week, kickoff: new Date(game.kickoff).toISOString(), frozenAt: new Date(p.predictedAt).toISOString(),
      family: p.family, statLabel: FAMILY_LABEL[p.family] ?? p.family,
      marketType: (p.family === "touchdowns" ? "Anytime touchdown" : "Line") as EvalRecord["marketType"], threshold: p.threshold,
      subject, matchup: String(f.matchup ?? ""), side, modelYes, marketYes, priceBps: price, grade: num(f.lynervaScore),
      yes: yes as 0 | 1, sideWon, settledBy: (kalshiYes !== null ? "kalshi" : "box score") as EvalRecord["settledBy"], actual,
      modelProjection: num(f.modelProjection), consensusProjection: num(f.consensusProjection),
      sourceCount: num(f.projectionSourceCount), stdDev: num(f.projectionStdDev),
      modelVersion: String(f.modelVersion ?? p.modelVersionId ?? "unrecorded"), scorecard: scorecard.has(p.id),
      scorecardTiming: timing.has(p.id) ? { lockedAt: new Date(timing.get(p.id)!.lockedAt).toISOString(), writtenAt: new Date(timing.get(p.id)!.writtenAt).toISOString(), afterKickoff: timing.get(p.id)!.writtenAt > game.kickoff } : null,
      order,
    }];
  }).sort((a, b) => a.kickoff.localeCompare(b.kickoff) || a.id.localeCompare(b.id));

  const funnel: FunnelStep[] = [
    { id: "stored", label: "Stored predictions", count: input.totalPredictions, note: "Every row ever written. Append-only, so one market can appear many times as its probability or price moved." },
    { id: "props", label: "Player-prop predictions", count: counts.playerProps, note: "Moneylines and longest-reception markets are stored but not scored here." },
    { id: "pregame", label: "Pregame markets", count: pregame.length, note: "One per market: the last prediction stored at or before kickoff. Earlier and later rows are ignored, never edited." },
    { id: "settled", label: "Evaluated records", count: records.length, note: "Pregame markets with a known result, from a stored Kalshi settlement or from the box score." },
    { id: "scorecard", label: "Weekly scorecard picks", count: records.filter((r) => r.scorecard).length, note: "The top picks Huddlemark locked each slate. A subset chosen by grade, so it is shown apart from the full population." },
  ];
  const excluded = [
    { reason: "No game found for the market's week and matchup", count: counts.noGame },
    { reason: "Player name did not match a stored player", count: counts.noPlayer },
    { reason: "Player did not play (Kalshi settles these at a last fair price, not 0 or 1)", count: counts.didNotPlay },
    { reason: "No box score stored for the game", count: counts.noBoxScore },
    { reason: "Marked live (made after kickoff)", count: counts.live },
  ].filter((x) => x.count > 0);

  return {
    season: input.season, funnel, excluded, records,
    storedSettlements: input.settlements.length, scorecardPicks: scorecard.size, generatedAt: input.generatedAt,
  };
}
