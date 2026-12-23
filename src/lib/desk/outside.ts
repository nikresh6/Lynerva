import "server-only";
/**
 * Reads this week's projections from the two sites whose terms allow a personal copy and have no rule against automated
 * reading (docs/SOURCES.md, read 2026-12-22). A few pages a day, one at a time, five seconds apart. A refusal is final:
 * nothing here retries, signs in or works around a block.
 */
import { guardedFetch } from "@/lib/network-guard";
import { decode, rowsFromHtml, toNumber } from "@/lib/model/external-projections";
import { nameKey } from "./contracts";
import type { MixStat, OutsideSource } from "./mix";

export type OutsideRead = { players: Map<string, { name: string; said: Partial<Record<MixStat, number>> }>; problem: string | null };
type Get = (url: string) => Promise<string>;
const GAP_MS = 5_000;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const get: Get = async (url) => {
  const response = await guardedFetch(url, { cache: "no-store", headers: { Accept: "text/html", "User-Agent": "personal-projection-reader/1.0" }, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`The site answered ${response.status}`);
  return response.text();
};

type Stats = { position?: string } & Partial<Record<"passingYards" | "passingTouchdowns" | "passingInterceptions" | "rushingYards" | "rushingTouchdowns" | "receptions" | "receivingYards" | "receivingTouchdowns", number>>;
const LIMIT: Record<MixStat, number> = { passing_yards: 600, passing_touchdowns: 6, passing_interceptions: 5, rushing_yards: 300, rushing_touchdowns: 3, receiving_yards: 300, receiving_touchdowns: 3, receptions: 20, touchdowns: 3 };
/** One player's row as statistics we price. Anything impossible is dropped, not repaired. */
export function toSaid(s: Stats): Partial<Record<MixStat, number>> {
  const qb = s.position === "QB", catches = !qb;
  const all: Partial<Record<MixStat, number | undefined>> = {
    ...(qb ? { passing_yards: s.passingYards, passing_touchdowns: s.passingTouchdowns, passing_interceptions: s.passingInterceptions } : {}),
    rushing_yards: s.rushingYards, rushing_touchdowns: s.rushingTouchdowns,
    ...(catches ? { receptions: s.receptions, receiving_yards: s.receivingYards, receiving_touchdowns: s.receivingTouchdowns } : {}),
  };
  // A blank rushing cell beside a receiver means none expected. A running back needs both halves.
  if (qb ? s.rushingTouchdowns !== undefined : s.receivingTouchdowns !== undefined && (s.position !== "RB" || s.rushingTouchdowns !== undefined)) all.touchdowns = (s.rushingTouchdowns ?? 0) + (qb ? 0 : s.receivingTouchdowns!);
  return Object.fromEntries(Object.entries(all).filter(([k, v]) => v !== undefined && Number.isFinite(v) && v >= 0 && v <= LIMIT[k as MixStat]));
}

/** The ten players a position page shows to anyone. The rest sit behind a free account, and nothing here goes after them. */
export function shownRows(html: string): Record<string, unknown>[] {
  const at = html.indexOf("window.FP.reportConfig"), start = at < 0 ? -1 : html.indexOf("{", at), end = html.indexOf("</script>", start);
  if (start < 0 || end < 0) return [];
  try {
    const config = JSON.parse(html.slice(start, html.lastIndexOf("}", end) + 1)) as { table?: { rows?: unknown } };
    return Array.isArray(config.table?.rows) ? (config.table.rows as Record<string, unknown>[]) : [];
  } catch { return []; }
}

async function fantasyPros(week: number, fetchPage: Get, gap: number) {
  const players: OutsideRead["players"] = new Map(), missing: string[] = [];
  for (const [i, position] of ["qb", "rb", "wr", "te"].entries()) {
    if (i) await pause(gap);
    const html = await fetchPage(`https://www.fantasypros.com/nfl/projections/${position}.php?week=${week}`);
    // The page falls back to season totals when a week is not up yet. Those are never used.
    if (!new RegExp(`Projections\\s*-?\\s*\\(?Week\\s+${week}\\b`, "i").test(decode(html))) { missing.push(position.toUpperCase()); continue; }
    for (const row of shownRows(html)) {
      const name = (row.player as { name?: unknown } | undefined)?.name, n = (key: string) => (typeof row[key] === "number" ? row[key] : undefined);
      if (typeof name !== "string" || !name) continue;
      const said = toSaid({ position: position.toUpperCase(), passingYards: n("pass_yds"), passingTouchdowns: n("pass_tds"), passingInterceptions: n("pass_ints"), rushingYards: n("rush_yds"), rushingTouchdowns: n("rush_tds"), receptions: n("rec_att"), receivingYards: n("rec_yds"), receivingTouchdowns: n("rec_tds") });
      if (Object.keys(said).length) players.set(nameKey(name), { name, said });
    }
  }
  if (!players.size && !missing.length) return { players, problem: "Its page could not be read" };
  return { players, problem: missing.length ? `Week ${week} is not posted yet for ${missing.join(", ")}` : null };
}

/** Columns are found by their headings: the site has added and dropped one this season. */
const HEADS: Record<string, keyof Stats> = { "pass yards": "passingYards", "pass tds": "passingTouchdowns", ints: "passingInterceptions", "ru yards": "rushingYards", "rush yards": "rushingYards", "ru tds": "rushingTouchdowns", "rush tds": "rushingTouchdowns", rec: "receptions", "rec yards": "receivingYards", "rec tds": "receivingTouchdowns" };
export function tablePlayers(html: string): OutsideRead["players"] {
  const players: OutsideRead["players"] = new Map();
  let heads: string[] = [];
  for (const cells of rowsFromHtml(html)) {
    const plain = cells.map((c) => c.toLowerCase().replace(/[^a-z ]/g, "").trim());
    if (plain.includes("pos") && plain.some((c) => c in HEADS)) { heads = plain; continue; }
    const position = cells[heads.indexOf("pos")]?.trim().toUpperCase() ?? "", name = cells[0]?.trim();
    if (!heads.length || cells.length !== heads.length || !name || !["QB", "RB", "WR", "TE"].includes(position)) continue;
    const stats: Stats = { position };
    heads.forEach((h, i) => { const field = HEADS[h], v = cells[i]?.trim() ? toNumber(cells[i]) : null; if (field && field !== "position" && v !== null) stats[field] = v; });
    const said = toSaid(stats);
    if (Object.keys(said).length) players.set(nameKey(name), { name, said });
  }
  return players;
}

async function rotoBaller(season: number, week: number, fetchPage: Get, gap: number) {
  const players: OutsideRead["players"] = new Map(), none = { players, problem: `Week ${week} is not posted yet` };
  const index = await fetchPage("https://www.rotoballer.com/category/nfl/fantasy-football-advice-analysis/fantasy-football-projections-articles-analysis");
  const links = [...index.matchAll(/href=["'](https:\/\/www\.rotoballer\.com\/[^"'<>]+)["']/gi)].map((m) => decode(m[1] ?? "")).filter((h) => new RegExp(`week-${week}(?!\\d)`, "i").test(h) && h.includes(String(season)) && /fantasy-football-projections/i.test(h));
  if (!links[0]) return none;
  await pause(gap);
  const html = await fetchPage(links[0]), text = decode(html);
  if (!new RegExp(`Week\\s+${week}\\b`, "i").test(text) || !text.includes(String(season))) return none;
  for (const [key, value] of tablePlayers(html)) players.set(key, value);
  return players.size ? { players, problem: null } : { players, problem: "Its table could not be read" };
}

export async function readOutside(source: OutsideSource, season: number, week: number, fetchPage: Get = get, gap = GAP_MS): Promise<OutsideRead> {
  try { return source === "fantasypros" ? await fantasyPros(week, fetchPage, gap) : await rotoBaller(season, week, fetchPage, gap); }
  catch (error) { return { players: new Map(), problem: error instanceof Error ? error.message.slice(0, 160) : "Could not be read" }; }
}
