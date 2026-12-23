import type { GameInfo } from '@/lib/analytics/types';
import { teamFor } from '@/lib/design/teams';
export type WinGame = GameInfo & {season:number};
export type WinEstimate = {home:number;away:number;factors:{label:string;home:number;away:number}[]};
export type WinReport = {model:string;trainedThrough:number;games:number;brier:number|null;accuracy:number|null;predictions:Record<string,WinEstimate>};
const code=(s:string)=>teamFor(s)?.code??s;
const average=(v:number[])=>v.length?v.reduce((a,b)=>a+b,0)/v.length:0;
const sigmoid=(x:number)=>1/(1+Math.exp(-Math.max(-35,Math.min(35,x))));
type State={rating:number;games:number;points:number[];allowed:number[];last:number|null};
const blank=():State=>({rating:1500,games:0,points:[],allowed:[],last:null});
const rating=(s:State)=>s.rating;
const stable=(v:number[],league:number)=> (v.reduce((a,b)=>a+b,0)+3*league)/(v.length+3);
/** Chronological score-only model. All games in a week use the preceding week's state. No market input or retrospective injury inference. */
export function buildWinReport(games:WinGame[],season:number,now:number,week?:number):WinReport {
 const states=new Map<string,State>(),train:{x:number[];y:number}[]=[],holdout:{x:number[];y:number}[]=[],pending:{id:string;x:number[];factors:WinEstimate['factors']}[]=[];
 const groups=new Map<string,WinGame[]>();
 for(const g of games.filter(g=>Number.isFinite(Date.parse(g.kickoff))&&g.week!==null&&g.season<=season).sort((a,b)=>a.season-b.season||a.week!-b.week!||a.kickoff.localeCompare(b.kickoff))){const k=`${g.season}:${g.week}`;groups.set(k,[...(groups.get(k)??[]),g]);}
 let lastSeason=0; const get=(t:string)=>{const k=code(t);let s=states.get(k);if(!s){s=blank();states.set(k,s)}return s};
 const trainedThrough=season-2;
 for(const group of groups.values()){
   const yr=group[0]!.season;
   if(yr!==lastSeason){for(const s of states.values()){s.rating=1500+.65*(s.rating-1500);s.points=[];s.allowed=[];s.games=0;s.last=null;}lastSeason=yr;}
   for(const g of group){
     const h=get(g.home),a=get(g.away),kick=Date.parse(g.kickoff),ptsH=stable(h.points,22),ptsA=stable(a.points,22),allowH=stable(h.allowed,22),allowA=stable(a.allowed,22);
     const rest=(s:State)=>s.last===null?7:Math.max(3,Math.min(14,(kick-s.last)/86400000));
     const factors=[{label:'Opponent-adjusted rating',home:rating(h),away:rating(a)},{label:'Recent scoring',home:ptsH,away:ptsA},{label:'Recent points allowed',home:allowH,away:allowA},{label:'Days since last game',home:rest(h),away:rest(a)}];
     const x=[1,(rating(h)-rating(a))/200,(ptsH-ptsA)/10,(allowA-allowH)/10,(rest(h)-rest(a))/7];
     if(g.status==='final'&&g.homeScore!==null&&g.awayScore!==null&&kick<now&&g.homeScore!==g.awayScore){const entry={x,y:g.homeScore>g.awayScore?1:0};if(yr<=trainedThrough)train.push(entry);else holdout.push(entry);}
     else if(yr===season&&(week===undefined||g.week===week)&&g.status!=='final'&&kick>now&&h.games>=3&&a.games>=3)pending.push({id:g.id,x,factors});
   }
   // Never apply outcomes from an incomplete future game or within a week to that week's forecast.
   for(const g of group){if(g.status!=='final'||g.homeScore===null||g.awayScore===null||Date.parse(g.kickoff)>=now)continue;const h=get(g.home),a=get(g.away);const margin=g.homeScore-g.awayScore,y=margin>0?1:margin<0?0:.5,p=1/(1+10**((a.rating-h.rating-55)/400));const delta=20*(y-p)*Math.log1p(Math.abs(margin)+1);h.rating+=delta;a.rating-=delta;for(const [s,forPts,against] of [[h,g.homeScore,g.awayScore],[a,g.awayScore,g.homeScore]] as const){s.points.push(forPts);s.allowed.push(against);if(s.points.length>5){s.points.shift();s.allowed.shift();}s.games++;s.last=Date.parse(g.kickoff);}}
 }
 const weights=[0,0,0,0,0];
 if(train.length<200)return {model:'team-strength-v1',trainedThrough,games:0,brier:null,accuracy:null,predictions:{}};
 // Fixed ridge penalty, deterministic full-batch gradient descent. Fit only on seasons before evaluation.
 for(let i=0;i<350;i++){const grad=[0,0,0,0,0];for(const {x,y} of train){const error=sigmoid(x.reduce((sum,v,j)=>sum+v*weights[j]!,0))-y;for(let j=0;j<5;j++)grad[j]!+=error*x[j]!;}for(let j=0;j<5;j++)weights[j]!-=.16*(grad[j]!/train.length+(j===0?0:.04*weights[j]!));}
 const pred=(x:number[])=>sigmoid(x.reduce((s,v,j)=>s+v*weights[j]!,0));
 const predictions=Object.fromEntries(pending.map(p=>{const home=pred(p.x);return [p.id,{home,away:1-home,factors:p.factors}]}));
 return {model:'team-strength-v1',trainedThrough,games:holdout.length,brier:holdout.length?average(holdout.map(r=>(pred(r.x)-r.y)**2)):null,accuracy:holdout.length?average(holdout.map(r=>Number((pred(r.x)>=.5)===(r.y===1)))):null,predictions};
}
