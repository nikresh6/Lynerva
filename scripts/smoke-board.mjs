// CI-only fixture smoke test: never write to a hosted database.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {setTimeout as delay} from "node:timers/promises";
import postgres from "postgres";
import {gzipSync} from "node:zlib";
const url=new URL(process.env.DATABASE_URL??"");
if(!["localhost","127.0.0.1"].includes(url.hostname)||url.pathname!=="/huddlemark_ci")throw Error("Requires isolated CI database");
const db=postgres(url.toString(),{max:1});
const origin="http://127.0.0.1:3001";
let server;
const now=Date.now(),iso=t=>new Date(t).toISOString();
const kickoff=iso(now+3600000);
const rows=Array.from({length:25},(_,i)=>({platform:"kalshi",platformMarketId:"CI-TEST-"+i,platformOutcomeId:null,eventTitle:"CI test",marketTitle:"Fixture "+i,outcomeLabel:"Fixture "+i,resolutionRules:null,status:"open",isLive:false,yesBidBps:4900,yesAskBps:5000,noBidBps:4900,noAskBps:5100,lastPriceBps:5000,liquidityCents:100000,volumeCents:100000,closesAt:kickoff,updatedAt:iso(now),sourceUrl:"https://example.com",scheduledKickoffAt:kickoff,canonical:{key:"ci-"+i,family:"receiving_yards",statistic:"receiving_yards",direction:"over",threshold:10,subject:"Fixture "+i,matchup:"CHI-GB",settlementDate:null,regulationOnly:true,parseConfidence:"high"},model:{probabilityBps:7000,reliabilityBps:8000,version:"ci",evidence:{last5Hits:4,last10Hits:7,seasonHits:7,seasonGames:10,sampleSize:10},factors:[]},recommendedSide:"yes",recommendedProbabilityBps:7000,executablePriceBps:5000,edgeBps:2000,expectedRoi:.4,riskReturn:1,spreadBps:100,opportunityScore:80,lynervaScore:80,scoreBreakdown:null,freshness:"fresh",discrepancyBps:null,equivalentPlatform:null,arbitrage:null}));
const payload={opportunities:rows,providers:[{provider:"kalshi",markets:[],fetchedAt:iso(now),error:null}],fetchedAt:iso(now),fixtureMode:true};
const envelope={encoding:"gzip-base64-v1",data:gzipSync(JSON.stringify(payload)).toString("base64"),summary:{fetchedAt:payload.fetchedAt,ratedCount:rows.length,providers:[]}};
try{
 await db`INSERT INTO market_feed_cache(id,payload,stored_at) VALUES('global',${db.json(envelope)},${iso(now)}::timestamptz),('global:board:v1',${db.json(envelope)},${iso(now)}::timestamptz) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,stored_at=excluded.stored_at`;
 server=spawn(process.execPath,["node_modules/next/dist/bin/next","start","-p","3001"],{env:{...process.env,USE_MARKET_FIXTURES:"false"},stdio:"inherit"});
 let ready=false;
 for(let i=0;i<30;i++){try{const r=await fetch(origin+"/api/health",{signal:AbortSignal.timeout(2000)});if(r.ok){ready=true;break;}}catch{}await delay(500);}
 assert.ok(ready,"Fresh test server must be ready");
 const start=performance.now();
 const response=await fetch(origin+"/api/markets?board=1&limit=12",{signal:AbortSignal.timeout(5000)});
 assert.equal(response.status,200);
 const data=await response.json();
 assert.equal(data.displayedCount,12,JSON.stringify({stale:data.stale,snapshot:data.snapshot,ratedCount:data.ratedCount,totalGroups:data.totalGroups}));assert.equal(data.totalGroups,25);assert.equal(data.stale,false);
 assert.ok(data.opportunities.length>=12&&data.opportunities.length<=24);
 assert.ok(response.headers.has("server-timing"));
 console.log("Board fixture cold request",Math.round(performance.now()-start),"ms",JSON.stringify(data).length,"bytes");
 const after=await db`SELECT count(*)::int AS n FROM operational_job_runs`;
 const before=after[0].n;
 const more=await fetch(origin+"/api/markets?board=1&limit=24",{signal:AbortSignal.timeout(5000)});
 assert.equal((await more.json()).displayedCount,24);
 assert.equal((await db`SELECT count(*)::int AS n FROM operational_job_runs`)[0].n,before,"Public read must not start jobs");
 const cron=await fetch(origin+"/api/cron/markets");
 assert.equal(cron.status,401);
 console.log("Board paging, read-only invariant and authenticated cron boundary verified.");
 for(const [path,expected] of [["/","Your research desk"],["/explore","Explore forecasts"],["/results","The record"],["/intelligence","Beyond the numbers"],["/profile","Your workspace"],["/updates","Your updates"],["/app-settings","Your update preferences"]]){
  const began=performance.now(),reply=await fetch(origin+path,{signal:AbortSignal.timeout(5000)});assert.equal(reply.status,200,path);const html=await reply.text();assert.ok(html.includes(expected),path+" missing expected screen");console.log("Consumer route",path,Math.round(performance.now()-began),"ms",html.length,"bytes");
 }
 const manifest=await fetch(origin+"/manifest.webmanifest");assert.equal(manifest.status,200);assert.equal((await manifest.json()).display,"standalone");
 const sw=await fetch(origin+"/huddlemark-sw.js");assert.equal(sw.status,200);assert.ok((await sw.text()).includes("Pregame research updated"));
 assert.equal((await db`SELECT count(*)::int AS n FROM operational_job_runs`)[0].n,before,"Consumer page reads must not start jobs");

}finally{server?.kill("SIGTERM");await db.end();}
