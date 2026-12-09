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
import type { SnapshotMetadata } from "@/lib/markets/snapshot-policy";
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
  snapshot?: SnapshotMetadata;
}

interface MarketDataContextValue extends MarketClientPayload {
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

const MarketDataContext = createContext<MarketDataContextValue | null>(null);

function routeNeedsMarkets(pathname: string) {
  return (
    pathname.startsWith("/builder") ||
    pathname.startsWith("/tracker")
  );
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
      return {
        ...market,
        scoreMovement: earlier
          ? movementBetween(earlier, market)
          : null,
      };
    }),
  };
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
  const [clock, setClock] = useState(0);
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
    if (retryTimer.current !== null) return;
    const delayMs = Math.min(120_000, 15_000 * 2 ** Math.min(3, retryAttempts.current));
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
        } catch(error){window.clearTimeout(timeout);throw error;}

        if (response.status === 304) {
          window.clearTimeout(timeout);
          if (!latestDataRef.current.snapshot) {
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
          window.clearTimeout(timeout);
          throw new Error(`Market feed returned ${response.status}`);
        }
        lastEtagRef.current = response.headers.get("etag");
        const payload = await response.json().finally(()=>window.clearTimeout(timeout)) as MarketClientPayload;

        // The server can intentionally return a zero/zero transient snapshot
        // while a cold model build continues in-process. Never treat that as a
        // successful market refresh or replace a verified board with it.
        if (
          payload.opportunities.length === 0 &&
          payload.providers.length === 0 && !payload.snapshot
        ) {
          setError("Market model is warming. Retrying automatically.");
          scheduleRetry();
          return;
        }

        resetRetries();
        const annotated = annotateMovements(latestDataRef.current, payload);
        latestDataRef.current = annotated;
        setData(annotated);
        lastSuccessfulRefreshAt.current = Date.now();
        setError(null);
      } catch (caught) {
        // Unavailable current observations must not remain usable by the builder.
        const unavailable = { ...latestDataRef.current, stale: true, opportunities: [] };
        latestDataRef.current = unavailable;
        lastEtagRef.current = null;
        setData(unavailable);
        setError(
          caught instanceof DOMException && caught.name === "AbortError"
            ? "Saved market check delayed. Current market suggestions are unavailable."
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

    const clockTimer = window.setInterval(() => { if(document.visibilityState === "visible") setClock(Date.now()); }, 30_000);
    const intervalMs = 180_000;
    const elapsed = Date.now() - lastSuccessfulRefreshAt.current;

    if (lastSuccessfulRefreshAt.current === 0 || elapsed >= intervalMs) {
      void refresh();
    } else {
      setLoading(false);
    }

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && retryTimer.current === null) void refresh();
    }, intervalMs);

    const onVisibility = () => {
      setClock(Date.now());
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
      window.clearInterval(clockTimer);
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
      opportunities: data.stale || (data.snapshot?.asOf && Date.now()-Date.parse(data.snapshot.asOf)>=600_000) ? [] : data.opportunities.filter(m=>!!m.scheduledKickoffAt && Date.parse(m.scheduledKickoffAt)>Date.now()),
      loading,
      refreshing,
      error,
      refresh,
    }),
    [data, error, loading, refreshing, clock, pathname],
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
export const INITIAL_BOARD_GROUPS=12;
const boardCache = new Map<string, BoardPayload>();
const boardEtags = new Map<string, string>();
const boardRequests = new Map<string, Promise<BoardPayload>>();
const boardCheckedAt = new Map<string, number>();
function requestBoard(key: string, force: boolean) {
  const active = boardRequests.get(key); if(active) return active;
  const cached=boardCache.get(key);
  if(!force && cached && Date.now()-(boardCheckedAt.get(key)??0)<15_000) return Promise.resolve(cached);
  const promise=(async()=>{
    const etag=boardEtags.get(key);
    const controller=new AbortController();const timer=window.setTimeout(()=>controller.abort(),5000);
    try{
    const reply=await fetch('/api/markets?board=1&'+key,{signal:controller.signal,headers:etag&&cached?{'If-None-Match':etag}:{}});
    if(reply.status===304&&cached){boardCheckedAt.set(key,Date.now());return cached;}
    if(!reply.ok) throw Error('Board unavailable');
    const next=await reply.json() as BoardPayload;
    if(!next.snapshot&&!next.providers.length&&!next.opportunities.length) throw Error('Board unavailable');
    const data=cached?{...next,...annotateMovements(cached,next)}:next;
    boardCache.delete(key); boardCache.set(key,data);boardCheckedAt.set(key,Date.now());
    const tag=reply.headers.get('etag');if(tag)boardEtags.set(key,tag);else boardEtags.delete(key);
    while(boardCache.size>12){const first=boardCache.keys().next().value;if(first===undefined)break;boardCache.delete(first);boardEtags.delete(first);boardCheckedAt.delete(first);}
    return data;
    }finally{window.clearTimeout(timer);}
  })().finally(()=>boardRequests.delete(key));
  boardRequests.set(key,promise);return promise;
}
const blankBoard: BoardPayload = { opportunities: [], providers: [], ratedCount: 0, displayedCount: 0, fetchedAt: "", totalGroups: 0 };

export function useBoardMarkets(query: string, live = false, enabled = true) {
  const [page, setPage] = useState({ query, limit: INITIAL_BOARD_GROUPS });
  const limit = page.query === query ? page.limit : INITIAL_BOARD_GROUPS;
  const key = query + "&limit=" + limit;
  const [snapshot, setSnapshot] = useState<{ key: string; data: BoardPayload } | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [retry,setRetry]=useState(0);
  const [,setClock]=useState(0);
  const refresh=useCallback(async()=>{setRetry(v=>v+1);},[]);
  useEffect(()=>{
    if(!enabled)return;
    let disposed=false, pendingRequest=false, timer:number|undefined;
    let force=retry>0;
    const load=async()=>{
      if(disposed||pendingRequest||document.visibilityState!=="visible")return;
      pendingRequest=true;setPending(true);
      let delay=120_000;
      try{
        const data=await requestBoard(key,force);force=false;
        if(!disposed){setSnapshot({key,data});setFailure(null);}
        delay=data.snapshot?.status==="expired"?180_000:120_000;
      }catch{if(!disposed)setFailure({key,message:"Saved research check delayed."});delay=60_000;}
      finally{pendingRequest=false;if(!disposed){setPending(false);if(document.visibilityState==="visible")timer=window.setTimeout(load,delay);}}
    };
    // Coalesce rapid filter changes; request cache and in-flight registry are shared.
    timer=window.setTimeout(load,150);
    const clockTimer=window.setInterval(()=>{if(document.visibilityState==="visible")setClock(Date.now());},30_000);
    const visible=()=>{window.clearTimeout(timer);if(document.visibilityState==="visible"){setClock(Date.now());void load();}};
    document.addEventListener("visibilitychange",visible);
    return()=>{disposed=true;window.clearTimeout(timer);window.clearInterval(clockTimer);document.removeEventListener("visibilitychange",visible);};
  },[key,live,enabled,retry]);
  const previousKey = snapshot?.key;
  const sameScope = previousKey?.startsWith(query + "&limit=");
  const data = snapshot?.key === key ? snapshot.data : boardCache.get(key) ?? (sameScope ? snapshot!.data : blankBoard);
  const error = failure?.key === key ? failure.message : null;
  return {
    ...data, opportunities: data.opportunities.filter(m=>!!m.scheduledKickoffAt && Date.parse(m.scheduledKickoffAt)>Date.now()), stale: data.stale || Boolean(error && data.fetchedAt) || Boolean(data.snapshot?.asOf && Date.now()-Date.parse(data.snapshot.asOf)>=600_000),
    loading: enabled && !data.fetchedAt && !error,
    refreshing: enabled && pending, error, refresh,
    hasMore: (data.totalGroups ?? 0) > limit && limit < 300,
    loadMore: () => setPage({ query, limit: Math.min(limit + INITIAL_BOARD_GROUPS, 300) }),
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
  if (verifiedStars && Date.now()-verifiedStars.at<60_000) return verifiedStars;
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
        nextAttempt = Date.now() + 60_000;
      } catch {
        if (!disposed) { update(); setUnavailable(true); }
        nextAttempt = Date.now() + 30_000;
      } finally { loading = false; }
    };
    const initialTimer=window.setTimeout(()=>void load(),1800);
    const interval = window.setInterval(() => { if (document.visibilityState === "visible") { update(); void load(); } }, 15_000);
    const onVisible = () => { if (document.visibilityState === "visible") { update(); void load(); } };
    document.addEventListener("visibilitychange", onVisible);
    return () => { disposed = true; window.clearTimeout(initialTimer); window.clearInterval(interval); document.removeEventListener("visibilitychange", onVisible); };
  }, [enabled]);
  return { keys, unavailable };
}
