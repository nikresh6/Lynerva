/**
 * Writes frozen forecasts and their results. Both tables refuse edits, so a repeat is a no-op.
 * One set goes in as one transaction: a run that is cut off leaves none of it, and the next run writes all of it.
 */
import type { Sql } from "postgres";
import type { FrozenRow } from "@/lib/research/prospective";

const BATCH = 500;
/** The database refuses a forecast saved at or after kickoff. A game about to start is left out, so it cannot fail the rest. */
const TOO_CLOSE_MS = 60_000;

/** Returns how many rows were new. */
export async function insertFrozen(sql: Sql, rows: readonly FrozenRow[]): Promise<number> {
  const open = rows.filter((r) => r.category !== "prospective" || new Date(r.cutoff_at).getTime() > Date.now() + TOO_CLOSE_MS);
  if (!open.length) return 0;
  // Rows already saved are not sent again. Their ids are hashes of the inputs.
  const saved = new Set((await sql<{ id: string }[]>`SELECT id FROM prospective_forecasts WHERE id = ANY(${open.map((r) => r.id)})`).map((r) => r.id));
  const fresh = open.filter((r) => !saved.has(r.id));
  if (!fresh.length) return 0;
  return sql.begin(async (tx) => {
    let written = 0;
    for (let i = 0; i < fresh.length; i += BATCH) {
      written += (await tx`INSERT INTO prospective_forecasts ${tx(fresh.slice(i, i + BATCH) as never)} ON CONFLICT DO NOTHING RETURNING id`).length;
    }
    return written;
  });
}

export type OutcomeRow = { id: string; market_key: string; game_id: string; player_id: string | null; statistic: string; status: string; actual_value: number | null; source_id: string; observed_at: Date };

export async function insertOutcomes(sql: Sql, rows: readonly OutcomeRow[]): Promise<number> {
  let written = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    written += (await sql`INSERT INTO prospective_outcomes ${sql(rows.slice(i, i + BATCH) as never)} ON CONFLICT DO NOTHING RETURNING id`).length;
  }
  return written;
}
