import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import type { NflScheduleGame } from "./schedule-match";
import type { CanonicalMarket } from "@/lib/markets/types";
import { getGameWeatherContext } from "./game-context";
import { readDailyContext } from "./context-daily";
import { collectLeagueInjuryObservation } from "./pregame-injuries";
import { teamCode } from "./context-normalize";
import { metricCount } from "@/lib/operations/metrics";
export const contextKey=(g:Pick<NflScheduleGame,"homeTeam"|"awayTeam"|"kickoffAt">)=>[g.homeTeam,g.awayTeam,g.kickoffAt].join(":");
export async function collectGameContexts(games:NflScheduleGame[]){
 const ids=new Map<string,string>(), start=Date.now();
 const upcoming=games.filter(g=>Date.parse(g.kickoffAt)>start&&Date.parse(g.kickoffAt)<start+8*86400000).slice(0,40);
 if(!upcoming.length)return ids;
 const injury=await collectLeagueInjuryObservation().catch(()=>({status:"unavailable",observedAt:null,rows:[]}));
 const daily=await readDailyContext(upcoming[0]!.season,start).catch(()=>null);
 const db=getDb();
 for(let i=0;i<upcoming.length;i+=4)await Promise.all(upcoming.slice(i,i+4).map(async game=>{
  try{
   const kickoff=Date.parse(game.kickoffAt);if(Date.now()>=kickoff)return;
   const teams=new Set([teamCode(game.homeTeam),teamCode(game.awayTeam)]);
   const market={matchup:[game.homeTeam,game.awayTeam].sort().join("-")} as CanonicalMarket;
   const weather=await getGameWeatherContext(market,game).catch(()=>null);
   const capturedAt=new Date().toISOString();if(Date.parse(capturedAt)>=kickoff)return;
   const id=createHash("sha256").update(contextKey(game)+":"+capturedAt).digest("hex");
   const depth=daily?.data.depth.rows.filter(r=>teams.has(teamCode(r.team))&&Date.parse(r.sourceAt)<=Date.parse(capturedAt))??[];
   const snaps=daily?.data.snaps.rows.filter(r=>teams.has(teamCode(r.team)))??[];
   const past=daily?.data.history?.rows.filter(r=>teams.has(teamCode(String(r.team)))||teams.has(teamCode(String(r.opponent))))??[];
   const data={version:1,game:{id:game.gameId,home:game.homeTeam,away:game.awayTeam,kickoffAt:game.kickoffAt,stadium:game.stadium,roof:game.roof,venueLocation:game.venueLocation??null},capturedAt,
    weather:{status:weather?.weather||weather?.indoor?"available":"unavailable",source:"Open-Meteo",data:weather},
    injury:{status:injury.status,observedAt:injury.observedAt,source:"ESPN league injury report",rows:injury.rows.filter(r=>teams.has(teamCode(r.team)))},
    daily:{id:daily?.id??null,observedAt:daily?.data.capturedAt??null,depthStatus:depth.length?"available":"unavailable",snapStatus:snaps.length?"available":"unavailable",depthCount:depth.length,snapCount:snaps.length},
    history:{status:past.length?"available":"unavailable",count:past.length},
    coachingIntent:"unverified"};
   await db.execute(sql`INSERT INTO nfl_context_observations(id,game_id,kickoff_at,captured_at,payload) VALUES(${id},${game.gameId},${game.kickoffAt}::timestamptz,${capturedAt}::timestamptz,${JSON.stringify(data)}::jsonb) ON CONFLICT(id) DO NOTHING`);
   ids.set(contextKey(game),id);
  }catch{metricCount("contextGameFailures");}
 }));
 metricCount("contextGamesCaptured",ids.size);return ids;
}
export async function getContextObservation(id:string){
 if(!/^[a-f0-9]{64}$/.test(id))return null;
 const r=await getDb().execute(sql`SELECT payload FROM nfl_context_observations WHERE id=${id} AND captured_at<kickoff_at`);
 return (r[0]?.payload as Record<string,unknown>|undefined)??null;
}
