/**
 * DuckDB for local analytical work only (scripts and research). Never imported by pages: the app serves
 * stored artifacts. In-memory by default; the Parquet files on disk are the durable store.
 */
import type { DuckDBConnection } from "@duckdb/node-api";

export async function duck(): Promise<DuckDBConnection> {
  // Loaded here, not at the top: a web host lists the jobs on its status page but does not carry the engine.
  const { DuckDBInstance } = await import("@duckdb/node-api");
  const instance = await DuckDBInstance.create(":memory:", { threads: "4" });
  return instance.connect();
}

/** Quote a path for a DuckDB string literal. */
export const lit = (value: string) => `'${value.replaceAll("'", "''")}'`;

export async function rows<T = Record<string, unknown>>(db: DuckDBConnection, sql: string): Promise<T[]> {
  const reader = await db.runAndReadAll(sql);
  return reader.getRowObjectsJson() as unknown as T[];
}
