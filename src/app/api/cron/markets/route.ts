import { getFreshMarketOpportunities } from "@/lib/markets/service";
import { persistMarkets } from "@/lib/markets/persist";

export const runtime = "nodejs";
export const maxDuration = 300;

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret && request.headers.get("authorization") === `Bearer ${secret}`);
}

export async function GET(request: Request) {
  if (!authorized(request)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (process.env.HUDDLEMARK_EXTERNAL_WORKER === "true") return Response.json({ ok: true, skipped: "External worker active" });
  const payload = await getFreshMarketOpportunities();
  if (payload.stale || !payload.opportunities.length) {
    return Response.json({ ok: false, skipped: true, reason: "No new market snapshot" });
  }
  // Retain the best pregame records and moneylines for future grading rather
  // than rewriting every alternate line on each serverless invocation.
  const pregame = payload.opportunities.filter((market) => !market.isLive && market.model.probabilityBps !== null);
  const top = pregame.toSorted((a, b) => (b.lynervaScore ?? b.opportunityScore ?? -Infinity) - (a.lynervaScore ?? a.opportunityScore ?? -Infinity)).slice(0, 160);
  const keep = new Set([...top, ...pregame.filter((market) => market.canonical?.family === "moneyline")]);
  const stored = await persistMarkets({ ...payload, opportunities: [...keep] });
  return Response.json({
    ok: true,
    fetchedAt: payload.fetchedAt,
    providers: payload.providers.map((provider) => ({
      provider: provider.provider,
      markets: provider.markets.length,
      error: provider.error,
    })),
    ...stored,
  });
}
