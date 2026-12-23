/** The collector's latest player report on this Mac. No access check here: pages go through src/lib/read/pulse.ts. */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { gunzipSync } from "node:zlib";
import type { Personnel } from "./personnel";

const FILE = "/Library/Application Support/Huddlemark/2026/.huddlemark-local/players/report.gz";
const FRESH_MS = 48 * 3_600_000;

export async function readPlayerReport<T extends { at: string; week: number; personnel: Personnel }>(): Promise<T | null> {
  try {
    const p = JSON.parse(gunzipSync(await readFile(homedir() + FILE), { maxOutputLength: 2_097_152 }).toString()) as T;
    return p.personnel.season === 2026 && p.week === p.personnel.week ? p : null;
  } catch {
    return null;
  }
}

/** Injury and roster facts for one week, or null when they are for another week or too old to trust. */
export function personnelFor(p: { at: string; week: number; personnel: Personnel } | null, w: { season: number; week: number }): Personnel | null {
  if (!p || w.season !== p.personnel.season || w.week !== p.week) return null;
  const age = Date.now() - Date.parse(p.at);
  return age >= 0 && age < FRESH_MS ? p.personnel : null;
}
