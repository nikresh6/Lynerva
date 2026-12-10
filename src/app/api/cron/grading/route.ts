import { acquireJobLease } from "@/lib/background/job-lease";
import { gradeFinalEspnGames } from "@/lib/background/railway-scheduler";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (process.env.HUDDLEMARK_EXTERNAL_WORKER === "true") return Response.json({ ok: true, skipped: "External worker active" });
  const lease = await acquireJobLease("source-grading", 600);
  if (!lease) return Response.json({ ok: true, skipped: "already running or recently graded" });
  try {
    await gradeFinalEspnGames();
    return Response.json({ ok: true });
  } catch (error) {
    await lease.retryAfter(180).catch(() => undefined);
    console.error("[grading-cron] failed", error);
    return Response.json({ error: "Grading failed" }, { status: 500 });
  }
}
