/**
 * The score and player collector keeps its locked picks and grades as files. A cloud machine is new every time, so the
 * files live in the private database between runs. A locked file is saved once: a different version stops the run.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Sql } from "postgres";

export const FOLDERS = ["score-v1", "players"] as const;
/** The two files rewritten on every run. Everything else is locked once written. */
const REWRITTEN = new Set(["score-v1/week.gz", "players/report.gz"]);
const PREFIX = "collector-file:";
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
export const isKept = (name: string) => /^[A-Za-z0-9_.-]+\.(gz|json)$/.test(name) && !name.includes("..");
export const isLocked = (path: string) => !REWRITTEN.has(path);

export async function restoreFiles(sql: Sql, root: string) {
  for (const f of FOLDERS) mkdirSync(join(root, f), { recursive: true });
  const rows = await sql<{ id: string; sha: string; data: string }[]>`SELECT id, payload->>'sha256' AS sha, payload->>'data' AS data FROM market_feed_cache WHERE id LIKE ${`${PREFIX}%`}`;
  for (const r of rows) {
    const path = r.id.slice(PREFIX.length), [folder, name] = path.split("/"), bytes = Buffer.from(r.data, "base64");
    if (!FOLDERS.includes(folder as never) || !name || !isKept(name)) throw new Error("Unexpected collector file name.");
    if (sha(bytes) !== r.sha) throw new Error(`Collector file ${path} does not match its fingerprint.`);
    writeFileSync(join(root, path), bytes, { mode: 0o600 });
  }
  return rows.length;
}

/** Saves new files and the two rewritten ones, all or nothing. */
export async function saveFiles(sql: Sql, root: string) {
  const known = new Map((await sql<{ id: string; sha: string }[]>`SELECT id, payload->>'sha256' AS sha FROM market_feed_cache WHERE id LIKE ${`${PREFIX}%`}`).map((r) => [r.id, r.sha]));
  const due: { id: string; payload: { sha256: string; locked: boolean; data: string } }[] = [];
  for (const folder of FOLDERS) for (const name of existsSync(join(root, folder)) ? readdirSync(join(root, folder)).filter(isKept).sort() : []) {
    const path = `${folder}/${name}`, bytes = readFileSync(join(root, path)), sha256 = sha(bytes), before = known.get(PREFIX + path);
    if (before === sha256) continue;
    if (before && isLocked(path)) throw new Error(`Locked collector file ${path} was changed.`);
    due.push({ id: PREFIX + path, payload: { sha256, locked: isLocked(path), data: bytes.toString("base64") } });
  }
  if (due.length) await sql.begin(async (tx) => {
    for (const d of due) await tx`INSERT INTO market_feed_cache (id, payload, stored_at) VALUES (${d.id}, ${tx.json(d.payload)}, now()) ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, stored_at = excluded.stored_at`;
  });
  return due.length;
}
