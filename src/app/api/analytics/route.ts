import { and, asc, count, desc, eq, gte, isNotNull, lte, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { nflGames, nflPlayers, playerGameStats } from "@/db/schema";
import { currentNflSeason } from "@/lib/nfl/nflverse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const stats = {
  passingYards: playerGameStats.passingYards,
  passingTouchdowns: playerGameStats.passingTouchdowns,
  passingAttempts: playerGameStats.passingAttempts,
  rushingYards: playerGameStats.rushingYards,
  rushingAttempts: playerGameStats.rushingAttempts,
  receivingYards: playerGameStats.receivingYards,
  receptions: playerGameStats.receptions,
  targets: playerGameStats.targets,
} as const;
type Stat = keyof typeof stats;

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const season = currentNflSeason();
  const requested = params.get("stat") ?? "passingYards";
  if (!Object.prototype.hasOwnProperty.call(stats, requested)) return Response.json({error:"Unknown statistic"}, {status:400});
  const stat = requested as Stat;
  const column = stats[stat];
  const player = params.get("player");
  const mode = params.get("mode");
  try {
    const db = getDb();
    if (mode === "matchups") {
      const now = new Date();
      const rows = await db.select({id:nflGames.id, home:nflGames.homeTeam, away:nflGames.awayTeam, kickoff:nflGames.kickoffAt, week:nflGames.week, stadium:nflGames.stadium, roof:nflGames.roof})
        .from(nflGames).where(and(eq(nflGames.season,season),eq(nflGames.seasonType,"REG"),gte(nflGames.kickoffAt,now),lte(nflGames.kickoffAt,new Date(now.getTime()+8*86400000))))
        .orderBy(asc(nflGames.kickoffAt)).limit(32);
      return Response.json({season,matchups:rows},{headers:{"Cache-Control":"private, max-age=60"}});
    }
    const completed = and(eq(nflGames.season, season),eq(nflGames.seasonType,"REG"),eq(nflGames.status,"final"),isNotNull(nflGames.homeScore),isNotNull(nflGames.awayScore),lte(nflGames.kickoffAt,new Date()));
    if (player) {
      if(player.length>128) return Response.json({error:"Invalid player"},{status:400});
      const [identity] = await db.select({id:nflPlayers.id,name:nflPlayers.fullName,team:nflPlayers.team,position:nflPlayers.position}).from(nflPlayers).where(eq(nflPlayers.id,player)).limit(1);
      if(!identity)return Response.json({error:"Player not found"},{status:404});
      const games=await db.select({id:nflGames.id,week:nflGames.week,date:nflGames.kickoffAt,home:nflGames.homeTeam,team:playerGameStats.team,opponent:playerGameStats.opponent,...stats})
        .from(playerGameStats).innerJoin(nflGames,eq(playerGameStats.gameId,nflGames.id))
        .where(and(completed,eq(playerGameStats.playerId,player))).orderBy(desc(nflGames.kickoffAt)).limit(25);
      return Response.json({season,player:identity,games},{headers:{"Cache-Control":"private, max-age=60"}});
    }
    const opportunity = stat.startsWith("passing")?playerGameStats.passingAttempts:stat.startsWith("rushing")?playerGameStats.rushingAttempts:playerGameStats.targets;
    // Qualify by total recorded opportunity; retain zero production on qualifying recorded appearances.
    const avg=sql<number>`avg(${column})`.mapWith(Number);
    const games=count(column);
    const rows=await db.select({id:nflPlayers.id,name:nflPlayers.fullName,team:nflPlayers.team,position:nflPlayers.position,average:avg,games})
      .from(playerGameStats).innerJoin(nflGames,eq(playerGameStats.gameId,nflGames.id)).innerJoin(nflPlayers,eq(playerGameStats.playerId,nflPlayers.id))
      .where(and(completed,isNotNull(column)))
      .groupBy(nflPlayers.id,nflPlayers.fullName,nflPlayers.team,nflPlayers.position)
      .having(sql`count(${column}) >= 3 AND coalesce(sum(${opportunity}),0) > 0`)
      .orderBy(desc(avg),asc(nflPlayers.fullName)).limit(100);
    return Response.json({season,stat,players:rows},{headers:{"Cache-Control":"private, max-age=60"}});
  } catch(error) {
    console.error("Stored analytics read failed",error instanceof Error?error.name:"unknown");
    return Response.json({error:"Recorded NFL statistics are unavailable. Check the existing database and ingestion."},{status:503});
  }
}
