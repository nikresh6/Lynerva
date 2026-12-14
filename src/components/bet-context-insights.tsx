"use client";

import { Activity, ChartNoAxesCombined, Shield, HeartPulse, Users, Wind, CalendarDays } from "lucide-react";
import type { MarketOpportunity } from "@/lib/markets/types";

type Comparison = { label: string; value: number };
type Insight = { title: string; summary: string; detail: string; values?: Comparison[]; icon: typeof Activity };

const fmt = (v: number) => Number.isInteger(v) ? String(v) : v.toFixed(1);
const valid = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const average = (values: number[]) => values.reduce((sum,v) => sum + v, 0) / values.length;
const usable = (values: unknown[]) => values.filter(valid);

function ContextComparison({ values }: { values: Comparison[] }) {
  const max = Math.max(1, ...values.map(v => Math.abs(v.value)));
  return <div className="mt-3 space-y-2.5">{values.map(v =>
    <div className="grid grid-cols-[minmax(76px,1fr)_minmax(36px,1.4fr)_auto] items-center gap-2 text-[11px]" key={v.label}>
      <span className="text-muted">{v.label}</span>
      <span className="h-1.5 overflow-hidden rounded-full bg-surface-raised" aria-hidden="true"><span className="block h-full rounded-full bg-accent" style={{width: Math.abs(v.value)/max*100+"%"}} /></span>
      <strong className="tabular">{fmt(v.value)}</strong>
    </div>
  )}</div>;
}

export function BetContextInsights({ market, sample = false }: { market: MarketOpportunity; sample?: boolean }) {
  const { evidence, components } = market.model;
  const canonical = market.canonical;
  const subject = canonical?.subject || "Player";
  const family = canonical?.family || "";
  const stat = (canonical?.statistic || family || "stat").replaceAll("_", " ");
  const week = components?.projectionWeek;
  const season = components?.projectionSeason;
  // Use only completed evidence preceding the forecast week when that cutoff is known.
  const games = (evidence.recentGames ?? []).filter(g => valid(g.value) && (!valid(week) || !valid(season) || g.season < season || (g.season === season && g.week < week)))
    .toSorted((a,b) => b.season-a.season || b.week-a.week);
  const currentSeasonGames = valid(season) ? games.filter(g => g.season === season) : games;
  const insights: Insight[] = [];
  const history = currentSeasonGames.length ? currentSeasonGames.slice(0,5).map(g=>g.value) : (!evidence.recentGames?.length ? usable(evidence.recentValues ?? []).slice(0,5) : []);
  if (history.length >= 2) {
    const mean = average(history);
    const threshold = canonical?.threshold;
    insights.push({title:"Recent production",icon:ChartNoAxesCombined,summary:subject+" averaged "+fmt(mean)+" "+stat+" across "+history.length+" recorded games.",detail:sample?"Illustrative game values, not actual NFL statistics.":"Descriptive history, not a forecast or an estimate of a causal effect.",values:valid(threshold)&&threshold>=0&&mean>=0?[{label:"Game average",value:mean},{label:"Market line",value:threshold}]:undefined});
  }
  const passing = family.startsWith("passing_");
  const rushing = family.startsWith("rushing_");
  const receiving = family.startsWith("receiving_") || family==="receptions" || family==="longest_reception";
  const multi = family==="touchdowns" || family==="fantasy_points";
  const workload = [
    { key:"passingAttempts", label:"Pass attempts", relevant:passing||multi },
    { key:"rushingAttempts", label:"Carries", relevant:rushing||multi },
    { key:"targets", label:"Targets", relevant:receiving||multi },
    { key:"receptions", label:"Receptions", relevant:receiving||multi },
  ] as const;
  const relevantWorkload = workload.filter(w=>w.relevant);
  for (const {key,label} of relevantWorkload) {
    const recent=usable(currentSeasonGames.slice(0,3).map(g=>g[key]));
    const previous=usable(currentSeasonGames.slice(3,8).map(g=>g[key]));
    if(recent.length>=2&&previous.length>=2){
      const a=average(recent), b=average(previous);
      insights.push({title:label+" trend",icon:Activity,summary:"Averaged "+fmt(a)+" "+label.toLowerCase()+" across "+recent.length+" recent games versus "+fmt(b)+" in "+previous.length+" previous games.",detail:sample?"Fictional usage data for the interface preview.":"Observed usage; role changes and game script can alter future workload.",values:[{label:"Recent",value:a},{label:"Previous",value:b}]});
    }
  }
  const workloadAvailable=insights.some(i=>i.title.endsWith(" trend"));
  const contextNeeds = passing ? ["Pass protection and pressure", "Receiver and tight end availability", "Opposing pass defense"] : rushing ? ["Backfield rotation and competition", "Run blocking and offensive line", "Opposing run defense and game script"] : receiving ? ["Quarterback and passing distribution", "Receiver and tight end competition", "Coverage and opposing pass defense"] : multi ? ["Personnel and role changes", "Red-zone opportunities and game script", "Opposing defense"] : ["Personnel and lineup changes", "Opponent tendencies"];
  if(!workloadAvailable && valid(components?.roleRecentOpportunity) && valid(components?.rolePriorOpportunity)){
    insights.push({title:"Role and opportunity",icon:Activity,summary:"The model records recent opportunity at "+fmt(components.roleRecentOpportunity)+" versus "+fmt(components.rolePriorOpportunity)+" previously.",detail:"Model opportunity measure; units depend on the underlying statistic.",values:[{label:"Recent",value:components.roleRecentOpportunity},{label:"Prior",value:components.rolePriorOpportunity}]});
  }
  const matchup=canonical?.matchup?.split("-") ?? [];
  const team=currentSeasonGames.find(g=>g.team)?.team;
  const opponent=team&&matchup.includes(team)?matchup.find(t=>t!==team):null;
  const opponentGames=opponent?currentSeasonGames.filter(g=>g.opponent===opponent):[];
  if(opponentGames.length>=2&&history.length>=2){
    const a=average(opponentGames.map(g=>g.value)), b=average(history);
    insights.push({title:"Opponent history",icon:Shield,summary:subject+" averaged "+fmt(a)+" "+stat+" in "+opponentGames.length+" recorded games against "+opponent+".",detail:sample?"Illustrative opponent comparison only.":"Small player-specific comparison, not a defensive ranking or causal adjustment.",values:[{label:"vs "+opponent,value:a},{label:"Recent form",value:b}]});
  }
  const injury=components?.injuryStatus;
  const personnel=components?.teammateContextNotes?.filter(Boolean) ?? [];
  if(injury) insights.unshift({title:"Player availability",icon:HeartPulse,summary:injury+(components?.injuryDetail?" · "+components.injuryDetail:""),detail:sample?"Fictional availability scenario only.":components?.injurySources?.length?"Model sources: "+components.injurySources.join(", "):"Recorded model status; not a confirmed game-day lineup."});
  if(personnel.length) insights.unshift({title:"Personnel and teammate changes",icon:Users,summary:personnel[0],detail:sample?"Fictional personnel scenario only.":personnel.slice(1,3).join(" · ") || "Existing model context; observed relationships do not establish causation."});
  const modelContext = components?.contextAdjustmentBps;
  const showAdjustment = !sample && valid(modelContext);
  return <section className="rounded-2xl border bg-background p-4" aria-label="Context engine">
    <header className="mb-4 flex items-start justify-between gap-3"><div><p className="text-[10px] font-semibold uppercase tracking-widest text-accent">Football intelligence</p><h3 className="mt-1 text-lg font-semibold tracking-tight">Context engine</h3><p className="mt-1 text-[11px] leading-5 text-muted">{sample?"Sample evidence only. No real injury or lineup information is implied.":"Observed evidence and existing model inputs. Research notes do not create new forecast adjustments."}</p></div></header>
    <div className="space-y-2.5">
      {insights.map(item=>{const Icon=item.icon;return <article className="rounded-xl border bg-surface p-3.5" key={item.title}>
        <div className="flex items-center gap-2.5"><span className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent-bg text-accent"><Icon size={16}/></span><h4 className="text-sm font-semibold">{item.title}</h4></div>
        <p className="mt-2 text-xs leading-5">{item.summary}</p>
        {item.values&&item.values.every(v=>v.value>=0)&&<ContextComparison values={item.values}/>}
        <p className="mt-2 text-[10px] leading-4 text-muted">{item.detail}</p>
      </article>;})}
      {showAdjustment&&<article className="rounded-xl border bg-surface p-3.5"><h4 className="text-xs font-semibold">Recorded model adjustment</h4><p className="mt-1 text-lg font-semibold tabular">{modelContext>0?"+":""}{(modelContext/100).toFixed(2)}pp</p><p className="text-[10px] leading-4 text-muted">Existing model probability adjustment on its native side. No additional adjustment is calculated by these notes.</p></article>}
      <div className="rounded-xl border bg-surface p-3.5"><h4 className="text-xs font-semibold">Coverage</h4><div className="mt-2 space-y-2 text-[11px] text-muted">
        {!injury&&<p className="flex items-center gap-2"><HeartPulse size={13}/> Player availability not verified</p>}
        {!personnel.length&&<p className="flex items-center gap-2"><Users size={13}/> Teammate availability not verified</p>}
        {contextNeeds.map(label=><p key={label} className="flex items-center gap-2"><Users size={13}/> {label}: dedicated evidence not connected</p>)}
        {!workloadAvailable&&relevantWorkload.length>0&&<p className="flex items-center gap-2"><Activity size={13}/> Insufficient comparable workload history</p>}
        {opponentGames.length<2&&<p className="flex items-center gap-2"><Shield size={13}/> Insufficient comparable opponent history</p>}
        <p className="flex items-center gap-2"><CalendarDays size={13}/> Rest and travel evidence unavailable</p>
        <p className="flex items-center gap-2"><Wind size={13}/> {sample?"Kickoff forecast unavailable in sample mode":"See the separate game-day weather report below"}</p>
      </div></div>
    </div>
  </section>;
}
