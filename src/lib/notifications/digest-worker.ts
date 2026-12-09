import "server-only";
import {sql} from "drizzle-orm";
import {getDb} from "@/db";
import {acquireJobLease} from "@/lib/background/job-lease";
import {withJobTelemetry} from "@/lib/operations/job-telemetry";
import {metricCount} from "@/lib/operations/metrics";
import {researchEvents,chooseResearchEvent,isDeliveryWindow,TOPICS} from "./policy";
import {pushConfig,sendResearchPush} from "./web-push";
const iso=(v:unknown)=>{const t=v instanceof Date?v.getTime():Date.parse(String(v??""));return Number.isFinite(t)?new Date(t).toISOString():null;};
export async function runResearchDigests(){
 if(process.env.HUDDLEMARK_READ_ONLY_PREVIEW==="true")return;
 const config=pushConfig();if(!config)return;
 const lease=await acquireJobLease("research-digest:v2",3600);if(!lease)return;
 await withJobTelemetry("research-digest",async()=>{
 const db=getDb(),now=Date.now();
 const rows=await db.execute(sql`SELECT
  (SELECT payload->'summary'->>'fetchedAt' FROM market_feed_cache WHERE id='global') AS market_at,
  (SELECT stored_at FROM market_feed_cache WHERE id='global') AS market_stored,
  (SELECT stored_at FROM market_feed_cache WHERE id='research:context:v1') AS report_at,
  (SELECT min(kickoff_at) FROM nfl_games WHERE kickoff_at>now() AND season_type='REG' AND lower(status) NOT IN ('cancelled','canceled','postponed')) AS next_kickoff,
  (SELECT max(r.settled_at) FROM prediction_results r JOIN weekly_scorecard_picks w ON w.prediction_id=r.prediction_id WHERE r.outcome IN (0,1) AND r.settled_at<=now()) AS settled_at`);
 const r=rows[0];if(!r)return;
 const events=researchEvents({marketAt:iso(r.market_at),marketStoredAt:iso(r.market_stored),reportAt:iso(r.report_at),nextKickoff:iso(r.next_kickoff),settledAt:iso(r.settled_at)},now);
 const devices=await db.execute(sql`SELECT id,timezone,topics,last_events,last_event FROM research_push_devices WHERE last_attempt_at IS NULL OR last_attempt_at<now()-interval '24 hours' ORDER BY last_attempt_at NULLS FIRST,id LIMIT 100`);
 let attempted=0;
 for(const row of devices){
  if(attempted>=10)break;
  if(!isDeliveryWindow(now,String(row.timezone)))continue;
  const seen={...(row.last_events&&typeof row.last_events==="object"?row.last_events as Record<string,unknown>: {})};
  if(typeof row.last_event==="string"){const kind=row.last_event.split(":")[0]!;if(!seen[kind])seen[kind]=row.last_event;}
  const event=chooseResearchEvent(events,row.topics,seen);if(!event)continue;
  const claimed=await db.execute(sql`UPDATE research_push_devices SET last_event=${event.id},last_events=last_events||${JSON.stringify({[event.kind]:event.id})}::jsonb,last_attempt_at=now(),last_status='attempted' WHERE id=${String(row.id)} AND (topics & ${TOPICS[event.kind]})<>0 AND (last_attempt_at IS NULL OR last_attempt_at<now()-interval '24 hours') AND (last_events->>${event.kind}) IS DISTINCT FROM ${event.id} RETURNING endpoint,p256dh,auth_secret`);
  const device=claimed[0];if(!device)continue;attempted++;
  let status:string;try{status=await sendResearchPush({endpoint:String(device.endpoint),p256dh:String(device.p256dh),auth_secret:String(device.auth_secret)},event.kind,config);}catch{status="failed";}
  metricCount("push-"+status);
  if(status==="expired"||status==="invalid")await db.execute(sql`DELETE FROM research_push_devices WHERE id=${String(row.id)} AND last_event=${event.id}`);
  else await db.execute(sql`UPDATE research_push_devices SET last_status=${status} WHERE id=${String(row.id)} AND last_event=${event.id}`);
  if(status==="rate-limited")break;
 }
 });
}
