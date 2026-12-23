import { captureIntervalMs } from "./capture";

const MAX_DELAY_MS = 60 * 60_000;

/** Wait as long as the most urgent upcoming game allows, capped at an hour. */
export function nextCollectDelayMs(kickoffs: Array<string | null | undefined>, now: Date) {
  let delay = MAX_DELAY_MS;
  for (const kickoff of kickoffs) {
    if (!kickoff) continue;
    const interval = captureIntervalMs(new Date(kickoff), now);
    if (interval !== null && interval < delay) delay = interval;
  }
  return delay;
}

/**
 * The collector writes history, so it only writes to this machine unless the
 * operator opts in. Errors name the host, never the whole connection string.
 */
export function assertCollectTarget(databaseUrl: string | undefined, allowRemote: boolean) {
  if (!databaseUrl) throw new Error("Set DATABASE_URL to the database the collector should write to.");
  const { hostname } = new URL(databaseUrl);
  if (allowRemote || hostname === "127.0.0.1" || hostname === "localhost") return;
  throw new Error(
    `Refusing to write to ${hostname}. Set HUDDLEMARK_COLLECT_REMOTE=1 to collect into a remote database.`,
  );
}

/**
 * Kalshi's Developer Agreement (v1.1, section 3.1) limits storing API data to
 * facilitating your own trading, and bars sharing it without written consent.
 * Price history therefore stays off until the owner has made that call.
 */
export const historyEnabled = (flag: string | undefined) => flag === "1";

export function assertHistoryEnabled(flag: string | undefined) {
  if (historyEnabled(flag)) return;
  throw new Error(
    "Collection is off. Read Kalshi's Developer Agreement, section 3.1, then set HUDDLEMARK_KALSHI_HISTORY=1 if your use is permitted.",
  );
}

/**
 * Downloading the live Kalshi board on a page view writes predictions and listings to the database.
 * Until the owner has Kalshi's written permission, no request may start that download.
 * Set HUDDLEMARK_KALSHI_LIVE=1 to allow the rescue refresh, the scheduler heartbeat and the cron route.
 */
export const liveMarketsEnabled = (flag: string | undefined) => flag === "1";
