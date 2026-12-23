/**
 * Players the team or a named reporter has ruled out before the official injury report is filed. nflverse carries
 * designations only once a team files them, so a Saturday injury can stay invisible until midweek. Each entry names
 * its source, counts for one week, and stops counting once that team's official report for the week is stored.
 */
export type ReportedOut = { season: number; week: number; team: string; id: string; name: string; pos: string; reported: string; source: string; url: string };

export const REPORTED_OUT: readonly ReportedOut[] = [
  { season: 2026, week: 16, team: "PHI", id: "00-0039398", name: "Joe Milton III", pos: "QB", reported: "2026-12-20", source: "CBS Sports",
    url: "https://www.cbssports.com/fantasy/football/news/eagles-joe-milton-appears-unlikely-to-play-in-week-16/" },
  { season: 2026, week: 16, team: "PIT", id: "00-0034771", name: "Mason Rudolph", pos: "QB", reported: "2026-12-21", source: "NFL.com",
    url: "https://www.nfl.com/news/nfl-news-roundup-latest-league-updates-from-monday-dec-21" },
];

/** Starting quarterbacks a coach has named for a week, for when the stored schedule still lists last week's starter. */
export const NAMED_STARTERS: readonly ReportedOut[] = [
  { season: 2026, week: 16, team: "PHI", id: "00-0038400", name: "Tanner McKee", pos: "QB", reported: "2026-12-22", source: "The Fantasy Footballers",
    url: "https://www.thefantasyfootballers.com/news/654665/tanner-mckee-set-to-start-thursday/" },
  { season: 2026, week: 16, team: "ARI", id: "00-0041561", name: "Carson Beck", pos: "QB", reported: "2026-12-21", source: "NFL.com",
    url: "https://www.nfl.com/news/nfl-news-roundup-latest-league-updates-from-monday-dec-21" },
];

/** Entries that still count: the team has filed no official report for that week. `reported` holds season|week|team keys. */
export function stillReported(reported: ReadonlySet<string>, list: readonly ReportedOut[] = REPORTED_OUT) {
  return list.filter((p) => !reported.has(`${p.season}|${p.week}|${p.team}`));
}

type Listed = { season: number; week: number; team: string; id: string; reportStatus: string | null };
/**
 * Marks reported absences as out for one week, the way an official report would, so player forecasts promote the next
 * man up. Same rule as the scores: an entry stops counting once that team has filed any designation for the week.
 */
export function withReportedOut<T extends Listed>(players: readonly T[], season: number, week: number, list: readonly ReportedOut[] = REPORTED_OUT): { players: T[]; early: ReportedOut[] } {
  const mine = list.filter((p) => p.season === season && p.week === week);
  if (!mine.length) return { players: [...players], early: [] };
  const filed = new Set(players.filter((p) => p.season === season && p.week === week && p.reportStatus).map((p) => `${season}|${week}|${p.team}`));
  const early = stillReported(filed, mine), out = new Set(early.map((p) => `${p.team}|${p.id}`));
  return { early, players: players.map((p) => (p.season === season && p.week === week && out.has(`${p.team}|${p.id}`) ? { ...p, reportStatus: "Out" } : p)) };
}

/** The quarterback named to start for each team this week, unless he is out himself. */
export function namedStarters(players: readonly { season: number; week: number; team: string; id: string; reportStatus: string | null; rosterStatus: string | null }[], season: number, week: number, list: readonly ReportedOut[] = NAMED_STARTERS): Map<string, string> {
  const row = new Map(players.filter((p) => p.season === season && p.week === week).map((p) => [`${p.team}|${p.id}`, p]));
  return new Map(list.filter((p) => p.season === season && p.week === week).flatMap((p) => {
    const now = row.get(`${p.team}|${p.id}`);
    return now && !["Out", "Doubtful"].includes(now.reportStatus ?? "") && now.rosterStatus !== "RES" ? [[p.team, p.id] as const] : [];
  }));
}
