/**
 * Football intelligence tables, built from the stored nflverse play-by-play (columns version 2) with DuckDB.
 * Local and offline: reads Parquet, writes Parquet under derived/intel. Pages never import this.
 *
 *   usage        one row per player per game: how his opportunities were earned (depth, field zone, down,
 *                game state), what they produced (EPA, success, explosive plays, yards after catch vs expected)
 *   qb_games     one row per passer per game: dropback share, pressure, CPOE, and how and when he left
 *   team_ctx     one row per team per game: neutral pass rate, pass rate over expected, game script, pressure
 *   def_ctx      one row per defense per game: what it allowed by run direction, pass depth and receiver position
 *   defenders    one row per defender per game: pressures, sacks, tackles for loss, passes defended
 *
 * Every row is an outcome of one game. Whether it may feed a forecast is decided point in time in src/lib/intel.
 */
import { countedGames } from "@/lib/nfl/playoffs";
import { mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { duck, lit } from "@/lib/history/duck";
import { sha256File } from "@/lib/history/store";

export const INTEL_TABLES = ["usage", "qb_games", "team_ctx", "def_ctx", "defenders"] as const;
export type IntelTable = (typeof INTEL_TABLES)[number];
export const intelPath = (dir: string, table: IntelTable) => path.join(dir, "derived", "intel", `${table}.parquet`);

/** Neutral script: win probability 20 to 80 percent, outside the last two minutes of a half. */
export const NEUTRAL = "(wp BETWEEN 0.2 AND 0.8 AND half_seconds_remaining > 120)";
/** Garbage time: second half with the result nearly settled. */
export const GARBAGE = "(qtr >= 3 AND (wp < 0.1 OR wp > 0.9))";

/** The first quarterback to drop back for his team, from rows `qb` (one per passer and game) and `p` (players). */
export const STARTED = `(coalesce(p.position = 'QB', false) AND row_number() OVER (PARTITION BY qb.game_id, qb.team
          ORDER BY coalesce(p.position = 'QB', false) DESC, qb.first_play_left DESC, qb.dropbacks DESC, qb.gsis_id) = 1)`;

export async function buildIntel(dir: string) {
  const files = path.join(dir, "files");
  const out = path.join(dir, "derived", "intel");
  mkdirSync(out, { recursive: true });
  const db = await duck();
  try {
    await db.run(`CREATE MACRO canon(t) AS CASE t WHEN 'OAK' THEN 'LV' WHEN 'SD' THEN 'LAC' WHEN 'STL' THEN 'LA' ELSE t END`);
    await db.run(`CREATE TABLE players AS SELECT gsis_id, display_name, position FROM read_parquet(${lit(path.join(files, "players", "players.parquet"))})`);
    await db.run(`CREATE TABLE plays AS
      SELECT game_id, season::INTEGER AS season, week::INTEGER AS week, canon(posteam) AS team, canon(defteam) AS opp, qtr, down, ydstogo, yardline_100,
        half_seconds_remaining, game_seconds_remaining, wp, score_differential, epa, success, play_type, qb_dropback, qb_scramble, sack,
        pass_attempt, rush_attempt, complete_pass, interception, touchdown, pass_touchdown, rush_touchdown, yards_gained, air_yards,
        yards_after_catch, xyac_mean_yardage, cpoe, xpass, pass_oe, pass_length, pass_location, run_location, run_gap, qb_hit, goal_to_go,
        first_down, passer_player_id, receiver_player_id, rusher_player_id, sack_player_id, half_sack_1_player_id, half_sack_2_player_id,
        qb_hit_1_player_id, qb_hit_2_player_id, tackle_for_loss_1_player_id, tackle_for_loss_2_player_id, pass_defense_1_player_id,
        pass_defense_2_player_id, interception_player_id,
        ${NEUTRAL} AS neutral, ${GARBAGE} AS garbage
      FROM read_parquet(${lit(path.join(files, "pbp", "*.parquet"))}, union_by_name = true)
      WHERE ${countedGames("season_type")} AND posteam IS NOT NULL AND play_type IN ('pass', 'run')
        AND coalesce(two_point_attempt, 0) = 0 AND coalesce(qb_kneel, 0) = 0 AND coalesce(qb_spike, 0) = 0 AND coalesce(aborted_play, 0) = 0`);

    // ------------------------------------------------------------------ player usage
    await db.run(`CREATE TABLE rec AS
      SELECT game_id, season, week, team, opp, receiver_player_id AS gsis_id,
        count(*)::INTEGER targets,
        sum(coalesce(air_yards, 0))::DOUBLE air_yards,
        count(*) FILTER (WHERE air_yards >= 20)::INTEGER deep_targets,
        count(*) FILTER (WHERE air_yards < 5)::INTEGER short_targets,
        count(*) FILTER (WHERE yardline_100 <= 20)::INTEGER rz_targets,
        count(*) FILTER (WHERE air_yards >= yardline_100)::INTEGER ez_targets,
        count(*) FILTER (WHERE down = 3 OR down = 4)::INTEGER late_down_targets,
        count(*) FILTER (WHERE neutral)::INTEGER neutral_targets,
        count(*) FILTER (WHERE garbage)::INTEGER garbage_targets,
        count(*) FILTER (WHERE pass_location = 'middle')::INTEGER middle_targets,
        sum(complete_pass)::INTEGER receptions,
        sum(CASE WHEN complete_pass = 1 THEN yards_gained ELSE 0 END)::INTEGER rec_yards,
        sum(CASE WHEN complete_pass = 1 THEN coalesce(yards_after_catch, 0) ELSE 0 END)::DOUBLE yac,
        sum(CASE WHEN complete_pass = 1 THEN coalesce(xyac_mean_yardage, 0) ELSE 0 END)::DOUBLE xyac,
        sum(coalesce(epa, 0))::DOUBLE rec_epa,
        count(*) FILTER (WHERE complete_pass = 1 AND yards_gained >= 20)::INTEGER explosive_rec,
        sum(coalesce(first_down, 0) * complete_pass)::INTEGER rec_first_downs,
        sum(coalesce(pass_touchdown, 0))::INTEGER rec_tds,
        sum(coalesce(pass_touchdown, 0)) FILTER (WHERE air_yards >= yardline_100)::INTEGER ez_tds
      FROM plays WHERE pass_attempt = 1 AND receiver_player_id IS NOT NULL AND coalesce(sack, 0) = 0 GROUP BY ALL`);
    await db.run(`CREATE TABLE rush AS
      SELECT game_id, season, week, team, opp, rusher_player_id AS gsis_id,
        count(*)::INTEGER carries,
        count(*) FILTER (WHERE coalesce(qb_scramble, 0) = 1)::INTEGER scrambles,
        count(*) FILTER (WHERE yardline_100 <= 20)::INTEGER rz_carries,
        count(*) FILTER (WHERE yardline_100 <= 5)::INTEGER inside5_carries,
        count(*) FILTER (WHERE goal_to_go = 1)::INTEGER gtg_carries,
        count(*) FILTER (WHERE neutral)::INTEGER neutral_carries,
        count(*) FILTER (WHERE garbage)::INTEGER garbage_carries,
        count(*) FILTER (WHERE down = 3 OR down = 4)::INTEGER late_down_carries,
        count(*) FILTER (WHERE run_location = 'middle' OR run_gap = 'guard')::INTEGER inside_carries,
        count(*) FILTER (WHERE run_gap = 'end')::INTEGER outside_carries,
        sum(yards_gained)::INTEGER rush_yards,
        sum(coalesce(epa, 0))::DOUBLE rush_epa,
        sum(coalesce(success, 0))::DOUBLE rush_success,
        count(*) FILTER (WHERE yards_gained >= 10)::INTEGER explosive_runs,
        count(*) FILTER (WHERE yards_gained <= 0)::INTEGER stuffed,
        sum(coalesce(rush_touchdown, 0))::INTEGER rush_tds,
        sum(coalesce(rush_touchdown, 0)) FILTER (WHERE yardline_100 <= 5)::INTEGER inside5_tds
      FROM plays WHERE rush_attempt = 1 AND rusher_player_id IS NOT NULL GROUP BY ALL`);
    await db.run(`CREATE TABLE team_game_totals AS
      SELECT game_id, team,
        count(*) FILTER (WHERE pass_attempt = 1 AND receiver_player_id IS NOT NULL AND coalesce(sack, 0) = 0)::INTEGER team_targets,
        sum(CASE WHEN pass_attempt = 1 AND receiver_player_id IS NOT NULL AND coalesce(sack, 0) = 0 THEN coalesce(air_yards, 0) ELSE 0 END)::DOUBLE team_air_yards,
        count(*) FILTER (WHERE rush_attempt = 1 AND coalesce(qb_scramble, 0) = 0)::INTEGER team_designed_runs,
        count(*) FILTER (WHERE rush_attempt = 1 AND yardline_100 <= 20)::INTEGER team_rz_carries,
        count(*) FILTER (WHERE rush_attempt = 1 AND yardline_100 <= 5)::INTEGER team_inside5_carries,
        count(*) FILTER (WHERE pass_attempt = 1 AND receiver_player_id IS NOT NULL AND yardline_100 <= 20)::INTEGER team_rz_targets,
        count(*) FILTER (WHERE pass_attempt = 1 AND receiver_player_id IS NOT NULL AND air_yards >= yardline_100)::INTEGER team_ez_targets,
        count(*) FILTER (WHERE pass_attempt = 1 AND receiver_player_id IS NOT NULL AND air_yards >= 20)::INTEGER team_deep_targets,
        count(*) FILTER (WHERE neutral AND pass_attempt = 1 AND receiver_player_id IS NOT NULL)::INTEGER team_neutral_targets,
        count(*) FILTER (WHERE neutral AND rush_attempt = 1 AND coalesce(qb_scramble, 0) = 0)::INTEGER team_neutral_carries,
        count(*) FILTER (WHERE qb_dropback = 1)::INTEGER team_dropbacks
      FROM plays GROUP BY ALL`);
    await db.run(`CREATE TABLE usage AS
      SELECT coalesce(r.game_id, u.game_id) AS game_id, coalesce(r.season, u.season) AS season, coalesce(r.week, u.week) AS week,
        coalesce(r.team, u.team) AS team, coalesce(r.opp, u.opp) AS opp, coalesce(r.gsis_id, u.gsis_id) AS gsis_id,
        p.display_name AS name, p.position,
        coalesce(r.targets, 0) targets, coalesce(r.air_yards, 0) air_yards, coalesce(r.deep_targets, 0) deep_targets,
        coalesce(r.short_targets, 0) short_targets, coalesce(r.rz_targets, 0) rz_targets, coalesce(r.ez_targets, 0) ez_targets,
        coalesce(r.late_down_targets, 0) late_down_targets, coalesce(r.neutral_targets, 0) neutral_targets,
        coalesce(r.garbage_targets, 0) garbage_targets, coalesce(r.middle_targets, 0) middle_targets,
        coalesce(r.receptions, 0) receptions, coalesce(r.rec_yards, 0) rec_yards, coalesce(r.yac, 0) yac, coalesce(r.xyac, 0) xyac,
        coalesce(r.rec_epa, 0) rec_epa, coalesce(r.explosive_rec, 0) explosive_rec, coalesce(r.rec_first_downs, 0) rec_first_downs,
        coalesce(r.rec_tds, 0) rec_tds, coalesce(r.ez_tds, 0) ez_tds,
        coalesce(u.carries, 0) carries, coalesce(u.scrambles, 0) scrambles, coalesce(u.rz_carries, 0) rz_carries,
        coalesce(u.inside5_carries, 0) inside5_carries, coalesce(u.gtg_carries, 0) gtg_carries, coalesce(u.neutral_carries, 0) neutral_carries,
        coalesce(u.garbage_carries, 0) garbage_carries, coalesce(u.late_down_carries, 0) late_down_carries,
        coalesce(u.inside_carries, 0) inside_carries, coalesce(u.outside_carries, 0) outside_carries, coalesce(u.rush_yards, 0) rush_yards,
        coalesce(u.rush_epa, 0) rush_epa, coalesce(u.rush_success, 0) rush_success, coalesce(u.explosive_runs, 0) explosive_runs,
        coalesce(u.stuffed, 0) stuffed, coalesce(u.rush_tds, 0) rush_tds, coalesce(u.inside5_tds, 0) inside5_tds,
        t.team_targets, t.team_air_yards, t.team_designed_runs, t.team_rz_carries, t.team_inside5_carries, t.team_rz_targets,
        t.team_ez_targets, t.team_deep_targets, t.team_neutral_targets, t.team_neutral_carries, t.team_dropbacks
      FROM rec r FULL OUTER JOIN rush u ON u.game_id = r.game_id AND u.gsis_id = r.gsis_id
      LEFT JOIN players p ON p.gsis_id = coalesce(r.gsis_id, u.gsis_id)
      LEFT JOIN team_game_totals t ON t.game_id = coalesce(r.game_id, u.game_id) AND t.team = coalesce(r.team, u.team)`);

    // ------------------------------------------------------------------ quarterbacks
    // A starter's dropback share tells a full game from an early exit. Garbage-time exits (the result settled)
    // are separated from exits in a live game, which are injuries or benchings and mean something else.
    await db.run(`CREATE TABLE qb_games AS
      WITH qb AS (
        SELECT game_id, season, week, team, opp, passer_player_id gsis_id,
          count(*) FILTER (WHERE qb_dropback = 1)::INTEGER dropbacks,
          count(*) FILTER (WHERE pass_attempt = 1 AND coalesce(sack, 0) = 0)::INTEGER attempts,
          count(*) FILTER (WHERE sack = 1)::INTEGER sacks,
          count(*) FILTER (WHERE sack = 1 OR qb_hit = 1)::INTEGER pressured,
          sum(cpoe) FILTER (WHERE cpoe IS NOT NULL)::DOUBLE cpoe_sum, count(cpoe)::INTEGER cpoe_n,
          sum(coalesce(epa, 0)) FILTER (WHERE qb_dropback = 1)::DOUBLE dropback_epa,
          avg(air_yards) FILTER (WHERE pass_attempt = 1 AND air_yards IS NOT NULL)::DOUBLE adot,
          count(*) FILTER (WHERE neutral AND qb_dropback = 1)::INTEGER neutral_dropbacks,
          count(*) FILTER (WHERE garbage AND qb_dropback = 1)::INTEGER garbage_dropbacks,
          max(game_seconds_remaining) first_play_left, min(game_seconds_remaining) last_play_left,
          arg_min(score_differential, game_seconds_remaining) margin_at_last_play,
          arg_min(wp, game_seconds_remaining) wp_at_last_play
        FROM plays WHERE passer_player_id IS NOT NULL GROUP BY ALL
      ), team_last AS (
        SELECT game_id, team, min(game_seconds_remaining) team_last_play_left FROM plays GROUP BY ALL
      )
      SELECT qb.*, p.display_name name, p.position, t.team_dropbacks,
        qb.dropbacks / nullif(t.team_dropbacks, 0)::DOUBLE dropback_share,
        -- The first quarterback to drop back. A clock rule missed one start in five: teams that open with a few runs.
        ${STARTED} AS started,
        (qb.last_play_left > 600 AND qb.last_play_left > tl.team_last_play_left + 120) AS left_early,
        CASE WHEN qb.last_play_left > 600 AND qb.last_play_left > tl.team_last_play_left + 120
          THEN CASE WHEN abs(qb.margin_at_last_play) >= 17 OR qb.wp_at_last_play < 0.08 OR qb.wp_at_last_play > 0.92 THEN 'blowout' ELSE 'live' END END AS exit_kind
      FROM qb LEFT JOIN players p ON p.gsis_id = qb.gsis_id
      LEFT JOIN team_game_totals t ON t.game_id = qb.game_id AND t.team = qb.team
      LEFT JOIN team_last tl ON tl.game_id = qb.game_id AND tl.team = qb.team`);

    // ------------------------------------------------------------------ team context
    await db.run(`CREATE TABLE team_ctx AS
      SELECT game_id, season, week, team, opp,
        count(*)::INTEGER plays,
        count(*) FILTER (WHERE neutral)::INTEGER neutral_plays,
        count(*) FILTER (WHERE neutral AND qb_dropback = 1)::INTEGER neutral_dropbacks,
        avg(pass_oe) FILTER (WHERE neutral AND pass_oe IS NOT NULL)::DOUBLE neutral_proe,
        avg(xpass) FILTER (WHERE neutral AND xpass IS NOT NULL)::DOUBLE neutral_xpass,
        count(*) FILTER (WHERE garbage)::INTEGER garbage_plays,
        count(*) FILTER (WHERE qb_dropback = 1)::INTEGER dropbacks,
        count(*) FILTER (WHERE qb_dropback = 1 AND (sack = 1 OR qb_hit = 1))::INTEGER pressured,
        avg(epa)::DOUBLE epa_per_play, avg(success)::DOUBLE success_rate,
        avg(epa) FILTER (WHERE qb_dropback = 1)::DOUBLE pass_epa, avg(epa) FILTER (WHERE rush_attempt = 1 AND coalesce(qb_scramble, 0) = 0)::DOUBLE rush_epa,
        count(*) FILTER (WHERE yardline_100 <= 20)::INTEGER rz_plays,
        count(*) FILTER (WHERE yardline_100 <= 20 AND rush_attempt = 1)::INTEGER rz_runs,
        arg_min(score_differential, game_seconds_remaining) final_margin,
        avg(score_differential) FILTER (WHERE qtr >= 3)::DOUBLE second_half_margin
      FROM plays GROUP BY ALL`);

    // ------------------------------------------------------------------ defense context
    await db.run(`CREATE TABLE def_ctx AS
      SELECT game_id, season, week, opp AS defense, team AS offense,
        count(*) FILTER (WHERE rush_attempt = 1 AND coalesce(qb_scramble, 0) = 0)::INTEGER runs,
        sum(epa) FILTER (WHERE rush_attempt = 1 AND coalesce(qb_scramble, 0) = 0)::DOUBLE run_epa,
        sum(success) FILTER (WHERE rush_attempt = 1 AND coalesce(qb_scramble, 0) = 0)::DOUBLE run_success,
        count(*) FILTER (WHERE rush_attempt = 1 AND (run_location = 'middle' OR run_gap = 'guard'))::INTEGER runs_inside,
        sum(epa) FILTER (WHERE rush_attempt = 1 AND (run_location = 'middle' OR run_gap = 'guard'))::DOUBLE run_epa_inside,
        count(*) FILTER (WHERE rush_attempt = 1 AND run_gap = 'end')::INTEGER runs_outside,
        sum(epa) FILTER (WHERE rush_attempt = 1 AND run_gap = 'end')::DOUBLE run_epa_outside,
        count(*) FILTER (WHERE rush_attempt = 1 AND yards_gained >= 10)::INTEGER runs_explosive,
        count(*) FILTER (WHERE qb_dropback = 1)::INTEGER dropbacks,
        count(*) FILTER (WHERE qb_dropback = 1 AND (sack = 1 OR qb_hit = 1))::INTEGER pressures,
        sum(epa) FILTER (WHERE qb_dropback = 1)::DOUBLE pass_epa,
        count(*) FILTER (WHERE pass_attempt = 1 AND air_yards >= 20)::INTEGER deep_att,
        sum(epa) FILTER (WHERE pass_attempt = 1 AND air_yards >= 20)::DOUBLE deep_epa,
        count(*) FILTER (WHERE pass_attempt = 1 AND air_yards < 10)::INTEGER short_att,
        sum(epa) FILTER (WHERE pass_attempt = 1 AND air_yards < 10)::DOUBLE short_epa,
        count(*) FILTER (WHERE pass_attempt = 1 AND p.position = 'WR')::INTEGER wr_targets,
        sum(epa) FILTER (WHERE pass_attempt = 1 AND p.position = 'WR')::DOUBLE wr_epa,
        count(*) FILTER (WHERE pass_attempt = 1 AND p.position = 'TE')::INTEGER te_targets,
        sum(epa) FILTER (WHERE pass_attempt = 1 AND p.position = 'TE')::DOUBLE te_epa,
        count(*) FILTER (WHERE pass_attempt = 1 AND p.position IN ('RB', 'FB'))::INTEGER rb_targets,
        sum(epa) FILTER (WHERE pass_attempt = 1 AND p.position IN ('RB', 'FB'))::DOUBLE rb_epa,
        count(*) FILTER (WHERE yardline_100 <= 20)::INTEGER rz_plays,
        count(*) FILTER (WHERE yardline_100 <= 20 AND touchdown = 1)::INTEGER rz_tds
      FROM plays LEFT JOIN players p ON p.gsis_id = plays.receiver_player_id GROUP BY ALL`);

    // ------------------------------------------------------------------ defenders
    await db.run(`CREATE TABLE defenders AS
      WITH events AS (
        SELECT game_id, season, week, opp AS team, sack_player_id AS gsis_id, 1.0 sacks, 0.0 hits, 0 tfl, 0 pd, 0 ints FROM plays WHERE sack_player_id IS NOT NULL
        UNION ALL SELECT game_id, season, week, opp, half_sack_1_player_id, 0.5, 0, 0, 0, 0 FROM plays WHERE half_sack_1_player_id IS NOT NULL
        UNION ALL SELECT game_id, season, week, opp, half_sack_2_player_id, 0.5, 0, 0, 0, 0 FROM plays WHERE half_sack_2_player_id IS NOT NULL
        UNION ALL SELECT game_id, season, week, opp, qb_hit_1_player_id, 0, 1, 0, 0, 0 FROM plays WHERE qb_hit_1_player_id IS NOT NULL
        UNION ALL SELECT game_id, season, week, opp, qb_hit_2_player_id, 0, 1, 0, 0, 0 FROM plays WHERE qb_hit_2_player_id IS NOT NULL
        UNION ALL SELECT game_id, season, week, opp, tackle_for_loss_1_player_id, 0, 0, 1, 0, 0 FROM plays WHERE tackle_for_loss_1_player_id IS NOT NULL
        UNION ALL SELECT game_id, season, week, opp, tackle_for_loss_2_player_id, 0, 0, 1, 0, 0 FROM plays WHERE tackle_for_loss_2_player_id IS NOT NULL
        UNION ALL SELECT game_id, season, week, opp, pass_defense_1_player_id, 0, 0, 0, 1, 0 FROM plays WHERE pass_defense_1_player_id IS NOT NULL
        UNION ALL SELECT game_id, season, week, opp, pass_defense_2_player_id, 0, 0, 0, 1, 0 FROM plays WHERE pass_defense_2_player_id IS NOT NULL
        UNION ALL SELECT game_id, season, week, opp, interception_player_id, 0, 0, 0, 0, 1 FROM plays WHERE interception_player_id IS NOT NULL
      )
      SELECT game_id, season, week, team, e.gsis_id, p.display_name name, p.position,
        sum(sacks)::DOUBLE sacks, sum(hits)::INTEGER qb_hits, sum(tfl)::INTEGER tfl, sum(pd)::INTEGER passes_defended, sum(ints)::INTEGER ints
      FROM events e LEFT JOIN players p ON p.gsis_id = e.gsis_id GROUP BY ALL`);

    const report: Record<string, { rows: number; bytes: number; sha256: string }> = {};
    for (const table of INTEL_TABLES) {
      const file = intelPath(dir, table);
      await db.run(`COPY ${table} TO ${lit(file)} (FORMAT parquet, COMPRESSION zstd)`);
      const n = Number((await db.runAndReadAll(`SELECT count(*)::INTEGER n FROM ${table}`)).getRowObjects()[0]?.n ?? 0);
      report[table] = { rows: n, bytes: statSync(file).size, sha256: sha256File(file) };
    }
    // Integrity: play-by-play targets must agree with the official weekly stats within a small tolerance.
    const check = (await db.runAndReadAll(`
      WITH s AS (SELECT player_id AS gsis_id, season::INTEGER AS season, week::INTEGER AS week, targets, carries
        FROM read_parquet(${lit(path.join(files, "stats_player", "*.parquet"))}, union_by_name = true) WHERE ${countedGames("season_type")})
      SELECT quantile_cont(abs(u.targets - s.targets), 0.99) t99, quantile_cont(abs(u.carries - s.carries), 0.99) c99, count(*) n
      FROM usage u JOIN s USING (gsis_id, season, week)`)).getRowObjects()[0]!;
    return { tables: report, check: { targets99: Number(check.t99), carries99: Number(check.c99), matched: Number(check.n) } };
  } finally {
    db.closeSync();
  }
}
