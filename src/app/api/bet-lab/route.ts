import { getContextObservation } from "@/lib/nfl/context-observations";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(request:Request){
 const id=new URL(request.url).searchParams.get("id");
 if(!id)return Response.json({available:false,message:"Open a saved model observation to view its context."},{headers:{"Cache-Control":"no-store"}});
 try{
  const value=await getContextObservation(id);
  if(!value)return Response.json({available:false,message:"Saved observation unavailable."},{status:404});
  const context=value.weather as {data?:{indoor:boolean;kickoffAt:string;weather?:{temperatureF:number;windMph:number;precipitationProbability:number}}};
  const w=context.data;
  return Response.json({available:Boolean(w?.indoor||w?.weather),indoor:w?.indoor??false,kickoffAt:w?.kickoffAt,condition:w?.indoor?"Sheltered":w?.weather?"Saved forecast":"Unavailable",temperatureF:w?.weather?.temperatureF??null,windMph:w?.weather?.windMph??null,rainChance:w?.weather?.precipitationProbability??null,capturedAt:value.capturedAt},{headers:{"Cache-Control":"public,max-age=300,s-maxage=3600"}});
 }catch{return Response.json({available:false},{status:503});}
}
