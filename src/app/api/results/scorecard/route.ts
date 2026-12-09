import {getSavedResults} from "@/lib/research/consumer-data";
export const runtime="nodejs",dynamic="force-dynamic",maxDuration=15;
export async function GET(){const data=await getSavedResults();return Response.json({weeks:data?.weeks??[],published:data?.at??null},{status:data?200:503,headers:{"Cache-Control":data?"public,max-age=30,s-maxage=60":"no-store"}});}
