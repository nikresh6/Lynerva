/**
 * The weekly intelligence job. Runs after the independent forecast job: builds the week's intelligence
 * artifacts (intel:week, intel:team:<TEAM>) with the frozen context model v2, freezes each published
 * distribution as a prospective row before kickoff, and settles past rows from stored nflverse results.
 *
 * Frozen rows are inserted once (ON CONFLICT DO NOTHING) and never edited. A new model version writes new rows.
 * Reads no network. Unchanged inputs publish nothing and write no rows.
 */
import { waitForRosters } from "@/lib/independent/waiting";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Sql } from "postgres";
import { publishArtifact, readArtifact, type ArtifactStore } from "@/lib/compute/artifacts";
import { derivedPermits } from "@/lib/governance/registry";
import { historyDir, readManifest } from "@/lib/history/acquire";
import { sha256File } from "@/lib/history/store";
import { loadHistory } from "@/lib/independent/load";
import { compact, summarizeStat, type ModelName, type WeekForecasts } from "@/lib/independent/publish";
import { atLeast, mean as pmfMean, quantile, shortestInterval } from "@/lib/independent/pmf";
import { categorize, inputHash, type FrozenRow } from "@/lib/research/prospective";
import { namedStarters, withReportedOut } from "@/lib/game/reported-out";
import { knownOut, loadIntelRaw } from "./context";
import { intelPath, type IntelTable } from "./derive";
import { buildIntelWeek, type FreezeSource, type Frozen, type Research } from "./publish";
import { loadPlayerWeeks } from "./weeks";
import { insertFrozen, insertOutcomes, type OutcomeRow } from "@/lib/ops/frozen";
import { buildRadar, loadRadarRows, loadRadarSchedule, RADAR_RULE, RADAR_VERSION, type RadarCall, type RadarExample } from "./radar";

export const INTEL_SOURCES = ["nflverse-player-stats", "nflverse-team-stats", "nflverse-schedules", "nflverse-weekly-rosters", "nflverse-injuries", "nflverse-players", "nflverse-pbp"];
/** Rows frozen by this job carry this model version; the frozen file's own name stays in the row's parameters. */
/** The published context model. v3.2 lets a starting quarterback score more per throw on days he throws less. v3.1 gives a starting quarterback a starter's passes and reads his running from his starts. v3 adds shares set against the whole room (C7) and team strength (C8), on top of the frozen v2.4 pieces. */
export const INTEL_MODEL_VERSION = "independent-v3.2";
/** Earlier models, unchanged: each is frozen once a week, on the first issue, so they can be compared on the same games. */
export const REFERENCE_MODEL_VERSIONS = ["independent-v3.1", "independent-v3", "independent-v2.4"] as const;
const paramsFile = (name: string) => join(process.cwd(), "src", "lib", "intel", name);
const PARAMS: Record<string, { label: string; files: string[] }> = {
  "independent-v3.2": { label: "v3.2", files: ["params-v2.4.json", "params-v3.json", "params-v3.1.json", "params-v3.2.json"] },
  "independent-v3.1": { label: "v3.1", files: ["params-v2.4.json", "params-v3.json", "params-v3.1.json"] },
  "independent-v3": { label: "v3", files: ["params-v2.4.json", "params-v3.json"] },
  "independent-v2.4": { label: "v2.4", files: ["params-v2.4.json"] },
};
const RESEARCH = join(process.cwd(), "docs", "eval", "intel");
/** Bump when the builder changes shape, so artifacts are rebuilt rather than served stale. */
const BUILD = 6;

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const marketKey = (gameId: string, playerId: string, stat: string) => `independent:${gameId}:${playerId}:${stat}`;

/** Later files add to or replace fields of earlier ones: v3 carries only what is new beside the frozen v2.4 file. */
function loadParams(model: string) {
  const { label, files } = PARAMS[model]!, paths = files.map(paramsFile);
  if (!paths.every((f) => existsSync(f))) return null;
  const texts = paths.map((f) => readFileSync(f, "utf8"));
  return { frozen: { ...(Object.assign({}, ...texts.map((t) => JSON.parse(t))) as Frozen), model }, parameterVersion: `${label}-${hash(texts.join("\n")).slice(0, 12)}` };
}

export function loadIntelInputs() {
  const main = loadParams(INTEL_MODEL_VERSION);
  if (!main) return null;
  const read = (f: string) => JSON.parse(readFileSync(join(RESEARCH, f), "utf8"));
  const research: Research = { breakout: read("breakout.json"), validation: read("validation.json"), holdout: read("holdout.json") };
  return { ...main, references: REFERENCE_MODEL_VERSIONS.flatMap((v) => loadParams(v) ?? []), research, researchHash: hash(JSON.stringify(research)) };
}

/** One frozen row per player and statistic, conditional on the player being active. */
export function freezeIntel(rows: readonly FreezeSource[], o: { season: number; week: number; dataThroughWeek: number | null; parameterVersion: string; protocol: string; manifest: string; injuryReport: boolean; now: Date; model?: string;
  /** Players reported out and a newly named starter, by team. They change that team's forecasts, so they are part of its frozen inputs. */
  reported?: ReadonlyMap<string, string[]> }): FrozenRow[] {
  const version = o.model ?? INTEL_MODEL_VERSION;
  return rows.map((f) => {
    const key = marketKey(f.gameId, f.playerId, f.stat);
    const player = { kind: "player", playerId: f.playerId, team: f.team, opponent: f.opponent };
    const early = o.reported?.get(f.team);
    const input = [{ kind: "history", sources: INTEL_SOURCES, manifest: o.manifest, dataThroughWeek: o.dataThroughWeek }, player, ...(early ? [{ kind: "reported", facts: early }] : [])];
    const h = inputHash({ inputs: input, parameterVersion: o.parameterVersion, stat: f.stat, model: f.model });
    const q10 = quantile(f.pmf, 0.1), q90 = quantile(f.pmf, 0.9), median = quantile(f.pmf, 0.5);
    return {
      id: `pf_${hash(JSON.stringify([version, o.parameterVersion, key, h])).slice(0, 32)}`,
      category: categorize("live", o.now, new Date(f.kickoff)), model_role: "active", model_version: version, parameter_version: o.parameterVersion,
      protocol_version: o.protocol, market_key: key, game_id: f.gameId, player_id: f.playerId, statistic: f.stat,
      threshold: null as unknown as number, direction: null as unknown as "over", generated_at: o.now, cutoff_at: new Date(f.kickoff),
      expected_value: Math.round(pmfMean(f.pmf) * 100) / 100,
      // Six decimals, without outcomes rarer than one in a million: 60% smaller, and no chance shown anywhere changes.
      distribution: { conditionalOnActive: compact(f.pmf, 6), activeChance: null, publishedModel: f.model, atLeastMedian: atLeast(f.pmf, median) },
      probability_bps: null as unknown as number, published_probability_bps: null, market_price_bps: null, price_source_id: null, price_observed_at: null, fee_bps: null,
      strategy_eligible: false,
      uncertainty: { interval80: [q10, q90], q10, q90, median, range80: shortestInterval(f.pmf, 0.8) },
      inputs: input, input_hash: h, source_versions: { "nflverse-manifest": o.manifest },
      data_quality: { injuryReportAvailable: o.injuryReport, dataThroughWeek: o.dataThroughWeek },
      context: { family: null, season: o.season, week: o.week, position: f.position, name: f.name },
    } as FrozenRow;
  });
}

export async function runIntelWeek(options: { sql: Sql; store: ArtifactStore; season: number; week: number; now?: Date; log?: (m: string) => void; reissue?: boolean }) {
  const { sql, store, season, week } = options;
  const now = options.now ?? new Date();
  const log = options.log ?? (() => {});
  const permit = derivedPermits(INTEL_SOURCES, "displayPublic", "public");
  if (!permit.ok) return { status: "blocked", reason: "Lineage does not permit public display." };
  const loaded = loadIntelInputs();
  if (!loaded) return { status: "blocked", reason: "Frozen context model v2 is missing." };
  const dir = historyDir();
  const tables = (["usage", "qb_games", "team_ctx", "def_ctx", "defenders"] as IntelTable[]).map((t) => intelPath(dir, t));
  const missing = tables.filter((t) => !existsSync(t));
  if (missing.length) return { status: "blocked", reason: `Missing intelligence tables: ${missing.join(", ")}. Run scripts/history-build.ts.` };
  const manifest = readManifest(dir);
  const files = manifest.files.map((f) => [f.dataset, f.file, f.storedSha256 ?? f.downloadSha256]);
  const manifestDigest = hash(JSON.stringify(files)).slice(0, 16);
  const code = hash(["attempts.ts","starts.ts","publish.ts", "model.ts", "v3.ts", "context.ts", "breakout.ts", "weeks.ts", "teammate-evidence.ts", "job.ts", "radar.ts", "../independent/pmf.ts"].map((f) => readFileSync(join(process.cwd(), "src", "lib", "intel", f), "utf8")).join("\n"));
  const inputs = { build: BUILD, season, week, files, tables: await Promise.all(tables.map((t) => sha256File(t))), frozen: loaded.parameterVersion, research: loaded.researchHash, code, radar: null as unknown, reported: [] as string[] };

  const t0 = performance.now();
  const [history, raw, weeks, radarRows, schedule] = await Promise.all([loadHistory(dir), loadIntelRaw(dir), loadPlayerWeeks(dir, season - 1), loadRadarRows(dir), loadRadarSchedule(dir, season)]);
  // Reported absences count as out until the team files its own report, as they already do for the scores.
  const { players, early } = withReportedOut(history.players, season, week);
  const h = { ...history, players }, reported = new Map<string, string[]>();
  for (const p of early) reported.set(p.team, [...(reported.get(p.team) ?? []), p.id].sort());
  const starters = namedStarters(players, season, week);
  inputs.reported = [...early.map((p) => p.id), ...[...starters].map(([team, id]) => `${team} starts ${id}`)].sort();
  if (early.length) log(`reported out, not yet on an official report: ${early.map((p) => `${p.name} (${p.team})`).join(", ")}`);
  const settlement = await settleIntel(sql, h.players, now);
  const radar = buildRadar(radarRows, schedule, season);
  const radarSettled = radar ? await settleRadar(sql, radar.examples, now) : null;
  const radarLive = await radarRecord(sql);
  const built = await buildIntelWeek({ dir, h, raw, weeks, frozen: loaded.frozen, research: loaded.research, season, week, now, starters });
  for (const [team, id] of built.promoted) reported.set(team, [...(reported.get(team) ?? []), `starts ${id}`]);
  const buildMs = Math.round(performance.now() - t0);
  // An empty week never replaces the one on the pages.
  const waiting = waitForRosters(built.freeze.length, season, week, log);
  if (waiting) return { ...waiting, settlement };

  // One board for every page: the context model's distributions in the shape the forecast pages read,
  // with availability carried over from the independent week. Players without a context forecast are left out.
  const base = await readArtifact<WeekForecasts>(store, "independent:week", "public");
  const board = base && base.value.season === season && base.value.week === week
    ? intelBoard(base.value, built.freeze, { parameterVersion: loaded.parameterVersion, protocol: loaded.frozen.protocol, generatedAt: built.week.generatedAt }) : null;
  if (board && options.reissue) {
    // The re-issue follows the final injury report: a player ruled out since Tuesday leaves the board.
    const out = new Set(h.players.filter((p) => p.season === season && p.week === week && knownOut(p.reportStatus, p.rosterStatus)).map((p) => p.id));
    board.players = board.players.filter((p) => !out.has(p.playerId));
  }
  if (board && early.length) {
    const ids = new Set(early.map((p) => p.id));
    board.noProjection = [...board.noProjection, ...board.players.filter((p) => ids.has(p.playerId)).map(({ playerId, name, position, team }) => ({ playerId, name, position, team, reason: "Reported out this week." }))];
    board.players = board.players.filter((p) => !ids.has(p.playerId));
  }
  if (board) {
    // Breakout Watch and the Discover movers look forward: a player who is out or on injured reserve is not on the board, so is not shown.
    const onBoard = new Set(board.players.map((p) => p.playerId));
    built.week.watch = built.week.watch.filter((e) => onBoard.has(e.id));
    // A call for this week's game needs the player on this week's board; later weeks rely on his last roster status.
    if (radar) radar.week.calls = radar.week.calls.filter((c) => c.week !== week || onBoard.has(c.id));
    if (built.week.headlines) built.week.headlines.movers = built.week.headlines.movers.filter((m) => onBoard.has(m.id));
  }

  if (radar) built.week.radar = { ...radar.week, ...(radarLive ? { live: radarLive } : {}) };
  const radarParams = radar ? `${RADAR_VERSION}-${hash(JSON.stringify(radar.models)).slice(0, 12)}` : null;
  inputs.radar = radarParams ? { params: radarParams, live: radarLive } : null;
  const published: Record<string, string> = {};
  published["intel:week"] = await publishArtifact(store, { key: "intel:week", inputs, lineage: INTEL_SOURCES, build: async () => built.week, now });
  published[`intel:week:${season}-${week}`] = await publishArtifact(store, { key: `intel:week:${season}-${week}`, inputs, lineage: INTEL_SOURCES, build: async () => built.week, now });
  for (const t of built.teams) published[`intel:team:${t.team}`] = await publishArtifact(store, { key: `intel:team:${t.team}`, inputs, lineage: INTEL_SOURCES, build: async () => t, now });
  if (board && base) published["intel:board"] = await publishArtifact(store, { key: "intel:board", inputs: { inputs, base: base.value.generatedAt }, lineage: INTEL_SOURCES, build: async () => board, now });

  const rows = freezeIntel(built.freeze, { season, week, dataThroughWeek: built.week.dataThroughWeek, parameterVersion: loaded.parameterVersion, protocol: loaded.frozen.protocol, manifest: manifestDigest, reported, injuryReport: built.week.injuryReport.teams.length > 0, now })
    .filter((r) => r.category === "prospective");
  const written = await insertFrozen(sql, rows);
  // Each earlier model is frozen once a week, on its first issue, and never re-issued.
  let referenceWritten = 0;
  for (const reference of loaded.references) {
    const prefix = `${season}_${String(week).padStart(2, "0")}_%`;
    const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM prospective_forecasts WHERE model_version = ${reference.frozen.model} AND game_id LIKE ${prefix}`;
    if (n === 0) {
      const ref = await buildIntelWeek({ dir, h, raw, weeks, frozen: reference.frozen, research: loaded.research, season, week, now, ...(reference.frozen.v31 ? { starters } : {}) });
      const refRows = freezeIntel(ref.freeze, { season, week, dataThroughWeek: ref.week.dataThroughWeek, parameterVersion: reference.parameterVersion, protocol: reference.frozen.protocol, manifest: manifestDigest, reported, injuryReport: ref.week.injuryReport.teams.length > 0, now, model: reference.frozen.model })
        .filter((r) => r.category === "prospective");
      referenceWritten += await insertFrozen(sql, refRows);
    }
  }
  // Radar calls are frozen once, on the first issue of the week. A second run that week adds only calls not yet saved.
  const called = new Set((await sql<{ market_key: string }[]>`SELECT DISTINCT market_key FROM prospective_forecasts WHERE model_version = ${RADAR_VERSION} AND game_id LIKE ${`${season}_%`} AND cutoff_at > ${now}`).map((r) => r.market_key));
  const radarRowsFrozen = radar && radarParams && !options.reissue ? freezeRadar(radar.week.calls, { parameterVersion: radarParams, manifest: manifestDigest, season, now }).filter((r) => r.category === "prospective" && !called.has(r.market_key)) : [];
  const radarWritten = await insertFrozen(sql, radarRowsFrozen);
  log(`radar ${season}-${week}: ${radar?.week.calls.length ?? 0} calls, ${radarRowsFrozen.length} before kickoff, ${radarWritten} newly frozen, ${radarSettled?.settled ?? 0} settled`);
  const counts = Object.values(published).reduce<Record<string, number>>((a, v) => ({ ...a, [v]: (a[v] ?? 0) + 1 }), {});
  log(`intel ${season}-${week}${options.reissue ? " (re-issue)" : ""}: ${built.teams.length} teams, ${built.freeze.length} distributions, ${rows.length} before kickoff, ${written} newly frozen, ${referenceWritten} reference rows, ${buildMs}ms`);
  return { status: "ok", season, week, reissue: !!options.reissue, referenceRows: referenceWritten, settlement, radar: { calls: radar?.week.calls.length ?? 0, frozen: radarRowsFrozen.length, newRows: radarWritten, settled: radarSettled }, artifacts: counts, distributions: built.freeze.length, frozenRows: rows.length, newRows: written, buildMs };
}

const radarKey = (c: Pick<RadarCall, "gameId" | "id">) => `radar:${c.gameId}:${c.id}`;
/** One frozen row per radar call: the chance of a breakout over the team's next three games, conditional on playing two. */
export function freezeRadar(calls: readonly RadarCall[], o: { parameterVersion: string; manifest: string; season: number; now: Date }): FrozenRow[] {
  return calls.map((c) => {
    const key = radarKey(c);
    const input = [{ kind: "history", sources: INTEL_SOURCES, manifest: o.manifest }, { kind: "player", playerId: c.id, team: c.team, opponent: c.opponent, recent: c.recent }];
    const h = inputHash({ inputs: input, parameterVersion: o.parameterVersion, stat: "breakout3", model: RADAR_VERSION });
    const rule = RADAR_RULE[c.group];
    return {
      id: `pf_${hash(JSON.stringify([RADAR_VERSION, o.parameterVersion, key, h])).slice(0, 32)}`,
      category: categorize("live", o.now, new Date(c.kickoff)), model_role: "active", model_version: RADAR_VERSION, parameter_version: o.parameterVersion,
      protocol_version: RADAR_VERSION, market_key: key, game_id: c.gameId, player_id: c.id, statistic: "breakout3",
      threshold: rule.min, direction: "over", generated_at: o.now, cutoff_at: new Date(c.kickoff), expected_value: null as unknown as number,
      distribution: { chance: c.chance, base: c.base, jump: rule.jump, group: c.group, recent: c.recent, horizonGames: 3, minPlayed: 2 },
      probability_bps: Math.round(c.chance * 10000), published_probability_bps: null, market_price_bps: null, price_source_id: null, price_observed_at: null, fee_bps: null,
      strategy_eligible: false, uncertainty: {}, inputs: input, input_hash: h, source_versions: { "nflverse-manifest": o.manifest },
      data_quality: { injuryReportUsed: false }, context: { season: o.season, week: c.week, position: c.pos, name: c.name, why: c.why },
    } as FrozenRow;
  });
}

/** Settles radar rows once the three games are final: the average workload when he played two or more, else inactive. */
export async function settleRadar(sql: Sql, examples: readonly RadarExample[], now: Date) {
  const pending = await sql<{ market_key: string; game_id: string; player_id: string; week: number }[]>`
    SELECT DISTINCT market_key, game_id, player_id, (context->>'week')::int week FROM prospective_forecasts f
    WHERE model_version = ${RADAR_VERSION} AND cutoff_at < ${now}
      AND NOT EXISTS (SELECT 1 FROM prospective_outcomes o WHERE o.market_key = f.market_key AND o.status IN ('final', 'inactive', 'cancelled'))`;
  const byKey = new Map(examples.filter((e) => e.complete).map((e) => [`${e.season}|${e.week}|${e.id}`, e]));
  const results: OutcomeRow[] = [];
  for (const f of pending) {
    const e = byKey.get(`${f.game_id.slice(0, 4)}|${f.week}|${f.player_id}`);
    if (!e) continue;
    const status = e.future !== null ? "final" : "inactive";
    const value = e.future !== null ? Math.round(e.future * 1000) / 1000 : null;
    const id = `po_${hash(JSON.stringify([f.market_key, "nflverse-pbp", status, value])).slice(0, 32)}`;
    results.push({ id, market_key: f.market_key, game_id: f.game_id, player_id: f.player_id, statistic: "breakout3", status, actual_value: value, source_id: "nflverse-pbp", observed_at: now });
  }
  return { pending: pending.length, settled: await insertOutcomes(sql, results) };
}

/** The settled record of frozen radar calls: one row per market key, the earliest frozen. */
export async function radarRecord(sql: Sql) {
  const r = await sql<{ settled: number; hits: number; chance: number | null }[]>`
    WITH f AS (SELECT DISTINCT ON (market_key) market_key, probability_bps, threshold, (distribution->>'base')::float base, (distribution->>'jump')::float jump
      FROM prospective_forecasts WHERE model_version = ${RADAR_VERSION} ORDER BY market_key, generated_at)
    SELECT count(*)::int settled, count(*) FILTER (WHERE o.actual_value >= f.threshold AND o.actual_value - f.base >= f.jump)::int hits, avg(f.probability_bps) / 10000 chance
    FROM f JOIN prospective_outcomes o ON o.market_key = f.market_key AND o.status = 'final'`;
  const row = r[0];
  return row && row.settled ? { settled: row.settled, hits: row.hits, chance: Math.round(Number(row.chance) * 1000) / 1000 } : null;
}

/** Settles v2 rows from stored results: active players by their statistic, others as inactive. Outcomes are shared by market key. */
export async function settleIntel(sql: Sql, players: readonly { gameId: string; id: string; final: boolean; active: boolean; stats?: Partial<Record<string, number>> | null }[], now: Date) {
  const pending = await sql<{ market_key: string; game_id: string; player_id: string; statistic: string }[]>`
    SELECT DISTINCT market_key, game_id, player_id, statistic FROM prospective_forecasts f
    WHERE model_version = ANY(${['independent-v2.2', 'independent-v2.3', ...REFERENCE_MODEL_VERSIONS, INTEL_MODEL_VERSION]}) AND cutoff_at < ${now}
      AND NOT EXISTS (SELECT 1 FROM prospective_outcomes o WHERE o.market_key = f.market_key AND o.status IN ('final', 'inactive', 'cancelled'))`;
  const byKey = new Map(players.map((p) => [`${p.gameId}|${p.id}`, p]));
  const results: OutcomeRow[] = [];
  for (const f of pending) {
    const row = byKey.get(`${f.game_id}|${f.player_id}`);
    if (!row || !row.final) continue;
    const status = row.active ? "final" : "inactive";
    const value = row.active ? row.stats?.[f.statistic] ?? 0 : null;
    const sourceId = row.active ? "nflverse-player-stats" : "nflverse-weekly-rosters";
    const id = `po_${hash(JSON.stringify([f.market_key, sourceId, status, value])).slice(0, 32)}`;
    results.push({ id, ...f, status, actual_value: value, source_id: sourceId, observed_at: now });
  }
  return { pending: pending.length, settled: await insertOutcomes(sql, results) };
}

/** The independent week re-expressed with the context model's frozen distributions. Availability fields are the week's own. */
export function intelBoard(base: WeekForecasts, freeze: FreezeSource[], meta: { parameterVersion: string; protocol: string; generatedAt: string }): WeekForecasts {
  const by = new Map<string, FreezeSource[]>();
  for (const f of freeze) by.set(f.playerId, [...(by.get(f.playerId) ?? []), f]);
  const players = base.players.flatMap((p) => {
    const mine = by.get(p.playerId);
    if (!mine?.length) return [];
    return [{ ...p, stats: mine.map((f) => summarizeStat(f.stat, f.model as ModelName, f.pmf)) }];
  });
  return { ...base, model: INTEL_MODEL_VERSION, protocol: meta.protocol, parameterVersion: meta.parameterVersion, generatedAt: meta.generatedAt, players };
}
