"use client";
import { ChevronDown, FlaskConical, Star, X } from "lucide-react";
import { useMemo,useState } from "react";
import type { MarketOpportunity } from "@/lib/markets/types";
import { resultsPickKey } from "@/lib/model/results-pick-key";
import { cn,formatPercent } from "@/lib/utils";
import { PlatformMark } from "./platform-mark";
import { SubjectVisual } from "./subject-visual";
import { usePlayerVisuals } from "./player-visuals";
import { BetLab } from "./lazy-bet-lab";
import {ResearchReferenceButton} from "./research-reference-button";
import { displayMarketTitle, displayContext, displayPickSide, americanOdds, profitOn100, hitCount, hitRate, scoreTone, scoreLabel, edgeLabel, ScoreRing, ScoreMovementBadge, Metric } from "./market-card-ui";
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
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {visibleGroups.map(({ key, lines, best: market }, index) => {
          const rate = hitRate(market);
          const profit = profitOn100(market);
          const alternates = lines.slice(1);

          return (
            <div
              key={key}
              className={cn(
                "pick-card pick-card-enter relative flex h-full flex-col rounded-2xl border bg-surface text-left [content-visibility:auto] [contain-intrinsic-size:auto_290px]",
                scoreTone(market.lynervaScore),
              )}
              style={{ animationDelay: `${Math.min(index, 10) * 35}ms` }}
            >
              <button
                type="button"
                onClick={() => setSelected(market)}
                className="flex w-full flex-1 flex-col p-4 text-left sm:p-5"
              >
                <div className="flex items-start gap-4 sm:min-h-[116px]">
                  <div className="relative">
                    <SubjectVisual
                      market={market}
                      visual={visuals[market.canonical?.subject ?? ""]}
                    />
                    <span className="rank-badge absolute -left-1.5 -top-1.5 grid size-5 place-items-center rounded-full text-[9px] font-bold">{index + 1}</span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <PlatformMark platform={market.platform} />
                      <span className="opportunity-label rounded-full px-2 py-0.5 text-[9px] font-semibold">
                        Research score
                      </span>
                      {edgeLabel(market) ? (
                        <span className="rounded-full bg-positive-bg px-2 py-0.5 text-[9px] font-semibold text-positive">
                          {edgeLabel(market)}
                        </span>
                      ) : null}
                      {market.isLive ? <span className="live-badge rounded-full bg-negative-bg px-1.5 py-0.5 text-[9px] font-bold uppercase text-negative">Live</span> : null}
                      {!market.isLive &&
                      market.model.components?.injuryRisk &&
                      market.model.components.injuryRisk !== "low" ? (
                        <span
                          className={cn(
                            "rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase",
                            market.model.components.injuryRisk === "high" ||
                            market.model.components.injuryRisk === "out"
                              ? "bg-negative-bg text-negative"
                              : "bg-warning-bg text-warning",
                          )}
                        >
                          Injury risk
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-2 line-clamp-2 text-[15px] font-semibold leading-6">
                      {resultsStarKeys.has(resultsPickKey({
                        platform: market.platform,
                        platformMarketId: market.platformMarketId,
                        platformOutcomeId: market.platformOutcomeId,
                        side: market.recommendedSide,
                      })) ? (
                        <span
                          className="mr-1.5 inline-flex align-middle text-amber-500"
                          title="Currently projected for the Results page's frozen weekly 15-pick scorecard. Can change before kickoff."
                          aria-label="Projected Results scorecard pick"
                        >
                          <Star className="size-4 fill-current" aria-hidden="true" />
                        </span>
                      ) : null}
                      <span className="mr-1.5 text-positive">{displayPickSide(market)}</span>
                      {displayMarketTitle(market)}
                    </div>
                    <div className="mt-1 text-[11px] text-faint">{displayContext(market)}</div>
                  </div>
                  <div className="flex shrink-0 flex-col items-center">
                    <ScoreRing score={market.lynervaScore} />
                    <ScoreMovementBadge market={market} compact />
                  </div>
                </div>

                <div className="metric-strip mt-4 grid grid-cols-2 gap-x-5 gap-y-3 rounded-xl border border-transparent bg-background p-3.5 sm:grid-cols-4 sm:gap-3">
                  <Metric label="Market" value={formatPercent(market.executablePriceBps)} />
                  <Metric label="Model" value={formatPercent(market.recommendedProbabilityBps)} emphasis />
                  <Metric label="Role-adjusted" value={rate === null ? "n/a" : `${rate}%`} />
                  <Metric label="$100 hypothetical payout" value={profit === null ? "—" : `$${profit.toFixed(0)}`} />
                </div>

                <div className="mt-auto flex items-center justify-between gap-3 pt-3.5 text-[10px] text-muted">
                  <span>{americanOdds(market.executablePriceBps)} equivalent</span>
                  <span className="inline-flex items-center gap-1 font-medium text-foreground/80">
                    <FlaskConical size={11} />
                    Details
                  </span>
                </div>
              </button>

              <ResearchReferenceButton market={market}/>
              {alternates.length ? (
                <div className="border-t">
                  <button
                    type="button"
                    onClick={() => setAlternateGroup({ key, lines: alternates })}
                    className="flex w-full items-center justify-between px-4 py-3 text-xs font-medium text-muted transition-colors hover:bg-surface-raised hover:text-foreground"
                  >
                    <span>{alternates.length} alternate line{alternates.length === 1 ? "" : "s"}{alternates.some(alt => resultsStarKeys.has(resultsPickKey({ platform: alt.platform, platformMarketId: alt.platformMarketId, platformOutcomeId: alt.platformOutcomeId, side: alt.recommendedSide }))) ? <Star className="ml-1 inline size-3 fill-current text-amber-500" aria-label="Results pick among alternate lines" /> : null}</span>
                    <ChevronDown size={14} />
                  </button>
                </div>
              ) : null}
            </div>
          );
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
