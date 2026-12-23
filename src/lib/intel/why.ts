/**
 * Why a projection is what it is. Everything here is read from stored values at display time: the arithmetic behind
 * the number, the adjustments that moved it, and only the notes with enough evidence to repeat. Nothing is refitted.
 */
import { teamFor } from "../design/teams";
import type { Counting } from "../independent/types";
import { findingText, fmt, ordinal, STAT_LABEL, type Level } from "./copy";
import { selectedTrace } from "./selected-trace";
import type { Finding, PlayerIntel } from "./types";

type Family = "passing" | "rushing" | "receiving";
export const familyOf = (s: Counting): Family => (["attempts", "completions", "passingYards", "passingTds", "interceptions"].includes(s) ? "passing" : ["carries", "rushingYards", "rushingTds"].includes(s) ? "rushing" : "receiving");

/** Week-to-week swing of a share when a player has too few games to measure his own. */
const TYPICAL_SWING = 0.09;
const MIN_WITHOUT = 3, MIN_WITH = 3, CLEAR = 1.5;

/** A with-and-without gap worth repeating: three or more games each way, and wider than this player's usual swing. */
export function clearSplit(p: Pick<PlayerIntel, "series" | "withWithout">, teammate: string): boolean {
  const w = p.withWithout.find((x) => x.name === teammate);
  if (!w || w.withShare === null || w.withoutShare === null || w.withGames < MIN_WITH || w.withoutGames < MIN_WITHOUT) return false;
  const v = p.series.filter((s) => s.active && s.share !== null).map((s) => s.share!);
  const m = v.reduce((a, b) => a + b, 0) / (v.length || 1);
  const swing = v.length >= 5 ? Math.max(0.04, Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1))) : TYPICAL_SWING;
  return Math.abs(w.withoutShare - w.withShare) >= CLEAR * swing * Math.sqrt(1 / w.withGames + 1 / w.withoutGames);
}

/** Drops notes the sample cannot support. A role change keeps its numbers but loses an unproven cause. */
export function supported(p: Pick<PlayerIntel, "series" | "withWithout" | "findings">): Finding[] {
  return p.findings.flatMap((f) => {
    const mate = String(f.values.teammate ?? "");
    if (f.id.startsWith("teammate-")) return clearSplit(p, mate) ? [f] : [];
    if (f.id.startsWith("role-conditional") && !clearSplit(p, mate)) return [{ ...f, id: "role-change" }];
    if (f.id === "run-inside" && +f.values.rank! > 8 && +f.values.rank! < 25) return [];
    return [f];
  });
}

export type Term = { value: string; label: string };
/** The multiplication behind a projection, from stored pieces. Null when the pieces do not reproduce the number. */
export function arithmetic(p: PlayerIntel, stat: Counting): { terms: Term[]; total: string } | null {
  const mean = (s: Counting) => p.forecast.find((d) => d.stat === s)?.mean;
  const total = mean(stat);
  if (total === undefined || total <= 0) return null;
  const x = p.pieces, terms: Term[] = [];
  let product = 1;
  const add = (v: number | null | undefined, label: string, pct = false, d = 0) => { if (v === null || v === undefined || !(v > 0)) { product = NaN; return; } product *= v; terms.push({ value: pct ? `${Math.round(v * 100)}%` : d ? v.toFixed(d) : fmt(v), label }); };
  const volume = (s: "targets" | "carries" | "attempts", team: string) => { add(x.volume[s], team); const m = mean(s); add(m !== undefined && x.volume[s] ? m / x.volume[s]! : null, "share", true); };
  if (stat === "carries") volume("carries", "team carries");
  else if (stat === "targets") volume("targets", "team targets");
  else if (stat === "attempts") volume("attempts", "team attempts");
  else if (stat === "receptions") { add(mean("targets"), "targets"); add(x.catchRate, "caught", true); }
  else if (stat === "receivingYards") { add(mean("targets"), "targets"); add(x.catchRate, "caught", true); add(x.ydsPerCatch, "yards a catch", false, 1); }
  else if (stat === "rushingYards") { add(mean("carries"), "carries"); add(x.ydsPerCarry, "yards a carry", false, 1); }
  else if (stat === "passingYards") { const c = mean("completions"); add(c, "completions"); add(c ? total / c : null, "yards each", false, 1); }
  else return null;
  return Number.isFinite(product) && Math.abs(product - total) <= Math.max(0.15, total * 0.04) ? { terms, total: `${fmt(total)} ${STAT_LABEL[stat]}` } : null;
}

export type Note = { key: string; weight: number; text: string };
const DEFENSE_KEY: Record<Family, Record<string, [string, string]>> = {
  rushing: { "": ["runEpaInside", "runs up the middle"] },
  receiving: { RB: ["rbTargetEpa", "throws to running backs"], TE: ["teEpa", "throws to tight ends"], "": ["wrEpa", "throws to receivers"] },
  passing: { "": ["passEpa", "passes"] },
};

/** Stored rank 1 is the most generous defense. */
function toughness(rank: number, teams: number) {
  if (rank <= teams / 2) return rank === 1 ? "the softest" : `the ${ordinal(rank)} softest`;
  const hard = teams + 1 - rank;
  return hard === 1 ? "the toughest" : `the ${ordinal(hard)} toughest`;
}

/** The reasons behind one projection, strongest first. Moves are ranked by how much of the number they changed. */
export function whyNotes(p: PlayerIntel, stat: Counting, level: Level, limit = 4): Note[] {
  const family = familyOf(stat), out: Note[] = [], label = STAT_LABEL[stat], last = p.name.split(" ").slice(1).join(" ") || p.name;
  const opp = teamFor(p.opponent)?.name ?? p.opponent;
  const steps = selectedTrace(p, stat).steps;
  for (let i = 1; i < steps.length; i++) {
    const a = steps[i - 1]!.means[stat]!, b = steps[i]!.means[stat]!, d = b - a, share = a > 0 ? Math.abs(d) / a : 0;
    if (share < 0.03 || Math.abs(d) < 0.05) continue;
    const move = `${d > 0 ? "adds" : "takes off"} ${fmt(Math.abs(d))} ${label}`, key = steps[i]!.key, weight = 100 + share * 400;
    if (key === "opponent") {
      const [k, what] = DEFENSE_KEY[family][p.pos] ?? DEFENSE_KEY[family][""]!, m = p.matchup.find((x) => x.key === k);
      // The rank is quoted only when it points the same way as the adjustment.
      const agrees = m && (d > 0) === (m.leagueRank <= m.teams / 2);
      out.push({ key, weight, text: `Facing ${opp} ${move}.${agrees ? ` That defense has been ${toughness(m.leagueRank, m.teams)} of ${m.teams} against ${what}.` : ""}` });
    } else if (key === "qb" && p.pos === "QB") out.push({ key, weight, text: p.qbRole === "starter" ? `Allowing for the chance ${last} leaves early ${move}.` : `Expected playing time ${move}.` });
    else if (key === "script") out.push({ key, weight, text: `The expected score margin ${move}.` });
    else if (key === "teammates") out.push({ key, weight, text: `Teammates' availability ${move}.` });
    else if (key === "room") out.push({ key, weight, text: `${last}'s recent share, set against everyone else available, ${move}.` });
    else if (key === "team") out.push({ key, weight, text: `Team strength on both sides ${move}.` });
    else if (key === "td") out.push({ key, weight, text: `${last}'s work near the goal line ${move}.` });
  }
  const onlyFor: Record<string, Family> = { "run-inside": "rushing", "rusher-present": "passing", "rusher-absent": "passing" };
  const qbRush = p.pos === "QB" && family === "rushing", td = stat.endsWith("Tds");
  for (const f of supported(p)) {
    if (qbRush && f.id !== "qb-next") continue;
    if (onlyFor[f.id] && onlyFor[f.id] !== family) continue;
    if (f.id.startsWith("td-") && !td) continue;
    if (f.id === "run-inside" && out.some((n) => n.key === "opponent")) continue;
    const text = findingText(f, p.name, level);
    if (text) out.push({ key: f.id, weight: f.weight, text });
  }
  // Recent form, when no role note already covers it.
  if (!out.some((n) => n.key.startsWith("role-")) && family !== "passing" && !qbRush) {
    const games = p.series.filter((w) => w.active).map((w) => (family === "rushing" ? [w.carries, w.teamCarries] : [w.targets, w.teamTargets])).filter((g): g is [number, number] => (g[1] ?? 0) > 0);
    const rate = (g: [number, number][]) => g.reduce((s, x) => s + x[0], 0) / g.reduce((s, x) => s + x[1], 0);
    if (games.length >= 6) {
      const now = rate(games.slice(-3)), was = rate(games.slice(0, -3)), what = family === "rushing" ? "carries" : "targets";
      if (Math.max(now, was) >= 0.1) out.push(Math.abs(now - was) >= 0.05
        ? { key: "trend", weight: 60 + Math.abs(now - was) * 200, text: `${last} has had ${Math.round(now * 100)}% of team ${what} over the last three games, ${now > was ? "up" : "down"} from ${Math.round(was * 100)}% before that.` }
        : { key: "steady", weight: 10, text: `${last}${last.endsWith("s") ? "'" : "'s"} share of team ${what} has held near ${Math.round(now * 100)}%.` });
    }
  }
  return out.sort((a, b) => b.weight - a.weight).slice(0, limit);
}
