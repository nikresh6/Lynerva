/**
 * Which player forecasts are safe to price. A quarterback forecast is only as good as its starter: when the starter is
 * out, his backup is still projected for a few snaps, and every under on the backup looks like free money.
 */
import { NAMED_STARTERS, REPORTED_OUT, type ReportedOut } from "@/lib/game/reported-out";
import type { PlayerForecast } from "@/lib/independent/publish";
import { leadPassers } from "@/lib/independent/qb-display";

/** Drops players reported out for the week, and every quarterback who is not his team's clear, current starter. */
export function priceable(players: readonly PlayerForecast[], season: number, week: number, lists: { out: readonly ReportedOut[]; named: readonly ReportedOut[] } = { out: REPORTED_OUT, named: NAMED_STARTERS }): PlayerForecast[] {
  const now = (p: ReportedOut) => p.season === season && p.week === week;
  const out = new Set(lists.out.filter(now).map((p) => p.id)), named = new Map(lists.named.filter(now).map((p) => [p.team, p.id]));
  const left = players.filter((p) => !out.has(p.playerId));
  const leads = leadPassers(left.filter((p) => p.position === "QB").map((p) => ({ team: p.team, id: p.playerId, attempts: p.stats.find((s) => s.stat === "attempts")?.mean ?? 0 })));
  return left.filter((p) => p.position !== "QB" || (leads.has(p.playerId) && (named.get(p.team) ?? p.playerId) === p.playerId));
}
