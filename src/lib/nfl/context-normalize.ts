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
export function depthRows(rows:CsvRow[],now:number):DepthRow[]{
 if(!rows.length||!("dt" in rows[0])||!("pos_rank" in rows[0]))throw Error("Unsupported depth chart schema");
 const latest=new Map<string,number>();
 const valid:DepthRow[]=[];
 for(const r of rows){
  const at=Date.parse(r.dt),rank=nullableNumber(r.pos_rank),team=teamCode(r.team??"");
  if(!Number.isFinite(at)||at>now||!team||!r.player_name||!r.pos_abb||rank===null||rank<1||rank>10)continue;
  if(!/^(QB|RB|FB|WR|TE)/.test(r.pos_abb))continue;
  const sourceAt=new Date(at).toISOString();latest.set(team,Math.max(latest.get(team)??0,at));
  valid.push({team,player:r.player_name,gsis:r.gsis_id&&r.gsis_id!=="NA"?r.gsis_id:null,position:r.pos_abb,slot:r.pos_slot||r.pos_abb,rank,sourceAt});
 }
 return valid.filter(r=>Date.parse(r.sourceAt)===latest.get(r.team));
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
