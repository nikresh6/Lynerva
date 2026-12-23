/**
 * A quarterback's history from the games he started. A backup who took over still has weeks of two or three snaps in
 * his record, and averaging those in made a running quarterback look like a pocket passer.
 */
import { buildSnapshots, type Snapshot } from "@/lib/independent/features";
import type { History } from "@/lib/independent/load";

/** Fewer starts than this say too little, so the full record is used instead. */
const MIN_STARTS = 2;
/** He started, or took over early enough to throw at least half of his team's passes. */
const HALF = 0.5;

/** Returns a lookup: the same player-week read from starts alone, or undefined when every game was a start or too few were. */
export function startsOnly(h: Pick<History, "teams" | "players">, season: number, week: number): (s: Snapshot) => Snapshot | undefined {
  const thrown = new Map(h.teams.map((t) => [`${t.gameId}|${t.team}`, t.stats?.attempts ?? 0]));
  const qbs = h.players.filter((p) => p.position === "QB"), total = new Map<string, number>(), kept = new Map<string, number>();
  const count = (m: Map<string, number>, id: string) => m.set(id, (m.get(id) ?? 0) + 1);
  const rows = qbs.filter((p) => {
    if (p.season === season && p.week === week) return true;
    if (!p.final || !p.active || !p.stats || p.season * 100 + p.week >= season * 100 + week) return false;
    count(total, p.id);
    if (p.stats.attempts < HALF * (thrown.get(`${p.gameId}|${p.team}`) || Infinity)) return false;
    count(kept, p.id);
    return true;
  });
  const by = new Map(buildSnapshots(h.teams.filter((t) => t.season * 100 + t.week <= season * 100 + week), rows, (r) => r.season === season && r.week === week).map((s) => [s.row.id, s]));
  return (s) => {
    const own = by.get(s.row.id), n = kept.get(s.row.id) ?? 0;
    if (!own || n < MIN_STARTS || n === total.get(s.row.id)) return undefined;
    // How long he has been out is about him, not about his starts.
    return Object.assign(Object.create(Object.getPrototypeOf(own)) as Snapshot, own, { weeksSinceActive: s.weeksSinceActive });
  };
}
