import { currentNflSeason, refreshNflHistoryIfDue } from "@/lib/nfl/nflverse";

export const runtime = "nodejs";
export const maxDuration = 300;

async function handle(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (process.env.HUDDLEMARK_EXTERNAL_WORKER === "true") return Response.json({ ok: true, skipped: "External worker active" });

  const url = new URL(request.url);
  const defaultSeason = currentNflSeason();
  const season = Number(url.searchParams.get("season") ?? defaultSeason);
  const result = await refreshNflHistoryIfDue(season);
  return Response.json({ ok: true, ...result });
}

export const GET = handle;
export const POST = handle;
