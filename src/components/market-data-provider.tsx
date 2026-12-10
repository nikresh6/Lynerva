"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePathname } from "next/navigation";
import {BOARD_GROUPS,isSavedOnly} from "@/lib/markets/board-transport";
import type { MarketOpportunity, Platform, ScoreMovement } from "@/lib/markets/types";

export interface ProviderSummary {
  provider: Platform;
  count: number;
  fetchedAt: string;
  error: string | null;
}

interface MarketClientPayload {
  opportunities: MarketOpportunity[];
  providers: ProviderSummary[];
  ratedCount: number;
  displayedCount: number;
  fetchedAt: string;
  stale?: boolean;
}

interface MarketDataContextValue extends MarketClientPayload {
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

const MarketDataContext = createContext<MarketDataContextValue | null>(null);

const STORAGE_KEY = "lynerva-market-snapshot-v7";
// Only hydrate from a very recent browser snapshot. A 30-minute cache made
// cards appear to "randomly" jump seconds after page load when the immediate
// live refresh replaced an old score with the current market.
const STORAGE_MAX_AGE = 15 * 60_000;

function routeNeedsMarkets(pathname: string) {
  return (
    pathname.startsWith("/builder") ||
    pathname.startsWith("/tracker")
  );
}

function readStored(): MarketClientPayload | null {
  try {
    for (const key of [STORAGE_KEY, "lynerva-market-snapshot-v5", "lynerva-market-snapshot-v4"]) {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as MarketClientPayload & {
        storedAt?: number;
      };
      if (
        parsed.storedAt &&
        Date.now() - parsed.storedAt <= STORAGE_MAX_AGE &&
        Array.isArray(parsed.opportunities)
      ) {
        return parsed;
      }
    }
    return null;
  } catch {
    return null;
  }
}

function marketIdentity(market: MarketOpportunity) {
  return [
    market.platform,
    market.platformMarketId,
    market.platformOutcomeId ?? "yes",
    market.recommendedSide ?? "none",
  ].join(":");
}

function movementBetween(
  previous: MarketOpportunity,
  current: MarketOpportunity,
): ScoreMovement | null {
  if (
    previous.lynervaScore === null ||
    current.lynervaScore === null ||
    previous.lynervaScore === current.lynervaScore
  ) {
    return null;
  }

  const delta = current.lynervaScore - previous.lynervaScore;
  const priceDeltaBps =
    previous.executablePriceBps === null || current.executablePriceBps === null
      ? null
      : current.executablePriceBps - previous.executablePriceBps;
  const probabilityDeltaBps =
    previous.recommendedProbabilityBps === null ||
    current.recommendedProbabilityBps === null
      ? null
      : current.recommendedProbabilityBps -
        previous.recommendedProbabilityBps;
  const reliabilityDeltaBps =
    current.model.reliabilityBps - previous.model.reliabilityBps;
  const marketQualityDelta =
    previous.scoreBreakdown && current.scoreBreakdown
      ? current.scoreBreakdown.marketQuality -
        previous.scoreBreakdown.marketQuality
      : null;
  const projectionSourceCountDelta =
    (current.model.components?.projectionSourceCount ?? 0) -
    (previous.model.components?.projectionSourceCount ?? 0);
  const previousConsensus =
    previous.model.components?.consensusProjection ?? null;
  const currentConsensus = current.model.components?.consensusProjection ?? null;
  const consensusProjectionDelta =
    previousConsensus === null || currentConsensus === null
      ? null
      : currentConsensus - previousConsensus;

  let reason: ScoreMovement["reason"] = "mixed";
  let detail = "Several scoring inputs changed on the latest refresh.";

  if (projectionSourceCountDelta !== 0) {
    reason = "projection_sources";
    detail =
      projectionSourceCountDelta > 0
        ? `Projection coverage increased by ${projectionSourceCountDelta} source${projectionSourceCountDelta === 1 ? "" : "s"}.`
        : `Projection coverage decreased by ${Math.abs(projectionSourceCountDelta)} source${Math.abs(projectionSourceCountDelta) === 1 ? "" : "s"}.`;
  } else if (
    probabilityDeltaBps !== null &&
    Math.abs(probabilityDeltaBps) >= 75
  ) {
    reason = "model_probability";
    detail = `Huddlemark probability moved ${probabilityDeltaBps > 0 ? "+" : ""}${(
      probabilityDeltaBps / 100
    ).toFixed(1)} percentage points.`;
  } else if (priceDeltaBps !== null && Math.abs(priceDeltaBps) >= 50) {
    reason = "market_price";
    detail = `Executable market price moved ${priceDeltaBps > 0 ? "+" : ""}${(
      priceDeltaBps / 100
    ).toFixed(1)} percentage points.`;
  } else if (
    marketQualityDelta !== null &&
    Math.abs(marketQualityDelta) >= 2
  ) {
    reason = "market_quality";
    detail =
      "Bid-ask spread, liquidity, or quote freshness changed on the latest refresh.";
  }

  return {
    delta,
    previousScore: previous.lynervaScore,
    currentScore: current.lynervaScore,
    priceDeltaBps,
    probabilityDeltaBps,
    reliabilityDeltaBps,
    marketQualityDelta,
    projectionSourceCountDelta,
    consensusProjectionDelta,
    reason,
    detail,
  };
}

function stabilizePublishedScore(
  previous: MarketOpportunity,
  current: MarketOpportunity,
): MarketOpportunity {
  if (
    previous.lynervaScore === null ||
    current.lynervaScore === null ||
    previous.recommendedSide !== current.recommendedSide
  ) {
    return current;
  }

  const priceDelta =
    previous.executablePriceBps === null || current.executablePriceBps === null
      ? Number.POSITIVE_INFINITY
      : Math.abs(
          current.executablePriceBps - previous.executablePriceBps,
        );
  const probabilityDelta =
    previous.recommendedProbabilityBps === null ||
    current.recommendedProbabilityBps === null
      ? Number.POSITIVE_INFINITY
      : Math.abs(
          current.recommendedProbabilityBps -
            previous.recommendedProbabilityBps,
        );

  // The public score should not flap because a one-cent quote tick happened
  // between two 60-second refreshes. Pregame requires a 2pp price/model move
  // before publishing a new score. Live markets stay more responsive.
  const thresholdBps = current.isLive ? 100 : 200;
  const materialChange =
    priceDelta >= thresholdBps || probabilityDelta >= thresholdBps;

  if (materialChange || previous.lynervaScore === current.lynervaScore) {
    return current;
  }

  return {
    ...current,
    lynervaScore: previous.lynervaScore,
    scoreBreakdown: previous.scoreBreakdown,
  };
}

function annotateMovements(
  previous: MarketClientPayload,
  next: MarketClientPayload,
): MarketClientPayload {
  const previousByKey = new Map(
    previous.opportunities.map((market) => [marketIdentity(market), market]),
  );

  return {
    ...next,
    opportunities: next.opportunities.map((market) => {
      const earlier = previousByKey.get(marketIdentity(market));
      const stabilized = earlier
        ? stabilizePublishedScore(earlier, market)
        : market;
      return {
        ...stabilized,
        scoreMovement: earlier
          ? movementBetween(earlier, stabilized)
          : null,
      };
    }),
  };
}

function writeStored(payload: MarketClientPayload) {
  // Serializing several thousand markets is useful for instant navigation, but
  // doing it synchronously right after a network response can block the main
  // thread on mobile. Let React paint first, then persist the same snapshot.
  window.setTimeout(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ ...payload, storedAt: Date.now() }),
      );
    } catch {
      // Storage is only an acceleration layer.
    }
  }, 0);
}

export function MarketDataProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [data, setData] = useState<MarketClientPayload>({
    opportunities: [],
    providers: [],
    ratedCount: 0,
    displayedCount: 0,
    fetchedAt: "",
  });
  const latestDataRef = useRef<MarketClientPayload>({
    opportunities: [],
    providers: [],
    ratedCount: 0,
    displayedCount: 0,
    fetchedAt: "",
  });
  const [loading, setLoading] = useState(() => routeNeedsMarkets(pathname));
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inflight = useRef<Promise<void> | null>(null);
  const lastSuccessfulRefreshAt = useRef(0);
  const lastEtagRef = useRef<string | null>(null);
  const retryAttempts = useRef(0);
  const retryTimer = useRef<number | null>(null);

  const resetRetries = () => {
    retryAttempts.current = 0;
    if (retryTimer.current !== null) {
      window.clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
  };

  // A sleeping Railway worker can return an empty warm-up response for longer
  // than the old 20-retry cap. Retry with bounded backoff until a genuine
  // market payload arrives, without spawning overlapping polling loops.
  const scheduleRetry = () => {
    if (retryTimer.current !== null || retryAttempts.current >= 4) return;
    const delayMs = Math.min(300_000, 60_000 * 2 ** retryAttempts.current);
    retryAttempts.current += 1;
    retryTimer.current = window.setTimeout(() => {
      retryTimer.current = null;
      if (document.visibilityState === "visible" && routeNeedsMarkets(window.location.pathname)) void refresh();
    }, delayMs);
  };

  const refresh = async () => {
    if (inflight.current) return inflight.current;

    const request = (async () => {
      setRefreshing(true);
      try {
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 5000);
        let response: Response;
        try {
          const headers: Record<string, string> = { Accept: "application/json" };
          if (lastEtagRef.current) {
            headers["If-None-Match"] = lastEtagRef.current;
          }
          response = await fetch(
            pathname.startsWith("/live") ? "/api/markets?full=1&live=1" : "/api/markets?full=1",
            {
              cache: "no-store",
              headers,
              signal: controller.signal,
            },
          );
        } finally {
          window.clearTimeout(timeout);
        }

        if (response.status === 304) {
          if (latestDataRef.current.opportunities.length === 0) {
            setError("Market feed is still warming. Retrying.");
            scheduleRetry();
          } else {
            lastSuccessfulRefreshAt.current = Date.now();
            setError(null);
            resetRetries();
          }
          return;
        }
        if (!response.ok) {
          throw new Error(`Market feed returned ${response.status}`);
        }
        lastEtagRef.current = response.headers.get("etag");
        const payload = (await response.json()) as MarketClientPayload;

        // The server can intentionally return a zero/zero transient snapshot
        // while a cold model build continues in-process. Never treat that as a
        // successful market refresh or replace a verified board with it.
        if (
          payload.opportunities.length === 0 &&
          payload.providers.length === 0
        ) {
          setError("Market model is warming. Retrying automatically.");
          scheduleRetry();
          return;
        }

        resetRetries();
        const annotated = annotateMovements(latestDataRef.current, payload);
        latestDataRef.current = annotated;
        setData(annotated);
        writeStored(annotated);
        lastSuccessfulRefreshAt.current = Date.now();
        setError(null);
      } catch (caught) {
        setData((current) => {
          if (current.opportunities.length > 0) return current;
          const stored = readStored();
          if (stored) latestDataRef.current = stored;
          return stored ?? current;
        });
        setError(
          caught instanceof DOMException && caught.name === "AbortError"
            ? "Live refresh delayed. Showing the last verified snapshot while Huddlemark retries."
            : caught instanceof Error
              ? caught.message
              : "Market feed unavailable",
        );
        scheduleRetry();
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    })();

    inflight.current = request;
    await request.finally(() => {
      inflight.current = null;
    });
  };

  useEffect(() => {
    if (!routeNeedsMarkets(pathname)) {
      return;
    }

    const intervalMs = 300_000;
    const elapsed = Date.now() - lastSuccessfulRefreshAt.current;

    // Paint the last verified snapshot immediately so navigation never shows
    // an empty board while the server refreshes projections in the background.
    // Fresh data still replaces it as soon as the request completes.
    if (lastSuccessfulRefreshAt.current === 0) {
      const stored = readStored();
      if (stored) {
        latestDataRef.current = stored;
        setData(stored);
        setLoading(false);
      }
    }

    if (lastSuccessfulRefreshAt.current === 0 || elapsed >= intervalMs) {
      void refresh();
    } else {
      setLoading(false);
    }

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && retryTimer.current === null) void refresh();
    }, intervalMs);

    const onVisibility = () => {
      if (
        document.visibilityState === "visible" &&
        Date.now() - lastSuccessfulRefreshAt.current >= intervalMs
      ) {
        void refresh();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      if (retryTimer.current !== null) {
        window.clearTimeout(retryTimer.current);
        retryTimer.current = null;
      }
    };
  }, [pathname]);

  const value = useMemo(
    () => ({
      ...data,
      loading,
      refreshing,
      error,
      refresh,
    }),
    [data, error, loading, refreshing],
  );

  return (
    <MarketDataContext.Provider value={value}>
      {children}
    </MarketDataContext.Provider>
  );
}

export function useMarketData() {
  const value = useContext(MarketDataContext);
  if (!value) {
    throw new Error("useMarketData must be used inside MarketDataProvider");
  }
  return value;
}

interface BoardPayload extends MarketClientPayload {
  totalGroups?: number;
}
const boardCache = new Map<string, BoardPayload>();
const boardEtags = new Map<string, string>();
const blankBoard: BoardPayload = { opportunities: [], providers: [], ratedCount: 0, displayedCount: 0, fetchedAt: "", totalGroups: 0 };

export function useBoardMarkets(query: string, live = false, enabled = true) {
  const [page, setPage] = useState({ query, limit: BOARD_GROUPS });
  const limit = page.query === query ? page.limit : BOARD_GROUPS;
  const key = query + "&limit=" + limit;
  const [snapshot, setSnapshot] = useState<{ key: string; data: BoardPayload } | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const [retry, setRetry] = useState(0);
  const refresh = useCallback(async () => { setRetry(value => value + 1); }, []);
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let failures = 0;
    let nextAttempt = 0;
    const load = async () => {
      if (disposed || requestRef.current || document.visibilityState !== "visible" || Date.now() < nextAttempt) return;
      const controller = new AbortController();
      requestRef.current = controller;
      setPending(true);
      const timeout = window.setTimeout(() => controller.abort(), 5000);
      try {
        const etag = boardEtags.get(key);
        const response = await fetch("/api/markets?board=1&" + key, { signal: controller.signal,
          headers: etag && boardCache.has(key) ? { "If-None-Match": etag } : {} });
        if (response.status === 304 && boardCache.has(key)) {
          failures = 0;
          if (!disposed) { setSnapshot({ key, data: boardCache.get(key)! }); setFailure(null); }
          return;
        }
        if (!response.ok) throw new Error("Market refresh failed");
        const next = await response.json() as BoardPayload;
        if (!next.providers.length && !next.opportunities.length) throw new Error("Market feed is warming. Retrying.");
        if (disposed) return;
        failures = 0;
        const nextEtag = response.headers.get("etag");
        if (nextEtag) boardEtags.set(key, nextEtag); else boardEtags.delete(key);
        setSnapshot(() => {
          const data = next; // Preserve the actual published score, not an older client-side score.
          boardCache.set(key, data);
          while (boardCache.size > 12) {
            const first = boardCache.keys().next().value;
            if (first === undefined) break;
            boardCache.delete(first);
            boardEtags.delete(first);
          }
          return { key, data };
        });
        setFailure(null);
      } catch {
        if (!disposed) {
          failures += 1;
          nextAttempt = Date.now() + Math.min(600_000, 60_000 * 2 ** Math.min(failures - 1, 4));
          setFailure({ key, message: "Market refresh delayed. Retrying automatically." });
        }
      } finally {
        window.clearTimeout(timeout);
        if (requestRef.current === controller) requestRef.current = null;
        if (!disposed) setPending(false);
      }
    };
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, live ? 60_000 : 300_000);
    const onVisible = () => { if (document.visibilityState === "visible" && !boardCache.has(key)) void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      disposed = true;
      requestRef.current?.abort();
      requestRef.current = null;
      window.clearInterval(timer);
    };
  }, [key, live, enabled, retry]);
  const previousKey = snapshot?.key;
  const sameScope = previousKey?.startsWith(query + "&limit=");
  const data = snapshot?.key === key ? snapshot.data : boardCache.get(key) ?? (sameScope ? snapshot!.data : blankBoard);
  const error = failure?.key === key ? failure.message : null;
  return {
    ...data, stale: Boolean(data.fetchedAt)&&isSavedOnly(data.fetchedAt,Date.now(),Boolean(data.stale||error)),
    loading: enabled && !data.fetchedAt && !error,
    refreshing: enabled && pending, error, refresh,
    hasMore: (data.totalGroups ?? 0) > limit && limit < 300,
    loadMore: () => setPage({ query, limit: Math.min(limit + BOARD_GROUPS, 300) }),
  };
}

type ResultsStar = { key: string; lockAt: string };
type VerifiedStars = { at: number; items: ResultsStar[]; stale: boolean };
let verifiedStars: VerifiedStars | null = null;
let starsRequest: Promise<VerifiedStars> | null = null;
const STAR_RETENTION_MS = 15 * 60_000;

function activeStarKeys(snapshot: VerifiedStars | null) {
  const now = Date.now();
  if (!snapshot || now - snapshot.at > STAR_RETENTION_MS) return new Set<string>();
  return new Set(snapshot.items.filter(item => Date.parse(item.lockAt) > now).map(item => item.key));
}

async function fetchVerifiedStars() {
  if (starsRequest) return starsRequest;
  starsRequest = (async () => {
    const response = await fetch("/api/results/slated", { signal: AbortSignal.timeout(12_000) });
    if (!response.ok) throw new Error("Results unavailable");
    const body = await response.json() as { starred?: ResultsStar[]; stale?: boolean };
    if (!Array.isArray(body.starred) || body.starred.some(item =>
      typeof item.key !== "string" || !Number.isFinite(Date.parse(item.lockAt)))) {
      throw new Error("Invalid shortlist");
    }
    verifiedStars = { at: Date.now(), items: body.starred, stale: Boolean(body.stale) };
    return verifiedStars;
  })().finally(() => { starsRequest = null; });
  return starsRequest;
}

export function useResultsStars(enabled = true) {
  const [keys, setKeys] = useState<Set<string>>(() => activeStarKeys(verifiedStars));
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let loading = false;
    let nextAttempt = 0;
    const update = () => {
      const next = activeStarKeys(verifiedStars);
      setKeys(previous => previous.size === next.size && [...next].every(key => previous.has(key)) ? previous : next);
    };
    const load = async () => {
      if (disposed || loading || document.visibilityState !== "visible" || Date.now() < nextAttempt) return;
      loading = true;
      try {
        const snapshot = await fetchVerifiedStars();
        if (!disposed) { update(); setUnavailable(snapshot.stale); }
        nextAttempt = Date.now() + 120_000;
      } catch {
        if (!disposed) { update(); setUnavailable(true); }
        nextAttempt = Date.now() + 120_000;
      } finally { loading = false; }
    };
    const initialTimer=window.setTimeout(()=>void load(),1600);
    const interval = window.setInterval(() => { if (document.visibilityState === "visible") { update(); void load(); } }, 15_000);
    const onVisible = () => { if (document.visibilityState === "visible") { update(); void load(); } };
    document.addEventListener("visibilitychange", onVisible);
    return () => { disposed = true; window.clearTimeout(initialTimer); window.clearInterval(interval); document.removeEventListener("visibilitychange", onVisible); };
  }, [enabled]);
  return { keys, unavailable };
}
