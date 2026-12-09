// Keep this CLI entrypoint module-scoped; other scripts also define main().
export {};
// Standalone Node worker, independent of Vercel gateway. No browser or order API.
// Requires an explicitly configured server-side DATABASE_URL and opt-in flag.
async function main(){
 if(process.env.HUDDLEMARK_WORKER_ENABLED!=="true")throw Error("Worker not enabled");
 if(process.env.HUDDLEMARK_READ_ONLY_PREVIEW==="true"||process.env.USE_MARKET_FIXTURES==="true")throw Error("Invalid worker environment");
 if(!process.env.DATABASE_URL)throw Error("DATABASE_URL missing");
 const mode=process.argv[2]??"tick";
 if(mode==="check"){
  const {getDb}=await import("@/db");const {sql}=await import("drizzle-orm");
  const rows=await getDb().execute(sql`SELECT EXISTS(SELECT 1 FROM information_schema.tables WHERE table_name='context_research_forecasts') AS schema_ready`);
  if(rows[0]?.schema_ready!==true)throw Error("Migrations required");
  await Promise.all([import("@/lib/background/collection-worker"),import("@/lib/background/scorecard-worker"),import("@/lib/nfl/nflverse"),import("@/lib/notifications/digest-worker")]);
  console.log("Worker database schema and Node entrypoints ready");return;
 }
 if(mode!=="tick")throw Error("Unknown worker mode");
 const {currentNflSeason}=await import("@/lib/nfl/season");
 const {refreshNflHistoryIfDue}=await import("@/lib/nfl/nflverse");
 const {runCollectionTick}=await import("@/lib/background/collection-worker");
 const {scheduledScorecards}=await import("@/lib/background/scorecard-worker");
 let failures=0;
 // Independent leases and attempt clocks already exist in these functions.
 for(const [name,run] of [["history",()=>refreshNflHistoryIfDue(currentNflSeason())],["collection",runCollectionTick],["scorecards",scheduledScorecards]] as const){
  try{const result=await run();console.log("[worker]",name,JSON.stringify(result??{completed:true}));}catch{failures++;console.error("[worker]",name,"failed");}
 }
 if(process.env.PUSH_VAPID_PUBLIC_KEY&&process.env.PUSH_VAPID_PRIVATE_KEY&&process.env.PUSH_VAPID_SUBJECT){
  try{const {runResearchDigests}=await import("@/lib/notifications/digest-worker");await runResearchDigests();}catch{failures++;console.error("[worker] digest failed");}
 }
 if(failures)throw Error(failures+" worker stages failed");
}
main().then(()=>process.exit(0),()=>{console.error("Research worker unsuccessful");process.exit(1);});
