import "server-only";
/**
 * Every scheduled or operator-run job, with the sources it declares. Cron routes and
 * scripts/run-job.ts both run jobs from here, so a page view never starts one.
 *
 * Status on 2026-12-16: every job that calls a source is blocked by preflight (no owner authorization
 * exists). Jobs with no sources (settlement and scoring from stored data) can run.
 */
import { getSqlClient } from "@/db";
import { derivedPermits } from "@/lib/governance/registry";
import { PROJECTION_INPUTS } from "@/lib/governance/display";
import { liveMarketsEnabled } from "@/lib/markets/collect-policy";
import { deskJob } from "./desk-job";
import { defineJob, runJob, scrubError, type JobDefinition, type RunRecord, type Trigger } from "./jobs";
import { pgJobStore } from "./job-store-pg";
import { runDue } from "./schedule";
import { readBudget } from "./usage";
import { settleProspective } from "./prospective-store";

const hourKey = (now: Date) => now.toISOString().slice(0, 13);
const dayKey = (now: Date) => now.toISOString().slice(0, 10);
// The weekly update jobs use the hour: scripts/week-refresh.mjs already allows one run a day, counted in Chicago time.
// A UTC day ends at 6 PM there, so a day key let a Monday evening run cancel Tuesday morning's download.
// Picks lock within five minutes of a kickoff, so one success per hour would skip the window.
const minuteKey = (now: Date) => String(Math.floor(now.getTime() / 60_000));
const fiveMinuteKey = (now: Date) => String(Math.floor(now.getTime() / 300_000));

const CONTEXT_OPTIONAL = ["espn-injuries", "espn-news", "fantasypros-injury-news", "sleeper-players", "open-meteo-forecast", "open-meteo-geocoding"];

export type CatalogJob = JobDefinition & { keyFor: (now: Date) => string; maxAgeMs: number; description: string };

export const CATALOG: CatalogJob[] = [
  {
    ...defineJob({
      name: "publish-results",
      sources: [],
      // The rebuild happens after any successful job, this one included.
      run: async () => ({}),
    }),
    keyFor: fiveMinuteKey,
    maxAgeMs: 7 * 24 * 3_600_000,
    description: "Rebuild the stored result history if its inputs changed. Run after a manual data change.",
  },
  {
    ...defineJob({
      name: "nflverse-ingest",
      maxRequests: 10,
      sources: ["nflverse-player-stats", "nflverse-schedules"],
      timeoutMs: 280_000,
      run: async () => {
        const { currentNflSeason, refreshNflHistoryIfDue } = await import("@/lib/nfl/nflverse");
        return { ...(await refreshNflHistoryIfDue(currentNflSeason())) };
      },
    }),
    keyFor: dayKey,
    maxAgeMs: 36 * 3_600_000,
    description: "Download nflverse schedules and weekly player stats (CC-BY-4.0).",
  },
  {
    ...defineJob({
      name: "nflverse-history",
      // Seven release listings, then only new or changed files (at most 7 datasets x 10 seasons).
      maxRequests: 90,
      sources: ["nflverse-release-index", "nflverse-players", "nflverse-schedules", "nflverse-player-stats", "nflverse-team-stats", "nflverse-weekly-rosters", "nflverse-injuries", "nflverse-pbp"],
      timeoutMs: 20 * 60_000,
      run: async () => {
        const { currentNflSeason } = await import("@/lib/nfl/nflverse");
        const { acquireNflverse } = await import("@/lib/history/acquire");
        const summary = await acquireNflverse({ currentSeason: currentNflSeason(), log: (line) => console.log(line) });
        const { syncSchedule } = await import("@/lib/ops/schedule-sync");
        const schedule = await syncSchedule(getSqlClient(), currentNflSeason());
        return { ...summary, unavailable: summary.unavailable.length, schedule };
      },
    }),
    keyFor: hourKey,
    maxAgeMs: 8 * 24 * 3_600_000,
    description: "Download changed nflverse history files to the local analytical store (Parquet), then bring this season's schedule table up to date.",
  },
  {
    ...defineJob({
      name: "independent-forecasts",
      // Reads only the local history files and the frozen parameters: no network.
      sources: [],
      timeoutMs: 10 * 60_000,
      run: async () => {
        const { currentNflSeason } = await import("@/lib/nfl/nflverse");
        const { pgArtifactStore } = await import("@/lib/compute/artifact-store-pg");
        const { runIndependentForecasts } = await import("@/lib/independent/job");
        const sql = getSqlClient();
        const store = pgArtifactStore(sql);
        const season = currentNflSeason();
        const v1 = await runIndependentForecasts({ sql, store, season, log: (line) => console.log(line) });
        // Context model v2 runs on the same week: intelligence artifacts plus its own frozen rows.
        const waiting = v1.status === "waiting";
        // With no next week to forecast yet (between rounds, or after the Super Bowl) finished games are still settled.
        const { settleFinished } = await import("@/lib/ops/settle-finished");
        const finished = v1.status === "ok" ? undefined : await settleFinished(sql, store, season);
        if ((v1.status !== "ok" && !waiting) || !("week" in v1) || typeof v1.week !== "number") return { ...v1, finished, intel: { status: "skipped" } };
        // Scores need no rosters, so they are issued either way. Player pages move on once rosters are in.
        const { runIntelWeek } = await import("@/lib/intel/job");
        const intel = waiting ? { status: "waiting" } : await runIntelWeek({ sql, store, season, week: v1.week, log: (line) => console.log(line) }).catch((error: unknown) => ({ status: "failed", reason: error instanceof Error ? error.message : String(error) }));
        const { runGameWeek } = await import("@/lib/game/job");
        const games = waiting ? { status: "waiting" } : await runGameWeek({ sql, store, season, week: v1.week, log: (line) => console.log(line) }).catch((error: unknown) => ({ status: "failed", reason: error instanceof Error ? error.message : String(error) }));
        const { runGameV2 } = await import("@/lib/game/job-v2");
        const scores = await runGameV2({ sql, store, season, week: v1.week, log: (line) => console.log(line) }).catch((error: unknown) => ({ status: "failed", reason: error instanceof Error ? error.message : String(error) }));
        const { runSimWeek } = await import("@/lib/sim/job");
        // The play simulator needs a projected score, so it follows the score job. The next week is included when it is already scored.
        const sims = [];
        for (const w of [v1.week, v1.week + 1]) sims.push(await runSimWeek({ store, season, week: w, log: (line) => console.log(line) }).catch((error: unknown) => ({ status: "failed", reason: error instanceof Error ? error.message : String(error) })));
        return { ...v1, finished, intel, games, scores, sims };
      },
    }),
    keyFor: hourKey,
    maxAgeMs: 8 * 24 * 3_600_000,
    description: "Settle finished independent forecasts, forecast the next week with the frozen v1 and v2 models, publish them and the week's intelligence for pages, and freeze both before kickoff. Then prepare the week's games for the play simulator.",
  },
  {
    ...defineJob({
      name: "independent-settle",
      // Reads only the local history files: no network.
      sources: [],
      timeoutMs: 5 * 60_000,
      run: async () => {
        const { currentNflSeason } = await import("@/lib/nfl/nflverse");
        const { pgArtifactStore } = await import("@/lib/compute/artifact-store-pg");
        const { settleFinished } = await import("@/lib/ops/settle-finished");
        const sql = getSqlClient();
        return { ...(await settleFinished(sql, pgArtifactStore(sql), currentNflSeason())) };
      },
    }),
    keyFor: hourKey,
    maxAgeMs: 8 * 24 * 3_600_000,
    description: "Grade every finished game for every model without forecasting anything, so results do not wait for the next weekly run.",
  },
  {
    ...defineJob({
      name: "intel-reissue",
      // Reads only the local history files and the frozen parameters: no network.
      sources: [],
      timeoutMs: 10 * 60_000,
      run: async () => {
        const { pgArtifactStore } = await import("@/lib/compute/artifact-store-pg");
        const { readArtifact } = await import("@/lib/compute/artifacts");
        const { runIntelWeek } = await import("@/lib/intel/job");
        const sql = getSqlClient();
        const store = pgArtifactStore(sql);
        // The week already published on Tuesday. Games that have kicked off keep their earlier rows.
        const base = await readArtifact<{ season: number; week: number }>(store, "independent:week", "public");
        if (!base) return { status: "skipped", reason: "No published week to re-issue." };
        const { season, week } = base.value;
        const intel = await runIntelWeek({ sql, store, season, week, reissue: true, log: (line) => console.log(line) });
        // Scores follow the final injury report too. Games that have kicked off keep their earlier score.
        const { runGameV2 } = await import("@/lib/game/job-v2");
        const scores = await runGameV2({ sql, store, season, week, log: (line) => console.log(line) }).catch((error: unknown) => ({ status: "failed", reason: error instanceof Error ? error.message : String(error) }));
        const { runSimWeek } = await import("@/lib/sim/job");
        // The play simulator needs a projected score, so it follows the score job. The next week is included when it is already scored.
        const sims = [];
        for (const w of [week, week + 1]) sims.push(await runSimWeek({ store, season, week: w, log: (line) => console.log(line) }).catch((error: unknown) => ({ status: "failed", reason: error instanceof Error ? error.message : String(error) })));
        return { ...intel, scores, sims };
      },
    }),
    keyFor: hourKey,
    maxAgeMs: 8 * 24 * 3_600_000,
    description: "Re-issue the published week's context model (independent-v3.1) after the final injury report, freezing new rows before kickoff. Earlier rows are kept; the v1, reference and Elo game models are not re-issued. Projected scores (team-score-v2) are re-issued with it, and the play simulator is refitted to them.",
  },
  {
    ...defineJob({
      name: "markets-collect",
      maxRequests: 400,
      sources: ["kalshi-markets"],
      optionalSources: [...PROJECTION_INPUTS, ...CONTEXT_OPTIONAL],
      timeoutMs: 280_000,
      run: async () => {
        if (!liveMarketsEnabled(process.env.HUDDLEMARK_KALSHI_LIVE)) throw new Error("HUDDLEMARK_KALSHI_LIVE is off.");
        const { getFreshMarketOpportunities } = await import("@/lib/markets/service");
        const { persistMarkets } = await import("@/lib/markets/persist");
        const payload = await getFreshMarketOpportunities();
        if (payload.stale || !payload.opportunities.length) return { stored: 0, reason: "no fresh snapshot" };
        const { nextCollectDelayMs } = await import("@/lib/markets/collect-policy");
        const nextDelayMs = nextCollectDelayMs(payload.opportunities.map((m) => m.kickoffAt), new Date());
        return { markets: payload.opportunities.length, ...(await persistMarkets(payload)), nextDelayMs };
      },
    }),
    keyFor: hourKey,
    maxAgeMs: 2 * 3_600_000,
    description: "Kalshi board, external projections and context; writes listings and predictions.",
  },
  {
    ...deskJob,
    keyFor: minuteKey,
    maxAgeMs: 2 * 3_600_000,
    description: "Private version: Kalshi prices against Huddlemark forecasts, paper bets and their settlement.",
  },
  {
    ...defineJob({
      name: "source-mix",
      // Four pages from one site, two from the other. A refusal is final, so there is nothing to retry.
      maxRequests: 8,
      retries: 0,
      sources: [],
      optionalSources: ["fantasypros-projections", "rotoballer-projections"],
      timeoutMs: 180_000,
      run: async (ctx) => {
        const { runSources } = await import("@/lib/desk/learn");
        const { pgArtifactStore } = await import("@/lib/compute/artifact-store-pg");
        return { ...(await runSources({ store: pgArtifactStore(getSqlClient()), active: ctx.activeSources })) };
      },
    }),
    keyFor: minuteKey,
    maxAgeMs: 2 * 24 * 3_600_000,
    description: "Private version: this week's outside projections beside ours, last week graded, weights relearned.",
  },
  {
    ...defineJob({
      name: "source-grading",
      maxRequests: 60,
      sources: ["espn-game-summary"],
      run: async () => {
        const { gradeFinalEspnGames } = await import("@/lib/background/railway-scheduler");
        await gradeFinalEspnGames();
        return {};
      },
    }),
    keyFor: hourKey,
    maxAgeMs: 7 * 24 * 3_600_000,
    description: "Grade stored projections against ESPN box scores.",
  },
  {
    ...defineJob({
      name: "scorecards",
      sources: [],
      run: async () => {
        const { refreshWeeklyScorecards } = await import("@/lib/model/scorecard");
        const { publishSourcesIfDue } = await import("@/lib/read/sources");
        const result = await refreshWeeklyScorecards();
        await publishSourcesIfDue();
        return { result: result as unknown };
      },
    }),
    keyFor: fiveMinuteKey,
    maxAgeMs: 7 * 24 * 3_600_000,
    description: "Lock weekly scorecards and publish source summaries from stored rows.",
  },
  {
    ...defineJob({
      name: "prospective-forecast",
      sources: [],
      run: async () => {
        const permitted = PROJECTION_INPUTS.filter((id) => derivedPermits([id], "store", "owner").ok && derivedPermits([id], "research", "owner").ok);
        if (!permitted.length) {
          return { forecasts: 0, unavailable: "No projection source is permitted for storage and research, so external-consensus forecasts cannot be generated." };
        }
        throw new Error("Snapshot assembly from stored projections is not built yet (Phase 14 with licensed inputs).");
      },
    }),
    keyFor: hourKey,
    maxAgeMs: 24 * 3_600_000,
    description: "Freeze v21 (active) and v20 (shadow) forecasts before kickoff.",
  },
  {
    ...defineJob({
      name: "prospective-settle",
      sources: [],
      run: async () => settleProspective(getSqlClient(), new Date()),
    }),
    keyFor: hourKey,
    maxAgeMs: 24 * 3_600_000,
    description: "Settle prospective forecasts from stored nflverse results.",
  },
];

/**
 * After a job that may have changed stored history, rebuild what pages read from it (skipped when the
 * inputs are unchanged). A failure leaves the last published result and is retried by the next job.
 */
async function published<T extends { status: string }>(run: T, also: string[] = []): Promise<T> {
  if (run.status !== "succeeded" && !also.includes(run.status)) return run;
  try {
    const { publishPerformance } = await import("@/lib/results/published");
    await publishPerformance();
  } catch (error) {
    console.warn("[publish] results not rebuilt:", scrubError(error instanceof Error ? error.message : String(error)));
  }
  return run;
}

export const catalogJob = (name: string) => CATALOG.find((job) => job.name === name) ?? null;

export async function runCatalogJob(name: string, trigger: Trigger, now = new Date()): Promise<RunRecord> {
  const job = catalogJob(name);
  if (!job) throw new Error(`Unknown job ${name}.`);
  // An operator asking again still gets the rebuild check, which does nothing when inputs are unchanged.
  return published(await runJob(job, { trigger, idempotencyKey: job.keyFor(now), env: process.env, store: pgJobStore(getSqlClient()) }), ["skipped"]);
}

/** A scheduler's tick: runs the job only if the refresh plan and the budget say it is due. */
export async function runScheduledJob(name: string) {
  const job = catalogJob(name);
  if (!job) throw new Error(`Unknown job ${name}.`);
  const sql = getSqlClient();
  const now = Date.now();
  const rows = await sql`SELECT kickoff_at FROM nfl_games WHERE kickoff_at BETWEEN ${new Date(now - 3 * 86_400_000)} AND ${new Date(now + 9 * 86_400_000)}`;
  const { level } = await readBudget(sql, process.env);
  return published(await runDue(job, { store: pgJobStore(sql), env: process.env, kickoffs: rows.map((row) => new Date(row.kickoff_at as string)), budget: level }));
}
