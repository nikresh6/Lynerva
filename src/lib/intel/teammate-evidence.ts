import { teamFor } from "../design/teams";
import type { PlayerIntel } from "./types";
const canon = (team: string) => teamFor(team)?.code ?? team.toUpperCase();
const membership = new Set(["ACT", "INA", "RES", "PUP", "DEV", "RSN", "SUS", "EXE"]);
export type RosterRow = { id: string; team: string; status: string | null };
/** A missing record, conflicting teams, or a non-roster status is not proof of membership. */
export function rosterTeams(rows: readonly RosterRow[]): Record<string,string> {
  const teams = new Map<string,Set<string>>();
  for (const row of rows) {
    if (!row.id || !teamFor(row.team) || !membership.has(row.status ?? "")) continue;
    const set = teams.get(row.id) ?? new Set<string>(); set.add(canon(row.team)); teams.set(row.id,set);
  }
  return Object.fromEntries([...teams].filter(([,v])=>v.size===1).map(([id,v])=>[id,[...v][0]!]));
}
export function isTeammate(current: Readonly<Record<string,string|null>>, id:string, team:string):boolean {
  return typeof current[id] === "string" && canon(current[id]!) === canon(team);
}
export function wasRostered(status:string|null, active:boolean):boolean { return active || membership.has(status ?? ""); }
/** The same game and team only; contradictory rows or absent records supply no evidence. */
export function teammateParticipation<T extends {id:string;gameId:string;team:string;active:boolean;rosterStatus:string|null}>(rows:readonly T[],id:string,gameId:string,team:string):"with"|"without"|null {
  const matches=rows.filter(r=>r.id===id&&r.gameId===gameId&&canon(r.team)===canon(team)&&wasRostered(r.rosterStatus,r.active));
  if(!matches.length || matches.some(r=>r.active!==matches[0]!.active))return null;
  return matches[0]!.active?"with":"without";
}
/** Stored predictions stay immutable. Remove unverified current-teammate claims at display time. */
export function displayTeammates(p: PlayerIntel, current: Readonly<Record<string,string|null>>): PlayerIntel {
  const withWithout = p.withWithout.filter(w=>isTeammate(current,w.id,p.team));
  const allowedNames = new Set(withWithout.map(w=>w.name));
  return {...p,withWithout,series:p.series.map(w=>({...w,missing:p.teammateEvidenceVersion===1?w.missing.filter(n=>allowedNames.has(n)):[]})),findings:p.findings.filter(f=>!f.id.startsWith("teammate-") || allowedNames.has(String(f.values.teammate??"")))};
}
