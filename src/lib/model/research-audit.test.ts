import {describe,it,expect} from "vitest";
import {auditScorecard,calibration,postgameContextSlices} from "./research-audit";
import type {ScorecardPick,WeeklyScorecard} from "./scorecard";
import {FEATURE_NAMES} from "./context-features";
const p={id:"p",trackingStatus:"locked",title:"Player Over 10 yards",result:"hit",probabilityBps:7500,executablePriceBps:5000,profitOnTen:10,frozenAt:"2026-12-06T17:55:00Z",settledAt:"2026-12-06T22:00:00Z"} as ScorecardPick;
describe("audit-only historical evaluation",()=>{
 it("separates recovered, previews, duplicates and invalid dates",()=>{const w={key:"w",expectedPicks:15,picks:[p,p,{...p,id:"recovered-x",reconstructed:true,result:"miss",profitOnTen:-10},{...p,id:"preview",trackingStatus:"slated"},{...p,id:"invalid",settledAt:"2026-12-05T17:00:00Z"}]} as WeeklyScorecard;const a=auditScorecard(w);expect(a.frozen.total).toBe(2);expect(a.frozen.metrics.count).toBe(1);expect(a.frozen.excluded).toBe(1);expect(a.recovered.metrics.hits).toBe(0);expect(a.previews).toBe(1);expect(a.duplicates).toBe(1);expect(a.frozen.grossDifference).toBe(0);});
 it("uses actual probabilities and preserves empty samples",()=>{expect(calibration([]).brier).toBeNull();const r=calibration([{probabilityBps:7500,outcome:1},{probabilityBps:7500,outcome:0}]);expect(r.brier).toBe(.3125);expect(r.expectedHits).toBe(1.5);});
 it("does not treat unknown weather as elevated wind or unpaired as paired",()=>{const f=FEATURE_NAMES.map(n=>n==="weatherMissing"||n==="wind"?1:0);const r={id:"a",cohortId:"g",capturedAt:1,kickoffAt:2,settledAt:3,observedAt:4,baselineBps:6000,challengerBps:null,versionId:null,outcome:0 as const,features:f};const slices=postgameContextSlices([r,r]);expect(slices.find(s=>s.label==="Weather: unknown")?.rows).toBe(1);expect(slices.find(s=>s.label==="Weather: elevated wind")?.rows).toBe(0);expect(slices.find(s=>s.label==="Weather: unknown")?.challenger.count).toBe(0);});
});
