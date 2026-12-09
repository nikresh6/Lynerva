import { getContextObservation } from "@/lib/nfl/context-observations";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(request:Request){
 const id=new URL(request.url).searchParams.get("id")??"";
 try{
  const value=await getContextObservation(id);
  if(!value)return Response.json({available:false},{status:404});
  // Publish only weather and aggregate coverage; no redistribution of raw injury,
  // roster or player-history data. Snapshot is immutable, not live information.
  const injury=value.injury as {status:string;observedAt:string|null;rows:unknown[]};
  const history=value.history as {status:string;count:number};
  return Response.json({available:true,game:value.game,capturedAt:value.capturedAt,weather:value.weather,daily:value.daily,injury:{status:injury.status,observedAt:injury.observedAt,count:injury.rows.length},history:{status:history.status,count:history.count},coachingIntent:value.coachingIntent},{headers:{"Cache-Control":"public,max-age=300,s-maxage=3600"}});
 }catch{return Response.json({available:false},{status:503,headers:{"Cache-Control":"no-store"}});}
}
