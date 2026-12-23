import "server-only";
/**
 * The evaluated result history: built from stored rows, published as an artifact and read from it.
 * Jobs import this too, so it must not import page or request code.
 */
import { sql } from "drizzle-orm";
import { getDb, getSqlClient } from "@/db";
import { pgArtifactStore } from "@/lib/compute/artifact-store-pg";
import { servedArtifact } from "@/lib/compute/served";
import { MARKET_INPUTS } from "@/lib/governance/display";
import { currentNflSeason } from "@/lib/nfl/nflverse";
import { notQuarantined, QUARANTINE } from "@/lib/quarantine";
import { buildPerformance, type EvalInput } from "./build";
import type { PerformanceData } from "./types";

const FIVE_MINUTES = 5 * 60_000;
/** Bump when buildPerformance or the query changes what it returns, so stored results are rebuilt. */
const BUILD_VERSION = 1;

type Row = Record<string, unknown>;
const ms = (v: unknown) => (v instanceof Date ? v.getTime() : Date.parse(String(v)));
const json = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v ?? {}) as Record<string, unknown>;

/** Reads stored rows only. Writes nothing, calls no provider and runs no model. */
export async function readEvaluationInput(): Promise<EvalInput> {
  const db = getDb();
  const [predictions, settlements, games, players, stats, picks, total] = (await Promise.all([
    db.execute(sql`select p.id, p.listing_id, p.model_version_id, p.predicted_at, p.predicted_probability_bps, p.executable_price_bps, p.features, n.family, n.threshold
      from predictions p join normalized_markets n on n.id = p.normalized_market_id where ${notQuarantined(sql`p.created_at`)}`),
    db.execute(sql`select prediction_id, outcome from prediction_results`),
    db.execute(sql`select id, season, week, kickoff_at, home_team, away_team from nfl_games`),
    db.execute(sql`select id, full_name from nfl_players`),
    db.execute(sql`select player_id, game_id, passing_yards, passing_touchdowns, passing_interceptions, rushing_yards, rushing_touchdowns, receiving_yards, receptions, receiving_touchdowns from player_game_stats`),
    db.execute(sql`select prediction_id, locked_at, created_at from weekly_scorecard_picks`),
    db.execute(sql`select count(*)::int as n from predictions where ${notQuarantined(sql`created_at`)}`),
  ])) as unknown as Row[][];
  const cols = ["passing_yards", "passing_touchdowns", "passing_interceptions", "rushing_yards", "rushing_touchdowns", "receiving_yards", "receptions", "receiving_touchdowns"];
  return {
    season: currentNflSeason(),
    totalPredictions: Number(total[0]?.n ?? 0),
    generatedAt: new Date().toISOString(),
    predictions: predictions!.map((r) => ({
      id: String(r.id), listingId: String(r.listing_id), modelVersionId: r.model_version_id ? String(r.model_version_id) : null, predictedAt: ms(r.predicted_at),
      probabilityBps: Number(r.predicted_probability_bps), priceBps: Number(r.executable_price_bps), features: json(r.features), family: String(r.family), threshold: Number(r.threshold),
    })),
    settlements: settlements!.map((r) => ({ predictionId: String(r.prediction_id), outcome: Number(r.outcome) })),
    games: games!.map((r) => ({ id: String(r.id), season: Number(r.season), week: Number(r.week), kickoff: ms(r.kickoff_at), home: String(r.home_team), away: String(r.away_team) })),
    players: players!.map((r) => ({ id: String(r.id), name: String(r.full_name) })),
    stats: stats!.map((r) => ({ playerId: String(r.player_id), gameId: String(r.game_id), values: Object.fromEntries(cols.map((c) => [c, r[c] === null || r[c] === undefined ? null : Number(r[c])])) })),
    scorecardPredictionIds: picks!.map((r) => String(r.prediction_id)),
    scorecardTiming: picks!.map((r) => ({ predictionId: String(r.prediction_id), lockedAt: ms(r.locked_at), writtenAt: ms(r.created_at) })),
  };
}

/**
 * Changes when something the result shows has changed. It reads content, not "updated at" times,
 * because jobs rewrite those on unchanged rows. New predictions count from the next day: until a
 * result arrives they cannot add a record, and rebuilding on every collection would reload the whole
 * history. The counting happens in the database and returns one row.
 */
export async function evaluationVersion() {
  const rows = (await getDb().execute(sql`select
    (select count(*) || ':' || coalesce(max(created_at)::text, '') from predictions where created_at < date_trunc('day', now())) as predictions,
    (select count(*) || ':' || coalesce(sum(outcome), 0) || ':' || coalesce(max(created_at)::text, '') from prediction_results) as results,
    (select count(*) || ':' || coalesce(sum(coalesce(passing_yards, 0) + coalesce(passing_touchdowns, 0) + coalesce(passing_interceptions, 0) + coalesce(rushing_yards, 0) + coalesce(rushing_touchdowns, 0) + coalesce(receiving_yards, 0) + coalesce(receptions, 0) + coalesce(receiving_touchdowns, 0)), 0) from player_game_stats) as stats,
    (select count(*) || ':' || coalesce(sum(hashtext(concat_ws('|', id, status, kickoff_at, home_team, away_team, home_score, away_score))::bigint), 0) from nfl_games) as games,
    (select count(*) || ':' || coalesce(sum(hashtext(id || '|' || full_name)::bigint), 0) from nfl_players) as players,
    (select count(*) || ':' || coalesce(max(created_at)::text, '') from weekly_scorecard_picks) as picks`)) as unknown as Row[];
  return { build: BUILD_VERSION, season: currentNflSeason(), quarantine: QUARANTINE, ...rows[0] };
}

const performance = servedArtifact<PerformanceData>({
  key: "performance",
  lineage: MARKET_INPUTS,
  store: () => pgArtifactStore(getSqlClient()),
  version: evaluationVersion,
  build: async () => buildPerformance(await readEvaluationInput()),
  ttlMs: FIVE_MINUTES,
});

/** Evaluated records from the stored database. Real data only; sample mode never reaches here. Callers ask the gate first. */
export const getPerformanceData = () => performance.read();

/** Rebuilds the stored result if its inputs changed. Jobs call this; page views never do. */
export const publishPerformance = () => performance.publish();
