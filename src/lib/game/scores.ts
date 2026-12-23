/** Which score a page shows. Pure: used by the loader and by the job that issues scores. */
import { grade } from "./discrete";
import type { GamePrediction, GameWeek } from "./types";

export const SCORE_V2 = "team-score-v2";

/** Newer scores replace the Elo ones where they were issued before kickoff. Finished games are graded on the score shown. */
export function withScores(base: GameWeek, v2: GameWeek | null): GameWeek {
  if (!v2 || v2.season !== base.season || v2.week !== base.week) return base;
  const by = new Map(v2.games.filter((g) => g.finalPick && Date.parse(g.finalPick.generatedAt) < g.kickoff).map((g) => [g.gameId, g]));
  if (!by.size) return base;
  return { ...base, model: v2.model, evaluation: v2.evaluation, games: base.games.map((g) => { const n = by.get(g.gameId); return n && n.kickoff === g.kickoff ? n : g; }),
    settled: base.settled?.map((f) => { const n = by.get(f.gameId); return n ? { ...f, experiment: undefined, forecastScore: n.finalPick!, metrics: { pick: grade(n.finalPick!, n.homeWin, f.home, f.away) } } : f; }) };
}

const weekOf = (gameId: string) => Number(gameId.split("_")[1]);
/** The last week with a graded game. The store turns to the next week days before it has a final, and results should not go blank meanwhile. */
export const lastGraded = (base: GameWeek): number | null => (base.settled?.length ? Math.max(...base.settled.map((f) => weekOf(f.gameId))) : null);

/** That week's finals, each graded on the score that was on show before kickoff. */
export function gradedFinals(base: GameWeek, v2: GameWeek | null): { week: number; games: number | null; finals: NonNullable<GameWeek["settled"]> } | null {
  const week = lastGraded(base);
  if (week === null) return null;
  const finals = base.settled!.filter((f) => weekOf(f.gameId) === week);
  const own = { ...base, week, settled: finals };
  return { week, games: week === base.week ? base.games.filter((g) => g.finalPick).length : v2?.week === week ? v2.games.length : null, finals: withScores(own, v2).settled! };
}

/** Games already kicked off keep what was issued before kickoff. The rest take the new issue. */
export function mergeIssues(next: GamePrediction[], previous: GamePrediction[], now: number): GamePrediction[] {
  const old = new Map(previous.map((g) => [g.gameId, g])), fresh = new Set(next.map((g) => g.gameId));
  return [...next.flatMap((g) => (g.kickoff > now ? [g] : old.has(g.gameId) ? [old.get(g.gameId)!] : [])), ...previous.filter((g) => !fresh.has(g.gameId))];
}

/** Teams still to play, most likely to reach 30 first, and how many of them should. */
export function thirties(games: readonly GamePrediction[], finals: ReadonlyMap<string, unknown>, now: number) {
  const open = games.filter((g) => g.thirty && g.kickoff > now && !finals.has(g.gameId));
  const teams = open.flatMap((g) => [{ code: g.home, id: g.gameId, p: g.thirty!.home }, { code: g.away, id: g.gameId, p: g.thirty!.away }]).sort((a, b) => b.p - a.p);
  return { teams, open: open.length, expected: Math.round(teams.reduce((s, t) => s + t.p, 0)) };
}
