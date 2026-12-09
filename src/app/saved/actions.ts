"use server";
import {headers} from "next/headers";
import {revalidatePath} from "next/cache";
import {sql} from "drizzle-orm";
import {getAuth} from "@/lib/auth";
import {getDb} from "@/db";
import {reportRef} from "@/lib/research/public-report";
import {getPublicReport} from "@/lib/research/public-data";
export async function setResearchBookmark(kind:string,key:string,save:boolean,expectedUserId:string){
 const ref=reportRef(kind,key);
 if(!ref||typeof save!=="boolean")return {ok:false,message:"Invalid report."};
 try{
  const session=await getAuth().api.getSession({headers:await headers()});
  const id=session?.user.id;if(!id||id!==expectedUserId)return {ok:false,message:"Sign in again to update saved reports."};
  if(save&&!await getPublicReport(ref))return {ok:false,message:"Report unavailable."};
  const db=getDb();
  if(save){
   const ok=await db.transaction(async tx=>{
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"bookmarks:"+id},0))`);
    const rows=await tx.execute(sql`SELECT count(*)::int AS total, count(*) FILTER(WHERE kind=${kind} AND report_key=${key})::int AS existing FROM research_bookmarks WHERE user_id=${id}`);
    if(Number(rows[0]?.total)>=100&&!Number(rows[0]?.existing))return false;
    await tx.execute(sql`INSERT INTO research_bookmarks(user_id,kind,report_key) VALUES(${id},${kind},${key}) ON CONFLICT DO NOTHING`);return true;
   });
   if(!ok)return {ok:false,message:"Saved report limit reached (100)."};
  }else await db.execute(sql`DELETE FROM research_bookmarks WHERE user_id=${id} AND kind=${kind} AND report_key=${key}`);
  revalidatePath("/saved");return {ok:true,message:save?"Saved privately.":"Removed from saved reports."};
 }catch{return {ok:false,message:"Unable to update saved reports."};}
}
