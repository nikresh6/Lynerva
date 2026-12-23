export type PassTeam = {
  team: string;
  opponent: string;
  week: number;
  attempts: number;
  carries: number;
  passing_yards: number;
  sacks_suffered: number;
  passing_epa: number;
  passing_air_yards: number;
  passing_first_downs: number;
};
export type PassPlayer = Pick<
  PassTeam,
  "team" | "week" | "attempts" | "passing_yards"
> & { player: string; pos: string; completions: number; name: string };
const sum = <T>(rows: T[], fn: (r: T) => number) =>
  rows.reduce((s, r) => s + fn(r), 0);

/** Strict previous-week cutoff. No current-game participation or future roster labels. */
export function passingFeatures(
  teams: PassTeam[],
  players: PassPlayer[],
  team: string,
  opponent: string,
  week: number,
  home: boolean,
) {
  const prev = teams
    .filter((t) => t.week < week)
    .sort((a, b) => a.week - b.week);
  const own = prev.filter((t) => t.team === team),
    def = prev.filter((t) => t.opponent === opponent);
  if (own.length < 5 || def.length < 5) return null;
  const last = own.at(-1)!;
  const history = players.filter(
    (p) =>
      p.team === team && p.pos === "QB" && own.some((t) => t.week === p.week),
  );
  const lead = history.find(
    (p) =>
      p.week === last.week &&
      p.attempts >= 0.65 * last.attempts &&
      p.attempts >= 12,
  );
  if (!lead) return null;
  const qb = history.filter((p) => p.player === lead.player);
  const n = sum(qb, (p) => p.attempts);
  const environment = (games: PassTeam[]) => {
    const att = sum(games, (t) => t.attempts),
      sacks = sum(games, (t) => t.sacks_suffered);
    return [
      att / games.length,
      (att + sacks + sum(games, (t) => t.carries)) / games.length,
      sacks / (att + sacks),
      sum(games, (t) => t.passing_epa) / (att + sacks),
      sum(games, (t) => t.passing_first_downs) / att,
      sum(games, (t) => t.passing_yards) / att,
      sum(games, (t) => t.passing_air_yards) / att,
    ];
  };
  const recent = own.slice(-3);
  const share =
    sum(
      qb.filter((p) => recent.some((t) => t.week === p.week)),
      (p) => p.attempts,
    ) / sum(recent, (t) => t.attempts);
  const x = [
    Number(home),
    lead.attempts / last.attempts,
    share,
    n / own.length,
    (sum(qb, (p) => p.passing_yards) + 700) / (n + 100),
    (sum(qb, (p) => p.completions) + 65) / (n + 100),
    ...environment(own),
    ...environment(def),
    ...environment(recent),
  ];
  return x.every(Number.isFinite) ? { lead, x } : null;
}
