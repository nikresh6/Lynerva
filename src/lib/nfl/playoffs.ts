/**
 * The playoffs, in one place. nflverse numbers them as weeks 19 to 22 and labels them WC, DIV, CON and SB (or POST).
 *
 * The models were fitted on regular-season games only. This season's playoff games count as recent form, so a team in
 * the divisional round is judged on its wild card game too. Earlier playoffs stay out, as they were when the models
 * were fitted, so no regular-season forecast changes.
 */
export const LAST_REGULAR_WEEK = 18;
export const LAST_WEEK = 22;
/** The last day any job may run: the Super Bowl is February 14, 2027, and its results need a day or two. */
export const SEASON_ENDS = "2027-02-18";

const ROUNDS: Record<number, string> = { 19: "Wild card round", 20: "Divisional round", 21: "Conference championships", 22: "Super Bowl" };
/** "Week 16", or the name of the playoff round. */
export const weekName = (week: number | string | null | undefined) => (week == null || week === "" ? "Week ?" : ROUNDS[Number(week)] ?? `Week ${week}`);
/** Inside a sentence: "week 16", "the wild card round", "the Super Bowl". */
export const weekWords = (week: number | string | null | undefined) => {
  const round = week == null ? undefined : ROUNDS[Number(week)];
  return !round ? `week ${week ?? "?"}` : `the ${Number(week) === 22 ? round : round.toLowerCase()}`;
};

/** An NFL season is named for the year it starts in. January and February belong to the year before. */
export const nflSeason = (now = new Date()) => (now.getUTCMonth() < 6 ? now.getUTCFullYear() - 1 : now.getUTCFullYear());
/** The season whose playoffs count. A study of a past season sets it by hand. */
const playoffSeason = () => Number(process.env.HUDDLEMARK_STUDY_SEASON) || nflSeason();

/** SQL for "a regular-season game, or a playoff game of this season". The table needs a `season` column. */
export const countedGames = (column: "game_type" | "season_type", season = playoffSeason()) => `(${column} = 'REG' OR (season = ${season} AND ${column} <> 'PRE'))`;

/** Starters rest in the last regular-season weeks and the share model learned that. They do not rest in the playoffs. */
export const effortWeek = (week: number) => (week > LAST_REGULAR_WEEK ? 16 : week);
