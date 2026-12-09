
export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (process.env.HUDDLEMARK_READ_ONLY_PREVIEW==="true" || !secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const [{acquireJobLease},{withJobTelemetry},{gradeFinalEspnGames}]=await Promise.all([import("@/lib/background/job-lease"),import("@/lib/operations/job-telemetry"),import("@/lib/background/railway-scheduler")]);
  const lease = await acquireJobLease("source-grading", 600);
  if (!lease) return Response.json({ ok: true, skipped: "already running or recently graded" });
  try {
    await withJobTelemetry("source-grading", () => gradeFinalEspnGames());
    return Response.json({ ok: true });
  } catch (error) {
    await lease.retryAfter(180).catch(() => undefined);
    console.error("[grading-cron] failed", error);
    return Response.json({ error: "Grading failed" }, { status: 500 });
  }
}
