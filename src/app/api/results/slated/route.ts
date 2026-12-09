import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { recommendedPredictionPerspective } from "@/lib/model/prediction-perspective";
import { resultsPickKey } from "@/lib/model/results-pick-key";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

let cached: { at: number; body: Awaited<ReturnType<typeof readShortlist>> } | null = null;
let pending: Promise<Awaited<ReturnType<typeof readShortlist>>> | null = null;

// The durable pre-kickoff shortlist is the source of truth for stars.
// Grading a previous bucket or rebuilding the weekly Results view cannot
// remove a different bucket's saved selection.
async function readShortlist() {
  const rows = await getDb().execute(sql`
    WITH active AS (
      SELECT season, week, bucket, captured_at, lock_at, picks
      FROM scorecard_shortlist_snapshots
      WHERE lock_at > now() AND captured_at < lock_at
      ORDER BY lock_at
      LIMIT 10
    ), current_week AS (
      SELECT season, week FROM active ORDER BY lock_at LIMIT 1
    )
    SELECT a.season, a.week, a.bucket, a.captured_at, a.lock_at,
      item->>'id' AS expected_id, p.id AS prediction_id,
      p.predicted_at, p.predicted_probability_bps, p.executable_price_bps,
      p.edge_bps, p.features, l.platform, l.platform_market_id, l.platform_outcome_id
    FROM active a JOIN current_week w ON a.season=w.season AND a.week=w.week
    LEFT JOIN LATERAL jsonb_array_elements(a.picks) item ON true
    LEFT JOIN predictions p ON p.id=item->>'id' AND p.predicted_at<=a.captured_at
    LEFT JOIN market_listings l ON l.id=p.listing_id
    ORDER BY a.lock_at, (item->>'rank')::int
  `);
  const now = Date.now();
  if (!rows.length) {
    // A new slate with no saved snapshots still uses the verified publication
    // to distinguish a real empty list from a worker outage.
    // Inspect only the small publication metadata; no model/scorecard builder import.
    const publication=await getDb().execute(sql`SELECT stored_at, EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(payload)='array' THEN payload ELSE '[]'::jsonb END) w CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(w->'picks')='array' THEN w->'picks' ELSE '[]'::jsonb END) p WHERE p->>'trackingStatus'='slated' AND p->>'lockAt'>to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS')) AS has_active FROM market_feed_cache WHERE id='scorecards:v1'`);
    const at=Date.parse(String(publication[0]?.stored_at??""));
    if(!Number.isFinite(at)||now-at>=26*3600000||publication[0]?.has_active===true)throw Error("Verified shortlist unavailable");
    return { week: null, expectedPicks: 15, starred: [], stale: false, generatedAt: new Date().toISOString() };
  }
  const labels: Record<string,string> = { tnf:"TNF", sunday_noon:"Sunday noon", sunday_late:"Sunday late", snf:"SNF", mnf:"MNF" };
  const starred = rows.flatMap(row => {
    if (!row.expected_id) return [];
    if (!row.prediction_id || !row.platform || !row.platform_market_id || !row.features) {
      throw new Error("Saved shortlist prediction unavailable");
    }
    const perspective = recommendedPredictionPerspective({
      predictedProbabilityBps: Number(row.predicted_probability_bps),
      executablePriceBps: Number(row.executable_price_bps),
      edgeBps: Number(row.edge_bps),
      features: row.features as Record<string, number | string | boolean | null>,
    });
    return [{
      key: resultsPickKey({platform: String(row.platform), platformMarketId: String(row.platform_market_id),
        platformOutcomeId: row.platform_outcome_id == null ? null : String(row.platform_outcome_id), side: perspective.side}),
      slot: labels[String(row.bucket)] ?? String(row.bucket),
      lockAt: new Date(String(row.lock_at)).toISOString(),
    }];
  });
  const stale = rows.some(row =>
    now - Date.parse(String(row.captured_at)) > 15 * 60_000 ||
    (row.predicted_at != null && now - Date.parse(String(row.predicted_at)) > 8 * 60 * 60_000));
  return { week: `NFL Week ${rows[0]!.week}`, expectedPicks: 15, starred, stale, generatedAt: new Date().toISOString() };
}

export async function GET() {
  if(process.env.HUDDLEMARK_READ_ONLY_PREVIEW==="true")return Response.json({week:null,expectedPicks:15,starred:[],stale:true,generatedAt:new Date().toISOString()},{headers:{"Cache-Control":"public,max-age=60"}});
  try {
    if (!cached || Date.now() - cached.at >= 30_000) {
      if (!pending) pending = readShortlist().then(body => {
        cached = { at: Date.now(), body };
        return body;
      }).finally(() => { pending = null; });
      await pending;
    }
    const body = cached!.body;
    return Response.json({ ...body, starred: body.starred.filter(pick => pick.lockAt && Date.parse(pick.lockAt) > Date.now()) }, { headers: { "Cache-Control": "public, max-age=10, s-maxage=15" } });
  } catch (error) {
    console.error("Results shortlist unavailable", error);
    return Response.json(
      { error: "Results shortlist unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
