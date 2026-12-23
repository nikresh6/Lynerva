/**
 * Player-weeks: every rostered skill player in every game week, with roster and injury status and his
 * play-level usage when he played. The base for the personnel engine and Breakout Watch. Local scripts only.
 */
import { derivedPath } from "@/lib/history/build";
import { duck, lit, rows } from "@/lib/history/duck";
import { intelPath } from "./derive";

export type PlayerWeek = {
  gameId: string; season: number; week: number; kickoff: number; final: boolean;
  id: string; name: string; pos: string; team: string; opponent: string; home: boolean;
  rosterStatus: string | null; reportStatus: string | null; practiceStatus: string | null; injury: string | null;
  active: boolean; yearsExp: number | null; draftNumber: number | null;
  targets: number; airYards: number; ezTargets: number; rzTargets: number; deepTargets: number; neutralTargets: number;
  carries: number; scrambles?: number | null; inside5: number; rzCarries: number; neutralCarries: number; insideCarries: number; outsideCarries: number;
  receptions: number; recYards: number; yac: number; xyac: number; recTds: number; ezTds: number; inside5Tds: number; rushYards: number; rushTds: number;
  rushSuccess: number; explosiveRec: number; explosiveRuns: number; recEpa: number; rushEpa: number;
  attempts: number; passingYards: number;
  /** Team totals for the game (null before it is played). */
  teamTargets: number | null; teamAirYards: number | null; teamCarries: number | null; teamInside5: number | null;
  teamNeutralTargets: number | null; teamNeutralCarries: number | null; teamEzTargets: number | null;
};

export async function loadPlayerWeeks(dir: string, fromSeason = 2019): Promise<PlayerWeek[]> {
  const db = await duck();
  try {
    const raw = await rows<Record<string, unknown>>(db, `
      WITH u AS (SELECT * FROM read_parquet(${lit(intelPath(dir, "usage"))})),
      t AS (SELECT game_id, team, max(team_targets) tt, max(team_air_yards) tay, max(team_designed_runs) tc, max(team_inside5_carries) ti5,
              max(team_neutral_targets) tnt, max(team_neutral_carries) tnc, max(team_ez_targets) tez FROM u GROUP BY ALL)
      SELECT p.game_id, p.season, p.week, p.kickoff_ms, p.final, p.gsis_id, p.name, p.position, p.team, p.opponent, p.home,
        p.roster_status, p.report_status, p.practice_status, p.injury, p.active, p.years_exp, p.draft_number,
        p.attempts, p.passing_yards,
        u.targets, u.air_yards, u.ez_targets, u.rz_targets, u.deep_targets, u.neutral_targets, u.carries - u.scrambles AS carries, u.scrambles AS scrambles, u.inside5_carries,
        u.rz_carries, u.neutral_carries, u.inside_carries, u.outside_carries, u.receptions, u.rec_yards, u.yac, u.xyac, u.rec_tds, u.ez_tds, u.inside5_tds, u.rush_yards,
        u.rush_tds, u.rush_success, u.explosive_rec, u.explosive_runs, u.rec_epa, u.rush_epa,
        t.tt, t.tay, t.tc, t.ti5, t.tnt, t.tnc, t.tez
      FROM read_parquet(${lit(derivedPath(dir, "player_games"))}) p
      LEFT JOIN u ON u.game_id = p.game_id AND u.gsis_id = p.gsis_id
      LEFT JOIN t ON t.game_id = p.game_id AND t.team = p.team
      WHERE p.season >= ${fromSeason}
      ORDER BY p.kickoff_ms, p.game_id, p.gsis_id`);
    const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
    const nn = (v: unknown) => (v === null || v === undefined ? null : Number(v));
    const s = (v: unknown) => (v === null || v === undefined ? null : String(v));
    return raw.map((r) => ({
      gameId: String(r.game_id), season: Number(r.season), week: Number(r.week), kickoff: Number(r.kickoff_ms), final: Boolean(r.final),
      id: String(r.gsis_id), name: String(r.name ?? r.gsis_id), pos: String(r.position === "FB" ? "RB" : r.position), team: String(r.team), opponent: String(r.opponent), home: Number(r.home) === 1,
      rosterStatus: s(r.roster_status), reportStatus: s(r.report_status), practiceStatus: s(r.practice_status), injury: s(r.injury),
      active: Boolean(r.active), yearsExp: nn(r.years_exp), draftNumber: nn(r.draft_number),
      targets: n(r.targets), airYards: n(r.air_yards), ezTargets: n(r.ez_targets), rzTargets: n(r.rz_targets), deepTargets: n(r.deep_targets), neutralTargets: n(r.neutral_targets),
      carries: n(r.carries), scrambles: nn(r.scrambles), inside5: n(r.inside5_carries), rzCarries: n(r.rz_carries), neutralCarries: n(r.neutral_carries), insideCarries: n(r.inside_carries), outsideCarries: n(r.outside_carries),
      receptions: n(r.receptions), recYards: n(r.rec_yards), yac: n(r.yac), xyac: n(r.xyac), recTds: n(r.rec_tds), ezTds: n(r.ez_tds), inside5Tds: n(r.inside5_tds), rushYards: n(r.rush_yards), rushTds: n(r.rush_tds),
      rushSuccess: n(r.rush_success), explosiveRec: n(r.explosive_rec), explosiveRuns: n(r.explosive_runs), recEpa: n(r.rec_epa), rushEpa: n(r.rush_epa),
      attempts: n(r.attempts), passingYards: n(r.passing_yards),
      teamTargets: nn(r.tt), teamAirYards: nn(r.tay), teamCarries: nn(r.tc), teamInside5: nn(r.ti5), teamNeutralTargets: nn(r.tnt), teamNeutralCarries: nn(r.tnc), teamEzTargets: nn(r.tez),
    }));
  } finally {
    db.closeSync();
  }
}

/** Opportunity share for a position: targets for receivers, carries plus targets for running backs. */
export function opportunity(pw: PlayerWeek): { mine: number; team: number } | null {
  if (pw.teamTargets === null || pw.teamCarries === null) return null;
  if (pw.pos === "RB") return { mine: pw.carries + pw.targets, team: pw.teamCarries + pw.teamTargets };
  if (pw.pos === "WR" || pw.pos === "TE") return { mine: pw.targets, team: pw.teamTargets };
  return null;
}
