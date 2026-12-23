/**
 * Writes a downloaded nflverse file to the local store with only the permitted columns (fields.ts).
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { DuckDBConnection } from "@duckdb/node-api";
import { keptColumns, type Dataset } from "./fields";
import { lit } from "./duck";

export const sha256File = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
export const sha256Bytes = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export async function filterToStore(db: DuckDBConnection, dataset: Dataset, rawPath: string, outPath: string) {
  const described = (await db.runAndReadAll(`DESCRIBE SELECT * FROM read_parquet(${lit(rawPath)})`)).getRowObjects();
  const { kept, excluded } = keptColumns(dataset, described.map((r) => String(r.column_name)));
  mkdirSync(path.dirname(outPath), { recursive: true });
  const select = kept.map((c) => `"${c.replaceAll('"', '""')}"`).join(", ");
  await db.run(`COPY (SELECT ${select} FROM read_parquet(${lit(rawPath)})) TO ${lit(outPath)} (FORMAT parquet, COMPRESSION zstd)`);
  const counted = (await db.runAndReadAll(`SELECT count(*)::INTEGER AS n FROM read_parquet(${lit(outPath)})`)).getRowObjects();
  return { keptColumns: kept, excludedColumns: excluded, rows: Number(counted[0]?.n ?? 0), storedSha256: sha256File(outPath), storedBytes: statSync(outPath).size };
}
