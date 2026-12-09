import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { acquireJobLease } from "@/lib/background/job-lease";
import { readCollectionSchedule } from "@/lib/background/collection-state";
import { localGameDate, MINUTE } from "@/lib/background/collection-policy";
import { withJobTelemetry } from "@/lib/operations/job-telemetry";
export async function scheduledScorecards() {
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
    if(due)await (await import("@/lib/model/scorecard")).refreshWeeklyScorecards({settle:false});
    // Independent grading clock; never interfere with pregame collection.
    if (recentGame) {
      const grade = await acquireJobLease("source-grading", 1800);
      if (grade) {
        try { const {gradeFinalEspnGames}=await import("@/lib/background/railway-scheduler");await withJobTelemetry("source-grading", () => gradeFinalEspnGames()); }
        catch { console.error("[scheduled-grading] failed"); }
      }
    } else {
      const recovery=await acquireJobLease("settlement-recovery:v1",24*3600);
      if(recovery){const {hasPendingSettlementRecovery,settleKalshiPredictions}=await import("@/lib/model/results");if(await hasPendingSettlementRecovery()){
        const grade=await acquireJobLease("source-grading",1800);
        if(grade){try{await withJobTelemetry("source-grading",()=>settleKalshiPredictions());}catch{console.error("[settlement-recovery] failed");}}
      }}
    }
    const changedResults=await getDb().execute(sql`SELECT EXISTS(SELECT 1 FROM prediction_results r JOIN weekly_scorecard_picks w ON w.prediction_id=r.prediction_id WHERE r.created_at>${new Date(at("scorecards:v1")).toISOString()}::timestamptz) AS changed`);
    if(changedResults[0]?.changed===true)await (await import("@/lib/model/scorecard")).refreshWeeklyScorecards({settle:false});
  } finally { await tick.retryAfter(1).catch(() => undefined); }
}
