import { getWeeklyScorecards } from "@/lib/model/scorecard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  const weeks = await getWeeklyScorecards();
  return Response.json({ weeks }, {
    status: weeks.length ? 200 : 503,
    headers: { "Cache-Control": weeks.length ? "public, max-age=10, s-maxage=15" : "no-store" },
  });
}
