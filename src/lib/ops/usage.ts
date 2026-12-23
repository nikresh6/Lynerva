import type { Sql } from "postgres";
import { budgetLevel, budgetMetrics } from "./budget";

/** What this month has used, as far as the app itself can see: database size and its own job history. */
export async function readBudget(sql: Sql, env: Record<string, string | undefined>) {
  const [row] = await sql`
    SELECT pg_database_size(current_database())::float8 AS bytes,
           coalesce(sum(extract(epoch FROM (finished_at - started_at))), 0)::float8 AS seconds,
           coalesce(sum((stats->>'requests')::int), 0)::float8 AS requests
    FROM job_runs WHERE started_at >= date_trunc('month', now())`;
  return budgetLevel(
    budgetMetrics(env, { storageBytes: Number(row?.bytes ?? 0), jobSeconds: Number(row?.seconds ?? 0), outboundRequests: Number(row?.requests ?? 0) }),
    env.HUDDLEMARK_BUDGET_THRESHOLDS,
  );
}
