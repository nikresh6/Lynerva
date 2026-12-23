/**
 * Builds the derived Parquet tables from the stored nflverse files and writes a build report.
 *   npx tsx scripts/history-build.ts
 * Local only. No network, no database.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { buildDerived } from "@/lib/history/build";
import { historyDir, readManifest } from "@/lib/history/acquire";
import { buildIntel } from "@/lib/intel/derive";

async function main() {
  const dir = historyDir();
  const started = Date.now();
  const report = await buildDerived(dir);
  const manifest = readManifest(dir);
  const intel = await buildIntel(dir);
  console.log("intel", JSON.stringify(intel));
  const out = { ...report, intel, durationMs: Date.now() - started, manifestGeneratedAt: manifest.generatedAt, sourceFiles: manifest.files.length };
  writeFileSync(path.join(dir, "derived", "build-report.json"), `${JSON.stringify(out, null, 1)}\n`);
  for (const c of report.checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.name}: ${c.detail}`);
  console.log(JSON.stringify({ durationMs: out.durationMs, tables: report.tables }, null, 1));
  console.table(report.coverage);
  if (report.checks.some((c) => !c.ok)) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });
