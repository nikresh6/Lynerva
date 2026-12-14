import { ResultsFullPreview } from "@/components/picks-visual-preview";
import "../picks-home.css";
import type { Metadata } from "next";
import { after } from "next/server";
import { ResultsDashboard } from "@/components/results-dashboard";
import {
  getWeeklyScorecards,
  refreshWeeklyScorecards,
} from "@/lib/model/scorecard";

export const metadata: Metadata = {
  title: "Weekly results",
  description:
    "A permanent weekly record of Huddlemark's top ten frozen NFL market picks, including hits, misses, hypothetical profit, and ROI.",
};

export const dynamic = "force-dynamic";

export default async function ResultsPage() {
  if (process.env.NODE_ENV === "development" && process.env.HUDDLEMARK_VISUAL_PREVIEW === "1") return <ResultsFullPreview />;
  after(async () => {
    try {
      await refreshWeeklyScorecards();
    } catch (error) {
      console.error("Weekly scorecard background refresh failed", error);
    }
  });
  const weeks = await getWeeklyScorecards();
  return <ResultsDashboard weeks={weeks} />;
}
