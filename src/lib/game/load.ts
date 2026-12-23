/** Reads the game model's inputs from the local nflverse files (scripts and jobs only, never pages). */
import { countedGames } from "@/lib/nfl/playoffs";
import path from "node:path";
import { duck, lit, rows } from "@/lib/history/duck";
import { intelPath } from "@/lib/intel/derive";
import type { GameRow, QbGame, TeamPlays } from "./model";

export async function loadGameInputs(dir: string, schedule?:string) {
  const db = await duck();
  const sched = lit(schedule ?? path.join(dir, "files", "schedules", "games.parquet"));
  const games = (await rows<{ game_id: string; season: number; week: number; gameday: string; gametime: string | null; home_team: string; away_team: string; location: string | null; home_rest: number | null; away_rest: number | null; home_score: number | null; away_score: number | null; home_qb_id: string | null; away_qb_id: string | null }>(db,
    `SELECT game_id, season::INT AS season, week::INT AS week, gameday, gametime, home_team, away_team, location, home_rest::INT AS home_rest, away_rest::INT AS away_rest,
       home_score::INT AS home_score, away_score::INT AS away_score, home_qb_id, away_qb_id
     FROM read_parquet(${sched}) WHERE ${countedGames("game_type")} AND season >= 2017`)).map((g): GameRow => ({
    gameId: g.game_id, season: g.season, week: g.week, kickoff: easternKickoff(g.gameday,g.gametime),
    home: g.home_team, away: g.away_team, neutral: g.location === "Neutral", homeRest: g.home_rest, awayRest: g.away_rest,
    homeScore: g.home_score, awayScore: g.away_score, homeQb: g.home_qb_id, awayQb: g.away_qb_id,
  }));
  const plays = (await rows<{ game_id: string; team: string; epa: number; plays: number }>(db,
    `SELECT game_id, team, epa_per_play epa, plays FROM read_parquet(${lit(intelPath(dir, "team_ctx"))}) WHERE epa_per_play IS NOT NULL`))
    .map((p): TeamPlays => ({ gameId: p.game_id, team: p.team, epaPerPlay: p.epa, plays: p.plays }));
  const qbs = (await rows<{ game_id: string; team: string; gsis_id: string; dropbacks: number; epa: number }>(db,
    `SELECT game_id, team, gsis_id, dropbacks, dropback_epa epa FROM read_parquet(${lit(intelPath(dir, "qb_games"))}) WHERE gsis_id IS NOT NULL AND dropbacks > 0`))
    .map((q): QbGame => ({ gameId: q.game_id, team: q.team, qb: q.gsis_id, dropbacks: q.dropbacks, epa: q.epa }));
  return { games, plays, qbs };
}

export function easternKickoff(day:string,time:string|null){
 if(!time||time==="TBD")return NaN;
 const standard=Date.parse(day+"T"+time+":00-05:00");
 const zone=new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",timeZoneName:"short"}).format(standard);
 return standard-(zone.endsWith("EDT")?3600000:0);
}
