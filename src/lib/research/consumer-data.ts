import "server-only";
import {sql} from "drizzle-orm";
import {getDb} from "@/db";
import {unstable_cache} from "next/cache";
import type {WeeklyScorecard} from "@/lib/model/scorecard";
import type {ContextResearchReport} from "@/lib/model/context-research";
import {snapshotMetadata} from "@/lib/markets/snapshot-policy";
export type Game={id:string;home:string;away:string;kickoff:string;week:number|null;stadium:string|null;roof:string|null};
export type GameContext={id:string;home:string;away:string;kickoff:string;captured:string;weather:string;injury:string;depth:string;snaps:string;history:string};
const iso=(v:unknown)=>{const t=v instanceof Date?v.getTime():Date.parse(String(v??""));return Number.isFinite(t)?new Date(t).toISOString():null;};
const record=(v:unknown)=>v&&typeof v==="object"?v as Record<string,unknown>:{};
export async function bounded<T>(work:Promise<T>,fallback:T,ms=1800):Promise<T>{let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([work.catch(()=>fallback),new Promise<T>(resolve=>{timer=setTimeout(()=>resolve(fallback),ms);})]);}finally{if(timer)clearTimeout(timer);}}
const readBrief=unstable_cache(async()=>{
 const rows=await getDb().execute(sql`SELECT
 (SELECT jsonb_build_object('summary',payload->'summary','at',stored_at) FROM market_feed_cache WHERE id='global') AS market,
 (SELECT jsonb_build_object('weeks',payload,'at',stored_at) FROM market_feed_cache WHERE id='scorecards:v1') AS results,
 (SELECT stored_at FROM market_feed_cache WHERE id='research:context:v1') AS research_at,
 (SELECT max(updated_at) FROM nfl_games WHERE season_type='REG') AS schedule_at,
 (SELECT coalesce(jsonb_agg(x ORDER BY x.kickoff_at),'[]'::jsonb) FROM (SELECT id,home_team,away_team,kickoff_at,week,stadium,roof FROM nfl_games WHERE kickoff_at>now() AND kickoff_at<now()+interval '10 days' AND season_type='REG' AND lower(status) NOT IN ('cancelled','canceled','postponed') ORDER BY kickoff_at LIMIT 20) x) AS games`);
 const r=rows[0];if(!r)throw Error("Brief unavailable");
 const m=record(r.market),summary=record(m.summary),results=record(r.results);
 const marketAt=iso(summary.fetchedAt),stored=iso(m.at);
 const snapshot=snapshotMetadata(marketAt,stored?Date.parse(stored):0,600000);
 const weeks=Array.isArray(results.weeks)?results.weeks as WeeklyScorecard[]:[];
 const last=weeks.find(w=>w.settled>0)??null;
 const games:Game[]=(Array.isArray(r.games)?r.games:[]).flatMap((raw:unknown)=>{const g=record(raw),kickoff=iso(g.kickoff_at);return kickoff&&g.home_team&&g.away_team?[{id:String(g.id),home:String(g.home_team),away:String(g.away_team),kickoff,week:g.week==null?null:Number(g.week),stadium:g.stadium==null?null:String(g.stadium),roof:g.roof==null?null:String(g.roof)}]:[];});
 return {marketAt,stored,snapshot,rated:typeof summary.ratedCount==="number"?summary.ratedCount:null,resultsAt:iso(results.at),last:last?{key:last.key,label:last.label,hits:last.hits,misses:last.misses,settled:last.settled,profit:last.profitOnTen,roi:last.roi}:null,researchAt:iso(r.research_at),scheduleAt:iso(r.schedule_at),games};
},["consumer-brief-v1"],{revalidate:60});
export async function getBrief(){const b=await bounded(readBrief(),null);if(!b)return null;const now=Date.now();return {...b,snapshot:snapshotMetadata(b.marketAt,b.stored?Date.parse(b.stored):0,600000,now),games:b.games.filter(g=>Date.parse(g.kickoff)>now)};}
const readResults=unstable_cache(async()=>{
 const rows=await getDb().execute(sql`SELECT payload,stored_at FROM market_feed_cache WHERE id='scorecards:v1'`);
 const r=rows[0];if(!Array.isArray(r?.payload))return null;
 const now=Date.now(),at=iso(r.stored_at);
 const weeks=(r.payload as WeeklyScorecard[]).map(w=>({...w,picks:w.picks.filter(p=>p.trackingStatus!=="slated"||(!!at&&now-Date.parse(at)<26*3600000&&Date.parse(p.lockAt??"")>now&&now-Date.parse(p.frozenAt)<=8*3600000))})).filter(w=>w.picks.length||w.settled||w.recoveryNote);
 return {weeks,at};
},["consumer-results-v1"],{revalidate:60});
export async function getSavedResults(){return bounded(readResults(),null);}
const readContext=unstable_cache(async()=>{
 const rows=await getDb().execute(sql`SELECT id,captured_at,kickoff_at,payload->'game' AS game,payload->'weather'->>'status' AS weather,payload->'injury'->>'status' AS injury,payload->'daily'->>'depthStatus' AS depth,payload->'daily'->>'snapStatus' AS snaps,payload->'history'->>'status' AS history FROM (SELECT DISTINCT ON (game_id) id,captured_at,kickoff_at,payload FROM nfl_context_observations WHERE kickoff_at>now()-interval '7 days' AND kickoff_at<now()+interval '10 days' AND captured_at<kickoff_at ORDER BY game_id,captured_at DESC) latest ORDER BY kickoff_at DESC LIMIT 40`);
 const games:GameContext[]=rows.flatMap(r=>{const g=record(r.game),kickoff=iso(r.kickoff_at),captured=iso(r.captured_at);return kickoff&&captured&&g.home&&g.away?[{id:String(r.id),home:String(g.home),away:String(g.away),kickoff,captured,weather:String(r.weather??"unavailable"),injury:String(r.injury??"unavailable"),depth:String(r.depth??"unavailable"),snaps:String(r.snaps??"unavailable"),history:String(r.history??"unavailable")}]:[];});
 const report=await getDb().execute(sql`SELECT payload FROM market_feed_cache WHERE id='research:context:v1'`);
 return {games,report:(report[0]?.payload??null) as ContextResearchReport|null};
},["consumer-context-v1"],{revalidate:120});
export async function getSavedContext(){return bounded(readContext(),null);}
