import { buildMarketClientPayload } from "@/lib/markets/client-payload";
import { getBoardMarketOpportunities } from "@/lib/markets/snapshot-store";
const normalize=(s:string)=>s.toUpperCase().split(/[^A-Z]+/).filter(Boolean).map(t=>t==="WSH"?"WAS":t==="JAC"?"JAX":t==="LA"?"LAR":t).sort().join("-");

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const game = url.searchParams.get("game")?.trim() ?? "";

  if (!game) {
    return Response.json(
      { opportunities: [], providers: [], ratedCount: 0, displayedCount: 0, fetchedAt: new Date().toISOString() },
      { status: 400 },
    );
  }

  const board=await getBoardMarketOpportunities();
  const payload=buildMarketClientPayload({...board,opportunities:board.stale?[]:board.opportunities.filter(m=>normalize(m.canonical?.matchup??"")===normalize(game))});

  return Response.json(payload, {
    headers: {
      "Cache-Control": "no-store, max-age=0",
    },
  });
}
