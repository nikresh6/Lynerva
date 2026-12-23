/**
 * Builds the derived analytical tables from the stored nflverse files (local, DuckDB, Parquet out).
 *
 *   games          regular-season games, kickoff in UTC milliseconds (New York time, daylight saving aware)
 *   team_games     one row per team per game: volume and efficiency totals, play counts from play-by-play
 *   player_games   one row per offensive skill player on a team's weekly roster in a game week: roster status,
 *                  the week's injury report, and the game's statistics (zero when active with no recorded stat)
 *   qb_targets     passer to receiver targets per game (foundation for quarterback relationships)
 *
 * Outcome columns are facts about the game. Whether a column may be used as a feature for a forecast is
 * decided by the point-in-time rules in src/lib/independent, never here.
 */
import { countedGames } from "@/lib/nfl/playoffs";
import { existsSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import type { DuckDBConnection } from "@duckdb/node-api";
import { duck, lit, rows } from "./duck";
import { sha256File } from "./store";

export const SKILL = ["QB", "RB", "FB", "WR", "TE"] as const;
const STATUS_RANK = "CASE status WHEN 'ACT' THEN 0 WHEN 'INA' THEN 1 WHEN 'RES' THEN 2 WHEN 'DEV' THEN 3 ELSE 4 END";

export type BuildReport = {
  builtAt: string;
  tables: Record<string, { rows: number; bytes: number; sha256: string }>;
  checks: { name: string; ok: boolean; detail: string }[];
  coverage: { season: number; games: number; finalGames: number; teamGamesWithStats: number; playerGames: number; activePlayerGames: number; throughWeek: number | null }[];
};

export async function buildDerived(dir: string, now = new Date()): Promise<BuildReport> {
  const files = path.join(dir, "files");
  const out = path.join(dir, "derived");
  mkdirSync(out, { recursive: true });
  const f = (release: string, pattern: string) => lit(path.join(files, release, pattern));
  const db = await duck();
  try {
    // Franchise codes changed over time (OAK became LV); schedules and rosters keep the old code, stats the new one.
    await db.run(`CREATE MACRO canon(t) AS CASE t WHEN 'OAK' THEN 'LV' WHEN 'SD' THEN 'LAC' WHEN 'STL' THEN 'LA' ELSE t END`);
    await db.run(`CREATE TABLE games AS
      SELECT game_id, season::INTEGER AS season, week::INTEGER AS week,
        epoch_ms(strptime(gameday || ' ' || coalesce(nullif(gametime, ''), '13:00'), '%Y-%m-%d %H:%M')::TIMESTAMP AT TIME ZONE 'America/New_York')::BIGINT AS kickoff_ms,
        canon(home_team) AS home_team, canon(away_team) AS away_team, home_score::INTEGER AS home_score, away_score::INTEGER AS away_score,
        (home_score IS NOT NULL AND away_score IS NOT NULL) AS final,
        roof, surface, home_rest::INTEGER AS home_rest, away_rest::INTEGER AS away_rest, coalesce(div_game, 0)::INTEGER AS div_game, stadium
      FROM read_parquet(${f("schedules", "games.parquet")})
      WHERE ${countedGames("game_type")} AND season >= 2017`);

    await db.run(`CREATE TABLE pbp_team AS
      SELECT game_id, canon(posteam) AS team,
        count(*) FILTER (WHERE play_type IN ('pass', 'run') AND coalesce(qb_kneel, 0) = 0 AND coalesce(qb_spike, 0) = 0 AND coalesce(two_point_attempt, 0) = 0)::INTEGER AS plays,
        count(*) FILTER (WHERE play_type IN ('pass', 'run') AND down IN (1, 2) AND wp BETWEEN 0.2 AND 0.8 AND half_seconds_remaining > 120)::INTEGER AS neutral_plays,
        count(*) FILTER (WHERE play_type = 'pass' AND down IN (1, 2) AND wp BETWEEN 0.2 AND 0.8 AND half_seconds_remaining > 120)::INTEGER AS neutral_passes,
        count(*) FILTER (WHERE play_type IN ('pass', 'run') AND yardline_100 <= 20 AND coalesce(two_point_attempt, 0) = 0)::INTEGER AS red_zone_plays,
        sum(coalesce(qb_dropback, 0))::INTEGER AS dropbacks
      FROM read_parquet(${f("pbp", "*.parquet")}, union_by_name = true) WHERE ${countedGames("season_type")} AND posteam IS NOT NULL GROUP BY ALL`);

    // A score is posted within minutes, the box score overnight, the game-day inactives later still. Until all three are
    // in, a game is not finished: settling it earlier would record a zero for everyone who played. After four days a
    // game is finished regardless, and a missing file then fails the checks below instead of waiting for ever.
    await db.run(`CREATE TABLE inactives AS SELECT DISTINCT season::INTEGER AS season, week::INTEGER AS week, canon(team) AS team
      FROM read_parquet(${f("weekly_rosters", "*.parquet")}, union_by_name = true) WHERE status = 'INA'`);
    const settled = now.getTime() - 4 * 86_400_000;
    await db.run(`CREATE TABLE team_games AS
      WITH sides AS (
        SELECT game_id, season, week, kickoff_ms, final, home_team AS team, away_team AS opponent, 1 AS home, home_rest AS rest, away_rest AS opponent_rest, roof, surface, div_game FROM games
        UNION ALL
        SELECT game_id, season, week, kickoff_ms, final, away_team, home_team, 0, away_rest, home_rest, roof, surface, div_game FROM games
      )
      SELECT s.* REPLACE (s.final AND (s.kickoff_ms < ${settled} OR bool_and(t.game_id IS NOT NULL AND p.game_id IS NOT NULL AND i.team IS NOT NULL) OVER (PARTITION BY s.game_id)) AS final),
        t.game_id IS NOT NULL AS has_stats,
        t.attempts::INTEGER AS attempts, t.completions::INTEGER AS completions, t.passing_yards::INTEGER AS passing_yards, t.passing_tds::INTEGER AS passing_tds,
        t.passing_interceptions::INTEGER AS interceptions, t.sacks_suffered::INTEGER AS sacks, t.carries::INTEGER AS carries, t.rushing_yards::INTEGER AS rushing_yards,
        t.rushing_tds::INTEGER AS rushing_tds, t.targets::INTEGER AS targets, t.receptions::INTEGER AS receptions, t.receiving_yards::INTEGER AS receiving_yards,
        t.receiving_tds::INTEGER AS receiving_tds, p.plays, p.neutral_plays, p.neutral_passes, p.red_zone_plays, p.dropbacks
      FROM sides s
      LEFT JOIN (SELECT * REPLACE (canon(team) AS team) FROM read_parquet(${f("stats_team", "*.parquet")}, union_by_name = true) WHERE ${countedGames("season_type")}) t ON t.game_id = s.game_id AND t.team = s.team
      LEFT JOIN pbp_team p ON p.game_id = s.game_id AND p.team = s.team
      LEFT JOIN inactives i ON i.season = s.season AND i.week = s.week AND i.team = s.team`);

    const skill = SKILL.map((p) => `'${p}'`).join(", ");
    await db.run(`CREATE TABLE roster AS
      SELECT season::INTEGER AS season, week::INTEGER AS week, canon(team) AS team, gsis_id,
        arg_min(status, ${STATUS_RANK}) AS status, arg_min(position, ${STATUS_RANK}) AS position, arg_min(full_name, ${STATUS_RANK}) AS name,
        max(years_exp)::INTEGER AS years_exp, max(rookie_year)::INTEGER AS rookie_year, max(draft_number)::INTEGER AS draft_number, max(entry_year)::INTEGER AS entry_year
      FROM read_parquet(${f("weekly_rosters", "*.parquet")}, union_by_name = true)
      WHERE ${countedGames("game_type")} AND gsis_id IS NOT NULL AND position IN (${skill})
      GROUP BY ALL`);

    await db.run(`CREATE TABLE pstats AS
      SELECT season::INTEGER AS season, week::INTEGER AS week, canon(team) AS team, player_id AS gsis_id, game_id, position AS stat_position, player_display_name AS stat_name,
        attempts::INTEGER AS attempts, completions::INTEGER AS completions, passing_yards::INTEGER AS passing_yards, passing_tds::INTEGER AS passing_tds,
        passing_interceptions::INTEGER AS interceptions, carries::INTEGER AS carries, rushing_yards::INTEGER AS rushing_yards, rushing_tds::INTEGER AS rushing_tds,
        targets::INTEGER AS targets, receptions::INTEGER AS receptions, receiving_yards::INTEGER AS receiving_yards, receiving_tds::INTEGER AS receiving_tds,
        receiving_air_yards::INTEGER AS air_yards
      FROM read_parquet(${f("stats_player", "*.parquet")}, union_by_name = true)
      WHERE ${countedGames("season_type")} AND (coalesce(attempts, 0) + coalesce(carries, 0) + coalesce(targets, 0)) > 0`);

    await db.run(`CREATE TABLE injury AS
      SELECT season::INTEGER AS season, week::INTEGER AS week, canon(team) AS team, gsis_id, any_value(report_status) report_status, any_value(trim(practice_status)) practice_status,
        any_value(report_primary_injury) injury
      FROM read_parquet(${f("injuries", "*.parquet")}, union_by_name = true) WHERE ${countedGames("game_type")} AND gsis_id IS NOT NULL GROUP BY ALL`);

    // Every rostered skill player in a game week, plus anyone with a recorded opportunity the roster missed.
    await db.run(`CREATE TABLE player_games AS
      WITH keys AS (
        SELECT season, week, team, gsis_id FROM roster
        UNION SELECT season, week, team, gsis_id FROM pstats
      )
      SELECT tg.game_id, k.season, k.week, tg.kickoff_ms, k.team, tg.opponent, tg.home, tg.final, k.gsis_id,
        coalesce(r.name, s.stat_name) AS name, coalesce(r.position, s.stat_position) AS position, r.status AS roster_status,
        r.years_exp, r.rookie_year, r.draft_number, r.entry_year,
        i.report_status, i.practice_status, i.injury,
        (s.gsis_id IS NOT NULL OR (r.status = 'ACT' AND (k.season > 2019 OR (k.season = 2019 AND k.week >= 4)))) AS active,
        -- Game-day inactives are marked from 2019 week 4. Before that ACT includes them, so "active" there
        -- means a recorded opportunity and the row is history only, never an evaluation target.
        (k.season > 2019 OR (k.season = 2019 AND k.week >= 4)) AS status_reliable,
        (s.gsis_id IS NOT NULL AND coalesce(r.status, '') <> 'ACT') AS stats_without_active_roster,
        ${["attempts", "completions", "passing_yards", "passing_tds", "interceptions", "carries", "rushing_yards", "rushing_tds", "targets", "receptions", "receiving_yards", "receiving_tds", "air_yards"]
          .map((c) => `CASE WHEN tg.final AND (s.gsis_id IS NOT NULL OR (r.status = 'ACT' AND (k.season > 2019 OR (k.season = 2019 AND k.week >= 4)))) THEN coalesce(s.${c}, 0) END AS ${c}`).join(",\n        ")}
      FROM keys k
      JOIN team_games tg ON tg.season = k.season AND tg.week = k.week AND tg.team = k.team
      LEFT JOIN roster r ON r.season = k.season AND r.week = k.week AND r.team = k.team AND r.gsis_id = k.gsis_id
      LEFT JOIN pstats s ON s.season = k.season AND s.week = k.week AND s.team = k.team AND s.gsis_id = k.gsis_id
      LEFT JOIN injury i ON i.season = k.season AND i.week = k.week AND i.team = k.team AND i.gsis_id = k.gsis_id
      WHERE coalesce(r.position, s.stat_position) IN (${skill})`);

    await db.run(`CREATE TABLE qb_targets AS
      SELECT game_id, season::INTEGER AS season, week::INTEGER AS week, canon(posteam) AS team, passer_player_id AS passer_id, receiver_player_id AS receiver_id,
        count(*)::INTEGER AS targets, sum(coalesce(complete_pass, 0))::INTEGER AS completions, sum(coalesce(receiving_yards, 0))::INTEGER AS yards,
        sum(coalesce(air_yards, 0))::INTEGER AS air_yards
      FROM read_parquet(${f("pbp", "*.parquet")}, union_by_name = true)
      WHERE ${countedGames("season_type")} AND play_type = 'pass' AND receiver_player_id IS NOT NULL AND passer_player_id IS NOT NULL AND coalesce(two_point_attempt, 0) = 0
      GROUP BY ALL`);

    await db.run(`CREATE TABLE players AS
      SELECT gsis_id, display_name AS name, position, birth_date, draft_year::INTEGER AS draft_year, draft_round::INTEGER AS draft_round, draft_pick::INTEGER AS draft_pick,
        rookie_season::INTEGER AS rookie_season, last_season::INTEGER AS last_season, latest_team, status, jersey_number::INTEGER AS jersey_number, college_name AS college
      FROM read_parquet(${f("players", "players.parquet")}) WHERE gsis_id IS NOT NULL AND position IN (${skill})`);

    const checks = await integrityChecks(db);
    const tables: BuildReport["tables"] = {};
    for (const table of ["games", "team_games", "player_games", "qb_targets", "players"]) {
      const file = path.join(out, `${table}.parquet`);
      await db.run(`COPY (SELECT * FROM ${table} ORDER BY ALL) TO ${lit(file)} (FORMAT parquet, COMPRESSION zstd)`);
      const [count] = await rows<{ n: number }>(db, `SELECT count(*)::INTEGER AS n FROM ${table}`);
      tables[table] = { rows: Number(count?.n ?? 0), bytes: statSync(file).size, sha256: sha256File(file) };
    }
    const coverage = (await rows<Record<string, number | null>>(db, `
      SELECT g.season, count(DISTINCT g.game_id)::INTEGER AS games, count(DISTINCT g.game_id) FILTER (WHERE g.final)::INTEGER AS final_games,
        (SELECT count(*) FROM team_games t WHERE t.season = g.season AND t.has_stats)::INTEGER AS team_games_with_stats,
        (SELECT count(*) FROM player_games p WHERE p.season = g.season AND p.final)::INTEGER AS player_games,
        (SELECT count(*) FROM player_games p WHERE p.season = g.season AND p.final AND p.active)::INTEGER AS active_player_games,
        max(g.week) FILTER (WHERE g.final)::INTEGER AS through_week
      FROM games g GROUP BY g.season ORDER BY g.season`)).map((r) => ({
      season: Number(r.season), games: Number(r.games), finalGames: Number(r.final_games), teamGamesWithStats: Number(r.team_games_with_stats),
      playerGames: Number(r.player_games), activePlayerGames: Number(r.active_player_games), throughWeek: r.through_week === null ? null : Number(r.through_week),
    }));
    return { builtAt: now.toISOString(), tables, checks, coverage };
  } finally {
    db.closeSync();
  }
}

/** Facts the rest of the system relies on. Each returns ok and a short detail; the build script fails on any false. */
export async function integrityChecks(db: DuckDBConnection) {
  const one = async (sql: string) => Number((await rows<{ n: number }>(db, sql))[0]?.n ?? 0);
  const checks: BuildReport["checks"] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });

  const dupes = await one(`SELECT count(*)::INTEGER AS n FROM (SELECT game_id, gsis_id FROM player_games GROUP BY ALL HAVING count(*) > 1)`);
  add("one row per player per game", dupes === 0, `${dupes} duplicate keys`);
  const dupTeams = await one(`SELECT count(*)::INTEGER AS n FROM (SELECT game_id, team FROM team_games GROUP BY ALL HAVING count(*) > 1)`);
  add("one row per team per game", dupTeams === 0, `${dupTeams} duplicate keys`);
  const missingStats = await one(`SELECT count(*)::INTEGER AS n FROM team_games WHERE final AND NOT has_stats`);
  add("every final team game has team stats", missingStats === 0, `${missingStats} final team games without team stats`);
  const missingPlays = await one(`SELECT count(*)::INTEGER AS n FROM team_games WHERE final AND plays IS NULL`);
  add("every final team game has play-by-play", missingPlays === 0, `${missingPlays} final team games without plays`);
  // Player targets must add up to the team's (both come from the same play-by-play).
  const targetGap = await one(`SELECT coalesce(max(abs(t.targets - p.targets)), 0)::INTEGER AS n FROM team_games t
    JOIN (SELECT game_id, team, sum(targets) targets FROM player_games WHERE final GROUP BY ALL) p USING (game_id, team) WHERE t.final`);
  add("skill-player targets add up to team targets within 3", targetGap <= 3, `largest gap ${targetGap}`);
  const carryGap = await one(`SELECT coalesce(quantile_cont(abs(t.carries - p.carries), 0.99), 0)::INTEGER AS n FROM team_games t
    JOIN (SELECT game_id, team, sum(carries) carries FROM player_games WHERE final GROUP BY ALL) p USING (game_id, team) WHERE t.final`);
  add("skill-player carries add up to team carries (99th percentile gap at most 3)", carryGap <= 3, `99th percentile gap ${carryGap}`);
  const impossible = await one(`SELECT count(*)::INTEGER AS n FROM player_games WHERE receptions > targets OR completions > attempts`);
  add("receptions never exceed targets and completions never exceed attempts", impossible === 0, `${impossible} rows`);
  const unmatched = await one(`SELECT count(*)::INTEGER AS n FROM pstats s WHERE NOT EXISTS (SELECT 1 FROM player_games p WHERE p.season = s.season AND p.week = s.week AND p.team = s.team AND p.gsis_id = s.gsis_id)
    AND s.stat_position IN (${SKILL.map((p) => `'${p}'`).join(", ")})`);
  add("every skill-player stat row is in player_games", unmatched === 0, `${unmatched} rows not matched`);
  const inconsistent = await one(`SELECT count(*)::INTEGER AS n FROM player_games WHERE stats_without_active_roster`);
  const total = await one(`SELECT count(*)::INTEGER AS n FROM player_games WHERE final AND active`);
  add("stat rows whose roster status is not active (recorded, treated as active)", inconsistent <= total * 0.01, `${inconsistent} of ${total} active player games`);
  return checks;
}

export const derivedPath = (dir: string, table: string) => path.join(dir, "derived", `${table}.parquet`);
export const derivedExists = (dir: string) => existsSync(derivedPath(dir, "player_games"));
