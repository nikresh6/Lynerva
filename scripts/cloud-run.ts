/**
 * One cloud run (docs/CLOUD.md): bring the official files up to date, do whatever the week needs, read the outside
 * projections if due, lock and grade the collector's picks, send public results to the public database, check health.
 *
 * GitHub's log is public, so only step names, times and counts are printed. What a step said is kept in the private
 * database. A failed step fails the run, and GitHub then emails the owner. A later run repeats whatever is missing.
 * To ask for one job out of turn, add "force": "<job>" to the row cloud:worker. It is used once.
 *   node --conditions=react-server --import tsx scripts/cloud-run.ts
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import postgres from "postgres";
import { collectorDue, planRun } from "@/lib/cloud/plan";
import { privateAddress } from "@/lib/cloud/worker";
import { SEASON_ENDS } from "@/lib/nfl/playoffs";
import { currentNflSeason } from "@/lib/nfl/nflverse";
import { scrubError } from "@/lib/ops/jobs";

const NFLVERSE = "nflverse-release-index,nflverse-players,nflverse-schedules,nflverse-player-stats,nflverse-team-stats,nflverse-weekly-rosters,nflverse-injuries,nflverse-pbp";

async function main() {
  if (new Date().toISOString().slice(0, 10) > SEASON_ENDS) { console.log("The season is over. Nothing runs."); return 0; }
  const url = privateAddress(process.env.DATABASE_URL), sql = postgres(url, { max: 1, connect_timeout: 15, idle_timeout: 20, prepare: false, onnotice: () => {} });
  const steps: { name: string; ok: boolean; seconds: number; said: string }[] = [];
  const step = (name: string, args: string[], minutes: number, env: Record<string, string> = {}) => {
    const from = Date.now(), r = spawnSync(process.execPath, ["--conditions=react-server", "--import", "tsx", ...args], { encoding: "utf8", timeout: minutes * 60_000, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "production", DATABASE_URL: url, HUDDLEMARK_WORKER: "github-actions", HUDDLEMARK_MODE: "collection", HUDDLEMARK_COLLECT_REMOTE: "1", HUDDLEMARK_SLOWER: "2", HUDDLEMARK_HISTORY_DIR: resolve(".huddlemark-local/nflverse"), HUDDLEMARK_SOURCES: "", ...env } as NodeJS.ProcessEnv });
    const ok = r.status === 0, seconds = Math.round((Date.now() - from) / 1000);
    steps.push({ name, ok, seconds, said: scrubError(`${r.stdout ?? ""}\n${r.stderr ?? ""}`.trim().slice(-3000)) });
    console.log(`${ok ? "ok    " : "FAILED"} ${name} (${seconds}s${ok ? "" : r.signal ? ", out of time" : `, exit ${r.status}`})`);
    return ok;
  };
  try {
    const [on] = await sql<{ role: string | null; force: string | null }[]>`SELECT payload->>'role' AS role, payload->>'force' AS force FROM market_feed_cache WHERE id = 'cloud:worker'`;
    if (on?.role !== "active") { console.log("Standing by. Another machine keeps the records."); return 0; }
    const season = currentNflSeason(), files = { HUDDLEMARK_SOURCES: NFLVERSE };
    const history = step("official files", ["scripts/run-job.ts", "nflverse-history"], 25, { ...files, ...(process.env.RELEASE_TOKEN ? { RELEASE_TOKEN: process.env.RELEASE_TOKEN } : {}) }) && step("history tables", ["scripts/history-build.ts"], 20);

    let forecast = false;
    if (history) {
      const now = new Date();
      const games = await sql<{ week: number; kickoff: Date; final: boolean }[]>`SELECT week, kickoff_at AS kickoff, status = 'final' AS final FROM nfl_games WHERE season = ${season} AND status <> 'cancelled' AND week IS NOT NULL`;
      const [shown] = await sql<{ week: number | null; complete: boolean | null; ungraded: number; reissue: Date | null }[]>`
        SELECT (r.stats->>'week')::int AS week, r.stats->'intel'->>'status' = 'ok' AND r.stats->'scores'->>'status' = 'ok' AND r.stats->'games'->>'status' = 'ok' AS complete,
          (SELECT count(*)::int FROM nfl_games g WHERE g.season = ${season} AND g.status = 'final' AND g.kickoff_at BETWEEN now() - interval '12 days' AND now() - interval '10 hours'
            AND EXISTS (SELECT 1 FROM prospective_forecasts f WHERE f.game_id = g.id AND f.category = 'prospective') AND NOT EXISTS (SELECT 1 FROM prospective_outcomes o WHERE o.game_id = g.id)) AS ungraded,
          (SELECT max(finished_at) FROM job_runs WHERE job = 'intel-reissue' AND status = 'succeeded') AS reissue
        FROM (SELECT 1) one LEFT JOIN LATERAL (SELECT stats FROM job_runs WHERE job = 'independent-forecasts' AND status = 'succeeded' AND stats->>'status' = 'ok' AND (stats->>'season')::int = ${season} ORDER BY started_at DESC LIMIT 1) r ON true`;
      const forced = ["independent-forecasts", "intel-reissue", "settle"].find((j) => j === on.force);
      if (on.force) await sql`UPDATE market_feed_cache SET payload = payload - 'force' WHERE id = 'cloud:worker'`;
      const plan = forced ? { job: forced, reason: "asked for" } : planRun({ now, games: [...games], published: shown?.week ? { week: shown.week, complete: Boolean(shown.complete) } : null, ungraded: shown?.ungraded ?? 0, lastReissue: shown?.reissue ?? null });
      console.log(`Plan: ${plan.job ?? "no forecasts"} (${plan.reason}).`);
      forecast = plan.job !== null && plan.job !== "settle";
      if (plan.job) step(plan.job, ["scripts/run-job.ts", plan.job === "settle" ? "independent-settle" : plan.job], 22);
    }
    step("outside projections", ["scripts/run-job.ts", "source-mix", ...(on.force === "source-mix" ? [] : ["--if-due"])], 6, { HUDDLEMARK_SOURCES: "fantasypros-projections,rotoballer-projections" });
    // The outside projections and the forecasts do not depend on it, so a quiet day can skip it.
    const near = await sql<{ at: Date }[]>`SELECT DISTINCT kickoff_at AS at FROM nfl_games WHERE kickoff_at BETWEEN now() - interval '1 day' AND now() + interval '1 day' AND status <> 'cancelled'`;
    const [report] = await sql<{ at: Date }[]>`SELECT stored_at AS at FROM market_feed_cache WHERE id = 'collector-file:players/report.gz'`;
    if (forecast || collectorDue(new Date(), near.map((g) => g.at), report?.at ?? null)) step("score and player collector", ["scripts/cloud-collector.ts"], 8);
    step("public results", ["scripts/site-publish.ts"], 5, { HUDDLEMARK_PUBLISH_CLOUD: "1" });
    step("health", ["scripts/worker-health.ts"], 3);
  } finally {
    const failed = steps.filter((s) => !s.ok);
    await sql`INSERT INTO market_feed_cache (id, payload, stored_at) VALUES ('cloud:run', ${sql.json({ at: new Date().toISOString(), steps } as never)}, now()) ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, stored_at = excluded.stored_at`.catch(() => {});
    await sql.end({ timeout: 5 });
    if (failed.length) process.exitCode = 1;
  }
  return process.exitCode ? 1 : 0;
}
main().then((code) => process.exit(code), (error: Error) => { console.error("Cloud run failed:", scrubError(error.message)); process.exit(1); });
