/**
 * Keeps this season's rows in nfl_games equal to the downloaded schedule: moved kickoffs, new playoff games and final
 * scores. Prices, paper bets and closing records are timed from this table, so an old kickoff time would miss them.
 * Adds and updates only, and writes nothing when nothing changed.
 */
import path from "node:path";
import type { Sql } from "postgres";
import { easternKickoff } from "@/lib/game/load";
import { historyDir } from "@/lib/history/acquire";
import { duck, lit, rows } from "@/lib/history/duck";

export type ScheduleRow = { id: string; season: number; week: number; season_type: string; kickoff_at: Date; home_team: string; away_team: string; home_score: number | null; away_score: number | null; status: string; stadium: string | null; roof: string | null; surface: string | null };
type Raw = { game_id: string; season: number; week: number; game_type: string; gameday: string | null; gametime: string | null; home_team: string; away_team: string; home_score: number | null; away_score: number | null; stadium: string | null; roof: string | null; surface: string | null };

/** A game without a set time yet is left out, so nothing is ever scheduled around a placeholder. */
export function toScheduleRows(raw: readonly Raw[]): ScheduleRow[] {
  return raw.flatMap((g) => {
    const kickoff = g.gameday ? easternKickoff(g.gameday, g.gametime) : NaN;
    if (!Number.isFinite(kickoff)) return [];
    return [{ id: g.game_id, season: g.season, week: g.week, home_team: g.home_team, away_team: g.away_team, home_score: g.home_score, away_score: g.away_score, stadium: g.stadium, roof: g.roof, surface: g.surface, season_type: g.game_type === "REG" ? "REG" : "POST", kickoff_at: new Date(kickoff), status: g.home_score !== null && g.away_score !== null ? "final" : "scheduled" }];
  });
}

export async function saveSchedule(sql: Sql, games: readonly ScheduleRow[]) {
  if (!games.length) return { games: 0, changed: 0 };
  const now = new Date();
  // A cancelled game stays cancelled, and a posted score is never taken back by an older file. Past kickoffs keep the time
  // saved then: rows from before November are an hour late (daylight saving), and old results were matched against them.
  const changed = await sql`INSERT INTO nfl_games ${sql(games.map((g) => ({ ...g, updated_at: now })))}
    ON CONFLICT (id) DO UPDATE SET week = EXCLUDED.week, season_type = EXCLUDED.season_type, kickoff_at = CASE WHEN GREATEST(nfl_games.kickoff_at, EXCLUDED.kickoff_at) > now() THEN EXCLUDED.kickoff_at ELSE nfl_games.kickoff_at END, home_score = EXCLUDED.home_score, away_score = EXCLUDED.away_score,
      status = EXCLUDED.status, stadium = EXCLUDED.stadium, roof = EXCLUDED.roof, surface = EXCLUDED.surface, updated_at = EXCLUDED.updated_at
    WHERE nfl_games.status <> 'cancelled' AND NOT (nfl_games.status = 'final' AND EXCLUDED.status <> 'final')
      AND (nfl_games.week, nfl_games.kickoff_at, nfl_games.home_score, nfl_games.away_score, nfl_games.status) IS DISTINCT FROM (EXCLUDED.week, CASE WHEN GREATEST(nfl_games.kickoff_at, EXCLUDED.kickoff_at) > now() THEN EXCLUDED.kickoff_at ELSE nfl_games.kickoff_at END, EXCLUDED.home_score, EXCLUDED.away_score, EXCLUDED.status)
    RETURNING id`;
  return { games: games.length, changed: changed.length };
}

export async function syncSchedule(sql: Sql, season: number, dir = historyDir()) {
  const db = await duck();
  try {
    const raw = await rows<Raw>(db, `SELECT game_id, season::INT AS season, week::INT AS week, game_type, gameday, gametime, home_team, away_team, home_score::INT AS home_score, away_score::INT AS away_score, stadium, roof, surface
      FROM read_parquet(${lit(path.join(dir, "files", "schedules", "games.parquet"))}) WHERE season = ${season} AND game_type <> 'PRE'`);
    return await saveSchedule(sql, toScheduleRows(raw));
  } finally { db.closeSync(); }
}
