import "server-only";
import { viewerGate } from "@/lib/access/viewer";
import { PROJECTION_INPUTS } from "@/lib/governance/display";
import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { acquireJobLease } from "@/lib/background/job-lease";
import { getProjectionSourcePerformance } from "@/lib/model/source-performance";
import { currentNflSeason } from "@/lib/nfl/nflverse";
import { sampleData } from "./mode";
import { empty, guarded, ready } from "./types";

export type SourcePerformance = Awaited<ReturnType<typeof getProjectionSourcePerformance>>;
export type SourceProvider = {
  id: string;
  name: string;
  forecasts: number;
  typicalMiss: number | null;
  unit: string;
  weightPct: number | null;
  previousWeightPct: number | null;
};
export type SourceStatistic = { id: string; label: string; providers: SourceProvider[] };
export type SourcesData = { season: number; coverageWeek: number | null; statistics: SourceStatistic[] };

const unitFor = (statistic: string) =>
  statistic.endsWith("yards") ? "yards"
    : statistic === "receptions" ? "catches"
    : statistic.includes("touchdowns") ? "touchdowns"
    : statistic.includes("interceptions") ? "interceptions"
    : statistic.includes("attempts") ? "attempts"
    : "points";
const labelFor = (statistic: string) =>
  statistic.charAt(0).toUpperCase() + statistic.slice(1).replaceAll("_", " ");
const percent = (weight: number | null | undefined) =>
  weight === null || weight === undefined ? null : Math.round(weight * 1000) / 10;

/** Providers are ranked within one statistic only, never across statistics. */
export function toSourcesData(performance: SourcePerformance): SourcesData {
  const names = new Map<string, string>(performance.sources.map((source) => [source.id, source.name]));
  const statistics = new Map<string, SourceProvider[]>();
  for (const row of performance.rows) {
    if (!row.supported) continue;
    const providers = statistics.get(row.statistic) ?? [];
    providers.push({
      id: row.source,
      name: names.get(row.source) ?? row.source,
      forecasts: row.learningSampleSize,
      typicalMiss: row.learningSampleSize > 0 ? Math.round(row.meanAbsoluteError * 10) / 10 : null,
      unit: unitFor(row.statistic),
      weightPct: percent(row.weight ?? row.baselineWeight),
      previousWeightPct: percent(row.previousWeight),
    });
    statistics.set(row.statistic, providers);
  }
  return {
    season: performance.season,
    coverageWeek: performance.coverageWeek,
    statistics: [...statistics].map(([id, providers]) => ({
      id,
      label: labelFor(id),
      providers: providers.sort((a, b) => (a.typicalMiss ?? Infinity) - (b.typicalMiss ?? Infinity)),
    })),
  };
}

const CACHE_ID = "sources:v1";
const NONE = "No source performance has been published yet.";

/** Run by scheduled jobs, so opening the page never aggregates raw rows. */
export async function publishSources(season = currentNflSeason()) {
  const data = toSourcesData(await getProjectionSourcePerformance(season));
  // An empty build means a failed read or a new season; keep the last one.
  if (!data.statistics.length) return false;
  await getDb().execute(sql`
    INSERT INTO market_feed_cache (id, payload, stored_at)
    VALUES (${CACHE_ID}, ${JSON.stringify(data)}::jsonb, now())
    ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, stored_at = excluded.stored_at
  `);
  return true;
}

/** Safe to call from any scheduled job; aggregates at most every six hours. */
export async function publishSourcesIfDue() {
  const lease = await acquireJobLease("sources-publish", 300);
  if (!lease) return;
  try {
    await publishSources();
    await lease.retryAfter(6 * 60 * 60);
  } catch (error) {
    await lease.retryAfter(600).catch(() => undefined);
    console.error("[sources-publish] failed:", error instanceof Error ? error.message : "unknown");
  }
}

export async function loadSources() {
  const sample = await sampleData();
  if (sample) return ready(toSourcesData(sample.samplePerformance), true);
  const gate = await viewerGate(PROJECTION_INPUTS);
  if (!gate.ok) return empty<SourcesData>(gate.message);
  return guarded<SourcesData>("sources", NONE, async () => {
    const [row] = await getDb().execute(sql`SELECT payload FROM market_feed_cache WHERE id = ${CACHE_ID}`);
    const data = (row as { payload?: SourcesData } | undefined)?.payload;
    return data?.statistics?.length ? ready(data) : empty(NONE);
  });
}
