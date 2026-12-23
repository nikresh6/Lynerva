/**
 * Reads the derived Parquet tables into typed rows. Research scripts and the forecast job only; pages never.
 */
import { derivedPath } from "@/lib/history/build";
import { duck, lit, rows } from "@/lib/history/duck";
import type { PlayerGame, StatLine, TeamGame } from "./types";

type Raw = Record<string, unknown>;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const line = (r: Raw): StatLine => ({
  attempts: Number(r.attempts ?? 0), completions: Number(r.completions ?? 0), passingYards: Number(r.passing_yards ?? 0), passingTds: Number(r.passing_tds ?? 0),
  interceptions: Number(r.interceptions ?? 0), carries: Number(r.carries ?? 0), rushingYards: Number(r.rushing_yards ?? 0), rushingTds: Number(r.rushing_tds ?? 0),
  targets: Number(r.targets ?? 0), receptions: Number(r.receptions ?? 0), receivingYards: Number(r.receiving_yards ?? 0), receivingTds: Number(r.receiving_tds ?? 0),
  airYards: Number(r.air_yards ?? 0),
});

export type History = { teams: TeamGame[]; players: PlayerGame[]; names: Map<string, { name: string; position: string; draftRound: number | null; draftPick: number | null; rookieSeason: number | null; birthDate: string | null; college: string | null; jersey: number | null }> };

export async function loadHistory(dir: string): Promise<History> {
  const db = await duck();
  try {
    const teamRows = await rows<Raw>(db, `SELECT * FROM read_parquet(${lit(derivedPath(dir, "team_games"))}) ORDER BY kickoff_ms, game_id, team`);
    const playerRows = await rows<Raw>(db, `SELECT * FROM read_parquet(${lit(derivedPath(dir, "player_games"))}) ORDER BY kickoff_ms, game_id, gsis_id`);
    const playerInfo = await rows<Raw>(db, `SELECT * FROM read_parquet(${lit(derivedPath(dir, "players"))})`);
    const teams: TeamGame[] = teamRows.map((r) => ({
      gameId: String(r.game_id), season: Number(r.season), week: Number(r.week), kickoff: Number(r.kickoff_ms), team: String(r.team), opponent: String(r.opponent),
      home: Number(r.home) === 1, final: Boolean(r.final) && Boolean(r.has_stats), stats: r.has_stats ? line(r) : null, plays: num(r.plays),
    }));
    const players: PlayerGame[] = playerRows.map((r) => ({
      gameId: String(r.game_id), season: Number(r.season), week: Number(r.week), kickoff: Number(r.kickoff_ms), team: String(r.team), opponent: String(r.opponent),
      home: Number(r.home) === 1, final: Boolean(r.final), id: String(r.gsis_id), name: String(r.name ?? r.gsis_id), position: String(r.position),
      rosterStatus: (r.roster_status as string | null) ?? null, reportStatus: (r.report_status as string | null) ?? null, practiceStatus: (r.practice_status as string | null) ?? null,
      active: Boolean(r.active), statusReliable: Boolean(r.status_reliable), yearsExp: num(r.years_exp), draftNumber: num(r.draft_number),
      stats: r.final && r.active && r.targets !== null ? line(r) : null,
    }));
    const names: History["names"] = new Map(playerInfo.map((r) => [String(r.gsis_id), {
      name: String(r.name), position: String(r.position), draftRound: num(r.draft_round), draftPick: num(r.draft_pick), rookieSeason: num(r.rookie_season),
      birthDate: (r.birth_date as string | null) ?? null, college: (r.college as string | null) ?? null, jersey: num(r.jersey_number),
    }]));
    return { teams, players, names };
  } finally {
    db.closeSync();
  }
}
