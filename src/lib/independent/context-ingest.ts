/** Local batch only. All three inputs are from the existing, permission-checked manifest. */
import { countedGames } from '@/lib/nfl/playoffs';
import path from 'node:path';
import type { DuckDBConnection } from '@duckdb/node-api';
import type { Manifest } from '@/lib/history/acquire';
import { rows,lit } from '@/lib/history/duck';
import { sha256File } from '@/lib/history/store';
import type { GameInfo } from '@/lib/analytics/types';
import { teamFor } from '@/lib/design/teams';
import { buildFootballContext,type Play } from './football-context';
import type { PersonnelFact } from './personnel';
const str=(x:unknown)=>typeof x==='string'&&x.trim()?x.trim():null;
const num=(x:unknown)=>x===null||x===undefined||!Number.isFinite(Number(x))?null:Number(x);
const canon=(x:string)=>teamFor(x)?.code??x;
export async function ingestContext(db:DuckDBConnection,dir:string,manifest:Manifest,season:number,week:number,games:GameInfo[]){
 const get=(dataset:string,sourceId:string)=>{const m=manifest.files.find(x=>x.season===season&&x.dataset===dataset&&x.sourceId===sourceId);if(!m)throw Error(`Missing ${dataset} manifest`);const file=path.resolve(dir,'files',m.storedPath);if(!file.startsWith(path.resolve(dir,'files')+path.sep)||sha256File(file)!==m.storedSha256)throw Error(`Integrity failure: ${dataset}`);return {m,file:lit(file)};};
 const pbp=get('pbp','nflverse-pbp'),roster=get('weekly_rosters','nflverse-weekly-rosters'),injuries=get('injuries','nflverse-injuries');
 const raw=await rows(db,`SELECT game_id,posteam,defteam,qtr,game_seconds_remaining,score_differential,play_type,passer_player_id,receiver_player_id,rusher_player_id,epa,success,sack,yardline_100 FROM read_parquet(${pbp.file}) WHERE season=${season} AND week<${week} AND ${countedGames("season_type",season)} AND play_type IN ('pass','run') AND coalesce(qb_kneel,0)=0 AND coalesce(qb_spike,0)=0 AND coalesce(two_point_attempt,0)=0 AND coalesce(aborted_play,0)=0 AND posteam IS NOT NULL AND defteam IS NOT NULL`);
 const plays:Play[]=raw.map(p=>({gameId:String(p.game_id),team:String(p.posteam),defense:String(p.defteam),qtr:num(p.qtr),seconds:num(p.game_seconds_remaining),margin:num(p.score_differential),kind:p.play_type==='pass'?'pass':'rush',passer:str(p.passer_player_id),receiver:str(p.receiver_player_id),rusher:str(p.rusher_player_id),epa:num(p.epa),success:num(p.success),sack:Number(p.sack)===1,redZone:num(p.yardline_100)!==null&&Number(p.yardline_100)<=20}));
 const football=buildFootballContext(plays,games,season,week,pbp.m.upstreamUpdatedAt);
 if(!football.games.length)throw Error('No eligible completed play-by-play games');
 // Current weekly roster includes defense and special teams; do not infer lineup rank from position labels.
 const rr=await rows(db,`SELECT gsis_id,team,position,full_name,status FROM read_parquet(${roster.file}) WHERE season=${season} AND week=${week} AND ${countedGames("game_type",season)} AND gsis_id IS NOT NULL AND team IS NOT NULL`);
 const ir=await rows(db,`SELECT gsis_id,team,position,full_name,report_status,practice_status,report_primary_injury FROM read_parquet(${injuries.file}) WHERE season=${season} AND week=${week} AND ${countedGames("game_type",season)} AND gsis_id IS NOT NULL AND team IS NOT NULL`);
 const records=new Map<string,typeof ir>();for(const i of ir){const k=String(i.gsis_id)+'|'+canon(String(i.team));const a=records.get(k)??[];a.push(i);records.set(k,a);}
 const scheduled=new Map<string,GameInfo>();for(const g of games.filter(g=>g.week===week&&g.status!=='final')){scheduled.set(g.home,g);scheduled.set(g.away,g);}
 // If a provider has multiple conflicting report statuses and no timestamp, report conflict, not certainty.
 const consistent=(a:Record<string,unknown>[],field:string)=>{const values=[...new Set(a.map(i=>str(i[field])).filter((v):v is string=>v!==null))];return values.length===1?values[0]!:values.length>1?'Conflicting reports':null;};
 const facts:PersonnelFact[]=[];for(const r of rr){const id=String(r.gsis_id),team=canon(String(r.team)),g=scheduled.get(team);if(!g)continue;const i=records.get(id+'|'+team)??[];facts.push({id,team,position:str(r.position)??'Unknown',name:str(r.full_name)??id,week,roster:str(r.status),report:consistent(i,'report_status'),practice:consistent(i,'practice_status'),injury:consistent(i,'report_primary_injury'),active:false,final:false,gameId:g.id});}
 if(!facts.length)throw Error('No current weekly roster available');
 return {football,facts,rosterAsOf:roster.m.upstreamUpdatedAt,injuryAsOf:injuries.m.upstreamUpdatedAt,injuryRows:ir.length,injuryTeams:[...new Set(ir.map(i=>canon(String(i.team))))],playRows:raw.length};
}
