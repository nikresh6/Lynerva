import type { GameRow } from "@/lib/game/model";
import { ridgePrediction, type Ridge } from "./phase2/regression";
import type { PassTeam, PassPlayer } from "./passing";

export const qbStats = [
  "attempts",
  "completions",
  "passingYards",
  "passingTds",
  "interceptions",
  "carries",
  "rushingYards",
  "rushingTds",
] as const;
type Stat = (typeof qbStats)[number];
export type QbLine = Record<Stat, number>;
export type QbFit = Record<Stat, Ridge>;
export type TeamBox = PassTeam & {
  season: number;
  game: string;
  passing_tds: number;
  passing_interceptions: number;
};
export type QbBox = PassPlayer & {
  season: number;
  game: string;
  passing_tds: number;
  passing_interceptions: number;
  carries: number;
  rushing_yards: number;
  rushing_tds: number;
};
const sum = <T>(xs: T[], value: (r: T) => number) =>
  xs.reduce((n, r) => n + value(r), 0);
const avg = <T>(xs: T[], value: (r: T) => number) => sum(xs, value) / xs.length;
export const qbLine = (p: QbBox): QbLine => ({
  attempts: p.attempts,
  completions: p.completions,
  passingYards: p.passing_yards,
  passingTds: p.passing_tds,
  interceptions: p.passing_interceptions,
  carries: p.carries,
  rushingYards: p.rushing_yards,
  rushingTds: p.rushing_tds,
});

/** All features end at the prior week. No current box, starter label or market input. */
export function qbFeatures(
  game: GameRow,
  team: string,
  schedule: GameRow[],
  teams: TeamBox[],
  players: QbBox[],
) {
  const home = game.home === team;
  if (!home && team !== game.away) return null;
  const opponent = home ? game.away : game.home;
  const prior = schedule
    .filter(
      (g) =>
        g.season === game.season &&
        g.week < game.week &&
        g.kickoff < game.kickoff &&
        g.homeScore !== null &&
        g.awayScore !== null,
    )
    .sort((a, b) => a.week - b.week);
  const sides = (club: string) =>
    prior.filter((g) => g.home === club || g.away === club);
  const own = sides(team),
    other = sides(opponent);
  if (own.length < 5 || other.length < 5) return null;
  const us = new Set(own.map((g) => g.gameId)),
    them = new Set(other.map((g) => g.gameId));
  const valid = teams
    .filter((t) => t.season === game.season && t.week < game.week)
    .sort((a, b) => a.week - b.week);
  const off = valid.filter((t) => t.team === team && us.has(t.game));
  const def = valid.filter((t) => t.opponent === opponent && them.has(t.game));
  if (
    off.length !== own.length ||
    def.length !== other.length ||
    new Set(off.map((t) => t.game)).size !== off.length ||
    new Set(def.map((t) => t.game)).size !== def.length
  )
    return null;
  const history = players.filter(
    (p) =>
      p.season === game.season &&
      p.week < game.week &&
      p.team === team &&
      p.pos === "QB",
  );
  const leads = off.map((t) => {
    const rows = history.filter(
      (p) =>
        p.game === t.game &&
        p.attempts >= 12 &&
        p.attempts >= 0.65 * t.attempts,
    );
    return rows.length === 1 ? rows[0] : undefined;
  });
  const lead = leads.at(-1);
  if (!lead) return null;
  const starts = leads.filter((q): q is QbBox => q?.player === lead.player);
  const att = sum(starts, (p) => p.attempts);
  const script = (club: string, games: GameRow[]) =>
    sum(games, (g) =>
      Math.max(
        -28,
        Math.min(
          28,
          (g.homeScore! - g.awayScore!) * (g.home === club ? 1 : -1),
        ),
      ),
    ) /
    (games.length + 4);
  // Pregame relative strength from regular-season score differentials. Learn the
  // effect on each statistic instead of assuming every underdog passes more.
  const strength = script(team, own) - script(opponent, other);
  const environment = (games: TeamBox[]) => {
    const a = sum(games, (t) => t.attempts),
      s = sum(games, (t) => t.sacks_suffered);
    return [
      a / games.length,
      (a + s + sum(games, (t) => t.carries)) / games.length,
      s / (s + a),
      sum(games, (t) => t.passing_epa) / (a + s),
      sum(games, (t) => t.passing_air_yards) / a,
      sum(games, (t) => t.passing_yards) / a,
      sum(games, (t) => t.passing_tds) / a,
      sum(games, (t) => t.passing_interceptions) / a,
    ];
  };
  const x = [
    game.neutral ? 0 : home ? 1 : -1,
    strength,
    lead.attempts / off.at(-1)!.attempts,
    Math.min(4, starts.length),
    avg(starts, (p) => p.attempts),
    sum(starts, (p) => p.completions) / att,
    sum(starts, (p) => p.passing_yards) / att,
    sum(starts, (p) => p.passing_tds) / att,
    sum(starts, (p) => p.passing_interceptions) / att,
    avg(starts, (p) => p.carries),
    avg(starts, (p) => p.rushing_yards),
    avg(starts, (p) => p.rushing_tds),
    ...environment(off),
    ...environment(def),
    avg(own, (g) => (g.home === team ? g.homeScore! : g.awayScore!)),
    avg(other, (g) => (g.home === opponent ? g.awayScore! : g.homeScore!)),
  ];
  return x.every(Number.isFinite)
    ? { player: lead.player, starts: starts.length, strength, x }
    : null;
}

export function predictQb(fit: QbFit, x: number[]): QbLine {
  const line = Object.fromEntries(
    qbStats.map((stat) => [stat, Math.max(0, ridgePrediction(fit[stat], x))]),
  ) as QbLine;
  line.completions = Math.min(line.completions, line.attempts);
  line.interceptions = Math.min(
    line.interceptions,
    line.attempts - line.completions,
  );
  line.passingTds = Math.min(line.passingTds, line.completions);
  line.rushingTds = Math.min(line.rushingTds, line.carries);
  return line;
}

export const blendVersion = "qb-blend-v1";
export function blendQb(base: QbLine, context: QbLine): QbLine {
  return Object.fromEntries(
    qbStats.map((k) => [k, (base[k] + context[k]) / 2]),
  ) as QbLine;
}

type Entry = {
  player: string;
  game: string;
  team: string;
  model: string;
  stat: string;
  mean: number;
};
export function readQbLine(entries: Entry[]): QbLine | null {
  const line = {} as QbLine;
  for (const stat of qbStats) {
    const values = entries.filter((l) => l.stat === stat);
    if (values.length !== 1 || !Number.isFinite(values[0]!.mean)) return null;
    line[stat] = values[0]!.mean;
  }
  return line;
}
export type QbPick = {
  player: string;
  name: string;
  game: string;
  team: string;
  opponent: string;
  home: boolean;
  kick: number;
  issued: number;
  starts: number;
  model: string;
  stats: QbLine;
};
export function pairedQbGrades(
  entries: (Entry & { actual: number | "inactive" })[],
) {
  const groups = new Map<string, typeof entries>();
  for (const l of entries) {
    if (l.model !== blendVersion && l.model !== "independent-v2.3") continue;
    const key = [l.game, l.team, l.player].join("/");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(l);
  }
  let n = 0,
    baseMiss = 0,
    blendMiss = 0;
  for (const rows of groups.values()) {
    const newer = rows.filter((r) => r.model === blendVersion);
    if (!newer.length) continue;
    const original = rows.filter((r) => r.model !== blendVersion);
    const base = readQbLine(original),
      blend = readQbLine(newer);
    const actual = (ls: typeof rows) =>
      readQbLine(
        ls.map((l) => ({
          ...l,
          mean: l.actual === "inactive" ? NaN : l.actual,
        })),
      );
    const y = actual(newer),
      ref = actual(original);
    if (!base || !blend || !y || !ref || qbStats.some((s) => y[s] !== ref[s]))
      continue;
    n++;
    baseMiss += Math.abs(qbPoints(base) - qbPoints(y));
    blendMiss += Math.abs(qbPoints(blend) - qbPoints(y));
  }
  return { n, baseMiss, blendMiss };
}
export function qbPoints(p: QbLine) {
  return (
    p.passingYards * 0.04 +
    p.passingTds * 4 -
    p.interceptions * 2 +
    p.rushingYards * 0.1 +
    p.rushingTds * 6
  );
}
