/**
 * Weekly game job: predicts every game of the week with the frozen game model (docs/GAME_PROTOCOL.md),
 * publishes game:week for pages, freezes the predictions before kickoff, and settles past ones from stored
 * scores. Also recomputes the season so far with the same frozen method, labeled as recomputed, never as frozen.
 * Reads no network and no market data.
 */
import { versionRecord, type VersionRecord } from "@/lib/results/versions";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Sql } from "postgres";
import { publishArtifact, type ArtifactStore } from "@/lib/compute/artifacts";
import { historyDir, readManifest } from "@/lib/history/acquire";
import { duck, lit, rows } from "@/lib/history/duck";
import { intelPath } from "@/lib/intel/derive";
import { insertFrozen, insertOutcomes, type OutcomeRow } from "@/lib/ops/frozen";
import { categorize, inputHash, type FrozenRow } from "@/lib/research/prospective";
import { loadGameInputs } from "./load";
import { buildRatings, ELO, phi, predict, type Fitted, type GameFeatures } from "./model";
import type { GameWeek, TeamMetric } from "./types";

export const GAME_MODEL_VERSION = "team-score-v1";
export const GAME_SOURCES = ["nflverse-schedules", "nflverse-pbp"];
const PARAMS = join(process.cwd(), "src", "lib", "game", "params.json");
const REPORT = join(process.cwd(), "docs", "eval", "game", "report.json");
const BUILD = 2;
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const r1 = (v: number) => Math.round(v * 10) / 10, r3 = (v: number) => Math.round(v * 1000) / 1000;

type Params = { model: string; win: string; totals: Fitted };
type Report = { holdoutA: Record<string, { games: number; logLoss: number; brier: number; accuracy: number; marginMae: number; totalMae: number; calibration: { bin: string; n: number; predicted: number; won: number }[] }>; holdoutB: Report["holdoutA"]; validation: Report["holdoutA"] };

/** Elo margin and win chance, with the regression's total. Scores split the total by the margin. */
export function gamePrediction(f: GameFeatures, p: Params) {
  const totals = predict(p.totals, f);
  const margin = f.eloMargin, total = totals.total;
  return { homeWin: f.eloProb, margin, total, home: (total + margin) / 2, away: (total - margin) / 2, totalSd: p.totals.sigma };
}

async function seasonMetrics(dir: string, season: number): Promise<TeamMetric[]> {
  const db = await duck();
  const t = lit(intelPath(dir, "team_ctx"));
  const off = await rows<Record<string, number | string>>(db, `SELECT team,
      sum(epa_per_play * plays) / sum(plays) epa, sum(success_rate * plays) / sum(plays) success,
      sum(pass_epa * dropbacks) / nullif(sum(dropbacks), 0) pass_epa, sum(rush_epa * (plays - dropbacks)) / nullif(sum(plays - dropbacks), 0) rush_epa,
      sum(neutral_proe * neutral_plays) / nullif(sum(neutral_plays), 0) proe, sum(pressured)::DOUBLE / nullif(sum(dropbacks), 0) pressured,
      count(*)::INT games
    FROM read_parquet(${t}) WHERE season = ${season} GROUP BY team`);
  const def = await rows<Record<string, number | string>>(db, `SELECT opp team,
      sum(epa_per_play * plays) / sum(plays) epa, sum(success_rate * plays) / sum(plays) success,
      sum(pass_epa * dropbacks) / nullif(sum(dropbacks), 0) pass_epa, sum(rush_epa * (plays - dropbacks)) / nullif(sum(plays - dropbacks), 0) rush_epa,
      sum(pressured)::DOUBLE / nullif(sum(dropbacks), 0) pressure
    FROM read_parquet(${t}) WHERE season = ${season} GROUP BY opp`);
  const pick = (list: Record<string, number | string>[], k: string) => Object.fromEntries(list.filter((x) => x[k] !== null).map((x) => [x.team as string, r3(Number(x[k]))]));
  return [
    { key: "off_epa", side: "offense", values: pick(off, "epa"), higherIsBetter: true },
    { key: "off_success", side: "offense", values: pick(off, "success"), higherIsBetter: true },
    { key: "off_pass_epa", side: "offense", values: pick(off, "pass_epa"), higherIsBetter: true },
    { key: "off_rush_epa", side: "offense", values: pick(off, "rush_epa"), higherIsBetter: true },
    { key: "off_proe", side: "offense", values: pick(off, "proe"), higherIsBetter: null },
    { key: "off_pressured", side: "offense", values: pick(off, "pressured"), higherIsBetter: false },
    { key: "def_epa", side: "defense", values: pick(def, "epa"), higherIsBetter: false },
    { key: "def_success", side: "defense", values: pick(def, "success"), higherIsBetter: false },
    { key: "def_pass_epa", side: "defense", values: pick(def, "pass_epa"), higherIsBetter: false },
    { key: "def_rush_epa", side: "defense", values: pick(def, "rush_epa"), higherIsBetter: false },
    { key: "def_pressure", side: "defense", values: pick(def, "pressure"), higherIsBetter: true },
  ];
}

export function freezeGames(list: { f: GameFeatures; pred: ReturnType<typeof gamePrediction> }[], o: { season: number; week: number; parameterVersion: string; manifest: string; now: Date; model?: string; sources?: string[]; state?: unknown }): FrozenRow[] {
  const model = o.model ?? GAME_MODEL_VERSION;
  return list.flatMap(({ f, pred }) => (["home_margin", "total"] as const).map((stat) => {
    const key = `game:${f.game.gameId}:${stat}`;
    const input = [{ kind: "history", sources: o.sources ?? GAME_SOURCES, manifest: o.manifest }, { kind: "game", home: f.game.home, away: f.game.away }, ...(o.state ? [{ kind: "availability", ...(o.state as object) }] : [])];
    const h = inputHash({ inputs: input, parameterVersion: o.parameterVersion, stat, model });
    const mean = stat === "home_margin" ? pred.margin : pred.total;
    return {
      id: `pf_${hash(JSON.stringify([model, o.parameterVersion, key, h])).slice(0, 32)}`,
      category: categorize("live", o.now, new Date(f.game.kickoff)), model_role: "active", model_version: model, parameter_version: o.parameterVersion,
      protocol_version: "game-protocol-v1", market_key: key, game_id: f.game.gameId, player_id: null as unknown as string, statistic: stat,
      threshold: stat === "home_margin" ? 0 : null as unknown as number, direction: stat === "home_margin" ? "over" : null as unknown as "over",
      generated_at: o.now, cutoff_at: new Date(f.game.kickoff), expected_value: Math.round(mean * 100) / 100,
      distribution: stat === "home_margin" ? { kind: o.model ? "normal" : "elo", homeWin: pred.homeWin, margin: pred.margin } : { kind: "normal", mean: pred.total, sd: pred.totalSd },
      probability_bps: stat === "home_margin" ? Math.round(pred.homeWin * 10000) : null as unknown as number, published_probability_bps: null, market_price_bps: null, price_source_id: null, price_observed_at: null, fee_bps: null,
      strategy_eligible: false, uncertainty: {}, inputs: input, input_hash: h, source_versions: { "nflverse-manifest": o.manifest },
      data_quality: {}, context: { season: o.season, week: o.week, home: f.game.home, away: f.game.away, projectedHome: r1(pred.home), projectedAway: r1(pred.away) },
    } as FrozenRow;
  }));
}

export async function runGameWeek(options: { sql: Sql; store: ArtifactStore; season: number; week: number; now?: Date; log?: (m: string) => void }) {
  const { sql, store, season, week } = options;
  const now = options.now ?? new Date();
  const log = options.log ?? (() => {});
  const {data,games,upcoming,files,parameterVersion,manifest,report} = await prepareWeek(season,week,now);
  const settlement = await settleGames(sql, games, now);
  const inputs = { build: BUILD, files, params: parameterVersion, report: hash(JSON.stringify(report)), season, week, code: hash(readFileSync(join(process.cwd(), "src", "lib", "game", "model.ts"), "utf8") + readFileSync(join(process.cwd(), "src", "lib", "game", "job.ts"), "utf8")) };
  const published: Record<string, string> = {};
  published["game:week"] = await publishArtifact(store, { key: "game:week", inputs, lineage: GAME_SOURCES, build: async () => data, now });
  published[`game:week:${season}-${week}`] = await publishArtifact(store, { key: `game:week:${season}-${week}`, inputs, lineage: GAME_SOURCES, build: async () => data, now });
  const rowsToFreeze = freezeGames(upcoming, { season, week, parameterVersion, manifest, now }).filter((r) => r.category === "prospective");
  const written = await insertFrozen(sql, rowsToFreeze);
  const ledger = await buildLedger(sql, season);
  published["results:ledger"] = await publishArtifact(store, { key: "results:ledger", inputs: { ledger }, lineage: GAME_SOURCES, build: async () => ({ ...ledger, generatedAt: now.toISOString() }), now });
  log(`games ${season}-${week}: ${upcoming.length} games, ${rowsToFreeze.length} before kickoff, ${written} newly frozen`);
  return { status: "ok", season, week, settlement, games: upcoming.length, frozenRows: rowsToFreeze.length, newRows: written, artifacts: published };
}

const pickEval = (m: Report["holdoutA"][string], base: Report["holdoutA"][string]) => ({ games: m.games, accuracy: r3(m.accuracy), brier: r3(m.brier), logLoss: r3(m.logLoss), marginMae: m.marginMae, baseAccuracy: r3(base.accuracy) });

/** Settles game rows from stored final scores. Outcomes are keyed by market, so reruns write nothing. */
export async function settleGames(sql: Sql, games: readonly { gameId: string; homeScore: number | null; awayScore: number | null }[], now: Date) {
  const pending = await sql<{ market_key: string; game_id: string; statistic: string }[]>`
    SELECT DISTINCT market_key, game_id, statistic FROM prospective_forecasts f
    WHERE model_version = ${GAME_MODEL_VERSION} AND cutoff_at < ${now}
      AND NOT EXISTS (SELECT 1 FROM prospective_outcomes o WHERE o.market_key = f.market_key AND o.status IN ('final', 'cancelled'))`;
  const by = new Map(games.map((g) => [g.gameId, g]));
  const results: OutcomeRow[] = [];
  for (const f of pending) {
    const g = by.get(f.game_id);
    if (!g || g.homeScore === null || g.awayScore === null) continue;
    const value = f.statistic === "home_margin" ? g.homeScore - g.awayScore : g.homeScore + g.awayScore;
    const id = `po_${hash(JSON.stringify([f.market_key, "nflverse-schedules", "final", value])).slice(0, 32)}`;
    results.push({ id, market_key: f.market_key, game_id: f.game_id, player_id: null, statistic: f.statistic, status: "final", actual_value: value, source_id: "nflverse-schedules", observed_at: now });
  }
  return { pending: pending.length, settled: await insertOutcomes(sql, results) };
}

export type Ledger = {
  models: { model: string; frozen: number; settled: number; inactive: number; weeks: number[] }[];
  /** Game predictions frozen before kickoff and settled from stored scores. */
  /** How each version of the player model did against the one before it (src/lib/results/versions.ts). */
  versions?: VersionRecord;
  games: { issued?:string; gameId: string; week: number; home: string; away: string; homeWin: number; margin: number; total: number; homeScore: number; awayScore: number }[];
};

/** Counts of frozen and settled prospective rows per model, and the settled game predictions. Read by the Results page. */
export async function buildLedger(sql: Sql, season: number): Promise<Ledger> {
  const models = await sql<{ model: string; frozen: number; settled: number; inactive: number; weeks: number[] | null }[]>`
    SELECT f.model_version AS model, count(DISTINCT f.market_key)::int AS frozen,
      count(DISTINCT f.market_key) FILTER (WHERE o.status = 'final')::int AS settled,
      count(DISTINCT f.market_key) FILTER (WHERE o.status = 'inactive')::int AS inactive,
      array_agg(DISTINCT (f.context->>'week')::int) AS weeks
    FROM prospective_forecasts f LEFT JOIN prospective_outcomes o ON o.market_key = f.market_key
    WHERE f.category = 'prospective' AND f.context->>'season' = ${String(season)}
      AND f.model_version IN ('independent-v1', 'independent-v2.2', 'independent-v2.3', 'independent-v2.4', 'independent-v3', 'independent-v3.1', 'independent-v3.2', 'team-score-v2', ${GAME_MODEL_VERSION})
    GROUP BY 1 ORDER BY 1`;
  const games = await sql<{ issued:Date; game_id: string; week: number; home: string; away: string; p: number; margin: number; total: number | null; hm: number; tot: number | null }[]>`
    WITH m AS (SELECT DISTINCT ON (market_key) * FROM prospective_forecasts WHERE model_version = ${GAME_MODEL_VERSION} AND category = 'prospective' AND statistic = 'home_margin' ORDER BY market_key, generated_at),
      t AS (SELECT DISTINCT ON (market_key) * FROM prospective_forecasts WHERE model_version = ${GAME_MODEL_VERSION} AND category = 'prospective' AND statistic = 'total' ORDER BY market_key, generated_at)
    SELECT m.generated_at AS issued, m.game_id, (m.context->>'week')::int AS week, m.context->>'home' AS home, m.context->>'away' AS away, m.probability_bps / 10000.0 AS p,
      m.expected_value AS margin, t.expected_value AS total, om.actual_value AS hm, ot.actual_value AS tot
    FROM m JOIN prospective_outcomes om ON om.market_key = m.market_key AND om.status = 'final'
      JOIN t ON t.game_id = m.game_id AND t.generated_at=m.generated_at AND t.generated_at<t.cutoff_at AND m.generated_at<m.cutoff_at LEFT JOIN prospective_outcomes ot ON ot.market_key = t.market_key AND ot.status = 'final'
    WHERE ot.actual_value IS NOT NULL AND m.context->>'season' = ${String(season)} ORDER BY week, m.cutoff_at`;
  return {
    versions: await versionRecord(sql, season),
    models: models.map((m) => ({ model: m.model, frozen: m.frozen, settled: m.settled, inactive: m.inactive, weeks: (m.weeks ?? []).filter((w) => w !== null).sort((a, b) => a - b) })),
    games: games.map((g) => {
      const total = Number(g.tot);
      return { gameId: g.game_id, week: g.week, home: g.home, away: g.away, issued:new Date(g.issued).toISOString(), homeWin: Number(g.p), margin: Number(g.margin), total: Number(g.total), homeScore: (total + Number(g.hm)) / 2, awayScore: (total - Number(g.hm)) / 2 };
    }),
  };
}

export async function prepareWeek(season:number,week:number,now:Date,schedule?:string){
  const paramsText = readFileSync(PARAMS, "utf8");
  const params = JSON.parse(paramsText) as Params;
  const report = JSON.parse(readFileSync(REPORT, "utf8")) as Report;
  const parameterVersion = `game-${hash(paramsText).slice(0, 12)}`;
  const dir = historyDir();
  const files = readManifest(dir).files.filter((f) => f.dataset === "schedules" || f.dataset === "pbp").map((f) => [f.dataset, f.file, f.storedSha256 ?? f.downloadSha256]);
  const manifest = hash(JSON.stringify(files)).slice(0, 16);

  const { games, plays, qbs } = await loadGameInputs(dir,schedule);
  const { features, ratings, ratingHistory } = buildRatings(games, plays, qbs);

  const thisSeason = features.filter((f) => f.game.season === season);
  const upcoming = thisSeason.filter((f) => f.game.week === week).map((f) => ({ f, pred: gamePrediction(f, params) }));
  const metrics = await seasonMetrics(dir, season);

  const data: GameWeek = {
    season, week, generatedAt: now.toISOString(), model: GAME_MODEL_VERSION, parameterVersion,
    method: { winModel: params.win, sigmaTotal: r1(params.totals.sigma), totalUncertainty: "legacy-margin-residual" },
    evaluation: {
      holdout2025: pickEval(report.holdoutA.B1!, report.holdoutA.B0!),
      holdout2026: pickEval(report.holdoutB.B1!, report.holdoutB.B0!),
      validation2024: pickEval(report.validation.B1!, report.validation.B0!),
      calibration: report.holdoutB.B1!.calibration.map((c) => ({ bin: c.bin, n: c.n, predicted: r3(c.predicted), won: r3(c.won) })),
    },
    games: upcoming.map(({ f, pred }) => ({
      gameId: f.game.gameId, kickoff: f.game.kickoff, home: f.game.home, away: f.game.away, neutral: f.game.neutral,
      homeWin: r3(pred.homeWin), margin: r1(pred.margin), total: r1(pred.total), homeScore: r1(pred.home), awayScore: r1(pred.away),
      homeElo: Math.round(f.pregameHomeElo), awayElo: Math.round(f.pregameAwayElo), ratingBasis: "pregame",
      homeField: f.game.neutral ? 0 : r1(ELO.home / 25), restDays: { home: f.game.homeRest, away: f.game.awayRest },
      // How each part of the rating gap moves the margin, in points. Sums to the projected margin.
      parts: [
        { key: "elo", points: r1((f.pregameHomeElo - f.pregameAwayElo) / 25) },
        { key: "home", points: f.game.neutral ? 0 : r1(ELO.home / 25) },
      ],
      chanceBands: [3, 7, 10, 14].map((m) => ({ margin: m, home: r3(1 - phi((m - pred.margin) / 13.2)), away: r3(phi((-m - pred.margin) / 13.2)) })),
    })),
    ratings: Object.fromEntries(Object.entries(ratings).map(([t, v]) => [t, { elo: Math.round(v.elo), off: r3(v.off), def: r3(v.def), pf: r1(v.pf), pa: r1(v.pa) }])),
    metrics,
    ratingHistory: ratingHistory.filter(h => h.season === season),
    season2026: thisSeason.filter((f) => f.game.homeScore !== null && f.game.awayScore !== null).map((f) => {
      const p = gamePrediction(f, params);
      return { gameId: f.game.gameId, week: f.game.week, home: f.game.home, away: f.game.away, homeWin: r3(p.homeWin), margin: r1(p.margin), total: r1(p.total), homeScore: f.game.homeScore!, awayScore: f.game.awayScore! };
    }),
  };
  return {data,games,upcoming,files,parameterVersion,manifest,report,features,params};
}
