import "server-only";
/**
 * The private source job: read the outside sites, set them beside our forecast, grade finished weeks and relearn the
 * weights. Never reads Kalshi. Runs on a schedule, so a page view only ever reads what this saved.
 */
import { publishArtifact, readArtifact, type ArtifactStore } from "@/lib/compute/artifacts";
import { LINEAGE, type PlayerForecast, type WeekForecasts } from "@/lib/independent/publish";
import { nameKey } from "./contracts";
import { MIX_KEY, MIX_RESULTS_KEY, MIX_SOURCES, mixWeekKey, OURS, summarize, type Graded, type MixStat, type MixWeek, type OutsideSource } from "./mix";
import { readOutside, type OutsideRead } from "./outside";

export const OUTSIDE: OutsideSource[] = MIX_SOURCES.filter((s): s is OutsideSource => s !== OURS);
export const MIX_LINEAGE = [...new Set([...OUTSIDE.map((s) => `${s}-projections`), ...LINEAGE])];
/** The results also hold saved rows from sites no longer read. Owner only, like everything else here. */
export const RESULTS_LINEAGE = [...new Set([...MIX_LINEAGE, "numberfire-projections", "espn-projections", "cbs-projections", "sleeper-projections", "covers-props", "dimers-projections"])];

const OUR_STAT: Record<Exclude<MixStat, "touchdowns">, string> = {
  passing_yards: "passingYards", passing_touchdowns: "passingTds", passing_interceptions: "interceptions", rushing_yards: "rushingYards", rushing_touchdowns: "rushingTds",
  receiving_yards: "receivingYards", receiving_touchdowns: "receivingTds", receptions: "receptions",
};
const round = (v: number) => Math.round(v * 1000) / 1000;
/** A value for every mix statistic, from anything that has our own statistic names. Any touchdown is rushing plus receiving. */
export function ourValues(find: (stat: string) => number | undefined): Partial<Record<MixStat, number>> {
  const out: Partial<Record<MixStat, number>> = {};
  for (const [stat, ours] of Object.entries(OUR_STAT)) { const v = find(ours); if (v !== undefined) out[stat as MixStat] = round(v); }
  const tds = [out.rushing_touchdowns, out.receiving_touchdowns].filter((v) => v !== undefined);
  if (tds.length) out.touchdowns = round(tds.reduce((a, b) => a + b, 0));
  return out;
}

/** Sets a fresh read beside our forecast. A started game keeps the numbers it kicked off with. */
export function updateWeek(prev: MixWeek | null, forecasts: Pick<WeekForecasts, "season" | "week"> & { players: readonly PlayerForecast[] }, reads: Partial<Record<OutsideSource, OutsideRead>>, now: Date): MixWeek {
  const at = now.toISOString(), same = prev && prev.season === forecasts.season && prev.week === forecasts.week ? prev : null;
  const next: MixWeek = { season: forecasts.season, week: forecasts.week, read: { ...same?.read }, players: { ...same?.players } };
  for (const source of OUTSIDE) {
    const r = reads[source];
    if (r) next.read[source] = { at: r.players.size ? at : same?.read[source]?.at ?? null, players: r.players.size || (same?.read[source]?.players ?? 0), tried: at, problem: r.problem };
  }
  const names = new Map<string, number>();
  for (const p of forecasts.players) names.set(nameKey(p.name), (names.get(nameKey(p.name)) ?? 0) + 1);
  for (const p of forecasts.players) {
    if (Date.parse(p.kickoff) <= now.getTime()) continue;
    const old = same?.players[p.playerId], said: Partial<Record<MixStat, Record<string, number>>> = {}, when = { ...old?.at };
    for (const [stat, v] of Object.entries(ourValues((s) => p.stats.find((x) => x.stat === s)?.mean))) said[stat as MixStat] = { [OURS]: v };
    for (const source of OUTSIDE) {
      const r = reads[source], fresh = !!r?.players.size;
      // Two players with one name cannot be told apart on these pages, so neither gets an outside number.
      const found = names.get(nameKey(p.name)) === 1 ? r?.players.get(nameKey(p.name))?.said : undefined;
      if (fresh) { if (found) when[source] = at; else delete when[source]; }
      for (const stat of Object.keys(said) as MixStat[]) {
        const v = fresh ? found?.[stat] : old?.said[stat]?.[source];
        if (v !== undefined) said[stat]![source] = v;
      }
    }
    next.players[p.playerId] = { name: p.name, team: p.team, kickoff: p.kickoff, said, at: when };
  }
  return next;
}

/** Finished players only: someone who did not play says nothing about a projection. */
export function gradeWeek(week: MixWeek, actual: (playerId: string) => ((stat: string) => number | undefined) | null): Graded[] {
  return Object.entries(week.players).flatMap(([id, p]) => {
    const played = actual(id);
    if (!played) return [];
    const real = ourValues(played);
    return (Object.entries(p.said) as [MixStat, Record<string, number>][]).flatMap(([stat, said]) => (real[stat] === undefined || Object.keys(said).length < 2 ? [] : [{ week: week.week, name: p.name, stat, said, actual: real[stat] }]));
  });
}

async function realStats(season: number, week: number) {
  const [{ loadHistory }, { historyDir }] = await Promise.all([import("@/lib/independent/load"), import("@/lib/history/acquire")]);
  const h = await loadHistory(historyDir()), teams = h.teams.filter((t) => t.season === season && t.week === week);
  const played = h.players.filter((p) => p.season === season && p.week === week && p.active && p.final);
  const byId = new Map(played.map((p) => [p.id, p.stats as Record<string, number> | null | undefined]));
  return { finished: teams.length > 0 && teams.every((t) => t.final), of: (id: string) => (byId.has(id) ? (stat: string) => byId.get(id)?.[stat] ?? 0 : null) };
}

export async function runSources(o: { store: ArtifactStore; now?: Date; active: string[]; read?: typeof readOutside; real?: typeof realStats }) {
  const { store, read = readOutside, real = realStats } = o, now = o.now ?? new Date();
  const forecasts = (await readArtifact<WeekForecasts>(store, "intel:board", "owner"))?.value;
  if (!forecasts) return { skipped: "no published player forecasts" };
  const { season, week } = forecasts, key = mixWeekKey(season, week);
  const reads: Partial<Record<OutsideSource, OutsideRead>> = {};
  for (const source of OUTSIDE) if (o.active.includes(`${source}-projections`)) reads[source] = await read(source, season, week);
  const next = updateWeek((await readArtifact<MixWeek>(store, key, "owner"))?.value ?? null, forecasts, reads, now);
  await publishArtifact(store, { key, inputs: next, lineage: MIX_LINEAGE, build: async () => next, now });

  let results = (await readArtifact<{ season: number; rows: Graded[] }>(store, MIX_RESULTS_KEY, "owner"))?.value;
  if (!results || results.season !== season) results = { season, rows: [] };
  const graded: number[] = [];
  // This week too: after the last game of a week, and after the Super Bowl, no later week may be published for days.
  for (let w = Math.max(1, week - 4); w <= week; w += 1) {
    if (results.rows.some((r) => r.week === w)) continue;
    const saved = w === week ? next : (await readArtifact<MixWeek>(store, mixWeekKey(season, w), "owner"))?.value;
    if (!saved) continue;
    const stats = await real(season, w);
    if (!stats.finished) continue;
    results = { season, rows: [...results.rows, ...gradeWeek(saved, stats.of)] };
    graded.push(w);
  }
  if (graded.length) { const value = results; await publishArtifact(store, { key: MIX_RESULTS_KEY, inputs: value, lineage: RESULTS_LINEAGE, build: async () => value, now }); }
  const summary = summarize(results.rows, next, now.toISOString());
  await publishArtifact(store, { key: MIX_KEY, inputs: summary, lineage: RESULTS_LINEAGE, build: async () => summary, now });
  return { season, week, read: next.read, players: Object.values(next.players).filter((p) => Object.keys(p.at).length).length, graded };
}
