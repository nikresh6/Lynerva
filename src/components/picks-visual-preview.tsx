"use client";

import { useEffect, useRef, useState } from "react";
import type { PointerEvent, KeyboardEvent } from "react";
import type { MarketFamily, MarketOpportunity } from "@/lib/markets/types";
import { BetLab, MarketTable } from "./market-table";
import { BetContextInsights } from "./bet-context-insights";
import { SubjectVisual } from "./subject-visual";
import { usePlayerVisuals } from "./player-visuals";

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

function TrackerPreview({ full = false }: { full?: boolean }) {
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
      <div className="hm-overview-heading"><h2 id="hm-tracker-title">{full ? "Performance history" : <a href="/auto-tracker">Auto Tracker ›</a>}</h2><span className="hm-overview-tag">Simulation</span></div>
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
      <div className="hm-tracker-footer"><span>Drag or double-tap chart</span>{full ? <button type="button" onClick={() => setTradeDay(tradeDay === point ? null : point)} aria-expanded={tradeDay !== null}>Trades · {days[point]} ›</button> : <a href="/auto-tracker">View tracker ›</a>}</div>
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
      <p className="hm-overview-note">Select a grade range to see its full record.</p>
      {gradeBands.map(band => {
        const bets = settled.filter(bet => bet.grade >= band.min && bet.grade <= band.max);
        const wins = bets.filter(bet => bet.won).length;
        const rate = bets.length ? Math.round(wins / bets.length * 100) : 0;
        return (
          <a href={"/results#grade-"+band.min} className="hm-page-row hm-result-summary" key={band.label}>
              <span className="hm-grade-label"><strong>{band.label}</strong><small>Grade</small></span>
              <span className="hm-result-visual"><span className="hm-result-rate">{rate}% <small>hit rate</small></span><span className="hm-result-bar" aria-hidden="true">{bets.map((bet,index) => <span key={bet.id} className={index < wins ? "hm-result-win" : "hm-result-loss"} />)}</span></span>
              <span className="hm-result-record"><strong>{wins}–{bets.length - wins}</strong><small>{bets.length} settled</small></span>
              <span className="hm-detail-chevron" aria-hidden="true">›</span>
          </a>
        );
      })}
    </section>
  );
}

function SourcesPreview({ full = false }: { full?: boolean }) {
  const [sort, setSort] = useState<"change" | "accuracy">("change");
  const ordered = [...sourceExamples].sort((a,b) => sort === "change" ? Math.abs(b.weight - b.prior) - Math.abs(a.weight - a.prior) : a.error - b.error);
  return (
    <section className="hm-overview-panel" aria-labelledby="hm-sources-title">
      <div className="hm-overview-heading"><h2 id="hm-sources-title">{full ? "Provider performance" : <a href="/sources">Projection sources ›</a>}</h2><span className="hm-overview-tag">Sample weights</span></div>
      <div className="hm-source-tabs" aria-label="Sort sample sources"><button type="button" aria-pressed={sort === "change"} onClick={() => setSort("change")}>Biggest changes</button><button type="button" aria-pressed={sort === "accuracy"} onClick={() => setSort("accuracy")}>Best accuracy</button></div>
      {(full ? ordered : ordered.slice(0,3)).map(source => {
        const change = source.weight - source.prior;
        return (
          <details className="hm-overview-detail" key={source.name}>
            <summary className="hm-source-summary">
              <div><strong>{source.name}</strong><small>Accuracy rank {sourceExamples.slice().sort((a,b)=>a.error-b.error).findIndex(s=>s.name===source.name)+1} of {sourceExamples.length} · {source.count} forecasts</small></div>
              <div className="hm-source-weight"><strong>{source.weight}%</strong><small className={change > 0 ? "hm-overview-accent" : "hm-overview-negative"}>{change > 0 ? "+" : ""}{change}pp</small></div>
              <span className="hm-detail-chevron" aria-hidden="true">›</span>
            </summary>
            <div className="hm-source-detail">
              <div className="hm-source-weight-track"><span style={{ width: source.weight + "%" }} /></div>
              <div className="hm-source-metrics"><span>Previous weight <strong>{source.prior}%</strong></span><span>Forecast performance <strong>{source.error<source.priorError?"Improved":source.error>source.priorError?"Declined":"Unchanged"}</strong></span></div>
              <p>{source.error<source.priorError?"Probability forecasts improved versus the previous period.":source.error>source.priorError?"Probability forecasts were less accurate than in the previous period.":"Probability forecast accuracy was unchanged."}</p>
              <p>Illustrative weight adjustment only. No actual model weights are changed.</p>
            </div>
          </details>
        );
      })}
      {!full && <a href="/sources" className="hm-source-more">View all {sourceExamples.length} sources <span>›</span></a>}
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

function ResearchPage({ title, kicker, description, children }: {title:string; kicker:string; description:string; children:React.ReactNode}) {
  return <section className="hm-picks hm-detail-page">
    <header className="hm-detail-page-head"><div><p className="hm-picks-kicker">{kicker}</p><h1>{title}</h1><p>{description}</p></div><span className="hm-home-preview-label">Sample preview</span></header>
    {children}<p className="hm-home-disclaimer">Fictional presentation data only. No account activity, live trades, real player statistics or model changes.</p>
  </section>;
}
function StatStrip({items}:{items:{label:string;value:string;sub?:string}[]}) {
  return <div className="hm-stat-strip hm-inline-stats">{items.map(item=><div key={item.label}><span>{item.label}</span><strong>{item.value}</strong>{item.sub&&<small>{item.sub}</small>}</div>)}</div>;
}
function SampleTradeRows({bets}:{bets:typeof settled}) {
  return <div>{bets.map(bet=><div className="hm-detail-trade" key={bet.id}><div className="hm-detail-grade">{bet.grade}</div><div><strong>{bet.player}</strong><small>Over {bet.line} {bet.prop.toLowerCase()} · {days[bet.day+1]} · {bet.price}¢ entry</small></div><div className="hm-trade-final"><strong>{bet.actual}</strong><small>Final</small></div><div className="hm-result-outcome"><strong className={bet.won?"hm-overview-accent":"hm-overview-negative"}>{units(bet.net)}</strong><small>{bet.won?"Hit":"Miss"}</small></div></div>)}</div>;
}
const totalWins = settled.filter(b=>b.won).length;
const netUnits = settled.reduce((sum,b)=>sum+b.net,0);
export function TrackerFullPreview(){
  const [filter,setFilter]=useState("all");
  const [minimum,setMinimum]=useState("70");
  const eligible=settled.filter(b=>b.grade>=Number(minimum));
  const visible=eligible.filter(b=>filter==="all"||(filter==="hit"?b.won:!b.won));
  return <ResearchPage title="Auto Tracker" kicker="Model performance" description="Follow the hypothetical record of automatically captured picks.">
    <StatStrip items={[{label:"Net return",value:units(netUnits),sub:"All sample settlements"},{label:"Settled",value:String(settled.length)},{label:"Hit rate",value:Math.round(totalWins/settled.length*100)+"%"},{label:"ROI",value:(netUnits/settled.length*100).toFixed(1)+"%",sub:"Before fees"}]}/>
    <div className="hm-detail-columns"><div><TrackerPreview full/></div><section className="hm-overview-panel"><div className="hm-overview-heading"><h2>Tracking record</h2><span className="hm-overview-tag">This week</span></div><p className="hm-overview-note">All entries are hypothetical, with one unit risked per settled pick.</p><div className="hm-detail-controls"><label>Grade <select value={minimum} onChange={e=>setMinimum(e.target.value)}><option value="0">All grades</option><option value="70">70+</option><option value="80">80+</option><option value="90">90+</option></select></label><label>Outcome <select value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All</option><option value="hit">Hits</option><option value="miss">Misses</option></select></label></div><p className="hm-overview-note">{visible.length} matching settlements · {units(visible.reduce((s,b)=>s+b.net,0))}</p><SampleTradeRows bets={visible}/></section></div>
  </ResearchPage>;
}
export function ResultsFullPreview(){
  const [outcome,setOutcome]=useState("all");
  const [grade,setGrade]=useState("all");
  const bands=[...gradeBands,{label:"Below 70",min:0,max:69}];
  useEffect(()=>{
    const sync=()=>{const match=window.location.hash.match(/^#grade-(90|80|70|0)$/);if(match)setGrade(match[1]);};
    sync();window.addEventListener("hashchange",sync);return()=>window.removeEventListener("hashchange",sync);
  },[]);
  const gradeBets=settled.filter(b=>grade==="all"||bands.some(g=>String(g.min)===grade&&b.grade>=g.min&&b.grade<=g.max));
  const shown=gradeBets.filter(b=>outcome==="all"||(outcome==="hit"?b.won:!b.won)).sort((a,b)=>b.day-a.day||b.grade-a.grade);
  const cumulative=[0,...Array.from({length:7},(_,day)=>settled.filter(b=>b.day<=day).reduce((sum,b)=>sum+b.net,0))];
  const low=Math.min(0,...cumulative),high=Math.max(0,...cumulative),range=Math.max(.1,high-low);
  const px=(i:number)=>8+i* (464/(cumulative.length-1));
  const py=(v:number)=>12+(high-v)/range*88;
  const line=cumulative.map((v,i)=>px(i)+","+py(v)).join(" ");
  return <ResearchPage title="Results" kicker="Weekly record" description="Every settled pick. See the outcome, not just the prediction.">
    <div className="hm-results-hero">
      <div className="hm-results-total"><span className="hm-results-caption">Net result · This week</span><strong className={netUnits>=0?"hm-overview-accent":"hm-overview-negative"}>{units(netUnits)}</strong><span className="hm-results-caption">Before fees · 1 unit risked per pick</span><div className="hm-results-facts"><div><b>{Math.round(totalWins/settled.length*100)}%</b><span>Hit rate</span></div><div><b>{totalWins}–{settled.length-totalWins}</b><span>Win–loss</span></div><div><b>{settled.length}</b><span>Settled</span></div></div></div>
      <div className="hm-results-curve"><svg viewBox="0 0 480 112" role="img" aria-label="Illustrative cumulative weekly net results"><line x1="8" x2="472" y1={py(0)} y2={py(0)} stroke="currentColor" strokeOpacity=".25" strokeDasharray="4 5"/><polyline points={line} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"/><circle cx={px(7)} cy={py(netUnits)} r="4" fill="currentColor"/></svg><div className="hm-results-days"><span>Start of week</span><span>Sunday</span></div></div>
    </div>
    <section className="hm-results-section"><div className="hm-results-section-heading"><h2>Performance by grade</h2><span>Select a grade to filter history</span></div>
      <div className="hm-results-band-head"><span>Grade</span><span>Hit rate</span><span>Record</span><span>Net return</span></div>
      {bands.map(band=>{const bets=settled.filter(b=>b.grade>=band.min&&b.grade<=band.max),wins=bets.filter(b=>b.won).length,rate=bets.length?Math.round(wins/bets.length*100):0,net=bets.reduce((n,b)=>n+b.net,0);return <button type="button" className="hm-results-band" key={band.min} id={"grade-"+band.min} aria-pressed={grade===String(band.min)} onClick={()=>setGrade(grade===String(band.min)?"all":String(band.min))}><strong>{band.label}</strong><span className="hm-results-band-rate"><span className="hm-results-meter"><i style={{width:rate+"%"}}/></span><b>{bets.length?rate+"%":"N/A"}</b></span><span>{bets.length?wins+"–"+(bets.length-wins):"No picks"}</span><strong className={net>=0?"hm-overview-accent":"hm-overview-negative"}>{bets.length?units(net):"—"}</strong></button>})}
    </section>
    <section className="hm-results-section"><div className="hm-results-section-heading"><h2>Settled picks</h2><span>{shown.length} of {settled.length} picks</span></div>
      <div className="hm-results-filters"><div className="hm-results-segment" aria-label="Outcome filter">{[{id:"all",label:"All outcomes"},{id:"hit",label:"Wins"},{id:"miss",label:"Losses"}].map(f=><button key={f.id} type="button" aria-pressed={outcome===f.id} onClick={()=>setOutcome(f.id)}>{f.label}</button>)}</div><select aria-label="Grade filter" value={grade} onChange={e=>setGrade(e.target.value)}><option value="all">All grades</option>{bands.map(b=><option key={b.min} value={b.min}>{b.label}</option>)}</select></div>
      <div className="hm-results-journal"><div className="hm-results-journal-head"><span>Player / pick</span><span>Grade</span><span>Entry</span><span>Actual</span><span>Result</span></div>
      {shown.map(b=><div key={b.id} className="hm-results-journal-row"><div><strong>{b.player}</strong><small>Over {b.line} {b.prop.toLowerCase()} · {days[b.day+1]}</small></div><span className="hm-results-journal-grade"><small>Grade</small><b>{b.grade}</b></span><span><small>Entry</small>{b.price}¢</span><span><small>Actual</small><b>{b.actual}</b></span><span className={b.won?"hm-overview-accent":"hm-overview-negative"}><b>{units(b.net)}</b><small>{b.won?"Win":"Loss"}</small></span></div>)}
      {!shown.length&&<p className="hm-overview-note">No settled picks match these filters.</p>}</div>
    </section>
  </ResearchPage>;
}
export function SourcesFullPreview(){
  const [selected,setSelected]=useState(sourceExamples[0].name);
  const [order,setOrder]=useState("accuracy");
  const ranked=sourceExamples.slice().sort((a,b)=>a.error-b.error);
  const source=sourceExamples.find(s=>s.name===selected)??sourceExamples[0];
  const change=source.weight-source.prior;
  const sorted=sourceExamples.slice().sort((a,b)=>order==="weight"?b.weight-a.weight:order==="change"?Math.abs(b.weight-b.prior)-Math.abs(a.weight-a.prior):a.error-b.error);
  return <ResearchPage title="Sources" kicker="Projection sources" description="See which providers forecast best and how much influence each has on the model.">
    <div className="hm-source-lead"><div><span className="hm-results-caption">Top-ranked provider</span><h2>{ranked[0].name}</h2><p>Most accurate probability forecasts among {ranked.length} sample providers.</p></div><div><span className="hm-results-caption">Forecasts compared</span><strong>{sourceExamples.reduce((n,s)=>n+s.count,0)}</strong><span className="hm-results-caption">Sample provider observations</span></div></div>
    <section className="hm-results-section"><div className="hm-results-section-heading"><h2>Provider comparison</h2><select aria-label="Sort sources" value={order} onChange={e=>setOrder(e.target.value)}><option value="accuracy">Best forecast accuracy</option><option value="weight">Highest model weight</option><option value="change">Biggest weight change</option></select></div>
    <div className="hm-source-table-head"><span>Provider</span><span>Accuracy rank</span><span>Model weight</span><span>Change</span></div>
    {sorted.map(s=>{const delta=s.weight-s.prior;return <button type="button" className="hm-source-table-row" key={s.name} aria-pressed={selected===s.name} onClick={()=>setSelected(s.name)}><span><strong>{s.name}</strong><small>{s.count} forecasts</small></span><span>#{ranked.findIndex(r=>r.name===s.name)+1}</span><span className="hm-source-table-weight"><i><b style={{width:s.weight+"%"}}/></i><strong>{s.weight}%</strong></span><strong className={delta>=0?"hm-overview-accent":"hm-overview-negative"}>{delta>0?"+":""}{delta}pp</strong></button>})}</section>
    <section className="hm-results-section"><div className="hm-results-section-heading"><h2>{source.name}</h2><span>Selected provider</span></div><div className="hm-source-explanation"><div><span className="hm-results-caption">Model weight</span><strong>{source.prior}% <span>→</span> {source.weight}%</strong><p className={change>=0?"hm-overview-accent":"hm-overview-negative"}>{change>0?"+":""}{change} percentage points</p></div><div><span className="hm-results-caption">What changed?</span><p>{source.error<source.priorError?"Its probability forecasts improved compared with the previous period, increasing its illustrative influence.":source.error>source.priorError?"Its probability forecasts became less accurate compared with the previous period, reducing its illustrative influence.":"Its probability forecast accuracy was unchanged."}</p><p className="hm-overview-note">Accuracy rank compares probability forecast error, not the percentage of picks won. Stat-specific accuracy and actual source history require real data.</p></div></div></section>
  </ResearchPage>;
}
const statLabels:Record<string,string>={passing_yards:"Passing yards",rushing_yards:"Rushing yards",receiving_yards:"Receiving yards",receptions:"Receptions"};
const mean=(v:readonly number[])=>v.length?v.reduce((s,x)=>s+x,0)/v.length:0;
export function AnalyticsFullPreview(){
  const [tab,setTab]=useState<"players"|"teams"|"matchups">("players");
  const [family,setFamily]=useState("passing_yards");
  const [query,setQuery]=useState("");
  const [selected,setSelected]=useState<MarketOpportunity|null>(null);
  const [lab,setLab]=useState<MarketOpportunity|null>(null);
  const [windowSize,setWindowSize]=useState(5);
  const visuals=usePlayerVisuals(specimens.map(s=>s.name));
  const filtered=sampleMarkets.filter(m=>m.canonical?.family===family&&(m.canonical.subject+" "+m.eventTitle).toLowerCase().includes(query.toLowerCase().trim())).sort((a,b)=>mean(b.model.evidence.recentValues??[])-mean(a.model.evidence.recentValues??[]));
  const active=selected&&selected.canonical?.family===family&&filtered.includes(selected)?selected:filtered[0];
  const games=(active?.model.evidence.recentGames??[]).slice(0,windowSize).reverse();
  const values=games.map(g=>g.value);
  const avg=mean(values);
  const sd=values.length>1?Math.sqrt(values.reduce((s,v)=>s+(v-avg)**2,0)/(values.length-1)):0;
  const max=Math.max(1,...values,active?.canonical?.threshold??0);
  const groups=Array.from(new Set(sampleMarkets.flatMap(m=>m.eventTitle.split("-"))));
  const matchups=Array.from(new Set(sampleMarkets.map(m=>m.eventTitle)));
  const groupNames=(tab==="teams"?groups:matchups).filter(s=>s.toLowerCase().includes(query.toLowerCase().trim()));
  return <ResearchPage title="Analytics" kicker="Football intelligence" description="Explore player production, workload, teams and matchups independently of market prices.">
    <div className="hm-detail-tabs">{(["players","teams","matchups"] as const).map(t=><button type="button" key={t} aria-pressed={tab===t} onClick={()=>{setTab(t);setQuery("");}}>{t[0].toUpperCase()+t.slice(1)}</button>)}</div>
    <div className="hm-detail-controls"><input aria-label="Search analytics" placeholder={tab==="players"?"Search player or team":"Search "+tab} value={query} onChange={e=>setQuery(e.target.value)}/>{tab==="players"&&<select aria-label="Statistic" value={family} onChange={e=>{setFamily(e.target.value);setSelected(null);}}>{Object.entries(statLabels).map(([k,v])=><option value={k} key={k}>{v}</option>)}</select>}</div>
    {tab==="players"?<div className="hm-analytics-layout"><section className="hm-overview-panel"><div className="hm-overview-heading"><h2>{statLabels[family]} leaders</h2><span className="hm-overview-tag">Sample roster</span></div>{filtered.map((m,i)=>{const name=m.canonical?.subject??"";return <button key={m.platformMarketId} type="button" className="hm-player-row" aria-pressed={active===m} onClick={()=>setSelected(m)}><span className="text-xs text-muted">{i+1}</span><SubjectVisual market={m} visual={visuals[name]} size="md"/><span className="min-w-0"><strong>{name}</strong><small>{m.eventTitle.replace("-"," vs ")}</small></span><strong>{mean(m.model.evidence.recentValues??[]).toFixed(1)}</strong><span>›</span></button>})}{!filtered.length&&<p className="hm-overview-note">No sample players match.</p>}</section>
      {active&&<div className="hm-detail-stack"><section className="hm-overview-panel"><div className="hm-player-hero"><SubjectVisual key={active.platformMarketId} market={active} visual={visuals[active.canonical?.subject??""]} size="lg"/><div><p className="hm-picks-kicker">{active.eventTitle.replace("-"," vs ")}</p><h2>{active.canonical?.subject}</h2><p className="hm-overview-note">{statLabels[family]} · fictional game history</p></div></div><StatStrip items={[{label:"Game average",value:avg.toFixed(1)},{label:"Typical variation",value:values.length>1?sd.toFixed(1):"N/A",sub:"Standard deviation"},{label:"Games",value:String(games.length)}]}/><div className="hm-overview-heading"><h2>Game performance</h2><div className="hm-detail-tabs compact">{[3,5].map(n=><button key={n} type="button" aria-pressed={windowSize===n} onClick={()=>setWindowSize(n)}>L{n}</button>)}</div></div><div className="hm-player-chart" aria-label="Sample game-by-game production">{games.map(g=><div key={g.week}><strong>{g.value}</strong><div className="hm-player-chart-track"><i style={{height:Math.max(3,g.value/max*100)+"%"}}/></div><small>W{g.week}</small><small>{g.opponent}</small></div>)}</div><button className="hm-source-more" type="button" onClick={()=>setLab(active)}>Open Bet Lab <span>›</span></button></section><BetContextInsights market={active} sample/></div>}
    </div>:<div className="hm-grade-grid">{groupNames.map(name=>{const members=sampleMarkets.filter(m=>tab==="teams"?m.eventTitle.split("-")[0]===name:m.eventTitle===name);return <section className="hm-overview-panel" key={name}><div className="hm-overview-heading"><h2>{name.replace("-"," vs ")}</h2><span className="hm-overview-tag">{members.length} sample players</span></div>{members.map(m=><button className="hm-player-row" type="button" key={m.platformMarketId} onClick={()=>{setFamily(m.canonical?.family??"passing_yards");setSelected(m);setTab("players");setQuery("");}}><SubjectVisual market={m} visual={visuals[m.canonical?.subject??""]} size="sm"/><span><strong>{m.canonical?.subject}</strong><small>{statLabels[m.canonical?.family??""]}</small></span><strong>{mean(m.model.evidence.recentValues??[]).toFixed(1)}</strong><span>›</span></button>)}{!members.length&&<p className="hm-overview-note">No sample player history for this team.</p>}<p className="hm-overview-note">Team efficiency, pace, defensive splits and full matchup history need the underlying datasets.</p></section>})}{!groupNames.length&&<p>No matching sample teams or matchups.</p>}</div>}
    {lab&&<BetLab market={lab} onClose={()=>setLab(null)} visualPreview/>}
  </ResearchPage>;
}
