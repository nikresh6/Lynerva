import { describe,it,expect } from "vitest";
import { compactBoardRow,selectBoard,starKey,normalizedBoardQuery } from "./board-read-model";
import type { MarketOpportunity } from "./types";
function row(id:string,subject:string,score:number,edge:number,side:"yes"|"no"="yes"):MarketOpportunity{
 return { platform:"kalshi",platformMarketId:id,platformOutcomeId:null,canonical:{key:id,subject,family:"receiving_yards",statistic:"receiving_yards",direction:"over",threshold:10,matchup:"CHI-GB",parseConfidence:"high"}, model:{probabilityBps:7000,reliabilityBps:8000,version:"v",factors:["long explanation"],evidence:{last5Hits:4,last10Hits:7,seasonHits:7,seasonGames:10,sampleSize:10,recentValues:[10,20],recentGames:[]},components:{consensusProjection:20,consensusProbabilityBps:7000,statisticalProbabilityBps:6500,contextAdjustmentBps:0,projectionSourceCount:5,learnedCalibrationSample:0,learnedCalibrationActive:false,projectionSources:[{source:"a",value:20}]}},recommendedSide:side,recommendedProbabilityBps:7000,executablePriceBps:5000,edgeBps:edge,lynervaScore:score,freshness:"fresh",isLive:false,marketTitle:subject,eventTitle:"CHI-GB",outcomeLabel:subject,liquidityCents:10000} as unknown as MarketOpportunity;
}
describe("compact board read model",()=>{
 it("retains numeric filter/sort and grouping parity while removing heavy detail",()=>{
  const rows=[row("a","Player A",95,100),row("b","Player B",80,500),row("c","Player B",79,400)];
  const compact=rows.map(compactBoardRow), params=new URLSearchParams("sort=edge&modelMin=50");
  expect(selectBoard(compact,params,false).opportunities.map(x=>x.platformMarketId)).toEqual(selectBoard(rows,params,false).opportunities.map(x=>x.platformMarketId));
  expect(selectBoard(compact,params,false).opportunities[0]?.platformMarketId).toBe("b");
  expect(compact[0]?.model.evidence.recentValues).toBeUndefined();
  expect(compact[0]?.model.components?.projectionSources).toBeUndefined();
  expect(JSON.stringify(compact).length).toBeLessThan(JSON.stringify(rows).length);
 });
 it("keeps all alternate rows and exact starred sides",()=>{
  const rows=[row("a","Player A",95,300),row("b","Player A",85,200),row("b","Player A",65,-100,"no")];
  const selected=selectBoard(rows,new URLSearchParams("sort=best"),false);
  expect(selected.totalGroups).toBe(1);expect(selected.opportunities.length).toBe(2);
  const starred=selectBoard(rows,new URLSearchParams({results:"1",stars:JSON.stringify([starKey(rows[2]!)])}),false);
  expect(starred.opportunities.map(x=>x.recommendedSide)).toEqual(["no"]);
 });
 it("normalizes unordered star and query keys without changing search semantics",()=>{
  expect(normalizedBoardQuery(new URLSearchParams({q:"Player",stars:'["b","a","a"]',board:"1"}))).toBe(normalizedBoardQuery(new URLSearchParams({board:"1",stars:'["a","b"]',q:"Player"})));
 });
});
