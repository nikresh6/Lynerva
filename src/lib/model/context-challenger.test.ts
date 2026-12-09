import {describe,it,expect} from "vitest";
import {FEATURE_NAMES,FEATURE_VERSION} from "./context-features";
import {fitContext,predictContext,compareProspective,type ResearchRow} from "./context-challenger";
const now=Date.parse("2026-12-08T18:00:00Z");
const features=FEATURE_NAMES.map((_,i)=>i===0?1:0);
function row(i:number):ResearchRow{
 const kickoffAt=now-(5+Math.floor(i/40)*7)*86400000+(i%20)*60000;
 return {id:String(i),cohortId:"g"+Math.floor(i/5),kickoffAt,capturedAt:kickoffAt-3600000,settledAt:kickoffAt+4*3600000,observedAt:kickoffAt+5*3600000,baselineBps:7000,challengerBps:5000,versionId:"v",outcome:(i%2) as 0|1,features};
}
describe("prospective context challenger",()=>{
 it("requires independent games and historical weeks and learns without future outcomes",()=>{
  expect(fitContext(Array.from({length:20},(_,i)=>row(i)),now)).toBeNull();
  const rows=Array.from({length:200},(_,i)=>row(i));
  const fit=fitContext(rows,now)!;expect(fit.featureVersion).toBe(FEATURE_VERSION);expect(fit.trainRows).toBe(200);
  expect(fit.trainUntil).toBeLessThan(now);
  expect(predictContext(7000,features,fit)).toBeLessThan(7000);
  expect(fitContext([...rows,{...row(999),observedAt:now+1}],now)).toEqual(fit);
 });
 it("deduplicates and never treats unpaired baseline rows as a held-out result",()=>{
  const rows=Array.from({length:240},(_,i)=>row(i));
  const report=compareProspective([...rows,rows[0]!,{...row(888),challengerBps:null}]);
  expect(report.rows).toBe(240);expect(report.challengerBrier).toBeLessThan(report.baselineBrier!);
  expect(report.weeks).toBeGreaterThanOrEqual(4);expect(report.reviewEligible).toBe(true);
 });
 it("refuses tiny samples and malformed weights",()=>{
  expect(compareProspective([row(0)]).reviewEligible).toBe(false);
  expect(predictContext(7000,features,{featureVersion:FEATURE_VERSION,weights:[NaN],trainedAt:now,trainRows:200,trainGames:40,trainWeeks:4,trainUntil:now-1})).toBeNull();
 });
});
