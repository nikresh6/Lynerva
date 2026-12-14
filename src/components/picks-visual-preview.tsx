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

// Independent, synthetic settled examples for the weekly overview. No account or market writes.
const settled = [
  { player: "Josh Allen", prop: "Passing yards", line: 250.5, actual: 274, grade: 95, day: 0 },
  { player: "Puka Nacua", prop: "Receiving yards", line: 72.5, actual: 91, grade: 93, day: 3 },
  { player: "Ja'Marr Chase", prop: "Receptions", line: 6.5, actual: 5, grade: 92, day: 5 },
  { player: "Saquon Barkley", prop: "Rushing yards", line: 85.5, actual: 103, grade: 91, day: 6 },
  { player: "Lamar Jackson", prop: "Rushing yards", line: 42.5, actual: 38, grade: 88, day: 0 },
  { player: "Justin Jefferson", prop: "Receiving yards", line: 78.5, actual: 95, grade: 86, day: 3 },
  { player: "Josh Allen", prop: "Rushing yards", line: 28.5, actual: 22, grade: 84, day: 5 },
  { player: "Puka Nacua", prop: "Receptions", line: 5.5, actual: 7, grade: 81, day: 6 },
  { player: "Saquon Barkley", prop: "Receptions", line: 2.5, actual: 2, grade: 78, day: 3 },
  { player: "Lamar Jackson", prop: "Passing yards", line: 220.5, actual: 244, grade: 75, day: 5 },
  { player: "Ja'Marr Chase", prop: "Receiving yards", line: 80.5, actual: 74, grade: 73, day: 6 },
].map((bet, index) => ({ ...bet, id: index, won: bet.actual > bet.line }));

const gradeBands = [
  { label: "90+", min: 90, max: 100 },
  { label: "80-89", min: 80, max: 89 },
  { label: "Below 80", min: 0, max: 79 },
];

const sourceExamples = [
  { name: "Sample source A", count: 48, error: 0.18, priorError: 0.22, weight: 42, prior: 36, reason: "Lower probability forecast error over the evaluation sample." },
  { name: "Sample source B", count: 48, error: 0.23, priorError: 0.22, weight: 33, prior: 34, reason: "Slightly higher error in the evaluation sample." },
  { name: "Sample source C", count: 48, error: 0.27, priorError: 0.24, weight: 25, prior: 30, reason: "Higher forecast error in the evaluation sample." },
];

const days = ["Start", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const sampleCurve = [0, ...days.slice(1).map((_, day) =>
  Math.round(settled.filter(bet => bet.day <= day).reduce((sum, bet) => sum + (bet.won ? 0.8 : -1), 0) * 10) / 10
)];

function units(value: number) {
  return (value > 0 ? "+" : "") + value.toFixed(1) + "u";
}

function TrackerPreview() {
  const [point, setPoint] = useState(sampleCurve.length - 1);
  const min = Math.min(0, ...sampleCurve) - 0.35;
  const max = Math.max(0, ...sampleCurve) + 0.35;
  const x = (index: number) => 14 + index * (292 / (sampleCurve.length - 1));
  const y = (value: number) => 12 + (max - value) / (max - min) * 90;
  const path = sampleCurve.map((value, index) => (index ? "L" : "M") + x(index) + " " + y(value)).join(" ");
  const wins = settled.filter(bet => bet.won).length;
  return (
    <section className="hm-overview-panel" aria-labelledby="hm-tracker-title">
      <div className="hm-overview-heading"><h2 id="hm-tracker-title">Auto Tracker</h2><span className="hm-overview-tag">Simulation</span></div>
      <div className="hm-tracker-summary">
        <div><div className="hm-overview-muted">{days[point]} · cumulative net</div><strong className={sampleCurve[point] < 0 ? "hm-overview-negative" : "hm-overview-accent"}>{units(sampleCurve[point])}</strong></div>
        <div className="hm-tracker-record"><strong>{wins}-{settled.length - wins}</strong><span>Settled record</span></div>
      </div>
      <svg className="hm-tracker-chart" viewBox="0 0 320 112" role="img" aria-label={"Illustrative cumulative net units from " + units(sampleCurve[0]) + " to " + units(sampleCurve[sampleCurve.length - 1])}>
        <path d={path + " L306 106 L14 106 Z"} fill="currentColor" opacity=".07" />
        <line x1="14" x2="306" y1={y(0)} y2={y(0)} stroke="currentColor" strokeOpacity=".35" strokeDasharray="4 5" />
        <path d={path} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        <line x1={x(point)} x2={x(point)} y1="9" y2="106" stroke="currentColor" strokeOpacity=".35" />
        <circle cx={x(point)} cy={y(sampleCurve[point])} r="4.5" fill="currentColor" />
      </svg>
      <div className="hm-tracker-days" aria-hidden="true">{days.map(day => <span key={day}>{day}</span>)}</div>
      <input className="hm-tracker-scrub" type="range" min={0} max={sampleCurve.length - 1} value={point} onChange={event => setPoint(Number(event.target.value))} aria-label="Inspect simulated tracker by day" aria-valuetext={days[point] + ", " + units(sampleCurve[point])} />
      <p className="hm-overview-note">Illustrative settled results, assuming 1u risked and 0.8u net per win. Not account performance.</p>
    </section>
  );
}

function ResultsPreview() {
  return (
    <section className="hm-overview-panel" aria-labelledby="hm-results-title">
      <div className="hm-overview-heading"><h2 id="hm-results-title">Results by grade</h2><span className="hm-overview-tag">This week</span></div>
      <p className="hm-overview-note">Tap a grade range to inspect its settled examples.</p>
      {gradeBands.map(band => {
        const bets = settled.filter(bet => bet.grade >= band.min && bet.grade <= band.max);
        const wins = bets.filter(bet => bet.won).length;
        const rate = bets.length ? Math.round(wins / bets.length * 100) : 0;
        return (
          <details className="hm-overview-detail" key={band.label}>
            <summary className="hm-result-summary">
              <span className="hm-grade-label">{band.label}</span>
              <span className="hm-result-bar" aria-hidden="true"><span style={{ width: rate + "%" }} /></span>
              <span className="hm-result-record"><strong>{wins}-{bets.length - wins}</strong><small>{rate}% · {bets.length} settled</small></span>
              <span className="hm-detail-chevron" aria-hidden="true">›</span>
            </summary>
            <div className="hm-result-list">
              {bets.map(bet => <div className="hm-result-bet" key={bet.id}>
                <div><strong>{bet.player}</strong><small>Over {bet.line} {bet.prop.toLowerCase()} · Grade {bet.grade}</small></div>
                <div className="hm-result-outcome"><strong className={bet.won ? "hm-overview-accent" : "hm-overview-negative"}>{bet.won ? "Win" : "Loss"}</strong><small>Final {bet.actual}</small></div>
              </div>)}
            </div>
          </details>
        );
      })}
    </section>
  );
}

function SourcesPreview() {
  return (
    <section className="hm-overview-panel" aria-labelledby="hm-sources-title">
      <div className="hm-overview-heading"><h2 id="hm-sources-title">Projection sources</h2><span className="hm-overview-tag">Sample weights</span></div>
      <p className="hm-overview-note">Tap a source for its sample accuracy and weight history.</p>
      {sourceExamples.map(source => {
        const change = source.weight - source.prior;
        return (
          <details className="hm-overview-detail" key={source.name}>
            <summary className="hm-source-summary">
              <div><strong>{source.name}</strong><small>{source.count} scored forecasts</small></div>
              <div className="hm-source-weight"><strong>{source.weight}%</strong><small className={change > 0 ? "hm-overview-accent" : "hm-overview-negative"}>{change > 0 ? "+" : ""}{change}pp</small></div>
              <span className="hm-detail-chevron" aria-hidden="true">›</span>
            </summary>
            <div className="hm-source-detail">
              <div className="hm-source-weight-track"><span style={{ width: source.weight + "%" }} /></div>
              <div className="hm-source-metrics"><span>Previous weight <strong>{source.prior}%</strong></span><span>Brier score <strong>{source.priorError.toFixed(2)} → {source.error.toFixed(2)}</strong></span></div>
              <p>{source.reason} Lower Brier scores indicate more accurate probability forecasts.</p>
              <p>Illustrative weight adjustment only. No actual model weights are changed.</p>
            </div>
          </details>
        );
      })}
    </section>
  );
}

export function PicksVisualPreview() {
  const [query, setQuery] = useState("");
  const [family, setFamily] = useState<MarketFamily | "all">("all");
  const rows = sampleMarkets.filter(market =>
    (family === "all" || market.canonical?.family === family) &&
    (market.marketTitle + " " + market.eventTitle).toLowerCase().includes(query.trim().toLowerCase())
  );
  return (
    <div className="hm-home-preview">
      <div className="hm-home-week">
        <div><div className="hm-home-kicker">NFL · Weekly overview</div><h1>This week</h1></div>
        <span className="hm-home-preview-label" role="status" title="All picks, results, tracker and source data are illustrative. No account or database is connected.">Sample preview</span>
      </div>
      <div className="hm-home-grid">
        <div className="hm-home-picks">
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
          <MarketTable markets={rows} emptyMessage="No sample cards match your filters." visualPreview compact />
        </div>
        <div className="hm-home-overview">
          <TrackerPreview />
          <ResultsPreview />
          <SourcesPreview />
        </div>
      </div>
      <p className="hm-home-disclaimer">All picks, settled examples, performance and source weights shown here are fictional presentation data. The score ticker is separate. No live tracking, trading or model changes occur.</p>
    </div>
  );
}
