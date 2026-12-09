import {describe,it,expect} from "vitest";
import {groupObservations} from "./group-observations";
import type {MarketOpportunity} from "./types";
const row=(i:number,subject="Fixture Player")=>({platform:"kalshi",platformMarketId:"KXNFLRECYDS-26DEC13LARSF-PLAYER-"+i,platformOutcomeId:null,recommendedSide:"yes",isLive:false,canonical:{matchup:"LAR-SF",family:"receiving_yards",statistic:"receiving_yards",subject,threshold:i},lynervaScore:99-i}) as MarketOpportunity;
describe("restored grouped board",()=>{it("renders eight alternate lines as one group and preserves ranked best row",()=>{const rows=[...Array.from({length:8},(_,i)=>row(i+1)),row(9,"Other Player")];const g=groupObservations(rows);expect(g.length).toBe(2);expect(g[0]?.lines.length).toBe(8);expect(g[0]?.best).toBe(rows[0]);expect(groupObservations([...rows,rows[0]!]).length).toBe(2);expect(groupObservations(rows,true).length).toBe(9);});});
