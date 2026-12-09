import { getActiveNflSlateGames, type LiveNflGame } from "@/lib/nfl/live";
export const runtime="nodejs";
export const dynamic="force-dynamic";
let cached:{games:LiveNflGame[];fetchedAt:string}|null=null;
let pending:Promise<void>|null=null;
function ttl(games:LiveNflGame[]){
  const now=Date.now();
  if(games.some(g=>g.state==="in" || g.state==="pre" && Math.abs(Date.parse(g.startsAt)-now)<5*60_000))return 15_000;
  if(games.some(g=>g.state==="pre" && Date.parse(g.startsAt)-now<6*60*60_000))return 120_000;
  return 300_000;
}
export async function GET(){
  if(!cached || Date.now()-Date.parse(cached.fetchedAt)>=ttl(cached.games)){
    if(!pending)pending=(async()=>{const games=await getActiveNflSlateGames();if(games.length)cached={games,fetchedAt:new Date().toISOString()};})().finally(()=>{pending=null;});
    await pending;
  }
  const value=cached??{games:[],fetchedAt:null};
  const stale=!cached||Date.now()-Date.parse(cached.fetchedAt)>=ttl(cached.games);
  return Response.json({...value,stale},{headers:{"Cache-Control":stale?"private, no-store":value.games.some(g=>g.state==="in")?"public, max-age=10, s-maxage=15":"public, max-age=30, s-maxage=60"}});
}
