/**
 * Runs one job from src/lib/ops/catalog.ts as an operator, with permission preflight and run history.
 *   npm run job -- prospective-settle
 *   npm run job -- desk-collect --if-due      follow the job's own schedule, for a background timer
 *   npm run job -- --list
 * Writes only to a local database unless HUDDLEMARK_COLLECT_REMOTE=1.
 */
import { CATALOG, runCatalogJob, runScheduledJob } from "@/lib/ops/catalog";
import { assertCollectTarget } from "@/lib/markets/collect-policy";
import { preflight } from "@/lib/ops/jobs";

async function main() {
  const name = process.argv[2];
  if (!name || name === "--list") {
    for (const job of CATALOG) {
      const plan = preflight(job, process.env);
      console.log(`${job.name.padEnd(22)} ${plan.blocked ? `blocked: ${plan.blocked}` : "can run"}\n${"".padEnd(23)}${job.description}`);
    }
    return;
  }
  assertCollectTarget(process.env.DATABASE_URL, process.env.HUDDLEMARK_COLLECT_REMOTE === "1");
  const run = process.argv.includes("--if-due") ? await runScheduledJob(name) : await runCatalogJob(name, "operator");
  console.log(JSON.stringify({ job: run.job, status: run.status, attempt: run.attempt, error: run.error, stats: run.stats }, null, 2));
  process.exit(run.status === "failed" ? 1 : 0);
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
