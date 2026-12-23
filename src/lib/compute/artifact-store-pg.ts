import type { Sql } from "postgres";
import type { ArtifactStore } from "./artifacts";

/** Artifacts as rows of market_feed_cache (id `artifact:<key>`), so no migration is needed. */
export function pgArtifactStore(sql: Sql): ArtifactStore {
  const id = (key: string) => `artifact:${key}`;
  const meta = (row: Record<string, unknown>) => ({
    fingerprint: String(row.fingerprint),
    lineage: (typeof row.lineage === "string" ? JSON.parse(row.lineage) : row.lineage) as string[],
    computedAt: new Date(row.stored_at as string),
  });
  return {
    async meta(key) {
      const rows = await sql`SELECT payload->>'fingerprint' AS fingerprint, payload->'lineage' AS lineage, stored_at FROM market_feed_cache WHERE id = ${id(key)}`;
      return rows[0] ? meta(rows[0]) : null;
    },
    async get(key) {
      const rows = await sql`SELECT payload->>'fingerprint' AS fingerprint, payload->'lineage' AS lineage, payload->>'data' AS data, stored_at FROM market_feed_cache WHERE id = ${id(key)}`;
      return rows[0] ? { ...meta(rows[0]), data: String(rows[0].data) } : null;
    },
    async put(key, { fingerprint, lineage, data, computedAt }) {
      await sql`
        INSERT INTO market_feed_cache (id, payload, stored_at)
        VALUES (${id(key)}, ${sql.json({ fingerprint, lineage, data })}, ${computedAt})
        ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, stored_at = excluded.stored_at`;
    },
  };
}
