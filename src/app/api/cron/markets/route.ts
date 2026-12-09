import { after } from "next/server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (process.env.HUDDLEMARK_READ_ONLY_PREVIEW==="true" || !secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  // Acknowledgement is not a successful collection. Durable state and logs
  // report completion separately, and the worker's lease deduplicates ticks.
  after(async () => {
    try { const {runCollectionTick}=await import("@/lib/background/collection-worker");console.info("[collection-tick]", JSON.stringify(await runCollectionTick())); }
    catch { console.error("[collection-tick] failed; previous observation retained"); }
  });
  return Response.json({ accepted: true, job: "collection-tick" }, { status: 202, headers: { "Cache-Control": "no-store" } });
}
