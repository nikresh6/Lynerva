import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { contextResearchCohorts,contextResearchForecasts,contextResearchOutcomes,contextResearchVersions } from "@/db/schema";
import type { MarketOpportunity } from "@/lib/markets/types";
import type { DailyContext } from "@/lib/nfl/context-daily";
import { extractContextFeatures,personKey,FEATURE_VERSION } from "./context-features";
import { fitContext,predictContext,compareProspective,weekBucket,validFeatures,type ContextVersion,type ResearchRow } from "./context-challenger";
import { acquireJobLease } from "@/lib/background/job-lease";
import { metricCount } from "@/lib/operations/metrics";
import {calibration,postgameContextSlices} from "./research-audit";
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const HOUR=3600000;
const time=(x:unknown)=>Date.parse(String(x));
const families=new Set(["passing_yards","passing_touchdowns","rushing_yards","receiving_yards","receptions","fantasy_points","rushing_touchdowns","receiving_touchdowns"]);
type Version={id:string;model:ContextVersion};
async function latestVersion(asOf:number):Promise<Version|null>{
 const rows=await getDb().execute(sql`SELECT id,payload FROM context_research_versions WHERE trained_at < ${new Date(asOf).toISOString()}::timestamptz ORDER BY trained_at DESC LIMIT 1`);
 const row=rows[0];if(!row)return null;
 const model=row.payload as ContextVersion;
 return model.featureVersion===FEATURE_VERSION&&model.trainedAt<asOf&&validFeatures(model.weights)?{id:String(row.id),model}:null;
}
// Independent from rank, edge, recommended side and published scorecard.
export async function captureContextResearch(opportunities:MarketOpportunity[]){
 const now=Date.now(),db=getDb();
 const games=new Map<string,MarketOpportunity[]>();
 for(const m of opportunities){
  const obs=m.modelObservation,c=m.canonical,k=time(obs?.kickoffAt),at=time(obs?.capturedAt);
  if(m.platform!=="kalshi"||m.isLive||m.status!=="open"||!c||!families.has(c.family)||c.direction!=="over"||c.parseConfidence!=="high"||!c.matchup||!obs?.contextObservationId||!Number.isFinite(at)||!(at<now&&now<k&&k-now<=3*HOUR)||k-at>3*HOUR||m.model.probabilityBps===null||!Number.isFinite(m.model.probabilityBps)||m.model.probabilityBps<0||m.model.probabilityBps>10000)continue;
  const key=hash(FEATURE_VERSION+":"+c.matchup+":"+obs.kickoffAt);
  const list=games.get(key)??[];list.push(m);games.set(key,list);
 }
 if(!games.size)return {captured:0};
 const version=await latestVersion(Math.min(...[...games.values()].flat().map(m=>time(m.modelObservation?.capturedAt))));
 const contexts=new Map<string,{payload:unknown;daily:DailyContext|null}>();
 const dailyCache=new Map<string,DailyContext|null>();
 let captured=0;
 for(const [cohortId,markets] of games){
  const kickoff=time(markets[0]!.scheduledKickoffAt);
  if(!Number.isFinite(kickoff)||Date.now()>=kickoff)continue;
  // A cohort is frozen in one transaction. Never replace it on subsequent ticks.
  const existing=await db.execute(sql`SELECT id FROM context_research_cohorts WHERE id=${cohortId}`);if(existing.length)continue;
  const representatives=new Map<string,MarketOpportunity>();
  for(const m of markets.toSorted((a,b)=>hash(a.platformMarketId).localeCompare(hash(b.platformMarketId)))){
   const key=personKey(m.canonical!.subject)+":"+m.canonical!.family;
   if(!representatives.has(key))representatives.set(key,m);
  }
  const selected=[...representatives.values()].slice(0,24);
  const rows:(typeof contextResearchForecasts.$inferInsert)[]=[];
  for(const m of selected){
   const obs=m.modelObservation!,contextId=obs.contextObservationId!;
   if(!contexts.has(contextId)){
    const found=await db.execute(sql`SELECT payload,payload->'daily'->>'id' AS daily_id FROM nfl_context_observations WHERE id=${contextId} AND captured_at < kickoff_at`);
    if(found[0]){
     const dailyId=found[0].daily_id==null?null:String(found[0].daily_id);
     if(dailyId&&!dailyCache.has(dailyId)){
      const dailyRows=await db.execute(sql`SELECT payload FROM nfl_context_daily WHERE id=${dailyId}`);
      dailyCache.set(dailyId,(dailyRows[0]?.payload as DailyContext|undefined)??null);
     }
     contexts.set(contextId,{payload:found[0].payload,daily:dailyId?dailyCache.get(dailyId)??null:null});
    }
   }
   const context=contexts.get(contextId);if(!context)continue;
   const features=extractContextFeatures(m,context.payload,context.daily);if(!features)continue;
   const baseline=m.model.probabilityBps!,at=time(obs.capturedAt);
   const prediction=version&&version.model.trainedAt<at?predictContext(baseline,features,version.model):null;
   rows.push({id:hash(cohortId+":"+m.platformMarketId),cohortId,ticker:m.platformMarketId,family:m.canonical!.family,capturedAt:new Date(at),kickoffAt:new Date(kickoff),baselineBps:baseline,challengerBps:prediction,versionId:prediction===null?null:version!.id,features,contextId});
  }
  if(!rows.length||Date.now()>=kickoff)continue;
  const stored=await db.transaction(async tx=>{
   const frozenAt=new Date();
   if(frozenAt.getTime()>=kickoff)return 0;
   const inserted=await tx.insert(contextResearchCohorts).values({id:cohortId,kickoffAt:new Date(kickoff),capturedAt:frozenAt,candidateCount:representatives.size}).onConflictDoNothing().returning({id:contextResearchCohorts.id});
   if(!inserted.length)return 0;
   await tx.insert(contextResearchForecasts).values(rows);
   return rows.length;
  });captured+=stored;
 }
 metricCount("contextResearchCaptured",captured);
 return {captured};
}
export async function pendingContextTickers(limit:number){
 if(limit<=0)return [];
 const rows=await getDb().execute(sql`
 WITH due AS (
  SELECT f.ticker,min(f.kickoff_at) AS kickoff,min(a.attempted_at) AS attempted
  FROM context_research_forecasts f LEFT JOIN context_research_outcomes o ON o.forecast_id=f.id
  LEFT JOIN context_research_attempts a ON a.ticker=f.ticker
  WHERE o.forecast_id IS NULL AND f.kickoff_at <= now()-interval '4 hours' AND f.kickoff_at>=now()-interval '21 days'
  AND (a.attempted_at IS NULL OR a.attempted_at<now()-interval '6 hours')
  GROUP BY f.ticker ORDER BY min(a.attempted_at) NULLS FIRST,min(f.kickoff_at),f.ticker LIMIT ${Math.min(12,limit)}
 )
 INSERT INTO context_research_attempts(ticker,attempted_at,attempts)
 SELECT ticker,now(),1 FROM due
 ON CONFLICT(ticker) DO UPDATE SET attempted_at=excluded.attempted_at,attempts=context_research_attempts.attempts+1
 WHERE context_research_attempts.attempted_at<now()-interval '6 hours'
 RETURNING ticker
 `);
 return rows.map(r=>String(r.ticker));
}
export async function gradeContextTicker(ticker:string,result:"yes"|"no",settledAt:Date){
 const now=new Date();if(!Number.isFinite(settledAt.getTime())||settledAt>now)return;
 await getDb().execute(sql`
 INSERT INTO context_research_outcomes(forecast_id,outcome,settled_at,observed_at)
 SELECT id,${result==="yes"?1:0},${settledAt.toISOString()}::timestamptz,${now.toISOString()}::timestamptz
 FROM context_research_forecasts WHERE ticker=${ticker} AND kickoff_at<=${settledAt.toISOString()}::timestamptz AND captured_at<kickoff_at
 ON CONFLICT(forecast_id) DO NOTHING
 `);
}
// Reuse already verified official outcomes, including scorecard settlements,
// without duplicating any historical result or querying the provider.
export async function reuseKnownContextOutcomes(){
 await getDb().execute(sql`
 INSERT INTO context_research_outcomes(forecast_id,outcome,settled_at,observed_at)
 SELECT f.id,min(CASE WHEN p.features->>'recommendedSide'='no' THEN 1-r.outcome ELSE r.outcome END),min(r.settled_at),now()
 FROM context_research_forecasts f JOIN market_listings l ON l.platform='kalshi' AND l.platform_market_id=f.ticker
 JOIN predictions p ON p.listing_id=l.id JOIN prediction_results r ON r.prediction_id=p.id
 LEFT JOIN context_research_outcomes o ON o.forecast_id=f.id
 WHERE o.forecast_id IS NULL AND f.kickoff_at>=now()-interval '400 days' AND p.features->>'probabilityPerspective'='recommended_side'
 AND p.features->>'recommendedSide' IN ('yes','no') AND r.outcome IN (0,1)
 AND r.settlement_source='kalshi_market_result' AND r.settled_at>=f.kickoff_at AND r.settled_at<=now()
 GROUP BY f.id
 HAVING min(CASE WHEN p.features->>'recommendedSide'='no' THEN 1-r.outcome ELSE r.outcome END)=max(CASE WHEN p.features->>'recommendedSide'='no' THEN 1-r.outcome ELSE r.outcome END)
 ON CONFLICT(forecast_id) DO NOTHING
 `);
}
async function researchRows(asOf:number):Promise<ResearchRow[]>{
 const rows=await getDb().execute(sql`
 SELECT f.id,f.cohort_id,f.captured_at,f.kickoff_at,f.baseline_bps,f.challenger_bps,f.version_id,f.features,o.outcome,o.settled_at,o.observed_at
 FROM context_research_forecasts f JOIN context_research_outcomes o ON o.forecast_id=f.id
 LEFT JOIN context_research_versions v ON v.id=f.version_id
 WHERE o.observed_at < ${new Date(asOf).toISOString()}::timestamptz AND f.kickoff_at >= ${new Date(asOf-400*86400000).toISOString()}::timestamptz
 AND (f.version_id IS NULL OR (v.trained_at<f.captured_at AND v.payload->>'featureVersion'=${FEATURE_VERSION}))
 ORDER BY f.kickoff_at DESC,f.id LIMIT 12000
 `);
 return rows.flatMap(r=>validFeatures(r.features)&&(Number(r.outcome)===0||Number(r.outcome)===1)?[{id:String(r.id),cohortId:String(r.cohort_id),capturedAt:time(r.captured_at),kickoffAt:time(r.kickoff_at),observedAt:time(r.observed_at),settledAt:time(r.settled_at),baselineBps:Number(r.baseline_bps),challengerBps:r.challenger_bps==null?null:Number(r.challenger_bps),versionId:r.version_id==null?null:String(r.version_id),features:r.features,outcome:Number(r.outcome) as 0|1}]:[]);
}
const REPORT_ID="research:context:v1";
export async function refreshContextLearning(){
 const lease=await acquireJobLease("context-learning:v1",24*3600);if(!lease)return;
 const now=Date.now(),db=getDb();
 await reuseKnownContextOutcomes();
 const rows=await researchRows(now);
 const versionId=FEATURE_VERSION+":"+weekBucket(now);
 const existing=await db.execute(sql`SELECT id FROM context_research_versions WHERE id=${versionId}`);
 if(!existing.length){
  const fitted=fitContext(rows,now);
  if(fitted)await db.insert(contextResearchVersions).values({id:versionId,trainedAt:new Date(now),payload:fitted}).onConflictDoNothing();
 }
 const version=await latestVersion(Date.now()+1);
 const counts=await db.execute(sql`SELECT count(*)::int AS total,count(o.forecast_id)::int AS settled,count(DISTINCT f.cohort_id)::int AS games FROM context_research_forecasts f LEFT JOIN context_research_outcomes o ON o.forecast_id=f.id WHERE f.kickoff_at>=now()-interval '400 days'`);
 const featureCoverage=rows.length?{
  weather:rows.filter(r=>r.features[4]===0).length,
  depth:rows.filter(r=>r.features[6]===0).length,
  snapTrend:rows.filter(r=>r.features[9]===0).length,
  injury:rows.filter(r=>r.features[11]===0).length,
  teamHistory:rows.filter(r=>r.features[13]===0).length,
  opponent:rows.filter(r=>r.features[15]===0).length,
  denominator:rows.length,
 }:null;
 const report={generatedAt:new Date().toISOString(),featureVersion:FEATURE_VERSION,mode:"shadow-only",total:Number(counts[0]?.total??0),settled:Number(counts[0]?.settled??0),games:Number(counts[0]?.games??0),version:version?{id:version.id,trainedAt:new Date(version.model.trainedAt).toISOString(),trainRows:version.model.trainRows,trainGames:version.model.trainGames,trainWeeks:version.model.trainWeeks}:null,comparison:compareProspective(rows),featureCoverage,baselineCalibration:calibration(rows.map(r=>({probabilityBps:r.baselineBps,outcome:r.outcome}))),postgame:postgameContextSlices(rows),analysisWindowDays:400,analysisRowLimit:12000};
 await db.transaction(async tx=>{
  await tx.execute(sql`INSERT INTO research_audit_reports(id,kind,generated_at,payload) VALUES(${REPORT_ID+":"+report.generatedAt.slice(0,10)},'context',${report.generatedAt}::timestamptz,${JSON.stringify(report)}::jsonb) ON CONFLICT(id) DO NOTHING`);
  await tx.execute(sql`INSERT INTO market_feed_cache(id,payload,stored_at) VALUES(${REPORT_ID},${JSON.stringify(report)}::jsonb,now()) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,stored_at=excluded.stored_at`);
 });
 return report;
}
export type ContextResearchReport=NonNullable<Awaited<ReturnType<typeof refreshContextLearning>>>;
export async function readContextResearchReport():Promise<ContextResearchReport|null>{
 try{const rows=await getDb().execute(sql`SELECT payload FROM market_feed_cache WHERE id=${REPORT_ID}`);return (rows[0]?.payload as ContextResearchReport|undefined)??null;}catch{return null;}
}
