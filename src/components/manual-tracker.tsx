"use client";

import {
  Activity,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  CircleDollarSign,
  MinusCircle,
  Plus,
  Pencil,
  Search,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useState, useRef } from "react";
import {useSession} from "@/lib/auth-client";
import {validatedManualBatch} from "@/lib/tracker/sync-validation";
import {
  deleteManualTrackerBet,
  loadManualTrackerBets,
  syncManualTrackerBets,
} from "@/app/tracker/actions";
import { expectedRoi, lynervaScore, riskReturn } from "@/lib/markets/math";
import type { MarketOpportunity, MarketSide } from "@/lib/markets/types";
import {
  calculatedManualTrackerProfit,
  manualTrackerProfit,
  normalizeManualTrackerBet,
  type ManualTrackerBet,
  type ManualTrackerStatus,
} from "@/lib/tracker/manual";
import { cn, formatPercent } from "@/lib/utils";
import { useMarketData } from "./market-data-provider";
import { SubjectVisual } from "./subject-visual";
import { usePlayerVisuals } from "./player-visuals";

type TrackerStatus = ManualTrackerStatus;
type ManualBet = ManualTrackerBet;

const STORAGE_KEY = "huddlemark-guest-tracker-v3";
const LEGACY_KEYS=["lynerva-manual-tracker-v2","lynerva-manual-tracker-v1"] as const;

function money(value: number | null) {
  if (value === null) return "n/a";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(value);
}

function marketPickLabel(market: MarketOpportunity) {
  const canonical = market.canonical;
  if (!canonical) return market.marketTitle;

  const takingContract = market.recommendedSide !== "no";
  const direction = takingContract
    ? canonical.direction
    : canonical.direction === "over"
      ? "under"
      : canonical.direction === "under"
        ? "over"
        : canonical.direction === "yes"
          ? "no"
          : "yes";

  if (canonical.family === "moneyline") {
    const matchupTeams = canonical.matchup?.split("-").filter(Boolean) ?? [];
    const backedTeam =
      market.recommendedSide === "no"
        ? matchupTeams.find((team) => team !== canonical.subject) ?? canonical.subject
        : canonical.subject;
    return `${backedTeam} moneyline`;
  }

  const label = canonical.family.replaceAll("_", " ");
  const threshold =
    canonical.threshold === null ? "" : ` ${canonical.threshold}`;
  const side =
    direction === "over"
      ? "Over"
      : direction === "under"
        ? "Under"
        : direction === "yes"
          ? "Yes"
          : "No";

  return `${canonical.subject}: ${side}${threshold} ${label}`;
}

const TEAM_SEARCH_NAMES: Record<string, string> = {
  ARI: "arizona cardinals", ATL: "atlanta falcons", BAL: "baltimore ravens",
  BUF: "buffalo bills", CAR: "carolina panthers", CHI: "chicago bears",
  CIN: "cincinnati bengals", CLE: "cleveland browns", DAL: "dallas cowboys",
  DEN: "denver broncos", DET: "detroit lions", GB: "green bay packers",
  HOU: "houston texans", IND: "indianapolis colts", JAX: "jacksonville jaguars",
  KC: "kansas city chiefs", LV: "las vegas raiders", LAC: "los angeles chargers",
  LAR: "los angeles rams", MIA: "miami dolphins", MIN: "minnesota vikings",
  NE: "new england patriots pats", NO: "new orleans saints", NYG: "new york giants",
  NYJ: "new york jets", PHI: "philadelphia eagles", PIT: "pittsburgh steelers",
  SF: "san francisco 49ers niners", SEA: "seattle seahawks",
  TB: "tampa bay buccaneers bucs", TEN: "tennessee titans",
  WAS: "washington commanders",
};

function trackerSideVariant(
  market: MarketOpportunity,
  side: MarketSide,
  keepOriginalId: boolean,
): MarketOpportunity | null {
  if (market.model.probabilityBps === null) return null;
  const priceBps = side === "yes" ? market.yesAskBps : market.noAskBps;
  if (priceBps === null || priceBps <= 0 || priceBps >= 10_000) return null;

  const probabilityBps =
    side === "yes" ? market.model.probabilityBps : 10_000 - market.model.probabilityBps;
  const edgeBps = probabilityBps - priceBps;
  const roi = expectedRoi(probabilityBps, priceBps);
  const scored = lynervaScore({
    probabilityBps,
    edgeBps,
    priceBps,
    expectedRoi: roi,
    reliabilityBps: market.model.reliabilityBps,
    seasonHits: market.model.evidence.seasonHits,
    seasonGames: market.model.evidence.seasonGames,
    last10Hits: market.model.evidence.last10Hits,
    sampleSize: market.model.evidence.sampleSize,
    roleAdjustedHitRateBps: market.model.components?.roleAdjustedHistoricalProbabilityBps ?? null,
    recommendedSide: side,
    liquidityCents: market.liquidityCents,
    volumeCents: market.volumeCents,
    spreadBps: market.spreadBps,
    ageSeconds: Math.max(0, (Date.now() - new Date(market.updatedAt).getTime()) / 1000),
  });

  return {
    ...market,
    platformMarketId: keepOriginalId
      ? market.platformMarketId
      : `${market.platformMarketId}::${side}`,
    recommendedSide: side,
    recommendedProbabilityBps: probabilityBps,
    executablePriceBps: priceBps,
    edgeBps,
    expectedRoi: roi,
    riskReturn: riskReturn(priceBps),
    lynervaScore: scored?.score ?? null,
    scoreBreakdown: scored?.breakdown ?? null,
  };
}

function trackerMarketSides(market: MarketOpportunity) {
  if (!market.recommendedSide) return [];
  const primary = trackerSideVariant(market, market.recommendedSide, true);
  const opposite: MarketSide = market.recommendedSide === "yes" ? "no" : "yes";
  const alternate = trackerSideVariant(market, opposite, false);
  return [primary, alternate].filter(
    (row): row is MarketOpportunity => row !== null,
  );
}

const TEAM_ACCENTS: Record<string, string> = {
  ARI: "#97233F", ATL: "#A71930", BAL: "#241773", BUF: "#00338D",
  CAR: "#0085CA", CHI: "#C83803", CIN: "#FB4F14", CLE: "#FF3C00",
  DAL: "#003594", DEN: "#FB4F14", DET: "#0076B6", GB: "#203731",
  HOU: "#03202F", IND: "#002C5F", JAX: "#006778", KC: "#E31837",
  LV: "#A5ACAF", LAC: "#0080C6", LAR: "#003594", MIA: "#008E97",
  MIN: "#4F2683", NE: "#002244", NO: "#D3BC8D", NYG: "#0B2265",
  NYJ: "#125740", PHI: "#004C54", PIT: "#FFB612", SF: "#AA0000",
  SEA: "#69BE28", TB: "#D50A0A", TEN: "#4B92DB", WAS: "#5A1414",
};

function marketAccentStyle(
  market: MarketOpportunity | null | undefined,
  team: string | null | undefined,
) {
  const matchupTeam = market?.canonical?.matchup?.split("-")[0] ?? null;
  const accent = TEAM_ACCENTS[team ?? ""] ?? TEAM_ACCENTS[matchupTeam ?? ""] ?? "#7C83FF";
  return {
    borderColor: `${accent}55`,
    background: `linear-gradient(135deg, ${accent}22 0%, var(--surface) 42%, var(--surface) 100%)`,
  };
}

function normalizeMarketSearch(value: string) {
  return value
    .toLowerCase()
    .replace(/['’.-]/g, "")
    .replace(/\b(tds?|touchdowns?)\b/g, " touchdown ")
    .replace(/\b(rec|recs|receptions?)\b/g, " reception ")
    .replace(/\b(rec(?:eiving)?\s*yds?|receiving\s+yards?)\b/g, " receiving yard ")
    .replace(/\b(rush(?:ing)?\s*yds?|rushing\s+yards?)\b/g, " rushing yard ")
    .replace(/\b(pass(?:ing)?\s*yds?|passing\s+yards?)\b/g, " passing yard ")
    .replace(/\b(ints?|interceptions?)\b/g, " interception ")
    .replace(/\bml\b/g, " moneyline ")
    .replace(/\byards?\b/g, " yard ")
    .replace(/\s+/g, " ")
    .trim();
}

type TrackerDirectionPreference = "mixed" | "over" | "under";

function trackerPickDirection(market: MarketOpportunity) {
  const canonical = market.canonical;
  if (!canonical) return null;
  if (canonical.direction === "over") {
    return market.recommendedSide === "no" ? "under" : "over";
  }
  if (canonical.direction === "under") {
    return market.recommendedSide === "no" ? "over" : "under";
  }
  return null;
}

function marketSearchText(market: MarketOpportunity) {
  const canonical = market.canonical;
  const family = canonical?.family ?? "";
  const aliases =
    family === "touchdowns"
      ? "td touchdown anytime touchdown anytime td score scorer"
      : family === "receptions"
        ? "rec reception catches catch"
        : family === "passing_interceptions"
          ? "int interception pick"
          : family === "moneyline"
            ? "ml moneyline win winner"
            : family.replaceAll("_", " ");

  return normalizeMarketSearch(
    [
      marketPickLabel(market),
      canonical?.matchup ?? "",
      canonical?.subject ?? "",
      canonical?.subject ? TEAM_SEARCH_NAMES[canonical.subject] ?? "" : "",
      ...(canonical?.matchup?.split("-").map((team) => TEAM_SEARCH_NAMES[team] ?? "") ?? []),
      canonical?.statistic ?? "",
      aliases,
      market.eventTitle,
    ].join(" "),
  );
}

function MarketPicker({
  markets,
  selectedMarketId,
  excludedIds,
  mode,
  directionPreference,
  onDirectionPreference,
  onPick,
}: {
  markets: MarketOpportunity[];
  selectedMarketId: string;
  excludedIds: string[];
  mode: "straight" | "parlay";
  directionPreference: TrackerDirectionPreference;
  onDirectionPreference: (value: TrackerDirectionPreference) => void;
  onPick: (marketId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const selected =
    markets.find((market) => market.platformMarketId === selectedMarketId) ??
    null;
  const clean = normalizeMarketSearch(query);
  const results = useMemo(() => {
    const tokens = clean ? clean.split(/\s+/).filter(Boolean) : [];
    return markets
      .filter((market) => !excludedIds.includes(market.platformMarketId))
      .filter((market) => {
        if (directionPreference === "mixed") return true;
        return trackerPickDirection(market) === directionPreference;
      })
      .map((market) => {
        const haystack = marketSearchText(market);
        const subject = normalizeMarketSearch(market.canonical?.subject ?? "");
        const threshold = market.canonical?.threshold;
        const matches = tokens.every((token) => haystack.includes(token));
        if (!matches) return null;

        // Search should feel like intent matching, not a browser find box.
        // Exact player/team intent comes first. If somebody types "Patriots",
        // the NE moneyline should beat every player prop from the same matchup.
        const subjectHits = tokens.filter((token) => subject.includes(token)).length;
        const subjectTeamName = normalizeMarketSearch(
          TEAM_SEARCH_NAMES[market.canonical?.subject ?? ""] ?? "",
        );
        const teamNameHits = tokens.filter((token) =>
          subjectTeamName.includes(token),
        ).length;
        const thresholdHit =
          threshold !== null &&
          threshold !== undefined &&
          tokens.includes(String(threshold));
        const moneylineTeamIntent =
          market.canonical?.family === "moneyline" && teamNameHits > 0;
        const relevance =
          subjectHits * 100 +
          teamNameHits * 110 +
          (moneylineTeamIntent ? 120 : 0) +
          (thresholdHit ? 40 : 0) +
          (market.lynervaScore ?? 0) / 100;
        return { market, relevance };
      })
      .filter(
        (row): row is { market: MarketOpportunity; relevance: number } =>
          row !== null,
      )
      .toSorted(
        (a, b) =>
          b.relevance - a.relevance ||
          (b.market.lynervaScore ?? 0) - (a.market.lynervaScore ?? 0),
      )
      .slice(0, clean ? 80 : 60)
      .map((row) => row.market);
  }, [clean, directionPreference, excludedIds, markets]);
  const visibleNames = useMemo(
    () =>
      results
        .map((market) => market.canonical?.subject ?? "")
        .filter(Boolean),
    [results],
  );
  const visuals = usePlayerVisuals(visibleNames);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className={cn(
          "control-surface flex min-h-12 w-full items-center gap-3 rounded-xl px-3 text-left transition-colors",
          open ? "border-accent" : "",
        )}
      >
        <Search className="size-4 shrink-0 text-muted" />
        <span className="min-w-0 flex-1 truncate text-xs">
          {mode === "straight" && selected
            ? marketPickLabel(selected)
            : mode === "parlay"
              ? "Search a player, team, game, or prop to add a leg"
              : "Search a player, team, game, or prop"}
        </span>
        <ChevronDown
          className={cn("size-4 shrink-0 text-muted transition-transform", open && "rotate-180")}
        />
      </button>

      {open ? (
        <div className="absolute left-0 right-0 top-[calc(100%+8px)] z-50 overflow-hidden rounded-2xl border bg-surface shadow-[0_24px_80px_rgb(0_0_0/0.52)]">
          <div className="border-b p-2.5">
            <div className="control-surface flex h-10 items-center gap-2 rounded-xl px-3">
              <Search className="size-3.5 text-muted" />
              <input
                autoFocus
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Try “Tuten 50”, “Patriots”, or “Chase TD”"
                className="w-full bg-transparent text-xs outline-none placeholder:text-faint"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  className="text-muted hover:text-foreground"
                  aria-label="Clear search"
                >
                  <X className="size-3.5" />
                </button>
              ) : null}
            </div>
            <div className="mt-2 flex items-center gap-1.5">
              {([
                ["mixed", "Mixed"],
                ["over", "Overs only"],
                ["under", "Unders only"],
              ] as const).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => onDirectionPreference(value)}
                  className={cn(
                    "rounded-lg border px-2.5 py-1.5 text-[9px] font-semibold transition-colors",
                    directionPreference === value
                      ? "border-accent/40 bg-accent-bg text-accent"
                      : "bg-background text-muted hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
              <span className="ml-auto text-[8px] text-faint">
                O/U props only
              </span>
            </div>
          </div>
          <div className="scrollbar-subtle max-h-[390px] overflow-y-auto p-1.5">
            {mode === "straight" ? (
              <button
                type="button"
                onClick={() => {
                  onPick("");
                  setQuery("");
                  setOpen(false);
                }}
                className="mb-1 flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-xs text-muted hover:bg-surface-raised"
              >
                Manual entry
              </button>
            ) : null}
            {results.length ? (
              results.map((market) => {
                const subject = market.canonical?.subject ?? "";
                const visual = visuals[subject];
                return (
                  <button
                    type="button"
                    key={market.platformMarketId}
                    onClick={() => {
                      onPick(market.platformMarketId);
                      setQuery("");
                      setOpen(false);
                    }}
                    className="group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-surface-raised"
                  >
                    <SubjectVisual market={market} visual={visual} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-semibold">
                        {marketPickLabel(market)}
                      </span>
                      <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[9px] text-faint">
                        <span>{market.canonical?.matchup?.replace("-", " vs ") ?? "NFL"}</span>
                        <span>Kalshi {formatPercent(market.executablePriceBps)}</span>
                        <span className="text-positive">
                          Model {formatPercent(market.recommendedProbabilityBps)}
                        </span>
                      </span>
                    </span>
                    <span className="shrink-0 rounded-lg border bg-background px-2 py-1 text-[10px] font-bold tabular">
                      {market.lynervaScore ?? "—"}
                    </span>
                  </button>
                );
              })
            ) : (
              <div className="px-4 py-8 text-center text-xs text-muted">
                No current Kalshi markets match that search.
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function SelectedMarketCard({
  market,
  onRemove,
}: {
  market: MarketOpportunity;
  onRemove?: () => void;
}) {
  const subject = market.canonical?.subject ?? "";
  const visuals = usePlayerVisuals(subject ? [subject] : []);
  const visual = visuals[subject];

  return (
    <div
      className="mt-2 flex items-center gap-3 rounded-2xl border p-3"
      style={marketAccentStyle(market, visual?.team)}
    >
      <SubjectVisual market={market} visual={visual} size="sm" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-semibold">{marketPickLabel(market)}</p>
        <p className="mt-1 text-[9px] text-muted">
          {market.canonical?.matchup?.replace("-", " vs ") ?? "NFL"} · Market{" "}
          {formatPercent(market.executablePriceBps)} · Model{" "}
          {formatPercent(market.recommendedProbabilityBps)} · Score{" "}
          {market.lynervaScore ?? "—"}
        </p>
      </div>
      {onRemove ? (
        <button
          type="button"
          onClick={onRemove}
          className="grid size-7 shrink-0 place-items-center rounded-lg text-muted hover:bg-background hover:text-foreground"
          aria-label="Remove leg"
        >
          <X className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}

function statusTone(status: TrackerStatus) {
  if (status === "win") return "bg-positive-bg text-positive";
  if (status === "loss") return "bg-negative-bg text-negative";
  if (status === "cashed") return "bg-accent-bg text-accent";
  if (status === "push") return "bg-warning-bg text-warning";
  return "bg-background text-muted";
}

function settledBorderTone(status: TrackerStatus) {
  if (status === "win") {
    return "border-positive/45 shadow-[inset_3px_0_0_var(--positive)] hover:border-positive/70";
  }
  if (status === "loss") {
    return "border-negative/45 shadow-[inset_3px_0_0_var(--negative)] hover:border-negative/70";
  }
  if (status === "push") {
    return "border-warning/40 shadow-[inset_3px_0_0_var(--warning)] hover:border-warning/60";
  }
  if (status === "cashed") {
    return "border-accent/40 shadow-[inset_3px_0_0_var(--accent)] hover:border-accent/60";
  }
  return "border-border";
}

function isSettledTrackerStatus(status: TrackerStatus): boolean {
  return status !== "open";
}

function CompactMetric({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: string;
}) {
  return (
    <div className="min-w-0">
      <p className="text-[7px] font-semibold uppercase tracking-[0.09em] text-faint">
        {label}
      </p>
      <p className={cn("mt-0.5 whitespace-nowrap text-[11px] font-semibold tabular", tone)}>
        {value}
      </p>
    </div>
  );
}

function CompactChance({
  label,
  original,
  current,
}: {
  label: string;
  original: number | null | undefined;
  current: number | null | undefined;
}) {
  const delta =
    original !== null &&
    original !== undefined &&
    current !== null &&
    current !== undefined
      ? current - original
      : null;
  const TrendIcon =
    delta === null || Math.abs(delta) < 25
      ? ArrowRight
      : delta > 0
        ? ArrowUpRight
        : ArrowDownRight;
  const tone =
    delta === null
      ? "text-muted"
      : delta > 25
        ? "text-positive"
        : delta < -25
          ? "text-negative"
          : "text-muted";

  return (
    <div className="min-w-0">
      <p className="text-[7px] font-semibold uppercase tracking-[0.09em] text-faint">
        {label}
      </p>
      <div className="mt-0.5 flex items-center gap-1 whitespace-nowrap text-[10px] font-semibold tabular">
        <span>{chanceLabel(original)}</span>
        <TrendIcon className={cn("size-2.5", tone)} />
        <span className={tone}>{chanceLabel(current)}</span>
      </div>
    </div>
  );
}

function sidePrice(
  market: MarketOpportunity | undefined,
  side: "yes" | "no" | null | undefined,
) {
  if (!market || !side) return null;
  return side === "yes" ? market.yesAskBps : market.noAskBps;
}

function sideModelProbability(
  market: MarketOpportunity | undefined,
  side: "yes" | "no" | null | undefined,
) {
  if (!market || !side || market.model.probabilityBps === null) return null;
  return side === "yes"
    ? market.model.probabilityBps
    : 10_000 - market.model.probabilityBps;
}

function productProbabilityBps(
  values: Array<number | null>,
  expectedCount: number,
) {
  if (
    expectedCount <= 0 ||
    values.length !== expectedCount ||
    values.some((value) => value === null || value <= 0)
  ) {
    return null;
  }
  const product = values.reduce<number>(
    (running, value) => running * ((value ?? 0) / 10_000),
    1,
  );
  return Math.round(product * 10_000);
}

function chanceLabel(value: number | null | undefined) {
  return value === null || value === undefined
    ? "n/a"
    : (value / 100).toFixed(1) + "%";
}

function ProbabilityTrend({
  label,
  original,
  current,
}: {
  label: string;
  original: number | null | undefined;
  current: number | null | undefined;
}) {
  const delta =
    original !== null &&
    original !== undefined &&
    current !== null &&
    current !== undefined
      ? current - original
      : null;
  const TrendIcon =
    delta === null || Math.abs(delta) < 25
      ? ArrowRight
      : delta > 0
        ? ArrowUpRight
        : ArrowDownRight;

  return (
    <div className="rounded-xl border bg-background p-2.5">
      <p className="text-[8px] font-semibold uppercase tracking-[0.07em] text-faint">
        {label}
      </p>
      <div className="mt-1.5 flex items-center gap-1.5 text-xs font-semibold tabular">
        <span>{chanceLabel(original)}</span>
        <TrendIcon
          className={
            delta === null
              ? "size-3 text-faint"
              : delta > 25
                ? "size-3 text-positive"
                : delta < -25
                  ? "size-3 text-negative"
                  : "size-3 text-muted"
          }
        />
        <span
          className={
            delta === null
              ? ""
              : delta > 25
                ? "text-positive"
                : delta < -25
                  ? "text-negative"
                  : ""
          }
        >
          {chanceLabel(current)}
        </span>
      </div>
      <p className="mt-1 text-[8px] text-faint">Original to current</p>
    </div>
  );
}

function straightProbabilitySnapshot(
  bet: ManualBet,
  current: MarketOpportunity | undefined,
) {
  return {
    originalMarket: bet.entryPriceBps,
    currentMarket: sidePrice(current, bet.side),
    originalLynerva: bet.entryModelProbabilityBps,
    currentLynerva: sideModelProbability(current, bet.side),
  };
}

function inferLegSide(
  market: MarketOpportunity | undefined,
  savedLabel: string | undefined,
): "yes" | "no" | null {
  if (!market?.canonical || !savedLabel) return null;
  const canonical = market.canonical;

  if (canonical.family === "moneyline") {
    const pickedTeam = savedLabel.trim().split(/\s+/)[0]?.toUpperCase() ?? "";
    if (!pickedTeam) return null;
    if (pickedTeam === canonical.subject.toUpperCase()) return "yes";
    if (canonical.matchup?.split("-").includes(pickedTeam)) return "no";
    return null;
  }

  const picked = savedLabel.match(/:\s*(Over|Under|Yes|No)\b/i)?.[1]?.toLowerCase();
  if (!picked) return null;

  if (picked === "yes") return canonical.direction === "yes" ? "yes" : "no";
  if (picked === "no") return canonical.direction === "no" ? "yes" : "no";
  if (picked === "over") return canonical.direction === "over" ? "yes" : "no";
  if (picked === "under") return canonical.direction === "under" ? "yes" : "no";
  return null;
}

function parlayPulse(
  bet: ManualBet,
  currentById: Map<string, MarketOpportunity>,
) {
  const linked = bet.legMarketIds.map((marketId, index) => {
    const market = currentById.get(marketId);
    const side =
      bet.legSides[index] ?? inferLegSide(market, bet.legs[index]);
    const entryPrice = bet.legEntryPriceBps[index] ?? null;
    const currentPrice = sidePrice(market, side);
    const entryModel = bet.legEntryModelProbabilityBps[index] ?? null;
    const currentModel = sideModelProbability(market, side);
    const delta =
      entryPrice !== null && currentPrice !== null
        ? currentPrice - entryPrice
        : null;
    return {
      marketId,
      market,
      side,
      entryPrice,
      currentPrice,
      entryModel,
      currentModel,
      delta,
    };
  });

  const priced = linked.filter(
    (leg) =>
      leg.entryPrice !== null &&
      leg.entryPrice > 0 &&
      leg.currentPrice !== null &&
      leg.currentPrice > 0,
  );
  const up = priced.filter((leg) => (leg.delta ?? 0) >= 200).length;
  const down = priced.filter((leg) => (leg.delta ?? 0) <= -200).length;
  const steady = priced.length - up - down;

  const payoutImpliedMarket =
    bet.toWin !== null && bet.stake + bet.toWin > 0
      ? Math.round((bet.stake / (bet.stake + bet.toWin)) * 10_000)
      : null;
  const originalMarket =
    payoutImpliedMarket ??
    productProbabilityBps(
      linked.map((leg) => leg.entryPrice),
      bet.legs.length,
    );
  const currentMarket = productProbabilityBps(
    linked.map((leg) => leg.currentPrice),
    bet.legs.length,
  );
  const originalLynerva = productProbabilityBps(
    linked.map((leg) => leg.entryModel),
    bet.legs.length,
  );
  const currentLynerva = productProbabilityBps(
    linked.map((leg) => leg.currentModel),
    bet.legs.length,
  );

  const relativePct =
    originalMarket !== null &&
    currentMarket !== null &&
    originalMarket > 0
      ? (currentMarket / originalMarket - 1) * 100
      : null;

  return {
    linked,
    relativePct,
    originalMarket,
    currentMarket,
    originalLynerva,
    currentLynerva,
    label:
      relativePct === null
        ? "Waiting for linked leg prices"
        : "Parlay pulse " +
          (relativePct >= 0 ? "+" : "") +
          relativePct.toFixed(0) +
          "%",
    detail: [
      bet.legMarketIds.length + "/" + bet.legs.length + " linked",
      up ? up + " up" : "",
      down ? down + " down" : "",
      steady ? steady + " steady" : "",
    ]
      .filter(Boolean)
      .join(" · "),
    tone:
      relativePct === null
        ? "tracker-live-watch"
        : relativePct >= 15
          ? "tracker-live-good"
          : relativePct <= -15
            ? "tracker-live-bad"
            : "tracker-live-watch",
  };
}

function livePulse(
  bet: ManualBet,
  current: MarketOpportunity | undefined,
) {
  if (!bet.entryPriceBps || !bet.side || !current) {
    return {
      delta: null as number | null,
      label: "Waiting for live price",
      tone: "tracker-live-watch",
    };
  }

  const currentPrice =
    bet.side === "yes" ? current.yesAskBps : current.noAskBps;
  if (currentPrice === null) {
    return {
      delta: null as number | null,
      label: "Price temporarily unavailable",
      tone: "tracker-live-watch",
    };
  }

  const delta = currentPrice - bet.entryPriceBps;
  return {
    delta,
    label: `Market pulse ${delta >= 0 ? "+" : ""}${(delta / 100).toFixed(1)}pp`,
    tone:
      delta >= 400
        ? "tracker-live-good"
        : delta <= -400
          ? "tracker-live-bad"
          : "tracker-live-watch",
  };
}

export function ManualTracker(){
 const {data,isPending,error}=useSession();
 if(isPending)return <p className="rounded-xl border bg-surface p-4 text-sm text-muted">Checking account…</p>;
 if(error)return <p className="rounded-xl border bg-surface p-4 text-sm text-muted">Account status unavailable. Reload before opening private records.</p>;
 const userId=data?.user.id??null;
 return <ScopedManualTracker key={userId??"guest"} userId={userId}/>;
}
function ScopedManualTracker({userId}:{userId:string|null}) {
  const { opportunities, refreshing } = useMarketData();
  const [bets, setBets] = useState<ManualBet[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [description, setDescription] = useState("");
  const [stake, setStake] = useState("");
  const [status, setStatus] = useState<TrackerStatus>("open");
  const [directionPreference, setDirectionPreference] =
    useState<TrackerDirectionPreference>("mixed");
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [selectedMarketId, setSelectedMarketId] = useState("");
  const [betType, setBetType] = useState<"straight" | "parlay">("straight");
  const [parlayLegs, setParlayLegs] = useState("");
  const [parlayLegMarketIds, setParlayLegMarketIds] = useState<string[]>([]);
  const [parlayToWin, setParlayToWin] = useState("");
  const [cashoutBetId, setCashoutBetId] = useState<string | null>(null);
  const [cashoutAmount, setCashoutAmount] = useState("");
  const [actualProfitBetId, setActualProfitBetId] = useState<string | null>(null);
  const [actualProfitAmount, setActualProfitAmount] = useState("");
  const [editBetId, setEditBetId] = useState<string | null>(null);
  const [editStake, setEditStake] = useState("");
  const [editEntryPrice, setEditEntryPrice] = useState("");
  const [editToWin, setEditToWin] = useState("");
  const [hydrated, setHydrated] = useState(false);
  const cloudBacked=Boolean(userId);
  const [syncError,setSyncError]=useState("");
  const [loadError,setLoadError]=useState(false);
  const [retry,setRetry]=useState(0);
  const [legacyAvailable,setLegacyAvailable]=useState(false);
  const synced=useRef(new Map<string,string>());
  const queue=useRef(Promise.resolve());

  const realMarkets = useMemo(() => {
    const seen = new Set<string>();
    return opportunities
      .filter(
        (market) =>
          market.platform === "kalshi" &&
          market.canonical &&
          market.canonical.family !== "spread" &&
          market.recommendedSide !== null,
      )
      .flatMap(trackerMarketSides)
      .toSorted(
        (a, b) =>
          Number(b.isLive) - Number(a.isLive) ||
          (b.lynervaScore ?? 0) - (a.lynervaScore ?? 0),
      )
      .filter((market) => {
        if (seen.has(market.platformMarketId)) return false;
        seen.add(market.platformMarketId);
        return true;
      });
  }, [opportunities]);

  const currentById = useMemo(
    () => new Map(realMarkets.map((market) => [market.platformMarketId, market])),
    [realMarkets],
  );

  const selectedMarket = useMemo(
    () =>
      realMarkets.find(
        (market) => market.platformMarketId === selectedMarketId,
      ) ?? null,
    [realMarkets, selectedMarketId],
  );

  function pickMarket(nextId: string) {
    if (betType === "parlay") {
      const market = realMarkets.find(
        (candidate) => candidate.platformMarketId === nextId,
      );
      if (market && !parlayLegMarketIds.includes(nextId)) {
        const label = marketPickLabel(market);
        setParlayLegs((current) =>
          current.trim() ? `${current.trimEnd()}\n${label}` : label,
        );
        setParlayLegMarketIds((current) => [...current, nextId]);
      }
      setSelectedMarketId("");
      return;
    }
    setSelectedMarketId(nextId);
    const market = realMarkets.find(
      (candidate) => candidate.platformMarketId === nextId,
    );
    if (market) setDescription(marketPickLabel(market));
  }

  function removeParlayMarket(marketId: string) {
    const market = realMarkets.find(
      (candidate) => candidate.platformMarketId === marketId,
    );
    const label = market ? marketPickLabel(market) : null;
    setParlayLegMarketIds((current) =>
      current.filter((id) => id !== marketId),
    );
    if (label) {
      setParlayLegs((current) =>
        current
          .split("\n")
          .filter((line) => line.trim() !== label)
          .join("\n"),
      );
    }
  }

  useEffect(()=>{
   let cancelled=false;
   void(async()=>{
    try{
     let rows:ManualBet[]=[];
     if(userId){
      const remote=await loadManualTrackerBets(userId);
      if(!remote.authenticated)throw Error("Account changed");
      rows=remote.bets;
     }else{
      const raw=localStorage.getItem(STORAGE_KEY);
      if(raw){const parsed:unknown=JSON.parse(raw);if(Array.isArray(parsed))rows=parsed.map(normalizeManualTrackerBet).filter((b):b is ManualBet=>b!==null);}
     }
     if(cancelled)return;
     synced.current=new Map(rows.map(b=>[b.id,JSON.stringify(b)]));
     setBets(rows);setHydrated(true);
     try{
      setLegacyAvailable(LEGACY_KEYS.some(k=>Boolean(localStorage.getItem(k))));
      const raw=sessionStorage.getItem("lynerva-track-draft")??localStorage.getItem("lynerva-track-draft");
      if(raw){const draft=JSON.parse(raw) as {description?:string;platformMarketId?:string};setDescription(draft.description??"");setSelectedMarketId(draft.platformMarketId??"");setShowForm(true);sessionStorage.removeItem("lynerva-track-draft");localStorage.removeItem("lynerva-track-draft");}
     }catch{}
    }catch{if(!cancelled)setLoadError(true);}
   })();
   return()=>{cancelled=true;};
  },[userId]);
  useEffect(()=>{
   if(!hydrated)return;
   if(!userId){try{localStorage.setItem(STORAGE_KEY,JSON.stringify(bets));setSyncError("");}catch{setSyncError("Local storage unavailable. Changes are not saved.");}return;}
   const snapshot=bets;
   const timer=window.setTimeout(()=>{
    queue.current=queue.current.then(async()=>{
     const changed=snapshot.filter(b=>synced.current.get(b.id)!==JSON.stringify(b));
     if(!changed.length)return;
     for(let i=0;i<changed.length;i+=100){
      const part=changed.slice(i,i+100),result=await syncManualTrackerBets(part,userId);
      if(!result.ok)throw Error(result.message);
      for(const b of part)synced.current.set(b.id,JSON.stringify(b));
     }
     setSyncError("");
    }).catch(()=>setSyncError("Account save failed. Retry before leaving this page."));
   },250);
   return()=>window.clearTimeout(timer);
  },[bets,hydrated,userId,retry]);
  async function importBackup(file:File){
   if(file.size>2*1024*1024){setSyncError("Backup exceeds the 2 MiB limit.");return;}
   try{
    const raw:unknown=JSON.parse(await file.text());
    if(!Array.isArray(raw)||raw.length>500)throw Error("Invalid backup.");
    const rows:ManualBet[]=[];
    for(let i=0;i<raw.length;i+=100){const batch=validatedManualBatch(raw.slice(i,i+100));if(!batch)throw Error("Invalid backup records.");rows.push(...batch);}
    if(!window.confirm("Restore "+rows.length+" private records into "+(userId?"this signed-in account":"this browser's guest tracker")+"? Only restore records you own. Existing record IDs are skipped."))return;
    setBets(current=>{const existing=new Set(current.map(b=>b.id));return [...current,...rows.filter(b=>{if(existing.has(b.id))return false;existing.add(b.id);return true;})].toSorted((a,b)=>b.date.localeCompare(a.date));});
   }catch{setSyncError("Could not read this tracker backup.");}
  }
  function exportLegacy(){
   if(!window.confirm("Older browser storage may contain records from another account. Continue only if these records belong to you. Exporting does not import or share them."))return;
   try{
    const raw=LEGACY_KEYS.map(k=>localStorage.getItem(k)).find(Boolean);if(!raw)return;
    const url=URL.createObjectURL(new Blob([raw],{type:"application/json"})),a=document.createElement("a");a.href=url;a.download="huddlemark-legacy-private-tracker.json";a.click();window.setTimeout(()=>URL.revokeObjectURL(url),5000);
   }catch{setSyncError("Unable to export older browser records.");}
  }

  useEffect(() => {
    if (!currentById.size) return;
    const timer = window.setTimeout(() => {
      setBets((current) => {
        let changed = false;
        const next = current.map((bet) => {
          if (!bet.isParlay || !bet.legMarketIds.length) return bet;
          const needsRepair =
            bet.legSides.length !== bet.legMarketIds.length ||
            bet.legEntryPriceBps.length !== bet.legMarketIds.length ||
            bet.legSides.some((side) => side === null) ||
            bet.legEntryPriceBps.some((price) => price === null);
          if (!needsRepair) return bet;

          const legSides = bet.legMarketIds.map((marketId, index) => {
            const market = currentById.get(marketId);
            return (
              bet.legSides[index] ??
              inferLegSide(market, bet.legs[index]) ??
              market?.recommendedSide ??
              null
            );
          });
          const legEntryPriceBps = bet.legMarketIds.map((marketId, index) => {
            if (bet.legEntryPriceBps[index] !== undefined) {
              return bet.legEntryPriceBps[index] ?? null;
            }
            const market = currentById.get(marketId);
            return sidePrice(market, legSides[index]);
          });
          changed = true;
          return { ...bet, legSides, legEntryPriceBps };
        });
        return changed ? next : current;
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [currentById]);

  const summary = useMemo(() => {
    const settled = bets.filter((bet) => bet.status !== "open");
    const totalRisked = settled.reduce((sum, bet) => sum + bet.stake, 0);
    const net = settled.reduce(
      (sum, bet) => sum + (manualTrackerProfit(bet) ?? 0),
      0,
    );
    const wins = settled.filter((bet) => bet.status === "win").length;
    const decisions = settled.filter(
      (bet) => bet.status === "win" || bet.status === "loss",
    ).length;
    const open = bets
      .filter((bet) => bet.status === "open")
      .reduce((sum, bet) => sum + bet.stake, 0);

    return {
      net,
      roi: totalRisked ? net / totalRisked : 0,
      wins,
      decisions,
      open,
      totalRisked,
    };
  }, [bets]);

  const updateStatus = (id: string, next: TrackerStatus) =>
    setBets((current) =>
      current.map((item) => {
        if (item.id !== id) return item;
        if (next === "win" && item.payout <= 0) {
          if (item.isParlay && item.toWin !== null) {
            return {
              ...item,
              status: next,
              payout: item.stake + item.toWin,
            };
          }
          if (item.entryPriceBps && item.entryPriceBps > 0) {
            return {
              ...item,
              status: next,
              payout: item.stake / (item.entryPriceBps / 10_000),
            };
          }
        }
        return { ...item, status: next };
      }),
    );

  const removeBet = (id: string) => {
    setBets((current) => current.filter((item) => item.id !== id));
    if (userId) {
      queue.current=queue.current.then(async()=>{await deleteManualTrackerBet(id,userId);synced.current.delete(id);}).catch(()=>setSyncError("Account deletion failed. Reload to check the saved record."));
    }
  };

  const add = (event: React.FormEvent) => {
    event.preventDefault();
    const stakeValue = Number(stake);
    const legs =
      betType === "parlay"
        ? parlayLegs
            .split("\n")
            .map((leg) => leg.trim())
            .filter(Boolean)
        : [];
    const toWinValue =
      betType === "parlay" ? Number(parlayToWin) : null;
    const decimalOdds =
      betType === "parlay" &&
      toWinValue !== null &&
      Number.isFinite(toWinValue) &&
      toWinValue >= 0 &&
      stakeValue > 0
        ? 1 + toWinValue / stakeValue
        : null;
    const resolvedDescription =
      description.trim() ||
      (betType === "parlay" && legs.length
        ? `${legs.length}-leg Kalshi parlay`
        : "");

    if (
      !resolvedDescription ||
      !Number.isFinite(stakeValue) ||
      stakeValue <= 0 ||
      (betType === "parlay" &&
        (legs.length < 2 ||
          toWinValue === null ||
          !Number.isFinite(toWinValue) ||
          toWinValue <= 0))
    ) {
      return;
    }

    const market = selectedMarket;
    const entryPriceBps =
      betType === "straight" ? market?.executablePriceBps ?? null : null;
    const side =
      betType === "straight" ? market?.recommendedSide ?? null : null;
    const automaticPayout =
      status === "win"
        ? entryPriceBps
          ? stakeValue / (entryPriceBps / 10_000)
          : toWinValue !== null
            ? stakeValue + toWinValue
            : 0
        : 0;
    const linkedParlayMarkets =
      betType === "parlay" ? parlayLegMarketIds : [];
    const linkedParlayDetails = linkedParlayMarkets.map((marketId) =>
      realMarkets.find((candidate) => candidate.platformMarketId === marketId),
    );
    const linkedParlaySides = linkedParlayDetails.map(
      (market) => market?.recommendedSide ?? null,
    );
    const linkedParlayEntryPrices = linkedParlayDetails.map((market, index) =>
      sidePrice(market, linkedParlaySides[index]),
    );
    const linkedParlayEntryModelProbabilities = linkedParlayDetails.map(
      (market, index) =>
        sideModelProbability(market, linkedParlaySides[index]),
    );
    const parlayIsLive = linkedParlayMarkets.some((marketId) =>
      realMarkets.some(
        (candidate) =>
          candidate.platformMarketId === marketId && candidate.isLive,
      ),
    );

    setBets((current) => [
      {
        id: crypto.randomUUID(),
        date,
        description: resolvedDescription,
        platform: "kalshi",
        stake: stakeValue,
        payout: automaticPayout,
        manualProfitOverride: null,
        status,
        marketId:
          betType === "straight" ? market?.platformMarketId ?? null : null,
        side,
        entryPriceBps,
        entryModelProbabilityBps:
          betType === "straight"
            ? market?.recommendedProbabilityBps ?? null
            : null,
        isLive:
          betType === "straight" ? Boolean(market?.isLive) : parlayIsLive,
        isParlay: betType === "parlay",
        legs,
        legMarketIds: linkedParlayMarkets,
        legSides: linkedParlaySides,
        legEntryPriceBps: linkedParlayEntryPrices,
        legEntryModelProbabilityBps: linkedParlayEntryModelProbabilities,
        toWin: betType === "parlay" ? toWinValue : null,
        decimalOdds,
      },
      ...current,
    ]);

    setDescription("");
    setStake("");
    setStatus("open");
    setSelectedMarketId("");
    setParlayLegs("");
    setParlayLegMarketIds([]);
    setParlayToWin("");
    setBetType("straight");
    setShowForm(false);
  };

  const confirmActualProfit = () => {
    const bet = bets.find((item) => item.id === actualProfitBetId);
    const amount = Number(actualProfitAmount);
    if (
      !bet ||
      !Number.isFinite(amount) ||
      amount < -bet.stake
    ) {
      return;
    }

    setBets((current) =>
      current.map((item) =>
        item.id === bet.id
          ? { ...item, manualProfitOverride: amount }
          : item,
      ),
    );
    setActualProfitBetId(null);
    setActualProfitAmount("");
  };

  const resetActualProfit = (id: string) => {
    setBets((current) =>
      current.map((item) =>
        item.id === id ? { ...item, manualProfitOverride: null } : item,
      ),
    );
  };

  const confirmCashout = () => {
    const amount = Number(cashoutAmount);
    if (!cashoutBetId || !Number.isFinite(amount) || amount < 0) return;
    setBets((current) =>
      current.map((bet) =>
        bet.id === cashoutBetId
          ? { ...bet, status: "cashed", payout: amount }
          : bet,
      ),
    );
    setCashoutBetId(null);
    setCashoutAmount("");
  };

  const beginEditBet = (bet: ManualBet) => {
    setEditBetId(bet.id);
    setEditStake(String(bet.stake));
    setEditEntryPrice(
      bet.entryPriceBps === null
        ? ""
        : (bet.entryPriceBps / 100).toFixed(1),
    );
    setEditToWin(bet.toWin === null ? "" : String(bet.toWin));
  };

  const closeEditBet = () => {
    setEditBetId(null);
    setEditStake("");
    setEditEntryPrice("");
    setEditToWin("");
  };

  const confirmEditBet = () => {
    const bet = bets.find((item) => item.id === editBetId);
    if (!bet) return;

    const nextStake = Number(editStake);
    if (!Number.isFinite(nextStake) || nextStake <= 0) return;

    const entryPercent =
      editEntryPrice.trim() === "" ? null : Number(editEntryPrice);
    if (
      !bet.isParlay &&
      entryPercent !== null &&
      (!Number.isFinite(entryPercent) ||
        entryPercent <= 0 ||
        entryPercent >= 100)
    ) {
      return;
    }

    const nextToWin =
      editToWin.trim() === "" ? null : Number(editToWin);
    if (
      bet.isParlay &&
      (nextToWin === null ||
        !Number.isFinite(nextToWin) ||
        nextToWin <= 0)
    ) {
      return;
    }

    setBets((current) =>
      current.map((item) => {
        if (item.id !== bet.id) return item;

        const entryPriceBps = item.isParlay
          ? item.entryPriceBps
          : entryPercent === null
            ? null
            : Math.round(entryPercent * 100);
        const toWin = item.isParlay ? nextToWin : item.toWin;
        const decimalOdds =
          item.isParlay && toWin !== null
            ? 1 + toWin / nextStake
            : item.decimalOdds;

        let payout = item.payout;
        if (item.status === "open" || item.status === "loss") {
          payout = 0;
        } else if (item.status === "win") {
          payout = item.isParlay
            ? toWin === null
              ? item.payout
              : nextStake + toWin
            : entryPriceBps && entryPriceBps > 0
              ? nextStake / (entryPriceBps / 10_000)
              : item.payout;
        }

        return {
          ...item,
          stake: nextStake,
          entryPriceBps,
          toWin,
          decimalOdds,
          payout,
        };
      }),
    );

    closeEditBet();
  };

  const editingBet = bets.find((item) => item.id === editBetId) ?? null;

  const inputClass =
    "control-surface h-11 w-full rounded-xl px-3 text-xs outline-none transition-colors focus:border-accent";

  if(!hydrated)return <p className="rounded-xl border bg-surface p-4 text-sm text-muted">{loadError?"Private tracker could not be loaded. Reload to retry.":"Loading saved tracker…"}</p>;
  return (
    <div className="space-y-5">
      {syncError?<div role="status" className="rounded-xl border bg-surface p-3 text-sm text-muted">{syncError} <button className="ml-2 underline" onClick={()=>setRetry(v=>v+1)}>Retry save</button></div>:null}
      {legacyAvailable?<div className="rounded-xl border bg-surface p-3 text-xs text-muted">Older browser records were kept on this device, but are never automatically copied into an account. <button onClick={exportLegacy} className="ml-1 underline">Export private legacy backup</button>.</div>:null}
      <label className="inline-flex cursor-pointer items-center rounded-lg border bg-surface px-3 py-2 text-xs">Restore private tracker backup<input type="file" accept=".json,application/json" className="sr-only" onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value="";if(file)void importBackup(file);}}/></label>
      <div className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-5">
        {[
          ["Net P/L", money(summary.net), summary.net],
          ["ROI", `${(summary.roi * 100).toFixed(1)}%`, summary.roi],
          [
            "Win rate",
            summary.decisions
              ? `${Math.round((summary.wins / summary.decisions) * 100)}%`
              : "n/a",
            0,
          ],
          ["Settled risk", money(summary.totalRisked), 0],
          ["Open risk", money(summary.open), 0],
        ].map(([label, value, numeric], index) => (
          <div
            key={String(label)}
            className={cn(
              "premium-panel rounded-2xl p-3.5 sm:p-4",
              index === 4 ? "col-span-2 lg:col-span-1" : "",
            )}
          >
            <div className="text-[9px] font-semibold uppercase tracking-[0.1em] text-faint sm:text-[10px]">
              {label}
            </div>
            <div
              className={cn(
                "mt-2 text-lg font-bold tabular sm:text-xl",
                Number(numeric) > 0
                  ? "text-positive"
                  : Number(numeric) < 0
                    ? "text-negative"
                    : "",
              )}
            >
              {value}
            </div>
          </div>
        ))}
      </div>

      <section className="premium-panel overflow-hidden rounded-2xl">
        <div className="flex flex-col gap-3 border-b bg-[radial-gradient(circle_at_10%_0%,var(--accent-bg),transparent_46%),var(--surface-raised)] p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div>
            <div className="flex items-center gap-2">
              <Activity className="size-4 text-accent" />
              <h2 className="font-semibold">Position tracker</h2>
              {refreshing ? (
                <span className="rounded-full bg-accent-bg px-2 py-0.5 text-[8px] font-semibold text-accent">
                  Updating live prices
                </span>
              ) : null}
              {hydrated && cloudBacked ? (
                <span className="rounded-full border bg-background px-2 py-0.5 text-[8px] font-semibold text-positive">
                  Account synced
                </span>
              ) : null}
            </div>
            <p className="mt-1 max-w-2xl text-[11px] leading-5 text-muted">
              Pick a real Kalshi market for a straight, or autofill Kalshi legs
              into a parlay and enter the exact amount you risked and can win.
              Linked bets preserve their original model and market chances so
              you can compare them with the current live probabilities.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowForm((value) => !value)}
            className="primary-action inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-xl px-4 text-xs font-semibold sm:w-auto"
          >
            <Plus size={14} />
            {showForm ? "Close" : "Add position"}
          </button>
        </div>

        {showForm ? (
          <form
            onSubmit={add}
            className="grid gap-3 border-b bg-background/45 p-4 sm:grid-cols-2 sm:p-5 lg:grid-cols-6"
          >
            <div className="sm:col-span-2 lg:col-span-3">
              <span className="mb-1.5 block text-[10px] font-medium text-muted">
                {betType === "parlay"
                  ? "Add a leg from current Kalshi markets"
                  : "Autofill from current Kalshi markets"}
              </span>
              <MarketPicker
                markets={realMarkets}
                selectedMarketId={selectedMarketId}
                excludedIds={betType === "parlay" ? parlayLegMarketIds : []}
                mode={betType}
                directionPreference={directionPreference}
                onDirectionPreference={setDirectionPreference}
                onPick={pickMarket}
              />
              {betType === "straight" && selectedMarket ? (
                <SelectedMarketCard market={selectedMarket} />
              ) : null}
              {betType === "parlay" && parlayLegMarketIds.length ? (
                <div className="mt-2 space-y-2">
                  {parlayLegMarketIds.map((marketId) => {
                    const market = realMarkets.find(
                      (candidate) => candidate.platformMarketId === marketId,
                    );
                    return market ? (
                      <SelectedMarketCard
                        key={marketId}
                        market={market}
                        onRemove={() => removeParlayMarket(marketId)}
                      />
                    ) : null;
                  })}
                </div>
              ) : null}
            </div>

            <label>
              <span className="mb-1.5 block text-[10px] font-medium text-muted">
                Bet type
              </span>
              <select
                value={betType}
                onChange={(event) => {
                  const next = event.target.value as "straight" | "parlay";
                  setBetType(next);
                  setSelectedMarketId("");
                }}
                className={inputClass}
              >
                <option value="straight">Straight</option>
                <option value="parlay">Parlay</option>
              </select>
            </label>

            <label>
              <span className="mb-1.5 block text-[10px] font-medium text-muted">
                Line preference
              </span>
              <select
                value={directionPreference}
                onChange={(event) =>
                  setDirectionPreference(
                    event.target.value as TrackerDirectionPreference,
                  )
                }
                className={inputClass}
              >
                <option value="mixed">Mixed</option>
                <option value="over">Overs only</option>
                <option value="under">Unders only</option>
              </select>
            </label>

            <label>
              <span className="mb-1.5 block text-[10px] font-medium text-muted">
                Stake
              </span>
              <div className="control-surface flex h-11 items-center rounded-xl px-3">
                <span className="text-xs text-muted">$</span>
                <input
                  value={stake}
                  onChange={(event) => setStake(event.target.value)}
                  required
                  inputMode="decimal"
                  className="w-full bg-transparent pl-1 text-xs outline-none"
                />
              </div>
            </label>

            <label>
              <span className="mb-1.5 block text-[10px] font-medium text-muted">
                Date
              </span>
              <input
                value={date}
                onChange={(event) => setDate(event.target.value)}
                type="date"
                className={inputClass}
              />
            </label>

            <label>
              <span className="mb-1.5 block text-[10px] font-medium text-muted">
                Starting status
              </span>
              <select
                value={status}
                onChange={(event) =>
                  setStatus(event.target.value as TrackerStatus)
                }
                className={inputClass}
              >
                <option value="open">Open</option>
                <option value="win">Won</option>
                <option value="loss">Lost</option>
                <option value="push">Push / void</option>
              </select>
            </label>

            <label className="sm:col-span-2 lg:col-span-4">
              <span className="mb-1.5 block text-[10px] font-medium text-muted">
                Description
              </span>
              <input
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                required={betType === "straight"}
                className={inputClass}
                placeholder={
                  betType === "parlay"
                    ? "Optional name, e.g. Sunday 4-leg parlay"
                    : "Saquon Barkley over 72.5 rushing yards"
                }
              />
            </label>

            {betType === "parlay" ? (
              <>
                <label className="sm:col-span-2 lg:col-span-4">
                  <span className="mb-1.5 block text-[10px] font-medium text-muted">
                    Parlay legs
                    {parlayLegMarketIds.length
                      ? ` · ${parlayLegMarketIds.length} autofilled`
                      : ""}
                  </span>
                  <textarea
                    value={parlayLegs}
                    onChange={(event) => setParlayLegs(event.target.value)}
                    rows={4}
                    className="control-surface w-full rounded-xl px-3 py-2.5 text-xs outline-none focus:border-accent"
                    placeholder={"Use the dropdown above to add Kalshi legs, or type them here\nLeg 2\nLeg 3"}
                  />
                </label>

                <label className="sm:col-span-2 lg:col-span-2">
                  <span className="mb-1.5 block text-[10px] font-medium text-muted">
                    To win
                  </span>
                  <div className="control-surface flex h-11 items-center rounded-xl px-3">
                    <span className="text-xs text-muted">$</span>
                    <input
                      value={parlayToWin}
                      onChange={(event) => setParlayToWin(event.target.value)}
                      required
                      className="w-full bg-transparent pl-1 text-xs outline-none"
                      placeholder="45"
                      inputMode="decimal"
                    />
                  </div>
                  <span className="mt-1.5 block text-[9px] leading-4 text-faint">
                    Example: risk $10 in Stake and enter $45 here if the ticket
                    pays $45 profit when every leg hits.
                  </span>
                </label>
              </>
            ) : null}

            <div className="sm:col-span-2 lg:col-span-2 lg:flex lg:items-end lg:justify-end">
              <button className="primary-action h-11 w-full rounded-xl px-5 text-xs font-semibold lg:w-auto">
                Save position
              </button>
            </div>
          </form>
        ) : null}

        {!bets.length ? (
          <div className="px-6 py-16 text-center">
            <div className="mx-auto grid size-10 place-items-center rounded-xl border bg-surface-raised">
              <Activity className="size-4 text-muted" />
            </div>
            <p className="mt-3 font-medium">Nothing tracked yet</p>
            <p className="mt-1 text-xs text-muted">
              Add a real Kalshi market above, or send a pick here from Bet Lab.
            </p>
          </div>
        ) : (
          <div className="grid gap-3 p-3 sm:p-4 lg:grid-cols-2">
            {bets.map((bet) => {
              const current = bet.marketId
                ? currentById.get(bet.marketId)
                : undefined;
              const pulse = livePulse(bet, current);
              const parlay = bet.isParlay ? parlayPulse(bet, currentById) : null;
              const isLinkedOpen =
                bet.status === "open" && Boolean(bet.marketId);
              const isLinkedParlayOpen =
                bet.status === "open" &&
                bet.isParlay &&
                bet.legMarketIds.length > 0;
              const pl = manualTrackerProfit(bet);
              const calculatedPl = calculatedManualTrackerProfit(bet);
              const straightChances = !bet.isParlay
                ? straightProbabilitySnapshot(bet, current)
                : null;

              if (isSettledTrackerStatus(bet.status)) {
                const originalModel = bet.isParlay
                  ? parlay?.originalLynerva
                  : straightChances?.originalLynerva;
                const currentModel = bet.isParlay
                  ? parlay?.currentLynerva
                  : straightChances?.currentLynerva;
                const originalMarket = bet.isParlay
                  ? parlay?.originalMarket
                  : straightChances?.originalMarket;
                const currentMarket = bet.isParlay
                  ? parlay?.currentMarket
                  : straightChances?.currentMarket;
                const returned =
                  bet.manualProfitOverride === null
                    ? bet.payout
                    : Math.max(0, bet.stake + bet.manualProfitOverride);

                return (
                  <article
                    key={bet.id}
                    className={cn(
                      "group rounded-xl border bg-surface px-4 py-3 transition-[border-color,background-color,transform] duration-200 hover:-translate-y-px hover:bg-surface-raised/40 lg:col-span-2",
                      settledBorderTone(bet.status),
                    )}
                  >
                    <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <span
                          className={cn(
                            "shrink-0 rounded-full px-2 py-0.5 text-[7px] font-bold uppercase tracking-[0.09em]",
                            statusTone(bet.status),
                          )}
                        >
                          {bet.status === "cashed" ? "Cashed" : bet.status}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[13px] font-semibold leading-5">
                            {bet.isParlay
                              ? bet.legs.length + "-leg parlay"
                              : bet.description}
                          </p>
                          <p className="truncate text-[8px] uppercase tracking-[0.08em] text-faint">
                            {bet.date} · Kalshi
                            {bet.entryPriceBps
                              ? " · entry " + formatPercent(bet.entryPriceBps)
                              : ""}
                            {bet.isParlay && bet.toWin !== null
                              ? " · " + money(bet.stake) + " to win " + money(bet.toWin)
                              : ""}
                            {bet.manualProfitOverride !== null ? " · manual P/L" : ""}
                          </p>
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-x-5 gap-y-2 border-t border-border/70 pt-2.5 sm:grid-cols-5 lg:flex lg:shrink-0 lg:items-center lg:gap-6 lg:border-0 lg:pt-0">
                        <CompactMetric label="Stake" value={money(bet.stake)} />
                        <CompactMetric label="Returned" value={money(returned)} />
                        <CompactMetric
                          label="P/L"
                          value={money(pl)}
                          tone={
                            (pl ?? 0) > 0
                              ? "text-positive"
                              : (pl ?? 0) < 0
                                ? "text-negative"
                                : ""
                          }
                        />
                        <CompactChance
                          label="Model"
                          original={originalModel}
                          current={currentModel}
                        />
                        <CompactChance
                          label="Market"
                          original={originalMarket}
                          current={currentMarket}
                        />
                      </div>

                      <div className="flex shrink-0 items-center justify-end gap-1 border-t border-border/70 pt-2 lg:border-0 lg:pt-0">
                        <button
                          type="button"
                          onClick={() => beginEditBet(bet)}
                          className="inline-flex h-7 items-center gap-1 rounded-lg border bg-background px-2.5 text-[8px] font-semibold text-muted transition-colors hover:text-foreground"
                        >
                          <Pencil size={10} />
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setActualProfitBetId(bet.id);
                            setActualProfitAmount(String(pl ?? 0));
                          }}
                          className="h-7 rounded-lg border bg-background px-2.5 text-[8px] font-semibold text-muted transition-colors hover:text-foreground"
                        >
                          {bet.manualProfitOverride === null ? "Adjust P/L" : "Edit P/L"}
                        </button>
                        {bet.manualProfitOverride !== null ? (
                          <button
                            type="button"
                            onClick={() => resetActualProfit(bet.id)}
                            className="h-7 rounded-lg border bg-background px-2 text-[8px] font-semibold text-faint transition-colors hover:text-foreground"
                            title="Reset to automatic P/L"
                          >
                            Reset
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => removeBet(bet.id)}
                          className="grid size-7 place-items-center rounded-lg text-muted transition-colors hover:bg-negative-bg hover:text-negative"
                          aria-label="Delete position"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  </article>
                );
              }

              return (
                <article
                  key={bet.id}
                  className={cn(
                    "tracker-card rounded-2xl border bg-surface p-4",
                    isLinkedOpen
                      ? pulse.tone
                      : isLinkedParlayOpen
                        ? parlay?.tone
                        : "",
                  )}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={cn(
                          "rounded-full px-2 py-0.5 text-[8px] font-semibold uppercase tracking-[0.07em]",
                          statusTone(bet.status),
                        )}>
                          {bet.status === "cashed"
                            ? "Cashed out"
                            : bet.status}
                        </span>
                        {bet.isParlay ? (
                          <span className="rounded-full border bg-accent-bg px-2 py-0.5 text-[8px] font-semibold text-accent">
                            Parlay
                          </span>
                        ) : null}
                        {bet.manualProfitOverride !== null ? (
                          <span className="rounded-full border border-accent/25 bg-accent-bg px-2 py-0.5 text-[8px] font-semibold text-accent">
                            Manual P/L
                          </span>
                        ) : null}
                        {isLinkedOpen ? (
                          <span className="rounded-full border bg-background px-2 py-0.5 text-[8px] font-semibold text-muted">
                            {pulse.label}
                          </span>
                        ) : isLinkedParlayOpen && parlay ? (
                          <span className="rounded-full border bg-background px-2 py-0.5 text-[8px] font-semibold text-muted">
                            {parlay.label}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-2 text-sm font-semibold leading-5">
                        {bet.isParlay
                          ? `${bet.legs.length}-leg parlay`
                          : bet.description}
                      </p>
                      {bet.isParlay &&
                      bet.description &&
                      bet.description !== `${bet.legs.length}-leg Kalshi parlay` &&
                      bet.description !== bet.legs[0] ? (
                        <p className="mt-0.5 truncate text-[10px] text-muted">
                          {bet.description}
                        </p>
                      ) : null}
                      <p className="mt-1 text-[9px] uppercase tracking-[0.08em] text-faint">
                        {bet.date} · Kalshi
                        {bet.entryPriceBps
                          ? ` · entry ${formatPercent(bet.entryPriceBps)}`
                          : ""}
                        {bet.isParlay && bet.toWin !== null
                          ? " · " + money(bet.stake) + " to win " + money(bet.toWin)
                          : ""}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => beginEditBet(bet)}
                        className="grid size-8 place-items-center rounded-lg text-muted transition-colors hover:bg-background hover:text-foreground"
                        aria-label="Edit position"
                        title="Edit stake and entry odds"
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeBet(bet.id)}
                        className="grid size-8 place-items-center rounded-lg text-muted transition-colors hover:bg-negative-bg hover:text-negative"
                        aria-label="Delete position"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>

                  {bet.isParlay && bet.status === "open" ? (
                    <div className="mt-4 grid grid-cols-3 gap-2">
                      <div className="rounded-xl border bg-background p-2.5">
                        <p className="text-[8px] uppercase tracking-[0.07em] text-faint">
                          Stake
                        </p>
                        <p className="mt-1 text-xs font-semibold tabular">
                          {money(bet.stake)}
                        </p>
                      </div>
                      <div className="rounded-xl border bg-background p-2.5">
                        <p className="text-[8px] uppercase tracking-[0.07em] text-faint">
                          To win
                        </p>
                        <p className="mt-1 text-xs font-semibold tabular">
                          {money(bet.toWin)}
                        </p>
                      </div>
                      <div className="rounded-xl border bg-background p-2.5">
                        <p className="text-[8px] uppercase tracking-[0.07em] text-faint">
                          Total return
                        </p>
                        <p className="mt-1 text-xs font-semibold tabular">
                          {bet.toWin === null
                            ? "n/a"
                            : money(bet.stake + bet.toWin)}
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-4 grid grid-cols-3 gap-2">
                      <div className="rounded-xl border bg-background p-2.5">
                        <p className="text-[8px] uppercase tracking-[0.07em] text-faint">
                          Stake
                        </p>
                        <p className="mt-1 text-xs font-semibold tabular">
                          {money(bet.stake)}
                        </p>
                      </div>
                      <div className="rounded-xl border bg-background p-2.5">
                        <p className="text-[8px] uppercase tracking-[0.07em] text-faint">
                          Returned
                        </p>
                        <p className="mt-1 text-xs font-semibold tabular">
                          {bet.status === "open"
                            ? "n/a"
                            : money(
                                bet.manualProfitOverride === null
                                  ? bet.payout
                                  : Math.max(
                                      0,
                                      bet.stake + bet.manualProfitOverride,
                                    ),
                              )}
                        </p>
                      </div>
                      <div className="rounded-xl border bg-background p-2.5">
                        <p className="text-[8px] uppercase tracking-[0.07em] text-faint">
                          P/L
                        </p>
                        <p
                          className={cn(
                            "mt-1 text-xs font-semibold tabular",
                            (pl ?? 0) > 0
                              ? "text-positive"
                              : (pl ?? 0) < 0
                                ? "text-negative"
                                : "",
                          )}
                        >
                          {money(pl)}
                        </p>
                        {bet.manualProfitOverride !== null ? (
                          <p className="mt-0.5 text-[8px] text-faint">
                            Auto {money(calculatedPl)}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  )}

                  {bet.isParlay ? (
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <ProbabilityTrend
                        label="Model chance"
                        original={parlay?.originalLynerva}
                        current={parlay?.currentLynerva}
                      />
                      <ProbabilityTrend
                        label="Market chance"
                        original={parlay?.originalMarket}
                        current={parlay?.currentMarket}
                      />
                    </div>
                  ) : bet.marketId && straightChances ? (
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <ProbabilityTrend
                        label="Model chance"
                        original={straightChances.originalLynerva}
                        current={straightChances.currentLynerva}
                      />
                      <ProbabilityTrend
                        label="Market chance"
                        original={straightChances.originalMarket}
                        current={straightChances.currentMarket}
                      />
                    </div>
                  ) : null}

                  {bet.isParlay && bet.legs.length ? (
                    <details className="group mt-3 rounded-xl border bg-background">
                      <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2.5 text-[10px] font-semibold">
                        <span>
                          {bet.legs.length} parlay legs
                          {bet.legMarketIds.length
                            ? ` · ${bet.legMarketIds.length} linked`
                            : ""}
                        </span>
                        <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" />
                      </summary>
                      <div className="border-t px-3 py-2.5">
                        {bet.status === "open" && parlay?.detail ? (
                          <div className="mb-2 text-[9px] font-medium text-faint">
                            {parlay.detail}
                          </div>
                        ) : null}
                        <ol className="space-y-2 text-[10px] leading-4 text-muted">
                          {bet.legs.map((leg, index) => {
                            const linkedLeg = parlay?.linked[index];
                            const delta = linkedLeg?.delta ?? null;
                            return (
                              <li
                                key={`${bet.id}:${index}`}
                                className="flex items-center gap-2"
                              >
                                <span className="min-w-0 flex-1">
                                  <span className="mr-2 text-faint">
                                    {index + 1}.
                                  </span>
                                  {leg}
                                </span>
                                {delta !== null ? (
                                  <span
                                    className={cn(
                                      "shrink-0 rounded-full border px-1.5 py-0.5 text-[8px] font-semibold tabular",
                                      delta >= 200
                                        ? "border-positive/25 bg-positive-bg text-positive"
                                        : delta <= -200
                                          ? "border-negative/25 bg-negative-bg text-negative"
                                          : "bg-surface text-muted",
                                    )}
                                  >
                                    {delta >= 0 ? "+" : ""}
                                    {(delta / 100).toFixed(1)}pp
                                  </span>
                                ) : null}
                              </li>
                            );
                          })}
                        </ol>
                      </div>
                    </details>
                  ) : null}

                  {bet.status !== "open" ? (
                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setActualProfitBetId(bet.id);
                          setActualProfitAmount(String(pl ?? 0));
                        }}
                        className={cn(
                          "h-9 rounded-lg border bg-background text-[10px] font-semibold text-muted transition-colors hover:text-foreground",
                          bet.manualProfitOverride === null && "col-span-2",
                        )}
                      >
                        {bet.manualProfitOverride === null
                          ? "Enter actual P/L"
                          : "Edit actual P/L"}
                      </button>
                      {bet.manualProfitOverride !== null ? (
                        <button
                          type="button"
                          onClick={() => resetActualProfit(bet.id)}
                          className="h-9 rounded-lg border bg-background text-[10px] font-semibold text-muted transition-colors hover:text-foreground"
                        >
                          Reset to automatic
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  {bet.status === "open" ? (
                    <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <button
                        type="button"
                        onClick={() => updateStatus(bet.id, "win")}
                        className="inline-flex h-9 items-center justify-center gap-1 rounded-lg border border-positive/25 bg-positive-bg text-[10px] font-semibold text-positive"
                      >
                        <CheckCircle2 size={12} />
                        Hit
                      </button>
                      <button
                        type="button"
                        onClick={() => updateStatus(bet.id, "loss")}
                        className="inline-flex h-9 items-center justify-center gap-1 rounded-lg border border-negative/25 bg-negative-bg text-[10px] font-semibold text-negative"
                      >
                        <XCircle size={12} />
                        Didn&apos;t
                      </button>
                      <button
                        type="button"
                        onClick={() => updateStatus(bet.id, "push")}
                        className="inline-flex h-9 items-center justify-center gap-1 rounded-lg border border-warning/25 bg-warning-bg text-[10px] font-semibold text-warning"
                      >
                        <MinusCircle size={12} />
                        Push
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCashoutBetId(bet.id);
                          setCashoutAmount("");
                        }}
                        className="inline-flex h-9 items-center justify-center gap-1 rounded-lg border border-accent/25 bg-accent-bg text-[10px] font-semibold text-accent"
                      >
                        <CircleDollarSign size={12} />
                        Cashed
                      </button>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {editingBet ? (
        <div className="fixed inset-0 z-[80] grid place-items-center bg-[var(--overlay)] p-4">
          <div className="premium-panel w-full max-w-sm rounded-2xl p-5">
            <div className="flex items-center gap-2">
              <Pencil className="size-4 text-accent" />
              <h3 className="text-sm font-semibold">Edit tracked position</h3>
            </div>
            <p className="mt-2 text-[11px] leading-5 text-muted">
              Correct what you actually entered. The original model probability
              stays frozen, while stake and your real entry odds update the
              tracker math.
            </p>

            <label className="mt-4 block">
              <span className="mb-1.5 block text-[10px] font-medium text-muted">
                Stake
              </span>
              <div className="control-surface flex h-11 items-center rounded-xl px-3">
                <span className="text-xs text-muted">$</span>
                <input
                  autoFocus
                  value={editStake}
                  onChange={(event) => setEditStake(event.target.value)}
                  inputMode="decimal"
                  className="w-full bg-transparent pl-1 text-sm outline-none"
                />
              </div>
            </label>

            {editingBet.isParlay ? (
              <label className="mt-3 block">
                <span className="mb-1.5 block text-[10px] font-medium text-muted">
                  To win
                </span>
                <div className="control-surface flex h-11 items-center rounded-xl px-3">
                  <span className="text-xs text-muted">$</span>
                  <input
                    value={editToWin}
                    onChange={(event) => setEditToWin(event.target.value)}
                    inputMode="decimal"
                    className="w-full bg-transparent pl-1 text-sm outline-none"
                  />
                </div>
                <span className="mt-1.5 block text-[9px] leading-4 text-faint">
                  Changing this updates the parlay&apos;s implied entry odds.
                </span>
              </label>
            ) : (
              <label className="mt-3 block">
                <span className="mb-1.5 block text-[10px] font-medium text-muted">
                  Entry price / implied odds
                </span>
                <div className="control-surface flex h-11 items-center rounded-xl px-3">
                  <input
                    value={editEntryPrice}
                    onChange={(event) => setEditEntryPrice(event.target.value)}
                    inputMode="decimal"
                    className="w-full bg-transparent text-sm outline-none"
                    placeholder="54"
                  />
                  <span className="text-xs text-muted">%</span>
                </div>
                <span className="mt-1.5 block text-[9px] leading-4 text-faint">
                  Enter 54 for a 54¢ Kalshi entry price.
                </span>
              </label>
            )}

            <div className="mt-4 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={closeEditBet}
                className="h-10 rounded-xl border bg-surface text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmEditBet}
                className="primary-action h-10 rounded-xl text-xs font-semibold"
              >
                Save changes
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {cashoutBetId ? (
        <div className="fixed inset-0 z-[80] grid place-items-center bg-[var(--overlay)] p-4">
          <div className="premium-panel w-full max-w-sm rounded-2xl p-5">
            <div className="flex items-center gap-2">
              <CircleDollarSign className="size-4 text-accent" />
              <h3 className="text-sm font-semibold">Cashout amount</h3>
            </div>
            <p className="mt-2 text-[11px] leading-5 text-muted">
              Enter the total amount returned to you when you cashed out. Huddlemark
              will use it to calculate realized P/L.
            </p>
            <label className="mt-4 block">
              <span className="mb-1.5 block text-[10px] font-medium text-muted">
                Amount returned
              </span>
              <div className="control-surface flex h-11 items-center rounded-xl px-3">
                <span className="text-xs text-muted">$</span>
                <input
                  autoFocus
                  value={cashoutAmount}
                  onChange={(event) => setCashoutAmount(event.target.value)}
                  inputMode="decimal"
                  className="w-full bg-transparent pl-1 text-sm outline-none"
                />
              </div>
            </label>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setCashoutBetId(null);
                  setCashoutAmount("");
                }}
                className="h-10 rounded-xl border bg-surface text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmCashout}
                className="primary-action h-10 rounded-xl text-xs font-semibold"
              >
                Save cashout
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {actualProfitBetId ? (
        <div className="fixed inset-0 z-[80] grid place-items-center bg-[var(--overlay)] p-4">
          <div className="premium-panel w-full max-w-sm rounded-2xl p-5">
            <div className="flex items-center gap-2">
              <CircleDollarSign className="size-4 text-accent" />
              <h3 className="text-sm font-semibold">Actual bet P/L</h3>
            </div>
            <p className="mt-2 text-[11px] leading-5 text-muted">
              Enter the exact profit or loss shown by the sportsbook. This
              works for straights, parlays, pushes, and cashouts. The automatic
              result stays saved so you can reset this correction later.
            </p>
            <label className="mt-4 block">
              <span className="mb-1.5 block text-[10px] font-medium text-muted">
                Actual P/L
              </span>
              <div className="control-surface flex h-11 items-center rounded-xl px-3">
                <span className="text-xs text-muted">$</span>
                <input
                  autoFocus
                  value={actualProfitAmount}
                  onChange={(event) => setActualProfitAmount(event.target.value)}
                  inputMode="decimal"
                  className="w-full bg-transparent pl-1 text-sm outline-none"
                  placeholder="12.50 or -10"
                />
              </div>
            </label>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setActualProfitBetId(null);
                  setActualProfitAmount("");
                }}
                className="h-10 rounded-xl border bg-surface text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmActualProfit}
                className="primary-action h-10 rounded-xl text-xs font-semibold"
              >
                Save actual P/L
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
