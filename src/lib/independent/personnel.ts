import { editorialNote } from "./editorial-notes";
import type { GameRow, SeasonData } from '@/lib/analytics/types';
import { teamFor } from '@/lib/design/teams';
export type PersonnelFact={id:string;name:string;position:string;team:string;week:number;roster:string|null;report:string|null;practice:string|null;injury:string|null;active:boolean;final:boolean;gameId:string};
export type Personnel={season:number;week:number;rosterAsOf:string;injuryAsOf:string;injuryRows?:number;injuryTeams?:string[];current:Record<string,PersonnelFact>;history:PersonnelFact[]};
const canon=(s:string)=>teamFor(s)?.code??s;
const excluded=new Set(['RES','PUP','RSN','SUS','EXE','RET','CUT','UFA','DEV','NWT','RFA','RSR','TRC','TRD','TRT']);
export const unavailable=(p:PersonnelFact|undefined)=>!!p&&(p.report?.toLowerCase()==='out'||excluded.has(p.roster??'')||p.roster==='INA');
export function personnelLabel(p:PersonnelFact){if(p.report?.toLowerCase()==='out')return p.injury?`Out · ${p.injury}`:'Out';if(p.roster==='RES')return 'Reserve list';if(p.roster==='PUP')return 'PUP list';if(p.roster==='INA')return 'Inactive';if(excluded.has(p.roster??''))return 'Not on active roster';return p.report?[p.report,p.injury].filter(Boolean).join(' · '):null;}
export function buildPersonnel(rows:PersonnelFact[],season:number,week:number,rosterAsOf:string,injuryAsOf:string):Personnel{
 const current:Record<string,PersonnelFact>={};const history=rows.filter(r=>r.week<week&&r.week>=week-8&&r.final);
 const by=new Map<string,PersonnelFact[]>();for(const r of rows.filter(r=>r.week===week&&!r.final)){const group=by.get(r.id)??[];group.push({...r,team:canon(r.team)});by.set(r.id,group);}
 for(const [id,list] of by){const active=list.filter(r=>r.roster==='ACT'||r.roster==='INA');const candidates=active.length?active:list;const unique=new Set(candidates.map(r=>r.team));if(unique.size===1){const first=candidates[0]!;const statuses=new Set(candidates.map(r=>r.roster));current[id]=statuses.size===1?first:{...first,roster:null,report:first.report??"Conflicting roster records"};}}
 return {season,week,rosterAsOf,injuryAsOf,current,history};
}
export function personnelContext(data:SeasonData,id:string){const p=data.personnel?.current[id];if(!p)return null;const latest=data.rows.filter(r=>r.playerId===id).sort((a,b)=>b.kickoff.localeCompare(a.kickoff))[0];const traded=latest&&canon(latest.team)!==canon(p.team)?latest.team:null;return {fact:p,label:personnelLabel(p),traded};}
export function comparablePeer(a:GameRow,b:GameRow,field:string){const p=(x:string|null)=>x==='FB'?'RB':x;return field==='rushingAttempts'?p(a.position)===p(b.position):field==='passingAttempts'?a.position==='QB'&&b.position==='QB':field==='targets'?['WR','TE','RB'].includes(p(b.position)??''):false;}

/** Presentation only: the frozen projection is not revised. A changed team or a current ineligible roster record invalidates its public display. */
export function forecastBlocked(personnel:Personnel|undefined,player:{playerId:string;team:string;name?:string},season:number,week:number){
 if(player.name&&editorialNote(player.name,canon(player.team),season,week)?.kind==="out")return true;
 if(!personnel||personnel.season!==season||personnel.week!==week)return false;
 const p=personnel.current[player.playerId];return !!p&&(canon(p.team)!==canon(player.team)||unavailable(p));
}
export function currentRosterLabel(personnel:Personnel|undefined,id:string){const p=personnel?.current[id];return p?personnelLabel(p):null;}
