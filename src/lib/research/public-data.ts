import "server-only";
import {sql} from "drizzle-orm";
import {getDb} from "@/db";
import {unstable_cache} from "next/cache";
import type {WeeklyScorecard} from "@/lib/model/scorecard";
import {publicWeek,publicWeekFromCard,publicContext,reportRef,reportTitle,type ReportRef,type PublicReport} from "./public-report";
const asIso=(v:unknown)=>{const n=Date.parse(String(v??""));return Number.isFinite(n)?new Date(n).toISOString():null;};
// Only saved public research records. No auth, tracker, market providers or live collection.
async function readReport(kind:string,key:string):Promise<PublicReport|null>{
 const ref=reportRef(kind,key);if(!ref)return null;
 const db=getDb();
 if(ref.kind==="context"){
  const rows=await db.execute(sql`SELECT payload,generated_at FROM research_audit_reports WHERE id=${"research:context:v1:"+key} AND kind='context'`);
  const at=asIso(rows[0]?.generated_at);return at?publicContext(ref,at,rows[0]?.payload):null;
 }
 const current=await db.execute(sql`SELECT stored_at,payload FROM market_feed_cache WHERE id='scorecards:v1'`);
 const at=asIso(current[0]?.stored_at),payload=current[0]?.payload;
 if(at&&Array.isArray(payload)){
  const card=(payload as WeeklyScorecard[]).find(x=>x.key===key);
  if(card){const report=publicWeekFromCard(ref,at,card);if(report)return report;}
 }
 // Recover older weekly audits from the existing append-only report archive.
 const previous=await db.execute(sql`SELECT generated_at, item AS audit FROM research_audit_reports
 CROSS JOIN LATERAL jsonb_array_elements(payload->'weeks') item
 WHERE kind='scorecards' AND generated_at>=now()-interval '400 days'
 AND item->>'key'=${key} ORDER BY generated_at DESC LIMIT 1`);
 const published=asIso(previous[0]?.generated_at);return published?publicWeek(ref,published,previous[0]?.audit):null;
}
const cached=unstable_cache(readReport,["public-research-v1"],{revalidate:120});
export async function getPublicReport(ref:ReportRef){if(!reportRef(ref.kind,ref.key))return null;return cached(ref.kind,ref.key);}
export const listPublicReports=unstable_cache(async()=>{
 const db=getDb();
 const rows=await db.execute(sql`SELECT DISTINCT item->>'key' AS key FROM research_audit_reports CROSS JOIN LATERAL jsonb_array_elements(payload->'weeks') item WHERE kind='scorecards' AND generated_at>=now()-interval '400 days' ORDER BY key DESC LIMIT 80`);
 const current=await db.execute(sql`SELECT payload FROM market_feed_cache WHERE id='scorecards:v1'`);
 const contexts=await db.execute(sql`SELECT to_char(generated_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS key FROM research_audit_reports WHERE kind='context' AND generated_at>=now()-interval '400 days' ORDER BY generated_at DESC LIMIT 30`);
 const refs=new Map<string,ReportRef>();
 for(const key of [...rows.map(r=>String(r.key)),...(Array.isArray(current[0]?.payload)?(current[0].payload as WeeklyScorecard[]).map(w=>w.key):[])]){
  const ref=reportRef("week",key);if(ref)refs.set("week:"+key,ref);
 }
 for(const row of contexts){const key=String(row.key),ref=reportRef("context",key);if(ref)refs.set("context:"+key,ref);}
 return [...refs.values()].sort((a,b)=>a.kind===b.kind?(a.kind==="week"?Number(b.key.slice(0,4))-Number(a.key.slice(0,4))||Number(b.key.split("-")[2])-Number(a.key.split("-")[2]):b.key.localeCompare(a.key)):a.kind==="week"?-1:1).map(ref=>({...ref,title:reportTitle(ref)}));
},["public-research-index-v1"],{revalidate:300});
