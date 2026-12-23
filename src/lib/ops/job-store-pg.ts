import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import type { JobStore, RunRecord } from "./jobs";

/**
 * Job store on Postgres. Leases live in market_feed_cache (id `lease:<job>`), like the older job
 * leases, and expire on their own if a worker dies. Run history goes to job_runs; the partial unique
 * index there refuses a second success for the same (job, idempotency key).
 */
export function pgJobStore(sql: Sql): JobStore {
  return {
    async acquireLease(job, seconds) {
      const id = `lease:${job}`;
      const token = randomUUID();
      const rows = await sql`
        INSERT INTO market_feed_cache (id, payload, stored_at)
        VALUES (${id}, ${sql.json({ token })}, now())
        ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, stored_at = excluded.stored_at
        WHERE market_feed_cache.stored_at < now() - make_interval(secs => ${seconds})
        RETURNING id`;
      if (!rows.length) return null;
      return {
        async release() {
          await sql`DELETE FROM market_feed_cache WHERE id = ${id} AND payload->>'token' = ${token}`;
        },
      };
    },
    async hasSucceeded(job, key) {
      const rows = await sql`SELECT 1 FROM job_runs WHERE job = ${job} AND idempotency_key = ${key} AND status = 'succeeded' LIMIT 1`;
      return rows.length > 0;
    },
    async hasRecorded(job, key, status) {
      const rows = await sql`SELECT 1 FROM job_runs WHERE job = ${job} AND idempotency_key = ${key} AND status = ${status} LIMIT 1`;
      return rows.length > 0;
    },
    async lastAttemptAt(job) {
      const rows = await sql`SELECT finished_at FROM job_runs WHERE job = ${job} AND status IN ('succeeded', 'failed') ORDER BY finished_at DESC LIMIT 1`;
      return rows[0] ? new Date(rows[0].finished_at as string) : null;
    },
    async failuresSinceSuccess(job) {
      const rows = await sql`SELECT count(*)::int AS failures FROM job_runs WHERE job = ${job} AND status = 'failed' AND finished_at > COALESCE((SELECT max(finished_at) FROM job_runs WHERE job = ${job} AND status = 'succeeded'), '-infinity')`;
      return Number(rows[0]?.failures ?? 0);
    },
    async record(run: RunRecord) {
      await sql`
        INSERT INTO job_runs (id, job, trigger, status, sources, idempotency_key, attempt, started_at, finished_at, error, stats)
        VALUES (${run.id}, ${run.job}, ${run.trigger}, ${run.status}, ${run.sources}, ${run.idempotencyKey}, ${run.attempt},
                ${run.startedAt}, ${run.finishedAt}, ${run.error}, ${sql.json(run.stats as never)})`;
    },
  };
}
