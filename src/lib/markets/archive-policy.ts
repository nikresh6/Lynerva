import type {MarketOpportunity} from "./types";
export function isInspectableOpportunity(m:MarketOpportunity){
 return !!m.canonical&&m.canonical.family!=="moneyline"&&m.canonical.family!=="passing_interceptions"&&m.canonical.parseConfidence!=="low"&&m.recommendedSide!==null&&m.recommendedProbabilityBps!==null&&Number.isFinite(m.recommendedProbabilityBps)&&m.executablePriceBps!==null&&m.executablePriceBps>0&&m.executablePriceBps<10000&&!m.isLive;
}
// Archived records are observations, not current contracts. Never infer a kickoff
// from a closing date or assign a fabricated model timestamp to a legacy record.
export function selectObservedRows(rows:MarketOpportunity[],eligible:boolean,includeArchived:boolean,now:number){
 const upcoming=rows.filter(m=>!m.isLive&&!!m.scheduledKickoffAt&&Date.parse(m.scheduledKickoffAt)>now);
 if(eligible&&upcoming.length)return {rows:upcoming,archived:false};
 if(includeArchived)return {rows:rows.filter(isInspectableOpportunity),archived:true};
 return {rows:[],archived:true};
}
