/** Prepares every matchup of a scored week for the play simulator (docs/SIM_PROTOCOL.md). No network, no market data. */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { publishArtifact, readArtifact, type ArtifactStore } from "@/lib/compute/artifacts";
import { loadGameInputs } from "@/lib/game/load";
import { buildFeatures } from "@/lib/game/model";
import { loadV2Inputs, withAvailableQbs } from "@/lib/game/model-v2";
import type { GameWeek } from "@/lib/game/types";
import { teamFor } from "@/lib/design/teams";
import { historyDir } from "@/lib/history/acquire";
import { buildTeam, loadSimInputs } from "./build";
import { calibrate, expected, typical } from "./calibrate";
import { LEAGUE } from "./engine";
import type { SimPack } from "./types";

export const SIM_MODEL = "play-sim-v1";
/** Raise this when engine.ts, build.ts or calibrate.ts changes what a pack holds or how a seed plays out. */
const REVISION = 9;
export const SIM_SOURCES = ["nflverse-schedules", "nflverse-pbp", "nflverse-player-stats", "nflverse-weekly-rosters", "nflverse-injuries"];
export const simKey = (season: number, week: number) => `sim:${season}-${week}`;
export type SimWeek = { season: number; week: number; model: string; generatedAt: string; packs: Record<string, SimPack> };

export async function runSimWeek(o: { store: ArtifactStore; season: number; week: number; now?: Date; log?: (m: string) => void }) {
  const { store, season, week } = o, now = o.now ?? new Date(), dir = historyDir();
  const scored = (await readArtifact<GameWeek>(store, `game:v2:${season}-${week}`, "owner"))?.value;
  if (!scored) return { status: "skipped", reason: `Week ${week} has no projected scores yet.` };
  const manifest = createHash("sha256").update(await readFile(join(dir, "manifest.json"))).digest("hex");
  const engine = createHash("sha256").update(JSON.stringify(LEAGUE)).digest("hex").slice(0, 12);
  const status = await publishArtifact(store, { key: simKey(season, week), lineage: SIM_SOURCES, now,
    inputs: { model: SIM_MODEL, revision: REVISION, engine, manifest, games: scored.games.map((g) => [g.gameId, g.homeScore, g.awayScore, g.homeWin, g.finalPick?.home, g.finalPick?.away, g.missing]) },
    build: async (): Promise<SimWeek> => {
      const [base, v2, inp] = await Promise.all([loadGameInputs(dir), loadV2Inputs(dir), loadSimInputs(dir, season, week)]);
      const qbs = new Map(buildFeatures(withAvailableQbs(base.games, base.qbs, v2.out, season, week), base.plays, base.qbs).filter((f) => f.game.season === season && f.game.week === week).map((f) => [f.game.gameId, f.game]));
      const packs: Record<string, SimPack> = {};
      for (const g of scored.games) {
        const q = qbs.get(g.gameId), side = (team: string, qb: string | null | undefined, miss: { id: string; name: string; pos: string }[]) =>
          buildTeam(inp, teamFor(team)?.code ?? team, qb ?? null, new Set([...(v2.out.get(`${season}|${week}|${team}`) ?? []).map((p) => p.id), ...miss.map((p) => p.id)]), miss.map(({ id, name, pos }) => ({ id, name, pos })));
        const raw0 = [] as unknown as SimPack["expect"]; // filled in once the matchup is fitted
        const raw: SimPack = { gameId: g.gameId, season, week, kickoff: g.kickoff, model: SIM_MODEL, builtAt: now.toISOString(), teams: [side(g.away, q?.awayQb, g.missing?.away ?? []), side(g.home, q?.homeQb, g.missing?.home ?? [])],
          target: { away: g.awayScore, home: g.homeScore, homeWin: g.homeWin }, edge: [0, 0], expect: raw0, typical: { seed: 1, away: 0, home: 0 }, check: { runs: 0, away: 0, home: 0, homeWin: 0, tie: 0, marginSd: 0 } };
        const fit = calibrate(raw), pack = { ...fit, expect: expected(fit), typical: typical(fit, g.finalPick ?? { away: Math.round(g.awayScore), home: Math.round(g.homeScore) }) };
        packs[g.gameId] = pack;
        o.log?.(`${g.away}@${g.home} target ${g.awayScore}-${g.homeScore} ${g.homeWin} | sim ${pack.check.away}-${pack.check.home} ${pack.check.homeWin} sd ${pack.check.marginSd} edge ${pack.edge} | typical ${pack.typical.away}-${pack.typical.home} #${pack.typical.seed}`);
      }
      return { season, week, model: SIM_MODEL, generatedAt: now.toISOString(), packs };
    } });
  return { status: "ok", season, week, games: scored.games.length, artifact: status };
}
