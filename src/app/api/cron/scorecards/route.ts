import { after } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { acquireJobLease } from "@/lib/background/job-lease";
import { readCollectionSchedule } from "@/lib/background/collection-state";
import { localGameDate, MINUTE } from "@/lib/background/collection-policy";
import { refreshWeeklyScorecards } from "@/lib/model/scorecard";
import { gradeFinalEspnGames } from "@/lib/background/railway-scheduler";
import { withJobTelemetry } from "@/lib/operations/job-telemetry";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

async function scheduledScorecards() {
  const tick = await acquireJobLease("scorecard-tick:v2", 300);
  if (!tick) return;
  try {
    const now = Date.now();
    const schedule = await readCollectionSchedule(now);
    const times = schedule.games.map(g => Date.parse(g.kickoffAt));
    const gameDay = times.some(t => localGameDate(t) === localGameDate(now));
    const nearLock = times.some(t => t >= now - 10 * MINUTE && t <= now + 10 * MINUTE);
    const recentGame = schedule.available && times.some(t => t <= now - 150 * MINUTE && t >= now - 12 * 60 * MINUTE);
    const rows = await getDb().execute(sql`SELECT id,stored_at FROM market_feed_cache WHERE id IN ('global','scorecards:v1')`);
    const at = (id: string) => Date.parse(String(rows.find(row => row.id === id)?.stored_at ?? "")) || 0;
    // Retain the fast two-minute lock heartbeat near kickoff, but avoid rebuilding
    // weekly results and calling settlement APIs on every idle heartbeat.
    const changed = at("global") > at("scorecards:v1");
    const interval = gameDay || recentGame ? 15 * MINUTE : 24 * 60 * MINUTE;
    const due = nearLock || changed || now - at("scorecards:v1") >= interval;
    const settle = recentGame ? await acquireJobLease("scorecard-settlement:v2", 1800) : null;
    if (due || settle) await refreshWeeklyScorecards({ settle: Boolean(settle) });
    // Independent grading clock; never interfere with pregame collection.
    if (recentGame) {
      const grade = await acquireJobLease("source-grading", 1800);
      if (grade) {
        try { await withJobTelemetry("source-grading", () => gradeFinalEspnGames()); }
        catch { console.error("[scheduled-grading] failed"); }
      }
    }
  } finally { await tick.retryAfter(1).catch(() => undefined); }
}
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return Response.json({ error: "Unauthorized" }, { status: 401 });
  after(async () => {
    try { await scheduledScorecards(); }
    catch { console.error("[scorecard-tick] failed"); }
  });
  return Response.json({ accepted: true, job: "scorecard-tick" }, { status: 202 });
}
