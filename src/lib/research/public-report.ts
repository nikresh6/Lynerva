import type {WeeklyScorecard} from "@/lib/model/scorecard";
import {auditScorecard} from "@/lib/model/research-audit";
export type ReportKind="week"|"context";
export type ReportRef={kind:ReportKind;key:string};
export function reportRef(kind:string,key:string):ReportRef|null{
 if(typeof kind!=="string"||typeof key!=="string")return null;
 if(kind==="week"&&/^20\d{2}-week-(?:[1-9]|1\d|2[0-2])$/.test(key))return {kind,key};
 if(kind==="context"&&/^20\d{2}-\d{2}-\d{2}$/.test(key)){const t=Date.parse(key+"T00:00:00Z");if(Number.isFinite(t)&&new Date(t).toISOString().slice(0,10)===key)return {kind,key};}
 return null;
}
export const reportPath=(ref:ReportRef)=>"/research/"+ref.kind+"/"+ref.key;
export function reportTitle(ref:ReportRef){if(ref.kind==="context")return "Context research · "+ref.key;const [season,,week]=ref.key.split("-");return "NFL Week "+week+", "+season;}
export type PublicReport={ref:ReportRef;title:string;publishedAt:string;summary:string;metrics:{label:string;value:string}[];notes:string[];sections:{title:string;lines:string[]}[]};
type Audit=ReturnType<typeof auditScorecard>;
const int=(v:unknown)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0?v:null;
const number=(v:unknown)=>typeof v==="number"&&Number.isFinite(v)?v:null;
const textCount=(v:unknown)=>int(v)?.toString()??"Unavailable";
const score=(v:unknown)=>{const n=number(v);return n!==null&&n>=0?n.toFixed(3):"Unavailable";};
const record=(v:unknown)=>v&&typeof v==="object"?v as Record<string,unknown>:{};
function dateValid(s:string){return Number.isFinite(Date.parse(s))&&Date.parse(s)<=Date.now()+60000;}
export function publicWeek(ref:ReportRef,publishedAt:string,audit:unknown):PublicReport|null{
 if(ref.kind!=="week"||!dateValid(publishedAt))return null;
 const a=record(audit);if(a.key!==ref.key)return null;
 const f=record(a.frozen),r=record(a.recovered),m=record(f.metrics),rm=record(r.metrics);
 if(int(f.total)===null||int(r.total)===null||int(m.count)===null||int(rm.count)===null)return null;
 const summary=(v:Record<string,unknown>)=>{const x=record(v.metrics);return ["Records: "+textCount(v.total),"Date-valid binary results: "+textCount(x.count),"Hits: "+textCount(x.hits),"Expected hits: "+(number(x.expectedHits)?.toFixed(1)??"Unavailable"),"Pending: "+textCount(v.pending),"Excluded: "+textCount(v.excluded),"Brier score: "+score(x.brier),"Log loss: "+score(x.logLoss)];};
 return {ref,title:reportTitle(ref),publishedAt,summary:"A published audit of the selected weekly scorecard. Frozen and recovered records are shown separately.",metrics:[{label:"Frozen records",value:textCount(f.total)},{label:"Graded frozen",value:textCount(m.count)},{label:"Observed hits",value:textCount(m.hits)},{label:"Recovered records",value:textCount(r.total)}],notes:["This is a selected research sample, not a complete market evaluation.","Recovered records are descriptive only. Unfilled slots, previews and unknown provenance are not counted as frozen forecasts.","Actual execution, fillability and fees are unverified. No profit estimate or recommendation is shared."],sections:[{title:"Frozen evidence",lines:summary(f)},{title:"Recovered evidence",lines:summary(r)},{title:"Coverage",lines:["Expected slots: "+textCount(a.expected),"Unfilled slots: "+textCount(a.unfilled),"Previews excluded: "+textCount(a.previews),"Unknown provenance: "+textCount(a.unknown),"Duplicates excluded: "+textCount(a.duplicates)]}]};
}
export function publicWeekFromCard(ref:ReportRef,publishedAt:string,card:WeeklyScorecard){if(card.key!==ref.key)return null;return publicWeek(ref,publishedAt,auditScorecard(card) satisfies Audit);}
export function publicContext(ref:ReportRef,publishedAt:string,input:unknown):PublicReport|null{
 const p=record(input),r=record(p.comparison);
 if(ref.kind!=="context"||!dateValid(publishedAt)||publishedAt.slice(0,10)!==ref.key||p.mode!=="shadow-only"||int(p.total)===null||int(p.settled)===null)return null;
 return {ref,title:reportTitle(ref),publishedAt,summary:"Prospective evaluation of the experimental context-aware model against the existing baseline. Production rankings are unchanged.",metrics:[{label:"Frozen observations",value:textCount(p.total)},{label:"Binary outcomes",value:textCount(p.settled)},{label:"Prospective pairs",value:textCount(r.rows)},{label:"Test games",value:textCount(r.games)}],sections:[{title:"Paired forecast accuracy",lines:["Baseline Brier: "+score(r.baselineBrier),"Challenger Brier: "+score(r.challengerBrier),"Baseline log loss: "+score(r.baselineLogLoss),"Challenger log loss: "+score(r.challengerLogLoss),"Test weeks: "+textCount(r.weeks)]},{title:"Validation status",lines:[r.reviewEligible===true?"Review threshold met; not automatically promoted.":"Not validated for promotion.","Minimum gate: 200 pairs, 30 games, 4 weeks and paired improvement."]}],notes:["Only later, frozen predictions with binary outcomes are evaluated together.","Unsettled and scalar outcomes are not fabricated. Smaller samples are inconclusive.","This report evaluates forecast accuracy, not profitability."]};
}
