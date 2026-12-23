/** Conditional-on-active, offline challenger. All public inputs are nflverse, no odds or opponent's future stats. */
import type { GameRow } from "@/lib/game/model";
import {
  COUNTING,
  FAMILY_STATS,
  type StatLine,
  type Counting,
} from "@/lib/independent/types";
import { FAMILIES_FOR, type Pos } from "@/lib/independent/forecast";
import { fitRidge, ridgePrediction, type Ridge } from "./phase2/regression";

export const positions = ["QB", "RB", "WR", "TE"] as const;
export const statsFor = (pos: Pos) =>
  FAMILIES_FOR[pos].flatMap((k) => FAMILY_STATS[k]);
export type Side = Pick<GameRow, "season" | "week" | "gameId" | "kickoff"> & {
  team: string;
  opponent: string;
  stats: StatLine;
  players: { id: string; pos: string; stats: StatLine }[];
};
type Game = Pick<
  GameRow,
  "home" | "away" | "season" | "week" | "gameId" | "kickoff"
>;
type Score = { home: number; away: number };
type Saved = Pick<Game, "home" | "away" | "gameId" | "kickoff"> & {
  homeScore: number;
  awayScore: number;
  ratingBasis?: string;
  finalPick?: { generatedAt: string };
};
export function savedScore(game: Game, g: Saved, now: number): Score | null {
  const at = Date.parse(g.finalPick?.generatedAt ?? "");
  return g.gameId === game.gameId &&
    g.home === game.home &&
    g.away === game.away &&
    g.kickoff === game.kickoff &&
    g.ratingBasis === "pregame" &&
    at <= now &&
    now < game.kickoff &&
    [g.homeScore, g.awayScore].every((n) => Number.isFinite(n) && n > 0)
    ? { home: g.homeScore, away: g.awayScore }
    : null;
}
export function fantasy(pos: Pos, s: StatLine) {
  const passing =
    pos === "QB"
      ? s.passingYards * 0.04 + 4 * s.passingTds - 2 * s.interceptions
      : 0;
  const rush =
    pos === "QB" || pos === "RB" ? s.rushingYards * 0.1 + 6 * s.rushingTds : 0;
  const receiving =
    pos === "QB"
      ? 0
      : s.receptions + s.receivingYards * 0.1 + 6 * s.receivingTds;
  return passing + rush + receiving;
}
const sum = <T>(rs: T[], get: (r: T) => number) =>
  rs.reduce((n, r) => n + get(r), 0);
const avg = <T>(rs: T[], get: (r: T) => number) => sum(rs, get) / rs.length;
const meanLine = (rs: StatLine[]) =>
  Object.fromEntries(
    COUNTING.map((k) => [k, avg(rs, (r) => r[k])]),
  ) as StatLine;
export const volume = (pos: Pos, r: StatLine) =>
  pos === "QB" ? r.attempts : r.targets + (pos === "RB" ? r.carries : 0);
export const yardage = (pos: Pos, r: StatLine) =>
  pos === "QB"
    ? r.passingYards
    : r.receivingYards + (pos === "RB" ? r.rushingYards : 0);
export const touchdowns = (pos: Pos, r: StatLine) =>
  pos === "QB"
    ? r.passingTds + r.rushingTds
    : r.receivingTds + (pos === "RB" ? r.rushingTds : 0);
export type Features = {
  pos: Pos;
  id: string;
  role: "new" | "rising" | "established";
  games: number;
  recentMean: StatLine;
  seasonMean: StatLine;
  points: number;
  margin: number;
  x: number[];
};

/** Form a roster from earlier games only. Current status and outcomes are separate gates. */
export function positionFeatures(
  game: Game,
  team: string,
  score: Score,
  history: Side[],
): Features[] {
  const home = game.home === team,
    opp = home ? game.away : game.home;
  if (!home && team !== game.away) return [];
  const points = home ? score.home : score.away,
    margin = points - (home ? score.away : score.home);
  const prior = history
    .filter(
      (t) =>
        t.season === game.season &&
        t.week < game.week &&
        t.kickoff < game.kickoff,
    )
    .sort((a, b) => a.week - b.week);
  const own = prior.filter((t) => t.team === team),
    def = prior.filter((t) => t.opponent === opp);
  if (
    [own, def].some(
      (ts) =>
        ts.length < 5 ||
        new Set(ts.map((t) => t.week)).size !== ts.length ||
        ts.some(
          (t) => new Set(t.players.map((p) => p.id)).size !== t.players.length,
        ),
    )
  )
    return [];
  const leads = (t: Side) =>
    t.players.filter(
      (p) =>
        p.pos === "QB" &&
        p.stats.attempts >= 12 &&
        p.stats.attempts >= 0.65 * t.stats.attempts,
    );
  const latest = leads(own.at(-1)!);
  const candidates = new Map(
    own.slice(-3).flatMap((t) => t.players.map((p) => [p.id, p.pos] as const)),
  );
  const out: Features[] = [];
  for (const [id, position] of candidates) {
    const pos = positions.find((p) => p === position);
    if (!pos) continue;
    const qb = pos === "QB",
      rush = pos === "RB" || qb;
    if (qb && (latest.length !== 1 || latest[0]!.id !== id)) continue;
    const games = own.flatMap((t) => {
      const player = t.players.find((p) => p.id === id && p.pos === pos);
      if (!player || (qb && !leads(t).includes(player))) return [];
      return [{ s: player.stats, t: t.stats, week: t.week }];
    });
    const lines = games.map((g) => g.s),
      n = lines.length;
    if (!n || (!qb && !lines.slice(-3).some((s) => volume(pos, s) > 0)))
      continue;
    const recent = lines.slice(-3),
      last = lines.at(-1)!,
      seasonMean = meanLine(lines),
      recentMean = meanLine(recent);
    const role =
      n < 4
        ? "new"
        : n >= 5 &&
            Math.min(...lines.slice(-2).map((r) => volume(pos, r))) >=
              avg(lines.slice(-5, -2), (r) => volume(pos, r)) + 2
          ? "rising"
          : "established";
    const stat = qb ? "attempts" : pos === "RB" ? "carries" : "targets";
    const allowed = (get: (p: Pos, s: StatLine) => number) =>
      avg(def, (t) =>
        sum(
          t.players.filter((p) => p.pos === pos),
          (p) => get(pos, p.stats),
        ),
      );
    const x = [
      Number(home),
      points,
      margin,
      margin * seasonMean[stat],
      points * seasonMean[stat],
      avg(own, (g) => g.stats.attempts),
      avg(own, (g) => g.stats.carries),
      avg(own, (g) => g.stats.passingYards),
      avg(own, (g) => g.stats.passingTds),
      avg(own, (g) => g.stats.rushingTds),
      allowed(volume),
      allowed(yardage),
      allowed(touchdowns),
      n,
      game.week - games.at(-1)!.week,
      Number(role === "rising"),
      seasonMean[stat],
      recentMean[stat],
      last[stat],
      avg(games, (g) => g.s[stat] / Math.max(1, g.t[stat])),
      avg(games.slice(-2), (g) => g.s[stat] / Math.max(1, g.t[stat])),
      touchdowns(pos, seasonMean),
      yardage(pos, seasonMean),
    ];
    if (qb)
      x.push(
        seasonMean.completions,
        seasonMean.interceptions,
        seasonMean.passingTds,
        sum(lines, (r) => r.passingYards) /
          (sum(lines, (r) => r.attempts) + 20),
      );
    else
      x.push(
        seasonMean.targets,
        recentMean.targets,
        last.targets,
        seasonMean.receptions,
        avg(lines, (r) => r.airYards ?? 0),
        avg(recent, (r) => r.airYards ?? 0),
        sum(lines, (r) => r.receivingYards) /
          (sum(lines, (r) => r.targets) + 10),
        seasonMean.receivingTds,
        avg(games.slice(-2), (g) => g.s.targets / Math.max(1, g.t.targets)),
      );
    if (rush)
      x.push(
        seasonMean.carries,
        recentMean.carries,
        last.carries,
        seasonMean.rushingTds,
        seasonMean.rushingYards,
        sum(lines, (r) => r.rushingYards) / (sum(lines, (r) => r.carries) + 10),
      );
    if (x.every(Number.isFinite))
      out.push({
        pos,
        id,
        role,
        games: n,
        seasonMean,
        recentMean,
        x,
        points,
        margin,
      });
  }
  return out;
}

// Counts are forecast first. Rate fits weight each game by the number of chances,
// so one catch on one target has less influence than ten catches on ten targets.
const exposure: Partial<Record<Counting, Counting>> = {
  completions: "attempts",
  passingYards: "attempts",
  passingTds: "attempts",
  interceptions: "attempts",
  receptions: "targets",
  receivingYards: "targets",
  receivingTds: "targets",
  rushingYards: "carries",
  rushingTds: "carries",
};
export type Fits = Partial<Record<Counting, Ridge>>;
export function trainPosition(
  pos: Pos,
  rows: { f: Features; actual: StatLine }[],
): Fits {
  const sample = rows.filter((r) => r.f.pos === pos);
  if (sample.length < 500) throw Error("Insufficient games for " + pos);
  return Object.fromEntries(
    statsFor(pos).map((k) => {
      const den = exposure[k];
      const observations = sample.flatMap(({ f, actual }) => {
        const count = den ? actual[den] : 1;
        if (!Number.isInteger(count) || count < 0 || count > 120)
          throw Error("Invalid exposure");
        return count ? Array(count).fill({ x: f.x, y: actual[k] / count }) : [];
      });
      const fit = fitRidge(
        observations,
        sample[0]!.f.x.length,
        (den ? 0.25 : 0.04) * observations.length,
        500,
      );
      if (!fit) throw Error("Insufficient sample for " + k);
      return [k, fit];
    }),
  );
}
export function predictPosition(f: Features, fit: Fits) {
  const s = Object.fromEntries(COUNTING.map((k) => [k, 0])) as StatLine;
  for (const k of statsFor(f.pos)) {
    const den = exposure[k];
    const value = ridgePrediction(fit[k]!, f.x);
    s[k] = Math.max(0, value) * (den ? s[den] : 1);
  }
  s.completions = Math.min(s.attempts, s.completions);
  s.interceptions = Math.min(s.interceptions, s.attempts - s.completions);
  s.passingTds = Math.min(s.passingTds, s.completions);
  s.receptions = Math.min(s.targets, s.receptions);
  s.receivingTds = Math.min(s.receptions, s.receivingTds);
  s.rushingTds = Math.min(s.carries, s.rushingTds);
  return s;
}
