import { getUpcomingScorecard } from "@/lib/model/scorecard";
import { resultsPickKey } from "@/lib/model/results-pick-key";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

let cached: { at: number; body: unknown } | null = null;
let pending: Promise<unknown> | null = null;

async function readShortlist() {
    const week = await getUpcomingScorecard();
    const currentlySlated = week?.picks.filter(
      (pick) =>
        pick.trackingStatus === "slated" &&
        pick.platform &&
        pick.platformMarketId,
    ) ?? [];
    return {
        week: week?.label ?? null,
        expectedPicks: week?.expectedPicks ?? 15,
        starred: currentlySlated.map((pick) => ({
          key: resultsPickKey({
            platform: pick.platform!,
            platformMarketId: pick.platformMarketId!,
            platformOutcomeId: pick.platformOutcomeId,
            side: pick.side,
          }),
          slot: pick.slot,
          lockAt: pick.lockAt,
        })),
        generatedAt: new Date().toISOString(),
      };
}

export async function GET() {
  try {
    if (!cached || Date.now() - cached.at >= 120_000) {
      if (!pending) pending = readShortlist().then(body => {
        cached = { at: Date.now(), body };
        return body;
      }).finally(() => { pending = null; });
      await pending;
    }
    return Response.json(cached!.body, { headers: { "Cache-Control": "public, max-age=30, s-maxage=60" } });
  } catch (error) {
    console.error("Results shortlist unavailable", error);
    return Response.json(
      { error: "Results shortlist unavailable", starred: [] },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
