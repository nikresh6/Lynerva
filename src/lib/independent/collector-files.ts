/**
 * Files the season collector writes on this Mac, outside the database. No access check here: pages go through
 * src/lib/read, and scripts/site-publish.ts sends them to a host with their lineage.
 */
import { readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { gunzipSync } from "node:zlib";
import type { GameWeek } from "@/lib/game/types";
import type { Pulse } from "@/lib/read/pulse";
import { readPlayerReport } from "./player-report";

export const PULSE_LINEAGE = [
  "nflverse-player-stats",
  "nflverse-team-stats",
  "nflverse-weekly-rosters",
  "nflverse-injuries",
  "nflverse-players",
  "nflverse-schedules",
  "nflverse-pbp",
];
export const SCORE_LINEAGE = ["nflverse-schedules", "nflverse-pbp"];

/** The report as a host stores it: the public parts only. src/lib/read/pulse.ts applies the time rules on each view. */
export async function pulseForSite(): Promise<Pulse | null> {
  const p = await readPlayerReport<Pulse>();
  return p && { ...p, radar: [], candidates: [] };
}

/** The newest score week. */
export async function scoresOnThisMac(): Promise<GameWeek | null> {
  const file = await readFile(homedir() + "/Library/Application Support/Huddlemark/2026/.huddlemark-local/score-v1/week.gz").catch(() => null);
  return file && (JSON.parse(gunzipSync(file, { maxOutputLength: 2_097_152 }).toString()) as GameWeek);
}

export type PlayerGrade={game:string;team:string;name:string;player:string;stat:string;mean:number;actual:number;model:string};
type StoredGrade=Omit<PlayerGrade,"actual">&{actual:number|string;issued:number;kick:number};
/** Graded player forecasts of the report's week, or of the last week with any. */
export async function gradesOnThisMac(pulse:Pick<Pulse,"at"|"week">):Promise<PlayerGrade[]>{
 const dir=homedir()+"/Library/Application Support/Huddlemark/2026/.huddlemark-local/players/";
 const versions=["independent-v3.2","independent-v3.1","independent-v3","independent-v2.4","independent-v2.3","independent-v2.2","independent-v1"];
 const files=(await readdir(dir).catch(()=>[])).filter(f=>/^2026_\d{2}_.*\.grades\.gz$/.test(f)&&+f.slice(5,7)<=pulse.week);
 for(const week of [...new Set(files.map(f=>+f.slice(5,7)))].sort((a,b)=>b-a)){
  const rows=await weekGrades(dir,files.filter(f=>+f.slice(5,7)===week),versions,Date.parse(pulse.at));
  if(rows.length)return rows;
 }
 return [];
}
async function weekGrades(dir:string,files:string[],versions:string[],until:number):Promise<PlayerGrade[]>{
 const latest=new Map<string,{at:number;rows:PlayerGrade[]}>();
 for(const file of files){
   try{
    const data=JSON.parse(gunzipSync(await readFile(dir+file),{maxOutputLength:2097152}).toString()) as {at:string;scores:StoredGrade[]};
    const at=Date.parse(data.at),game=file.split(".")[0]!;
    if(!(at<=until&&at>(latest.get(game)?.at??0)))continue;
    const valid=data.scores.filter(g=>g.game===game&&g.issued<g.kick&&g.kick<at);
    const model=versions.find(v=>valid.some(r=>r.model===v));
    const rows=valid.flatMap(({team,name,player,stat,mean,actual,model:v})=>model&&v===model&&typeof actual==="number"&&Number.isFinite(mean)?[{team,name,player,game,stat,mean,actual,model}]:[]);
    latest.set(game,{at,rows});
   }catch{continue}
 }
 return [...latest.values()].flatMap(r=>r.rows);
}
