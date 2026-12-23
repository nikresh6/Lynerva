/** Rows the independent model reads (from the derived tables in src/lib/history/build.ts). */

export const COUNTING = [
  "attempts", "completions", "passingYards", "passingTds", "interceptions",
  "carries", "rushingYards", "rushingTds", "targets", "receptions", "receivingYards", "receivingTds",
] as const;
export type Counting = (typeof COUNTING)[number];
export type StatLine = Record<Counting, number> & { airYards?: number };

export type TeamGame = {
  gameId: string;
  season: number;
  week: number;
  kickoff: number;
  team: string;
  opponent: string;
  home: boolean;
  final: boolean;
  /** Team totals; null until the game is final. */
  stats: StatLine | null;
  plays: number | null;
};

export type PlayerGame = {
  gameId: string;
  season: number;
  week: number;
  kickoff: number;
  team: string;
  opponent: string;
  home: boolean;
  final: boolean;
  id: string;
  name: string;
  position: string;
  rosterStatus: string | null;
  reportStatus: string | null;
  practiceStatus: string | null;
  /** Dressed for the game (or recorded an opportunity). Defines the conditional forecast; never a feature. */
  active: boolean;
  /** Inactive status is reliable for this week (2019 week 4 on). */
  statusReliable: boolean;
  yearsExp: number | null;
  draftNumber: number | null;
  /** Game statistics when final and active, otherwise null. */
  stats: StatLine | null;
};

export type Family = "receiving" | "rushing" | "passing";
export const FAMILY_STATS: Record<Family, Counting[]> = {
  receiving: ["targets", "receptions", "receivingYards", "receivingTds"],
  rushing: ["carries", "rushingYards", "rushingTds"],
  passing: ["attempts", "completions", "passingYards", "passingTds", "interceptions"],
};
export const FAMILY_POSITIONS: Record<Family, string[]> = {
  receiving: ["WR", "TE", "RB"],
  rushing: ["RB", "QB"],
  passing: ["QB"],
};
/** The opportunity that defines a family's share. */
export const OPPORTUNITY: Record<Family, Counting> = { receiving: "targets", rushing: "carries", passing: "attempts" };

export const weekIndex = (season: number, week: number) => season * 100 + week;
