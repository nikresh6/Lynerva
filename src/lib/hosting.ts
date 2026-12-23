/**
 * True on a web host. Vercel sets its own flag; any other host sets HUDDLEMARK_HOSTED=1.
 * A host never runs jobs. It shows results this Mac computed and sent with scripts/site-publish.ts.
 */
export const hosted = (env: Record<string, string | undefined> = process.env) => Boolean(env.VERCEL) || env.HUDDLEMARK_HOSTED === "1";

/** What scripts/site-publish.ts writes for a host, besides copies of the stored artifacts. */
export const SITE_KEYS = {
  /** Injuries, rosters and player tracking. On this Mac it is the collector's report file. */
  players: "site:players",
  /** Graded player forecasts. On this Mac they are the collector's grade files. */
  grades: "site:grades",
  /** The collector's score week. On this Mac it is a file too. */
  scores: "site:scores",
  /** Changes whenever anything above, or any copied artifact, changed. */
  revision: "site:revision",
} as const;

/** Kept pages that sort games into upcoming and started. The publisher asks for these again after a kickoff. */
export const KICKOFF_PAGES = ["/", "/discover", "/analytics/matchups", "/analytics/simulator", "/analytics/forecasts", "/fantasy", "/bet-lab", "/watchlist"];

/** Everything a host keeps from the database carries this tag, so one call after a publish clears it. */
export const SITE_TAG = "site";
