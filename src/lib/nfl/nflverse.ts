import "server-only";
import { easternKickoff } from "./schedule";
import { refreshDailyContext } from "./context-daily";
import { refreshContextLearning } from "@/lib/model/context-research";
import { withJobTelemetry } from "@/lib/operations/job-telemetry";
import { trackedFetch } from "@/lib/operations/metrics";

import { getDb } from "@/db";
import { sql } from "drizzle-orm";
import { acquireJobLease } from "@/lib/background/job-lease";
import { nflGames, nflPlayers, playerGameStats } from "@/db/schema";


type CsvRow = Record<string, string>;

function parseCsvLine(line: string) {
  const values: string[] = [];
  let value = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        value += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === "," && !quoted) {
      values.push(value);
      value = "";
    } else {
      value += character;
    }
  }
  values.push(value);
  return values;
}

function parseCsv(text: string) {
  const lines = text.replaceAll("\r\n", "\n").split("\n").filter(Boolean);
  const headers = parseCsvLine(lines[0] ?? "");
  return lines.slice(1).map((line): CsvRow => {
    const values = parseCsvLine(line);
    return Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""]));
  });
}

function numberOrNull(value: string | undefined) {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function fetchCsv(url: string) {
  const response = await trackedFetch(url, {
    headers: { "User-Agent": "Lynerva/1.0 historical-ingestion" },
    signal: AbortSignal.timeout(45_000),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`nflverse returned ${response.status} for ${url}`);
  return parseCsv(await response.text());
}

function kickoff(row: CsvRow) {
  return easternKickoff(row.gameday, row.gametime || "13:00");
}

export async function ingestNflverseSeason(season: number) {
  if (season < 1999 || season > new Date().getUTCFullYear() + 1) {
    throw new Error("Invalid NFL season");
  }
  const [games, stats] = await Promise.all([
    fetchCsv("https://raw.githubusercontent.com/nflverse/nfldata/master/data/games.csv"),
    fetchCsv(
      `https://github.com/nflverse/nflverse-data/releases/download/stats_player/stats_player_week_${season}.csv`,
    ),
  ]);
  const db = getDb();
  const gameRows: (typeof nflGames.$inferInsert)[] = [];
  const playerRows = new Map<string, typeof nflPlayers.$inferInsert>();
  const statRows = new Map<string, typeof playerGameStats.$inferInsert>();
  const seasonGames = games.filter((row) => Number(row.season) === season);
  const validGameIds = new Set<string>();
  const eligibleHistoryGameIds = new Set<string>();
  const gameByTeamWeek = new Map<string, string>();
  let gamesStored = 0;
  let playersStored = 0;
  let statsStored = 0;
  const storedHistoryGamesByPlayer = new Map<
    string,
    { name: string; gameIds: Set<string> }
  >();

  for (const row of seasonGames) {
    const startsAt = kickoff(row);
    if (!row.game_id || !startsAt || !row.home_team || !row.away_team) continue;
    validGameIds.add(row.game_id);
    if ((row.game_type || "REG") === "REG" && Boolean(row.result)) {
      eligibleHistoryGameIds.add(row.game_id);
    }
    gameByTeamWeek.set(
      `${row.week}:${row.home_team}:${row.away_team}`,
      row.game_id,
    );
    gameByTeamWeek.set(
      `${row.week}:${row.away_team}:${row.home_team}`,
      row.game_id,
    );
    gameRows.push({
        id: row.game_id,
        season,
        week: numberOrNull(row.week),
        seasonType: row.game_type || "REG",
        kickoffAt: startsAt,
        homeTeam: row.home_team,
        awayTeam: row.away_team,
        homeScore: numberOrNull(row.home_score),
        awayScore: numberOrNull(row.away_score),
        status: row.result ? "final" : "scheduled",
        stadium: row.stadium || null,
        roof: row.roof || null,
        surface: row.surface || null,
        venueLocation: row.location || null,
        homeCoach: row.home_coach || null, awayCoach: row.away_coach || null,
        observedTemperatureF: row.result ? numberOrNull(row.temp) : null,
        observedWindMph: row.result ? numberOrNull(row.wind) : null,
      });
    gamesStored += 1;
  }

  for (const row of stats) {
      const playerId = row.player_id;
      const team = row.recent_team || row.team;
      const gameId =
        row.game_id ||
        gameByTeamWeek.get(`${row.week}:${team}:${row.opponent_team}`) ||
        "";
      const name = row.player_display_name || row.player_name;
      if (!playerId || !gameId || !name || !team || !validGameIds.has(gameId) || !eligibleHistoryGameIds.has(gameId)) continue;
      playerRows.set(playerId, {
          id: playerId,
          gsisId: playerId,
          fullName: name,
          position: row.position || null,
          team,
          active: true,
        });
      playersStored += 1;
      statRows.set(`${playerId}:${gameId}`, {
          playerId,
          gameId,
          team,
          opponent: row.opponent_team || "UNK",
          passingYards: numberOrNull(row.passing_yards),
          passingAttempts: numberOrNull(row.attempts),
          passingTouchdowns: numberOrNull(row.passing_tds),
          passingInterceptions: numberOrNull(row.interceptions),
          rushingYards: numberOrNull(row.rushing_yards),
          rushingAttempts: numberOrNull(row.carries),
          rushingTouchdowns: numberOrNull(row.rushing_tds),
          receivingYards: numberOrNull(row.receiving_yards),
          targets: numberOrNull(row.targets),
          receptions: numberOrNull(row.receptions),
          receivingTouchdowns: numberOrNull(row.receiving_tds),
          fantasyPoints: numberOrNull(row.fantasy_points),
        });
      statsStored += 1;
      if (eligibleHistoryGameIds.has(gameId)) {
        const stored = storedHistoryGamesByPlayer.get(playerId) ?? {
          name,
          gameIds: new Set<string>(),
        };
        stored.name = name;
        stored.gameIds.add(gameId);
        storedHistoryGamesByPlayer.set(playerId, stored);
      }
  }

  // A season has thousands of player rows. Bulk upserts avoid thousands of
  // sequential network round trips and leave already-settled data intact.
  for (let i = 0; i < gameRows.length; i += 100) {
    await db.insert(nflGames).values(gameRows.slice(i, i + 100)).onConflictDoUpdate({
      target: nflGames.id,
      set: { homeScore: sql.raw("excluded.home_score"),
        awayScore: sql.raw("excluded.away_score"),
        status: sql.raw("excluded.status"),
        kickoffAt: sql.raw("excluded.kickoff_at"), stadium: sql.raw("excluded.stadium"), roof: sql.raw("excluded.roof"), surface: sql.raw("excluded.surface"), venueLocation: sql.raw("excluded.venue_location"), homeCoach: sql.raw("excluded.home_coach"), awayCoach: sql.raw("excluded.away_coach"), observedTemperatureF: sql.raw("excluded.observed_temperature_f"), observedWindMph: sql.raw("excluded.observed_wind_mph"), updatedAt: new Date() },
    });
  }
  const players = [...playerRows.values()];
  for (let i = 0; i < players.length; i += 100) {
    await db.insert(nflPlayers).values(players.slice(i, i + 100)).onConflictDoUpdate({
      target: nflPlayers.id,
      set: { fullName: sql.raw("excluded.full_name"),
        position: sql.raw("excluded.position"),
        team: sql.raw("excluded.team") },
    });
  }
  const gameStats = [...statRows.values()];
  for (let i = 0; i < gameStats.length; i += 100) {
    await db.insert(playerGameStats).values(gameStats.slice(i, i + 100)).onConflictDoUpdate({
      target: [playerGameStats.playerId, playerGameStats.gameId],
      set: { passingYards: sql.raw("excluded.passing_yards"),
        passingAttempts: sql.raw("excluded.passing_attempts"),
        passingTouchdowns: sql.raw("excluded.passing_touchdowns"),
        passingInterceptions: sql.raw("excluded.passing_interceptions"),
        rushingYards: sql.raw("excluded.rushing_yards"),
        rushingAttempts: sql.raw("excluded.rushing_attempts"),
        rushingTouchdowns: sql.raw("excluded.rushing_touchdowns"),
        receivingYards: sql.raw("excluded.receiving_yards"),
        targets: sql.raw("excluded.targets"),
        receptions: sql.raw("excluded.receptions"),
        receivingTouchdowns: sql.raw("excluded.receiving_touchdowns"),
        fantasyPoints: sql.raw("excluded.fantasy_points") },
    });
  }

  const storedPlayerGameCounts = [...storedHistoryGamesByPlayer.values()]
    .map((player) => ({
      player: player.name,
      games: player.gameIds.size,
    }))
    .toSorted(
      (first, second) =>
        first.games - second.games || first.player.localeCompare(second.player),
    );
  const playerHistoryCoverage = {
    players: storedPlayerGameCounts.length,
    oneGame: storedPlayerGameCounts.filter((row) => row.games === 1).length,
    twoGames: storedPlayerGameCounts.filter((row) => row.games === 2).length,
    threeGames: storedPlayerGameCounts.filter((row) => row.games === 3).length,
    fourPlusGames: storedPlayerGameCounts.filter((row) => row.games >= 4).length,
    minGames: storedPlayerGameCounts.at(0)?.games ?? 0,
    maxGames: storedPlayerGameCounts.at(-1)?.games ?? 0,
    belowFourExamples: storedPlayerGameCounts
      .filter((row) => row.games < 4)
      .slice(0, 12),
    fourPlusExamples: storedPlayerGameCounts
      .filter((row) => row.games >= 4)
      .slice(-12),
  };

  const learning = { skipped: true, reason: "History import is isolated from source learning" };
  return {
    season,
    gamesStored,
    playersStored,
    statsStored,
    playerHistoryCoverage,
    learning,
  };
}

export async function refreshNflHistoryIfDue(season: number) {
  const lease = await acquireJobLease(`nflverse:${season}`, 24 * 60 * 60);
  if (!lease) return { skipped: true };
  try {
    return await withJobTelemetry("nflverse-ingest", async () => {
      const result=await ingestNflverseSeason(season);
      const context=await refreshDailyContext(season).catch(()=>({status:"unavailable"}));
      await refreshContextLearning().catch(()=>undefined);
      return {...result,context};
    });
  } catch (error) {
    // Preserve the daily attempt cap even after provider failure.
    throw error;
  }
}

export function currentNflSeason() {
  const now = new Date();
  return now.getUTCMonth() < 6 ? now.getUTCFullYear() - 1 : now.getUTCFullYear();
}
