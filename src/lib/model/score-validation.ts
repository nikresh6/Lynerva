import type {WeeklyScorecard} from "./scorecard";
import {calibration} from "./research-audit";
export function scoreValidation(weeks:WeeklyScorecard[]){
 const ids=new Set<string>();const rows=weeks.flatMap(w=>w.picks.map(p=>({week:w.key,p}))).filter(({p})=>{
  if(ids.has(p.id)||p.reconstructed||p.id.startsWith("recovered-")||p.trackingStatus!=="locked"||(p.result!=="hit"&&p.result!=="miss")||!Number.isFinite(p.score)||p.score<0||p.score>100||!Number.isFinite(p.probabilityBps)||p.probabilityBps<0||p.probabilityBps>10000||!Number.isFinite(Date.parse(p.frozenAt))||!Number.isFinite(Date.parse(p.settledAt??""))||Date.parse(p.settledAt!)<Date.parse(p.frozenAt))return false;
  ids.add(p.id);return true;
 });
 return [{lo:0,hi:59},{lo:60,hi:69},{lo:70,hi:79},{lo:80,hi:89},{lo:90,hi:100}].map(({lo,hi})=>{
 const group=rows.filter(({p})=>p.score>=lo&&p.score<=hi);
 return {label:lo+"–"+hi,records:group.length,weeks:new Set(group.map(r=>r.week)).size,metrics:calibration(group.map(({p})=>({probabilityBps:p.probabilityBps,outcome:p.result==="hit"?1:0})))};
 });
}
