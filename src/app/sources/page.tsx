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
const cachedPerformance = unstable_cache(async (season: number) => ({ performance: await getProjectionSourcePerformance(season), generatedAt: new Date().toISOString() }), ["projection-source-summary-v3"], { revalidate: 120 });

export default async function SourcesPage() {
  const now = new Date();
  const season = now.getUTCMonth() < 2
    ? now.getUTCFullYear() - 1
    : now.getUTCFullYear();
  const [saved,report]=await Promise.all([cachedPerformance(season).catch(()=>null),readContextResearchReport().catch(()=>null)]);
  if(!saved)return <><h1 className="text-2xl font-semibold">Sources</h1><p role="status" className="mt-3 rounded-xl border bg-surface p-4 text-sm text-muted">Source performance could not be loaded. Historical grades have not been erased. Reload to retry.</p><ContextResearchPanel report={report}/></>;
  const {performance,generatedAt}=saved;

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
