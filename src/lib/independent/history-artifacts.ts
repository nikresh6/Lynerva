/**
 * Compact player histories for pages: one index of players on current rosters, and one game log per player
 * since 2017. Built by the weekly job from the local history; pages never scan history.
 */
import type { History } from "./load";
import type { WeekForecasts } from "./publish";
import { COUNTING, type Counting } from "./types";

export type HistoryGame = { season: number; week: number; team: string; opponent: string; home: boolean; stats: Partial<Record<Counting, number>> };
export type SeasonLine = { season: number; team: string; games: number; totals: Partial<Record<Counting, number>> };
export type PlayerHistory = {
  id: string; name: string; position: string; team: string; jersey: number | null; college: string | null;
  draft: { round: number; pick: number } | null; rookieSeason: number | null;
  seasons: SeasonLine[]; games: HistoryGame[]; attribution: string;
};
export type PlayerIndexEntry = { id: string; name: string; position: string; team: string; projected: boolean };
export type PlayerIndex = { season: number; week: number; players: PlayerIndexEntry[]; attribution: string };

const nonzero = (s: Record<Counting, number>) => Object.fromEntries(COUNTING.filter((c) => s[c] !== 0).map((c) => [c, s[c]])) as Partial<Record<Counting, number>>;

export function historyArtifacts(h: History, week: WeekForecasts, season: number): { key: string; value: unknown }[] {
  const people = new Map<string, PlayerIndexEntry>();
  for (const p of week.players) people.set(p.playerId, { id: p.playerId, name: p.name, position: p.position, team: p.team, projected: true });
  for (const p of week.noProjection) if (!people.has(p.playerId)) people.set(p.playerId, { id: p.playerId, name: p.name, position: p.position, team: p.team, projected: false });
  const logs = new Map<string, HistoryGame[]>();
  for (const g of h.players) {
    if (!people.has(g.id) || !g.final || !g.active || !g.stats) continue;
    const list = logs.get(g.id) ?? [];
    list.push({ season: g.season, week: g.week, team: g.team, opponent: g.opponent, home: g.home, stats: nonzero(g.stats) });
    logs.set(g.id, list);
  }
  const out: { key: string; value: unknown }[] = [];
  const index: PlayerIndex = {
    season, week: week.week, attribution: week.attribution,
    players: [...people.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
  out.push({ key: "independent:players", value: index });
  for (const person of people.values()) {
    const games = (logs.get(person.id) ?? []).sort((a, b) => a.season - b.season || a.week - b.week);
    const bySeason = new Map<number, SeasonLine>();
    for (const g of games) {
      const s = bySeason.get(g.season) ?? { season: g.season, team: g.team, games: 0, totals: {} };
      s.games += 1;
      s.team = g.team;
      for (const [k, v] of Object.entries(g.stats) as [Counting, number][]) s.totals[k] = (s.totals[k] ?? 0) + v;
      bySeason.set(g.season, s);
    }
    const info = h.names.get(person.id);
    const value: PlayerHistory = {
      id: person.id, name: info?.name ?? person.name, position: person.position, team: person.team, jersey: info?.jersey ?? null,
      college: info?.college ?? null, rookieSeason: info?.rookieSeason ?? null,
      draft: info?.draftRound && info.draftPick ? { round: info.draftRound, pick: info.draftPick } : null,
      seasons: [...bySeason.values()], games, attribution: week.attribution,
    };
    out.push({ key: `independent:player:${person.id}`, value });
  }
  return out;
}
