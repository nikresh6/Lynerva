"use client";

import { useDeferredValue, useEffect, useMemo, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { RefreshCw, Search, SlidersHorizontal, Star, X } from "lucide-react";
import { getNflTeam } from "@/lib/nfl/teams";
import {
  marketFamilyLabel,
  parseMarketSearchQuery,
} from "@/lib/markets/search";
import type {
  MarketFamily,
  MarketFilters,
} from "@/lib/markets/types";
import { MarketTable } from "./market-table";
import { useBoardMarkets, useResultsStars } from "./market-data-provider";
import { teamLogo } from "./subject-visual";
import { relativeTime } from "@/lib/utils";

const DEFAULT_FILTERS: MarketFilters = {
  query: "",
  platform: "all",
  status: "all",
  family: "all",
  side: "all",
  minPriceBps: null,
  maxPriceBps: null,
  minModelBps: null,
  minEdgeBps: null,
  minLiquidityCents: null,
  minHitRateBps: null,
  sort: "best",
};

function Select({
  value,
  onChange,
  children,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  children: React.ReactNode;
  label: string;
}) {
  return (
    <label className="relative min-w-0 flex-1 sm:flex-none">
      <span className="sr-only">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-10 w-full appearance-none rounded-lg border bg-surface py-1 pl-3 pr-8 text-xs text-foreground outline-none transition-colors hover:border-border-strong focus:border-accent sm:w-auto"
      >
        {children}
      </select>
      <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[9px] text-muted">
        ▾
      </span>
    </label>
  );
}

function FeedStatus({ data }: { data: ReturnType<typeof useBoardMarkets> }) {
  const {
    providers,
    refreshing,
    error,
    ratedCount,
    displayedCount,
    fetchedAt,
    stale,
  } = data;

  return (
    <div className="scrollbar-subtle -mx-1 mb-4 flex flex-nowrap items-center gap-2 overflow-x-auto px-1 pb-1 text-[10px] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0">
      {providers.map((provider) => {
        const offline = Boolean(provider.error);
        return (
          <span
            key={provider.provider}
            className="feed-pill"
          >
            <span
              className={
                offline
                  ? "size-1.5 rounded-full bg-negative"
                  : provider.count > 0
                    ? "size-1.5 rounded-full bg-positive"
                    : "size-1.5 rounded-full bg-warning"
              }
            />
            <span className="font-semibold capitalize text-foreground">{provider.provider}</span>
            <span className="text-faint">
              {offline ? "feed offline" : `${provider.count} markets`}
            </span>
          </span>
        );
      })}
      <span className="feed-pill text-muted">
        <span className={refreshing ? "refresh-dot is-refreshing" : "refresh-dot"} />
        {refreshing
          ? "Checking saved research"
          : `${ratedCount} markets rated · ${displayedCount} ranked picks`}
      </span>
      <span className="feed-pill text-muted">
        Observation {data.snapshot?.asOf ? relativeTime(data.snapshot.asOf) : fetchedAt && !data.snapshot ? relativeTime(fetchedAt) : "unavailable"}
      </span>
      {stale ? (
        <span className="feed-pill border-warning/30 bg-warning-bg text-warning">
          Saved research observation · not current market quotes
        </span>
      ) : null}
      {error ? (
        <span className="feed-pill border-warning/30 bg-warning-bg text-warning">
          {error}
        </span>
      ) : null}
    </div>
  );
}

function MarketSyncState({
  hasResultsShortlist,
  refreshing,
  loading,
  onRetry,
}: {
  hasResultsShortlist: boolean;
  refreshing: boolean;
  loading: boolean;
  onRetry: () => void;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-w-0 flex-col gap-4 rounded-2xl border bg-surface p-5 sm:flex-row sm:items-center sm:justify-between sm:gap-6 sm:p-6"
    >
      <div className="flex min-w-0 items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-background text-muted">
          <RefreshCw className={loading||refreshing?"size-4 animate-spin":"size-4"} aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-foreground">
            {loading||refreshing?"Checking saved research":"Research temporarily unavailable"}
          </p>
          <p className="mt-1 max-w-xl text-xs leading-5 text-muted">
            {loading||refreshing?"Reading the saved snapshot, not starting a new model run.":hasResultsShortlist?"A saved shortlist exists, but the board could not be read.":"The latest saved board could not be read. Historical results are still available."}
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={onRetry}
        disabled={refreshing}
        className="inline-flex h-9 w-full shrink-0 items-center justify-center gap-2 rounded-lg border bg-background px-3 text-xs font-semibold text-foreground transition-colors hover:bg-surface-raised disabled:cursor-wait disabled:opacity-50 sm:w-auto"
      >
        <RefreshCw className={refreshing ? "size-3.5 animate-spin" : "size-3.5"} aria-hidden="true" />
        {refreshing ? "Checking…" : "Retry saved data"}
      </button>
    </div>
  );
}

function normalizePlayerName(value: string) {
  return value
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/\b(jr|sr|ii|iii|iv)\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function normalizeGameKey(value: string | null) {
  if (!value) return null;
  const teams = value
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter(Boolean)
    .map((team) => (team === "WSH" ? "WAS" : team === "LA" ? "LAR" : team === "JAC" ? "JAX" : team));
  if (teams.length !== 2) return null;
  return teams.toSorted().join("-");
}

function LoadingTable() {
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {[0, 1, 2].map((value) => (
        <div key={value} className="rounded-2xl border bg-surface p-4">
          <div className="flex items-start gap-3">
            <div className="size-12 animate-pulse rounded-xl bg-border" />
            <div className="flex-1 space-y-2">
              <div className="h-3 w-20 animate-pulse rounded bg-border" />
              <div className="h-4 w-4/5 animate-pulse rounded bg-border" />
              <div className="h-3 w-1/2 animate-pulse rounded bg-border" />
            </div>
            <div className="size-14 animate-pulse rounded-full bg-border" />
          </div>
          <div className="mt-4 h-16 animate-pulse rounded-xl bg-background" />
        </div>
      ))}
    </div>
  );
}

export function MarketExplorer({
  forceStatus,
  emptyMessage,
}: {
  forceStatus?: "live" | "pregame";
  emptyMessage?: string;
  topOnly?: boolean;
}) {
  const searchParams = useSearchParams();
  const initialGame = normalizeGameKey(searchParams.get("game"));
  const initialTeam = getNflTeam(searchParams.get("team") ?? "");
  const initialQuery =
    initialGame?.replace("-", " vs ") ??
    initialTeam?.fullName ??
    searchParams.get("q")?.trim() ??
    "";
  const [filters, setFilters] = useState<MarketFilters>({
    ...DEFAULT_FILTERS,
    query: initialQuery,
    status: forceStatus ?? "all",
  });
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [resultsOnly, setResultsOnly] = useState(false);
  const { keys: resultsStarKeys, unavailable: starsUnavailable } = useResultsStars(!forceStatus);

  const [urlGame, setUrlGame] = useState<string | null>(initialGame);
  const [teamRosterNames, setTeamRosterNames] = useState<Set<string> | null>(
    null,
  );
  const [teamRosterLoading, setTeamRosterLoading] = useState(false);
  const deferredQuery = useDeferredValue(filters.query);

  const searchIntent = useMemo(
    () => parseMarketSearchQuery(deferredQuery),
    [deferredQuery],
  );
  const resolvedTeam =
    searchIntent.teams.length === 1 ? searchIntent.teams[0]! : null;
  const inferredGame = useMemo(() => {
    if (searchIntent.teams.length < 2) return null;
    return searchIntent.teams
      .slice(0, 2)
      .map((team) => team.code)
      .toSorted()
      .join("-");
  }, [searchIntent.teams]);
  const activeGame = urlGame ?? inferredGame;
  const searchMoneylineOnly =
    searchIntent.families.length === 1 &&
    searchIntent.families[0] === "moneyline";
  const needsTeamRoster =
    Boolean(resolvedTeam) &&
    !activeGame &&
    filters.family !== "moneyline" &&
    !searchMoneylineOnly;
  const resolvedTeamCode = resolvedTeam?.code ?? null;
  const activeRosterNames = needsTeamRoster ? teamRosterNames : null;
  const activeRosterLoading = needsTeamRoster ? teamRosterLoading : false;

  useEffect(() => {
    if (!resolvedTeamCode || activeGame || !needsTeamRoster) return;

    const controller = new AbortController();
    const deadline=window.setTimeout(()=>{controller.abort();setTeamRosterNames(new Set());setTeamRosterLoading(false);},5000);
    Promise.resolve()
      .then(() => {
        if (!controller.signal.aborted) setTeamRosterLoading(true);
        return fetch(
          `/api/team-roster?team=${encodeURIComponent(resolvedTeamCode)}`,
          { signal: controller.signal },
        );
      })
      .then((response) => (response.ok ? response.json() : Promise.reject()))
      .then(
        (payload: {
          players: Array<{ fullName: string; footballName: string | null }>;
        }) => {
          const names = new Set<string>();
          for (const player of payload.players ?? []) {
            names.add(normalizePlayerName(player.fullName));
            if (player.footballName) {
              names.add(normalizePlayerName(player.footballName));
            }
          }
          setTeamRosterNames(names);
        },
      )
      .catch(() => {
        if (!controller.signal.aborted) setTeamRosterNames(new Set());
      })
      .finally(() => {
        window.clearTimeout(deadline);
        if (!controller.signal.aborted) setTeamRosterLoading(false);
      });

    return () => {window.clearTimeout(deadline);controller.abort();};
  }, [activeGame, needsTeamRoster, resolvedTeamCode]);

  const boardQuery = useMemo(() => {
    const params = new URLSearchParams({
      q: urlGame ? "" : deferredQuery, platform: filters.platform, status: forceStatus ?? filters.status,
      type: filters.family, side: filters.side, sort: filters.sort,
      ...(forceStatus === "live" ? { live: "1" } : {}),
      ...(activeGame ? { game: activeGame } : {}),
      ...(resultsOnly ? { results: "1", stars: JSON.stringify([...resultsStarKeys]) } : {}),
      ...(activeRosterNames ? { roster: JSON.stringify([...activeRosterNames]) } : {}),
    });
    const values = { priceMin: filters.minPriceBps, priceMax: filters.maxPriceBps,
      modelMin: filters.minModelBps, edgeMin: filters.minEdgeBps,
      liquidityMin: filters.minLiquidityCents, hitRateMin: filters.minHitRateBps };
    for (const [key, value] of Object.entries(values)) if (value !== null) params.set(key, String(value / 100));
    return params.toString();
  }, [activeGame, activeRosterNames, deferredQuery, filters, forceStatus, resultsOnly, resultsStarKeys, urlGame]);
  const board = useBoardMarkets(boardQuery, forceStatus === "live", !activeRosterLoading);
  const { opportunities, loading, refreshing, error, refresh } = board;
  const visible = opportunities;

  const activeAdvanced = [
    filters.minModelBps,
    filters.minEdgeBps,
    filters.minLiquidityCents,
    filters.minHitRateBps,
  ].filter((value) => value !== null).length;

  const update = <K extends keyof MarketFilters,>(
    key: K,
    value: MarketFilters[K],
  ) => {
    if (key === "query") setUrlGame(null);
    setFilters((current) => ({ ...current, [key]: value }));
  };

  const clearSearchContext = () => {
    setUrlGame(null);
    setTeamRosterNames(null);
    setFilters((current) => ({ ...current, query: "" }));
    window.history.replaceState({}, "", window.location.pathname);
  };

  return (
    <>
      <div className="filter-dock hm-panel mb-4 !p-3">
        <div className="grid grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap">
          <label className="relative col-span-2 min-w-0 sm:col-span-1 sm:min-w-[220px] sm:flex-1">
            <Search
              size={15}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint"
            />
            <input
              value={filters.query}
              onChange={(event) => update("query", event.target.value)}
              placeholder='Try "Chase fantasy points", "Mahomes pass yds", or "Chase over 80"…'
              className="h-10 w-full rounded-lg border bg-surface pl-9 pr-3 text-xs outline-none placeholder:text-faint focus:border-accent"
            />
          </label>

          {!forceStatus ? (
            <Select
              value={filters.status}
              onChange={(value) =>
                update("status", value as MarketFilters["status"])
              }
              label="Status"
            >
              <option value="all">All status</option>
              <option value="pregame">Pregame</option>
              <option value="live">Live</option>
            </Select>
          ) : null}

          <Select
            value={filters.family}
            onChange={(value) =>
              update("family", value as "all" | MarketFamily)
            }
            label="Market type"
          >
            <option value="all">All markets</option>
            <option value="fantasy_points">Fantasy points (PPR)</option>
            <option value="passing_yards">Passing yards</option>
            <option value="passing_touchdowns">Passing TDs</option>
            <option value="rushing_yards">Rushing yards</option>
            <option value="receiving_yards">Receiving yards</option>
            <option value="receptions">Receptions</option>
            <option value="touchdowns">Anytime TDs</option>
          </Select>

          <button
            type="button"
            onClick={() => setAdvancedOpen((value) => !value)}
            className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-lg border bg-surface px-3 text-xs transition-colors hover:border-border-strong hover:bg-surface-raised sm:w-auto"
          >
            <SlidersHorizontal size={13} />
            More
            {activeAdvanced ? (
              <span className="rounded-full bg-foreground px-1.5 text-[9px] text-background">
                {activeAdvanced}
              </span>
            ) : null}
          </button>
        </div>

        {activeGame || resolvedTeam ? (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t pt-2">
            <div className="flex min-w-0 items-center gap-2">
              {activeGame ? (
                <>
                  {activeGame.split("-").map((team) => (
                    <span
                      key={team}
                      className="grid size-7 place-items-center rounded-lg border bg-surface p-1"
                    >
                      <Image
                        unoptimized
                        src={teamLogo(team)}
                        alt=""
                        width={28}
                        height={28}
                        className="size-full object-contain"
                      />
                    </span>
                  ))}
                  <span className="text-[11px] font-medium">
                    Best bets for {activeGame.replace("-", " vs ")}
                  </span>
                </>
              ) : resolvedTeam ? (
                <>
                  <span className="grid size-7 place-items-center rounded-lg border bg-surface p-1">
                    <Image
                      unoptimized
                      src={teamLogo(resolvedTeam.code)}
                      alt=""
                      width={28}
                      height={28}
                      className="size-full object-contain"
                    />
                  </span>
                  <span className="text-[11px] font-medium">
                    {activeRosterLoading
                      ? `Loading ${resolvedTeam.name} players…`
                      : searchMoneylineOnly || filters.family === "moneyline"
                        ? `${resolvedTeam.fullName} moneyline`
                        : searchIntent.families.length === 1
                          ? `${resolvedTeam.fullName} ${marketFamilyLabel(searchIntent.families[0]!)}`
                          : `${resolvedTeam.fullName} markets`}
                  </span>
                </>
              ) : null}
            </div>
            <button
              type="button"
              onClick={clearSearchContext}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10px] text-muted hover:bg-surface hover:text-foreground"
            >
              <X size={11} />
              Clear
            </button>
          </div>
        ) : null}

        {advancedOpen ? (
          <div className="mt-2 grid grid-cols-2 gap-2 border-t pt-2 sm:grid-cols-4">
            {[
              ["minModelBps", "Min model chance %"],
              ["minEdgeBps", "Min advantage %"],
              ["minLiquidityCents", "Min market activity $"],
              ["minHitRateBps", "Min hit rate %"],
            ].map(([key, label]) => {
              const typedKey = key as
                | "minModelBps"
                | "minEdgeBps"
                | "minLiquidityCents"
                | "minHitRateBps";
              const current = filters[typedKey];
              return (
                <label key={key} className="text-[10px] text-muted">
                  {label}
                  <input
                    type="number"
                    value={current === null ? "" : current / 100}
                    onChange={(event) => {
                      const value = Number(event.target.value);
                      update(
                        typedKey,
                        event.target.value === "" || !Number.isFinite(value)
                          ? null
                          : Math.round(value * 100),
                      );
                    }}
                    className="mt-1 h-9 w-full rounded-lg border bg-surface px-2.5 text-xs text-foreground outline-none focus:border-accent"
                  />
                </label>
              );
            })}
            <button
              type="button"
              onClick={() =>
                setFilters({
                  ...DEFAULT_FILTERS,
                  status: forceStatus ?? "all",
                })
              }
              className="ml-auto inline-flex items-center gap-1 text-[11px] text-muted hover:text-foreground sm:col-span-4"
            >
              <X size={12} /> Clear filters
            </button>
          </div>
        ) : null}
      </div>

      <FeedStatus data={board} />
      {!board.stale && !forceStatus && starsUnavailable ? <p className="mb-3 text-xs text-warning">Results watchlist refresh delayed. Any remaining stars are from the last successful refresh.</p> : null}
      {!board.stale && !forceStatus ? (
        <div className="mb-4 flex min-w-0 flex-col gap-3 rounded-xl border bg-surface/70 p-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-amber-500/10 text-amber-500">
              <Star className="size-4 fill-current" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="text-xs font-semibold leading-5 text-foreground">
                Results watchlist
                <span className="ml-1.5 font-normal text-muted">
                  · {resultsStarKeys.size} projected
                </span>
              </p>
              <p className="text-[11px] leading-4 text-muted">
                {starsUnavailable ? "Waiting for a verified shortlist refresh." : resultsStarKeys.size ? "Starred picks may change before kickoff." : "No verified Results selections available yet."}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setResultsOnly((current) => !current);
              setFilters({ ...DEFAULT_FILTERS, status: "all" });
              setUrlGame(null);
              setAdvancedOpen(false);
              window.history.replaceState({}, "", window.location.pathname);
            }}
            disabled={!resultsOnly && resultsStarKeys.size === 0}
            aria-pressed={resultsOnly}
            className={
              resultsOnly
                ? "inline-flex h-9 w-full shrink-0 items-center justify-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 text-xs font-semibold text-foreground transition-colors hover:bg-amber-500/15 sm:w-auto"
                : "inline-flex h-9 w-full shrink-0 items-center justify-center gap-2 rounded-lg border bg-background px-3 text-xs font-semibold text-foreground transition-colors hover:border-border-strong hover:bg-surface-raised sm:w-auto"
            }
          >
            {resultsOnly ? "Back to top picks" : "View Results candidates"}
            <span className="rounded-md bg-surface-raised px-1.5 py-0.5 text-[10px] tabular-nums">
              {resultsStarKeys.size}
            </span>
          </button>
        </div>
      ) : null}

      {board.stale && board.snapshot && !loading ? (
        <section className="space-y-3">
          <div className="border-y py-3 flex flex-wrap items-center justify-between gap-3"><div><p className="font-semibold text-sm">Archived forecasts</p><p className="mt-1 text-xs text-muted">{board.snapshot.asOf?"Captured "+new Date(board.snapshot.asOf).toLocaleString()+". ":"No saved capture. "}Collection delayed. These are historical observations, not active market prices or ratings.</p></div><button type="button" className="hm-button" onClick={()=>void refresh()} disabled={refreshing}>Check saved data</button></div>
          {visible.length?<div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{visible.map(m=><details key={m.platformMarketId+":"+(m.platformOutcomeId??"")+":"+(m.recommendedSide??"")} className="rounded-xl border bg-surface p-4"><summary className="flex cursor-pointer list-none items-center gap-3"><div className="min-w-0 flex-1"><p className="text-xs text-muted">{m.canonical?.matchup??"Matchup unknown"}</p><p className="mt-1 font-semibold text-sm">{m.marketTitle}</p><p className="mt-1 text-xs text-muted">Archived · {m.recommendedSide?.toUpperCase()??"Unknown side"}</p></div><div className="shrink-0 text-right"><p className="text-xl font-semibold tabular">{m.lynervaScore??"N/A"}</p><p className="text-[10px] text-muted">Saved score</p></div></summary><div className="mt-3 grid grid-cols-2 gap-3 border-t pt-3 text-xs"><div><p className="text-muted">Model estimate</p><p className="mt-1 font-semibold">{m.recommendedProbabilityBps==null?"N/A":(m.recommendedProbabilityBps/100).toFixed(1)+"%"}</p></div><div><p className="text-muted">Historical price</p><p className="mt-1 font-semibold">{m.executablePriceBps==null?"N/A":(m.executablePriceBps/100).toFixed(1)+"¢"}</p></div><div><p className="text-muted">Projection sources</p><p className="mt-1 font-semibold">{m.model.components?.projectionSourceCount??"Unavailable"}</p></div><div><p className="text-muted">Historical sample</p><p className="mt-1 font-semibold">{m.model.evidence.sampleSize??"Unavailable"}</p></div></div><p className="mt-3 text-xs text-muted">Archived observation only. Current price and rating unavailable.</p></details>)}</div>:<div className="py-5 text-sm text-muted">No archived observations match these filters. <Link href="/results" prefetch={false} className="text-accent font-semibold">View historical results</Link></div>}
        </section>
      ) : opportunities.length === 0 &&
      (loading || refreshing || Boolean(error)) ? (
        <MarketSyncState
          hasResultsShortlist={resultsStarKeys.size > 0}
          refreshing={refreshing}
          loading={loading}
          onRetry={() => void refresh()}
        />
      ) : activeRosterLoading ? (
        <LoadingTable />
      ) : (
        <MarketTable
          markets={visible}
          resultsStarKeys={resultsStarKeys}
          resultsOnly={resultsOnly}
          emptyMessage={
            filters.query.trim()
              ? `No markets match “${filters.query.trim()}”. Try a team, player, stat, or simpler shorthand.`
              : filters.family === "moneyline"
                ? "No current NFL moneylines match these filters."
                : emptyMessage
          }
        />
      )}
      {board.hasMore && !resultsOnly ? <div className="mt-5 flex justify-center"><button type="button" disabled={refreshing} onClick={board.loadMore} className="h-11 rounded-xl border bg-surface px-5 text-xs font-semibold disabled:opacity-50">Load 12 more</button></div> : null}
    </>
  );
}
