"use client";
import { ChevronDown, Star, X } from "lucide-react";
import { useMemo,useState } from "react";
import type { MarketOpportunity } from "@/lib/markets/types";
import { resultsPickKey } from "@/lib/model/results-pick-key";
import { formatPercent } from "@/lib/utils";
import { SubjectVisual } from "./subject-visual";
import { usePlayerVisuals } from "./player-visuals";
import { BetLab } from "./lazy-bet-lab";
import {ResearchReferenceButton} from "./research-reference-button";
import { displayMarketTitle, displayContext, displayPickSide, profitOn100, hitRate, ScoreRing } from "./market-card-ui";
export { BetLab } from "./lazy-bet-lab";
export function MarketTable({
  markets,
  emptyMessage = "No NFL markets match these filters.",
  resultsStarKeys = new Set<string>(),
  resultsOnly = false,
}: {
  markets: MarketOpportunity[];
  emptyMessage?: string;
  resultsStarKeys?: ReadonlySet<string>;
  resultsOnly?: boolean;
}) {
  const [selected, setSelected] = useState<MarketOpportunity | null>(null);
  const [alternateGroup, setAlternateGroup] = useState<{ key: string; lines: MarketOpportunity[] } | null>(null);
  

  const groups = useMemo(() => {
    const sorted = markets; // server order honors the selected sort
    if (resultsOnly) {
      // Every starred market is individually visible; don't group a Results
      // selection as a hidden alternate or truncate it to top-30 score rank.
      return sorted.map((market) => ({
        key: resultsPickKey({
          platform: market.platform,
          platformMarketId: market.platformMarketId,
          platformOutcomeId: market.platformOutcomeId,
          side: market.recommendedSide,
        }),
        lines: [market],
        best: market,
      }));
    }
    const map = new Map<string, MarketOpportunity[]>();
    for (const market of sorted) {
      const canonical = market.canonical;
      const key = canonical
        ? [canonical.matchup, canonical.family, canonical.subject ?? "", canonical.statistic ?? "", market.recommendedSide ?? ""].join(":")
        : `${market.platform}:${market.platformMarketId}`;
      const group = map.get(key) ?? [];
      group.push(market);
      map.set(key, group);
    }
    const allGroups = [...map.entries()]
      .map(([key, lines]) => ({ key, lines, best: lines[0]! }));

    // The board is a pure score ranking. Stat-family differences belong in
    // probability calibration, never in forced leaderboard slots.
    return allGroups;
  }, [markets, resultsOnly]);

  const playerNames = useMemo(
    () =>
      groups
        .map(({ best }) => best.canonical?.subject ?? "")
        .filter(Boolean),
    [groups],
  );
  const visuals = usePlayerVisuals(playerNames);
  const visibleGroups = groups;

  if (!groups.length) {
    return (
      <div className="premium-panel rounded-2xl px-6 py-16 text-center">
        <p className="font-medium">{emptyMessage}</p>
        <p className="mt-1 text-xs text-muted">Try another filter or check back when markets move.</p>
      </div>
    );
  }

  return (
    <>
      <div className="hm-card-grid">
        {visibleGroups.map(({key,lines,best:market},index)=>{
          const alternates=lines.slice(1),starred=resultsStarKeys.has(resultsPickKey({platform:market.platform,platformMarketId:market.platformMarketId,platformOutcomeId:market.platformOutcomeId,side:market.recommendedSide}));
          const prob=market.recommendedProbabilityBps,price=market.executablePriceBps,rate=hitRate(market),components=market.model.components;
          const pct=(v:number|null)=>Math.max(0,Math.min(100,(v??0)/100));
          return <article className="hm-forecast" key={key}><button type="button" onClick={()=>setSelected(market)} className="w-full p-4 sm:p-5 text-left">
            <div className="flex items-center gap-3"><SubjectVisual market={market} visual={visuals[market.canonical?.subject??""]}/><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><span className="hm-kicker">#{index+1} · {displayContext(market)}</span>{starred?<Star className="size-4 fill-current text-amber-500" aria-label="Results shortlist"/>:null}</div><h3 className="mt-1 text-base font-semibold leading-5">{displayMarketTitle(market)}</h3><p className="mt-1 text-xs text-muted">{displayPickSide(market)} · {market.platform}</p></div><div className="text-right shrink-0"><p className="hm-stat !text-xl">{market.lynervaScore??"N/A"}</p><p className="text-[10px] text-muted">Research score</p><p className="text-[10px] text-muted">Unvalidated</p></div></div>
            <div className="mt-5 space-y-3"><div><div className="flex justify-between text-xs mb-1.5"><span className="text-muted">Market probability</span><span className="font-semibold tabular">{formatPercent(price)}</span></div><div className="hm-metric-track"><span className="bg-muted/60" style={{width:pct(price)+"%"}}/></div></div><div><div className="flex justify-between text-xs mb-1.5"><span className="text-accent font-medium">Model estimate</span><span className="font-semibold tabular">{formatPercent(prob)}</span></div><div className="hm-metric-track"><span className="bg-accent" style={{width:pct(prob)+"%"}}/></div></div></div>
            <div className="flex flex-wrap items-center gap-2 mt-4 text-xs"><span className="hm-tag">{components?.projectionSourceCount??0} projection sources</span>{rate!==null?<span className="hm-tag">{rate}% role-adjusted history</span>:null}{components?.injuryRisk&&components.injuryRisk!=="low"?<span className="hm-tag text-warning">Injury context</span>:null}</div>
            <div className="mt-4 flex justify-between items-center border-t pt-3 text-xs"><span className="text-muted">{market.modelObservation?"Saved model observation":"Legacy observation"}</span><span className="font-semibold text-accent inline-flex items-center gap-1">View research <ChevronDown size={15} className="-rotate-90"/></span></div>
          </button><ResearchReferenceButton market={market}/>{alternates.length?<button type="button" onClick={()=>setAlternateGroup({key,lines:alternates})} className="flex w-full min-h-11 items-center justify-between border-t px-4 py-3 text-xs text-muted"><span>{alternates.length} alternate lines {alternates.some(alt=>resultsStarKeys.has(resultsPickKey({platform:alt.platform,platformMarketId:alt.platformMarketId,platformOutcomeId:alt.platformOutcomeId,side:alt.recommendedSide})))?<Star className="inline size-3 fill-current text-amber-500" aria-label="Shortlisted alternate"/>:null}</span><ChevronDown size={15}/></button>:null}</article>;
        })}
      </div>

      {alternateGroup ? (
        <div className="fixed inset-0 z-[65] grid place-items-center p-4 sm:p-6" role="dialog" aria-modal="true" aria-label="Alternate lines">
          <button type="button" className="absolute inset-0 bg-[var(--overlay)] backdrop-blur-[2px]" onClick={() => setAlternateGroup(null)} aria-label="Close alternate lines" />
          <div className="sheet-enter relative z-10 w-full max-w-[680px] overflow-hidden rounded-[24px] border bg-surface shadow-[0_28px_100px_rgb(0_0_0/0.5)]">
            <div className="flex items-center justify-between border-b px-5 py-4">
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-faint">Alternate lines</div>
                <div className="mt-1 text-sm font-semibold">{displayContext(alternateGroup.lines[0]!)}</div>
              </div>
              <button type="button" onClick={() => setAlternateGroup(null)} className="grid size-9 place-items-center rounded-full border bg-background text-muted hover:text-foreground" aria-label="Close alternate lines"><X size={15} /></button>
            </div>
            <div className="scrollbar-subtle max-h-[min(68vh,620px)] space-y-2 overflow-y-auto overscroll-contain p-3 sm:p-4">
              {alternateGroup.lines.map((alt) => {
                const altProfit = profitOn100(alt);
                return (
                  <button
                    key={`${alt.platform}:${alt.platformMarketId}:${alt.platformOutcomeId ?? "yes"}`}
                    type="button"
                    onClick={() => { setSelected(alt); setAlternateGroup(null); }}
                    className="group flex w-full items-center gap-4 rounded-2xl border bg-background p-3.5 text-left transition-colors hover:border-border-strong hover:bg-surface-raised sm:p-4"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-base font-semibold">
                        {resultsStarKeys.has(resultsPickKey({ platform: alt.platform, platformMarketId: alt.platformMarketId, platformOutcomeId: alt.platformOutcomeId, side: alt.recommendedSide })) ? <Star className="mr-1.5 inline size-4 fill-current text-amber-500" aria-label="Projected Results pick" /> : null}
                        <span className="mr-1.5 text-positive">{displayPickSide(alt)}</span>
                        {alt.canonical?.threshold ?? displayMarketTitle(alt)}
                      </div>
                      <div className="mt-1 text-[11px] text-muted">
                        {formatPercent(alt.executablePriceBps)} market · <span className="font-medium text-positive">{formatPercent(alt.recommendedProbabilityBps)} model</span>
                      </div>
                      <div className="mt-2 text-[11px] text-muted">
                        $100 profit <span className="font-semibold tabular text-foreground">{altProfit === null ? "—" : `${altProfit.toFixed(0)}`}</span>
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-col items-center gap-1">
                      <ScoreRing score={alt.lynervaScore} size={56} />
                      <span className="text-[8px] font-semibold uppercase tracking-[0.14em] text-faint">Score</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}

      {selected ? <BetLab market={selected} onClose={() => setSelected(null)} /> : null}
    </>
  );
}
