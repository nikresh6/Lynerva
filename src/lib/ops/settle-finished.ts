import "server-only";
/** Settles every finished game for every model, without forecasting anything. Results are inserted once and never edited. */
import type { Sql } from "postgres";
import { publishArtifact, type ArtifactStore } from "@/lib/compute/artifacts";
import { buildLedger, GAME_SOURCES, settleGames } from "@/lib/game/job";
import { loadGameInputs } from "@/lib/game/load";
import { historyDir } from "@/lib/history/acquire";
import { loadHistory } from "@/lib/independent/load";
import { settleIntel, settleRadar } from "@/lib/intel/job";
import { buildRadar, loadRadarRows, loadRadarSchedule } from "@/lib/intel/radar";

export async function settleFinished(sql: Sql, store: ArtifactStore, season: number, now = new Date()) {
  const dir = historyDir();
  const [h, inputs, rows, schedule] = await Promise.all([loadHistory(dir), loadGameInputs(dir), loadRadarRows(dir), loadRadarSchedule(dir, season)]);
  const players = await settleIntel(sql, h.players, now), games = await settleGames(sql, inputs.games, now);
  const radar = buildRadar(rows, schedule, season), calls = radar ? await settleRadar(sql, radar.examples, now) : null;
  const ledger = await buildLedger(sql, season);
  await publishArtifact(store, { key: "results:ledger", inputs: { ledger }, lineage: GAME_SOURCES, build: async () => ({ ...ledger, generatedAt: now.toISOString() }), now });
  return { players, games, calls };
}
