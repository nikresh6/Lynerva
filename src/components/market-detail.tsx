"use client";
import {ResearchReferenceButton} from "./research-reference-button";

import { CloudSun, ExternalLink, FlaskConical, HeartPulse, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { MarketOpportunity } from "@/lib/markets/types";
import { ACTIVE_PROJECTION_SOURCES } from "@/lib/model/source-weighting";
import { cn, formatPercent, relativeTime, titleCase } from "@/lib/utils";
import { PlatformMark } from "./platform-mark";
import { SubjectVisual } from "./subject-visual";
import { usePlayerVisuals } from "./player-visuals";

import { displayMarketTitle, displayContext, displayPickSide, americanOdds, profitOn100, hitCount, hitRate, scoreTone, scoreLabel, edgeLabel, ScoreRing, ScoreMovementBadge, Metric } from "./market-card-ui";
function didPickHit(market: MarketOpportunity, value: number) {
  const threshold = market.canonical?.threshold;
  const direction = market.canonical?.direction;
  if (threshold === null || threshold === undefined || !direction) return false;
  const contractHit =
    direction === "under" ? value < threshold : value >= threshold;
  return market.recommendedSide === "no" ? !contractHit : contractHit;
}

function historyGameLabel(
  market: MarketOpportunity,
  game: NonNullable<MarketOpportunity["model"]["evidence"]["recentGames"]>[number],
) {
  const family = market.canonical?.family;
  const prefix = [
    `Week ${game.week}`,
    game.team && game.opponent ? `${game.team} vs ${game.opponent}` : null,
  ].filter(Boolean).join(" · ");

  if (family === "rushing_yards") {
    return `${prefix} · ${game.rushingAttempts ?? "?"} rushes · ${game.value} rushing yards`;
  }
  if (family === "receiving_yards") {
    const usage =
      game.targets !== null && game.targets !== undefined
        ? `${game.receptions ?? "?"} catches on ${game.targets} targets`
        : game.receptions !== null && game.receptions !== undefined
          ? `${game.receptions} catches`
          : null;
    return [prefix, usage, `${game.value} receiving yards`].filter(Boolean).join(" · ");
  }
  if (family === "receptions") {
    const targets =
      game.targets !== null && game.targets !== undefined
        ? ` on ${game.targets} targets`
        : "";
    return `${prefix} · ${game.value} receptions${targets}`;
  }
  if (family === "passing_yards") {
    const attempts =
      game.passingAttempts !== null && game.passingAttempts !== undefined
        ? `${game.passingAttempts} pass attempts · `
        : "";
    return `${prefix} · ${attempts}${game.value} passing yards`;
  }
  if (family === "passing_touchdowns") {
    const attempts =
      game.passingAttempts !== null && game.passingAttempts !== undefined
        ? `${game.passingAttempts} pass attempts · `
        : "";
    return `${prefix} · ${attempts}${game.value} passing TD${game.value === 1 ? "" : "s"}`;
  }
  if (family === "touchdowns" || family === "rushing_touchdowns" || family === "receiving_touchdowns") {
    const usage = [
      game.rushingAttempts !== null && game.rushingAttempts !== undefined
        ? `${game.rushingAttempts} rushes`
        : null,
      game.targets !== null && game.targets !== undefined
        ? `${game.targets} targets`
        : null,
    ].filter(Boolean).join(" · ");
    return [prefix, usage, `${game.value} TD${game.value === 1 ? "" : "s"}`].filter(Boolean).join(" · ");
  }
  if (family === "passing_interceptions") {
    return `${prefix} · ${game.value} interception${game.value === 1 ? "" : "s"}`;
  }

  return `${prefix} · ${game.value}`;
}

function PastPerformance({ market }: { market: MarketOpportunity }) {
  const values = market.model.evidence.recentValues ?? [];
  const threshold = market.canonical?.threshold ?? null;
  const count = hitCount(market);

  if (market.canonical?.family === "moneyline") {
    const evidence = market.model.evidence;
    const games = evidence.seasonGames ?? evidence.sampleSize;
    const wins = evidence.seasonHits;
    return (
      <section className="rounded-2xl border bg-background p-4">
        <h3 className="text-sm font-semibold">2026 team form</h3>
        {games > 0 && wins !== null ? (
          <>
            <div className="mt-3 flex items-end gap-2">
              <span className="text-2xl font-bold tabular">{wins} wins</span>
              <span className="pb-0.5 text-[10px] text-muted">
                in {games} regular-season game{games === 1 ? "" : "s"}
              </span>
            </div>
            <p className="mt-2 text-xs leading-5 text-muted">
              Huddlemark uses only completed 2026 regular-season games for team form. Older seasons, preseason, and playoffs are excluded.
            </p>
          </>
        ) : (
          <p className="mt-2 text-xs text-muted">
            No completed 2026 regular-season team sample is available yet.
          </p>
        )}
      </section>
    );
  }

  if (!values.length || threshold === null) {
    return (
      <section className="rounded-2xl border bg-background p-4">
        <h3 className="text-sm font-semibold">Past performance</h3>
        <p className="mt-2 text-xs text-muted">Not enough comparable regular-season history is available for this market.</p>
      </section>
    );
  }

  const detailed =
    market.model.evidence.recentGames?.slice(0, 10) ??
    values.slice(0, 10).map((value, index) => ({
      season: 2026,
      week: Math.max(1, values.length - index),
      value,
    }));
  const recent = detailed.toReversed();
  const maxValue = Math.max(...recent.map((game) => game.value), threshold, 1);
  const chartMax = Math.max(maxValue * 1.14, threshold * 1.14, 1);
  const thresholdPct = Math.min(100, Math.max(0, (threshold / chartMax) * 100));

  return (
    <section className="rounded-2xl border bg-background p-4">
      <div className="mb-4 flex items-end justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">Past performance</h3>
          <p className="mt-1 text-xs text-muted">
            {count ? `Raw 2026 record: this pick hit in ${count.hits} of ${count.games} game${count.games === 1 ? "" : "s"}.` : "2026 regular-season games only."}
          </p>
        </div>
        <span className="rounded-lg border bg-surface px-2.5 py-1.5 text-[10px] font-medium">Line {threshold}</span>
      </div>

      <div className="relative h-32">
        <div
          className="pointer-events-none absolute inset-x-0 z-10 border-t border-dashed border-accent/70"
          style={{ bottom: `${thresholdPct}%` }}
        >
          <span className="absolute -top-4 left-0 rounded bg-background px-1.5 py-0.5 text-[8px] font-semibold text-accent">
            Need {threshold}
          </span>
        </div>
        <div className="flex h-full items-end gap-1.5">
          {recent.map((game) => {
            const hit = didPickHit(market, game.value);
            const tooltip = historyGameLabel(market, game);
            return (
              <div
                key={`${game.season}:${game.week}`}
                className="group relative flex h-full min-w-0 flex-1 items-end"
                title={tooltip}
              >
                <div
                  className={cn(
                    "w-full rounded-t-md transition-opacity group-hover:opacity-80",
                    hit ? "bg-positive" : "bg-border-strong",
                  )}
                  style={{ height: `${Math.max(5, (game.value / chartMax) * 100)}%` }}
                />
                <div className="pointer-events-none absolute bottom-[calc(100%+8px)] left-1/2 z-20 hidden w-max max-w-56 -translate-x-1/2 rounded-lg border bg-surface px-2.5 py-2 text-[9px] leading-4 text-foreground shadow-lg group-hover:block">
                  {tooltip}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="mt-2 flex gap-1.5">
        {recent.map((game) => (
          <div key={`label:${game.season}:${game.week}`} className="min-w-0 flex-1 text-center">
            <p className="text-[8px] font-semibold uppercase tracking-[0.04em] text-muted">W{game.week}</p>
            <p className="mt-0.5 text-[8px] tabular text-faint">{game.value}</p>
          </div>
        ))}
      </div>

      <div className="mt-3 flex items-center gap-4 text-[10px] text-muted">
        <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-sm bg-positive" /> Hit</span>
        <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-sm bg-border-strong" /> Miss</span>
        <span className="inline-flex items-center gap-1.5"><span className="w-3 border-t border-dashed border-accent" /> Market line</span>
      </div>
    </section>
  );
}

interface WeatherPayload {
  available: boolean;
  indoor?: boolean;
  condition?: string;
  temperatureF?: number | null;
  windMph?: number | null;
  rainChance?: number | null;
  impact?: {
    tone: "positive" | "negative" | "neutral";
    label: string;
    detail: string;
  };
  message?: string;
}

function WeatherCard({ market }: { market: MarketOpportunity }) {
 const id=market.modelObservation?.contextObservationId;
 type Context={capturedAt:string;weather:{status:string;data:{indoor:boolean;weather:{temperatureF:number;windMph:number;precipitationProbability:number}|null;exposure:string}|null};daily:{depthStatus:string;snapStatus:string;depthCount:number;snapCount:number;observedAt:string|null};injury:{status:string;count:number;observedAt:string|null};history:{status:string;count:number}};
 const [data,setData]=useState<Context|null>(null),[loading,setLoading]=useState(Boolean(id));
 useEffect(()=>{if(!id)return;const controller=new AbortController();fetch("/api/context?"+new URLSearchParams({id}),{signal:controller.signal}).then(r=>r.ok?r.json():Promise.reject()).then(v=>{if(!controller.signal.aborted)setData(v);}).catch(()=>undefined).finally(()=>{if(!controller.signal.aborted)setLoading(false);});return()=>controller.abort();},[id]);
 const weather=data?.weather.data?.weather;
 return <section className="rounded-2xl border bg-background p-4"><h3 className="flex items-center gap-2 text-sm font-semibold"><CloudSun size={16}/> Pregame context</h3>
 {loading?<p className="mt-3 text-xs text-muted">Reading saved observation…</p>:!data?<p className="mt-3 text-xs text-muted">No timestamped context observation for this model.</p>:<><p className="mt-2 text-xs text-muted">Captured {new Date(data.capturedAt).toLocaleString()}. Research evidence, not an additional model adjustment.</p>
 <div className="mt-4 grid grid-cols-3 gap-3"><Metric label="Exposure" value={data.weather.data?.exposure??"Unknown"}/><Metric label="Temperature" value={weather?Math.round(weather.temperatureF)+"°F":"Unavailable"}/><Metric label="Wind / rain" value={weather?Math.round(weather.windMph)+" mph · "+Math.round(weather.precipitationProbability)+"%":"Unavailable"}/></div>
 <div className="mt-4 space-y-2 border-t pt-3 text-xs text-muted">{[["Injury feed",data.injury.status+" · "+data.injury.count+" reports"],["Depth chart",data.daily.depthStatus+" · "+data.daily.depthCount+" records"],["Snap history",data.daily.snapStatus+" · "+data.daily.snapCount+" records"],["Past utilization",data.history.status+" · "+data.history.count+" rows"],["Coaching intentions","Unverified"]].map(([name,value])=><div key={name} className="flex justify-between gap-3"><span>{name}</span><span className="text-right">{value}</span></div>)}</div><p className="mt-3 text-[10px] text-muted">Missing reports do not imply a healthy roster. Future game plans are unknown.</p></>}
 </section>;
}

function LiveCheckpoint({ market }: { market: MarketOpportunity }) {
  const components = market.model.components;
  const current = components?.liveCurrentValue ?? null;
  const projected = components?.liveProjectedFinal ?? null;
  const remaining = components?.liveRemainingFraction ?? null;
  const threshold = market.canonical?.threshold ?? null;
  const subject = market.canonical?.subject ?? "The player";
  const pick = displayPickSide(market);

  if (!market.isLive) return null;

  if (current === null || threshold === null) {
    return (
      <section className="rounded-2xl border border-warning/25 bg-warning-bg p-4">
        <p className="text-[9px] font-semibold uppercase tracking-[0.1em] text-warning">
          Live checkpoint
        </p>
        <h3 className="mt-2 text-sm font-semibold">
          Current player stat unavailable
        </h3>
        <p className="mt-2 text-xs leading-5 text-muted">
          Huddlemark will not explain this pick with a stale pregame stat.
          Reopen the card after the next live-data refresh.
        </p>
      </section>
    );
  }

  const over = pick === "Over" || pick === "Yes";
  const gap = threshold - current;
  const projectedMargin = projected === null ? null : projected - threshold;
  const gameComplete =
    remaining === null ? null : Math.round((1 - remaining) * 100);
  const progress = Math.max(
    0,
    Math.min(100, threshold === 0 ? 100 : (current / threshold) * 100),
  );
  const neededText = over
    ? gap <= 0
      ? "Already past the line"
      : gap.toFixed(1) + " more"
    : gap <= 0
      ? "Already past the line"
      : "Fewer than " + gap.toFixed(1) + " more";
  const projectionExplanation =
    projectedMargin === null
      ? "The model is using the current " +
        current.toFixed(1) +
        " plus the time left, but a stable final projection is not ready yet."
      : "Based on the current pace and time left, Huddlemark projects " +
        projected!.toFixed(1) +
        "—" +
        Math.abs(projectedMargin).toFixed(1) +
        (projectedMargin >= 0 ? " above " : " below ") +
        "the line. That live path is why the model currently prefers " +
        pick.toLowerCase() +
        ".";

  return (
    <section className="overflow-hidden rounded-2xl border border-accent/25 bg-background">
      <div className="border-b bg-accent-bg/55 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-[9px] font-semibold uppercase tracking-[0.1em] text-accent">
              Live checkpoint
            </p>
            <h3 className="mt-1 text-base font-semibold">
              {subject} has {current.toFixed(1)} right now.
            </h3>
          </div>
          <span className="rounded-full border bg-surface px-2.5 py-1 text-[10px] font-semibold">
            {gameComplete === null
              ? "Game in progress"
              : gameComplete + "% complete"}
          </span>
        </div>
        <div className="mt-4 h-2 overflow-hidden rounded-full bg-surface">
          <div
            className="h-full rounded-full bg-accent transition-[width] duration-300"
            style={{ width: String(progress) + "%" }}
          />
        </div>
        <div className="mt-2 flex justify-between text-[9px] text-faint">
          <span>Current {current.toFixed(1)}</span>
          <span>Line {threshold}</span>
        </div>
      </div>
      <div className="grid gap-3 p-4 sm:grid-cols-3">
        <div>
          <p className="text-[9px] uppercase tracking-[0.08em] text-faint">
            What is needed
          </p>
          <p className="mt-1 text-sm font-semibold">{neededText}</p>
        </div>
        <div>
          <p className="text-[9px] uppercase tracking-[0.08em] text-faint">
            Projected finish
          </p>
          <p className="mt-1 text-sm font-semibold">
            {projected === null ? "Still calculating" : projected.toFixed(1)}
          </p>
        </div>
        <div>
          <p className="text-[9px] uppercase tracking-[0.08em] text-faint">
            Model vs market
          </p>
          <p className="mt-1 text-sm font-semibold text-positive">
            {formatPercent(market.recommendedProbabilityBps)} vs{" "}
            {formatPercent(market.executablePriceBps)}
          </p>
        </div>
      </div>
      <p className="border-t px-4 py-3 text-[11px] leading-5 text-muted">
        {projectionExplanation}
      </p>
    </section>
  );
}

function pickFacingBps(
  bps: number | null | undefined,
  side: MarketOpportunity["recommendedSide"],
) {
  if (bps === null || bps === undefined) return null;
  return side === "no" ? 10_000 - bps : bps;
}

function InjuryRiskCard({ market }: { market: MarketOpportunity }) {
  const components = market.model.components;
  const risk = components?.injuryRisk ?? null;
  const play = components?.injuryPlayProbabilityBps ?? null;
  const finish = components?.injuryFinishProbabilityBps ?? null;
  const fullRole = components?.injuryFullRoleProbabilityBps ?? null;

  if (!risk || play === null || market.isLive) return null;

  const preInjury = pickFacingBps(
    components?.preInjuryProbabilityBps,
    market.recommendedSide,
  );
  const adjusted = market.recommendedProbabilityBps;
  const probabilityImpact =
    preInjury !== null && adjusted !== null ? adjusted - preInjury : null;
  const baseProjection = components?.consensusProjection ?? null;
  const adjustedProjection = components?.injuryAdjustedProjection ?? null;
  const sources = components?.injurySources ?? [];
  const riskTone =
    risk === "out" || risk === "high"
      ? "border-negative/30 bg-negative-bg/55 text-negative"
      : risk === "medium"
        ? "border-warning/30 bg-warning-bg/55 text-warning"
        : "border-positive/25 bg-positive-bg/45 text-positive";
  const riskLabel =
    risk === "out"
      ? "Ruled out risk"
      : risk === "high"
        ? "High availability risk"
        : risk === "medium"
          ? "Meaningful availability risk"
          : "Low availability risk";

  return (
    <section className="overflow-hidden rounded-2xl border bg-background">
      <div className={cn("border-b p-4", riskTone)}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl border bg-surface/70">
              <HeartPulse className="size-4" />
            </span>
            <div>
              <p className="text-[9px] font-semibold uppercase tracking-[0.1em]">
                Injury availability
              </p>
              <h3 className="mt-1 text-base font-semibold text-foreground">
                {components?.injuryStatus ?? "Injury listed"}
                {components?.injuryBodyPart
                  ? " · " + components.injuryBodyPart
                  : ""}
              </h3>
            </div>
          </div>
          <span className="rounded-full border bg-surface/75 px-2.5 py-1 text-[9px] font-semibold">
            {riskLabel}
          </span>
        </div>
        {components?.injuryDetail ? (
          <p className="mt-3 text-[11px] leading-5 text-foreground/75">
            {components.injuryDetail}
          </p>
        ) : null}
        {components?.injuryPracticeParticipation ? (
          <p className="mt-1 text-[10px] text-foreground/65">
            Practice: {components.injuryPracticeParticipation}
          </p>
        ) : null}
      </div>

      <div className="p-4">
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-xl border bg-surface p-3">
            <p className="text-[8px] uppercase tracking-[0.08em] text-faint">
              Play chance
            </p>
            <p className="mt-1 text-lg font-semibold tabular">
              {formatPercent(play)}
            </p>
          </div>
          <div className="rounded-xl border bg-surface p-3">
            <p className="text-[8px] uppercase tracking-[0.08em] text-faint">
              Finish if active
            </p>
            <p className="mt-1 text-lg font-semibold tabular">
              {finish === null ? "—" : formatPercent(finish)}
            </p>
          </div>
          <div className="rounded-xl border bg-surface p-3">
            <p className="text-[8px] uppercase tracking-[0.08em] text-faint">
              Full-role chance
            </p>
            <p className="mt-1 text-lg font-semibold tabular">
              {fullRole === null ? "—" : formatPercent(fullRole)}
            </p>
          </div>
        </div>

        {baseProjection !== null && adjustedProjection !== null ? (
          <div className="mt-3 rounded-xl border bg-surface-raised/40 p-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-[8px] uppercase tracking-[0.08em] text-faint">
                  Projection after availability risk
                </p>
                <p className="mt-1 text-sm font-semibold tabular">
                  {baseProjection.toFixed(1)} full-role →{" "}
                  {adjustedProjection.toFixed(1)} expected
                </p>
              </div>
              {probabilityImpact !== null ? (
                <div className="text-right">
                  <p className="text-[8px] uppercase tracking-[0.08em] text-faint">
                    Bet probability impact
                  </p>
                  <p
                    className={cn(
                      "mt-1 text-sm font-semibold tabular",
                      probabilityImpact < 0
                        ? "text-negative"
                        : probabilityImpact > 0
                          ? "text-positive"
                          : "",
                    )}
                  >
                    {probabilityImpact >= 0 ? "+" : ""}
                    {(probabilityImpact / 100).toFixed(1)}pp
                  </p>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        <p className="mt-3 text-[10px] leading-5 text-muted">
          Huddlemark first estimates whether the player appears at all, then the
          chance of maintaining a near-normal role if active. If the player takes
          a snap, early-exit and reduced-role risk affect the stat projection. A
          true Kalshi DNP is not treated as an automatic loss because those
          markets can settle at an Exchange-determined fair value.
        </p>
        {components?.injuryDnpSettlementBps !== null &&
        components?.injuryDnpSettlementBps !== undefined ? (
          <div className="mt-2 flex items-center justify-between rounded-lg border bg-surface px-3 py-2 text-[9px]">
            <span className="text-muted">Estimated DNP fair-value branch</span>
            <span className="font-semibold tabular">
              {formatPercent(components.injuryDnpSettlementBps)}
            </span>
          </div>
        ) : null}
        {sources.length ? (
          <p className="mt-2 text-[9px] text-faint">
            Injury signals: {sources.join(" + ")}. Structured status, practice
            data, and recent public injury reporting are blended when available.
          </p>
        ) : null}
      </div>
    </section>
  );
}

function sourceLabel(source: string) {
  if (source === "nflverse_current_season_scoring") return "nflverse scoring";
  if (source === "current_season_league_baseline") return "2026 league baseline";
  if (source === "nflverse_current_season_record") return "nflverse record";
  if (source === "espn_fpi") return "ESPN FPI";
  if (source === "espn_live_win_probability") return "ESPN live win model";
  if (source === "fantasypros") return "FantasyPros";
  if (source === "numberfire") return "numberFire";
  if (source === "espn") return "ESPN";
  if (source === "cbs") return "CBS";
  if (source === "fftoday") return "FFToday";
  if (source === "nfl") return "NFL.com";
  if (source === "covers") return "Covers";
  if (source === "dimers") return "Dimers";
  if (source === "rotoballer") return "RotoBaller";
  if (source === "sleeper") return "Sleeper";
  return titleCase(source);
}

function signedPercentFromBps(bps: number) {
  const value = bps / 100;
  return `${value > 0 ? "+" : ""}${value.toFixed(1)}%`;
}

function ModelInputs({ market }: { market: MarketOpportunity }) {
  const components = market.model.components;
  const sources = components?.projectionSources ?? [];
  const availableProjectionSources = new Set(
    sources.map((source) => source.source),
  );
  const missingProjectionSources = ACTIVE_PROJECTION_SOURCES.filter(
    (source) => !availableProjectionSources.has(source),
  );

  if (market.canonical?.family === "moneyline") {
    const gameSources = components?.gameProjectionSources ?? [];
    const sourceWeights = components?.gameProjectionSourceWeights ?? [];
    const weightBySource = new Map(
      sourceWeights.map((row) => [row.source, row.weightBps]),
    );
    const injuryScenarios = components?.moneylineInjuryScenarios ?? [];
    const statisticalChance = pickFacingBps(
      components?.statisticalProbabilityBps,
      market.recommendedSide,
    );
    const teamGames = components?.currentSeasonTeamGames;
    const marketChance = market.executablePriceBps;
    const lynervaChance = market.recommendedProbabilityBps;
    const maxBar = Math.max(marketChance ?? 0, lynervaChance ?? 0, 1);

    return (
      <section className="overflow-hidden rounded-2xl border bg-background">
        <div className="border-b bg-[linear-gradient(135deg,var(--accent-bg),transparent_72%)] p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-[9px] font-semibold uppercase tracking-[0.1em] text-accent">
                Win model
              </div>
              <h3 className="mt-1 text-sm font-semibold">How Huddlemark sees this game</h3>
            </div>
            <div className="rounded-full border bg-surface px-2.5 py-1 text-[9px] font-medium text-muted">
              {gameSources.length} signal{gameSources.length === 1 ? "" : "s"}
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3">
            <div className="rounded-xl border bg-surface/80 p-3">
              <div className="text-[9px] uppercase tracking-[0.08em] text-faint">Kalshi</div>
              <div className="mt-1 text-xl font-bold tabular">{formatPercent(marketChance)}</div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-background">
                <div
                  className="h-full rounded-full bg-border-strong"
                  style={{ width: `${Math.max(4, ((marketChance ?? 0) / maxBar) * 100)}%` }}
                />
              </div>
            </div>
            <div className="rounded-xl border border-positive/25 bg-positive-bg/45 p-3">
              <div className="text-[9px] uppercase tracking-[0.08em] text-positive">Huddlemark</div>
              <div className="mt-1 text-xl font-bold tabular text-positive">{formatPercent(lynervaChance)}</div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-background">
                <div
                  className="h-full rounded-full bg-positive"
                  style={{ width: `${Math.max(4, ((lynervaChance ?? 0) / maxBar) * 100)}%` }}
                />
              </div>
            </div>
          </div>
        </div>

        <div className="p-4">
          <div className="grid gap-2 sm:grid-cols-2">
            {gameSources.map((source) => (
              <div
                key={source.source}
                className="flex items-center justify-between gap-3 rounded-xl border bg-surface px-3 py-2.5"
              >
                <span className="text-[10px] text-muted">{sourceLabel(source.source)}</span>
                <span className="text-right">
                  <span className="block text-xs font-semibold tabular">
                    {formatPercent(
                      pickFacingBps(source.probabilityBps, market.recommendedSide),
                    )}
                  </span>
                  {weightBySource.has(source.source) ? (
                    <span className="block text-[8px] text-faint">
                      {((weightBySource.get(source.source) ?? 0) / 100).toFixed(0)}% weight
                    </span>
                  ) : null}
                </span>
              </div>
            ))}
          </div>

          {injuryScenarios.length ? (
            <div className="mt-3 rounded-xl border border-amber-400/25 bg-amber-400/5 p-3">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[10px] font-semibold text-amber-300">Roster scenarios</span>
                <span className="text-[9px] text-faint">
                  −{((components?.moneylineInjuryReliabilityPenaltyBps ?? 0) / 100).toFixed(1)}pp reliability
                </span>
              </div>
              <p className="mt-1.5 text-[10px] leading-4 text-muted">
                Internal scoring moved from {formatPercent(pickFacingBps(components?.moneylineBaselineProbabilityBps, market.recommendedSide))} to {formatPercent(pickFacingBps(components?.moneylineInjuryAdjustedProbabilityBps, market.recommendedSide))}. ESPN stayed raw.
              </p>
              <div className="mt-2 space-y-1.5">
                {injuryScenarios.map((scenario) => (
                  <p key={`${scenario.team}:${scenario.player}`} className="text-[9px] leading-4 text-faint">
                    <strong className="text-foreground">{scenario.player}</strong> <span className="text-accent">{scenario.team}</span>{scenario.position === "QB" ? <span className="ml-1 text-faint">· {scenario.role === "starter" ? "QB1" : "QB depth"}</span> : null} · {(scenario.playProbabilityBps / 100).toFixed(0)}% to play · {formatPercent(pickFacingBps(scenario.activeWinProbabilityBps, market.recommendedSide))} if active / {formatPercent(pickFacingBps(scenario.inactiveWinProbabilityBps, market.recommendedSide))} if out
                  </p>
                ))}
              </div>
            </div>
          ) : null}

          <div className="mt-3 rounded-xl border bg-surface-raised/35 p-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[10px] font-semibold">2026 scoring model</span>
              <span className="text-xs font-semibold tabular">
                {statisticalChance === null ? "—" : formatPercent(statisticalChance)}
              </span>
            </div>
            <p className="mt-1.5 text-[10px] leading-4 text-muted">
              {teamGames
                ? `${teamGames.subject} completed game${teamGames.subject === 1 ? "" : "s"} for this team · ${teamGames.opponent} for its opponent · regular season only`
                : "Early-season sample is incomplete, so this signal stays low-confidence."}
            </p>
          </div>

          <p className="mt-3 text-[9px] leading-4 text-faint">
            ESPN and current-season team data create the probability independently. Kalshi is used only afterward to measure price and edge.
          </p>
        </div>
      </section>
    );
  }
  const consensusChance = pickFacingBps(
    components?.consensusProbabilityBps,
    market.recommendedSide,
  );
  const statisticalChance = pickFacingBps(
    components?.statisticalProbabilityBps,
    market.recommendedSide,
  );
  const roleAdjustedChance = pickFacingBps(
    components?.roleAdjustedHistoricalProbabilityBps,
    market.recommendedSide,
  );
  const modelProjection =
    components?.modelProjection ?? components?.consensusProjection ?? null;
  const projectionStdDev = components?.projectionStdDev ?? null;
  const lineDistanceSd =
    modelProjection !== null &&
    projectionStdDev !== null &&
    projectionStdDev > 0 &&
    market.canonical?.threshold !== null &&
    market.canonical?.threshold !== undefined
      ? (modelProjection - market.canonical.threshold) / projectionStdDev
      : null;
  const contextAdjustment =
    (components?.contextAdjustmentBps ?? 0) *
    (market.recommendedSide === "no" ? -1 : 1);
  const teammateProjectionAdjustment =
    components?.teammateContextAdjustment ?? 0;
  const rawConsensusProjection =
    components?.rawConsensusProjection ?? components?.consensusProjection ?? null;

  const teammateAdjustmentDigits =
    market.canonical?.family === "receptions" ? 1 : 0;
  const teammateAdjustmentLabel =
    (teammateProjectionAdjustment > 0 ? "+" : "") +
    teammateProjectionAdjustment.toFixed(teammateAdjustmentDigits);
  const contextText =
    Math.abs(teammateProjectionAdjustment) > 0.05
      ? `${teammateAdjustmentLabel} projection adjustment from teammate availability`
      : Math.abs(contextAdjustment) < 25
        ? "No meaningful change"
        : `${signedPercentFromBps(contextAdjustment)} to this bet`;

  return (
    <section className="rounded-2xl border bg-background p-4">
      <h3 className="text-sm font-semibold">How Huddlemark got here</h3>

      <div className="mt-4 space-y-3">
        <div className="rounded-xl border bg-surface p-3.5">
          <div className="flex items-center justify-between gap-3">
            <div className="text-xs font-semibold">Outside projections</div>
            <div className="rounded-full border bg-background px-2 py-0.5 text-[8px] font-medium text-muted">
              {sources.length} of {ACTIVE_PROJECTION_SOURCES.length} valid
            </div>
          </div>
          {components?.consensusProjection === null ||
          components?.consensusProjection === undefined ? (
            <p className="mt-1.5 text-[11px] leading-5 text-muted">
              Independent weekly projections are unavailable for this stat. Huddlemark only publishes the pick when separate current-season evidence is strong enough to support it.
            </p>
          ) : (
            <>
              <div className="mt-1.5 text-[15px] font-semibold">
                {components.consensusProjection.toFixed(2)} projected
                {market.canonical?.threshold !== null &&
                market.canonical?.threshold !== undefined
                  ? ` vs ${market.canonical.threshold} line`
                  : ""}
              </div>
              {Math.abs(teammateProjectionAdjustment) > 0.05 &&
              rawConsensusProjection !== null ? (
                <p className="mt-1 text-[10px] leading-4 text-accent">
                  Raw source consensus {rawConsensusProjection.toFixed(2)} · teammate
                  availability {teammateAdjustmentLabel}
                </p>
              ) : null}
              <p className="mt-1 text-[11px] leading-5 text-muted">
                {market.canonical?.threshold !== null &&
                market.canonical?.threshold !== undefined &&
                market.canonical.threshold !== 0
                  ? `The source consensus is ${Math.abs(
                      ((components.consensusProjection -
                        market.canonical.threshold) /
                        market.canonical.threshold) *
                        100,
                    ).toFixed(0)}% ${components.consensusProjection >= market.canonical.threshold ? "above" : "below"} the listed line. `
                  : ""}
                {consensusChance === null
                  ? "No usable probability was available from the projection sites."
                  : `After applying the stat distribution, that maps to about a ${formatPercent(consensusChance)} chance for this side.`}
              </p>
              {sources.length ? (
                <p className="mt-1 text-[10px] leading-5 text-faint">
                  {sources
                    .map(
                      (source) =>
                        `${sourceLabel(source.source)} ${source.value.toFixed(2)}`,
                    )
                    .join(" · ")}
                </p>
              ) : null}
              {missingProjectionSources.length ? (
                <p className="mt-1 text-[9px] leading-4 text-faint">
                  Not published for this exact player/stat: {missingProjectionSources.map(sourceLabel).join(", ")}. Missing sources are excluded—not counted as zero.
                </p>
              ) : null}
              {components?.projectionStdDev !== null &&
              components?.projectionStdDev !== undefined ? (
                <p className="mt-1 text-[10px] leading-5 text-faint">
                  Expected game-to-game SD {components.projectionStdDev.toFixed(1)}
                  {components.projectionStdDevPrior !== null &&
                  components.projectionStdDevPrior !== undefined
                    ? ` · 2025 projection/position prior ${components.projectionStdDevPrior.toFixed(1)}`
                    : ""}
                  {(components.projectionStdDevPlayerWeight ?? 0) > 0
                    ? ` · ${Math.round(
                        (components.projectionStdDevPlayerWeight ?? 0) * 100,
                      )}% player-specific 2026 variance`
                    : ""}
                </p>
              ) : null}
            </>
          )}
        </div>

        {modelProjection !== null && projectionStdDev !== null ? (
          <div className="rounded-xl border border-accent/20 bg-accent-bg/25 p-3.5">
            <div className="text-xs font-semibold">Huddlemark distribution</div>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div>
                <p className="text-[8px] uppercase tracking-[0.08em] text-faint">Mean</p>
                <p className="mt-1 text-sm font-semibold tabular">{modelProjection.toFixed(1)}</p>
              </div>
              <div>
                <p className="text-[8px] uppercase tracking-[0.08em] text-faint">SD</p>
                <p className="mt-1 text-sm font-semibold tabular">{projectionStdDev.toFixed(1)}</p>
              </div>
              <div>
                <p className="text-[8px] uppercase tracking-[0.08em] text-faint">Line distance</p>
                <p className="mt-1 text-sm font-semibold tabular">
                  {lineDistanceSd === null
                    ? "n/a"
                    : `${lineDistanceSd >= 0 ? "+" : ""}${lineDistanceSd.toFixed(2)} SD`}
                </p>
              </div>
              <div>
                <p className="text-[8px] uppercase tracking-[0.08em] text-faint">Projection chance</p>
                <p className="mt-1 text-sm font-semibold tabular">
                  {consensusChance === null ? "n/a" : formatPercent(consensusChance)}
                </p>
              </div>
            </div>
            <p className="mt-2 text-[10px] leading-4 text-muted">
              The mean is the current working projection. The SD blends the 2025 projection-and-position prior with this player's own 2026 game-to-game variance after Game 4.
            </p>
          </div>
        ) : null}

        <div className="rounded-xl border bg-surface p-3.5">
          <div className="flex items-center justify-between gap-3">
            <div className="text-xs font-semibold">2026 role-aware history</div>
            {components?.roleShift && components.roleShift !== "stable" ? (
              <span className="rounded-full border border-accent/25 bg-accent-bg px-2 py-0.5 text-[8px] font-semibold uppercase tracking-[0.08em] text-accent">
                Role {components.roleShift}
              </span>
            ) : null}
          </div>
          <div className="mt-1.5 text-[15px] font-semibold">
            {roleAdjustedChance === null
              ? `${market.model.evidence.sampleSize} of 4 games`
              : formatPercent(roleAdjustedChance)}
          </div>
          <p className="mt-1 text-[11px] leading-5 text-muted">
            {statisticalChance === null
              ? "Huddlemark waits for four current-season games before using player history."
              : components?.roleShift && components.roleShift !== "stable"
                ? `Older games are discounted because the current role looks different. Historical evidence is carrying ${((components.roleContinuityBps ?? 10_000) / 100).toFixed(0)}% of its normal relevance.`
                : "Current-season player history is active, with recent games weighted more heavily than older games."}
          </p>
          {statisticalChance !== null ? (
            <p className="mt-1 text-[9px] leading-4 text-faint">
              Raw statistical estimate {formatPercent(statisticalChance)}
              {components?.historicalBlendWeightBps !== null &&
              components?.historicalBlendWeightBps !== undefined
                ? ` · final model blend weight ${(components.historicalBlendWeightBps / 100).toFixed(0)}%`
                : ""}
            </p>
          ) : null}
        </div>

        <div className="rounded-xl border bg-surface p-3.5">
          <div className="text-xs font-semibold">Game conditions</div>
          <div className="mt-1.5 text-[15px] font-semibold">{contextText}</div>
          <p className="mt-1 text-[11px] leading-5 text-muted">
            Weather, expected game environment, and newly available teammate
            injury information are included here. Teammate adjustments are
            reduced when projection sources appear to have already moved after
            the news.
          </p>
          {components?.teammateContextNotes?.length ? (
            <div className="mt-2 space-y-1 text-[10px] leading-4 text-faint">
              {components.teammateContextNotes.slice(0, 3).map((note) => (
                <p key={note}>{note}</p>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}

export function BetLabDetail({ market, onClose,archived=false }: { market: MarketOpportunity; onClose: () => void;archived?:boolean }) {
  const title = displayMarketTitle(market);
  const subject = market.canonical?.subject ?? "";
  const visuals = usePlayerVisuals(subject ? [subject] : []);
  const count = hitCount(market);
  const profit = profitOn100(market);
  const edgeBps =
    market.recommendedProbabilityBps !== null &&
    market.executablePriceBps !== null
      ? market.recommendedProbabilityBps - market.executablePriceBps
      : null;
  const relativeEdge =
    edgeBps !== null &&
    market.executablePriceBps !== null &&
    market.executablePriceBps > 0
      ? edgeBps / market.executablePriceBps
      : null;

  useEffect(() => {
    const close = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", close);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", close);
      document.body.style.overflow = "";
    };
  }, [onClose]);

  const track = () => {
    try {
      sessionStorage.setItem(
        "lynerva-track-draft",
        JSON.stringify({
          description: `${displayPickSide(market)} · ${title}`,
          platform: market.platform,
          platformMarketId: market.platformMarketId,
          recommendedSide: market.recommendedSide,
          entryPriceBps: market.executablePriceBps,
          isLive: market.isLive,
        }),
      );
    } catch {}
    window.location.assign("/tracker");
  };

  return (
    <div className="fixed inset-0 z-[70]" role="dialog" aria-modal="true" aria-label={`Bet Lab for ${title}`}>
      <button type="button" className="absolute inset-0 bg-[var(--overlay)]" onClick={onClose} aria-label="Close details" />
      <aside className="bet-lab-sheet sheet-enter scrollbar-subtle absolute inset-x-2 bottom-2 top-[6vh] overflow-y-auto rounded-[24px] border bg-surface shadow-[0_20px_80px_rgb(0_0_0/0.36)] sm:inset-y-0 sm:left-auto sm:right-0 sm:w-full sm:max-w-[620px] sm:rounded-none sm:border-y-0 sm:border-r-0">
        <div className="bet-lab-hero sticky top-0 z-10 border-b bg-[var(--header)] px-5 py-4 backdrop-blur-xl sm:px-7">
          <div className="flex items-start gap-4">
            <SubjectVisual market={market} visual={visuals[subject]} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <PlatformMark platform={market.platform} />
                <span className="rounded-full bg-positive-bg px-2 py-0.5 text-[10px] font-semibold text-positive">{displayPickSide(market)}</span>
              </div>
              <h2 className="mt-2 text-lg font-semibold leading-snug">{title}</h2>
              <p className="mt-1 text-xs text-muted">{displayContext(market)}</p>
            </div>
            <div className="flex shrink-0 flex-col items-center">
              <ScoreRing score={market.lynervaScore} size={64} />
              <ScoreMovementBadge market={market} compact />
            </div>
            <button type="button" onClick={onClose} className="grid size-8 place-items-center rounded-md text-muted hover:bg-background" aria-label="Close"><X size={17} /></button>
          </div>
        </div>

        <div className="space-y-4 p-5 sm:p-7">
          {archived?<p className="rounded-lg border bg-background p-3 text-xs text-muted" role="status">Saved historical forecast. Current price and tracking actions unavailable.</p>:null}
          {!archived&&market.scoreMovement && Math.abs(market.scoreMovement.delta) >= 2 ? (
            <section className="rounded-2xl border bg-background p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">What changed</h3>
                <ScoreMovementBadge market={market} />
              </div>
              <p className="mt-2 text-xs leading-5 text-muted">
                {market.scoreMovement.detail}
              </p>
              <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-[10px] text-faint">
                {market.scoreMovement.priceDeltaBps !== null ? (
                  <span>
                    Market price {market.scoreMovement.priceDeltaBps > 0 ? "+" : ""}
                    {(market.scoreMovement.priceDeltaBps / 100).toFixed(1)}pp
                  </span>
                ) : null}
                {market.scoreMovement.probabilityDeltaBps !== null ? (
                  <span>
                    Huddlemark probability {market.scoreMovement.probabilityDeltaBps > 0 ? "+" : ""}
                    {(market.scoreMovement.probabilityDeltaBps / 100).toFixed(1)}pp
                  </span>
                ) : null}
                {market.scoreMovement.projectionSourceCountDelta !== 0 ? (
                  <span>
                    Projection sources {market.scoreMovement.projectionSourceCountDelta > 0 ? "+" : ""}
                    {market.scoreMovement.projectionSourceCountDelta}
                  </span>
                ) : null}
              </div>
            </section>
          ) : null}

          <LiveCheckpoint market={market} />
          <InjuryRiskCard market={market} />

          <section className="rounded-2xl border bg-background p-4">
            <h3 className="text-sm font-semibold">At a glance</h3>
            <div className="mt-4 grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-5">
              <Metric label={archived?"Saved price":"Market chance"} value={formatPercent(market.executablePriceBps)} />
              <Metric label="Model chance" value={formatPercent(market.recommendedProbabilityBps)} emphasis />
              <Metric
                label="Edge"
                value={edgeBps === null ? "—" : `${edgeBps >= 0 ? "+" : ""}${(edgeBps / 100).toFixed(1)}pp`}
                emphasis
              />
              <Metric label="Role-adjusted" value={hitRate(market) === null ? "n/a" : `${hitRate(market)}%`} />
              <Metric label="$100 profit" value={profit === null ? "—" : `${profit.toFixed(0)}`} />
            </div>
            <div className="mt-3 text-[10px] text-faint">
              {archived?"Historical":"Current"} market equivalent: {americanOdds(market.executablePriceBps)}
            </div>
          </section>

          <section className="overflow-hidden rounded-2xl border bg-background">
            <div className="border-b bg-[linear-gradient(135deg,var(--accent-bg),transparent_70%)] p-4">
              <h3 className="text-sm font-semibold">Model versus market</h3>
              {edgeBps !== null ? (
                <div className="mt-3 flex flex-wrap items-end gap-x-3 gap-y-1">
                  <span className="text-2xl font-bold tabular text-positive">
                    {edgeBps >= 0 ? "+" : ""}{(edgeBps / 100).toFixed(1)}pp
                  </span>
                  <span className="pb-0.5 text-[10px] font-medium text-muted">
                    model-versus-market edge
                  </span>
                </div>
              ) : null}
            </div>
            <div className="space-y-2 p-4 text-xs leading-5 text-muted">
              <p>
                <strong className="text-foreground">Market chance</strong> is the
                probability implied by the {archived?"saved":"observed"} price:{" "}
                <strong className="text-foreground">{formatPercent(market.executablePriceBps)}</strong>.
                Huddlemark estimates this side at{" "}
                <strong className="text-foreground">{formatPercent(market.recommendedProbabilityBps)}</strong>.
              </p>
              {edgeBps !== null ? (
                <p>
                  The difference is{" "}
                  <strong className="text-foreground">
                    {Math.abs(edgeBps / 100).toFixed(1)} percentage points
                  </strong>
                  . &ldquo;pp&rdquo; means percentage points, not percent.{" "}
                  {relativeEdge !== null && relativeEdge > 0
                    ? `Relative to the market-implied chance, Huddlemark's estimate is about ${(relativeEdge * 100).toFixed(0)}% higher.`
                    : "A negative edge means the current price is richer than Huddlemark's estimate."}
                </p>
              ) : null}
              {count ? (
                <p>
                  In <strong className="text-foreground">2026 only</strong>, this
                  side hit in{" "}
                  <strong className="text-foreground">{count.hits} of {count.games}</strong>{" "}
                  game{count.games === 1 ? "" : "s"}.
                </p>
              ) : null}
              {profit !== null ? (
                <p>
                  At the {archived?"saved":"observed"} price, the hypothetical $100 profit would be about{" "}
                  <strong className="text-foreground">${profit.toFixed(0)}</strong>{" "}
                  if it wins. That payout is considered together with hit chance,
                  not treated as upside by itself.
                </p>
              ) : null}
            </div>
          </section>

          <ModelInputs market={market} />
          <PastPerformance market={market} />
          <WeatherCard key={market.platformMarketId} market={market} />

          <section className="rounded-2xl border bg-background p-4">
            <h3 className="text-sm font-semibold">Saved contract reference</h3>
            <div className="mt-3 grid grid-cols-2 gap-4 text-xs">
              <div><div className="text-faint">Platform</div><div className="mt-1 font-medium capitalize">{market.platform}</div></div>
              <div><div className="text-faint">Updated</div><div className="mt-1 font-medium">{relativeTime(market.updatedAt)}</div></div>
              <div><div className="text-faint">Pick score</div><div className="mt-1 font-medium">{market.lynervaScore ?? "—"} / 100</div></div>
              <div><div className="text-faint">Games in model</div><div className="mt-1 font-medium">{market.model.evidence.sampleSize || "—"}</div></div>
            </div>
          </section>

          <ResearchReferenceButton market={market}/>
          {!archived?<div className="flex flex-wrap gap-2">
            <button type="button" onClick={track} className="primary-action rounded-lg px-4 py-2.5 text-xs font-semibold">Open tracker draft</button>
            <a href={market.sourceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-lg border px-4 py-2.5 text-xs font-semibold">
              Open on {titleCase(market.platform)} <ExternalLink size={12} />
            </a>
          </div>:null}

          <p className="text-[10px] leading-4 text-faint">
            Pick Score ranks opportunities; it is not the chance that the bet wins. Weather loads separately so it does not slow the main board.
          </p>
        </div>
      </aside>
    </div>
  );
}

