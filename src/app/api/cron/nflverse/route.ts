import {currentNflSeason} from "@/lib/nfl/season";

export const runtime = "nodejs";
export const maxDuration = 300;

async function handle(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (process.env.HUDDLEMARK_READ_ONLY_PREVIEW==="true" || !secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const defaultSeason = currentNflSeason();
  const season = Number(url.searchParams.get("season") ?? defaultSeason);
  const {refreshNflHistoryIfDue}=await import("@/lib/nfl/nflverse");
  const result = await refreshNflHistoryIfDue(season);
  return Response.json({ ok: true, ...result });
}

export const GET = handle;
export const POST = handle;
