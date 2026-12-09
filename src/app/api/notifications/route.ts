import {createHash} from "node:crypto";
import {sql} from "drizzle-orm";
import {getDb} from "@/db";
import {getAuth} from "@/lib/auth";
import {safePushEndpoint,validTimezone,MAX_DEVICES,MAX_PER_USER} from "@/lib/notifications/policy";
import {pushConfig,validDeviceKeys} from "@/lib/notifications/web-push";
export const runtime="nodejs",dynamic="force-dynamic";
const reply=(body:object,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
const sameOrigin=(r:Request)=>r.headers.get("origin")===new URL(r.url).origin&&r.headers.get("sec-fetch-site")!=="cross-site";
const deviceId=(endpoint:string)=>createHash("sha256").update(endpoint).digest("hex");
async function sessionId(r:Request){try{return (await getAuth().api.getSession({headers:r.headers}))?.user.id??null;}catch{return null;}}
export async function GET(r:Request){
 const config=pushConfig(),id=await sessionId(r);
 if(!id)return reply({configured:!!config,signedIn:false});
 try{const rows=await getDb().execute(sql`SELECT count(*)::int AS count FROM research_push_devices WHERE user_id=${id}`);return reply({configured:!!config,signedIn:true,publicKey:config?.pub??null,devices:Number(rows[0]?.count??0)});}catch{return reply({error:"Settings unavailable"},503);}
}
export async function POST(r:Request){
 if(!sameOrigin(r))return reply({error:"Forbidden"},403);
 const userId=await sessionId(r);if(!userId)return reply({error:"Sign in required"},401);
 if(!pushConfig())return reply({error:"Push is not configured"},503);
 if(Number(r.headers.get("content-length")??0)>4096)return reply({error:"Too large"},413);
 try{
 const raw=await r.text();if(raw.length>4096)return reply({error:"Too large"},413);
 const {endpoint,p256dh,auth,timezone}=JSON.parse(raw);
 if([endpoint,p256dh,auth,timezone].some(v=>typeof v!=="string")||!safePushEndpoint(endpoint)||!validDeviceKeys(p256dh,auth)||!validTimezone(timezone))return reply({error:"Unsupported device subscription"},400);
 const id=deviceId(endpoint);
 const ok=await getDb().transaction(async tx=>{
  await tx.execute(sql`SELECT pg_advisory_xact_lock(710072)`);
  const old=await tx.execute(sql`SELECT user_id FROM research_push_devices WHERE id=${id}`);
  if(old.length&&old[0]?.user_id!==userId)return false;
  if(!old.length){const counts=await tx.execute(sql`SELECT count(*)::int AS total,count(*) FILTER(WHERE user_id=${userId})::int AS owned FROM research_push_devices`);if(Number(counts[0]?.total)>=MAX_DEVICES||Number(counts[0]?.owned)>=MAX_PER_USER)return false;}
  await tx.execute(sql`INSERT INTO research_push_devices(id,user_id,endpoint,p256dh,auth_secret,timezone) VALUES(${id},${userId},${endpoint},${p256dh},${auth},${timezone}) ON CONFLICT(id) DO UPDATE SET p256dh=excluded.p256dh,auth_secret=excluded.auth_secret,timezone=excluded.timezone WHERE research_push_devices.user_id=excluded.user_id`);
  return true;
 });
 return ok?reply({enabled:true}):reply({error:"Device limit or subscription ownership conflict"},409);
 }catch{return reply({error:"Unable to save device"},400);}
}
export async function DELETE(r:Request){
 if(!sameOrigin(r))return reply({error:"Forbidden"},403);
 const id=await sessionId(r);if(!id)return reply({error:"Sign in required"},401);
 try{await getDb().execute(sql`DELETE FROM research_push_devices WHERE user_id=${id}`);return reply({enabled:false});}catch{return reply({error:"Unable to disable notifications"},503);}
}
