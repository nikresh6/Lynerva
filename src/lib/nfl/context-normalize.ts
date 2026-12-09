export type CsvRow = Record<string,string>;
export function parseContextCsv(input:string):CsvRow[]{
 const rows:string[][]=[]; let row:string[]=[],cell="",quoted=false;
 for(let i=0;i<input.length;i++){
  const ch=input[i];
  if(ch==='"'){if(quoted&&input[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}
  else if(!quoted&&ch===","){row.push(cell);cell="";}
  else if(!quoted&&(ch==="\n"||ch==="\r")){if(ch==="\r"&&input[i+1]==="\n")i++;row.push(cell);if(row.some(Boolean))rows.push(row);row=[];cell="";}
  else cell+=ch;
 }
 if(quoted)throw Error("Malformed CSV");
 row.push(cell);if(row.some(Boolean))rows.push(row);
 const header=rows.shift()?.map((x,i)=>i===0?x.replace(/^\uFEFF/,""):x)??[];
 return rows.map(r=>Object.fromEntries(header.map((h,i)=>[h,r[i]??""])));
}
export function nullableNumber(value:unknown){if(value===null||value===undefined||String(value).trim()==="")return null;const n=Number(value);return Number.isFinite(n)?n:null;}
export function teamCode(v:string){const x=v.trim().toUpperCase();return x==="WSH"?"WAS":x==="JAC"?"JAX":x==="LA"?"LAR":x;}
export type DepthRow={team:string;player:string;gsis:string|null;position:string;slot:string;rank:number;sourceAt:string};
export class DepthAccumulator {
 private latest=new Map<string,number>();
 private byTeam=new Map<string,Map<string,DepthRow>>();
 constructor(private now:number){}
 add(r:CsvRow){
  const at=Date.parse(r.dt),rank=nullableNumber(r.pos_rank),team=teamCode(r.team??"");
  if(!Number.isFinite(at)||at>this.now||!team||!r.player_name||!r.pos_abb||rank===null||rank<1||rank>10)return;
  if(!/^(QB|RB|FB|WR|TE)/.test(r.pos_abb))return;
  const previous=this.latest.get(team)??0;
  if(at<previous)return;
  if(at>previous){this.latest.set(team,at);this.byTeam.set(team,new Map());}
  const item={team,player:r.player_name,gsis:r.gsis_id&&r.gsis_id!=="NA"?r.gsis_id:null,position:r.pos_abb,slot:r.pos_slot||r.pos_abb,rank,sourceAt:new Date(at).toISOString()};
  const map=this.byTeam.get(team)!;
  if(map.size<200)map.set([item.gsis??item.player,item.position,item.slot,item.rank].join(":"),item);
 }
 rows(){return [...this.byTeam.values()].flatMap(m=>[...m.values()]);}
}
export function depthRows(rows:CsvRow[],now:number):DepthRow[]{
 if(!rows.length||!("dt" in rows[0])||!("pos_rank" in rows[0]))throw Error("Unsupported depth chart schema");
 const accumulator=new DepthAccumulator(now);for(const row of rows)accumulator.add(row);return accumulator.rows();
}
// Streaming parser for large releases. Handles chunk-split quoted fields and
// escaped quotes, with bounded row size and no retained season-wide row array.
export async function* contextCsvRows(chunks:AsyncIterable<string>):AsyncGenerator<CsvRow>{
 let header:string[]|null=null, cells:string[]=[],cell="",quoted=false,closing=false,skipLf=false;
 function record(){const row=[...cells,cell];cells=[];cell="";if(!row.some(Boolean))return null;if(!header){header=row.map((h,i)=>i===0?h.replace(/^\uFEFF/,""):h);return null;}if(row.length!==header.length)throw Error("CSV row shape changed");return Object.fromEntries(header.map((h,i)=>[h,row[i]]));}
 for await(const chunk of chunks)for(const ch of chunk){
  if(skipLf){skipLf=false;if(ch==="\n")continue;}
  if(quoted){
   if(closing){if(ch==='"'){cell+='"';closing=false;continue;}quoted=false;closing=false;}
   else{if(ch==='"')closing=true;else cell+=ch;continue;}
  }
  if(ch==='"'&&cell===""){quoted=true;continue;}
  if(ch===","){cells.push(cell);cell="";}
  else if(ch==="\n"||ch==="\r"){const row=record();if(row)yield row;if(ch==="\r")skipLf=true;}
  else cell+=ch;
  if(cell.length>65536||cells.length>128)throw Error("CSV record exceeds budget");
 }
 if(quoted&&!closing)throw Error("Malformed CSV");
 const row=record();if(row)yield row;
}
export type SnapRow={team:string;player:string;pfrId:string;gameId:string;week:number;snaps:number|null;pct:number|null};
export function snapRows(rows:CsvRow[],completed:Set<string>):SnapRow[]{
 if(!rows.length||!("offense_pct" in rows[0])||!("pfr_player_id" in rows[0]))throw Error("Unsupported snap count schema");
 const seen=new Set<string>();return rows.flatMap(r=>{
  const week=nullableNumber(r.week),pct=nullableNumber(r.offense_pct),snaps=nullableNumber(r.offense_snaps),team=teamCode(r.team??"");
  if(!completed.has(r.game_id)||!r.pfr_player_id||!r.player||!team||week===null||r.game_type!=="REG"||!/^(QB|RB|FB|WR|TE)$/.test(r.position))return [];
  const key=r.game_id+":"+r.pfr_player_id;if(seen.has(key))return [];seen.add(key);
  return [{team,player:r.player,pfrId:r.pfr_player_id,gameId:r.game_id,week,snaps:snaps!==null&&snaps>=0?snaps:null,pct:pct!==null&&pct>=0&&pct<=1?pct:null}];
 });
}
export function roofExposure(roof:string|null|undefined){const r=roof?.trim().toLowerCase();return r==="dome"||r==="closed"?"sheltered":r==="open"||r==="outdoors"?"exposed":"unknown";}
