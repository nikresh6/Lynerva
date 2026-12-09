import {describe,it,expect} from "vitest";
import {extractContextFeatures,FEATURE_NAMES} from "./context-features";
import type {MarketOpportunity} from "@/lib/markets/types";
import type {DailyContext} from "@/lib/nfl/context-daily";
const capture="2026-12-13T16:00:00.000Z",kickoff="2026-12-13T18:00:00.000Z",contextAt="2026-12-13T15:55:00.000Z",dailyAt="2026-12-13T09:00:00.000Z";
const market={canonical:{subject:"Test Player",family:"rushing_yards",direction:"over",matchup:"CHI-GB"},model:{probabilityBps:6500,components:{projectionSourceCount:5,contextAdjustmentBps:0}},modelObservation:{capturedAt:capture,kickoffAt:kickoff}} as unknown as MarketOpportunity;
const ctx={capturedAt:contextAt,game:{home:"CHI",away:"GB",kickoffAt:kickoff},weather:{status:"available",data:{indoor:false,exposure:"exposed",observedAt:contextAt,weather:{windMph:24,precipitationProbability:80,temperatureF:26}}},injury:{status:"available",observedAt:contextAt,rows:[{team:"CHI",player:"Other Back",status:"Out"}]},daily:{id:"d",observedAt:dailyAt}};
const daily:DailyContext={capturedAt:dailyAt,depth:{status:"available",rows:[{team:"CHI",player:"Test Player",gsis:"1",position:"RB",slot:"RB",rank:2,sourceAt:dailyAt},{team:"CHI",player:"Other Back",gsis:"2",position:"RB",slot:"RB",rank:1,sourceAt:dailyAt}]},snaps:{status:"available",rows:[{team:"CHI",player:"Test Player",pfrId:"p",gameId:"g1",week:12,snaps:20,pct:.3},{team:"CHI",player:"Test Player",pfrId:"p",gameId:"g2",week:11,snaps:30,pct:.4},{team:"CHI",player:"Test Player",pfrId:"p",gameId:"g3",week:10,snaps:50,pct:.8},{team:"CHI",player:"Test Player",pfrId:"p",gameId:"g4",week:9,snaps:40,pct:.7}]},history:{status:"available",rows:[{player_id:"1",team:"GB",opponent:"CHI",kickoff_at:"2026-12-06T18:00:00Z",game_id:"g1",rushing_attempts:15}]}};
const feature=(v:number[]|null,name:typeof FEATURE_NAMES[number])=>v?.[FEATURE_NAMES.indexOf(name)];
describe("as-of context features",()=>{
 it("extracts genuine weather, depth, falling workload, roster change and injuries",()=>{
  const v=extractContextFeatures(market,ctx,daily);
  expect(feature(v,"wind")).toBeCloseTo(.8);expect(feature(v,"depthRank")).toBeCloseTo(1/3);expect(feature(v,"snapTrend")).toBeCloseTo(-.4);expect(feature(v,"sameRoleInjuries")).toBe(.5);expect(feature(v,"teamChange")).toBe(1);
 });
 it("rejects future context and marks missing or ambiguous inputs",()=>{
  expect(extractContextFeatures(market,{...ctx,capturedAt:kickoff},daily)).toBeNull();
  const unknown=extractContextFeatures(market,{...ctx,weather:{status:"unavailable",data:null}},null);
  expect(feature(unknown,"weatherMissing")).toBe(1);expect(feature(unknown,"depthMissing")).toBe(1);expect(feature(unknown,"injuryMissing")).toBe(1);
  const ambiguous={...daily,depth:{...daily.depth,rows:[...daily.depth.rows,{...daily.depth.rows[0]!,team:"GB",gsis:"other"}]}};
  expect(feature(extractContextFeatures(market,ctx,ambiguous),"depthMissing")).toBe(1);
 });
});
