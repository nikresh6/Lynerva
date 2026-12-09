import {after} from "next/server";
export const runtime="nodejs",dynamic="force-dynamic";
export const maxDuration=300;
export async function GET(request:Request){
 const secret=process.env.CRON_SECRET;
 if(process.env.HUDDLEMARK_READ_ONLY_PREVIEW==="true"||!secret||request.headers.get("authorization")!==`Bearer ${secret}`)return Response.json({error:"Unauthorized"},{status:401});
 after(async()=>{try{const {scheduledScorecards}=await import("@/lib/background/scorecard-worker");await scheduledScorecards();}catch{console.error("[scorecard-tick] failed");}});
 if(process.env.PUSH_VAPID_PUBLIC_KEY&&process.env.PUSH_VAPID_PRIVATE_KEY&&process.env.PUSH_VAPID_SUBJECT)after(async()=>{try{const {runResearchDigests}=await import("@/lib/notifications/digest-worker");await runResearchDigests();}catch{console.error("[research-digest] failed");}});
 return Response.json({accepted:true,job:"scorecard-tick"},{status:202,headers:{"Cache-Control":"no-store"}});
}
