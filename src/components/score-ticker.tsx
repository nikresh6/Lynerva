"use client";

import { useEffect, useMemo, useState } from "react";
import Image from "next/image";
import type { LiveNflGame } from "@/lib/nfl/live";
import { teamLogo } from "./subject-visual";

function shortStatus(game: LiveNflGame) {
  if (game.state === "in") {
    const quarter = game.period > 4 ? "OT" : `Q${game.period}`;
    return game.clock ? `${quarter} ${game.clock}` : quarter;
  }
  if (game.state === "post") return "Final";

  const start = new Date(game.startsAt);
  if (Number.isNaN(start.getTime())) return game.status;
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(start);
}

// Both the header and Live page use one browser-side scoreboard feed.
let sharedGames: LiveNflGame[] = [];
let sharedAt = 0;
let sharedRequest: Promise<LiveNflGame[]> | null = null;

function scoreboardInterval(games: LiveNflGame[]) {
  if (games.some(game => game.state === "in")) return 15_000;
  if (games.some(game => game.state === "pre" && Math.abs(Date.parse(game.startsAt) - Date.now()) < 5 * 60_000)) return 30_000;
  return games.some(game=>game.state==='pre' && Date.parse(game.startsAt)-Date.now()<6*60*60_000) ? 120_000 : 300_000;
}

function readScoreboard() {
  if (sharedAt && Date.now() - sharedAt < scoreboardInterval(sharedGames)) return Promise.resolve(sharedGames);
  if (sharedRequest) return sharedRequest;
  sharedRequest = (async () => {
    const response = await fetch("/api/live-nfl", { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error("Scoreboard unavailable");
    const payload = await response.json() as { games: LiveNflGame[]; stale?: boolean };
    if(payload.stale) throw new Error("Scoreboard snapshot unavailable");
    sharedGames = payload.games;
    sharedAt = Date.now();
    return sharedGames;
  })().finally(() => { sharedRequest = null; });
  return sharedRequest;
}

export function useTickerGames(initialDelay=0) {
  const [games, setGames] = useState<LiveNflGame[]>(() => sharedGames);

  useEffect(() => {
    let cancelled = false;
    let pending = false;
    let timer: number | undefined;
    const refresh = async () => {
      if (cancelled || pending || document.visibilityState !== "visible") return;
      window.clearTimeout(timer);
      pending = true;
      let delay = 120_000;
      try {
        const next = await readScoreboard();
        delay = scoreboardInterval(next);
        if (!cancelled) setGames(next);
      } catch {
        delay = 60_000;
      } finally {
        pending = false;
        if (!cancelled && document.visibilityState === "visible") timer = window.setTimeout(refresh, delay);
      }
    };
    const onVisibility = () => {
      window.clearTimeout(timer);
      if (document.visibilityState === "visible") void refresh();
    };
    timer=window.setTimeout(()=>void refresh(),initialDelay);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [initialDelay]);

  return useMemo(
    () => games.filter(game => game.home.team !== "—" && game.away.team !== "—")
      .toSorted((first, second) => {
        const rank = (state: string) => state === "in" ? 0 : state === "pre" ? 1 : 2;
        return rank(first.state) - rank(second.state) ||
          Date.parse(first.startsAt) - Date.parse(second.startsAt);
      }),
    [games],
  );
}

function TeamScore({
  team,
  score,
  showScore,
}: {
  team: string;
  score: number;
  showScore: boolean;
}) {
  return (
    <span className="flex items-center gap-1.5">
      <Image
        unoptimized
        src={teamLogo(team)}
        alt=""
        width={16}
        height={16}
        className="size-4 shrink-0 object-contain"
      />
      <span className="font-semibold">{team}</span>
      {showScore ? (
        <span className="min-w-3 text-right font-bold tabular">{score}</span>
      ) : null}
    </span>
  );
}

function TickerItem({ game }: { game: LiveNflGame }) {
  const showScore = game.state !== "pre";

  return (
    <div
      className="score-ticker-item flex shrink-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-[10px]"
      aria-label={`${game.away.team} at ${game.home.team}, ${shortStatus(game)}`}
    >
      <TeamScore team={game.away.team} score={game.away.score} showScore={showScore} />
      <span className="text-[8px] font-medium uppercase tracking-[0.08em] text-faint">
        {showScore ? "vs" : "at"}
      </span>
      <TeamScore team={game.home.team} score={game.home.score} showScore={showScore} />
      <span
        className={
          game.state === "in"
            ? "rounded-full bg-negative-bg px-1.5 py-0.5 text-[8px] font-bold uppercase text-negative"
            : "whitespace-nowrap text-[8px] font-medium text-muted"
        }
      >
        {shortStatus(game)}
      </span>
    </div>
  );
}
export function ScoreTicker({ games }: { games: LiveNflGame[] }) {
  if (!games.length) return null;

  // Duplicate the strip only for a seamless visual loop. The items are passive
  // score displays and never navigate anywhere.
  const visible = games.slice(0, 8);
  const loop = [...visible, ...visible];

  return (
    <div className="score-ticker-responsive order-3 -mx-1 flex w-full min-w-0 items-center overflow-hidden pb-2 lg:order-none lg:mx-0 lg:w-auto lg:flex-1 lg:pb-0">
      <span className="mr-2 flex shrink-0 items-center gap-1.5 text-[8px] font-bold uppercase tracking-[0.12em] text-faint">
        <span className="size-1.5 rounded-full bg-positive" />
        NFL
      </span>
      <div className="score-ticker-viewport min-w-0 flex-1 overflow-hidden">
        <div className="score-ticker-track flex w-max items-center gap-1.5">
          {loop.map((game, index) => (
            <TickerItem key={`${game.id}-${index}`} game={game} />
          ))}
        </div>
      </div>
    </div>
  );
}
