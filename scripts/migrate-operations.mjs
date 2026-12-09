import postgres from "postgres";
import { readFile } from "node:fs/promises";

const url = process.env.DATABASE_URL ?? process.env.NEON_DATABASE_URL;
if (!url || !/^postgres(?:ql)?:\/\//.test(url)) throw new Error("PostgreSQL DATABASE_URL required");
const db = postgres(url, { max: 1, prepare: false, connect_timeout: 15 });
try {
  const migration = (await Promise.all(["001_operations.sql","002_context.sql","003_context_learning.sql","004_research_audit.sql","005_push.sql","006_research_bookmarks.sql","007_notification_preferences.sql"].map(name=>readFile(new URL("./migrations/"+name,import.meta.url),"utf8")))).join("\n");
  await db.begin(async tx => {
    for (const statement of migration.split(";").map(s => s.trim()).filter(Boolean)) await tx.unsafe(statement);
  });
  console.info("Additive operational schema migration applied.");
} finally { await db.end(); }
