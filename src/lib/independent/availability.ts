/**
 * Chance a player is active for the game, from the week's final injury report and how recently he played.
 * The game-day roster status (ACT, INA) is the outcome, never an input.
 */
import type { Snapshot } from "./features";

export const ROSTER = new Set(["ACT", "INA"]);

const report = (s: Snapshot) => s.row.reportStatus === "Out" || s.row.reportStatus === "Doubtful" || s.row.reportStatus === "Questionable" ? s.row.reportStatus : "none";
const practice = (s: Snapshot) => {
  const p = s.row.practiceStatus ?? "";
  return p.startsWith("Did Not") ? "dnp" : p.startsWith("Limited") ? "limited" : p.startsWith("Full") ? "full" : "none";
};
const recency = (s: Snapshot) => (s.weeksSinceActive === null ? "never" : s.weeksSinceActive <= 1 ? "1" : s.weeksSinceActive <= 2 ? "2" : s.weeksSinceActive <= 4 ? "3-4" : "5+");

export type AvailabilityTable = { overall: number; status: Record<string, number>; full: Record<string, number>; k: number };
export const statusKey = (s: Snapshot) => report(s);
export const fullKey = (s: Snapshot) => `${report(s)}|${practice(s)}|${recency(s)}`;

export function fitAvailability(rows: readonly Snapshot[], k = 20): AvailabilityTable {
  const overall = rows.filter((s) => s.row.active).length / Math.max(1, rows.length);
  const count = (key: (s: Snapshot) => string) => {
    const m = new Map<string, { a: number; n: number }>();
    for (const s of rows) {
      const c = m.get(key(s)) ?? { a: 0, n: 0 };
      c.a += +s.row.active; c.n += 1;
      m.set(key(s), c);
    }
    return m;
  };
  const status: Record<string, number> = {};
  for (const [key, c] of count(statusKey)) status[key] = (k * overall + c.a) / (k + c.n);
  const full: Record<string, number> = {};
  for (const [key, c] of count(fullKey)) {
    const parent = status[key.split("|")[0]!] ?? overall;
    full[key] = (k * parent + c.a) / (k + c.n);
  }
  return { overall, status, full, k };
}

export const statusOnly = (t: AvailabilityTable, s: Snapshot) => t.status[statusKey(s)] ?? t.overall;
export const availability = (t: AvailabilityTable, s: Snapshot) => t.full[fullKey(s)] ?? statusOnly(t, s);
