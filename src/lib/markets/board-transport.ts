import type {MarketOpportunity} from "./types";
// Keep the original card's inputs; heavy arrays and explanations stay in the
// immutable saved snapshot and are read only when a player detail opens.
export function compactBoardRow(row:MarketOpportunity):MarketOpportunity{
 const {recentValues:_values,recentGames:_games,...evidence}=row.model.evidence;
 const x=row.model.components;
 const components=x?{...x,projectionSources:undefined,gameProjectionSources:undefined,gameProjectionSourceWeights:undefined,moneylineInjuryScenarios:undefined,teammateContextNotes:undefined,injurySources:undefined}:undefined;
 return {...row,resolutionRules:null,model:{...row.model,evidence,components,factors:[]}};
}
export const BOARD_GROUPS=12;
export function boardGroupLimit(value:string|null){return Math.min(300,Math.max(BOARD_GROUPS,Math.floor(Number(value)||BOARD_GROUPS)));}
export function isSavedOnly(fetchedAt:string,now=Date.now(),stale=false){const time=Date.parse(fetchedAt);return stale||!Number.isFinite(time)||time>now+60000||now-time>=10*60_000;}
