import "server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "@/db";

// One persistent lease per job across all Vercel workers. A crash expires
// naturally; a failed run can retry without creating an unbounded queue.
export async function acquireJobLease(name: string, seconds: number) {
  const id = `job:${name}`;
  const token = randomUUID();
  const rows = await getDb().execute(sql`
    INSERT INTO market_feed_cache (id, payload, stored_at)
    VALUES (${id}, ${JSON.stringify({ token })}::jsonb, now())
    ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, stored_at = excluded.stored_at
    WHERE market_feed_cache.stored_at < now() - make_interval(secs => ${seconds})
    RETURNING id
  `);
  if (!rows.length) return null;
  return {
    async retryAfter(delaySeconds: number) {
      await getDb().execute(sql`
        UPDATE market_feed_cache SET stored_at = now() - make_interval(secs => ${Math.max(0, seconds - delaySeconds)})
        WHERE id = ${id} AND payload->>'token' = ${token}
      `);
    },
  };
}
