import "server-only";
import {sql} from "drizzle-orm";
import {getDb} from "@/db";
import {acquireJobLease} from "@/lib/background/job-lease";
import {auditScorecard} from "./research-audit";
import type {WeeklyScorecard} from "./scorecard";
export async function archiveScorecardAudit(weeks:WeeklyScorecard[]){
 const lease=await acquireJobLease("scorecard-audit:v1",24*3600);if(!lease)return;
 const generatedAt=new Date().toISOString(),payload={generatedAt,method:"scorecard-audit-v1",weeks:weeks.map(auditScorecard),scope:"Published scorecards, not entire market universe"};
 await getDb().execute(sql`INSERT INTO research_audit_reports(id,kind,generated_at,payload) VALUES(${"scorecards:"+generatedAt.slice(0,10)},'scorecards',${generatedAt}::timestamptz,${JSON.stringify(payload)}::jsonb) ON CONFLICT(id) DO NOTHING`);
}
