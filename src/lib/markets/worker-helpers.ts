import "server-only";
import { and, eq, gte, lte } from "drizzle-orm";
import { getDb } from "@/db";
import { nflGames } from "@/db/schema";
import { persistMarkets } from "@/lib/markets/persist";
import type { MarketsPayload } from "@/lib/markets/service";

export async function persistPregameSnapshot(snapshot: MarketsPayload) {
  const pregame = snapshot.opportunities.filter(market => !market.isLive &&
    market.canonical && market.model.probabilityBps !== null && market.executablePriceBps !== null);
  const sorted = pregame.toSorted((a,b) => (b.lynervaScore ?? -1) - (a.lynervaScore ?? -1));
  // Reserve coverage for every upcoming game rather than letting Sunday drown out TNF.
  const counts = new Map<string, number>();
  const keep = sorted.filter(market => {
    const key = market.canonical?.matchup ?? "";
    if (market.canonical?.family === "moneyline") return true;
    const count = counts.get(key) ?? 0;
    if (count >= 10) return false;
    counts.set(key, count + 1);
    return true;
  }).slice(0, 160);
  await persistMarkets({ ...snapshot, opportunities: keep }, { snapshotOnly: true });
}
type MarketWindow = "idle" | "early" | "near-or-live";
let scheduledWindow: { checkedAt: number; window: MarketWindow } | null = null;
export async function marketWindow(): Promise<MarketWindow> {
  const now = Date.now();
  if (scheduledWindow && now - scheduledWindow.checkedAt < 120_000) return scheduledWindow.window;
  const rows = await getDb().select({ kickoffAt: nflGames.kickoffAt }).from(nflGames)
    .where(and(eq(nflGames.seasonType, "REG"),
      gte(nflGames.kickoffAt, new Date(now - 5 * 60 * 60_000)),
      lte(nflGames.kickoffAt, new Date(now + 12 * 60 * 60_000)))).limit(32);
  // Preserve the faster cadence whenever a game could be live or is close
  // to kickoff. Otherwise two 15-minute heartbeats share one market build.
  const window: MarketWindow = !rows.length ? "idle" :
    rows.some(row => row.kickoffAt.getTime() <= now + 2 * 60 * 60_000) ? "near-or-live" : "early";
  scheduledWindow = { checkedAt: now, window };
  return window;
}

