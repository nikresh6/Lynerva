import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { currentNflSeason } from "@/lib/nfl/nflverse";
import { readCollectionState, readCollectionSchedule } from "@/lib/background/collection-state";
import { planCollection } from "@/lib/background/collection-policy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const memory = process.memoryUsage();
  const diagnostics = { uptimeSeconds: Math.round(process.uptime()), rssMb: Math.round(memory.rss / 1024 / 1024), heapUsedMb: Math.round(memory.heapUsed / 1024 / 1024), databaseMode: "postgres" };
  try {
    const season = currentNflSeason();
    const rows = await getDb().execute(sql`
      SELECT (SELECT max(week) FROM nfl_games WHERE season = ${season} AND home_score IS NOT NULL AND away_score IS NOT NULL) AS completed_week,
             (SELECT stored_at FROM market_feed_cache WHERE id = 'global') AS market_snapshot_at
    `);
    const now = Date.now();
    const [state, schedule] = await Promise.all([readCollectionState(now), readCollectionSchedule(now)]);
    const collection = planCollection(now, schedule.games.map(game => Date.parse(game.kickoffAt)), schedule.available, state);
    return NextResponse.json({ ok: true, databaseOk: true, ...diagnostics, ...rows[0], collection: { ...collection, ...state } }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[health] database check failed", error);
    return NextResponse.json({ ok: false, databaseOk: false, ...diagnostics }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
