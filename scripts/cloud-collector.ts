/**
 * The season collector on a cloud machine: bring back its files, read today's official files, lock and grade picks, save
 * what is new, then store the three results pages read. On the Mac the same work is done by scripts/score-clock.py.
 *   HOME=<work folder> node --conditions=react-server --import tsx scripts/cloud-collector.ts [--save-only]
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import postgres from "postgres";
import { SITE_KEYS } from "@/lib/hosting";
import { pgArtifactStore } from "@/lib/compute/artifact-store-pg";
import { finals } from "@/lib/desk/job";
import { FOLDERS, restoreFiles, saveFiles } from "@/lib/cloud/collector-store";
import { gradesOnThisMac, pulseForSite, PULSE_LINEAGE, SCORE_LINEAGE, scoresOnThisMac } from "@/lib/independent/collector-files";
import { scrubError } from "@/lib/ops/jobs";

const RELEASES = "https://github.com/nflverse/nflverse-data/releases/download";
/** Same files and size limits as scripts/score-clock.py. */
const INPUTS: [string, string, number][] = [
  ["schedules/games", "score-v1/schedule", 1_048_576], ["stats_player/stats_player_week_2026", "players/stats_player", 1_572_864], ["stats_team/stats_team_week_2026", "players/stats_team", 524_288],
  ["weekly_rosters/roster_weekly_2026", "players/weekly_rosters", 1_572_864], ["injuries/injuries_2026", "players/injuries", 524_288],
];

function run(command: string, args: string[], options: { cwd?: string; seconds: number }) {
  const r = spawnSync(command, args, { cwd: options.cwd, encoding: "utf8", timeout: options.seconds * 1000, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024, env: { ...process.env, DATABASE_URL: "", HUDDLEMARK_OFFLINE: "1" } });
  if (r.status !== 0) throw new Error(`${args[0]} failed: ${`${r.stderr}`.trim().split("\n").slice(-3).join(" ").slice(0, 300)}`);
  return r.stdout;
}

async function main() {
  const base = join(homedir(), "Library/Application Support/Huddlemark/2026"), root = join(base, ".huddlemark-local"), app = resolve(".");
  const sql = postgres(process.env.DATABASE_URL ?? "", { max: 1, connect_timeout: 15, idle_timeout: 20, prepare: false, onnotice: () => {} });
  try {
    if (!process.argv.includes("--save-only")) {
      console.log(`${await restoreFiles(sql, root)} files restored.`);
      for (const link of ["src", "docs", "scripts", "node_modules"]) if (!existsSync(join(base, link))) symlinkSync(join(app, link), join(base, link));
      mkdirSync(join(base, "bin"), { recursive: true });
      for (const name of ["score-batch", "player-batch"]) run(join(app, "node_modules/.bin/esbuild"), [`scripts/${name}.ts`, "--bundle", "--platform=node", "--conditions=react-server", "--external:@duckdb/node-api", "--log-level=error", `--outfile=${join(base, "bin", `${name}.cjs`)}`], { cwd: app, seconds: 60 });
      for (const [name, to, limit] of INPUTS) {
        const part = join(root, `${to}.part`);
        run("curl", ["-q", "-fsSL", "--proto", "=https", "--max-redirs", "2", "--max-time", "30", "--retry", "2", "--max-filesize", String(limit), `${RELEASES}/${name}.parquet`, "-o", part], { seconds: 100 });
        const bytes = readFileSync(part);
        if (bytes.length > limit || bytes.subarray(0, 4).toString() !== "PAR1") throw new Error(`Unexpected file for ${name}.`);
        renameSync(part, join(root, `${to}.parquet`));
      }
      // Game picks and player picks are separate: a failure in one never costs the other its lock.
      const failed: string[] = [];
      for (const name of ["score-batch", "player-batch"]) try { run(process.execPath, [`bin/${name}.cjs`], { cwd: base, seconds: 120 }); } catch (error) { failed.push((error as Error).message); }
      console.log(`${await saveFiles(sql, root)} files saved.`);
      if (failed.length) throw new Error(failed.join(" | "));
    } else console.log(`${await saveFiles(sql, root)} files saved.`);

    const store = pgArtifactStore(sql), pulse = await pulseForSite(), week = await scoresOnThisMac();
    const put = async (key: string, lineage: string[], at: string, value: unknown) => {
      const text = JSON.stringify(value), fingerprint = createHash("sha256").update(text).digest("hex");
      if ((await store.meta(key))?.fingerprint !== fingerprint) await store.put(key, { fingerprint, lineage, computedAt: new Date(at), data: gzipSync(text).toString("base64") });
    };
    if (pulse) { await put(SITE_KEYS.players, PULSE_LINEAGE, pulse.at, pulse); await put(SITE_KEYS.grades, PULSE_LINEAGE, pulse.at, await gradesOnThisMac(pulse)); }
    if (week) await put(SITE_KEYS.scores, SCORE_LINEAGE, week.generatedAt, week);
    // Past final scores for the price job, which has no history files. Read once, then kept.
    await finals(store);
    if (!pulse || !week) throw new Error("The collector left no readable report.");
    console.log(`Folders: ${FOLDERS.join(", ")}. Report for week ${pulse.week}.`);
  } finally { await sql.end({ timeout: 5 }); }
}
main().then(() => process.exit(0), (error) => { console.error("Collector failed:", scrubError((error as Error).message)); process.exit(1); });
