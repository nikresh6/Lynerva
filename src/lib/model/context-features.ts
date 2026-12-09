import type { MarketOpportunity } from "@/lib/markets/types";
import type { DailyContext } from "@/lib/nfl/context-daily";
import { teamCode } from "@/lib/nfl/context-normalize";

export const FEATURE_VERSION="context-residual-v1";
export const FEATURE_NAMES=["intercept","wind","rain","cold","weatherMissing","depthRank","depthMissing","snapShare","snapTrend","snapMissing","sameRoleInjuries","injuryMissing","teamChange","teamHistoryMissing","opponentVolume","opponentMissing","fantasy","passing","rushing","receiving","sourceCount","baselineContext"] as const;
export type ContextFeatures=number[];
type ContextPayload={
 capturedAt:string;game:{home:string;away:string;kickoffAt:string};
 weather:{status:string;data:{indoor:boolean;exposure?:string;observedAt?:string|null;weather:{windMph:number;precipitationProbability:number;temperatureF:number}|null}|null};
 injury:{status:string;observedAt:string|null;rows:{team:string;player:string;status:string|null}[]};
 daily:{id:string|null;observedAt:string|null};
};
export function personKey(value:string){return value.normalize("NFKD").toLowerCase().replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9]/g,"");}
const clip=(v:number,lo=-1,hi=1)=>Math.max(lo,Math.min(hi,v));
function num(v:unknown):number|null{return typeof v==="number"&&Number.isFinite(v)?v:null;}
function mean(values:number[]){return values.length?values.reduce((a,b)=>a+b,0)/values.length:null;}
function at(value:unknown){return typeof value==="string"?Date.parse(value):NaN;}
export function extractContextFeatures(m:MarketOpportunity,raw:unknown,daily:DailyContext|null):ContextFeatures|null{
 const obs=m.modelObservation,c=m.canonical;
 if(!obs||!c||!raw||typeof raw!=="object"||c.direction!=="over")return null;
 const ctx=raw as ContextPayload, capture=at(obs.capturedAt), kickoff=at(obs.kickoffAt),contextAt=at(ctx.capturedAt);
 if(!Number.isFinite(capture)||!Number.isFinite(kickoff)||!Number.isFinite(contextAt)||contextAt>capture||capture>=kickoff||at(ctx.game?.kickoffAt)!==kickoff)return null;
 const family=c.family, passing=family.startsWith("passing"),rushing=family.startsWith("rushing"),receiving=family.startsWith("receiving")||family==="receptions"||family==="longest_reception";
 const teams=new Set([teamCode(ctx.game.home),teamCode(ctx.game.away)]);
 if([...teams].sort().join("-")!==c.matchup?.split("-").map(teamCode).sort().join("-"))return null;
 const weather=ctx.weather?.data;
 const wx=weather?.weather;
 const sheltered=weather?.exposure==="sheltered"&&weather.indoor;
 const weatherKnown=sheltered||Boolean(wx&&weather?.exposure==="exposed"&&at(weather.observedAt)<=contextAt&&contextAt-at(weather.observedAt)<=30*60000&&[wx.windMph,wx.precipitationProbability,wx.temperatureF].every(v=>num(v)!==null));
 const usableWeather=weatherKnown&&!sheltered?wx:null;
 const dailyAt=at(daily?.capturedAt);
 const validDaily=daily&&Number.isFinite(dailyAt)&&dailyAt<=contextAt&&contextAt-dailyAt<=48*3600000&&dailyAt===at(ctx.daily?.observedAt)?daily:null;
 const name=personKey(c.subject);
 const depth=validDaily?.depth?.rows.filter(r=>teams.has(teamCode(r.team))&&personKey(r.player)===name&&at(r.sourceAt)<=dailyAt&&dailyAt-at(r.sourceAt)<=7*86400000)??[];
 const identities=new Set(depth.map(r=>[teamCode(r.team),r.gsis??personKey(r.player),r.position].join(":")));
 const player=identities.size===1?depth.toSorted((a,b)=>a.rank-b.rank)[0]:undefined;
 const team=player?teamCode(player.team):null;
 const snaps=team?validDaily?.snaps?.rows.filter(r=>teamCode(r.team)===team&&personKey(r.player)===name&&num(r.pct)!==null)??[]:[];
 const snapIds=new Set(snaps.map(r=>r.pfrId));
 const ordered=snapIds.size===1?snaps.toSorted((a,b)=>b.week-a.week):[];
 const recent=mean(ordered.slice(0,2).map(r=>r.pct!)),prior=mean(ordered.slice(2,4).map(r=>r.pct!));
 const injuryAt=at(ctx.injury?.observedAt),injuryKnown=ctx.injury?.status==="available"&&Array.isArray(ctx.injury.rows)&&injuryAt<=contextAt&&contextAt-injuryAt<=15*60000;
 const position=player?.position;
 const teammates=team&&position?validDaily?.depth?.rows.filter(r=>teamCode(r.team)===team&&r.position===position&&personKey(r.player)!==name&&r.rank<=2&&at(r.sourceAt)<=dailyAt&&dailyAt-at(r.sourceAt)<=7*86400000)??[]:[];
 const affected=new Set((injuryKnown&&team?ctx.injury.rows:[]).filter(r=>teamCode(r.team)===team&&/^(out|doubtful|questionable|inactive)$/i.test(r.status??"")&&teammates.some(t=>personKey(t.player)===personKey(r.player))).map(r=>personKey(r.player)));
 const history=validDaily?.history?.rows.filter(r=>at(r.kickoff_at)<dailyAt)??[];
 const previous=player?.gsis?history.filter(r=>String(r.player_id)===player.gsis&&typeof r.team==="string"&&Boolean(r.team)).toSorted((a,b)=>at(b.kickoff_at)-at(a.kickoff_at)):[];
 const opponent=team?[...teams].find(t=>t!==team):null;
 const stat=passing?"passing_attempts":rushing?"rushing_attempts":receiving?"targets":null;
 const volumes=new Map<string,number>();
 if(opponent&&stat)for(const row of history){const v=num(row[stat]);if(teamCode(String(row.opponent))===opponent&&v!==null)volumes.set(String(row.game_id),(volumes.get(String(row.game_id))??0)+v);}
 const avg=volumes.size>=2?mean([...volumes.values()]):null;
 const volumeCenter=passing?34:rushing?26:32;
 const values=[1,usableWeather?clip(usableWeather.windMph/30,0,2):0,usableWeather?clip(usableWeather.precipitationProbability/100,0,1):0,usableWeather?clip((32-usableWeather.temperatureF)/32,0,1):0,weatherKnown?0:1,player?clip((player.rank-1)/3,0,2):0,player?0:1,recent??0,recent!==null&&prior!==null?clip(recent-prior):0,recent===null||prior===null?1:0,clip(affected.size/2,0,1),injuryKnown&&team&&position?0:1,previous.length&&team&&teamCode(String(previous[0].team))!==team?1:0,previous.length?0:1,avg===null?0:clip((avg-volumeCenter)/volumeCenter),avg===null?1:0,family==="fantasy_points"?1:0,passing?1:0,rushing?1:0,receiving?1:0,clip((m.model.components?.projectionSourceCount??0)/8,0,2),clip((m.model.components?.contextAdjustmentBps??0)/500)];
 return values.length===FEATURE_NAMES.length&&values.every(Number.isFinite)?values:null;
}
