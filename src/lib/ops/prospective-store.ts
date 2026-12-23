/**
 * Database side of prospective research: write frozen forecasts (never update) and settle them from
 * stored nflverse results. Corrections become new outcome rows that point at the row they replace.
 */
import { createHash } from "node:crypto";
import type { Sql } from "postgres";
import type { FrozenRow } from "@/lib/research/prospective";
import { insertFrozen } from "./frozen";
import { SUPPORTED_STATISTICS, classifyOutcome } from "./settlement";

/** Inserts frozen rows; a retry with the same model, market and inputs is a no-op. Returns rows written. */
export const writeFrozenForecasts = (sql: Sql, rows: FrozenRow[]): Promise<number> => insertFrozen(sql, rows);

const COLUMN: Record<string, string> = Object.fromEntries(
  SUPPORTED_STATISTICS.map((stat) => [stat, stat.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)]),
);

const outcomeId = (parts: unknown[]) => `po_${createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32)}`;

export async function settleProspective(sql: Sql, now: Date) {
  const pending = await sql<{ market_key: string; game_id: string; player_id: string | null; statistic: string; cutoff_at: Date }[]>`
    SELECT market_key, game_id, player_id, statistic, min(cutoff_at) AS cutoff_at
    FROM prospective_forecasts f
    WHERE cutoff_at < ${now}
      -- Private desk rows settle from the venue itself (src/lib/desk/job.ts).
      AND model_version <> 'market-desk-v1'
      AND NOT EXISTS (SELECT 1 FROM prospective_outcomes o WHERE o.market_key = f.market_key AND o.status IN ('final', 'cancelled', 'unsupported'))
    GROUP BY market_key, game_id, player_id, statistic`;
  const counts = { final: 0, postponed: 0, cancelled: 0, missing: 0, unsupported: 0, unchanged: 0, pending: 0 };

  for (const f of pending) {
    const [game] = await sql<{ id: string; kickoff_at: Date; status: string; home_team: string; away_team: string }[]>`
      SELECT id, kickoff_at, status, home_team, away_team FROM nfl_games WHERE id = ${f.game_id}`;
    const column = COLUMN[f.statistic];
    const [stat] = column && f.player_id
      ? await sql<{ team: string; value: number | null }[]>`SELECT team, ${sql(column)} AS value FROM player_game_stats WHERE player_id = ${f.player_id} AND game_id = ${f.game_id}`
      : [];
    const [player] = f.player_id ? await sql<{ team: string | null }[]>`SELECT team FROM nfl_players WHERE id = ${f.player_id}` : [];
    const playerTeam = stat?.team ?? player?.team ?? "";
    const result = classifyOutcome(
      { gameId: f.game_id, kickoffAt: f.cutoff_at, statistic: f.statistic, playerTeam },
      game ? { id: game.id, kickoffAt: game.kickoff_at, status: game.status, homeTeam: game.home_team, awayTeam: game.away_team } : null,
      stat ?? null,
      now,
    );
    if (!result) {
      counts.pending += 1;
      continue;
    }
    const [latest] = await sql<{ id: string; status: string; actual_value: number | null }[]>`
      SELECT id, status, actual_value FROM prospective_outcomes WHERE market_key = ${f.market_key} ORDER BY recorded_at DESC LIMIT 1`;
    if (latest && latest.status === result.status && latest.actual_value === result.value) {
      counts.unchanged += 1;
      continue;
    }
    const sourceId = result.status === "final" || result.status === "missing" ? "nflverse-player-stats" : "nflverse-schedules";
    await sql`INSERT INTO prospective_outcomes ${sql({
      id: outcomeId([f.market_key, result.status, result.value, latest?.id ?? null]),
      market_key: f.market_key,
      game_id: f.game_id,
      player_id: f.player_id,
      statistic: f.statistic,
      status: result.status,
      actual_value: result.value,
      source_id: sourceId,
      observed_at: now,
      supersedes_id: latest?.id ?? null,
    })} ON CONFLICT DO NOTHING`;
    counts[result.status] += 1;
  }
  return counts;
}
