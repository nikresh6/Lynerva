/**
 * Settlement of prospective forecasts from stored, authorized outcome data (nflverse schedules and
 * player stats once their ingestion is activated). Pure: it reads values handed to it and decides a
 * status. It never fetches. Unsupported or unclear cases are labeled, never guessed.
 */
import { canonicalTeamCode } from "@/lib/nfl/teams";

/** Statistics player_game_stats stores, so they can be settled. */
export const SUPPORTED_STATISTICS = [
  "passingYards",
  "passingAttempts",
  "passingTouchdowns",
  "passingInterceptions",
  "rushingYards",
  "rushingAttempts",
  "rushingTouchdowns",
  "receivingYards",
  "targets",
  "receptions",
  "receivingTouchdowns",
] as const;

/** A game that has not gone final this long after kickoff is treated as missing, not pending forever. */
const OVERDUE_MS = 4 * 24 * 60 * 60_000;
/** A kickoff that moved more than this from the forecast's kickoff means the game was rescheduled. */
const MOVED_MS = 6 * 60 * 60_000;

export type ForecastRef = { gameId: string; kickoffAt: Date; statistic: string; playerTeam: string };
export type StoredGame = { id: string; kickoffAt: Date; status: string; homeTeam: string; awayTeam: string };
export type StoredStat = { team: string; value: number | null };
export type Settlement =
  | { status: "final"; value: number }
  | { status: "postponed" | "cancelled" | "missing" | "unsupported"; value: null; reason: string };

const unsettled = (status: Exclude<Settlement["status"], "final">, reason: string): Settlement => ({ status, value: null, reason });

/** Returns null when it is too early to settle (nothing should be written yet). */
export function classifyOutcome(forecast: ForecastRef, game: StoredGame | null, stat: StoredStat | null, now: Date): Settlement | null {
  if (!(SUPPORTED_STATISTICS as readonly string[]).includes(forecast.statistic)) {
    return unsettled("unsupported", `statistic ${forecast.statistic} is not stored`);
  }
  if (!game) return unsettled("missing", "game not in the stored schedule");
  if (game.status === "cancelled") return unsettled("cancelled", "schedule lists the game as cancelled");
  const team = canonicalTeamCode(forecast.playerTeam);
  const teams = [canonicalTeamCode(game.homeTeam), canonicalTeamCode(game.awayTeam)];
  if (!teams.includes(team)) return unsettled("missing", "player's team is not in this game");

  if (game.status !== "final") {
    if (Math.abs(game.kickoffAt.getTime() - forecast.kickoffAt.getTime()) > MOVED_MS) {
      return unsettled("postponed", "kickoff moved from the forecast's kickoff");
    }
    if (now.getTime() - forecast.kickoffAt.getTime() > OVERDUE_MS) return unsettled("missing", "game never went final in the stored schedule");
    return null;
  }
  if (!stat || stat.value === null) return unsettled("missing", "no stat row for a final game");
  if (canonicalTeamCode(stat.team) !== team) return unsettled("missing", "stat row belongs to a different team");
  return { status: "final", value: stat.value };
}
