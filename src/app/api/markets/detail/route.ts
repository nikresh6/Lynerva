import { getMarketOpportunities } from "@/lib/markets/snapshot-store";
import { expandOverUnderSides } from "@/lib/markets/client-payload";
import { starKey } from "@/lib/markets/board-read-model";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const key = params.get("key"), quoteAt = params.get("quoteAt"), modelAt = params.get("modelAt");
  const headers = { "Cache-Control": "private, no-store" };
  if (!key || key.length > 512 || !quoteAt || !Number.isFinite(Date.parse(quoteAt)) || !modelAt || !Number.isFinite(Date.parse(modelAt))) return Response.json({error:"Invalid observation identity"},{status:400,headers});
  const payload = await getMarketOpportunities(600_000, false, true);
  if (payload.stale) return Response.json({error:"Observation is no longer current"},{status:409,headers});
  // No arbitrary provider requests; only find the identical saved observation.
  for (const row of payload.opportunities) {
    if (row.updatedAt !== quoteAt || row.modelObservation?.capturedAt !== modelAt) continue;
    const match = expandOverUnderSides(row,Date.parse(payload.fetchedAt)).find(m=>starKey(m)===key);
    if (match) return Response.json({market:match},{headers});
  }
  return Response.json({error:"Observation changed; refresh the board"},{status:409,headers});
}
