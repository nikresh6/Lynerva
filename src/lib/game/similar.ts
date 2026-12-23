import type { GameRow } from "./model";

/** What offenses scored in the past matchups most like this one, by points a game scored and allowed going in. */
export type Similar = { scores: number; allows: number; games: number; since: number; mean: number; thirty: number };
type Side = { season: number; week: number; scores: number; allows: number; points: number };

const SINCE = 2016, NEAREST = 60, MIN_GAMES = 5;
const r1 = (v: number) => Math.round(v * 10) / 10;

/** Every team-game since 2016 with both season averages as they stood before kickoff. */
export function pastSides(games: readonly GameRow[]): { sides: Side[]; before: (season: number, week: number, team: string) => { scores: number; allows: number; n: number } } {
  const done = games.filter((g) => g.season >= SINCE && g.homeScore !== null && g.awayScore !== null), log = new Map<string, { week: number; for: number; against: number }[]>();
  const add = (season: number, team: string, week: number, f: number, a: number) => { const k = `${season}|${team}`; log.set(k, [...(log.get(k) ?? []), { week, for: f, against: a }]); };
  for (const g of done) { add(g.season, g.home, g.week, g.homeScore!, g.awayScore!); add(g.season, g.away, g.week, g.awayScore!, g.homeScore!); }
  const before = (season: number, week: number, team: string) => {
    const l = (log.get(`${season}|${team}`) ?? []).filter((x) => x.week < week), n = l.length;
    return { n, scores: n ? l.reduce((s, x) => s + x.for, 0) / n : 0, allows: n ? l.reduce((s, x) => s + x.against, 0) / n : 0 };
  };
  const sides = done.flatMap((g) => ([[g.home, g.away, g.homeScore!], [g.away, g.home, g.awayScore!]] as const).flatMap(([team, opp, points]) => {
    const o = before(g.season, g.week, team), d = before(g.season, g.week, opp);
    return o.n >= MIN_GAMES && d.n >= MIN_GAMES ? [{ season: g.season, week: g.week, scores: o.scores, allows: d.allows, points }] : [];
  }));
  return { sides, before };
}

export function similarGames(past: ReturnType<typeof pastSides>, season: number, week: number, team: string, opponent: string): Similar | null {
  const o = past.before(season, week, team), d = past.before(season, week, opponent);
  if (o.n < MIN_GAMES || d.n < MIN_GAMES) return null;
  const near = past.sides.filter((s) => s.season < season || (s.season === season && s.week < week))
    .map((s) => ({ s, d: Math.hypot(s.scores - o.scores, s.allows - d.allows) })).sort((a, b) => a.d - b.d).slice(0, NEAREST).map((x) => x.s);
  if (near.length < NEAREST) return null;
  return { scores: r1(o.scores), allows: r1(d.allows), games: near.length, since: SINCE, mean: r1(near.reduce((s, x) => s + x.points, 0) / near.length), thirty: Math.round((near.filter((x) => x.points >= 30).length / near.length) * 100) / 100 };
}

/** Chance of each scoring bracket for one side: under 7, then every 7 points, then 35 or more. */
export const BRACKETS = [0, 7, 14, 21, 28, 35] as const;
export const bracketLabel = (i: number) => (i === BRACKETS.length - 1 ? `${BRACKETS[i]}+` : `${BRACKETS[i]}–${BRACKETS[i + 1]! - 1}`);
export function brackets(mass: readonly (readonly [number, number, number])[], side: 0 | 1): number[] {
  const out = BRACKETS.map(() => 0);
  for (const m of mass) out[Math.min(BRACKETS.length - 1, Math.floor(m[side] / 7))]! += m[2];
  return out.map((v) => Math.round(v * 1000) / 1000);
}
