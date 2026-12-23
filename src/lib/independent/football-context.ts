import type { GameInfo, SeasonData } from '@/lib/analytics/types';
import type { Opportunity } from './role-context';
import { unavailable, personnelLabel } from './personnel';
import { teamFor } from '@/lib/design/teams';

const canon=(s:string)=>teamFor(s)?.code??s;
export type Split={all:number;competitive:number;lateLead:number;lateTrail:number;unknown:number};
export type Play={gameId:string;team:string;defense:string;qtr:number|null;seconds:number|null;margin:number|null;kind:'pass'|'rush';passer:string|null;receiver:string|null;rusher:string|null;epa:number|null;success:number|null;sack:boolean;redZone:boolean};
type FieldMap=Record<Opportunity,Split>;
export type GameContextRecord={gameId:string;team:string;opponent:string;kickoff:string;teamVolume:FieldMap;players:Record<string,FieldMap>;pairs:Record<string,Record<string,number>>;qbClock:Record<string,{first:number;last:number;competitive:number;attempts:number}>;defense:{pass:Efficiency;rush:Efficiency}};
type Efficiency={plays:number;epaSum:number;epaN:number;successSum:number;successN:number;sacks:number};
export type FootballContext={version:1;season:number;throughWeek:number;sourceUpdatedAt:string;games:GameContextRecord[]};
const split=():Split=>({all:0,competitive:0,lateLead:0,lateTrail:0,unknown:0});
const volume=():FieldMap=>({passingAttempts:split(),rushingAttempts:split(),targets:split()});
const efficiency=():Efficiency=>({plays:0,epaSum:0,epaN:0,successSum:0,successN:0,sacks:0});
const mean=(xs:number[])=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
// Explicit score/time rules, not a fitted definition of garbage time. Unknown is never treated as competitive.
export function gameState(p:Pick<Play,'margin'|'qtr'|'seconds'>):Exclude<keyof Split,'all'>{
 if(p.margin===null||p.qtr===null||p.seconds===null||![p.margin,p.qtr,p.seconds].every(Number.isFinite))return 'unknown';
 const limit=p.qtr===4&&p.seconds<=300?10:p.qtr===4?17:p.qtr===3?24:Infinity;
 return p.margin>=limit?'lateLead':p.margin<=-limit?'lateTrail':'competitive';
}
function bump(s:Split,state:Exclude<keyof Split,'all'>){s.all++;s[state]++;}
/** One pass over completed games. No actuals from the forecast week enter this artifact. */
export function buildFootballContext(plays:readonly Play[],games:readonly GameInfo[],season:number,week:number,sourceUpdatedAt:string):FootballContext{
 const finals=new Map(games.filter(g=>g.status==='final'&&g.week!==null&&g.week<week).map(g=>[g.id,g]));
 const map=new Map<string,GameContextRecord>();
 const get=(g:GameInfo,team:string,opp:string)=>{const key=g.id+'|'+team;let r=map.get(key);if(!r){r={gameId:g.id,team,opponent:opp,kickoff:g.kickoff,teamVolume:volume(),players:{},pairs:{},qbClock:{},defense:{pass:efficiency(),rush:efficiency()}};map.set(key,r);}return r;};
 for(const p of plays){const g=finals.get(p.gameId);if(!g)continue;const team=canon(p.team),opp=canon(p.defense);if(!([g.home,g.away].includes(team)&&[g.home,g.away].includes(opp))||team===opp)continue;
  const r=get(g,team,opp),d=get(g,opp,team),state=gameState(p);
  const record=(id:string|null,field:Opportunity)=>{if(!id)return;const player=r.players[id]??(r.players[id]=volume());bump(player[field],state);bump(r.teamVolume[field],state);};
  if(p.kind==='pass'&&!p.sack){if(p.passer&&p.seconds!==null&&Number.isFinite(p.seconds)){const q=r.qbClock[p.passer]??(r.qbClock[p.passer]={first:p.seconds,last:p.seconds,competitive:0,attempts:0});q.first=Math.max(q.first,p.seconds);q.last=Math.min(q.last,p.seconds);q.attempts++;if(state==='competitive')q.competitive++;}record(p.passer,'passingAttempts');record(p.receiver,'targets');if(p.passer&&p.receiver){const pair=r.pairs[p.passer]??(r.pairs[p.passer]={});pair[p.receiver]=(pair[p.receiver]??0)+1;}}
  if(p.kind==='rush')record(p.rusher,'rushingAttempts');
  if(state==='competitive'){const e=d.defense[p.kind];e.plays++;if(p.epa!==null&&Number.isFinite(p.epa)){e.epaSum+=p.epa;e.epaN++;}if(p.success!==null&&(p.success===0||p.success===1)){e.successSum+=p.success;e.successN++;}if(p.sack)e.sacks++;}
 }
 return {version:1,season,throughWeek:Math.max(0,...[...finals.values()].map(g=>g.week??0)),sourceUpdatedAt,games:[...map.values()].sort((a,b)=>a.kickoff.localeCompare(b.kickoff))};
}
/** Observed sustained replacement in a game, not a diagnosis of why it happened. */
export function qbTransition(g:GameContextRecord,id:string){const own=g.qbClock?.[id];return !!own&&own.attempts>=8&&own.last>300&&Object.entries(g.qbClock??{}).some(([other,q])=>other!==id&&q.first<own.last&&q.competitive>=4);}
export function competitiveRole(data:SeasonData,id:string,team:string,field:Opportunity,cutoff:string){
 const games=(data.football?.games??[]).filter(g=>g.team===canon(team)&&g.kickoff<cutoff&&g.teamVolume[field].competitive>=5&&(g.players[id]?.[field]?.all??0)>0).slice(-7);
 const measure=(g:GameContextRecord)=>{const p=g.players[id]![field],t=g.teamVolume[field];return {gameId:g.gameId,own:p.competitive,share:p.competitive/t.competitive,total:p.all,late:p.lateLead+p.lateTrail,teamLate:t.lateLead+t.lateTrail,teamAll:t.all,transition:field==='passingAttempts'&&qbTransition(g,id)};};
 const values=games.map(measure),recent=values.slice(-3),prior=values.slice(-7,-3);
 return {games:values,recentShare:mean(recent.map(v=>v.share)),priorShare:mean(prior.map(v=>v.share)),recentVolume:mean(recent.map(v=>v.own)),priorVolume:mean(prior.map(v=>v.own)),transitionAffected:recent.filter(v=>v.transition).length,lateAffected:recent.filter(v=>v.teamAll>0&&v.teamLate/v.teamAll>=.25).length};
}
export function defensiveProfile(data:SeasonData,team:string,cutoff:string,kind:'pass'|'rush'){
 const aggregates=new Map<string,Efficiency>();
 for(const g of data.football?.games??[]){if(g.kickoff>=cutoff)continue;const e=aggregates.get(g.team)??efficiency(),v=g.defense[kind];for(const key of Object.keys(e) as (keyof Efficiency)[])e[key]+=v[key];aggregates.set(g.team,e);}
 const ranked=[...aggregates].filter(([,e])=>e.epaN>=50).map(([team,e])=>({team,epa:e.epaSum/e.epaN,success:e.successN?e.successSum/e.successN:null,sackRate:kind==='pass'&&e.plays?e.sacks/e.plays:null,n:e.epaN})).sort((a,b)=>a.epa-b.epa);
 const rank=ranked.findIndex(e=>e.team===canon(team));return rank<0?null:{...ranked[rank]!,rank:rank+1,of:ranked.length};
}
export function receiverConnections(data:SeasonData,id:string,team:string,cutoff:string){
 const games=(data.football?.games??[]).filter(g=>g.team===canon(team)&&g.kickoff<cutoff).slice(-10),counts=new Map<string,{targets:number;total:number;games:number}>();
 for(const g of games)for(const [qb,receivers] of Object.entries(g.pairs)){const n=Object.values(receivers).reduce((a,b)=>a+b,0),c=counts.get(qb)??{targets:0,total:0,games:0};c.targets+=receivers[id]??0;c.total+=n;c.games++;counts.set(qb,c);}
 const names=new Map(data.rows.map(r=>[r.playerId,r.name]));return [...counts].filter(([,x])=>x.total>=15&&x.targets>0).map(([id,x])=>({id,name:data.personnel?.current[id]?.name??names.get(id)??id,...x,share:x.targets/x.total})).sort((a,b)=>b.total-a.total).slice(0,3);
}
const relevantAbsence=(p:import('./personnel').PersonnelFact)=>['RES','PUP','RSN','SUS','EXE','INA'].includes(p.roster??'')||/^(out|questionable|doubtful)$/i.test(p.report??'');
const defensePosition=(p:string)=>/^(DE|DT|NT|DL|EDGE|LB|ILB|OLB|MLB|CB|DB|S|FS|SS|SAF)$/.test(p);
export function defensiveAbsences(data:SeasonData,team:string){return Object.values(data.personnel?.current??{}).filter(p=>p.team===canon(team)&&defensePosition(p.position)&&relevantAbsence(p)).map(p=>({id:p.id,name:p.name,position:p.position,label:personnelLabel(p)}));}
export type Replacement={id:string;name:string;team:string;position:string;incumbent:string;status:string;withN:number;withoutN:number;withShare:number|null;withoutShare:number|null};
/** Forward-looking catalyst screen. A current explicit absence is necessary; historical opportunity allocation is evidence, not a new probability model. */
export function replacementCandidates(data:SeasonData,now=Date.now()):Replacement[]{
 const personnel=data.personnel;if(!personnel||!data.football||!Number.isFinite(Date.parse(personnel.rosterAsOf))||now-Date.parse(personnel.rosterAsOf)>48*3600000||Date.parse(personnel.rosterAsOf)>now)return [];
 const upcoming=new Set(data.games.filter(g=>g.week===personnel.week&&g.status!=='final'&&Date.parse(g.kickoff)>now).flatMap(g=>[g.home,g.away]));
 const current=Object.values(personnel.current),out:Replacement[]=[];
 const history=new Map(personnel.history.map(p=>[p.gameId+'|'+p.id,p]));
 const reportFresh=Number.isFinite(Date.parse(personnel.injuryAsOf))&&now-Date.parse(personnel.injuryAsOf)<=48*3600000&&Date.parse(personnel.injuryAsOf)<=now&&(personnel.injuryRows??0)>0;
 for(const starter of current){if(!upcoming.has(starter.team)||!unavailable(starter)||!relevantAbsence(starter)||(!reportFresh&&starter.roster==='ACT'))continue;
  const field=starter.position==='QB'?'passingAttempts':/^(RB|FB)$/.test(starter.position)?'rushingAttempts':/^(WR|TE)$/.test(starter.position)?'targets':null;if(!field)continue;
  const games=data.football.games.filter(g=>g.team===starter.team&&g.teamVolume[field].competitive>=5).slice(-8);
  const starterShares=games.filter(g=>(g.players[starter.id]?.[field].all??0)>0).map(g=>g.players[starter.id]![field].competitive/g.teamVolume[field].competitive);
  if(starterShares.length<2||(mean(starterShares)??0)<(field==='passingAttempts'?.45:field==='rushingAttempts'?.30:.12))continue;
  const peers=current.filter(p=>p.team===starter.team&&p.id!==starter.id&&!unavailable(p)&&p.roster==='ACT'&&!/doubtful|questionable/i.test(p.report??'')&&(field==='passingAttempts'?p.position==='QB':field==='rushingAttempts'?/^(RB|FB)$/.test(p.position):/^(WR|TE|RB|FB)$/.test(p.position)));
  for(const peer of peers){const withShares:number[]=[],withoutShares:number[]=[];for(const g of games){const own=g.players[peer.id]?.[field];if(!own||own.all===0)continue;const share=own.competitive/g.teamVolume[field].competitive;const incumbent=g.players[starter.id]?.[field];if(incumbent&&incumbent.all>0)withShares.push(share);else {const f=history.get(g.gameId+'|'+starter.id);if(f&&unavailable(f))withoutShares.push(share);}}
   const w=mean(withShares),wo=mean(withoutShares);if(withoutShares.length<1||wo===null||wo<.10||(w!==null&&wo-w<.05))continue;
   out.push({id:peer.id,name:peer.name,team:peer.team,position:peer.position,incumbent:starter.name,status:personnelLabel(starter)??'Unavailable',withN:withShares.length,withoutN:withoutShares.length,withShare:w,withoutShare:wo});}
 }
 return out.sort((a,b)=>(b.withoutShare??0)-(a.withoutShare??0)).slice(0,20);
}
