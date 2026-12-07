import { after } from "next/server";
import { getWeeklyScorecards, refreshWeeklyScorecards } from "@/lib/model/scorecard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
let lastQueued = 0;

export async function GET() {
  if (Date.now() - lastQueued >= 60_000) {
    lastQueued = Date.now();
    after(async () => {
      try { await refreshWeeklyScorecards(); }
      catch (error) { console.error("[scorecard-refresh] failed", error); }
    });
  }
  const weeks = await getWeeklyScorecards();
  return Response.json({ weeks }, {
    status: weeks.length ? 200 : 503,
    headers: { "Cache-Control": weeks.length ? "public, max-age=10, s-maxage=15" : "no-store" },
  });
}
