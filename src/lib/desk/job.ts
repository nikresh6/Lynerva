import "server-only";
/**
 * One pass of the private desk: read prices, price every contract with the stored forecasts, save what moved,
 * place the paper bets the owner's strategies call for, and settle finished ones. It never places an order.
 * Runs as a scheduled job only. Kalshi data stays in owner-only rows and artifacts and never reaches a model.
 */
import type { Sql } from "postgres";
import { publishArtifact, readArtifact, type ArtifactStore } from "@/lib/compute/artifacts";
import { distribution } from "@/lib/game/discrete";
import { GAME_V2_SOURCES, v2Key } from "@/lib/game/job-v2";
import type { GameWeek } from "@/lib/game/types";
import { SITE_KEYS } from "@/lib/hosting";
import { forecastBlocked, type Personnel } from "@/lib/independent/personnel";
import { personnelFor, readPlayerReport } from "@/lib/independent/player-report";
import { LINEAGE, type WeekForecasts } from "@/lib/independent/publish";
import { fetchDeskMarkets, fetchDeskTickers } from "@/lib/kalshi/desk";
import { capturePolicy, shouldSnapshot, type QuoteMark } from "@/lib/markets/capture";
import { buildBoard, type GameMass } from "./board";
import { gameIndex, settlementOf, toContract, type ScheduledGame } from "./contracts";
import { priceable } from "./eligible";
import { frozenRow } from "./freeze";
import { headline } from "./grade";
import { MIX_KEY, mixWeekKey, type MixSummary, type MixWeek } from "./mix";
import { ensureStarters, listStrategies, placeBet } from "./store";
import { chooseBets, exposureKey } from "./strategy";
import { DESK_KEY, DESK_VERSION, type Contract, type DeskBoard, type DeskStat } from "./types";

const HOUR = 3_600_000;
/** Every quoted contract gets one last frozen row this close to kickoff, so all prices can be scored, not only bets. */
const CLOSE_WINDOW_MS = 10 * 60_000;
const LINEAGE_ALL = [...new Set(["kalshi-markets", ...LINEAGE, ...GAME_V2_SOURCES])];

const FINALS_KEY = "desk:finals";
/**
 * Past final scores, needed to turn a projected score into chances for totals and margins. The seasons are fixed, so they
 * are read from the history files once and kept. The cloud price job has no history files.
 */
export async function finals(store: ArtifactStore): Promise<number[][]> {
  const kept = await readArtifact<number[][]>(store, FINALS_KEY, "owner");
  if (kept) return kept.value;
  const pairs = await readFinals();
  await publishArtifact(store, { key: FINALS_KEY, inputs: { seasons: "2017-2024", n: pairs.length }, lineage: ["nflverse-schedules"], build: async () => pairs });
  return pairs;
}
async function readFinals(): Promise<number[][]> {
  const [{ duck, lit, rows }, { historyDir }, path] = await Promise.all([import("@/lib/history/duck"), import("@/lib/history/acquire"), import("node:path")]);
  const file = lit(path.join(historyDir(), "files", "schedules", "games.parquet"));
  return (await rows<{ h: number; a: number }>(await duck(), `SELECT home_score::INT h, away_score::INT a FROM read_parquet(${file})
    WHERE game_type = 'REG' AND season BETWEEN 2017 AND 2024 AND home_score IS NOT NULL AND away_score IS NOT NULL ORDER BY game_id`)).map((r) => [r.h, r.a]);
}

async function scoreChances(store: ArtifactStore, season: number, week: number): Promise<GameMass[]> {
  const scores = await readArtifact<GameWeek>(store, v2Key(season, week), "owner");
  if (!scores) return [];
  const key = `desk:scores:${season}-${week}`;
  await publishArtifact(store, { key, inputs: scores.value.games.map((g) => [g.gameId, g.homeWin, g.margin, g.total]), lineage: GAME_V2_SOURCES, build: async () => {
    const pairs = await finals(store);
    return scores.value.games.map((g): GameMass => ({
      gameId: g.gameId, homeWin: g.homeWin, homeScore: g.homeScore, awayScore: g.awayScore, generatedAt: g.finalPick?.generatedAt ?? scores.value.generatedAt, model: scores.value.model,
      mass: distribution(pairs, g.total, g.margin, g.homeWin, 3).mass.filter(([, , w]) => w > 1e-6),
    }));
  } });
  return (await readArtifact<GameMass[]>(store, key, "owner"))?.value ?? [];
}

async function playerForecasts(store: ArtifactStore, season: number, week: number): Promise<WeekForecasts | null> {
  const stored = (await readArtifact<WeekForecasts>(store, "intel:board", "owner"))?.value ?? (await readArtifact<WeekForecasts>(store, "independent:week", "owner"))?.value;
  if (!stored || stored.season !== season || stored.week !== week) return null;
  // The collector's report: a file on the Mac, a stored result in the cloud.
  const now = personnelFor((await readPlayerReport()) ?? (await readArtifact<{ at: string; week: number; personnel: Personnel }>(store, SITE_KEYS.players, "owner"))?.value ?? null, stored);
  if (!now) return { ...stored, players: priceable(stored.players, season, week) };
  const playing = priceable(stored.players.filter((p) => !forecastBlocked(now, p, season, week)), season, week);
  return { ...stored, players: playing.map((p) => { const fact = now.current[p.playerId]; return fact ? { ...p, report: fact.report } : p; }) };
}

const listingId = (ticker: string) => `desk_${ticker}`;

/** Saves the current quote of each contract, and a history row when the price moved or enough time passed. */
async function saveQuotes(sql: Sql, contracts: readonly Contract[], now: Date) {
  if (!contracts.length) return 0;
  const listings = contracts.map((c) => ({ id: listingId(c.ticker), platform_market_id: c.ticker, event_title: c.event, market_title: c.title, yes_bid_bps: c.yesBid, yes_ask_bps: c.yesAsk, no_bid_bps: c.noBid, no_ask_bps: c.noAsk }));
  // One JSON value a batch. As separate values, the database described each one back, 270 kB a run.
  for (let i = 0; i < listings.length; i += 500) {
    await sql`INSERT INTO market_listings (id, platform, platform_market_id, event_title, market_title, outcome_label, status, yes_bid_bps, yes_ask_bps, no_bid_bps, no_ask_bps, volume_cents, source_updated_at, fetched_at, updated_at)
      SELECT id, 'kalshi', platform_market_id, event_title, market_title, 'Yes', 'open', yes_bid_bps, yes_ask_bps, no_bid_bps, no_ask_bps, NULL, ${now}, ${now}, ${now}
      FROM jsonb_to_recordset(${sql.json(listings.slice(i, i + 500))}) AS x(id text, platform_market_id text, event_title text, market_title text, yes_bid_bps int, yes_ask_bps int, no_bid_bps int, no_ask_bps int)
      ON CONFLICT (id) DO UPDATE SET status = 'open', yes_bid_bps = EXCLUDED.yes_bid_bps, yes_ask_bps = EXCLUDED.yes_ask_bps,
      no_bid_bps = EXCLUDED.no_bid_bps, no_ask_bps = EXCLUDED.no_ask_bps, source_updated_at = EXCLUDED.source_updated_at, fetched_at = EXCLUDED.fetched_at, updated_at = EXCLUDED.updated_at`;
  }
  // The last saved quote of each contract, as positions and numbers instead of long names.
  const [kept] = await sql<{ quotes: (number | null)[][] | null }[]>`
    SELECT json_agg(json_build_array(l.n - 1, (extract(epoch FROM s.captured_at) * 1000)::bigint, s.yes_bid_bps, s.yes_ask_bps, s.no_bid_bps, s.no_ask_bps)) AS quotes
    FROM unnest(${listings.map((l) => l.id)}::text[]) WITH ORDINALITY AS l(id, n)
    CROSS JOIN LATERAL (SELECT * FROM market_price_snapshots p WHERE p.listing_id = l.id ORDER BY p.captured_at DESC LIMIT 1) s`;
  const last = new Map((kept?.quotes ?? []).map(([n, at, y, ya, no, na]) => [listings[n!]!.id, { capturedAt: new Date(at!), yesBidBps: y!, yesAskBps: ya!, noBidBps: no!, noAskBps: na! } satisfies QuoteMark]));
  const due = contracts.flatMap((c) => {
    const policy = capturePolicy(new Date(c.kickoff), now), id = listingId(c.ticker);
    const quote = { yesBidBps: c.yesBid, yesAskBps: c.yesAsk, noBidBps: c.noBid, noAskBps: c.noAsk };
    if (!policy || !shouldSnapshot(last.get(id), quote, policy.every, now, policy.move)) return [];
    return [{ id: `${id}_${now.getTime()}`, listing_id: id, captured_at: now, yes_bid_bps: c.yesBid, yes_ask_bps: c.yesAsk, no_bid_bps: c.noBid, no_ask_bps: c.noAsk }];
  });
  for (let i = 0; i < due.length; i += 500) await sql`INSERT INTO market_price_snapshots ${sql(due.slice(i, i + 500))} ON CONFLICT DO NOTHING`;
  return due.length;
}

async function placeStrategyBets(sql: Sql, board: DeskBoard, ownerId: string, now: Date) {
  const placed: Record<string, number> = {};
  await ensureStarters(sql, ownerId);
  for (const s of (await listStrategies(sql, ownerId)).filter((x) => x.active)) {
    // Bets from every version of a strategy count, so editing the rules never doubles a position.
    const held = (await sql<{ game_id: string; player_id: string | null; statistic: DeskStat; team: string | null }[]>`
      SELECT f.game_id, f.player_id, f.statistic, f.context->>'team' AS team FROM paper_decisions d JOIN prospective_forecasts f ON f.id = d.forecast_id
      WHERE d.strategy_id = ${s.id} AND d.user_id = ${s.userId} AND d.cutoff_at > now()`)
      .map((h) => ({ gameId: h.game_id, exposure: exposureKey({ gameId: h.game_id, playerId: h.player_id, stat: h.statistic, team: h.team }) }));
    for (const c of chooseBets(board, s.rules, held, now)) {
      const row = frozenRow(c.market, c.rung, { kind: "bet", side: c.side, priceBps: Math.round(c.price * 10_000), pricedAt: board.pricedAt, now, season: board.season, week: board.week });
      if (await placeBet(sql, row, { userId: s.userId, strategyId: s.id, version: s.version, stakeCents: s.rules.stakeCents })) placed[s.name] = (placed[s.name] ?? 0) + 1;
    }
  }
  return placed;
}

/** The closing record: one row for every tightly quoted contract shortly before kickoff, bet or not. */
async function freezeClosing(sql: Sql, board: DeskBoard, now: Date) {
  const soon = board.markets.filter((m) => { const left = Date.parse(m.kickoff) - now.getTime(); return left > 0 && left <= CLOSE_WINDOW_MS; });
  if (!soon.length) return 0;
  const saved = await sql<{ market_key: string; headline_of: string | null }[]>`SELECT market_key, CASE WHEN context->>'headline' = 'true' THEN context->>'market' END AS headline_of FROM prospective_forecasts WHERE model_version = ${DESK_VERSION} AND context->>'kind' = 'close' AND game_id = ANY(${[...new Set(soon.map((m) => m.gameId))]})`;
  const done = new Set(saved.map((r) => r.market_key)), led = new Set(saved.map((r) => r.headline_of));
  // One graded line per market, chosen once. A later pass never swaps it for a better looking one.
  const leads = new Set(soon.flatMap((m) => { const h = led.has(m.id) ? null : headline(m); return h?.rung.best.grade != null ? [h.rung.ticker] : []; }));
  const rows = soon.flatMap((m) => m.rungs.flatMap((r) => r.best && r.yesBid !== null && r.yesAsk !== null && r.yesAsk - r.yesBid <= 1_000 && !done.has(`kalshi:${r.ticker}`)
    ? [frozenRow(m, r, { kind: "close", side: "yes", priceBps: Math.round((r.yesBid + r.yesAsk) / 2), pricedAt: board.pricedAt, now, season: board.season, week: board.week, headline: leads.has(r.ticker) })] : []));
  for (let i = 0; i < rows.length; i += 200) await sql`INSERT INTO prospective_forecasts ${sql(rows.slice(i, i + 200) as never)} ON CONFLICT DO NOTHING`;
  return rows.length;
}

/** Where prices come from. Tests pass their own, so no test ever reads Kalshi. */
export type PriceFeed = { markets: typeof fetchDeskMarkets; tickers: typeof fetchDeskTickers };
const LIVE: PriceFeed = { markets: fetchDeskMarkets, tickers: fetchDeskTickers };

export async function settleDesk(sql: Sql, now: Date, feed: PriceFeed = LIVE) {
  // Three hours after kickoff at the earliest: a full game has not finished sooner.
  const due = (await sql<{ ticker: string }[]>`
    SELECT DISTINCT substr(f.market_key, 8) AS ticker FROM prospective_forecasts f LEFT JOIN market_settlements s ON 'kalshi:' || s.ticker = f.market_key
    WHERE f.model_version = ${DESK_VERSION} AND s.ticker IS NULL AND f.cutoff_at BETWEEN ${new Date(now.getTime() - 21 * 24 * HOUR)} AND ${new Date(now.getTime() - 3 * HOUR)}
    ORDER BY 1 LIMIT 3000`).map((r) => r.ticker);
  if (!due.length) return { settled: 0, waiting: 0 };
  let settled = 0;
  for (const raw of await feed.tickers(due)) {
    const s = settlementOf(raw);
    if (!s) continue;
    settled += (await sql`INSERT INTO market_settlements ${sql({ ticker: raw.ticker, yes_value_bps: s.yesValueBps, result: s.result, settled_at: raw.settlement_ts ? new Date(raw.settlement_ts) : now, source_id: "kalshi-markets" })} ON CONFLICT DO NOTHING RETURNING ticker`).length;
  }
  return { settled, waiting: due.length - settled };
}

export async function runDesk(o: { sql: Sql; store: ArtifactStore; ownerId: string | null; now?: Date; feed?: PriceFeed }) {
  const { sql, store, feed = LIVE } = o, now = o.now ?? new Date();
  const settlement = await settleDesk(sql, now, feed);
  const upcoming = await sql<{ id: string; home_team: string; away_team: string; kickoff_at: Date; season: number; week: number }[]>`
    SELECT id, home_team, away_team, kickoff_at, season, week FROM nfl_games WHERE kickoff_at > ${now} AND kickoff_at < ${new Date(now.getTime() + 8 * 24 * HOUR)} AND week IS NOT NULL AND status <> 'cancelled' ORDER BY kickoff_at`;
  const first = upcoming[0];
  if (!first) return { settlement, board: "no games soon" };
  const { season, week } = first;
  const games: ScheduledGame[] = upcoming.filter((g) => g.season === season && g.week === week).map((g) => ({ id: g.id, home: g.home_team, away: g.away_team, kickoff: new Date(g.kickoff_at) }));

  const { markets: raw, gaps } = await feed.markets();
  if (!raw.length) throw new Error(`Kalshi returned no NFL markets (${gaps.length} series failed).`);
  const index = gameIndex(games), contracts: Contract[] = [], skipped: Record<string, number> = {};
  for (const m of raw) {
    const r = toContract(m, index);
    if ("contract" in r) contracts.push(r.contract); else skipped[r.skip] = (skipped[r.skip] ?? 0) + 1;
  }
  const [players, scores] = await Promise.all([playerForecasts(store, season, week), scoreChances(store, season, week)]);
  const [said, learned] = await Promise.all([readArtifact<MixWeek>(store, mixWeekKey(season, week), "owner"), readArtifact<MixSummary>(store, MIX_KEY, "owner")]);
  const mix = said && learned ? { week: said.value, summary: learned.value } : null;
  const board = buildBoard({ contracts, players, games: scores, season, week, now, gaps, skipped, mix });
  const snapshots = await saveQuotes(sql, contracts, now);
  await publishArtifact(store, { key: DESK_KEY, inputs: { pricedAt: board.pricedAt }, lineage: mix ? [...new Set([...LINEAGE_ALL, ...learned!.lineage])] : LINEAGE_ALL, build: async () => board, now });
  const closing = await freezeClosing(sql, board, now);
  const bets = o.ownerId ? await placeStrategyBets(sql, board, o.ownerId, now) : "no owner account is set";
  return { settlement, season, week, listed: raw.length, contracts: contracts.length, priced: board.markets.reduce((a, m) => a + m.rungs.length, 0), playerForecasts: board.playerForecasts, mixed: board.markets.filter((m) => m.mix).length, snapshots, closing, bets, gaps, unmatched: board.unmatched };
}
