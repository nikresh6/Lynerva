import { AsyncLocalStorage } from "node:async_hooks";

export type JobStatus = "ok" | "skipped" | "failed";
export type JobMetrics = {
  providers: Record<string, { requests: number; ok: number; errors: number; rateLimited: number; headerMs: number }>;
  counters: Record<string, number>;
  stagesMs: Record<string, number>;
  sampledRssMb: number;
  sampledHeapMb: number;
};
type JobScope = { metrics: JobMetrics; status: JobStatus; reason: string | null };
const storage = new AsyncLocalStorage<JobScope>();
const hosts: Record<string, string> = {
  "external-api.kalshi.com": "kalshi", "api.elections.kalshi.com": "kalshi",
  "site.api.espn.com": "espn", "site.web.api.espn.com": "espn",
  "sports.core.api.espn.com": "espn", "lm-api-reads.fantasy.espn.com": "espn",
  "api.sleeper.com": "sleeper", "www.fantasypros.com": "fantasypros",
  "www.cbssports.com": "cbs", "www.numberfire.com": "numberfire",
  "www.fftoday.com": "fftoday", "www.rotoballer.com": "rotoballer",
  "fantasy.nfl.com": "nfl", "www.covers.com": "covers", "www.dimers.com": "dimers",
  "levy-edge.statsinsider.com.au": "statsinsider", "api.open-meteo.com": "open-meteo",
  "geocoding-api.open-meteo.com": "open-meteo", "api.weather.gov": "nws",
  "github.com": "nflverse", "raw.githubusercontent.com": "nflverse",
  "cdn.jsdelivr.net": "nflverse",
};
export function providerBucket(input: string | URL | Request): string {
  try { return hosts[new URL(typeof input === "string" || input instanceof URL ? input : input.url).hostname] ?? "other"; }
  catch { return "other"; }
}
export function newJobScope(): JobScope {
  return { status: "ok", reason: null, metrics: { providers: {}, counters: {}, stagesMs: {}, sampledRssMb: 0, sampledHeapMb: 0 } };
}
export function runInJobScope<T>(scope: JobScope, task: () => T): T {
  return storage.run(scope, task);
}
export function metricCount(name: string, amount = 1) {
  const scope = storage.getStore();
  if (scope && Number.isFinite(amount)) scope.metrics.counters[name] = (scope.metrics.counters[name] ?? 0) + amount;
}
export function metricMemory() {
  const scope = storage.getStore();
  if (!scope) return;
  const memory = process.memoryUsage();
  scope.metrics.sampledRssMb = Math.max(scope.metrics.sampledRssMb, Math.ceil(memory.rss / 1048576));
  scope.metrics.sampledHeapMb = Math.max(scope.metrics.sampledHeapMb, Math.ceil(memory.heapUsed / 1048576));
}
export function metricOutcome(status: JobStatus, reason: string) {
  const scope = storage.getStore();
  if (scope) { scope.status = status; scope.reason = reason; }
}
export async function timedStage<T>(name: string, task: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try { return await task(); }
  finally {
    const scope = storage.getStore();
    if (scope) scope.metrics.stagesMs[name] = (scope.metrics.stagesMs[name] ?? 0) + Math.round(performance.now() - start);
    metricMemory();
  }
}
// Count actual calls made by instrumented adapters, not logical provider lookups.
// No URL paths, query parameters, request headers, player/user data or response bodies are recorded.
export async function trackedFetch(input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> {
  const scope = storage.getStore();
  if (!scope) return fetch(input, init);
  const provider = providerBucket(input);
  const row = scope.metrics.providers[provider] ??= { requests: 0, ok: 0, errors: 0, rateLimited: 0, headerMs: 0 };
  row.requests++;
  const start = performance.now();
  try {
    const response = await fetch(input, init);
    if (response.ok) row.ok++; else row.errors++;
    if (response.status === 429) row.rateLimited++;
    return response;
  } catch (error) { row.errors++; throw error; }
  finally { row.headerMs += Math.round(performance.now() - start); }
}
// A one-minute ring per fixed job, seven days of bounded operational telemetry.
// No deletes or changes to any research, user or scorecard table.
export function telemetrySlot(epochMs: number) {
  return Math.floor(epochMs / 60000) % (7 * 24 * 60);
}
