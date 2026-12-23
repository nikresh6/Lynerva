/**
 * Display enforcement. Every loader and API route that returns market, projection or prediction data
 * asks this gate first. Derived data inherits the most restrictive of its inputs, so a prediction built
 * from Kalshi prices and scraped projections can be shown only where all of them may be shown.
 */
import { derivedPermits, resolveAudience, type Audience } from "./registry";
import "./sources";

type Env = Record<string, string | undefined>;

/** Stored provider names (source_projections.source) to registry ids. */
export const PROJECTION_SOURCE_IDS: Record<string, string> = {
  cbs: "cbs-projections",
  covers: "covers-props",
  dimers: "dimers-projections",
  espn: "espn-projections",
  fantasypros: "fantasypros-projections",
  numberfire: "numberfire-projections",
  rotoballer: "rotoballer-projections",
  sleeper: "sleeper-projections",
};
export const projectionSourceId = (stored: string) => PROJECTION_SOURCE_IDS[stored.toLowerCase()] ?? null;

/** Inputs of anything built from projections alone (Sources page, consensus). */
export const PROJECTION_INPUTS = Object.values(PROJECTION_SOURCE_IDS);
/** Inputs of anything built from stored markets and predictions (board, Bet Lab, Results, Auto Tracker). */
export const MARKET_INPUTS = ["kalshi-markets", ...PROJECTION_INPUTS];
/** Inputs of league statistics pages (Analytics, players, teams). */
export const NFL_INPUTS = ["nflverse-player-stats", "nflverse-schedules", "nflverse-rosters"];

export const RESTRICTED_MESSAGE = "This research uses market and projection data that is not cleared for this audience yet.";

export type Gate = { ok: boolean; audience: Audience; blocked: string[]; message: string };

/** `audience` is who is asking; it defaults to the deployment's own setting. Loaders use `viewerGate`. */
export function displayGate(inputs: string[], env: Env = process.env, audience: Audience = resolveAudience(env)): Gate {
  const purpose = audience === "public" ? "displayPublic" : "displayPrivate";
  const decision = derivedPermits(inputs, purpose, audience);
  return { ok: decision.ok, audience, blocked: decision.blocked, message: decision.ok ? "" : RESTRICTED_MESSAGE };
}
