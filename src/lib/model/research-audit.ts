import type {ScorecardPick,WeeklyScorecard} from "./scorecard";
import type {ResearchRow} from "./context-challenger";
import {FEATURE_NAMES} from "./context-features";
const valid=(p:number)=>Number.isFinite(p)&&p>=0&&p<=10000;
export function calibration(rows:{probabilityBps:number;outcome:0|1}[]){
 const accepted=rows.filter(r=>valid(r.probabilityBps)&&(r.outcome===0||r.outcome===1));
 const buckets=Array.from({length:10},(_,i)=>({lower:i*10,upper:(i+1)*10,count:0,forecastSum:0,hits:0}));
 let brier=0,loss=0,expected=0,hits=0;
 for(const r of accepted){const p=r.probabilityBps/10000,q=Math.max(.000001,Math.min(.999999,p)),y=r.outcome;brier+=(p-y)**2;loss-=y*Math.log(q)+(1-y)*Math.log(1-q);expected+=p;hits+=y;const b=buckets[Math.min(9,Math.floor(p*10))]!;b.count++;b.forecastSum+=p;b.hits+=y;}
 const n=accepted.length,bins=buckets.filter(b=>b.count).map(b=>({lower:b.lower,upper:b.upper,count:b.count,meanForecast:b.forecastSum/b.count,observedRate:b.hits/b.count}));
 return {count:n,hits,expectedHits:expected,brier:n?brier/n:null,logLoss:n?loss/n:null,meanForecast:n?expected/n:null,observedRate:n?hits/n:null,calibrationError:n?bins.reduce((s,b)=>s+b.count*Math.abs(b.meanForecast-b.observedRate),0)/n:null,bins};
}
function provenance(p:ScorecardPick){if(p.reconstructed||p.trackingStatus==="reconstructed"||p.id.startsWith("recovered-"))return "recovered";if(p.trackingStatus==="locked")return "frozen";if(p.trackingStatus==="slated"||p.trackingStatus==="candidate")return "preview";return "unknown";}
function summarize(picks:ScorecardPick[]){
 const rows=picks.filter(p=>(p.result==="hit"||p.result==="miss")&&valid(p.probabilityBps)&&p.executablePriceBps>0&&p.executablePriceBps<10000&&Number.isFinite(Date.parse(p.frozenAt))&&Number.isFinite(Date.parse(p.settledAt??""))&&Date.parse(p.settledAt!)>=Date.parse(p.frozenAt));
 const metrics=calibration(rows.map(p=>({probabilityBps:p.probabilityBps,outcome:p.result==="hit"?1:0})));
 const gross=rows.reduce((s,p)=>s+(p.result==="hit"?10*(10000/p.executablePriceBps-1):-10),0);
 const pending=picks.filter(p=>p.result==="pending").length,sideCounts={over:0,under:0,other:0};
 for(const p of picks){if(/\bover\b/i.test(p.title))sideCounts.over++;else if(/\bunder\b/i.test(p.title))sideCounts.under++;else sideCounts.other++;}
 return {total:picks.length,pending,excluded:picks.length-rows.length-pending,metrics,sideCounts,grossHypothetical:gross,grossDifference:gross-rows.reduce((s,p)=>s+(p.profitOnTen??0),0),fees:"not measured",fillability:"not verified"};
}
export function auditScorecard(week:WeeklyScorecard){
 const ids=new Set<string>(),picks:ScorecardPick[]=[];let duplicates=0;
 for(const p of week.picks){if(ids.has(p.id)){duplicates++;continue;}ids.add(p.id);picks.push(p);}
 const frozen=picks.filter(p=>provenance(p)==="frozen"),recovered=picks.filter(p=>provenance(p)==="recovered");
 return {key:week.key,frozen:summarize(frozen),recovered:summarize(recovered),unknown:picks.filter(p=>provenance(p)==="unknown").length,previews:picks.filter(p=>provenance(p)==="preview").length,duplicates,unfilled:Math.max(0,(week.expectedPicks??0)-frozen.length-recovered.length),expected:week.expectedPicks??null};
}
export function postgameContextSlices(rows:ResearchRow[]){
 const unique=new Map<string,ResearchRow>();for(const r of rows)if(r.capturedAt<r.kickoffAt&&r.kickoffAt<=r.settledAt&&r.settledAt<=r.observedAt&&valid(r.baselineBps)&&(r.outcome===0||r.outcome===1))unique.set(r.id,r);
 const clean=[...unique.values()],value=(r:ResearchRow,n:typeof FEATURE_NAMES[number])=>r.features[FEATURE_NAMES.indexOf(n)]??NaN;
 const checks:[string,(r:ResearchRow)=>boolean][]=[["Weather: elevated wind",r=>value(r,"weatherMissing")===0&&value(r,"wind")>=20/30],["Weather: unknown",r=>value(r,"weatherMissing")===1],["Workload: declining snap share",r=>value(r,"snapMissing")===0&&value(r,"snapTrend")<=-.15],["Workload: unknown",r=>value(r,"snapMissing")===1],["Same-role injury reports",r=>value(r,"injuryMissing")===0&&value(r,"sameRoleInjuries")>0],["Prior team differs",r=>value(r,"teamHistoryMissing")===0&&value(r,"teamChange")===1],["Fantasy points",r=>value(r,"fantasy")===1],["Passing",r=>value(r,"passing")===1],["Rushing",r=>value(r,"rushing")===1],["Receiving",r=>value(r,"receiving")===1]];
 return checks.map(([label,test])=>{const selected=clean.filter(test),games=new Set(selected.map(r=>r.cohortId)).size,paired=selected.filter(r=>r.versionId&&r.challengerBps!==null&&valid(r.challengerBps));return {label,rows:selected.length,games,baseline:calibration(selected.map(r=>({probabilityBps:r.baselineBps,outcome:r.outcome}))),pairedBaseline:calibration(paired.map(r=>({probabilityBps:r.baselineBps,outcome:r.outcome}))),challenger:calibration(paired.map(r=>({probabilityBps:r.challengerBps!,outcome:r.outcome}))),sufficient:selected.length>=30&&games>=10};});
}
