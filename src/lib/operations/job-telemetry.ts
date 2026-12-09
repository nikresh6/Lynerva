import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { newJobScope, runInJobScope, metricMemory, telemetrySlot } from "./metrics";

export type TelemetryJob = "research-digest" | "collection-tick" | "market-refresh" | "matchup-refresh" | "prediction-persistence" | "nflverse-ingest" | "scorecard-lock" | "scorecard-publish" | "source-grading";
let persistRetryAt = 0;

export async function withJobTelemetry<T>(job: TelemetryJob, task: () => Promise<T>): Promise<T> {
  const started = Date.now();
  const scope = newJobScope();
  try {
    return await runInJobScope(scope, async () => {
      metricMemory();
      try { return await task(); }
      catch (error) { scope.status = "failed"; scope.reason = "job-error"; throw error; }
      finally { metricMemory(); }
    });
  } finally {
    const duration = Math.max(0, Date.now() - started);
    const metrics = { ...scope.metrics, reason: scope.reason };
    console.info("[huddlemark-job]", JSON.stringify({ job, startedAt: new Date(started).toISOString(), durationMs: duration, status: scope.status, ...metrics }));
    // Fail open on schema rollout or a telemetry outage. No provider retries,
    // no changes to the job result and no credentials/error payload in telemetry.
    if (Date.now() >= persistRetryAt) {
      try {
        await getDb().execute(sql`
          INSERT INTO operational_job_runs (job, slot, started_at, duration_ms, status, metrics)
          VALUES (${job}, ${telemetrySlot(started)}, ${new Date(started).toISOString()}::timestamptz, ${duration}, ${scope.status}, ${JSON.stringify(metrics)}::jsonb)
          ON CONFLICT (job, slot) DO UPDATE SET started_at=excluded.started_at,
            duration_ms=excluded.duration_ms, status=excluded.status, metrics=excluded.metrics
          WHERE operational_job_runs.started_at <= excluded.started_at
        `);
      } catch {
        persistRetryAt = Date.now() + 5 * 60_000;
        console.warn("[huddlemark-job] telemetry persistence unavailable; retaining runtime logs");
      }
    }
  }
}
