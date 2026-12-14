"use client";

import { useState } from "react";
import type { MarketFamily, MarketOpportunity } from "@/lib/markets/types";
import { MarketTable } from "./market-table";

// Illustrative presentation data only. Never passed to market APIs or persistence.
const specimens = [
  { name: "Josh Allen", matchup: "BUF-KC", family: "passing_yards", label: "Passing yards", line: 245.5, price: 47, probability: 59, grade: 88, values: [270, 218, 283, 310, 247] },
  { name: "Puka Nacua", matchup: "LAR-SEA", family: "receiving_yards", label: "Receiving yards", line: 74.5, price: 51, probability: 63, grade: 84, values: [92, 66, 118, 83, 101] },
  { name: "Ja'Marr Chase", matchup: "CIN-BAL", family: "receptions", label: "Receptions", line: 5.5, price: 49, probability: 58, grade: 81, values: [6, 9, 4, 7, 8] },
  { name: "Saquon Barkley", matchup: "PHI-DAL", family: "rushing_yards", label: "Rushing yards", line: 89.5, price: 54, probability: 62, grade: 78, values: [105, 77, 121, 99, 86] },
  { name: "Lamar Jackson", matchup: "BAL-CIN", family: "rushing_yards", label: "Rushing yards", line: 39.5, price: 46, probability: 53, grade: 74, values: [44, 35, 63, 42, 51] },
  { name: "Justin Jefferson", matchup: "MIN-DET", family: "receiving_yards", label: "Receiving yards", line: 79.5, price: 53, probability: 58, grade: 68, values: [88, 61, 115, 76, 96] },
] as const;

const sampleMarkets: MarketOpportunity[] = specimens.map((s, i) => {
  const hits = s.values.filter(value => value >= s.line).length;
  const id = "visual-sample-" + i;
  return {
    platform: "kalshi", platformMarketId: id, platformOutcomeId: id,
    eventTitle: s.matchup, marketTitle: s.name + " " + s.line + " " + s.label,
    outcomeLabel: "Over", resolutionRules: null, status: "open", isLive: false,
    yesBidBps: null, yesAskBps: s.price * 100, noBidBps: null, noAskBps: null,
    lastPriceBps: null, liquidityCents: null, volumeCents: null,
    closesAt: null, updatedAt: "2026-12-01T12:00:00Z", sourceUrl: "#",
    canonical: { key: id, family: s.family, statistic: s.family, direction: "over",
      threshold: s.line, subject: s.name, matchup: s.matchup, settlementDate: null,
      regulationOnly: null, parseConfidence: "high" },
    model: { probabilityBps: s.probability * 100, reliabilityBps: 0, version: "visual-fixture",
      evidence: { last5Hits: hits, last10Hits: hits, seasonHits: hits, seasonGames: 5,
        sampleSize: 5, recentValues: [...s.values] }, factors: ["Illustrative data only"] },
    recommendedSide: "yes", recommendedProbabilityBps: s.probability * 100,
    executablePriceBps: s.price * 100, edgeBps: (s.probability - s.price) * 100,
    expectedRoi: null, riskReturn: (100 - s.price) / s.price,
    spreadBps: null, opportunityScore: null, lynervaScore: s.grade,
    scoreBreakdown: null, freshness: "unavailable", discrepancyBps: null,
    equivalentPlatform: null, arbitrage: null,
  };
});

export function PicksVisualPreview() {
  const [query, setQuery] = useState("");
  const [family, setFamily] = useState<MarketFamily | "all">("all");
  const rows = sampleMarkets.filter(market =>
    (family === "all" || market.canonical?.family === family) &&
    (market.marketTitle + " " + market.eventTitle).toLowerCase().includes(query.trim().toLowerCase())
  );
  return (
    <div className="space-y-4">
      <div role="status" className="rounded-xl border border-warning/30 bg-warning-bg px-4 py-3 text-xs text-warning">
        Local visual preview. All matchup, price, grade and history values are illustrative, not current markets or model outputs. No database is connected.
      </div>
      <div className="filter-dock premium-panel flex flex-wrap gap-2 rounded-2xl p-2.5">
        <input aria-label="Search sample players" value={query} onChange={event => setQuery(event.target.value)}
          placeholder="Search players, teams or stats" className="min-w-0 flex-1 rounded-lg border bg-surface px-3 text-sm" />
        <select aria-label="Sample market type" value={family} onChange={event => setFamily(event.target.value as MarketFamily | "all")}
          className="rounded-lg border bg-surface px-3 text-xs">
          <option value="all">All markets</option>
          <option value="passing_yards">Passing yards</option>
          <option value="rushing_yards">Rushing yards</option>
          <option value="receiving_yards">Receiving yards</option>
          <option value="receptions">Receptions</option>
        </select>
      </div>
      <div className="text-xs text-muted">{rows.length} sample props · Visual review only</div>
      <MarketTable markets={rows} emptyMessage="No sample cards match your filters." visualPreview compact />
    </div>
  );
}
