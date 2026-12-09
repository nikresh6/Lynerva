import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { currentNflSeason } from "@/lib/nfl/nflverse";
import type { NflScheduleGame } from "@/lib/nfl/schedule-match";
import { DAY, parseCollectionState, type CollectionState } from "./collection-policy";

const STATE_ID = "scheduler:collection:v2";
const gameDate = (date: Date) => {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  return ["year","month","day"].map(type => parts.find(part => part.type === type)?.value).join("-");
};
export async function readCollectionState(now = Date.now()) {
  const rows = await getDb().execute(sql`SELECT payload FROM market_feed_cache WHERE id = ${STATE_ID}`);
  return parseCollectionState(rows[0]?.payload, now);
}
// Call only while owning the collection-tick lease. State is durable across workers.
export async function writeCollectionState(state: CollectionState) {
  await getDb().execute(sql`
    INSERT INTO market_feed_cache(id,payload,stored_at)
    VALUES (${STATE_ID}, ${JSON.stringify(state)}::jsonb, now())
    ON CONFLICT(id) DO UPDATE SET payload=excluded.payload, stored_at=excluded.stored_at
  `);
}
export async function readCollectionSchedule(now = Date.now()) {
  const season = currentNflSeason();
  const db = getDb();
  const coverage = await db.execute(sql`
    SELECT count(*)::int AS games, max(updated_at) AS latest
    FROM nfl_games WHERE season = ${season} AND season_type='REG'
  `);
  const count = Number(coverage[0]?.games ?? 0);
  const latest = Date.parse(String(coverage[0]?.latest ?? ""));
  const available = count > 0 && Number.isFinite(latest) && latest <= now + 60_000 && now - latest <= 3 * DAY;
  if (!available) return { available: false, games: [] as NflScheduleGame[] };
  const rows = await db.execute(sql`
    SELECT id, season, week, season_type, kickoff_at, home_team, away_team, stadium, roof, venue_location
    FROM nfl_games WHERE season=${season} AND season_type='REG'
      AND kickoff_at >= ${new Date(now - 2 * DAY).toISOString()}::timestamptz
      AND kickoff_at <= ${new Date(now + 10 * DAY).toISOString()}::timestamptz
      AND lower(status) NOT IN ('cancelled','canceled','postponed')
    ORDER BY kickoff_at LIMIT 80
  `);
  const games: NflScheduleGame[] = rows.flatMap(row => {
    const kickoff = new Date(String(row.kickoff_at));
    if (!Number.isFinite(kickoff.getTime()) || !row.id || !row.home_team || !row.away_team) return [];
    return [{
      gameId: String(row.id), season: Number(row.season), week: row.week == null ? null : Number(row.week),
      seasonType: String(row.season_type), gameday: gameDate(kickoff), kickoffAt: kickoff.toISOString(),
      homeTeam: String(row.home_team), awayTeam: String(row.away_team),
      stadium: row.stadium == null ? null : String(row.stadium), roof: row.roof == null ? null : String(row.roof), venueLocation: row.venue_location == null ? null : String(row.venue_location),
    }];
  });
  return { available: true, games };
}
