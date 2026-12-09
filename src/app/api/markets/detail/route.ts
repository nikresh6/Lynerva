import {getMarketOpportunities} from "@/lib/markets/snapshot-store";
import {expandOverUnderSides} from "@/lib/markets/client-payload";
import {observationKey} from "@/lib/markets/group-observations";
import {isInspectableOpportunity} from "@/lib/markets/archive-policy";
export const runtime="nodejs",dynamic="force-dynamic",maxDuration=15;
export async function GET(request:Request){
 const p=new URL(request.url).searchParams,key=p.get("key"),quoteAt=p.get("quoteAt"),modelAt=p.get("modelAt"),snapshotAt=p.get("snapshotAt"),archived=p.get("archive")==="1";
 const headers={"Cache-Control":"private, no-store"},valid=(s:string|null)=>!!s&&Number.isFinite(Date.parse(s));
 if(!key||key.length>512||!valid(quoteAt)||(!valid(modelAt)&&!valid(snapshotAt))||(archived&&!valid(snapshotAt)))return Response.json({error:"Invalid observation identity"},{status:400,headers});
 const payload=await getMarketOpportunities(600000,archived,true);
 if((!archived&&payload.stale)||(snapshotAt&&snapshotAt!==payload.fetchedAt))return Response.json({error:"Observation changed or expired"},{status:409,headers});
 for(const row of payload.opportunities){
  if(row.updatedAt!==quoteAt||(modelAt?row.modelObservation?.capturedAt!==modelAt:!!row.modelObservation?.capturedAt))continue;
  const match=archived?[row].find(m=>isInspectableOpportunity(m)&&observationKey(m)===key):expandOverUnderSides(row,Date.parse(payload.fetchedAt)).find(m=>observationKey(m)===key);
  if(match)return Response.json({market:match},{headers});
 }
 return Response.json({error:"Observation changed; refresh the board"},{status:409,headers});
}
