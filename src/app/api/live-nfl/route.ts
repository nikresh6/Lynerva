import { getActiveNflSlateGames } from "@/lib/nfl/live";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const games = await getActiveNflSlateGames();
  return Response.json({ games, fetchedAt: new Date().toISOString() }, {
    headers: {
      "Cache-Control": games.length ? (games.some(game => game.state === "in") ? "public, max-age=10, s-maxage=15" : "public, max-age=20, s-maxage=45") : "private, no-store",
    },
  });
}
