import { refreshWeeklyScorecards } from "@/lib/model/scorecard";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (process.env.HUDDLEMARK_EXTERNAL_WORKER === "true") return Response.json({ ok: true, skipped: "External worker active" });
  try {
    const result = await refreshWeeklyScorecards();
    return Response.json({ ok: true, result });
  } catch (error) {
    console.error("[scorecard-cron] failed", error);
    return Response.json({ error: "Scorecard lock failed" }, { status: 500 });
  }
}
