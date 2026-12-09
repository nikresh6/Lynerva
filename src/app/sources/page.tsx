import type { Metadata } from "next";
import { unstable_cache } from "next/cache";
import { SourceDashboard } from "@/components/source-dashboard";
import { ContextResearchPanel } from "@/components/context-research-panel";
import { readContextResearchReport } from "@/lib/model/context-research";
import { getProjectionSourcePerformance } from "@/lib/model/source-performance";

export const metadata: Metadata = {
  title: "Projection sources",
  description:
    "See when every NFL projection source updated, how accurately it has performed by stat, and how that changes Huddlemark's model influence.",
};

// Cache only aggregated performance, never the database connection or raw rows.
export const dynamic = "force-dynamic";
const cachedPerformance = unstable_cache(async (season: number) => ({ performance: await getProjectionSourcePerformance(season), generatedAt: new Date().toISOString() }), ["projection-source-summary-v2"], { revalidate: 120 });

export default async function SourcesPage() {
  const now = new Date();
  const season = now.getUTCMonth() < 2
    ? now.getUTCFullYear() - 1
    : now.getUTCFullYear();
  const [{performance,generatedAt},report]=await Promise.all([cachedPerformance(season),readContextResearchReport()]);

  return (
    <><SourceDashboard
      season={performance.season}
      coverageWeek={performance.coverageWeek}
      rows={performance.rows}
      modelRows={performance.modelRows ?? []}
      moneylineRows={performance.moneylineRows}
      sources={performance.sources}
      generatedAt={generatedAt}
    /><ContextResearchPanel report={report}/></>
  );
}
