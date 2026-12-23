/**
 * When each kind of work is worth doing, from how close the games are and how much budget is left.
 * A scheduled tick asks `runDue`; if nothing is due it writes nothing. Jobs that only a person should
 * start (model training, explanations) have no rule and are never scheduled.
 */
import type { BudgetLevel, Priority } from "./budget";
import { preflight, runJob, type JobDefinition, type JobStore, type RunRecord } from "./jobs";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** A week of games ahead counts as in season. */
const SEASON_HORIZON = 8 * DAY;

/** ms until the next kickoff and since the last one; Infinity when there is none. */
type Timing = { until: number; since: number };
type Rule = { priority: Priority; every: (t: Timing) => [number | null, string] };

const inSeason = (t: Timing) => t.until <= SEASON_HORIZON || t.since <= 2 * DAY;
const OFF = "no games soon";

export const RULES: Record<string, Rule> = {
  "markets-collect": { priority: "normal", every: (t) => {
    if (t.since <= 4 * HOUR) return [5 * MIN, "games in progress"];
    if (t.until > SEASON_HORIZON) return [null, OFF];
    if (t.until <= 6 * HOUR) return [5 * MIN, "kickoff within 6 hours"];
    return t.until <= 2 * DAY ? [15 * MIN, "kickoff within 2 days"] : [HOUR, "game week"];
  } },
  // Owner-only prices and paper bets. Bets depend on it, so a budget squeeze slows it but never stops it silently.
  "desk-collect": { priority: "normal", every: (t) => {
    // Paper bets and closing grades are saved in the last minutes, so prices are read once a minute then.
    if (t.until <= 12 * MIN) return [MIN, "kickoff within 12 minutes"];
    if (t.until <= 3 * HOUR) return [5 * MIN, "kickoff within 3 hours"];
    if (t.until <= 2 * DAY || t.since <= 8 * HOUR) return [10 * MIN, "game days"];
    return t.until <= SEASON_HORIZON ? [30 * MIN, "game week"] : t.since <= 3 * DAY ? [6 * HOUR, "settling finished games"] : [null, OFF];
  } },
  // Owner-only outside projections: a handful of pages. Kept out of the last minutes, which belong to the bets.
  "source-mix": { priority: "low", every: (t) => {
    if (t.until <= 15 * MIN) return [null, "paper bets are being saved"];
    if (t.until > SEASON_HORIZON) return [null, OFF];
    return t.until <= 12 * HOUR ? [6 * HOUR, "game day"] : [DAY, "game week"];
  } },
  scorecards: { priority: "essential", every: (t) => {
    if (t.until <= 10 * MIN || t.since <= 10 * MIN) return [4 * MIN, "pick lock window"];
    if (t.until <= 12 * HOUR || t.since <= 12 * HOUR) return [HOUR, "game day"];
    return inSeason(t) ? [6 * HOUR, "game week"] : [DAY, OFF];
  } },
  "nflverse-ingest": { priority: "normal", every: (t) => (inSeason(t) ? [DAY, "in season"] : [7 * DAY, "offseason"]) },
  "source-grading": { priority: "normal", every: (t) => (t.since >= 3.5 * HOUR && t.since <= 2 * DAY ? [HOUR, "games just finished"] : [null, "no finished games to grade"]) },
  "prospective-forecast": { priority: "essential", every: (t) => (t.until <= 2 * DAY ? [6 * HOUR, "kickoff within 2 days"] : [null, OFF]) },
  "prospective-settle": { priority: "normal", every: (t) => (t.since <= 3 * DAY ? [6 * HOUR, "games recently finished"] : [DAY, "idle"]) },
  // Context feeds. No job collects them yet (Phase 14); these are the cadences one must follow.
  injuries: { priority: "normal", every: (t) => (!inSeason(t) ? [null, OFF] : t.until <= 3 * HOUR ? [10 * MIN, "kickoff within 3 hours"] : [HOUR, "game week"]) },
  news: { priority: "low", every: (t) => (!inSeason(t) ? [null, OFF] : t.until <= 3 * HOUR ? [15 * MIN, "kickoff within 3 hours"] : [30 * MIN, "game week"]) },
  weather: { priority: "low", every: (t) => (!inSeason(t) ? [null, OFF] : t.until <= 3 * HOUR ? [15 * MIN, "kickoff within 3 hours"] : t.until <= DAY ? [30 * MIN, "kickoff within a day"] : [3 * HOUR, "game week"]) },
  "depth-charts": { priority: "low", every: (t) => (inSeason(t) ? [DAY, "in season"] : [null, OFF]) },
};

export type PlanInput = { now: Date; kickoffs: Date[]; budget: BudgetLevel };
export type Plan = { intervalMs: number | null; reason: string };

export function refreshPlan(job: string, { now, kickoffs, budget }: PlanInput): Plan {
  const rule = RULES[job];
  if (!rule) return { intervalMs: null, reason: "started by a person only" };
  const gaps = kickoffs.map((k) => k.getTime() - now.getTime());
  const [every, reason] = rule.every({ until: Math.min(Infinity, ...gaps.filter((g) => g > 0)), since: Math.min(Infinity, ...gaps.filter((g) => g <= 0).map((g) => -g)) });
  if (every === null || rule.priority === "essential" || budget === "normal") return { intervalMs: every, reason };
  if (budget === "essential-only" || (budget === "pause-low" && rule.priority === "low")) return { intervalMs: null, reason: "paused to stay within budget" };
  return { intervalMs: every * 2, reason: `${reason}, slowed to stay within budget` };
}

export type DataState = "fresh" | "stale" | "unavailable" | "paused";

/** What a screen may say about a value's age. Old data is never called fresh or live. */
export function dataState({ asOf, intervalMs, permitted, now }: { asOf: Date | null; intervalMs: number | null; permitted: boolean; now: Date }): DataState {
  if (!permitted) return "paused";
  if (!asOf) return "unavailable";
  if (intervalMs === null) return "paused";
  return now.getTime() - asOf.getTime() <= intervalMs * 1.5 ? "fresh" : "stale";
}

export type DueOptions = { store: JobStore; env: Record<string, string | undefined>; kickoffs: Date[]; budget: BudgetLevel; now?: () => Date };

/** One scheduled tick for one job: runs it only when its interval has passed. Writes nothing otherwise. */
export async function runDue(job: JobDefinition, { store, env, kickoffs, budget, now = () => new Date() }: DueOptions): Promise<Pick<RunRecord, "job" | "status" | "error" | "attempt" | "stats">> {
  const at = now();
  const { intervalMs, reason } = refreshPlan(job.name, { now: at, kickoffs, budget });
  const skip = (error: string) => ({ job: job.name, status: "skipped" as const, error, attempt: 0, stats: {} });
  if (intervalMs === null) return skip(`paused: ${reason}`);
  // A blocked job stays blocked until someone changes its configuration, so one note a day is enough.
  if (preflight(job, env).blocked) return runJob(job, { trigger: "schedule", idempotencyKey: `blocked:${at.toISOString().slice(0, 10)}`, env, store, now });
  const last = await store.lastAttemptAt(job.name);
  // Retries are bounded within one run. Across runs, the wait doubles from the second failed run, up
  // to two hours, so a source that is down or refusing us is not asked on every tick. Essential work
  // (locking picks before kickoff) cannot be done later, so it keeps its own pace.
  const failures = last && RULES[job.name]!.priority !== "essential" ? await store.failuresSinceSuccess(job.name) : 0;
  const failedRuns = Math.floor(failures / (job.retries + 1));
  const wait = Math.min(intervalMs * 2 ** Math.max(0, failedRuns - 1), Math.max(intervalMs, 2 * HOUR));
  // A tenth of slack, so a tick that arrives a little early is not pushed a whole interval out.
  if (last && at.getTime() - last.getTime() < wait - intervalMs * 0.1) return skip(failures ? "waiting after failures" : "not due");
  return runJob(job, { trigger: "schedule", idempotencyKey: `${intervalMs}:${Math.floor(at.getTime() / (intervalMs * 0.9))}`, env, store, now });
}
