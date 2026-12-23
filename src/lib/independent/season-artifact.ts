import { existsSync,readFileSync } from 'node:fs';
import { historyDir,readManifest } from '@/lib/history/acquire';
import { derivedPath,type BuildReport } from '@/lib/history/build';
import { sha256File } from '@/lib/history/store';
import { derivedPermits } from '@/lib/governance/registry';
import { duck,lit,rows } from '@/lib/history/duck';
import type { SeasonData,GameInfo,GameRow } from '@/lib/analytics/types';
import { teamFor } from '@/lib/design/teams';
import { buildPersonnel,type PersonnelFact } from './personnel';
import { ingestContext } from './context-ingest';
import { buildWinReport,type WinGame } from './team-win';
import { publishArtifact,type ArtifactStore } from '@/lib/compute/artifacts';
const sources=['nflverse-player-stats','nflverse-team-stats','nflverse-schedules','nflverse-weekly-rosters','nflverse-injuries','nflverse-players','nflverse-pbp'];
const code=(s:unknown)=>teamFor(String(s))?.code??String(s);
const num=(n:unknown)=>n===null||n===undefined?null:Number(n);
const str=(s:unknown)=>typeof s==='string'?s:null;
const iso=(n:unknown)=>new Date(Number(n)).toISOString();
export async function publishSeasonArtifact(store:ArtifactStore,season:number,week:number,now=new Date()){
 const dir=historyDir();const manifest=readManifest(dir);const gamesPath=derivedPath(dir,'games'),pPath=derivedPath(dir,'player_games');
 if(!existsSync(gamesPath)||!existsSync(pPath)||!manifest.files.length)throw Error('Local nflverse derived files not found. Existing forecasts are unchanged.');
 const report=JSON.parse(readFileSync(dir+'/derived/build-report.json','utf8')) as BuildReport;
 if(!report.checks.every(c=>c.ok)||!derivedPermits(sources,'displayPublic','public').ok||manifest.files.some(f=>!sources.includes(f.sourceId)||Date.parse(f.retrievedAt)>Date.parse(report.builtAt)))throw Error('Local derived data has not passed the current lineage and integrity checks.');
 for(const table of ['games','player_games'])if(await sha256File(derivedPath(dir,table))!==report.tables[table]?.sha256)throw Error('Derived file integrity mismatch: '+table);
 const inputs={version:3,season,week,files:manifest.files.map(f=>[f.dataset,f.file,f.storedSha256??f.downloadSha256,f.retrievedAt])};
 return publishArtifact(store,{key:'independent:season',inputs,lineage:sources,now,build:async()=>{
 const db=await duck();try{
 const all=await rows(db,`SELECT * FROM read_parquet(${lit(gamesPath)}) WHERE season <= ${season}`);
 const games:WinGame[]=all.map(g=>({id:String(g.game_id),season:Number(g.season),week:num(g.week),kickoff:iso(g.kickoff_ms),home:code(g.home_team),away:code(g.away_team),homeScore:num(g.home_score),awayScore:num(g.away_score),status:g.final?'final':'scheduled',stadium:str(g.stadium),roof:str(g.roof)}));
 const currentGames:GameInfo[]=games.filter(g=>g.season===season);const byGame=new Map(currentGames.map(g=>[g.id,g]));
 const raw=await rows(db,`SELECT * FROM read_parquet(${lit(pPath)}) WHERE season = ${season} AND week <= ${week}`);
 const facts:PersonnelFact[]=raw.map(p=>({id:String(p.gsis_id),name:String(p.name),position:String(p.position),team:code(p.team),week:Number(p.week),roster:str(p.roster_status),report:str(p.report_status),practice:str(p.practice_status),injury:str(p.injury),active:Boolean(p.active),final:Boolean(p.final),gameId:String(p.game_id)}));
 const context=await ingestContext(db,dir,manifest,season,week,currentGames);
 const personnel=buildPersonnel([...facts.filter(f=>f.final),...context.facts],season,week,context.rosterAsOf,context.injuryAsOf);
 personnel.injuryRows=context.injuryRows;personnel.injuryTeams=context.injuryTeams;
 const teams:SeasonData['teams']={};const result:GameRow[]=[];
 for(const p of raw){const g=byGame.get(String(p.game_id));if(!g||g.status!=='final'||!p.active||p.attempts===null)continue;const id=String(p.gsis_id),home=Number(p.home)===1;result.push({playerId:id,name:String(p.name),position:str(p.position),team:code(p.team),opponent:code(p.opponent),gameId:g.id,week:g.week,kickoff:g.kickoff,home,teamScore:home?g.homeScore:g.awayScore,opponentScore:home?g.awayScore:g.homeScore,passingYards:num(p.passing_yards),passingAttempts:num(p.attempts),passingTouchdowns:num(p.passing_tds),passingInterceptions:num(p.interceptions),rushingYards:num(p.rushing_yards),rushingAttempts:num(p.carries),rushingTouchdowns:num(p.rushing_tds),receivingYards:num(p.receiving_yards),targets:num(p.targets),receptions:num(p.receptions),receivingTouchdowns:num(p.receiving_tds)});}
 for(const r of result.sort((a,b)=>a.kickoff.localeCompare(b.kickoff)))teams[r.playerId]=r.team;
 for(const p of Object.values(personnel.current))teams[p.id]=p.team;
 if(!result.length||!currentGames.length||!Object.keys(personnel.current).length)throw Error('Season or roster coverage missing; previous artifact retained.');
 const throughWeek=currentGames.filter(g=>g.status==='final').reduce((a,g)=>Math.max(a,g.week??0),0);
 const data:SeasonData={season,throughWeek,rows:result,games:currentGames,teams,personnel,football:context.football,teamWins:buildWinReport(games,season,now.getTime(),week)};return data;
 }finally{db.closeSync()}}});
}
