/**
 * Operational job runner for collection, settlement and scoring.
 *
 * Every job declares the sources it may call. Before running, each source must be active (collection
 * permitted, owner authorization recorded, runtime switch on) and the mode must allow collection. The
 * job then runs inside a job context, so the outbound policy lets through only its declared sources.
 *
 * Guarantees: one lease per job (no concurrent runs), one success per (job, idempotency key), retries
 * with capped exponential backoff, a timeout per attempt, one run-history row per attempt, and errors
 * scrubbed of connection strings and tokens. Jobs never depend on a page view.
 */
import { randomUUID } from "node:crypto";
import { activationState } from "@/lib/governance/registry";
import { sourceById } from "@/lib/governance/sources";
import { resolveMode } from "@/lib/network-guard";
import { runWithJobContext } from "./job-context";

type Env = Record<string, string | undefined>;
export type Trigger = "schedule" | "operator" | "test";
export type RunStatus = "running" | "succeeded" | "failed" | "blocked" | "skipped";

export type JobRunContext = { signal: AbortSignal; attempt: number; idempotencyKey: string; activeSources: string[] };
export type JobDefinition = {
  name: string;
  /** Sources the job cannot run without. */
  sources: string[];
  /** Sources the job uses when active and reports as missing otherwise (partial provider availability). */
  optionalSources: string[];
  retries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  timeoutMs: number;
  leaseSeconds: number;
  /** Most outbound requests one run may make, retries included. */
  maxRequests: number;
  run: (ctx: JobRunContext) => Promise<Record<string, unknown>>;
};

export function defineJob(input: Partial<JobDefinition> & Pick<JobDefinition, "name" | "sources" | "run">): JobDefinition {
  const job = { optionalSources: [], retries: 2, baseDelayMs: 2_000, maxDelayMs: 60_000, timeoutMs: 120_000, leaseSeconds: 900, maxRequests: 20, ...input };
  // A small server gets more time for the long weekly jobs. The minute jobs keep their limits: they must not overlap a kickoff.
  const slower = job.timeoutMs >= 600_000 ? Math.min(4, Math.max(1, Number(process.env.HUDDLEMARK_SLOWER) || 1)) : 1;
  return { ...job, timeoutMs: job.timeoutMs * slower, leaseSeconds: job.leaseSeconds * slower };
}

export type RunRecord = {
  id: string;
  job: string;
  trigger: Trigger;
  status: RunStatus;
  sources: string[];
  idempotencyKey: string;
  attempt: number;
  startedAt: Date;
  finishedAt: Date | null;
  error: string | null;
  stats: Record<string, unknown>;
};

export interface JobStore {
  acquireLease(job: string, seconds: number): Promise<{ release(): Promise<void> } | null>;
  hasSucceeded(job: string, idempotencyKey: string): Promise<boolean>;
  hasRecorded(job: string, idempotencyKey: string, status: RunStatus): Promise<boolean>;
  /** When the job last ran to an end, succeeding or failing. Blocked and skipped runs do not count. */
  lastAttemptAt(job: string): Promise<Date | null>;
  /** Failed attempts recorded since the job last succeeded. */
  failuresSinceSuccess(job: string): Promise<number>;
  record(run: RunRecord): Promise<void>;
}

/** In-memory store for tests and dry runs. */
export function memoryJobStore() {
  const leases = new Set<string>();
  const runs: RunRecord[] = [];
  return {
    runs,
    async acquireLease(job: string) {
      if (leases.has(job)) return null;
      leases.add(job);
      return { release: async () => void leases.delete(job) };
    },
    async hasSucceeded(job: string, key: string) {
      return runs.some((r) => r.job === job && r.idempotencyKey === key && r.status === "succeeded");
    },
    async hasRecorded(job: string, key: string, status: RunStatus) {
      return runs.some((r) => r.job === job && r.idempotencyKey === key && r.status === status);
    },
    async lastAttemptAt(job: string) {
      return runs.filter((r) => r.job === job && (r.status === "succeeded" || r.status === "failed")).map((r) => r.finishedAt!).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
    },
    async failuresSinceSuccess(job: string) {
      const mine = runs.filter((r) => r.job === job && (r.status === "succeeded" || r.status === "failed"));
      return mine.length - 1 - mine.map((r) => r.status).lastIndexOf("succeeded");
    },
    async record(run: RunRecord) {
      runs.push({ ...run });
    },
  } satisfies JobStore & { runs: RunRecord[] };
}

export function backoffMs(attempt: number, base: number, max: number, random: () => number = Math.random) {
  const exponential = Math.min(max, base * 2 ** (attempt - 1));
  return Math.round(exponential * (1 + 0.2 * random()));
}

export function freshness(lastSuccess: Date | null, maxAgeMs: number, now: Date): "never" | "fresh" | "stale" {
  if (!lastSuccess) return "never";
  return now.getTime() - lastSuccess.getTime() <= maxAgeMs ? "fresh" : "stale";
}

/** Removes connection strings, bearer tokens and long secrets from an error before it is stored or logged. */
export function scrubError(message: string) {
  return message
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s/@]+@[^\s]+/gi, "<connection string removed>")
    .replace(/(bearer|token|key|secret|password)[=: ]+\S+/gi, "$1=<removed>")
    .slice(0, 500);
}

function sourceProblem(id: string, env: Env): string | null {
  const entry = sourceById(id);
  if (!entry) return `${id}: not in the registry`;
  const state = activationState(entry, env);
  return state.active ? null : `${id}: ${state.reason}`;
}

/** Why a job may not start (or null), and which sources it will run with. */
export function preflight(job: JobDefinition, env: Env): { blocked: string | null; active: string[]; unavailable: string[] } {
  const declared = [...job.sources, ...job.optionalSources];
  if (!declared.length) return { blocked: null, active: [], unavailable: [] };
  const mode = resolveMode(env);
  if (mode !== "collection" && mode !== "deployed") return { blocked: `mode ${mode} does not allow collection`, active: [], unavailable: declared };
  const required = job.sources.map((id) => sourceProblem(id, env)).filter(Boolean);
  if (required.length) return { blocked: required.join("; "), active: [], unavailable: declared };
  const unavailable = job.optionalSources.filter((id) => sourceProblem(id, env));
  const active = [...job.sources, ...job.optionalSources.filter((id) => !unavailable.includes(id))];
  if (!job.sources.length && unavailable.length === job.optionalSources.length) {
    return { blocked: `no optional source is active (${unavailable.join(", ")})`, active: [], unavailable };
  }
  return { blocked: null, active, unavailable };
}

export type RunOptions = {
  trigger: Trigger;
  idempotencyKey: string;
  env: Env;
  store: JobStore;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  now?: () => Date;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function withTimeout<T>(ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`timed out after ${ms}ms`));
      controller.abort();
    }, ms);
  });
  try {
    return await Promise.race([fn(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function runJob(job: JobDefinition, options: RunOptions): Promise<RunRecord> {
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? defaultSleep;
  const base = (status: RunStatus, attempt: number, error: string | null, stats: Record<string, unknown> = {}): RunRecord => ({
    id: randomUUID(),
    job: job.name,
    trigger: options.trigger,
    status,
    sources: [...job.sources, ...job.optionalSources],
    idempotencyKey: options.idempotencyKey,
    attempt,
    startedAt: now(),
    finishedAt: now(),
    error,
    stats,
  });

  // A scheduler repeats itself. History keeps one row per key for a blocked job and none for a
  // duplicate, so a frequent tick does not grow the table or wake the database to write.
  const scheduled = options.trigger === "schedule";
  const plan = preflight(job, options.env);
  if (plan.blocked) {
    const run = base("blocked", 1, plan.blocked, { unavailableSources: plan.unavailable });
    if (!(scheduled && (await options.store.hasRecorded(job.name, options.idempotencyKey, "blocked")))) await options.store.record(run);
    return run;
  }
  if (await options.store.hasSucceeded(job.name, options.idempotencyKey)) {
    const run = base("skipped", 1, "already succeeded for this key");
    if (!scheduled) await options.store.record(run);
    return run;
  }
  const lease = await options.store.acquireLease(job.name, job.leaseSeconds);
  if (!lease) return base("skipped", 1, "another run holds the lease");

  const requests = { used: 0, max: job.maxRequests };
  try {
    let last: RunRecord = base("failed", 1, "not run");
    for (let attempt = 1; attempt <= job.retries + 1; attempt += 1) {
      const startedAt = now();
      try {
        const result = await runWithJobContext({ jobId: `${job.name}:${options.idempotencyKey}`, sourceIds: plan.active, requests }, () =>
          withTimeout(job.timeoutMs, (signal) => job.run({ signal, attempt, idempotencyKey: options.idempotencyKey, activeSources: plan.active })),
        );
        const stats = { ...result, ...(requests.used ? { requests: requests.used } : {}), ...(plan.unavailable.length ? { unavailableSources: plan.unavailable } : {}) };
        last = { ...base("succeeded", attempt, null, stats), startedAt };
        await options.store.record(last);
        return last;
      } catch (error) {
        last = { ...base("failed", attempt, scrubError(error instanceof Error ? error.message : String(error)), requests.used ? { requests: requests.used } : {}), startedAt };
        await options.store.record(last);
        if (attempt <= job.retries) await sleep(backoffMs(attempt, job.baseDelayMs, job.maxDelayMs, options.random));
      }
    }
    return last;
  } finally {
    await lease.release();
  }
}

/** Runs jobs one after another; a failure in one never stops the rest. */
export async function runJobs(jobs: JobDefinition[], options: RunOptions) {
  const results: RunRecord[] = [];
  for (const job of jobs) results.push(await runJob(job, options));
  return results;
}
