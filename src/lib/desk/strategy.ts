/** Auto Tracker rules: which contracts a strategy bets on. Pure, so the same inputs always give the same bets. */
import { z } from "zod";
import { alone } from "./grade";
import { DESK_STATS, type DeskBoard, type DeskMarket, type DeskStat, type Rung, type Side } from "./types";

const share = z.number().min(0).max(1);
/** Prices are read once a minute near kickoff, so a shorter window could pass between two reads. */
export const MIN_MINUTES = 3;
/** Rules saved before 2026-12-22 counted hours. They read the same, in minutes. */
const inMinutes = (v: unknown) => { const r = v as { hoursBefore?: unknown; minutesBefore?: unknown } | null; return r && typeof r === "object" && r.minutesBefore === undefined && typeof r.hoursBefore === "number" ? { ...r, minutesBefore: r.hoursBefore * 60 } : v; };
export const rulesSchema = z.preprocess(inMinutes, z.object({
  stats: z.array(z.enum(DESK_STATS as [DeskStat, ...DeskStat[]])).min(1),
  side: z.enum(["both", "yes", "no"]),
  /** After the fee, as a share of a dollar. 0.04 is four cents a contract. */
  minEdge: z.number().min(0).max(0.5),
  /** A gap larger than this usually means the market knows something we do not. */
  maxEdge: z.number().min(0.01).max(1),
  minPrice: share, maxPrice: share,
  /** Widest gap between the buying and selling price. */
  maxSpread: z.number().min(0.01).max(0.5),
  minVolume: z.number().int().min(0).max(1_000_000),
  minActive: share,
  /** Lowest Huddlemark grade. 0 also takes lines that have no grade. */
  minGrade: z.number().int().min(0).max(100).default(0),
  stakeCents: z.number().int().min(100).max(100_000),
  maxPerGame: z.number().int().min(1).max(50),
  /** Bets are placed only this close to kickoff. */
  minutesBefore: z.number().int().min(MIN_MINUTES).max(10_080),
}).refine((r) => r.minEdge < r.maxEdge, { message: "The smallest edge must be below the largest edge." })
  .refine((r) => r.minPrice < r.maxPrice, { message: "The lowest price must be below the highest price." }));
export type Rules = z.infer<typeof rulesSchema>;

const BASE: Rules = { stats: DESK_STATS, side: "both", minEdge: 0.04, maxEdge: 0.2, minPrice: 0.15, maxPrice: 0.85, maxSpread: 0.05, minVolume: 0, minActive: 0.85, minGrade: 0, stakeCents: 1_000, maxPerGame: 6, minutesBefore: 5 };
/** What a new account starts with. Chosen before any result was seen, so the record starts clean. */
export const STARTERS: { slug: string; name: string; rules: Rules }[] = [
  { slug: "player-props", name: "Player props", rules: { ...BASE, stats: ["passingYards", "passingTds", "interceptions", "rushingYards", "receivingYards", "receptions", "anyTd"] } },
  { slug: "game-lines", name: "Game lines", rules: { ...BASE, stats: ["winner", "spread", "total", "teamTotal"], maxPerGame: 2 } },
  { slug: "top-grades", name: "Top grades", rules: { ...BASE, minGrade: 70, minEdge: 0.02, maxEdge: 0.25, minPrice: 0.2, maxPrice: 0.8, maxPerGame: 3 } },
];

export type Candidate = { market: DeskMarket; rung: Rung; side: Side; price: number; chance: number; edge: number };
/** Lines of one market win and lose together, and so do the two sides of a spread, so a strategy holds one of each. */
export const exposureKey = (m: Pick<DeskMarket, "gameId" | "playerId" | "stat" | "team">) =>
  m.playerId ? `${m.gameId}|${m.playerId}|${m.stat}` : `${m.gameId}|${m.stat === "winner" || m.stat === "spread" ? "margin" : m.stat === "teamTotal" ? `points-${m.team}` : m.stat}`;

export function qualifies(m: DeskMarket, r: Rung, rules: Rules, now: Date): Candidate | null {
  const b = r.best;
  if (!b || m.unclear || m.mix?.apart || alone(m) || !rules.stats.includes(m.stat) || (rules.side !== "both" && rules.side !== b.side)) return null;
  const minutes = (Date.parse(m.kickoff) - now.getTime()) / 60_000;
  if (minutes <= 0 || minutes > rules.minutesBefore) return null;
  if (b.edge < rules.minEdge || b.edge > rules.maxEdge || b.price < rules.minPrice || b.price > rules.maxPrice) return null;
  if ((b.grade ?? 0) < rules.minGrade) return null;
  if (r.yesBid === null || r.yesAsk === null || (r.yesAsk - r.yesBid) / 10_000 > rules.maxSpread + 1e-9) return null;
  if (r.volume < rules.minVolume || (m.activeChance !== null && m.activeChance < rules.minActive)) return null;
  // A price nobody could have filled is not a fair bet to record.
  const size = b.side === "yes" ? r.yesSize : r.noSize;
  if (size !== null && size < Math.floor(rules.stakeCents / 100 / b.price)) return null;
  return { market: m, rung: r, side: b.side, price: b.price, chance: b.chance, edge: b.edge };
}

/** Best edge first. `held` is what this strategy already has, so a second run adds nothing it already bet on. */
export function chooseBets(board: DeskBoard, rules: Rules, held: { exposure: string; gameId: string }[], now: Date): Candidate[] {
  const taken = new Set(held.map((h) => h.exposure));
  const perGame = new Map<string, number>();
  for (const h of held) perGame.set(h.gameId, (perGame.get(h.gameId) ?? 0) + 1);
  const picks: Candidate[] = [];
  const all = board.markets.flatMap((m) => m.rungs.flatMap((r) => qualifies(m, r, rules, now) ?? []))
    .sort((a, b) => b.edge - a.edge || a.rung.ticker.localeCompare(b.rung.ticker));
  for (const c of all) {
    const key = exposureKey(c.market), n = perGame.get(c.market.gameId) ?? 0;
    if (taken.has(key) || n >= rules.maxPerGame) continue;
    taken.add(key); perGame.set(c.market.gameId, n + 1); picks.push(c);
  }
  return picks;
}
