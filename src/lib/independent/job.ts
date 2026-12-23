/**
 * The weekly independent forecast job: rebuild derived tables from the local nflverse files, forecast the
 * next week with the frozen parameters, publish artifacts for pages, and freeze prospective rows before
 * kickoff. Reads no network. Unchanged inputs publish nothing and write no new rows.
 */
import { waitForRosters } from "./waiting";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Sql } from "postgres";
import { publishArtifact, type ArtifactStore } from "@/lib/compute/artifacts";
import { historyDir } from "@/lib/history/acquire";
import { buildDerived, derivedExists } from "@/lib/history/build";
import { categorize, inputHash, type FrozenRow } from "@/lib/research/prospective";
import { loadHistory, type History } from "./load";
import { buildWeek, LINEAGE, MODEL_VERSION, PROTOCOL_VERSION, unconditional, type Frozen, type WeekForecasts } from "./publish";
import { historyArtifacts } from "./history-artifacts";
import { buildPerformance } from "./performance";
import { buildRecap, type RecapRow } from "./recap";
import { COUNTING, type PlayerGame } from "./types";
import { publishSeasonArtifact } from "./season-artifact";
import { insertFrozen, insertOutcomes, type OutcomeRow } from "@/lib/ops/frozen";

/** Bump when the performance digest changes shape, so it is rebuilt. */
const PERFORMANCE_BUILD = 1;

export const PARAMS_PATH = join(process.cwd(), "src", "lib", "independent", "params-v1.json");

export function loadFrozen(path = PARAMS_PATH): { frozen: Frozen; parameterVersion: string } | null {
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf8");
  return { frozen: JSON.parse(text) as Frozen, parameterVersion: `params-v1:${createHash("sha256").update(text).digest("hex").slice(0, 12)}` };
}

type Manifest = { files?: { dataset: string; file: string; storedSha256?: string; downloadSha256: string; retrievedAt: string }[] };
/** Version of every stored file the forecasts read: dataset/file to hash and retrieval time. */
export function sourceVersions(dir: string): Record<string, string> {
  const path = join(dir, "manifest.json");
  if (!existsSync(path)) return {};
  const m = JSON.parse(readFileSync(path, "utf8")) as Manifest;
  return Object.fromEntries((m.files ?? []).map((f) => [`${f.dataset}/${f.file}`, `${(f.storedSha256 ?? f.downloadSha256).slice(0, 16)}@${f.retrievedAt}`]).sort());
}

/** Derived tables are rebuilt only when the manifest changed after the last build. */
function derivedStale(dir: string) {
  const report = join(dir, "derived", "build-report.json");
  if (!derivedExists(dir) || !existsSync(report)) return true;
  return statSync(join(dir, "manifest.json")).mtimeMs > statSync(report).mtimeMs;
}

/** The first regular-season week of the season with a game that has not kicked off. */
export function upcomingWeek(h: History, season: number, now: Date) {
  const weeks = h.teams.filter((t) => t.season === season && !t.final && t.kickoff > now.getTime()).map((t) => t.week);
  return weeks.length ? Math.min(...weeks) : null;
}

const marketKey = (gameId: string, playerId: string, stat: string) => `independent:${gameId}:${playerId}:${stat}`;

/** One frozen row per player and statistic. Conditional distribution plus the chance he plays. */
export const manifestDigest = (versions: Record<string, string>) => createHash("sha256").update(JSON.stringify(versions)).digest("hex").slice(0, 16);

export function freezeWeek(week: WeekForecasts, versions: Record<string, string>, parameterVersion: string, now: Date): FrozenRow[] {
  const rows: FrozenRow[] = [];
  const digest = manifestDigest(versions);
  for (const p of week.players) {
    for (const s of p.stats) {
      const player = { kind: "player", playerId: p.playerId, team: p.team, opponent: p.opponent, priorGames: p.priorGames, report: p.report, practice: p.practice };
      // The hash covers every file version; the row stores the digest of that map, kept once as artifact independent:manifest:<digest>.
      const hash = inputHash({ inputs: [{ kind: "history", sources: LINEAGE, versions, dataThroughWeek: week.dataThroughWeek }, player], parameterVersion, stat: s.stat, model: s.model });
      const inputs = [{ kind: "history", sources: LINEAGE, manifest: digest, files: Object.keys(versions).length, dataThroughWeek: week.dataThroughWeek }, player];
      const key = marketKey(p.gameId, p.playerId, s.stat);
      const cutoff = new Date(p.kickoff);
      const uncond = unconditional({ offset: s.pmf.offset, p: s.pmf.p }, p.activeChance);
      rows.push({
        id: `pf_${createHash("sha256").update(JSON.stringify([MODEL_VERSION, parameterVersion, key, hash])).digest("hex").slice(0, 32)}`,
        category: categorize("live", now, cutoff), model_role: "active", model_version: MODEL_VERSION, parameter_version: parameterVersion,
        protocol_version: PROTOCOL_VERSION, market_key: key, game_id: p.gameId, player_id: p.playerId, statistic: s.stat,
        threshold: null as unknown as number, direction: null as unknown as "over", generated_at: now, cutoff_at: cutoff,
        expected_value: s.mean,
        distribution: { conditionalOnActive: s.pmf, activeChance: p.activeChance, unconditionalMean: Math.round(uncond.p.reduce((a, q, i) => a + q * (uncond.offset + i), 0) * 100) / 100, publishedModel: s.model },
        probability_bps: null as unknown as number, published_probability_bps: null, market_price_bps: null, price_source_id: null, price_observed_at: null, fee_bps: null,
        strategy_eligible: false,
        uncertainty: { interval80: s.interval80, q10: s.q10, q90: s.q90, median: s.median, range80: s.range80 },
        inputs, input_hash: hash, source_versions: { "nflverse-manifest": digest },
        data_quality: { injuryReportAvailable: week.injuryReportAvailable, dataThroughWeek: week.dataThroughWeek },
        context: { family: p.families, season: week.season, week: week.week, position: p.position, name: p.name },
      });
    }
  }
  return rows;
}

export async function runIndependentForecasts(options: { sql: Sql; store: ArtifactStore; now?: Date; season: number; log?: (m: string) => void }) {
  const { sql, store, season } = options;
  const now = options.now ?? new Date();
  const log = options.log ?? (() => {});
  const dir = historyDir();
  const loaded = loadFrozen();
  if (!loaded) return { status: "blocked", reason: "Frozen parameters are missing. Run the research holdout step first." };
  const t0 = performance.now();
  if (derivedStale(dir)) {
    const report = await buildDerived(dir);
    writeFileSync(join(dir, "derived", "build-report.json"), JSON.stringify(report, null, 1));
  }
  const h = await loadHistory(dir);
  const settlement = await settleIndependent(sql, h.players, now);
  const week = upcomingWeek(h, season, now);
  if (week === null) return { status: "skipped", reason: "No game is scheduled yet.", settlement };
  const versions = sourceVersions(dir);
  const built = buildWeek({ teams: h.teams, players: h.players, names: h.names, frozen: loaded.frozen, parameterVersion: loaded.parameterVersion, season, week, now });
  const forecastMs = Math.round(performance.now() - t0);
  // Rosters for a new week arrive after the games end. Until then the week already on the pages stays up.
  const waiting = waitForRosters(built.week.players.length, season, week, log);
  if (waiting) return { ...waiting, settlement };
  const inputs = { versions, parameterVersion: loaded.parameterVersion, season, week };
  const published: Record<string, string> = {};
  for (const key of ["independent:week", `independent:week:${season}-${week}`]) {
    published[key] = await publishArtifact(store, { key, inputs, lineage: LINEAGE, build: async () => built.week, now });
  }
  for (const a of historyArtifacts(h, built.week, season)) {
    published[a.key] = await publishArtifact(store, { key: a.key, inputs: { versions, key: a.key }, lineage: LINEAGE, build: async () => a.value, now });
  }
  try {
    published["independent:season"] = await publishSeasonArtifact(store,season,week,now);
  } catch (error) { log(`Season enrichment unavailable: ${error instanceof Error ? error.message : String(error)}`); }
  const digest = manifestDigest(versions);
  published[`independent:manifest:${digest}`] = await publishArtifact(store, { key: `independent:manifest:${digest}`, inputs: { digest }, lineage: LINEAGE, build: async () => ({ digest, versions }), now });
  const rows = freezeWeek(built.week, versions, loaded.parameterVersion, now).filter((r) => r.category === "prospective");
  const written = await insertFrozen(sql, rows);
  const [track] = await sql<{ frozen: number; settled: number; inactive: number; weeks: number[] | null }[]>`
    SELECT (SELECT count(*)::int FROM prospective_forecasts WHERE model_version = ${MODEL_VERSION} AND category = 'prospective') AS frozen,
      (SELECT count(DISTINCT o.market_key)::int FROM prospective_outcomes o JOIN prospective_forecasts f ON f.market_key = o.market_key AND f.model_version = ${MODEL_VERSION} WHERE o.status = 'final') AS settled,
      (SELECT count(DISTINCT o.market_key)::int FROM prospective_outcomes o JOIN prospective_forecasts f ON f.market_key = o.market_key AND f.model_version = ${MODEL_VERSION} WHERE o.status = 'inactive') AS inactive,
      (SELECT array_agg(DISTINCT (context->>'week')::int) FROM prospective_forecasts WHERE model_version = ${MODEL_VERSION}) AS weeks`;
  const prospective = { frozen: track?.frozen ?? 0, settled: track?.settled ?? 0, inactive: track?.inactive ?? 0, weeks: (track?.weeks ?? []).sort((a, b) => a - b) };
  const perf = buildPerformance(undefined, prospective, now);
  if (perf) {
    published["independent:performance"] = await publishArtifact(store, { key: "independent:performance", inputs: { build: PERFORMANCE_BUILD, prospective, stats: inputHash(perf.stats), availability: perf.availability }, lineage: LINEAGE, build: async () => perf, now });
  }
  // One frozen pregame record per player/stat, latest eligible actual, no market inputs. Built once per existing job.
  const recapRows = await sql<RecapRow[]>`
    WITH f AS (SELECT DISTINCT ON (market_key) market_key,player_id,statistic,expected_value,context,generated_at
      FROM prospective_forecasts WHERE category='prospective' AND model_version=${MODEL_VERSION}
      AND generated_at <= cutoff_at AND price_source_id IS NULL AND market_price_bps IS NULL
      AND player_id IS NOT NULL AND expected_value IS NOT NULL AND context->>'season'=${String(season)}
      AND inputs->0->>'kind'='history' AND inputs->0->'sources'=${sql.json(LINEAGE)}::jsonb
      ORDER BY market_key,generated_at DESC,id DESC),
    o AS (SELECT DISTINCT ON (market_key) market_key,status,actual_value,source_id FROM prospective_outcomes
      WHERE market_key LIKE 'independent:%' ORDER BY market_key,observed_at DESC,recorded_at DESC,id DESC)
    SELECT (f.context->>'week')::int AS week,(f.context->>'season')::int AS season,f.context->>'name' AS name,
      f.statistic AS stat,f.expected_value AS predicted,o.actual_value AS actual,f.player_id AS id
    FROM f JOIN o USING(market_key) WHERE o.status='final' AND o.source_id='nflverse-player-stats' AND o.actual_value IS NOT NULL`;
  const recap = buildRecap(recapRows);
  published["independent:recap"] = await publishArtifact(store, {key:"independent:recap",inputs:recap,lineage:LINEAGE,build:async()=>recap,now});
  const counts = Object.values(published).reduce<Record<string, number>>((a, v) => ({ ...a, [v]: (a[v] ?? 0) + 1 }), {});
  log(`week ${season}-${week}: ${built.week.players.length} players projected, ${built.week.noProjection.length} without, ${rows.length} prospective rows, ${written} new`);
  return { status: "ok", settlement, season, week, players: built.week.players.length, noProjection: built.week.noProjection.length, artifacts: counts, frozenRows: rows.length, newRows: written, forecastMs };
}

/** Settles independent forecasts from the stored nflverse results: active players by their statistic, others as inactive. */
export async function settleIndependent(sql: Sql, players: readonly PlayerGame[], now: Date) {
  const pending = await sql<{ market_key: string; game_id: string; player_id: string; statistic: string }[]>`
    SELECT DISTINCT market_key, game_id, player_id, statistic FROM prospective_forecasts f
    WHERE model_version = ${MODEL_VERSION} AND cutoff_at < ${now}
      AND NOT EXISTS (SELECT 1 FROM prospective_outcomes o WHERE o.market_key = f.market_key AND o.status IN ('final', 'inactive', 'cancelled'))`;
  const byKey = new Map(players.map((p) => [`${p.gameId}|${p.id}`, p]));
  const results: OutcomeRow[] = [];
  for (const f of pending) {
    const row = byKey.get(`${f.game_id}|${f.player_id}`);
    if (!row || !row.final) continue;
    const stat = f.statistic as (typeof COUNTING)[number];
    const status = row.active ? "final" : "inactive";
    const value = row.active ? row.stats?.[stat] ?? 0 : null;
    const sourceId = row.active ? "nflverse-player-stats" : "nflverse-weekly-rosters";
    const id = `po_${createHash("sha256").update(JSON.stringify([f.market_key, sourceId, status, value])).digest("hex").slice(0, 32)}`;
    results.push({ id, ...f, status, actual_value: value, source_id: sourceId, observed_at: now });
  }
  return { pending: pending.length, settled: await insertOutcomes(sql, results) };
}
