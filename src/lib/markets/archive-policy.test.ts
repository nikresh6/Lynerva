import {describe,it,expect} from "vitest";
import {selectObservedRows,isInspectableOpportunity} from "./archive-policy";
import type {MarketOpportunity} from "./types";
const now=Date.parse("2026-12-09T04:30:00Z");
const row={canonical:{family:"receiving_yards",parseConfidence:"high"},recommendedSide:"yes",recommendedProbabilityBps:6500,executablePriceBps:5000,isLive:false,freshness:"stale"} as MarketOpportunity;
describe("saved board archive",()=>{it("does not erase legacy saved data without kickoff",()=>{expect(selectObservedRows([row],false,true,now)).toEqual({rows:[row],archived:true});expect(selectObservedRows([row],true,true,now).archived).toBe(true);expect(selectObservedRows([row],true,false,now).rows).toEqual([]);});it("does not promote old games or live observations",()=>{const old={...row,scheduledKickoffAt:"2026-12-08T18:00:00Z"},upcoming={...row,scheduledKickoffAt:"2026-12-10T18:00:00Z"};expect(selectObservedRows([old,upcoming],true,false,now)).toEqual({rows:[upcoming],archived:false});expect(isInspectableOpportunity({...row,isLive:true})).toBe(false);});});
