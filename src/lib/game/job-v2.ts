/**
 * Issues team-score-v2 for a week (docs/GAME_PROTOCOL.md, amendment 2). Runs on Tuesday and again on Saturday, when
 * final injury reports are in. Each run freezes new rows. A game that has kicked off keeps the last score issued
 * before kickoff. Earlier v1 rows and locked picks are never touched. Reads no network and no market data.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Sql } from "postgres";
import { insertFrozen } from "@/lib/ops/frozen";
import { publishArtifact, readArtifact, type ArtifactStore } from "@/lib/compute/artifacts";
import { historyDir } from "@/lib/history/acquire";
import { distribution } from "./discrete";
import { freezeGames, prepareWeek } from "./job";
import { loadGameInputs } from "./load";
import { buildFeatures } from "./model";
import { buildV2, displayScore, groupParts, loadV2Inputs, predictV2, withAvailableQbs, type Missing, type V2Fit } from "./model-v2";
import { NAMED_STARTERS } from "./reported-out";
import { mergeIssues, SCORE_V2 as GAME_V2 } from "./scores";
import { brackets, pastSides, similarGames } from "./similar";
import { usualRange } from "./usual";
import type { GameEval, GamePrediction, GameWeek, MissingPlayer } from "./types";

/** nflverse files behind the inputs: finals and play-by-play, box scores, rosters and injury reports. */
export const GAME_V2_SOURCES = ["nflverse-schedules", "nflverse-pbp", "nflverse-player-stats", "nflverse-weekly-rosters", "nflverse-injuries"];
const PARAMS = join(process.cwd(), "src", "lib", "game", "params-v2.json");
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const r1 = (v: number) => Math.round(v * 10) / 10, r3 = (v: number) => Math.round(v * 1000) / 1000;

export const v2Key = (season: number, week: number) => `game:v2:${season}-${week}`;

/** Raise when a published game gains a field, so an unchanged forecast is still republished. */
const SHAPE = 5;

/** The absences worth naming: a quarterback, then the biggest shares, then linemen. */
export function named(m: Missing, qb?: { id: string; name: string } | null): MissingPlayer[] {
  const first: MissingPlayer[] = qb ? [{ ...qb, pos: "QB", side: "offense", share: 1, missed: 0 }] : [];
  return [...first, ...[...m.players].sort((a, b) => Number(a.side === "line") - Number(b.side === "line") || b.share - a.share)
    .map((p) => ({ id: p.id, name: p.name, pos: p.pos, side: p.side, share: r3(p.share), ...(p.missed === undefined ? {} : { missed: p.missed }) }))].slice(0, 4);
}

export async function runGameV2(o: { sql: Sql; store: ArtifactStore; season: number; week: number; now?: Date; log?: (m: string) => void }) {
  const { sql, store, season, week } = o, now = o.now ?? new Date(), dir = historyDir();
  const text = readFileSync(PARAMS, "utf8");
  const params = JSON.parse(text) as { fit: V2Fit; evaluation: Record<string, GameEval> };
  const parameterVersion = `game-${hash(text).slice(0, 12)}`;
  const { data, manifest } = await prepareWeek(season, week, now);
  const [base, inp] = await Promise.all([loadGameInputs(dir), loadV2Inputs(dir)]);
  const games = withAvailableQbs(base.games, base.qbs, inp.out, season, week);
  const feats = buildFeatures(games, base.plays, base.qbs);
  const byId = new Map(feats.map((f) => [f.game.gameId, f]));
  // The passer who would have started, when he played last week and is now out.
  const listed = new Map(base.games.map((g) => [g.gameId, g])), order = new Map(base.games.map((g) => [g.gameId, g.season * 100 + g.week]));
  const lostQb = (gameId: string, side: "home" | "away") => {
    const was = listed.get(gameId)!, now = byId.get(gameId)!.game, id = side === "home" ? was.homeQb : was.awayQb, team = side === "home" ? was.home : was.away;
    if (!id || id === (side === "home" ? now.homeQb : now.awayQb)) return null;
    const last = Math.max(...base.qbs.filter((q) => q.team === team).map((q) => order.get(q.gameId) ?? 0));
    const p = inp.out.get(`${season}|${week}|${team}`)?.find((x) => x.id === id);
    return p && base.qbs.some((q) => q.team === team && q.qb === id && order.get(q.gameId) === last) ? { id, name: p.name } : null;
  };
  const pairs = base.games.filter((g) => g.season <= 2024 && g.homeScore !== null && g.awayScore !== null).map((g) => [g.homeScore!, g.awayScore!]);
  const stamp = now.toISOString(), past = pastSides(base.games);

  const issued = buildV2(feats, inp).filter((r) => r.season === season && r.week === week && r.homeScore === null).flatMap((row) => {
    const g = data.games.find((x) => x.gameId === row.gameId);
    if (!g) return [];
    const p = predictV2(params.fit, row);
    const { mass, tie } = distribution(pairs, p.total, p.margin, p.homeWin, 3);
    const marginMass = Array<number>(49).fill(0);
    for (const [h, a, w] of mass) marginMass[Math.max(0, Math.min(48, 24 + h - a))]! += w;
    const thirty = { home: r3(mass.reduce((s, [h, , w]) => s + (h >= 30 ? w : 0), 0)), away: r3(mass.reduce((s, [, a, w]) => s + (a >= 30 ? w : 0), 0)) };
    const prediction: GamePrediction = { ...g, thirty, scoring: { home: brackets(mass, 0), away: brackets(mass, 1) }, usual: { home: usualRange(mass, 0), away: usualRange(mass, 1) },
      similar: { home: similarGames(past, season, week, g.home, g.away), away: similarGames(past, season, week, g.away, g.home) }, homeWin: r3(p.homeWin), margin: r1(p.margin), total: r1(p.total), homeScore: r1(p.home), awayScore: r1(p.away),
      parts: groupParts(p.parts).map((x) => ({ key: x.key, points: r1(x.points) })), marginMass,
      chanceBands: g.chanceBands.map((b) => ({ margin: b.margin, home: r3(mass.reduce((s, [h, a, w]) => s + (h - a >= b.margin ? w : 0), 0)), away: r3(mass.reduce((s, [h, a, w]) => s + (a - h >= b.margin ? w : 0), 0)) })),
      missing: { home: named(row.missing.home, lostQb(row.gameId, "home")), away: named(row.missing.away, lostQb(row.gameId, "away")), reportHome: inp.reported.has(`${season}|${week}|${g.home}`), reportAway: inp.reported.has(`${season}|${week}|${g.away}`) },
      finalPick: { ...displayScore(p.margin, p.total), tie, generatedAt: stamp, version: GAME_V2 } };
    const early = [...(inp.early ?? []), ...NAMED_STARTERS].filter((p) => p.season === season && p.week === week && (p.team === g.home || p.team === g.away)).map((p) => ({ id: p.id, source: p.source, reported: p.reported }));
    return [{ prediction, f: byId.get(row.gameId)!, pred: { homeWin: p.homeWin, margin: p.margin, total: p.total, home: p.home, away: p.away, totalSd: params.fit.totalSigma },
      state: { homeQb: byId.get(row.gameId)!.game.homeQb, awayQb: byId.get(row.gameId)!.game.awayQb, out: [...row.missing.home.players, ...row.missing.away.players].map((x) => x.id).sort(), ...(early.length ? { early } : {}), ...(row.roofAssumed ? { roofAssumed: true } : {}) } }];
  });

  const rows = issued.flatMap((x) => freezeGames([x], { season, week, parameterVersion, manifest, now, model: GAME_V2, sources: GAME_V2_SOURCES, state: x.state })).filter((r) => r.category === "prospective");
  const written = await insertFrozen(sql, rows);

  const key = v2Key(season, week);
  const previous = (await readArtifact<GameWeek>(store, key, "owner"))?.value.games ?? [];
  const merged = mergeIssues(issued.map((x) => x.prediction), previous, now.getTime());
  const value: GameWeek = { ...data, model: GAME_V2, parameterVersion, games: merged, evaluation: { ...data.evaluation, holdout2025: params.evaluation["2025"]!, holdout2026: params.evaluation["2026"]! } };
  const status = await publishArtifact(store, { key, inputs: { shape: SHAPE, manifest, parameterVersion, state: issued.map((x) => [x.prediction.gameId, x.state, x.prediction.margin, x.prediction.total]), kicked: merged.length - issued.length }, lineage: GAME_V2_SOURCES, build: async () => value, now });
  o.log?.(`scores v2 ${season}-${week}: ${issued.length} games, ${written} newly frozen, ${status}`);
  return { status: "ok", season, week, games: merged.length, newRows: written, artifact: status };
}
