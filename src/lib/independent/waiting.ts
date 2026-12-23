/**
 * Rosters for a new week arrive after the last game ends. Until they do, a weekly job would build an empty week,
 * and publishing that would wipe the finished one off the pages. Both forecast jobs ask here before publishing.
 */
export function waitForRosters(players: number, season: number, week: number, log: (line: string) => void) {
  if (players > 0) return null;
  log(`waiting for rosters: ${season} week ${week} has none yet`);
  return { status: "waiting" as const, reason: "No rosters for the week yet.", season, week };
}
