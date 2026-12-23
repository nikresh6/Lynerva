/**
 * How each version of the player model did against the one it replaced, from forecasts saved before kickoff. Only the
 * same player, game and statistic is compared, and only when both were saved within a day and a half of each other, so
 * neither had newer injury news. Computed by the grading job and stored with the results ledger, never by a page.
 */
import type { Sql } from "postgres";
import type { Counting } from "@/lib/independent/types";
import { clusteredBootstrapMean } from "@/lib/research/context";
import { PLAYER_VERSIONS, type VersionCell, type VersionPair, type VersionRecord } from "./versions-list";

export type { VersionRecord } from "./versions-list";

export const SAME_NEWS_MS = 36 * 3_600_000;
/** Fewer than this many shared player-games is not shown. */
export const MIN_PAIRS = 30;

export type GradedRow = { version: string; key: string; game: string; week: number; stat: Counting; mean: number; actual: number; at: number };
const round = (v: number) => Math.round(v * 1e4) / 1e4;

export function comparePairs(rows: readonly GradedRow[]): VersionPair[] {
  const by = new Map<string, Map<string, GradedRow>>();
  // The first forecast a version saved for a player is the one that counts, whatever it said later.
  for (const r of rows) { const m = by.get(r.version) ?? new Map<string, GradedRow>(), had = m.get(r.key); if (!had || r.at < had.at) m.set(r.key, r); by.set(r.version, m); }
  const out: VersionPair[] = [];
  PLAYER_VERSIONS.forEach((newer, i) => {
    const b = by.get(newer.id);
    if (!b) return;
    // The nearest earlier version with enough of the same forecasts.
    for (const older of PLAYER_VERSIONS.slice(0, i).reverse()) {
      const a = by.get(older.id), shared = a ? [...b.values()].flatMap((n) => { const o = a.get(n.key); return o && Math.abs(o.at - n.at) <= SAME_NEWS_MS ? [{ n, o }] : []; }) : [];
      const stats = [...new Set(shared.map((p) => p.n.stat))].flatMap((stat): VersionCell[] => {
        const list = shared.filter((p) => p.n.stat === stat), games = new Set(list.map((p) => p.n.game)).size;
        if (list.length < MIN_PAIRS) return [];
        const miss = (r: GradedRow) => Math.abs(r.mean - r.actual), avg = (f: (p: (typeof list)[number]) => number) => list.reduce((s, p) => s + f(p), 0) / list.length;
        const range = clusteredBootstrapMean(list.map((p) => miss(p.n) - miss(p.o)), list.map((p) => p.n.game));
        return range ? [{ stat, n: list.length, games, miss: [round(avg((p) => miss(p.o))), round(avg((p) => miss(p.n)))], change: [round(avg((p) => miss(p.n) - miss(p.o))), round(range[0]), round(range[1])] }] : [];
      });
      if (!stats.length) continue;
      out.push({ newer: newer.id, older: older.id, weeks: [...new Set(shared.map((p) => p.n.week))].sort((x, y) => x - y), stats });
      break;
    }
  });
  return out.reverse();
}

export async function versionRecord(sql: Sql, season: number): Promise<VersionRecord> {
  const ids = PLAYER_VERSIONS.map((v) => v.id as string);
  const rows = await sql<{ version: string; key: string; game: string; week: number; stat: Counting; mean: number; actual: number; at: Date }[]>`
    SELECT DISTINCT ON (f.market_key, f.model_version) f.model_version AS version, f.market_key AS key, f.game_id AS game, (f.context->>'week')::int AS week, f.statistic AS stat, f.expected_value AS mean, o.actual_value AS actual, f.generated_at AS at
    FROM prospective_forecasts f JOIN prospective_outcomes o ON o.market_key = f.market_key AND o.status = 'final'
    WHERE f.category = 'prospective' AND f.model_version = ANY(${ids}) AND f.context->>'season' = ${String(season)} AND f.expected_value IS NOT NULL AND f.generated_at < f.cutoff_at AND o.actual_value IS NOT NULL
    ORDER BY f.market_key, f.model_version, f.generated_at, o.observed_at DESC`;
  const waiting = await sql<{ week: number; version: string; n: number }[]>`
    SELECT (f.context->>'week')::int AS week, f.model_version AS version, count(DISTINCT f.market_key)::int AS n FROM prospective_forecasts f
    WHERE f.category = 'prospective' AND f.model_version = ANY(${ids}) AND f.context->>'season' = ${String(season)} AND NOT EXISTS (SELECT 1 FROM prospective_outcomes o WHERE o.market_key = f.market_key)
      AND f.cutoff_at > now() - interval '2 days' GROUP BY 1, 2`;
  const week = waiting.length ? Math.min(...waiting.map((w) => w.week)) : null, next = waiting.filter((w) => w.week === week);
  return { pairs: comparePairs(rows.map((r) => ({ ...r, at: new Date(r.at).getTime() }))),
    waiting: week !== null && next.length > 1 ? { week, versions: ids.filter((v) => next.some((n) => n.version === v)), forecasts: next.reduce((s, n) => s + n.n, 0) } : null };
}
