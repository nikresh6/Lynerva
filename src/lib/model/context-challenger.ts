import { FEATURE_NAMES,FEATURE_VERSION,type ContextFeatures } from "./context-features";
export type ResearchRow={id:string;cohortId:string;capturedAt:number;kickoffAt:number;observedAt:number;settledAt:number;baselineBps:number;challengerBps:number|null;versionId:string|null;outcome:0|1;features:ContextFeatures};
export type ContextVersion={featureVersion:string;weights:number[];trainedAt:number;trainRows:number;trainGames:number;trainWeeks:number;trainUntil:number};
export const MIN_TRAIN_ROWS=150,MIN_TRAIN_GAMES=20,MIN_TRAIN_WEEKS=3;
export const MIN_TEST_ROWS=200,MIN_TEST_GAMES=30,MIN_TEST_WEEKS=4;
const WEEK=7*86400000;
export function weekBucket(t:number){return Math.floor((t-4*86400000)/WEEK);}
const valid=(x:number)=>Number.isFinite(x)&&x>=0&&x<=10000;
const logit=(bps:number)=>{const p=Math.max(.005,Math.min(.995,bps/10000));return Math.log(p/(1-p));};
const sigmoid=(z:number)=>1/(1+Math.exp(-Math.max(-30,Math.min(30,z))));
export function validFeatures(features:unknown):features is ContextFeatures{return Array.isArray(features)&&features.length===FEATURE_NAMES.length&&features.every(x=>typeof x==="number"&&Number.isFinite(x)&&Math.abs(x)<=4);}
export function predictContext(baselineBps:number,features:ContextFeatures,version:ContextVersion|null):number|null{
 if(!version||version.featureVersion!==FEATURE_VERSION||!valid(baselineBps)||!validFeatures(features)||!validFeatures(version.weights))return null;
 // Residual adjustment bounded in log-odds, not a fixed probability bump.
 const delta=features.reduce((sum,x,i)=>sum+x*version.weights[i]!,0);
 return Math.round(10000*sigmoid(logit(baselineBps)+Math.max(-.75,Math.min(.75,delta))));
}
export function fitContext(rows:ResearchRow[],asOf:number):ContextVersion|null{
 const unique=new Map<string,ResearchRow>();
 for(const r of rows)if(r.capturedAt<r.kickoffAt&&r.kickoffAt<=r.settledAt&&r.settledAt<=r.observedAt&&r.observedAt<asOf&&valid(r.baselineBps)&&validFeatures(r.features)&&(r.outcome===0||r.outcome===1))unique.set(r.id,r);
 const train=[...unique.values()].toSorted((a,b)=>a.kickoffAt-b.kickoffAt||a.id.localeCompare(b.id));
 const games=new Set(train.map(r=>r.cohortId)),weeks=new Set(train.map(r=>weekBucket(r.kickoffAt)));
 if(train.length<MIN_TRAIN_ROWS||games.size<MIN_TRAIN_GAMES||weeks.size<MIN_TRAIN_WEEKS||new Set(train.map(r=>r.outcome)).size<2)return null;
 const gameCounts=new Map<string,number>();for(const r of train)gameCounts.set(r.cohortId,(gameCounts.get(r.cohortId)??0)+1);
 const weights=FEATURE_NAMES.map(()=>0);
 // Deterministic full-batch, L2-regularized logistic offset. Equal game weight
 // prevents games with many correlated player contracts dominating the fit.
 for(let step=0;step<160;step++){
  const grad=weights.map(w=>.12*w);
  for(const r of train){
   const z=logit(r.baselineBps)+r.features.reduce((sum,x,i)=>sum+x*weights[i]!,0);
   const err=(sigmoid(z)-r.outcome)/(games.size*gameCounts.get(r.cohortId)!);
   for(let i=0;i<weights.length;i++)grad[i]+=err*r.features[i]!;
  }
  for(let i=0;i<weights.length;i++)weights[i]=Math.max(-.5,Math.min(.5,weights[i]!-.2*grad[i]!));
 }
 return {featureVersion:FEATURE_VERSION,weights,trainedAt:asOf,trainRows:train.length,trainGames:games.size,trainWeeks:weeks.size,trainUntil:Math.max(...train.map(r=>r.observedAt))};
}
function loss(p:number,y:number){const q=Math.max(.000001,Math.min(.999999,p/10000));return -(y*Math.log(q)+(1-y)*Math.log(1-q));}
export function compareProspective(rows:ResearchRow[]){
 const games=new Map<string,{base:number;challenger:number;bl:number;cl:number;n:number}>();
 const used=new Set<string>(),weeks=new Set<number>();
 let n=0,bs=0,cs=0,bl=0,cl=0;
 for(const r of rows){
  if(used.has(r.id)||!r.versionId||r.challengerBps===null||!valid(r.challengerBps)||!valid(r.baselineBps)||!(r.outcome===0||r.outcome===1)||!(r.capturedAt<r.kickoffAt&&r.kickoffAt<=r.settledAt&&r.settledAt<=r.observedAt))continue;
  used.add(r.id);weeks.add(weekBucket(r.kickoffAt));n++;
  const b=(r.baselineBps/10000-r.outcome)**2,c=(r.challengerBps/10000-r.outcome)**2,l1=loss(r.baselineBps,r.outcome),l2=loss(r.challengerBps,r.outcome);
  bs+=b;cs+=c;bl+=l1;cl+=l2;
  const g=games.get(r.cohortId)??{base:0,challenger:0,bl:0,cl:0,n:0};
  g.base+=b;g.challenger+=c;g.bl+=l1;g.cl+=l2;g.n++;games.set(r.cohortId,g);
 }
 const diffs=[...games.values()].map(g=>(g.base-g.challenger)/g.n);
 const mean=diffs.length?diffs.reduce((a,b)=>a+b,0)/diffs.length:null;
 const se=mean!==null&&diffs.length>1?Math.sqrt(diffs.reduce((s,x)=>s+(x-mean)**2,0)/(diffs.length-1)/diffs.length):null;
 const lower=mean!==null&&se!==null?mean-2.1*se:null;
 const sufficient=n>=MIN_TEST_ROWS&&games.size>=MIN_TEST_GAMES&&weeks.size>=MIN_TEST_WEEKS;
 return {rows:n,games:games.size,weeks:weeks.size,baselineBrier:n?bs/n:null,challengerBrier:n?cs/n:null,baselineLogLoss:n?bl/n:null,challengerLogLoss:n?cl/n:null,gameWeightedImprovement:mean,approxLowerBound:lower,reviewEligible:sufficient&&lower!==null&&lower>.002&&cl<bl&&cs<bs,status:!sufficient?"collecting":lower!==null&&lower>.002&&cl<bl&&cs<bs?"eligible-for-review":"not-validated"};
}
