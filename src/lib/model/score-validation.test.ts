import {describe,it,expect} from "vitest";
import {scoreValidation} from "./score-validation";
import type {WeeklyScorecard,ScorecardPick} from "./scorecard";
const p={id:"a",score:91,result:"hit",trackingStatus:"locked",probabilityBps:7000,frozenAt:"2026-12-06T18:00:00Z",settledAt:"2026-12-06T22:00:00Z"} as ScorecardPick;
describe("historical score bands",()=>{it("counts frozen outcomes once and excludes recovered, previews and impossible dates",()=>{const weeks=[{key:"w",picks:[p,p,{...p,id:"recovered-1",reconstructed:true},{...p,id:"b",trackingStatus:"candidate"},{...p,id:"c",settledAt:"2026-12-05T22:00:00Z"},{...p,id:"d",score:72,result:"miss"}]}] as WeeklyScorecard[];const bands=scoreValidation(weeks);expect(bands[4]?.records).toBe(1);expect(bands[4]?.metrics.hits).toBe(1);expect(bands[2]?.metrics.hits).toBe(0);expect(bands.reduce((n,b)=>n+b.records,0)).toBe(2);});});
