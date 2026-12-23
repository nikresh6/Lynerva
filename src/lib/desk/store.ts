/** Database side of the private desk. Bets and frozen rows are inserted once; the database refuses any edit. */
import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import type { Resale } from "./record";
import { sellNow, settleBet } from "./value";
import type { DeskRow } from "./freeze";
import { DESK_VERSION } from "./types";
import { rulesSchema, STARTERS, type Rules } from "./strategy";

export const MANUAL = "manual";
export type StoredStrategy = { id: string; version: number; userId: string; name: string; rules: Rules; active: boolean; createdAt: string };

type StrategyRow = { id: string; version: number; user_id: string; name: string; rules: unknown; active: boolean; created_at: Date };
const toStrategy = (r: StrategyRow): StoredStrategy[] => {
  const rules = rulesSchema.safeParse(r.rules);
  return rules.success ? [{ id: r.id, version: r.version, userId: r.user_id, name: r.name, rules: rules.data, active: r.active, createdAt: new Date(r.created_at).toISOString() }] : [];
};

/** The newest version of each strategy. */
export async function listStrategies(sql: Sql, userId?: string): Promise<StoredStrategy[]> {
  const rows = await sql<StrategyRow[]>`
    SELECT * FROM (SELECT DISTINCT ON (id) * FROM paper_strategies WHERE ${userId ? sql`user_id = ${userId}` : sql`true`} ORDER BY id, version DESC) s ORDER BY created_at, id`;
  return rows.flatMap(toStrategy);
}

/** First visit only: gives the account its starting strategies, switched on. */
export async function ensureStarters(sql: Sql, userId: string) {
  const [{ n } = { n: 0 }] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM paper_strategies WHERE user_id = ${userId}`;
  if (n) return 0;
  for (const s of STARTERS) {
    await sql`INSERT INTO paper_strategies ${sql({ id: `${s.slug}-${userId.slice(0, 8)}`, version: 1, user_id: userId, name: s.name, rules: s.rules as never, active: true })} ON CONFLICT DO NOTHING`;
  }
  return STARTERS.length;
}

/** Saving never edits: it writes the next version and switches the old one off. */
export async function saveStrategy(sql: Sql, userId: string, input: { id: string | null; name: string; rules: Rules }) {
  return sql.begin(async (tx) => {
    const id = input.id ?? `st_${randomUUID().slice(0, 12)}`;
    const [last] = await tx<{ version: number; user_id: string }[]>`SELECT version, user_id FROM paper_strategies WHERE id = ${id} ORDER BY version DESC LIMIT 1 FOR UPDATE`;
    if (input.id && last?.user_id !== userId) return null;
    await tx`UPDATE paper_strategies SET active = false WHERE id = ${id} AND active`;
    const version = (last?.version ?? 0) + 1;
    await tx`INSERT INTO paper_strategies ${tx({ id, version, user_id: userId, name: input.name, rules: input.rules as never, active: true })}`;
    return { id, version };
  });
}

export async function switchStrategy(sql: Sql, userId: string, id: string, active: boolean) {
  const rows = await sql`UPDATE paper_strategies SET active = ${active} WHERE id = ${id} AND user_id = ${userId}
    AND version = (SELECT max(version) FROM paper_strategies WHERE id = ${id}) RETURNING id`;
  return rows.length === 1;
}

/** Writes the frozen row and the bet together. Returns false when this exact bet already exists. */
export async function placeBet(sql: Sql, row: DeskRow, bet: { userId: string; strategyId: string; version: number; stakeCents: number }) {
  const money = settleBet({ priceBps: row.market_price_bps, stakeCents: bet.stakeCents, side: row.context.side, yesValueBps: null });
  if (!money) return false;
  return sql.begin(async (tx) => {
    await tx`INSERT INTO prospective_forecasts ${tx(row as never)} ON CONFLICT DO NOTHING`;
    const added = await tx`INSERT INTO paper_decisions ${tx({
      id: `pd_${randomUUID()}`, user_id: bet.userId, strategy_id: bet.strategyId, strategy_version: bet.version, forecast_id: row.id, category: "prospective",
      side: row.context.side, price_bps: row.market_price_bps, fee_cents: money.feeCents, stake_cents: bet.stakeCents, cutoff_at: row.cutoff_at,
    })} ON CONFLICT DO NOTHING RETURNING id`;
    return added.length === 1;
  });
}

export type Bet = {
  id: string; strategyId: string; version: number; side: "yes" | "no"; priceBps: number; stakeCents: number; placedAt: string;
  ticker: string; stat: string; line: number | null; name: string; team: string | null; home: string; away: string; playerId: string | null; gameId: string;
  kickoff: string; season: number; week: number;
  /** Frozen with the bet. Null when the line was not gradable. */
  grade: number | null;
  /** Huddlemark's chance for the side that was bet. */
  chance: number; mean: number | null; model: string;
  /** Last pregame asking price for the same side, once the game has kicked off. */
  closeBps: number | null;
  yesValueBps: number | null; settledAt: string | null;
  contracts: number; spentCents: number; feeCents: number; netCents: number | null;
};

export async function listBets(sql: Sql, userId: string): Promise<Bet[]> {
  type Row = { id: string; strategy_id: string; strategy_version: number; side: "yes" | "no"; price_bps: number; stake_cents: number; decided_at: Date; market_key: string; statistic: string; threshold: number | null;
    context: Record<string, string | number | null>; player_id: string | null; game_id: string; cutoff_at: Date; probability_bps: number; expected_value: number | null; parameter_version: string; yes_value_bps: number | null; settled_at: Date | null; close_bps: number | null };
  const rows = await sql<Row[]>`
    SELECT d.id, d.strategy_id, d.strategy_version, d.side, d.price_bps, d.stake_cents, d.decided_at, f.market_key, f.statistic, f.threshold, f.context, f.player_id, f.game_id, f.cutoff_at,
      f.probability_bps, f.expected_value, f.parameter_version, s.yes_value_bps, s.settled_at, c.close_bps
    FROM paper_decisions d JOIN prospective_forecasts f ON f.id = d.forecast_id
    LEFT JOIN market_settlements s ON 'kalshi:' || s.ticker = f.market_key
    LEFT JOIN LATERAL (
      SELECT CASE WHEN d.side = 'yes' THEN p.yes_ask_bps ELSE p.no_ask_bps END AS close_bps FROM market_price_snapshots p
      WHERE p.listing_id = 'desk_' || substr(f.market_key, 8) AND p.captured_at < f.cutoff_at AND f.cutoff_at <= now() ORDER BY p.captured_at DESC LIMIT 1) c ON true
    WHERE d.user_id = ${userId} AND d.category = 'prospective' ORDER BY d.decided_at DESC, d.id`;
  return rows.flatMap((r) => {
    const money = settleBet({ priceBps: r.price_bps, stakeCents: r.stake_cents, side: r.side, yesValueBps: r.yes_value_bps });
    if (!money) return [];
    const c = r.context, yes = r.probability_bps / 10_000;
    return [{
      id: r.id, strategyId: r.strategy_id, version: r.strategy_version, side: r.side, priceBps: r.price_bps, stakeCents: r.stake_cents, placedAt: new Date(r.decided_at).toISOString(),
      ticker: r.market_key.slice(7), stat: r.statistic, line: r.threshold, name: String(c.name ?? ""), team: c.team === null ? null : String(c.team), home: String(c.home), away: String(c.away), playerId: r.player_id, gameId: r.game_id,
      kickoff: new Date(r.cutoff_at).toISOString(), season: Number(c.season), week: Number(c.week), grade: c.gradedSide === r.side && c.grade !== null && c.grade !== undefined ? Number(c.grade) : null, chance: r.side === "yes" ? yes : 1 - yes, mean: r.expected_value, model: r.parameter_version,
      closeBps: r.close_bps, yesValueBps: r.yes_value_bps, settledAt: r.settled_at ? new Date(r.settled_at).toISOString() : null,
      contracts: money.contracts, spentCents: money.spentCents, feeCents: money.feeCents, netCents: money.netCents,
    }];
  });
}

/** What each open bet would fetch at the last selling price saved before kickoff. */
export async function listResale(sql: Sql, bets: readonly Bet[]): Promise<Resale> {
  const open = new Map(bets.filter((b) => b.netCents === null).map((b) => [b.id, b]));
  if (!open.size) return {};
  const rows = await sql<{ id: string; bid: number }[]>`
    SELECT DISTINCT ON (d.id) d.id, CASE WHEN d.side = 'yes' THEN p.yes_bid_bps ELSE p.no_bid_bps END AS bid
    FROM paper_decisions d JOIN prospective_forecasts f ON f.id = d.forecast_id
    JOIN market_price_snapshots p ON p.listing_id = 'desk_' || substr(f.market_key, 8) AND p.captured_at < f.cutoff_at
    WHERE d.id = ANY(${[...open.keys()]}) AND CASE WHEN d.side = 'yes' THEN p.yes_bid_bps ELSE p.no_bid_bps END IS NOT NULL ORDER BY d.id, p.captured_at DESC`;
  return Object.fromEntries(rows.map((r) => { const b = open.get(r.id)!; return [r.id, sellNow(b.contracts, r.bid, b.spentCents)]; }));
}

/** What a graded line would have returned, on a flat paper stake at its asking price. */
export const GRADED_STAKE_CENTS = 1_000;

/**
 * Every graded market, bet on or not: the one line per market frozen shortly before kickoff, with its result.
 * Shaped like a bet so the same record maths applies.
 */
export async function listGraded(sql: Sql): Promise<(Bet & { grade: number })[]> {
  type Row = { id: string; market_key: string; statistic: string; threshold: number | null; context: Record<string, string | number | null>; player_id: string | null; game_id: string; cutoff_at: Date; generated_at: Date; probability_bps: number; expected_value: number | null; parameter_version: string; yes_value_bps: number | null; settled_at: Date | null };
  const rows = await sql<Row[]>`
    SELECT f.id, f.market_key, f.statistic, f.threshold, f.context, f.player_id, f.game_id, f.cutoff_at, f.generated_at, f.probability_bps, f.expected_value, f.parameter_version, s.yes_value_bps, s.settled_at
    FROM prospective_forecasts f LEFT JOIN market_settlements s ON 'kalshi:' || s.ticker = f.market_key
    WHERE f.model_version = ${DESK_VERSION} AND f.context->>'kind' = 'close' AND f.context->>'headline' = 'true' AND f.cutoff_at <= now() ORDER BY f.cutoff_at DESC, f.id`;
  return rows.flatMap((r) => {
    const c = r.context, side = c.gradedSide === "no" ? "no" as const : "yes" as const, priceBps = Number(c.gradedPriceBps), yes = r.probability_bps / 10_000;
    const money = settleBet({ priceBps, stakeCents: GRADED_STAKE_CENTS, side, yesValueBps: r.yes_value_bps });
    if (!money || c.grade === null || c.grade === undefined) return [];
    return [{
      id: r.id, strategyId: "graded", version: 1, side, priceBps, stakeCents: GRADED_STAKE_CENTS, placedAt: new Date(r.generated_at).toISOString(), grade: Number(c.grade),
      ticker: r.market_key.slice(7), stat: r.statistic, line: r.threshold, name: String(c.name ?? ""), team: c.team === null ? null : String(c.team), home: String(c.home), away: String(c.away), playerId: r.player_id, gameId: r.game_id,
      kickoff: new Date(r.cutoff_at).toISOString(), season: Number(c.season), week: Number(c.week), chance: side === "yes" ? yes : 1 - yes, mean: r.expected_value, model: r.parameter_version,
      closeBps: null, yesValueBps: r.yes_value_bps, settledAt: r.settled_at ? new Date(r.settled_at).toISOString() : null, ...money,
    }];
  });
}
