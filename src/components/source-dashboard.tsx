"use client";

import { useMemo, useState } from "react";
import { ArrowUpRight, ChevronDown } from "lucide-react";

type PerformanceRow = {
  source: string;
  statistic: string;
  supported: boolean;
  sampleSize: number;
  learningSampleSize: number;
  recoveredSampleSize: number;
  meanAbsoluteError: number;
  medianAbsoluteError: number;
  p90AbsoluteError: number;
  recentMedianAbsoluteError: number;
  robustError: number;
  normalizedRobustError: number | null;
  effectiveSampleSize: number;
  rmse: number;
  bias: number;
  learnedTarget: number;
  confidence: number;
  examples: Array<{
    playerName: string;
    week: number;
    projectedValue: number;
    actualValue: number;
    absoluteError: number;
  }>;
  weight: number | null;
  baselineWeight: number;
  previousWeight: number | null;
  previousWeightWeek: number | null;
  weightChange: number | null;
  weightWeek: number | null;
  weightHistory: Array<{
    week: number;
    weight: number;
  }>;
};

type ModelPerformanceRow = {
  statistic: string;
  sampleSize: number;
  meanAbsoluteError: number;
  medianAbsoluteError: number;
  p90AbsoluteError: number;
  recentMedianAbsoluteError: number;
  robustError: number;
  normalizedRobustError: number | null;
  effectiveSampleSize: number;
  rmse: number;
  bias: number;
  examples: Array<{
    playerName: string;
    week: number;
    projectedValue: number;
    actualValue: number;
    absoluteError: number;
  }>;
};

type MoneylinePerformanceRow = {
  source: string;
  sampleSize: number;
  brierScore: number;
  accuracy: number;
  logLoss: number;
  weight: number | null;
  priorWeight: number;
  effectiveWeek: number | null;
  previousWeight: number | null;
  previousEffectiveWeek: number | null;
  examples: Array<{
    week: number;
    matchup: string;
    subject: string;
    probabilityBps: number;
    outcome: 0 | 0.5 | 1;
  }>;
};

type SourceSummary = {
  id: string;
  name: string;
  kind: string;
  href: string;
  access: string;
  note: string;
  moneylineOnly: boolean;
  coverageCount: number;
  recoveredCoverageCount: number;
  lastCapturedAt: string | null;
  lastGradedAt: string | null;
};


const LABELS: Record<string,string> = {passing_yards:"Passing yards",passing_touchdowns:"Passing TDs",passing_interceptions:"Interceptions",rushing_yards:"Rushing yards",rushing_touchdowns:"Rushing TDs",receiving_yards:"Receiving yards",receiving_touchdowns:"Receiving TDs",receptions:"Receptions",touchdowns:"Anytime TD",moneyline:"Moneyline"};
const PRIORS: Record<string,number> = {nflverse_current_season_scoring:.5,nflverse_current_season_record:.15,espn_fpi:.35};
const pct = (v: number) => (v*100).toFixed(1)+"%";
const num = (v:number) => Number.isFinite(v) ? v.toFixed(2) : "N/A";
const date = (v:string|null) => v ? new Date(v).toLocaleString() : "Not recorded";
function Metric({label,value}:{label:string;value:string}) {
  return <div className="rounded-xl border bg-background p-3"><p className="text-[10px] uppercase tracking-wide text-muted">{label}</p><p className="mt-1 text-lg font-semibold tabular">{value}</p></div>;
}
function Bar({value}:{value:number}) {
  return <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted/15"><div className="h-full rounded-full bg-accent" style={{width: Math.max(0,Math.min(100,value*100))+"%"}} /></div>;
}
export function SourceDashboard({season,coverageWeek,rows,modelRows,moneylineRows,sources,generatedAt}:{season:number;coverageWeek:number|null;rows:PerformanceRow[];modelRows:ModelPerformanceRow[];moneylineRows:MoneylinePerformanceRow[];sources:SourceSummary[];generatedAt:string}) {
  const stats=useMemo(()=>[...Object.keys(LABELS).filter(s=>s!=="moneyline"),"moneyline"],[]);
  const [stat,setStat]=useState("passing_yards");
  const [expanded,setExpanded]=useState<string|null>(null);
  const [sort,setSort]=useState<"weight"|"quality">("weight");
  const moneyline=stat==="moneyline";
  const entries=useMemo(()=>sources.filter(s=>s.moneylineOnly===moneyline).flatMap(source=>{
    const prop=rows.find(r=>r.source===source.id && r.statistic===stat);
    const ml=moneylineRows.find(r=>r.source===source.id);
    if(!moneyline && prop && !prop.supported) return [];
    const weight=moneyline ? ml?.weight ?? ml?.priorWeight ?? PRIORS[source.id] ?? null : prop?.weight ?? prop?.baselineWeight ?? null;
    const quality=moneyline ? ml && ml.sampleSize>0 ? ml.brierScore : null : prop && prop.learningSampleSize>0 ? prop.normalizedRobustError : null;
    return [{source,prop,ml,weight,quality,samples:moneyline ? ml?.sampleSize??0 : prop?.learningSampleSize??0,learned:moneyline ? ml?.weight!=null : prop?.weight!=null}];
  }).sort((a,b)=>sort==="weight" ? (b.weight??-1)-(a.weight??-1) || (a.quality??Infinity)-(b.quality??Infinity) : (a.quality??Infinity)-(b.quality??Infinity) || (b.weight??-1)-(a.weight??-1)),[sources,rows,moneylineRows,moneyline,stat,sort]);
  const model=modelRows.find(r=>r.statistic===stat);
  const best=entries.filter(e=>e.quality!==null).reduce<typeof entries[number]|null>((best,e)=>!best||e.quality!<best.quality! ? e : best,null);
  return <main className="mx-auto max-w-5xl space-y-5 pb-12">
    <header className="flex flex-wrap items-end justify-between gap-4 pt-2">
      <div><p className="eyebrow">Model intelligence / {season}</p><h1 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">Projection sources</h1><p className="mt-2 text-sm text-muted">How much each source contributes, and how closely its projections match actual results.</p></div>
      <div className="text-right text-xs text-muted">{coverageWeek!==null ? "Week "+coverageWeek : "Slate unavailable"}<br/>Updated {date(generatedAt)}</div>
    </header>
    <section className="rounded-2xl border bg-surface p-3 sm:p-4">
      <div className="flex flex-wrap gap-1.5" aria-label="Statistic">{stats.map(s=><button key={s} type="button" aria-pressed={stat===s} onClick={()=>{setStat(s);setExpanded(null)}} className={"rounded-lg px-3 py-2 text-xs font-medium transition-colors "+(s===stat?"bg-accent/15 text-accent":"text-muted hover:bg-background hover:text-foreground")}>{LABELS[s]}</button>)}</div>
    </section>
    <section className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      <Metric label="Sources" value={String(entries.length)}/>
      <Metric label="Best measured source" value={best?.source.name??"No grades yet"}/>
      <div className="col-span-2 sm:col-span-1"><Metric label={moneyline?"Total graded forecasts":"Learning samples"} value={entries.reduce((n,e)=>n+e.samples,0).toLocaleString()}/></div>
    </section>
    <section className="overflow-hidden rounded-2xl border bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b p-4 sm:px-5"><div><h2 className="font-semibold">{LABELS[stat]} leaderboard</h2><p className="mt-1 text-xs text-muted">{moneyline?"Brier score":"Normalized robust error"}: lower is better. Weight is the model's influence for this statistic.</p></div><label className="flex items-center gap-2 text-xs text-muted">Sort by <select className="rounded-lg border bg-background px-2 py-1.5 text-foreground" value={sort} onChange={e=>setSort(e.target.value==="quality"?"quality":"weight")}><option value="weight">Weight</option><option value="quality">Accuracy</option></select></label></div>
      <div className="hidden grid-cols-[1.45fr_1fr_0.85fr_0.65fr_20px] gap-4 border-b px-5 py-2 text-[10px] uppercase tracking-wide text-muted sm:grid"><span>Source</span><span>Model weight</span><span>Forecast error</span><span>Samples</span><span/></div>
      {entries.map(({source,prop,ml,weight,quality,samples,learned})=>{
        const open=expanded===source.id;
        return <article key={source.id} className="border-b last:border-b-0">
          <button type="button" aria-expanded={open} onClick={()=>setExpanded(open?null:source.id)} className="grid w-full grid-cols-[1fr_1fr_20px] items-center gap-x-3 gap-y-2 px-4 py-4 text-left transition-colors hover:bg-background/60 sm:grid-cols-[1.45fr_1fr_0.85fr_0.65fr_20px] sm:gap-4 sm:px-5">
            <div className="flex min-w-0 items-center gap-3"><span className="grid size-9 shrink-0 place-items-center rounded-xl border bg-background text-xs font-bold text-accent">{source.name.slice(0,2).toUpperCase()}</span><div className="min-w-0"><p className="truncate text-sm font-semibold">{source.name}</p><p className="mt-0.5 text-[10px] text-muted">{source.coverageCount>0?"Reporting":"No current coverage"}</p></div></div>
            <div><p className="text-sm font-semibold tabular">{weight===null?"Unavailable":pct(weight)} <span className="text-[10px] font-normal text-muted">{learned?"":"prior"}</span></p>{weight!==null&&<Bar value={weight}/>}</div>
            <div className="col-start-1 sm:col-start-auto"><p className={"text-sm font-semibold tabular "+(best?.source.id===source.id?"text-positive":"")}>{quality===null?"Not graded":moneyline?quality.toFixed(3):pct(quality)}</p><p className="text-[10px] text-muted">{best?.source.id===source.id?"Lowest error":moneyline?"Brier score":"Robust error"}</p></div>
            <div className="col-start-2 text-xs text-muted sm:col-start-auto">{samples.toLocaleString()}<span className="sm:hidden"> samples</span></div>
            <ChevronDown className={"col-start-3 row-start-1 size-4 text-muted transition-transform sm:col-start-auto "+(open?"rotate-180":"")}/>
          </button>
          {open&&<div className="space-y-5 border-t bg-background/50 p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3"><div className="max-w-xl"><p className="font-semibold">{source.name}</p><p className="mt-1 text-xs leading-5 text-muted">{source.note}</p><p className="mt-2 text-xs text-muted">{source.kind} · {source.access}</p></div><a href={source.href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-lg border bg-surface px-3 py-2 text-xs font-semibold">Visit source <ArrowUpRight className="size-3"/></a></div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Metric label="Starting weight" value={moneyline?pct(ml?.priorWeight??PRIORS[source.id]??0):prop?pct(prop.baselineWeight):"Unavailable"}/>
              <Metric label="Current weight" value={weight===null?"Unavailable":pct(weight)}/>
              <Metric label={moneyline?"Accuracy":"Mean absolute error"} value={moneyline?ml?.sampleSize?pct(ml.accuracy):"No grades":prop?.sampleSize?num(prop.meanAbsoluteError):"No grades"}/>
              <Metric label={moneyline?"Log loss":"Effective samples"} value={moneyline?ml?.sampleSize?num(ml.logLoss):"No grades":prop?num(prop.effectiveSampleSize):"No grades"}/>
            </div>
            <div className="rounded-xl border bg-surface p-4 text-xs leading-6 text-muted"><p className="mb-2 font-semibold text-foreground">How the weight is calculated</p>
              {moneyline?<><p>Brier score = mean((predicted probability − actual outcome)²). Relative Brier performance adjusts the starting weight; sample-size confidence = clamp((n − 16) / 160, 0, 0.75). Weights are bounded and normalized to sum to 100%.</p>{ml?.sampleSize?<p className="mt-2">Recorded Brier: {ml.brierScore.toFixed(4)} · Effective week: {ml.effectiveWeek??"prior"}</p>:null}</>:<><p>Absolute error = |projection − actual|. Errors are normalized by forecast magnitude with a floor; low-information near-zero forecasts receive less influence.</p><p>Robust error = 50% weighted median + 30% confidence-adjusted recent median + 20% weighted 90th percentile. Target weight is proportional to 1 / max(robust error, 0.01). The model blends that target with the equal prior using effective sample confidence, then normalizes all weights.</p>{prop&&<p className="mt-2">Learning target: {pct(prop.learnedTarget)} · Confidence: {pct(prop.confidence)} · Effective week: {prop.weightWeek??"prior"} · Recovered grades: {prop.recoveredSampleSize}</p>}</>}
            </div>
            <div><p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Recent graded examples</p><div className="overflow-x-auto rounded-xl border bg-surface"><table className="w-full text-left text-xs"><thead className="border-b text-muted"><tr>{(moneyline?["Week / matchup","Probability","Outcome","Brier error"]:["Week / player","Projected","Actual","Absolute error"]).map(h=><th className="whitespace-nowrap p-3 font-medium" key={h}>{h}</th>)}</tr></thead><tbody>{moneyline?ml?.examples.map((e,i)=><tr key={i} className="border-b last:border-b-0"><td className="p-3">W{e.week} · {e.matchup} · {e.subject}</td><td className="p-3">{pct(e.probabilityBps/10000)}</td><td className="p-3">{e.outcome===1?"Win":e.outcome===0?"Loss":"Tie"}</td><td className="p-3">{((e.probabilityBps/10000-e.outcome)**2).toFixed(3)}</td></tr>):prop?.examples.map((e,i)=><tr key={i} className="border-b last:border-b-0"><td className="p-3">W{e.week} · {e.playerName}</td><td className="p-3">{num(e.projectedValue)}</td><td className="p-3">{num(e.actualValue)}</td><td className="p-3">{num(e.absoluteError)}</td></tr>)}{!(moneyline?ml?.examples.length:prop?.examples.length)&&<tr><td colSpan={4} className="p-4 text-muted">No verified graded examples yet.</td></tr>}</tbody></table></div></div>
            <p className="text-[11px] text-muted">Last capture: {date(source.lastCapturedAt)} · Last grade: {date(source.lastGradedAt)}</p>
          </div>}
        </article>
      })}
      {!entries.length&&<p className="p-5 text-sm text-muted">No sources available for this statistic.</p>}
    </section>
    {!moneyline&&model&&model.sampleSize>0&&<section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-surface p-4"><div><p className="text-sm font-semibold">Huddlemark composite</p><p className="text-xs text-muted">Model output, not an individual source</p></div><div className="text-right"><p className="text-sm font-semibold">{model.normalizedRobustError===null?"Unavailable":pct(model.normalizedRobustError)}</p><p className="text-xs text-muted">{model.sampleSize.toLocaleString()} grades</p></div></section>}
  </main>;
}
