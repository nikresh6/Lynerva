import { COUNTING, type Counting } from "./types";
export type RecapRow={week:number;season:number;name:string;stat:string;predicted:number;actual:number;id:string};
export type RecapStat={stat:Counting;n:number;mae:number;bias:number;closest:RecapRow;furthest:RecapRow};
export type RecapWeek={season:number;week:number;stats:RecapStat[]};
/** Compare like units only. All eligible settled active outcomes count, including misses. */
export function buildRecap(rows:RecapRow[]):RecapWeek[]{
  const grouped=new Map<string,RecapRow[]>();
  for(const r of rows){if(!r.id||!r.name||!COUNTING.includes(r.stat as Counting)||!Number.isFinite(r.actual)||!Number.isFinite(r.predicted)||!Number.isInteger(r.week)||!Number.isInteger(r.season))continue;const key=`${r.season}:${r.week}:${r.stat}`;const list=grouped.get(key)??[];list.push(r);grouped.set(key,list);}
  const weeks=new Map<string,RecapWeek>();
  for(const list of grouped.values()){const first=list[0]!;const key=`${first.season}:${first.week}`;const w=weeks.get(key)??{season:first.season,week:first.week,stats:[]};const ranked=list.sort((a,b)=>Math.abs(a.predicted-a.actual)-Math.abs(b.predicted-b.actual)||a.id.localeCompare(b.id));const n=list.length;w.stats.push({stat:first.stat as Counting,n,mae:list.reduce((a,r)=>a+Math.abs(r.predicted-r.actual),0)/n,bias:list.reduce((a,r)=>a+r.predicted-r.actual,0)/n,closest:ranked[0]!,furthest:ranked.at(-1)!});weeks.set(key,w);}
  return [...weeks.values()].sort((a,b)=>b.season-a.season||b.week-a.week).slice(0,8).map(w=>({...w,stats:w.stats.sort((a,b)=>COUNTING.indexOf(a.stat)-COUNTING.indexOf(b.stat))}));
}
