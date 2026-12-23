/**
 * Regulars whose status looks unclear. When Kalshi has opened a team's player markets but lists nothing for its lead
 * back or a main target, he is usually hurt. Every forecast for the players behind him still assumes he plays, so their
 * unders look like free money. This only holds back a grade and a bet. It never changes a forecast.
 */
import type { PlayerForecast } from "@/lib/independent/publish";
import { nameKey } from "./contracts";
import type { Contract } from "./types";

type Room = "carries" | "receptions";
const ROOM: Record<string, Room> = { RB: "carries", FB: "carries", WR: "receptions", TE: "receptions" };
/** A regular has at least this share of his team's forecast. */
const REGULAR: Record<Room, number> = { carries: 0.35, receptions: 0.2 };
/** Teammates listed before a missing name means anything: early in the week nobody is. */
const OPENED = 4;

export const roomKey = (gameId: string, team: string | null, position: string | null) => `${gameId}|${team}|${ROOM[position ?? ""] ?? ""}`;

/** Room to the regular with no market, by roomKey. */
export function unclearRegulars(contracts: readonly Pick<Contract, "gameId" | "team" | "player">[], players: readonly PlayerForecast[]): Map<string, string> {
  const listed = new Map<string, Set<string>>(), teams = new Map<string, PlayerForecast[]>(), out = new Map<string, string>();
  for (const c of contracts) if (c.player) { const k = `${c.gameId}|${c.team}`; listed.set(k, (listed.get(k) ?? new Set()).add(nameKey(c.player))); }
  for (const p of players) { const k = `${p.gameId}|${p.team}`; teams.set(k, [...(teams.get(k) ?? []), p]); }
  const mean = (p: PlayerForecast, stat: Room) => p.stats.find((s) => s.stat === stat)?.mean ?? 0;
  for (const [team, names] of listed) {
    if (names.size < OPENED) continue;
    const squad = teams.get(team) ?? [];
    for (const room of ["carries", "receptions"] as const) {
      const total = squad.reduce((a, p) => a + mean(p, room), 0);
      const missing = squad.filter((p) => ROOM[p.position] === room && mean(p, room) >= REGULAR[room] * total && !names.has(nameKey(p.name))).sort((a, b) => mean(b, room) - mean(a, room))[0];
      if (total && missing) out.set(roomKey(missing.gameId, missing.team, missing.position), missing.name);
    }
  }
  return out;
}
