import "dotenv/config";
import { acquireJobLease } from "../src/lib/background/job-lease";
import { getFreshMarketOpportunities, getMarketSnapshotSummary } from "../src/lib/markets/service";
import { marketWindow, persistPregameSnapshot } from "../src/lib/markets/worker-helpers";
import { currentNflSeason, refreshNflHistoryIfDue } from "../src/lib/nfl/nflverse";
import { refreshWeeklyScorecards } from "../src/lib/model/scorecard";
import { gradeFinalEspnGames } from "../src/lib/background/railway-scheduler";

async function run() {
  if (process.env.VERCEL === "1") throw new Error("Run the worker outside Vercel");
  if (process.env.HUDDLEMARK_READ_ONLY_PREVIEW === "true") throw new Error("Worker cannot run against a read-only preview");
  const task = process.argv[2];
  if (!["markets", "nflverse", "scorecards", "grading"].includes(task)) throw new Error("Specify markets, nflverse, scorecards or grading");
  if (task === "markets") {
    const window = await marketWindow();
    const summary = await getMarketSnapshotSummary();
    const age = Date.now() - Date.parse(summary.fetchedAt);
    const minAge = window === "idle" ? 24 * 60 * 60_000 : window === "early" ? 25 * 60_000 : 10 * 60_000;
    if (summary.ratedCount && Number.isFinite(age) && age >= 0 && age < minAge) return console.info("[worker] snapshot current; skipped");
    const snapshot = await getFreshMarketOpportunities();
    if (snapshot.stale || !snapshot.opportunities.length) throw new Error("No fresh snapshot published");
    const lease = await acquireJobLease("market-predictions", 600);
    if (lease) {
      try { await persistPregameSnapshot(snapshot); }
      catch (error) { await lease.retryAfter(120).catch(() => undefined); throw error; }
    }
    console.info("[worker] snapshot published", snapshot.fetchedAt, snapshot.opportunities.length);
  } else if (task === "nflverse") {
    await refreshNflHistoryIfDue(currentNflSeason());
  } else if (task === "scorecards") {
    await refreshWeeklyScorecards();
  } else {
    const lease = await acquireJobLease("source-grading", 600);
    if (!lease) return console.info("[worker] grading lease busy; skipped");
    try { await gradeFinalEspnGames(); }
    catch (error) { await lease.retryAfter(180).catch(() => undefined); throw error; }
  }
}
const deadline = setTimeout(() => {
  console.error("[worker] execution deadline exceeded");
  process.exit(1);
}, 240_000);
run().then(() => { clearTimeout(deadline); process.exit(0); }, error => {
  clearTimeout(deadline);
  console.error("[worker] failed", error instanceof Error ? error.message : "Unknown failure");
  process.exit(1);
});
