import {sql} from "drizzle-orm";
import {getDb} from "@/db";
export const runtime="nodejs",dynamic="force-dynamic";
export async function GET(){
 try{
 const rows=await getDb().execute(sql`SELECT id,stored_at FROM market_feed_cache WHERE id IN ('global','scorecards:v1','research:context:v1')`);
 const at=(id:string)=>{const value=rows.find(r=>r.id===id)?.stored_at;return value?new Date(String(value)).toISOString():null;};
 return Response.json({available:true,marketAt:at("global"),resultsAt:at("scorecards:v1"),researchAt:at("research:context:v1")},{headers:{"Cache-Control":"public,max-age=30,s-maxage=60"}});
 }catch{return Response.json({available:false},{status:503,headers:{"Cache-Control":"no-store"}});}
}
