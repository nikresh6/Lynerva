/** The statistics Huddlemark can describe, grouped so unlike statistics are never ranked together. */
export type StatId =
  | "passingYards" | "passingTouchdowns" | "passingInterceptions" | "passingAttempts"
  | "rushingYards" | "rushingTouchdowns" | "rushingAttempts"
  | "receivingYards" | "receptions" | "targets" | "receivingTouchdowns";
export type StatGroup = "passing" | "rushing" | "receiving";

export type StatInfo = {
  id: StatId; label: string; unit: string; group: StatGroup;
  /** A game counts for this statistic only when this opportunity column is above zero. */
  gate: StatId; decimals: number;
};

const info = (id: StatId, label: string, unit: string, group: StatGroup, gate: StatId, decimals = 1): StatInfo => ({ id, label, unit, group, gate, decimals });

export const STATS: Record<StatId, StatInfo> = {
  passingYards: info("passingYards", "Passing yards", "yards", "passing", "passingAttempts"),
  passingTouchdowns: info("passingTouchdowns", "Passing touchdowns", "touchdowns", "passing", "passingAttempts", 2),
  passingInterceptions: info("passingInterceptions", "Interceptions", "interceptions", "passing", "passingAttempts", 2),
  passingAttempts: info("passingAttempts", "Pass attempts", "attempts", "passing", "passingAttempts"),
  rushingYards: info("rushingYards", "Rushing yards", "yards", "rushing", "rushingAttempts"),
  rushingTouchdowns: info("rushingTouchdowns", "Rushing touchdowns", "touchdowns", "rushing", "rushingAttempts", 2),
  rushingAttempts: info("rushingAttempts", "Carries", "carries", "rushing", "rushingAttempts"),
  receivingYards: info("receivingYards", "Receiving yards", "yards", "receiving", "targets"),
  receptions: info("receptions", "Receptions", "catches", "receiving", "targets"),
  targets: info("targets", "Targets", "targets", "receiving", "targets"),
  receivingTouchdowns: info("receivingTouchdowns", "Receiving touchdowns", "touchdowns", "receiving", "targets", 2),
};

export const STAT_IDS = Object.keys(STATS) as StatId[];
export const isStatId = (value: string): value is StatId => Object.hasOwn(STATS, value);
export const GROUPS: { id: StatGroup; label: string }[] = [
  { id: "passing", label: "Passing" }, { id: "rushing", label: "Rushing" }, { id: "receiving", label: "Receiving" },
];
export const statsIn = (group: StatGroup) => STAT_IDS.filter((id) => STATS[id].group === group);

/** Positions that make sense to list for each group. FB counts as RB. */
export const GROUP_POSITIONS: Record<StatGroup, string[]> = {
  passing: ["QB"], rushing: ["RB", "QB", "WR", "TE"], receiving: ["WR", "TE", "RB"],
};
export const normalizePosition = (position: string | null) => (position === "FB" ? "RB" : position);

export const STAT_COLUMNS: StatId[] = STAT_IDS;
