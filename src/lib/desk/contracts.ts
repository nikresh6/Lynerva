/** Kalshi's listing turned into a contract we can price. Structured fields only: nothing is guessed from prose. */
import { z } from "zod";
import type { Contract, DeskStat } from "./types";

const money = z.union([z.string(), z.number()]).nullish();
export const rawMarketSchema = z.object({
  ticker: z.string(),
  event_ticker: z.string().default(""),
  title: z.string().default(""),
  yes_sub_title: z.string().default(""),
  status: z.string().default(""),
  result: z.string().nullish(),
  settlement_value_dollars: money,
  settlement_ts: z.string().nullish(),
  strike_type: z.string().nullish(),
  floor_strike: z.number().nullish(),
  volume_fp: money,
  yes_bid_dollars: money, yes_ask_dollars: money, no_bid_dollars: money, no_ask_dollars: money,
  yes_bid_size_fp: money, yes_ask_size_fp: money,
});
export type RawMarket = z.infer<typeof rawMarketSchema>;

export const SERIES: Record<string, DeskStat> = {
  KXNFLGAME: "winner", KXNFLSPREAD: "spread", KXNFLTOTAL: "total", KXNFLTEAMTOTAL: "teamTotal",
  KXNFLPASSYDS: "passingYards", KXNFLPASSTDS: "passingTds", KXNFLPASSINT: "interceptions",
  KXNFLRSHYDS: "rushingYards", KXNFLRECYDS: "receivingYards", KXNFLREC: "receptions", KXNFLTD: "anyTd",
};

/** Kalshi's team codes that differ from nflverse's. */
const TEAM: Record<string, string> = { LAR: "LA", JAC: "JAX", WSH: "WAS", ARZ: "ARI", BLT: "BAL", CLV: "CLE", HST: "HOU" };
const CODES = new Set("ARI ATL BAL BUF CAR CHI CIN CLE DAL DEN DET GB HOU IND JAX KC LA LAC LV MIA MIN NE NO NYG NYJ PHI PIT SEA SF TB TEN WAS".split(" "));
const teamCode = (raw: string) => { const code = TEAM[raw] ?? raw; return CODES.has(code) ? code : null; };
const MONTH: Record<string, string> = { JAN: "01", FEB: "02", MAR: "03", APR: "04", MAY: "05", JUN: "06", JUL: "07", AUG: "08", SEP: "09", OCT: "10", NOV: "11", DEC: "12" };

export type ScheduledGame = { id: string; home: string; away: string; kickoff: Date };

const easternDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" });

/** "26DEC24HOUPHI" is the date and the two teams, visitor first. */
export function parseEvent(code: string) {
  const m = /^(\d{2})([A-Z]{3})(\d{2})([A-Z]{4,6})$/.exec(code);
  const month = m && MONTH[m[2]!];
  if (!m || !month) return null;
  for (const cut of [2, 3]) {
    const away = teamCode(m[4]!.slice(0, cut)), home = teamCode(m[4]!.slice(cut));
    if (away && home && away !== home) return { day: `20${m[1]}-${month}-${m[3]}`, away, home };
  }
  return null;
}

const bps = (v: string | number | null | undefined) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 10_000) : null;
};
/** An ask of 0 or 1 means nobody is selling. */
const ask = (v: string | number | null | undefined) => { const n = bps(v); return n === null || n <= 0 || n >= 10_000 ? null : n; };

const count = (v: string | number | null | undefined) => { const n = Number(v ?? NaN); return Number.isFinite(n) ? Math.floor(n) : null; };

export function toContract(raw: RawMarket, games: ReadonlyMap<string, ScheduledGame>): { contract: Contract } | { skip: string } {
  const [series, eventCode, tail] = raw.ticker.split("-") as [string, string | undefined, string | undefined];
  const stat = SERIES[series];
  const event = eventCode ? parseEvent(eventCode) : null;
  if (!stat || !event || !tail) return { skip: "Listing format not recognized" };
  if (raw.status !== "active" && raw.status !== "open") return { skip: "Not open" };
  const game = games.get(`${event.day}|${event.away}|${event.home}`);
  if (!game) return { skip: "Game has started or is not on the schedule" };
  let line: number | null = null;
  if (stat !== "winner") {
    if (raw.strike_type !== "greater" || typeof raw.floor_strike !== "number") return { skip: "Line not recognized" };
    line = Math.floor(raw.floor_strike) + 1;
  }
  let team: string | null = null, player: string | null = null;
  if (stat !== "total") {
    // Player tickers start with the team code; game tickers start with it and may end in the line.
    const lead = [event.away, event.home].flatMap((t) => [t, ...Object.keys(TEAM).filter((k) => TEAM[k] === t)].map((k) => ({ t, k })))
      .filter(({ k }) => tail.startsWith(k)).sort((a, b) => b.k.length - a.k.length)[0];
    if (!lead) return { skip: "Team not recognized" };
    team = lead.t;
    if (!["winner", "spread", "teamTotal"].includes(stat)) {
      player = raw.yes_sub_title.split(":")[0]?.trim() || null;
      if (!player) return { skip: "Player not named" };
    }
  }
  return { contract: {
    ticker: raw.ticker, event: raw.event_ticker, stat, gameId: game.id, kickoff: game.kickoff.toISOString(), home: game.home, away: game.away,
    team, player, line, volume: Math.round(Number(raw.volume_fp ?? 0)) || 0, title: raw.title,
    yesBid: bps(raw.yes_bid_dollars), yesAsk: ask(raw.yes_ask_dollars), noBid: bps(raw.no_bid_dollars), noAsk: ask(raw.no_ask_dollars),
    // Someone bidding on yes is someone selling no.
    yesSize: count(raw.yes_ask_size_fp), noSize: count(raw.yes_bid_size_fp),
  } };
}

export const gameIndex = (games: readonly ScheduledGame[]) => new Map(games.map((g) => [`${easternDay.format(g.kickoff)}|${g.away}|${g.home}`, g]));

/** Names compare without punctuation, accents or suffixes. */
export const nameKey = (name: string) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/[.'’-]/g, "").replace(/\s+(jr|sr|ii|iii|iv|v)$/i, "").replace(/\s+/g, " ").trim();

/** How a market settled, or null while Kalshi has not decided. */
export function settlementOf(raw: RawMarket): { yesValueBps: number; result: "yes" | "no" | "partial" } | null {
  if (!["settled", "finalized", "determined"].includes(raw.status)) return null;
  const result = raw.result?.toLowerCase();
  if (result === "yes") return { yesValueBps: 10_000, result: "yes" };
  if (result === "no") return { yesValueBps: 0, result: "no" };
  const value = bps(raw.settlement_value_dollars);
  return value === null || !result ? null : { yesValueBps: Math.min(10_000, Math.max(0, value)), result: "partial" };
}
