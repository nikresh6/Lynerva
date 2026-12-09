import type {MarketOpportunity} from "./types";
import {resultsPickKey} from "@/lib/model/results-pick-key";
export const observationKey=(m:MarketOpportunity)=>resultsPickKey({platform:m.platform,platformMarketId:m.platformMarketId,platformOutcomeId:m.platformOutcomeId,side:m.recommendedSide});
export function observationGroupKey(m:MarketOpportunity){const v=m.canonical;return v?[v.matchup,v.family,v.subject,v.statistic??"",m.recommendedSide??""].join(":"):observationKey(m);}
export function groupObservations(rows:MarketOpportunity[],individual=false){
 const groups=new Map<string,MarketOpportunity[]>(),seen=new Set<string>();
 for(const row of rows){const identity=observationKey(row);if(seen.has(identity))continue;seen.add(identity);const key=individual?identity:observationGroupKey(row);const lines=groups.get(key)??[];lines.push(row);groups.set(key,lines);}
 return [...groups].map(([key,lines])=>({key,lines,best:lines[0]!}));
}
