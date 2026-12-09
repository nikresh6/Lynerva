import "server-only";
import { sql } from "drizzle-orm";
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import { getDb } from "@/db";
import { trackedFetch,metricCount } from "@/lib/operations/metrics";
import { parseContextCsv,contextCsvRows,DepthAccumulator,snapRows,type DepthRow,type SnapRow } from "./context-normalize";
const root="https://github.com/nflverse/nflverse-data/releases/download/";
export type DailyContext={capturedAt:string;depth:{status:string;rows:DepthRow[]};snaps:{status:string;rows:SnapRow[]};history:{status:string;rows:Record<string,unknown>[]}};
async function csv(url:string,maxBytes:number){
 const reply=await trackedFetch(url,{cache:"no-store",signal:AbortSignal.timeout(30_000)});
 if(!reply.ok||!reply.body)throw Error("Dataset unavailable");
 const reader=reply.body.getReader(), decoder=new TextDecoder();let bytes=0,text="";
 try{while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>maxBytes)throw Error("Dataset exceeds budget");text+=decoder.decode(value,{stream:true});}text+=decoder.decode();}
 finally{await reader.cancel().catch(()=>undefined);}
 return parseContextCsv(text);
}
async function readDepth(season:number,now:number){
 const url=root+"depth_charts/depth_charts_"+season+".csv.gz";
 const reply=await trackedFetch(url,{cache:"no-store",signal:AbortSignal.timeout(90_000)});
 if(!reply.ok||!reply.body)throw Error("Depth release unavailable");
 const reader=reply.body.getReader();
 async function* compressed(){let size=0;try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>32*1024*1024)throw Error("Depth compressed budget");yield Buffer.from(value);}}finally{await reader.cancel().catch(()=>undefined);}}
 const source=Readable.from(compressed()), gunzip=createGunzip();
 source.on("error",error=>gunzip.destroy(error));
 source.pipe(gunzip);
 async function* text(){const decoder=new TextDecoder();let size=0;for await(const raw of gunzip){const chunk=Buffer.isBuffer(raw)?raw:Buffer.from(raw);size+=chunk.length;if(size>192*1024*1024)throw Error("Depth expansion budget");yield decoder.decode(chunk,{stream:true});}yield decoder.decode();}
 const accumulator=new DepthAccumulator(now);let valid=false;
 try{for await(const row of contextCsvRows(text())){if(!valid){if(!("dt" in row)||!("pos_rank" in row)||!("team" in row))throw Error("Depth schema changed");valid=true;}accumulator.add(row);}return accumulator.rows();}
 finally{source.destroy();gunzip.destroy();await reader.cancel().catch(()=>undefined);}
}
export async function refreshDailyContext(season:number){
 const db=getDb(), now=Date.now();
 const completed=await db.execute(sql`SELECT id FROM nfl_games WHERE season=${season} AND season_type='REG' AND status='final' AND kickoff_at < now()-interval '3 hours'`);
 let depth:DailyContext["depth"]={status:"unavailable",rows:[]},snaps:DailyContext["snaps"]={status:"unavailable",rows:[]};
 // Sequential bounded releases, once per daily ingestion. No per-player API.
 try{const rows=await readDepth(season,now);depth={status:rows.length?"available":"unavailable",rows};}catch{metricCount("contextDepthFailures");}
 try{
  const rows=snapRows(await csv(root+"snap_counts/snap_counts_"+season+".csv",8*1024*1024),new Set(completed.map(r=>String(r.id))));
  const latest=new Map<string,number[]>();for(const r of rows){const weeks=latest.get(r.team)??[];if(!weeks.includes(r.week))weeks.push(r.week);latest.set(r.team,weeks);}
  const recent=rows.filter(r=>latest.get(r.team)?.toSorted((a,b)=>b-a).slice(0,4).includes(r.week));
  snaps={status:recent.length?"available":"unavailable",rows:recent};
 }catch{metricCount("contextSnapFailures");}
 // Store prior usage once per daily snapshot, not once per game every 15 minutes.
 const history=await db.execute(sql`
 WITH recent AS (SELECT id,kickoff_at,home_team,away_team,home_coach,away_coach FROM nfl_games
 WHERE season=${season} AND status='final' AND season_type='REG' AND kickoff_at < ${new Date(now-3*3600000).toISOString()}::timestamptz
 AND kickoff_at >= ${new Date(now-28*86400000).toISOString()}::timestamptz)
 SELECT g.id AS game_id,g.kickoff_at,s.team,s.opponent,s.player_id,p.position,
 CASE WHEN s.team=g.home_team THEN g.home_coach WHEN s.team=g.away_team THEN g.away_coach END AS coach,
 s.passing_attempts,s.rushing_attempts,s.targets,s.receptions,s.passing_yards,s.rushing_yards,s.receiving_yards
 FROM recent g JOIN player_game_stats s ON g.id=s.game_id JOIN nfl_players p ON p.id=s.player_id
 WHERE p.position IN ('QB','RB','WR','TE','FB') ORDER BY g.kickoff_at DESC,s.player_id LIMIT 5000
 `).catch(()=>null);
 const capturedAt=new Date().toISOString();
 const daily:DailyContext={capturedAt,depth,snaps,history:{status:history?.length?"available":"unavailable",rows:history?Array.from(history):[]}};
 const id=season+":"+capturedAt.slice(0,10);
 await db.execute(sql`INSERT INTO nfl_context_daily(id,season,captured_at,payload) VALUES(${id},${season},${capturedAt}::timestamptz,${JSON.stringify(daily)}::jsonb) ON CONFLICT(id) DO NOTHING`);
 return {status:depth.status==="available"&&snaps.status==="available"?"available":"partial",depthRows:depth.rows.length,snapRows:snaps.rows.length};
}
export async function readDailyContext(season:number,asOf:number){
 const rows=await getDb().execute(sql`SELECT id,payload FROM nfl_context_daily WHERE season=${season} AND captured_at<=${new Date(asOf).toISOString()}::timestamptz AND captured_at>=${new Date(asOf-48*3600000).toISOString()}::timestamptz ORDER BY captured_at DESC LIMIT 1`);
 return rows[0]?{id:String(rows[0].id),data:rows[0].payload as DailyContext}:null;
}
