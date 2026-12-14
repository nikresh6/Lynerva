"use client";

import { useEffect, useRef, useState } from "react";
import type { PointerEvent, KeyboardEvent } from "react";
import type { MarketFamily, MarketOpportunity } from "@/lib/markets/types";
import { BetLab, MarketTable } from "./market-table";
import { BetContextInsights } from "./bet-context-insights";
import { SubjectVisual } from "./subject-visual";
import { usePlayerVisuals } from "./player-visuals";
import { readPreviewPreferences } from "./preview-onboarding";
import type { PreviewPreferences } from "./preview-onboarding";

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
function units(value: number) {
  return (value > 0 ? "+" : "") + value.toFixed(1) + "u";
}

function TrackerPreview({ full = false, bets = settled, stake = 1 }: { full?: boolean; bets?: typeof settled; stake?: number }) {
  const sampleCurve = [0,...days.slice(1).map((_,day)=>bets.filter(b=>b.day<=day).reduce((n,b)=>n+b.net*stake,0))];
  const showAmount=(v:number)=>full?dollars(v):units(v);
  const [point, setPoint] = useState(sampleCurve.length - 1);
  const [tradeDay, setTradeDay] = useState<number | null>(null);
  const lastTap = useRef({ time: 0, index: -1 });
  const min = Math.min(0, ...sampleCurve) - 0.35;
  const max = Math.max(0, ...sampleCurve) + 0.35;
  const x = (index: number) => 14 + index * (292 / (sampleCurve.length - 1));
  const y = (value: number) => 12 + (max - value) / (max - min) * 112;
  const path = sampleCurve.map((value, index) => (index ? "L" : "M") + x(index) + " " + y(value)).join(" ");
  const cumulative = bets.filter(bet => bet.day < point);
  const wins = cumulative.filter(bet => bet.won).length;
  const trades = tradeDay === null ? [] : bets.filter(bet => bet.day === tradeDay - 1);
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
        if(full)setTradeDay(index);else window.location.assign("/auto-tracker");
        lastTap.current = { time: 0, index: -1 };
      } else lastTap.current = { time: now, index };
    }
  }
  function onKeyDown(event: KeyboardEvent<SVGSVGElement>) {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "Home" || event.key === "End") {
      event.preventDefault();
      setPoint(current => event.key === "Home" ? 0 : event.key === "End" ? sampleCurve.length - 1 : Math.max(0, Math.min(sampleCurve.length - 1, current + (event.key === "ArrowRight" ? 1 : -1))));
    }
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); if(full)setTradeDay(point);else window.location.assign("/auto-tracker"); }
  }
  return (
    <section className="hm-overview-panel hm-tracker-panel" aria-labelledby="hm-tracker-title">
      <div className="hm-overview-heading"><h2 id="hm-tracker-title">{full ? "Performance history" : <a href="/auto-tracker">Auto Tracker ›</a>}</h2><span className="hm-overview-tag">Sample record</span></div>
      <div className="hm-tracker-summary">
        <div><div className="hm-overview-muted">{days[point]} · cumulative net</div><strong className={sampleCurve[point] < 0 ? "hm-overview-negative" : "hm-overview-accent"}>{showAmount(sampleCurve[point])}</strong></div>
        <div className="hm-tracker-record"><strong>{wins}-{cumulative.length - wins}</strong><span>Settled through {days[point]}</span></div>
      </div>
      <svg className="hm-tracker-chart hm-tracker-interactive" viewBox="0 0 320 136" role="slider" tabIndex={0} aria-label="Inspect hypothetical historical return by day. Press Enter for details." aria-valuemin={0} aria-valuemax={sampleCurve.length - 1} aria-valuenow={point} aria-valuetext={days[point] + ", " + showAmount(sampleCurve[point])}
        onPointerDown={event => setPoint(pointAt(event))} onPointerMove={event => { if (event.pointerType === "mouse" || event.buttons) setPoint(pointAt(event)); }} onPointerUp={onPointerUp} onDoubleClick={() => full?setTradeDay(point):window.location.assign("/auto-tracker")} onKeyDown={onKeyDown}>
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
        {trades.length ? trades.map(bet => <div key={bet.id} className="hm-result-bet"><div><strong>{bet.player}</strong><small>Over {bet.line} {bet.prop.toLowerCase()}</small><small>Entry {bet.price}¢ · Grade {bet.grade} · Risk {full?"$"+stake.toFixed(2):"1u"}</small></div><div className="hm-result-outcome"><strong className={bet.won ? "hm-overview-accent" : "hm-overview-negative"}>{showAmount(bet.net*stake)}</strong><small>{bet.won ? "Win" : "Loss"} · Final {bet.actual}</small></div></div>) : <p className="hm-overview-note">No qualifying settlements on this day.</p>}
      </div>}
      <p className="hm-overview-note">Sample entry prices and settled outcomes. Returns before fees; no orders placed.</p>
    </section>
  );
}

function ChoiceBar({label,value,options,onChange}:{label:string;value:string;options:{id:string;label:string}[];onChange:(value:string)=>void}){
  return <div className="hm-choice-bar" role="group" aria-label={label}>{options.map(o=><button key={o.id} type="button" aria-pressed={value===o.id} onClick={()=>onChange(o.id)}>{o.label}</button>)}</div>;
}
const marketChoices=[{id:"all",label:"All"},{id:"passing_yards",label:"Passing"},{id:"rushing_yards",label:"Rushing"},{id:"receiving_yards",label:"Receiving"},{id:"receptions",label:"Receptions"}];
const outcomeChoices=[{id:"all",label:"All outcomes"},{id:"hit",label:"Wins"},{id:"miss",label:"Losses"}];
const gradeChoices=[{id:"all",label:"All grades"},...gradeBands.map(b=>({id:String(b.min),label:b.label})),{id:"0",label:"Below 70"}];
const dollars=(v:number)=>(v<0?"-":"+")+"$"+Math.abs(v).toFixed(2);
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
          <a href="/sources" className="hm-page-row hm-source-link" key={source.name}>
            <div className="hm-source-summary">
              <div><strong>{source.name}</strong><small>Accuracy rank {sourceExamples.slice().sort((a,b)=>a.error-b.error).findIndex(s=>s.name===source.name)+1} of {sourceExamples.length} · {source.count} forecasts</small></div>
              <div className="hm-source-weight"><strong>{source.weight}%</strong><small className={change > 0 ? "hm-overview-accent" : "hm-overview-negative"}>{change > 0 ? "+" : ""}{change}pp</small></div>
              <span className="hm-detail-chevron" aria-hidden="true">›</span>
            </div>
          </a>
        );
      })}
      {!full && <a href="/sources" className="hm-source-more">View all {sourceExamples.length} sources <span>›</span></a>}
    </section>
  );
}

export function PicksVisualPreview() {
  const [preferences,setPreferences]=useState<PreviewPreferences|null>(null);
  useEffect(()=>{const frame=window.requestAnimationFrame(()=>setPreferences(readPreviewPreferences()));return()=>window.cancelAnimationFrame(frame);},[]);
  const [favoriteOnly,setFavoriteOnly]=useState(false);
  const [query, setQuery] = useState("");
  const [family, setFamily] = useState<MarketFamily | "all">("all");
  const rows = sampleMarkets.filter(market =>
    (family === "all" || market.canonical?.family === family) &&
    (!favoriteOnly || !preferences?.team || market.eventTitle.split("-").includes(preferences.team)) &&
    (market.marketTitle + " " + market.eventTitle).toLowerCase().includes(query.trim().toLowerCase())
  );
  return (
    <div className="hm-home-preview">
      <div className="hm-home-week">
        <div><div className="hm-home-kicker">NFL · Weekly overview</div><h1>This week</h1></div>
        <span className="hm-home-preview-label" role="status" title="All picks, results, tracker and source data are illustrative. No account or database is connected.">Sample preview</span>
      </div>

      {preferences?.complete&&preferences.team&&<button className="hm-setup-link" type="button" aria-pressed={favoriteOnly} onClick={()=>setFavoriteOnly(v=>!v)}>{favoriteOnly?"Show all teams":"Focus on "+preferences.team}</button>}
      <div className="hm-home-grid">
        <div className="hm-home-picks">
          <div className="filter-dock premium-panel flex flex-wrap gap-2 rounded-2xl p-2.5">
            <input aria-label="Search sample players" value={query} onChange={event => setQuery(event.target.value)}
              placeholder="Search players, teams or stats" className="min-w-0 flex-1 rounded-lg border bg-surface px-3 text-sm" />
            <ChoiceBar label="Market type" value={family} options={marketChoices} onChange={v=>setFamily(v as MarketFamily|"all")}/>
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
export function TrackerFullPreview(){
  const [minimum,setMinimum]=useState("70");
  const [stakeText,setStakeText]=useState("2.50");
  useEffect(()=>{const id=window.requestAnimationFrame(()=>{const p=readPreviewPreferences();if(p.unit)setStakeText(p.unit);});return()=>window.cancelAnimationFrame(id);},[]);
  const [filter,setFilter]=useState("all");
  const stake=Number(stakeText);
  const valid=Number.isFinite(stake)&&stake>0&&stake<=100000;
  const eligible=settled.filter(b=>b.grade>=Number(minimum));
  const shown=eligible.filter(b=>filter==="all"||(filter==="hit"?b.won:!b.won)).sort((a,b)=>b.day-a.day||b.grade-a.grade);
  const net=eligible.reduce((sum,b)=>sum+b.net,0);
  const wins=eligible.filter(b=>b.won).length;
  return <ResearchPage title="Auto Tracker" kicker="Historical record" description="See what your rules would have earned using recorded entries and settlements.">
    <section className="hm-tracker-configuration"><div><h2>Tracking rules</h2><p>One fixed stake per qualifying market at its recorded pregame entry.</p></div><label>Stake per pick <span className="hm-stake-field"><span>$</span><input type="number" inputMode="decimal" min=".01" max="100000" step=".01" value={stakeText} onChange={e=>setStakeText(e.target.value)} aria-invalid={!valid}/></span></label><div><span className="hm-control-label">Minimum grade</span><ChoiceBar label="Minimum grade" value={minimum} options={[{id:"0",label:"Any"},{id:"70",label:"70+"},{id:"80",label:"80+"},{id:"90",label:"90+"}]} onChange={setMinimum}/></div></section>
    {!valid?<p role="alert">Enter a positive stake between $0.01 and $100,000.</p>:<><TrackerPreview full bets={eligible} stake={stake}/><div className="hm-tracker-facts"><span><b>{eligible.length}</b> qualifying picks</span><span><b>{wins} / {eligible.length-wins}</b> wins / losses</span><span><b>{eligible.length?(net/eligible.length*100).toFixed(1):"0.0"}%</b> return on stakes</span><span><b>{dollars(net*stake)}</b> net result</span></div></>}
    <section className="hm-results-section"><div className="hm-results-section-heading"><h2>Settlement history</h2><span>{shown.length} entries</span></div><ChoiceBar label="Settlement outcome" value={filter} options={outcomeChoices} onChange={setFilter}/>
      {days.slice(1).map((day,i)=>{const rows=shown.filter(b=>b.day===i);return rows.length?<div className="hm-journal-day" key={day}><h3>{day} <span>{rows.length} settled</span></h3>{rows.map(b=><div key={b.id} className="hm-ledger-row"><div><strong>{b.player}</strong><small>Over {b.line} {b.prop.toLowerCase()} · Grade {b.grade}</small></div><span>{b.price}¢ entry</span><span>{b.actual} final</span><strong className={b.won?"hm-overview-accent":"hm-overview-negative"}>{valid?dollars(b.net*stake):units(b.net)} <small>{b.won?"Win":"Loss"}</small></strong></div>)}</div>:null})}
      {!shown.length&&<p className="hm-overview-note">No qualifying records.</p>}
      <p className="hm-overview-note">Preview records are fictional. Actual kickoff quote snapshots, executable quantities, fees and settlements must be supplied by the market data integration before these figures represent historical performance.</p>
    </section>
  </ResearchPage>;
}
export function ResultsFullPreview(){
  const [outcome,setOutcome]=useState("all");
  const [expandedResults,setExpandedResults]=useState<number[]>([]);
  const [grade,setGrade]=useState("all");
  const bands=[...gradeBands,{label:"Below 70",min:0,max:69}];
  useEffect(()=>{
    const sync=()=>{const match=window.location.hash.match(/^#grade-(90|80|70|0)$/);if(match)setGrade(match[1]);};
    sync();window.addEventListener("hashchange",sync);return()=>window.removeEventListener("hashchange",sync);
  },[]);
  const gradeBets=settled.filter(b=>grade==="all"||bands.some(g=>String(g.min)===grade&&b.grade>=g.min&&b.grade<=g.max));
  const shown=gradeBets.filter(b=>outcome==="all"||(outcome==="hit"?b.won:!b.won)).sort((a,b)=>b.day-a.day||b.grade-a.grade);
  const cumulative=[0,...Array.from({length:7},(_,day)=>gradeBets.filter(b=>b.day<=day).reduce((sum,b)=>sum+b.net,0))];
  const selectedNet=gradeBets.reduce((sum,b)=>sum+b.net,0);
  const selectedWins=gradeBets.filter(b=>b.won).length;
  const low=Math.min(0,...cumulative),high=Math.max(0,...cumulative),range=Math.max(.1,high-low);
  const px=(i:number)=>36+i*(428/(cumulative.length-1));
  const py=(v:number)=>18+(high-v)/range*100;
  const line=cumulative.map((v,i)=>px(i)+","+py(v)).join(" ");
  return <ResearchPage title="Results" kicker="Weekly record" description="Every settled pick. See the outcome, not just the prediction.">
    <div className="hm-results-hero">
      <div className="hm-results-total"><span className="hm-results-caption">Net result · Sample week {grade==="all"?"":" · "+(bands.find(b=>String(b.min)===grade)?.label??"")}</span><strong className={selectedNet>=0?"hm-overview-accent":"hm-overview-negative"}>{units(selectedNet)}</strong><span className="hm-results-caption">Before fees · 1 unit risked per pick</span><div className="hm-results-facts"><div><b>{gradeBets.length?Math.round(selectedWins/gradeBets.length*100)+"%":"N/A"}</b><span>Hit rate</span></div><div><b>{selectedWins}–{gradeBets.length-selectedWins}</b><span>Win–loss</span></div><div><b>{gradeBets.length}</b><span>Settled</span></div></div></div>
      <div className="hm-results-curve"><h3 className="text-sm font-semibold text-foreground mb-3">Cumulative profit (units)</h3><svg viewBox="0 0 480 150" role="img" aria-label={"Illustrative cumulative weekly net results: "+units(selectedNet)}><line x1="36" x2="464" y1={py(0)} y2={py(0)} stroke="currentColor" strokeOpacity=".35" strokeDasharray="4 5"/><text x="30" y={py(0)+3} textAnchor="end" fontSize="10" fill="var(--muted)">0</text><polyline points={line} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"/>{cumulative.map((v,i)=><g key={i}><circle cx={px(i)} cy={py(v)} r="3" fill="currentColor"><title>{days[i]}: {units(v)}</title></circle><text x={px(i)} y="142" fontSize="10" textAnchor="middle" fill="var(--muted)">{days[i]}</text></g>)}</svg><div className="hm-results-days"><span>One unit per pick, before fees</span><span>{units(selectedNet)}</span></div></div>
    </div>
    <section className="hm-results-section"><div className="hm-results-section-heading"><h2>Performance by grade</h2><span>Select a grade to filter history</span></div>
      <div className="hm-results-band-head"><span>Grade</span><span>Hit rate</span><span>Record</span><span>Net return</span></div>
      {bands.map(band=>{const bets=settled.filter(b=>b.grade>=band.min&&b.grade<=band.max),wins=bets.filter(b=>b.won).length,rate=bets.length?Math.round(wins/bets.length*100):0,net=bets.reduce((n,b)=>n+b.net,0);return <button type="button" className="hm-results-band" key={band.min} id={"grade-"+band.min} aria-pressed={grade===String(band.min)} onClick={()=>setGrade(grade===String(band.min)?"all":String(band.min))}><strong>{band.label}</strong><span className="hm-results-band-rate"><span className="hm-results-meter"><i style={{width:rate+"%"}}/></span><b>{bets.length?rate+"%":"N/A"}</b></span><span>{bets.length?wins+"–"+(bets.length-wins):"No picks"}</span><strong className={net>=0?"hm-overview-accent":"hm-overview-negative"}>{bets.length?units(net):"—"}</strong></button>})}
    </section>
    <section className="hm-results-section"><div className="hm-results-section-heading"><h2>Settled picks</h2><span>Sample week · {shown.length} of {settled.length} picks</span></div>
      <div className="hm-results-filters"><div className="hm-results-segment" aria-label="Outcome filter">{[{id:"all",label:"All outcomes"},{id:"hit",label:"Wins"},{id:"miss",label:"Losses"}].map(f=><button key={f.id} type="button" aria-pressed={outcome===f.id} onClick={()=>setOutcome(f.id)}>{f.label}</button>)}</div><ChoiceBar label="Grade filter" value={grade} options={gradeChoices} onChange={setGrade}/></div>
      <div className="hm-results-journal"><div className="hm-results-journal-head"><span>Player / pick</span><span>Grade</span><span>Entry</span><span>Actual</span><span>Result</span></div>
      {days.slice(1).map((day,i)=>({day,rows:shown.filter(b=>b.day===i)})).reverse().map(({day,rows})=>rows.length?<div className="hm-journal-day" key={day}><h3>{day} <span>{rows.length} picks</span></h3>{rows.map(b=><div key={b.id} className={"hm-results-journal-row"+(expandedResults.includes(b.id)?" hm-result-expanded":"")}><button type="button" className="hm-result-expand" aria-expanded={expandedResults.includes(b.id)} aria-label={"Details for "+b.player} onClick={()=>setExpandedResults(prev=>prev.includes(b.id)?prev.filter(id=>id!==b.id):[...prev,b.id])}>{expandedResults.includes(b.id)?"−":"+"}</button><div><strong>{b.player}</strong><small>Over {b.line} {b.prop.toLowerCase()} · {days[b.day+1]}</small></div><span className="hm-results-journal-grade"><small>Grade</small><b>{b.grade}</b></span><span><small>Entry</small>{b.price}%</span><span><small>Actual</small><b>{b.actual}</b></span><span className={b.won?"hm-overview-accent":"hm-overview-negative"}><b>{units(b.net)}</b><small>{b.won?"Win":"Loss"}</small></span></div>)}</div>:null)}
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
    <div className="hm-source-lead"><div><span className="hm-results-caption">Top-ranked provider</span><h2>{ranked[0].name}</h2><p>Ranked first among {ranked.length} example providers.</p></div><div><span className="hm-results-caption">Forecasts compared</span><strong>{sourceExamples.reduce((n,s)=>n+s.count,0)}</strong><span className="hm-results-caption">Sample provider observations</span></div></div>
    <section className="hm-results-section"><div className="hm-results-section-heading"><h2>Provider comparison</h2><ChoiceBar label="Sort sources" value={order} options={[{id:"accuracy",label:"Accuracy"},{id:"weight",label:"Model weight"},{id:"change",label:"Weight change"}]} onChange={setOrder}/></div>
    <div className="hm-source-table-head"><span>Provider</span><span>Accuracy rank</span><span>Model weight</span><span>Change</span></div>
    {sorted.map(s=>{const delta=s.weight-s.prior;return <button type="button" className="hm-source-table-row" key={s.name} aria-pressed={selected===s.name} onClick={()=>setSelected(s.name)}><span><strong>{s.name}</strong><small>{s.count} forecasts</small></span><span>#{ranked.findIndex(r=>r.name===s.name)+1}</span><span className="hm-source-table-weight"><i><b style={{width:s.weight+"%"}}/></i><strong>{s.weight}%</strong></span><strong className={delta>=0?"hm-overview-accent":"hm-overview-negative"}>{delta>0?"+":""}{delta}pp</strong></button>})}</section>
    <section className="hm-results-section"><div className="hm-results-section-heading"><h2>{source.name}</h2><span>Selected provider</span></div><div className="hm-source-explanation"><div><span className="hm-results-caption">Model weight</span><strong>{source.prior}% <span>→</span> {source.weight}%</strong><p className={change>=0?"hm-overview-accent":"hm-overview-negative"}>{change>0?"+":""}{change} percentage points</p></div><div><span className="hm-results-caption">What changed?</span><p>{source.error<source.priorError?"Its predictions were closer to actual outcomes than in the previous period. Its example model weight increased.":source.error>source.priorError?"Its predictions were less accurate than in the previous period. Its example model weight decreased.":"Its probability forecast accuracy was unchanged."}</p><p className="hm-overview-note">Rank compares how well each provider predicted outcomes. It is not a win rate. Typical misses in yards, catches or other units are unavailable until actual stat forecasts are connected.</p></div></div></section>
  </ResearchPage>;
}
const statLabels:Record<string,string>={passing_yards:"Passing yards",rushing_yards:"Rushing yards",receiving_yards:"Receiving yards",receptions:"Receptions"};
const mean=(v:readonly number[])=>v.length?v.reduce((s,x)=>s+x,0)/v.length:0;
export function AnalyticsFullPreview(){
  const [tab,setTab]=useState<"players"|"teams"|"matchups">("players");
  const [family,setFamily]=useState("all");
  const [query,setQuery]=useState("");
  const [selected,setSelected]=useState<MarketOpportunity|null>(null);
  const [mobileDetail,setMobileDetail]=useState(false);
  const [selectedGroup,setSelectedGroup]=useState<string|null>(null);
  const [lab,setLab]=useState<MarketOpportunity|null>(null);
  const [windowSize,setWindowSize]=useState(5);
  const visuals=usePlayerVisuals(specimens.map(s=>s.name));
  const filtered=sampleMarkets.filter(m=>(family==="all"||m.canonical?.family===family)&&((m.canonical?.subject??"")+" "+m.eventTitle).toLowerCase().includes(query.toLowerCase().trim())).sort((a,b)=>mean(b.model.evidence.recentValues??[])-mean(a.model.evidence.recentValues??[]));
  const active=selected&&filtered.includes(selected)?selected:filtered[0];
  const games=(active?.model.evidence.recentGames??[]).slice(0,windowSize).reverse();
  const values=games.map(g=>g.value);
  const avg=mean(values);
  const sd=values.length>1?Math.sqrt(values.reduce((s,v)=>s+(v-avg)**2,0)/(values.length-1)):0;
  const max=Math.max(1,...values,active?.canonical?.threshold??0);
  const groups=Array.from(new Set(sampleMarkets.flatMap(m=>m.eventTitle.split("-"))));
  const matchups=Array.from(new Set(sampleMarkets.map(m=>m.eventTitle)));
  const groupNames=(tab==="teams"?groups:matchups).filter(s=>s.toLowerCase().includes(query.toLowerCase().trim()));
  return <ResearchPage title="Analytics" kicker="Football intelligence" description="Explore player production, workload, teams and matchups independently of market prices.">
    <div className="hm-detail-tabs">{(["players","teams","matchups"] as const).map(t=><button type="button" key={t} aria-pressed={tab===t} onClick={()=>{setTab(t);setQuery("");setMobileDetail(false);setSelectedGroup(null);}}>{t[0].toUpperCase()+t.slice(1)}</button>)}</div>
    <div className={"hm-detail-controls"+(mobileDetail&&tab==="players"?" hm-mobile-detail-controls":"")}><input aria-label="Search analytics" placeholder={tab==="players"?"Search player or team":"Search "+tab} value={query} onChange={e=>setQuery(e.target.value)}/>{tab==="players"&&<ChoiceBar label="Statistic" value={family} options={marketChoices} onChange={v=>{setFamily(v);setSelected(null);setMobileDetail(false);}}/>}</div>
    {tab==="players"?<div className={"hm-analytics-layout"+(mobileDetail?" hm-mobile-detail-open":"")}><section className="hm-overview-panel hm-player-directory"><div className="hm-overview-heading"><h2>{family==="all"?"Players":statLabels[family]+" leaders"}</h2><span className="hm-overview-tag">Sample roster</span></div>{filtered.map((m,i)=>{const name=m.canonical?.subject??"";return <button key={m.platformMarketId} type="button" className="hm-player-row" aria-pressed={active===m} onClick={()=>{setSelected(m);setMobileDetail(true);window.scrollTo({top:0,behavior:"auto"});}}><span className="text-xs text-muted">{i+1}</span><SubjectVisual market={m} visual={visuals[name]} size="md"/><span className="min-w-0"><strong>{name}</strong><small>{m.eventTitle.replace("-"," vs ")}</small></span><strong>{mean(m.model.evidence.recentValues??[]).toFixed(1)}</strong><span>›</span></button>})}{!filtered.length&&<p className="hm-overview-note">No sample players match.</p>}</section>
      {active&&<div className="hm-detail-stack hm-player-detail"><button className="hm-mobile-player-back" type="button" onClick={()=>setMobileDetail(false)}>‹ All players</button><section className="hm-overview-panel"><div className="hm-player-hero"><SubjectVisual key={active.platformMarketId} market={active} visual={visuals[active.canonical?.subject??""]} size="lg"/><div><p className="hm-picks-kicker">{active.eventTitle.replace("-"," vs ")}</p><h2>{active.canonical?.subject}</h2><p className="hm-overview-note">{statLabels[active.canonical?.family??""]} · sample game history</p></div></div><div className="hm-player-outlook"><strong>{avg.toFixed(1)}</strong><span>Average over {games.length} recorded games</span><p>{active.canonical?.subject} averaged {avg.toFixed(1)} {statLabels[active.canonical?.family??""]?.toLowerCase()} over the selected games. Market line: {active.canonical?.threshold}. Historical variation: {sd.toFixed(1)}. These are sample observations, not an adjusted projection.</p></div><div className="hm-overview-heading"><h2>Game performance</h2><div className="hm-detail-tabs compact">{[3,5].map(n=><button key={n} type="button" aria-pressed={windowSize===n} onClick={()=>setWindowSize(n)}>L{n}</button>)}</div></div><div className="hm-player-chart" aria-label="Sample game-by-game production">{games.map(g=><div key={g.week}><strong>{g.value}</strong><div className="hm-player-chart-track"><i style={{height:Math.max(3,g.value/max*100)+"%"}}/></div><small>W{g.week}</small><small>{g.opponent}</small></div>)}</div></section><BetContextInsights market={active} sample/><section className="hm-player-props"><h2>Available props</h2>{sampleMarkets.filter(m=>m.canonical?.subject===active.canonical?.subject).sort((a,b)=>(b.lynervaScore??0)-(a.lynervaScore??0)).map(m=><button key={m.platformMarketId} type="button" className="hm-ledger-row" onClick={()=>setLab(m)}><div><strong>{m.canonical?.subject}</strong><small>Over {m.canonical?.threshold} {statLabels[m.canonical?.family??""]?.toLowerCase()}</small></div><span>Grade {m.lynervaScore}</span><strong>Bet Lab ›</strong></button>)}</section></div>}
    </div>:<div className="hm-team-list">
      {!selectedGroup ? groupNames.map(name=>{const members=sampleMarkets.filter(m=>tab==="teams"?m.eventTitle.split("-").includes(name):m.eventTitle===name);return <button className="hm-matchup-choice" type="button" key={name} onClick={()=>{setSelectedGroup(name);window.scrollTo({top:0,behavior:"auto"});}}><span><strong>{name.replace("-"," vs ")}</strong><small>{members.length} sample {members.length===1?"prop":"props"}</small></span><span aria-hidden="true">›</span></button>}) : <section className="hm-group-detail">
        <button type="button" className="hm-group-back" onClick={()=>setSelectedGroup(null)}>‹ All {tab}</button><h2>{selectedGroup.replace("-"," vs ")}</h2>
        <h3>Featured props</h3>{sampleMarkets.filter(m=>tab==="teams"?m.eventTitle.split("-").includes(selectedGroup):m.eventTitle===selectedGroup).sort((a,b)=>(b.lynervaScore??0)-(a.lynervaScore??0)).map(m=><button className="hm-player-row" type="button" key={m.platformMarketId} onClick={()=>setLab(m)}><SubjectVisual market={m} visual={visuals[m.canonical?.subject??""]} size="sm"/><span><strong>{m.canonical?.subject}</strong><small>{statLabels[m.canonical?.family??""]} · {m.canonical?.threshold}</small></span><strong>{m.lynervaScore??"N/A"}</strong><span>›</span></button>)}
        <h3>Game-day context</h3><ul className="hm-scenario-list"><li>Confirm starting lineups and injury availability.</li><li>Review workload changes, defensive matchups and weather when available.</li><li>Recheck the market before kickoff.</li></ul><p className="hm-overview-note">These are research checkpoints, not verified game-specific findings. Live context is not connected.</p>
      </section>}
      {!selectedGroup&&!groupNames.length&&<p>No matching sample teams or matchups.</p>}</div>}
    {lab&&<BetLab market={lab} onClose={()=>setLab(null)} visualPreview/>}
  </ResearchPage>;
}
