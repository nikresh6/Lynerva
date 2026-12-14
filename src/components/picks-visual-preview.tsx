"use client";

import { useRef, useState } from "react";
import type { PointerEvent, KeyboardEvent } from "react";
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
  { name: "Trey McBride", matchup: "ARI-SF", family: "receptions", label: "Receptions", line: 5.5, price: 50, probability: 56, grade: 72, values: [8, 7, 5, 4, 6] },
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
        sampleSize: 5, recentValues: [...s.values], recentGames:s.values.map((value,j)=>({
        season:2026,week:12-j,value,team:s.matchup.split("-")[0],
        opponent:j===0||j===3?s.matchup.split("-")[1]:["CHI","NYG","MIA","DEN","NYJ"][j],
        ...(s.family==="passing_yards"?{passingAttempts:[38,35,37,29,31][j]}:s.family==="rushing_yards"?{rushingAttempts:[21,19,22,15,16][j]}:{targets:[10,9,11,7,8][j],...(s.family==="receptions"?{receptions:value}:{receptions:[7,6,8,4,5][j]})})
      })) }, factors: ["Illustrative data only"] },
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
].map((bet, index) => {
  const price = [55, 51, 56, 53, 52, 49, 57, 54, 48, 52, 55][index];
  const won = bet.actual > bet.line;
  return { ...bet, id: index, price, won, net: won ? (100 - price) / price : -1 };
});

const gradeBands = [
  { label: "90+", min: 90, max: 100 },
  { label: "80-89", min: 80, max: 89 },
  { label: "70-79", min: 70, max: 79 },
];

const sourceExamples = [
  { name: "Sample source A", count: 48, error: 0.18, priorError: 0.22, weight: 31, prior: 24, reason: "Lower probability forecast error." },
  { name: "Sample source B", count: 48, error: 0.23, priorError: 0.22, weight: 23, prior: 24, reason: "Slightly higher probability forecast error." },
  { name: "Sample source C", count: 48, error: 0.27, priorError: 0.24, weight: 15, prior: 20, reason: "Higher probability forecast error." },
  { name: "Sample source D", count: 48, error: 0.20, priorError: 0.21, weight: 21, prior: 18, reason: "Improved probability forecast error." },
  { name: "Sample source E", count: 48, error: 0.29, priorError: 0.25, weight: 10, prior: 14, reason: "Higher probability forecast error." },
];

const days = ["Start", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const sampleCurve = [0, ...days.slice(1).map((_, day) =>
  Math.round(settled.filter(bet => bet.day <= day).reduce((sum, bet) => sum + bet.net, 0) * 10) / 10
)];

function units(value: number) {
  return (value > 0 ? "+" : "") + value.toFixed(1) + "u";
}

function TrackerPreview() {
  const [point, setPoint] = useState(sampleCurve.length - 1);
  const [tradeDay, setTradeDay] = useState<number | null>(null);
  const lastTap = useRef({ time: 0, index: -1 });
  const min = Math.min(0, ...sampleCurve) - 0.35;
  const max = Math.max(0, ...sampleCurve) + 0.35;
  const x = (index: number) => 14 + index * (292 / (sampleCurve.length - 1));
  const y = (value: number) => 12 + (max - value) / (max - min) * 112;
  const path = sampleCurve.map((value, index) => (index ? "L" : "M") + x(index) + " " + y(value)).join(" ");
  const cumulative = settled.filter(bet => bet.day < point);
  const wins = cumulative.filter(bet => bet.won).length;
  const trades = tradeDay === null ? [] : settled.filter(bet => bet.day === tradeDay - 1);
  function pointAt(event: PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const relative = (event.clientX - rect.left) / rect.width * 320;
    return Math.max(0, Math.min(sampleCurve.length - 1, Math.round((relative - 14) / 292 * (sampleCurve.length - 1))));
  }
  function onPointerUp(event: PointerEvent<SVGSVGElement>) {
    const index = pointAt(event);
    setPoint(index);
    if (event.pointerType !== "mouse") {
      const now = performance.now();
      if (now - lastTap.current.time < 350 && lastTap.current.index === index) {
        setTradeDay(index);
        lastTap.current = { time: 0, index: -1 };
      } else lastTap.current = { time: now, index };
    }
  }
  function onKeyDown(event: KeyboardEvent<SVGSVGElement>) {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "Home" || event.key === "End") {
      event.preventDefault();
      setPoint(current => event.key === "Home" ? 0 : event.key === "End" ? sampleCurve.length - 1 : Math.max(0, Math.min(sampleCurve.length - 1, current + (event.key === "ArrowRight" ? 1 : -1))));
    }
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setTradeDay(point); }
  }
  return (
    <section className="hm-overview-panel hm-tracker-panel" aria-labelledby="hm-tracker-title">
      <div className="hm-overview-heading"><h2 id="hm-tracker-title">Auto Tracker</h2><span className="hm-overview-tag">Simulation</span></div>
      <div className="hm-tracker-summary">
        <div><div className="hm-overview-muted">{days[point]} · cumulative net</div><strong className={sampleCurve[point] < 0 ? "hm-overview-negative" : "hm-overview-accent"}>{units(sampleCurve[point])}</strong></div>
        <div className="hm-tracker-record"><strong>{wins}-{cumulative.length - wins}</strong><span>Settled through {days[point]}</span></div>
      </div>
      <svg className="hm-tracker-chart hm-tracker-interactive" viewBox="0 0 320 136" role="slider" tabIndex={0} aria-label="Inspect simulated performance by day. Press Enter for trades." aria-valuemin={0} aria-valuemax={sampleCurve.length - 1} aria-valuenow={point} aria-valuetext={days[point] + ", " + units(sampleCurve[point])}
        onPointerDown={event => setPoint(pointAt(event))} onPointerMove={event => { if (event.pointerType === "mouse" || event.buttons) setPoint(pointAt(event)); }} onPointerUp={onPointerUp} onDoubleClick={() => setTradeDay(point)} onKeyDown={onKeyDown}>
        <defs><linearGradient id="hm-tracker-glow" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="currentColor" stopOpacity=".22"/><stop offset="100%" stopColor="currentColor" stopOpacity="0"/></linearGradient></defs>
        <path d={path + " L306 132 L14 132 Z"} fill="url(#hm-tracker-glow)" />
        <line x1="14" x2="306" y1={y(0)} y2={y(0)} stroke="currentColor" strokeOpacity=".22" strokeDasharray="3 5" />
        <path className="hm-tracker-line" d={path} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        <line x1={x(point)} x2={x(point)} y1="5" y2="132" stroke="currentColor" strokeOpacity=".4" />
        <circle cx={x(point)} cy={y(sampleCurve[point])} r="8" fill="currentColor" opacity=".18" />
        <circle cx={x(point)} cy={y(sampleCurve[point])} r="4" fill="currentColor" />
      </svg>
      <div className="hm-tracker-days">{days.map((day,index) => <button type="button" key={day} aria-pressed={index === point} onClick={() => setPoint(index)}>{day}</button>)}</div>
      <div className="hm-tracker-footer"><span>Drag or double-tap chart</span><button type="button" onClick={() => setTradeDay(tradeDay === point ? null : point)} aria-expanded={tradeDay !== null}>Trades · {days[point]} ›</button></div>
      {tradeDay !== null && <div className="hm-trade-drawer">
        <div className="hm-overview-heading"><h2>Trades · {days[tradeDay]}</h2><button type="button" aria-label="Close trades" onClick={() => setTradeDay(null)}>×</button></div>
        {trades.length ? trades.map(bet => <div key={bet.id} className="hm-result-bet"><div><strong>{bet.player}</strong><small>Over {bet.line} {bet.prop.toLowerCase()}</small><small>Entry {bet.price}¢ · Grade {bet.grade} · Risk 1u</small></div><div className="hm-result-outcome"><strong className={bet.won ? "hm-overview-accent" : "hm-overview-negative"}>{units(bet.net)}</strong><small>{bet.won ? "Win" : "Loss"} · Final {bet.actual}</small></div></div>) : <p className="hm-overview-note">No simulated settlements on this day.</p>}
      </div>}
      <p className="hm-overview-note">Fictional settlements and entry prices; net returns assume 1u risked, before fees. Not account performance.</p>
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
              <span className="hm-grade-label"><strong>{band.label}</strong><small>Grade</small></span>
              <span className="hm-result-visual"><span className="hm-result-rate">{rate}% <small>hit rate</small></span><span className="hm-result-bar" aria-hidden="true">{bets.map((bet,index) => <span key={bet.id} className={index < wins ? "hm-result-win" : "hm-result-loss"} />)}</span></span>
              <span className="hm-result-record"><strong>{wins}–{bets.length - wins}</strong><small>{bets.length} settled</small></span>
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
  const [sort, setSort] = useState<"change" | "accuracy">("change");
  const [expanded, setExpanded] = useState(false);
  const ordered = [...sourceExamples].sort((a,b) => sort === "change" ? Math.abs(b.weight - b.prior) - Math.abs(a.weight - a.prior) : a.error - b.error);
  return (
    <section className="hm-overview-panel" aria-labelledby="hm-sources-title">
      <div className="hm-overview-heading"><h2 id="hm-sources-title">Projection sources</h2><span className="hm-overview-tag">Sample weights</span></div>
      <div className="hm-source-tabs" aria-label="Sort sample sources"><button type="button" aria-pressed={sort === "change"} onClick={() => setSort("change")}>Biggest changes</button><button type="button" aria-pressed={sort === "accuracy"} onClick={() => setSort("accuracy")}>Best accuracy</button></div>
      {(expanded ? ordered : ordered.slice(0,3)).map(source => {
        const change = source.weight - source.prior;
        return (
          <details className="hm-overview-detail" key={source.name}>
            <summary className="hm-source-summary">
              <div><strong>{source.name}</strong><small>Brier {source.error.toFixed(2)} · {source.count} forecasts</small></div>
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
      <button type="button" className="hm-source-more" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>{expanded ? "Show top 3" : "View all " + sourceExamples.length + " sources"} <span>›</span></button>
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
