// Kalshi game fantasy markets settle on Sleeper default PPR.
// Reconstructed points omit rare events when a provider does not project them.
export const FANTASY_POINT_SOURCES = ["sleeper", "espn", "fantasypros", "cbs", "rotoballer"] as const;

export interface FantasyProjectionStats {
  position?: "QB" | "RB" | "WR" | "TE" | "K";
  fantasyPpr?: number;
  passingYards?: number;
  passingTouchdowns?: number;
  passingInterceptions?: number;
  rushingYards?: number;
  rushingTouchdowns?: number;
  receptions?: number;
  receivingYards?: number;
  receivingTouchdowns?: number;
  fumblesLost?: number;
  twoPointConversions?: number;
  specialTeamsTouchdowns?: number;
  fieldGoalsUnder40?: number;
  fieldGoals40To49?: number;
  fieldGoals50Plus?: number;
  fieldGoalsMissed?: number;
  extraPointsMade?: number;
  extraPointsMissed?: number;
}
export function projectSleeperPpr(s: FantasyProjectionStats): number | null {
  if (typeof s.fantasyPpr === "number" && Number.isFinite(s.fantasyPpr)) return s.fantasyPpr;
  const required = s.position === "QB" ? [s.passingYards, s.passingTouchdowns, s.passingInterceptions, s.rushingYards, s.rushingTouchdowns] :
    s.position === "RB" ? [s.rushingYards, s.rushingTouchdowns, s.receptions, s.receivingYards, s.receivingTouchdowns] :
    s.position === "WR" || s.position === "TE" ? [s.receptions, s.receivingYards, s.receivingTouchdowns] :
    s.position === "K" ? [s.fieldGoalsUnder40, s.fieldGoals40To49, s.fieldGoals50Plus, s.extraPointsMade] : [];
  if (!required.length || required.some(value => !Number.isFinite(value))) return null;
  const groups = [[s.passingYards,s.passingTouchdowns,s.passingInterceptions],[s.rushingYards,s.rushingTouchdowns],[s.receivingYards,s.receivingTouchdowns,s.receptions]];
  if (groups.some(group => group.some(value => value !== undefined) && group.some(value => !Number.isFinite(value)))) return null;
  const terms: Array<[number | undefined, number]> = [
    [s.passingYards,.04],[s.passingTouchdowns,4],[s.passingInterceptions,-1],
    [s.rushingYards,.1],[s.rushingTouchdowns,6],[s.receivingYards,.1],[s.receivingTouchdowns,6],[s.receptions,1],
    [s.fumblesLost,-2],[s.twoPointConversions,2],[s.specialTeamsTouchdowns,6],
    [s.fieldGoalsUnder40,3],[s.fieldGoals40To49,4],[s.fieldGoals50Plus,5],[s.fieldGoalsMissed,-1],[s.extraPointsMade,1],[s.extraPointsMissed,-1],
  ];
  if (terms.some(([value]) => value !== undefined && !Number.isFinite(value))) return null;
  return terms.reduce((total,[value,weight]) => total + (value ?? 0) * weight, 0);
}
