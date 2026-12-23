export type UsageTeam = {
  team: string;
  opponent: string;
  week: number;
  attempts: number;
  carries: number;
  targets: number;
  rushing_yards: number;
  receiving_yards: number;
};
export type Extras = Record<
  | "receiving_air_yards"
  | "receiving_yards_after_catch"
  | "receiving_epa"
  | "receiving_first_downs"
  | "rushing_epa"
  | "rushing_first_downs",
  number
>;
export type UsageGame = Omit<UsageTeam, "attempts" | "opponent"> &
  Extras & { receptions: number };
export type RoleHistory = {
  weeks: number[];
  volume: number[];
  totals: number[];
  recent: number;
  earlier: number;
  opponentRate: number;
  comparisonRate: number;
  opponentGames: number;
};
export type RolePick = {
  id: string;
  team: string;
  opponent: string;
  pos: string;
  game: string;
  player: string;
  name: string;
  model: string;
  stat: string;
  kick: number;
  issued: number;
  mean: number;
  history: RoleHistory;
  report?: string | null;
};
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
const avg = (v: number[]) => sum(v) / v.length;
const chronological = (a: { week: number }, b: { week: number }) =>
  a.week - b.week;
const ratio = (n: number, d: number) => n / d;

// Caller scopes player games to one player-season, including zeroes on active weeks only.
// The defense is represented by opponents' offensive games, never its own offense.
export function usageFeatures(
  teams: UsageTeam[],
  games: UsageGame[],
  team: string,
  opponent: string,
  week: number,
  pos: string,
  home: boolean,
) {
  const rush = pos === "RB";
  if (!rush && pos !== "WR" && pos !== "TE") return null;
  const prior = teams.filter((t) => t.week < week).sort(chronological);
  const own = prior.filter((t) => t.team === team),
    def = prior.filter((t) => t.opponent === opponent);
  const active = games
    .filter((g) => g.team === team && g.week < week)
    .sort(chronological);
  if (
    own.length < 5 ||
    def.length < 5 ||
    active.length < 5 ||
    new Set(active.map((g) => g.week)).size !== active.length
  )
    return null;
  const key = rush ? "carries" : "targets",
    yards = rush ? "rushing_yards" : "receiving_yards";
  const used = active.map((g) => g[key]);
  const available = active.map(
    (g) => own.find((t) => t.week === g.week)?.[key] ?? 0,
  );
  if (
    available.some((v, i) => !(v > 0) || used[i]! > v || used[i]! < 0) ||
    sum(used.slice(-3)) < 3
  )
    return null;
  const share = (from: number, to?: number) =>
    ratio(sum(used.slice(from, to)), sum(available.slice(from, to)));
  const n = sum(used);
  const production = active.map((g) => g[yards]);
  const rate = (t: UsageTeam[]) =>
    ratio(sum(t.map((r) => r[yards])), sum(t.map((r) => r[key])));
  const teamShape = (t: UsageTeam[]) => [
    avg(t.map((r) => r[key])),
    avg(t.map((r) => r.attempts + r.carries)),
    rate(t),
  ];
  const history: RoleHistory = {
    weeks: active.slice(-5).map((r) => r.week),
    volume: used.slice(-5),
    totals: available.slice(-5),
    recent: share(-2),
    earlier: share(-5, -2),
    opponentRate: rate(def),
    comparisonRate: rate(prior),
    opponentGames: def.length,
  };
  const base = [
    avg(used),
    avg(used.slice(-3)),
    used.at(-1)!,
    avg(production),
    avg(production.slice(-3)),
    production.at(-1)!,
    share(0),
    history.recent,
    history.earlier,
    active.length,
    Number(pos === "TE"),
  ];
  const x = [
    ...base,
    Number(home),
    own.at(-1)!.week - active.at(-1)!.week,
    avg(active.map((g) => (rush ? g.targets : g.carries))),
    sum(production) / (n + 15),
    sum(active.map((g) => (rush ? g.rushing_epa : g.receiving_epa))) / (n + 15),
    sum(
      active.map((g) =>
        rush ? g.rushing_first_downs : g.receiving_first_downs,
      ),
    ) /
      (n + 15),
    ...(rush
      ? []
      : [
          sum(active.map((g) => g.receiving_air_yards)) / (n + 15),
          sum(active.map((g) => g.receiving_yards_after_catch)) / (n + 15),
          sum(active.map((g) => g.receptions)) / (n + 15),
        ]),
    ...teamShape(own),
    ...teamShape(own.slice(-3)),
    ...teamShape(def),
    ...teamShape(def.slice(-3)),
    history.comparisonRate,
    history.recent * avg(own.map((t) => t[key])) * rate(def),
  ];
  return x.every(Number.isFinite)
    ? {
        x,
        base,
        history,
        stat: rush ? ("rushingYards" as const) : ("receivingYards" as const),
        season: avg(production),
        last3: avg(production.slice(-3)),
      }
    : null;
}
