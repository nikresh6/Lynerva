/**
 * Checks the private worker. Exit 1 when something needs the owner. On a machine it writes .huddlemark-local/health.json.
 * In a cloud run (docs/CLOUD.md) it writes the row cloud:health and prints only a count, since that log is public.
 */
import { existsSync, readdirSync, readFileSync, statfsSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import postgres from "postgres";
import { privateAddress } from "@/lib/cloud/worker";
import { scrubError } from "@/lib/ops/jobs";
import { workerProblems } from "@/lib/ops/worker-health";

const CLOUD = process.env.HUDDLEMARK_WORKER === "github-actions";
/** Neon's free plan holds 1 GB for the whole project. */
const FREE_BYTES = 1024 ** 3;
const at = (path: string) => (existsSync(path) ? statSync(path).mtimeMs : null);

async function main() {
  const sql = postgres(CLOUD ? privateAddress(process.env.DATABASE_URL) : process.env.DATABASE_URL ?? "", { max: 1, connect_timeout: 10, prepare: !CLOUD }), now = Date.now();
  try {
    const games = await sql<{ id: string; kickoff_at: Date; forecasts: number; outcomes: number }[]>`
      SELECT g.id, g.kickoff_at,
        (SELECT count(*)::int FROM prospective_forecasts f WHERE f.game_id = g.id AND f.category = 'prospective') AS forecasts,
        (SELECT count(*)::int FROM prospective_outcomes o WHERE o.game_id = g.id) AS outcomes
      FROM nfl_games g WHERE g.kickoff_at BETWEEN now() - interval '14 days' AND now() + interval '14 days' AND g.status <> 'cancelled'`;
    const [run] = await sql<{ status: string; error: string | null; ok_at: Date | null }[]>`
      SELECT status, error, (SELECT max(finished_at) FROM job_runs WHERE job = 'desk-collect' AND status = 'succeeded') AS ok_at
      FROM job_runs WHERE job = 'desk-collect' ORDER BY started_at DESC LIMIT 1`;
    const [bets] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM paper_decisions d JOIN prospective_forecasts f ON f.id = d.forecast_id
      LEFT JOIN market_settlements s ON 'kalshi:' || s.ticker = f.market_key
      WHERE d.category = 'prospective' AND s.ticker IS NULL AND d.cutoff_at < now() - interval '3 days'`;
    const [cloud] = CLOUD ? await sql<{ role: string | null; collector: Date | null; bytes: string; missed: string[] | null }[]>`
      SELECT (SELECT payload->>'role' FROM market_feed_cache WHERE id = 'cloud:worker') AS role,
        (SELECT stored_at FROM market_feed_cache WHERE id = 'collector-file:players/report.gz') AS collector,
        (SELECT sum(pg_database_size(datname)) FROM pg_database WHERE has_database_privilege(datname, 'CONNECT')) AS bytes,
        (SELECT array_agg(g.away_team || ' at ' || g.home_team ORDER BY g.kickoff_at) FROM nfl_games g WHERE g.kickoff_at BETWEEN now() - interval '26 hours' AND now() AND g.status <> 'cancelled'
          AND NOT EXISTS (SELECT 1 FROM job_runs r WHERE r.job = 'desk-collect' AND r.status = 'succeeded' AND r.started_at BETWEEN g.kickoff_at - interval '15 minutes' AND g.kickoff_at)) AS missed` : [];
    const role = ".huddlemark-local/worker.json", backups = process.env.HUDDLEMARK_BACKUP_DIR, disk = statfsSync(".");
    const dumps = backups && existsSync(backups) ? readdirSync(backups).filter((f) => f.endsWith(".dump")).map((f) => at(`${backups}/${f}`)!) : [];
    // A game before the first saved forecast was never meant to have one.
    const first = Math.min(...games.filter((g) => g.forecasts).map((g) => g.kickoff_at.getTime()));
    const problems = workerProblems({
      now, active: cloud ? cloud.role === "active" : !existsSync(role) || JSON.parse(readFileSync(role, "utf8")).role === "active",
      games: games.map((g) => ({ ...g, kickoff: g.kickoff_at.getTime() })).filter((g) => g.kickoff >= first || g.kickoff > now),
      timerAt: at(".huddlemark-local/desk/desk.log"),
      prices: { okAt: run?.ok_at?.getTime() ?? null, lastStatus: run?.status ?? null, lastError: run?.error ?? null },
      openOldBets: bets!.n, collectorAt: cloud ? cloud.collector?.getTime() ?? null : at(`${homedir()}/Library/Application Support/Huddlemark/2026/.huddlemark-local/players/report.gz`),
      backupAt: backups ? (dumps.length ? Math.max(...dumps) : null) : undefined, diskFree: cloud ? 1 - Number(cloud.bytes) / FREE_BYTES : disk.bavail / disk.blocks,
      ...(cloud ? { cloud: { noClosing: cloud.missed ?? [] } } : {}),
    });
    if (cloud) {
      await sql`INSERT INTO market_feed_cache (id, payload, stored_at) VALUES ('cloud:health', ${sql.json({ at: new Date(now).toISOString(), problems, usedBytes: Number(cloud.bytes) })}, now()) ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, stored_at = excluded.stored_at`;
      console.log(`${problems.length} problems.`);
      return problems.length ? 1 : 0;
    }
    writeFileSync(".huddlemark-local/health.json", JSON.stringify({ at: new Date(now).toISOString(), problems }));
    console.log(problems.length ? problems.join("\n") : "Everything is running.");
    return problems.length ? 1 : 0;
  } finally { await sql.end({ timeout: 2 }); }
}
main().then((code) => process.exit(code), (error: Error) => { console.error(`Health check failed: ${scrubError(error.message)}`); process.exit(1); });
