/**
 * Decides what this Mac sends to a web host. Public results only: every item is checked against the display rules
 * for a signed-out visitor, by its lineage, before it can be sent.
 */
import { derivedPermits } from "@/lib/governance/registry";
import "@/lib/governance/sources";

export type SiteItem = { key: string; fingerprint: string; lineage: string[] };

/** Stored results the public pages read. Weekly archives and everything under desk: stay on this Mac. */
const READ_BY_PAGES = [
  /^independent:(week|season|players|performance|recap)$/, /^independent:player:[0-9A-Za-z-]+$/,
  /^intel:(week|board)$/, /^intel:team:[A-Z]{2,3}$/, /^game:week$/, /^game:v2:\d{4}-\d+$/, /^sim:\d{4}-\d+$/, /^results:ledger$/,
];
export const readByPages = (key: string) => READ_BY_PAGES.some((r) => r.test(key));
export const mayBePublic = (lineage: string[]) => lineage.length > 0 && derivedPermits(lineage, "displayPublic", "public").ok;

/** Splits candidates into what changed since the last send, what did not, and what must never leave. */
export function planPublish(items: SiteItem[], sent: Record<string, string>) {
  const refused = items.filter((i) => !mayBePublic(i.lineage)), allowed = items.filter((i) => mayBePublic(i.lineage));
  return { refused, allowed, send: allowed.filter((i) => sent[i.key] !== i.fingerprint) };
}

/** A hosted database is reached over an encrypted connection and is never the database being read. */
export function targetProblem(target: string, source: string, allowLocal = false): string | null {
  let t: URL, s: URL;
  try { t = new URL(target); s = new URL(source); } catch { return "The database address is not valid."; }
  if (!/^postgres(ql)?:$/.test(t.protocol)) return "The database address is not a PostgreSQL address.";
  const local = (u: URL) => ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
  if (!local(s)) return "The source must be the database on this Mac.";
  if (local(t)) return !allowLocal ? "The target is this Mac. Use a hosted database." : t.pathname === s.pathname ? "The target is the source database." : null;
  return t.searchParams.get("sslmode") === "disable" ? "The target must use an encrypted connection." : null;
}

/** In the cloud both databases sit in one Neon project (docs/CLOUD.md): private to public, never another pair. */
export function cloudTarget(source: string): string {
  const u = new URL(source);
  if (!/^postgres(ql)?:$/.test(u.protocol) || !u.hostname.endsWith(".neon.tech") || u.pathname !== "/huddlemark_private" || u.searchParams.get("sslmode") !== "require") throw new Error("The cloud source must be the private database over an encrypted connection.");
  u.pathname = "/huddlemark_public";
  return u.toString();
}

/** One rebuild writes at most about 1,150 cache units on Vercel. Its free plan includes 200,000 a month. */
export const REBUILDS_A_DAY = 4;
/** A weekly update writes in steps, so changes close together travel as one. */
const APART = 20 * 60_000;
/** Rebuilds in the last 24 hours, and whether another one may go now. Changes that wait are sent together later. */
export function rebuildRoom(rebuilds: string[], now: number) {
  const recent = rebuilds.filter((at) => now - Date.parse(at) < 86_400_000);
  return { recent, room: recent.length < REBUILDS_A_DAY && recent.every((at) => now - Date.parse(at) >= APART) };
}
