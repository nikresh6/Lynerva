import "server-only";
import {sql} from "drizzle-orm";
import {getDb} from "@/db";
import {acquireJobLease} from "@/lib/background/job-lease";
import {withJobTelemetry} from "@/lib/operations/job-telemetry";
import {metricCount} from "@/lib/operations/metrics";
import {digestEvent,isDeliveryWindow} from "./policy";
import {pushConfig,sendResearchPush} from "./web-push";
export async function runResearchDigests(){
 const config=pushConfig();if(!config)return;
 const lease=await acquireJobLease("research-digest:v1",3600);if(!lease)return;
 await withJobTelemetry("research-digest",async()=>{
 const db=getDb(),now=Date.now();
 const reports=await db.execute(sql`SELECT stored_at FROM market_feed_cache WHERE id='research:context:v1'`);
 const at=reports[0]?.stored_at;const reportAt=at?new Date(String(at)).toISOString():null;
 const event=digestEvent(reportAt,now);
 const rows=await db.execute(sql`SELECT id,timezone FROM research_push_devices WHERE last_event IS DISTINCT FROM ${event.id} AND (last_attempt_at IS NULL OR last_attempt_at<now()-interval '24 hours') ORDER BY last_attempt_at NULLS FIRST,id LIMIT 100`);
 const due=rows.filter(r=>isDeliveryWindow(now,String(r.timezone))).slice(0,10);
 // Claim before sending. A crash cannot double-send; failed delivery is not
 // retried for the same event. Never include private account/market contents.
 for(const row of due){
  const claimed=await db.execute(sql`UPDATE research_push_devices SET last_event=${event.id},last_attempt_at=now(),last_status='attempted' WHERE id=${String(row.id)} AND last_event IS DISTINCT FROM ${event.id} AND (last_attempt_at IS NULL OR last_attempt_at<now()-interval '24 hours') RETURNING endpoint,p256dh,auth_secret`);
  const device=claimed[0];if(!device)continue;
  let status:string;try{status=await sendResearchPush({endpoint:String(device.endpoint),p256dh:String(device.p256dh),auth_secret:String(device.auth_secret)},event.kind,config);}catch{status="failed";}
  metricCount("push-"+status);
  if(status==="expired"||status==="invalid")await db.execute(sql`DELETE FROM research_push_devices WHERE id=${String(row.id)} AND last_event=${event.id}`);
  else await db.execute(sql`UPDATE research_push_devices SET last_status=${status} WHERE id=${String(row.id)} AND last_event=${event.id}`);
  if(status==="rate-limited")break;
 }
 });
}
