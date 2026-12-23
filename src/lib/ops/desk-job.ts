/**
 * The private price job, on its own so the scheduled cloud function can carry it without the rest of the catalog.
 * It reads Kalshi, saves paper bets and settles finished ones. It never places an order.
 */
import { getSqlClient } from "@/db";
import { pgArtifactStore } from "@/lib/compute/artifact-store-pg";
import { runDesk } from "@/lib/desk/job";
import { liveMarketsEnabled } from "@/lib/markets/collect-policy";
import { defineJob } from "./jobs";

export const deskJob = defineJob({
  name: "desk-collect",
  // Eleven series a pass, a second page if one ever fills, and settled tickers a hundred at a time.
  maxRequests: 60,
  sources: ["kalshi-markets"],
  timeoutMs: 150_000,
  run: async () => {
    if (!liveMarketsEnabled(process.env.HUDDLEMARK_KALSHI_LIVE)) throw new Error("HUDDLEMARK_KALSHI_LIVE is off.");
    const sql = getSqlClient();
    return { ...(await runDesk({ sql, store: pgArtifactStore(sql), ownerId: process.env.HUDDLEMARK_OWNER_USER_ID?.trim() || null })) };
  },
});
