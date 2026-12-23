/**
 * Turns stored plays into the two teams of a matchup. Everything is measured against the league tables in the same
 * situation (down, distance, field zone, throw depth), weighted toward recent weeks and pulled toward average when
 * the sample is small. Only plays from before the simulated week are read.
 */
import { countedGames } from "@/lib/nfl/playoffs";
import { join } from "node:path";
import { teamFor } from "@/lib/design/teams";
import { duck, rows } from "@/lib/history/duck";
import { curve, leadOf, LEAGUE as L, shift, spellOf } from "./engine";
import type { Mix4, Quantiles, SimDefender, SimQb, SimRunner, SimTarget, SimTeam } from "./types";

type P = { season: number; week: number; off: string; def: string; down: number; db: number; zone: number; sit: number; q: number; lead: number; yl: number; drop: number; sack: number; scr: number; run: number; yards: number; dist: number;
  dep: number | null; air: number | null; yac: number | null; cmp: number; int: number; td: number; qb: string | null; rec: string | null; rush: string | null; t1: string | null; a1: string | null; sk: string | null; h1: string | null; h2: string | null; d1: string | null; pi: string | null; gap: number | null };
type R = { week: number; team: string; id: string; name: string; first: string; last: string; pos: string; no: number | null; status: string };
export type SimInputs = { plays: P[]; roster: R[]; season: number; week: number; lastRoster: number; habits: Record<string, Habit>; /** Tilt of a quarterback's called runs. Many are sneaks, so they gain less than a back's. */ qbRun: number };
/** How a position differs from all receivers: its share at each throw depth against its overall share, and deep throw distance and yards after the catch as tilts. */
type Habit = { depth: Mix4; deep: number; yac: number };
const group = (pos: string) => (pos === "FB" || pos === "HB" || pos === "RB" ? "RB" : pos === "TE" ? "TE" : "WR");
const code = (t: string) => teamFor(t)?.code ?? t;

export async function loadSimInputs(dir: string, season: number, week: number): Promise<SimInputs> {
  const db = await duck(), f = (y: number) => `'${join(dir, "files/pbp", `play_by_play_${y}.parquet`)}'`;
  const plays = await rows<P>(db, `SELECT season::INT AS season, week::INT AS week, posteam AS off, defteam AS def, down::INT AS down, yardline_100::INT AS yl, ydstogo::INT AS dist, coalesce(yards_gained,0)::INT AS yards,
      coalesce(qb_dropback,0)::INT AS "drop", coalesce(sack,0)::INT AS sack, coalesce(qb_scramble,0)::INT AS scr, (play_type='run' AND qb_scramble=0)::INT AS run, coalesce(touchdown,0)::INT AS td,
      CASE WHEN pass_attempt=1 AND sack=0 THEN CASE WHEN air_yards<=0 THEN 0 WHEN air_yards<10 THEN 1 WHEN air_yards<20 THEN 2 WHEN air_yards>=20 THEN 3 END END::INT AS dep, air_yards::INT AS air, yards_after_catch::INT AS yac, coalesce(complete_pass,0)::INT AS cmp, coalesce(interception,0)::INT AS int,
      CASE WHEN ydstogo<=2 THEN 0 WHEN ydstogo<=6 THEN 1 WHEN ydstogo<=10 THEN 2 ELSE 3 END::INT AS db, CASE WHEN yardline_100>20 THEN 0 WHEN yardline_100>10 THEN 1 ELSE 2 END::INT AS zone,
      CASE WHEN qtr=4 AND game_seconds_remaining<360 AND score_differential>0 THEN 1 WHEN qtr=4 AND ((game_seconds_remaining<480 AND score_differential<0) OR (game_seconds_remaining<120 AND score_differential=0)) THEN 2 WHEN qtr=2 AND half_seconds_remaining<120 THEN 3 ELSE 0 END::INT AS sit, qtr::INT AS q, score_differential::INT AS lead,
      coalesce(passer_player_id, CASE WHEN qb_dropback=1 THEN rusher_player_id END) AS qb, receiver_player_id AS rec, rusher_player_id AS rush, solo_tackle_1_player_id AS t1, assist_tackle_1_player_id AS a1, sack_player_id AS sk, qb_hit_1_player_id AS h1, qb_hit_2_player_id AS h2, pass_defense_1_player_id AS d1, interception_player_id AS pi,
      CASE WHEN LEAD(posteam) OVER g = posteam AND LEAD(qtr) OVER g = qtr AND LEAD(play_type) OVER g IN ('run','pass') AND (complete_pass=1 OR play_type='run' OR sack=1) THEN (game_seconds_remaining - LEAD(game_seconds_remaining) OVER g) END::INT AS gap
    FROM read_parquet([${f(season - 1)}, ${f(season)}], union_by_name=true)
    WHERE play_type IN ('run','pass') AND down BETWEEN 1 AND 4 AND qb_kneel=0 AND qb_spike=0 AND two_point_attempt=0 AND posteam IS NOT NULL AND ${countedGames("season_type")} AND (season<${season} OR week<${week})
    WINDOW g AS (PARTITION BY game_id ORDER BY game_seconds_remaining DESC, play_id)`);
  const roster = await rows<R>(db, `SELECT week::INT AS week, team, gsis_id AS id, full_name AS name, first_name AS first, last_name AS last, coalesce(depth_chart_position, position) AS pos, jersey_number::INT AS no, status FROM '${join(dir, "files/weekly_rosters", `roster_weekly_${season}.parquet`)}' WHERE gsis_id IS NOT NULL AND week<=${week}`);
  for (const p of plays) { p.off = code(p.off); p.def = code(p.def); } for (const r of roster) r.team = code(r.team);
  const pos = new Map(roster.map((r) => [r.id, r.pos]));
  return { plays, roster, season, week, lastRoster: Math.max(...roster.map((r) => r.week)), habits: habitsOf(plays, pos), qbRun: qbRunOf(plays, pos) };
}

const cache = new Map<Quantiles, { mean: number; slope: number }>();
const shape = (q: Quantiles) => {
  let c = cache.get(q); if (c) return c;
  const m = (t: number) => { let s = 0; for (let i = 0; i < 500; i++) s += curve(q, (i + 0.5) / 500, t); return s / 500; };
  cache.set(q, (c = { mean: m(0), slope: Math.max(0.5, (m(0.12) - m(-0.12)) / 0.24) })); return c;
};
const runBucket = (p: P) => (p.yl <= 2 ? 5 : p.yl <= 5 ? 4 : p.yl <= 10 ? 3 : p.yl <= 20 ? 2 : p.dist <= 2 ? 1 : 0);
/** League dropback rate for this down, distance and score, away from late-game situations. */
const normalPass = (p: P) => shift(L.drop[0]![p.down - 1]![p.db]!, L.script[spellOf(p.q)]![leadOf(p.lead)]!);
const inEnd = (p: P) => p.air !== null && p.air >= p.yl && p.yl <= 40;
const endAt = (yl: number) => (yl <= 2 ? 0 : yl <= 5 ? 1 : yl <= 10 ? 2 : yl <= 20 ? 3 : 4);
const baseComplete = (p: P) => (inEnd(p) ? L.end[endAt(p.yl)]!.complete : L.complete[p.dep!]![p.zone]!);
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const cap = (v: number, m: number) => r3(Math.max(-m, Math.min(m, v)));

/** Measured over every team's throws to players on a roster this season. */
export function habitsOf(plays: readonly P[], pos: ReadonlyMap<string, string>): Record<string, Habit> {
  const n: Record<string, number[]> = {}, all = [0, 0, 0, 0], air: Record<string, [number, number]> = {}, yac: Record<string, Yards> = {};
  for (const p of plays) {
    const at = p.rec ? pos.get(p.rec) : undefined; if (!at || p.dep === null) continue;
    const g = group(at); (n[g] ??= [0, 0, 0, 0])[p.dep]! += 1; all[p.dep]! += 1;
    if (p.dep === 3 && p.air !== null && !inEnd(p)) { const a = (air[g] ??= [0, 0]); a[0] += p.air; a[1] += 1; }
    if (p.cmp && p.yac !== null && !inEnd(p)) (yac[g] ??= new Yards()).add(1, p.yac, L.yac[p.dep]![p.zone ? 1 : 0]!);
  }
  const sum = (v: number[]) => v.reduce((a, b) => a + b, 0), total = sum(all), deep = shape(L.air[3]!);
  return Object.fromEntries(Object.entries(n).map(([g, v]) => {
    const overall = sum(v) / total, a = air[g] ?? [0, 0];
    return [g, { depth: v.map((x, d) => (all[d] ? x / all[d]! / overall : 1)) as Mix4, deep: cap((a[1] / (a[1] + 25)) * ((a[1] ? a[0] / a[1] : deep.mean) - deep.mean) / deep.slope, 0.8), yac: cap(yac[g]?.tilt(40, L.yac[1]![0]!) ?? 0, 0.6) }];
  }));
}

/**
 * Hands out the share that belonged to players who are out. Most of it is split by position habit rather than by
 * current share: over 579 team games the top target did not grow when teammates were missing (docs/SIM_PROTOCOL.md).
 */
const EVEN = 0.75;
export function cover(shares: number[], habit: number[]): number[] {
  const have = shares.reduce((a, b) => a + b, 0), gap = Math.max(0, 1 - have), h = habit.reduce((a, b) => a + b, 0);
  return have ? shares.map((v, i) => v + gap * ((h ? EVEN * habit[i]! / h : 0) + (h ? 1 - EVEN : 1) * v / have)) : shares;
}

/** Shift on the log-odds scale from actual minus expected, with k extra average plays holding it back. */
class Odds { num = 0; den = 0; add(w: number, hit: number, p: number, lean = 0) { this.num += w * (hit - p - lean * p * (1 - p)); this.den += w * p * (1 - p); } shift(k: number, p: number) { return this.num / (this.den + k * p * (1 - p)); } }
class Yards { num = 0; den = 0; slope = 0; add(w: number, got: number, q: Quantiles, lean = 0) { const s = shape(q); this.num += w * (Math.min(got, 40) - s.mean - lean * s.slope); this.den += w; this.slope += w * s.slope; } /** k extra plays at `toward` hold a small sample back. */ tilt(k: number, q: Quantiles, toward = 0) { const hold = k * shape(q).slope; return (this.num + toward * hold) / (this.slope + hold); } }

export function qbRunOf(plays: readonly P[], pos: ReadonlyMap<string, string>): number {
  const y = new Yards(); for (const p of plays) if (p.run && p.rush && pos.get(p.rush) === "QB") y.add(1, p.yards, L.run[runBucket(p)]!);
  return cap(y.tilt(40, L.run[0]!), 0.9);
}

export function buildTeam(inp: SimInputs, teamCode: string, qbId: string | null, out: ReadonlySet<string>, outNamed: SimTeam["out"]): SimTeam {
  const { season, week } = inp, w = (p: { season: number; week: number }) => (p.season === season ? 0.94 ** (week - p.week) : 0.25);
  const now = inp.roster.filter((r) => r.week === inp.lastRoster && r.team === teamCode), byId = new Map(now.map((r) => [r.id, r]));
  const up = (id: string | null) => id !== null && byId.get(id)?.status === "ACT" && !out.has(id);
  const who = (id: string) => { const r = byId.get(id)!; return { id, name: r.name, short: `${/^([A-Z]\.){2,}$/.test(r.name.split(" ")[0]!) ? r.name.split(" ")[0] : `${r.name[0]}.`} ${r.last}`, no: r.no, pos: r.pos }; };
  const ours = inp.plays.filter((p) => p.season === season && p.off === teamCode), theirs = inp.plays.filter((p) => p.season === season && p.def === teamCode);
  const weeks = [...new Set(ours.map((p) => p.week))];

  // Offense: how often it throws beyond what the situation asks for, run gains, throw depth and pace.
  const pass = new Odds(), runs = new Yards(); let paceN = 0, paceS = 0;
  const got = [0, 0, 0, 0], want = [0, 0, 0, 0];
  for (const p of ours) {
    const k = w(p); if (p.sit === 0) { pass.add(k, p.drop, normalPass(p)); if (p.gap && p.gap > 5 && p.gap < 50) { paceN += k; paceS += k * p.gap; } }
    if (p.run) runs.add(k, p.yards, L.run[runBucket(p)]!);
    if (p.dep !== null) { got[p.dep]! += k; L.depth[p.zone]![p.db]!.forEach((v, d) => (want[d]! += k * v)); }
  }
  const mix = (g: number[], e: number[], k: number) => { const n = e.reduce((s, v) => s + v, 0) || 1; return g.map((v, d) => cap(Math.log((v + (k * e[d]!) / n + 0.5) / (e[d]! + (k * e[d]!) / n + 0.5)), 0.8)) as Mix4; };
  const runTilt = runs.tilt(120, L.run[0]!);

  // Quarterback: this season and last, wherever he played.
  const seen = inp.plays.filter((p) => p.season === season && p.off === teamCode && p.drop && p.qb && up(p.qb)).sort((a, b) => a.week - b.week).at(-1)?.qb ?? null;
  const spare = now.find((r) => r.pos === "QB" && r.status === "ACT" && !out.has(r.id))?.id ?? null;
  const starter = qbId && byId.has(qbId) && !out.has(qbId) ? qbId : seen ?? spare;
  const mine = inp.plays.filter((p) => p.drop && p.qb === starter), comp = new Odds(), sack = new Odds(); let runsOut = 0, ints = 0, intE = 0, drops = 0;
  for (const p of mine) { const k = w(p); drops += k; sack.add(k, p.sack, L.sack); runsOut += k * p.scr; if (p.dep !== null) { comp.add(k, p.cmp, baseComplete(p)); ints += k * p.int; intE += k * (inEnd(p) ? L.end[endAt(p.yl)]!.int : L.intercept[p.dep]!); } }
  // A quarterback with little NFL work starts below average, as backups do.
  const green = 1 - Math.min(1, drops / 150), qbComplete = comp.shift(130, 0.64) - 0.14 * green;
  const scrambles = (runsOut + 50 * L.scramble) / (drops + 50), odds = (v: number) => Math.log(v / (1 - v));
  const face = starter && byId.has(starter) ? who(starter) : { id: `${teamCode}-QB`, name: "Quarterback", short: "QB", no: null, pos: "QB" };
  const qb: SimQb = { ...face, pos: "QB", complete: cap(qbComplete, 0.5), int: cap(Math.log((ints + 5) / (intE + 5)) + 0.15 * green, 0.5), sack: cap(sack.shift(140, L.sack) + 0.12 * green, 0.7), scramble: cap(odds(scrambles) - odds(L.scramble), 1.4) };

  // Shares count only games the player was active for this team, so an injury does not shrink his role.
  const active = new Map<string, Set<number>>(); for (const r of inp.roster) if (r.team === teamCode && r.status === "ACT") (active.get(r.id) ?? active.set(r.id, new Set()).get(r.id)!).add(r.week);
  const thrown = ours.filter((p) => p.dep !== null), carried = ours.filter((p) => p.run);
  const share = (id: string, list: P[], mineOf: (p: P) => boolean, base: number, hold: number) => { const on = active.get(id); let a = 0, b = 0; for (const p of list) if (on?.has(p.week)) { const k = w(p); b += k; if (mineOf(p)) a += k; } return (a + base * hold) / (b + hold); };
  const kept = [...new Set(thrown.map((p) => p.rec))].filter((id): id is string => up(id)).map((id) => {
    const all = share(id, thrown, (p) => p.rec === id, 0.02, 12), own = thrown.filter((p) => p.rec === id), c = new Odds(), y = new Yards();
    for (const p of own) { const k = w(p); c.add(k, p.cmp, baseComplete(p), qbComplete); if (p.cmp && p.yac !== null && !inEnd(p)) y.add(k, p.yac, L.yac[p.dep!]![p.zone ? 1 : 0]!); }
    // With few throws at a depth, a player falls back on what his position does there, not on his overall share.
    const habit = inp.habits[group(byId.get(id)!.pos)] ?? { depth: [1, 1, 1, 1], deep: 0, yac: 0 };
    const at = [0, 1, 2, 3].map((d) => r3(share(id, thrown.filter((p) => p.dep === d), (p) => p.rec === id, Math.min(0.6, all * habit.depth[d]!), 10))) as Mix4;
    return { ...who(id), w: at, rz: r3(share(id, thrown.filter((p) => p.yl <= 20), (p) => p.rec === id, all, 12)), complete: cap(c.shift(45, 0.64), 0.6), yac: cap(y.tilt(40, L.yac[1]![0]!, habit.yac), 0.6), deep: habit.deep, all, habit: habit.depth };
  }).sort((a, b) => b.all - a.all).filter((p, i) => i < 9 && p.all > 0.012);
  const w4 = [0, 1, 2, 3].map((d) => cover(kept.map((p) => p.w[d]!), kept.map((p) => p.habit[d]!))), rz = cover(kept.map((p) => p.rz), kept.map(() => 1));
  const targets = kept.map((p, i): SimTarget => ({ id: p.id, name: p.name, short: p.short, no: p.no, pos: p.pos, w: w4.map((v) => r3(v[i]!)) as Mix4, rz: r3(rz[i]!), complete: p.complete, yac: p.yac, deep: p.deep }));
  const runners: SimRunner[] = [...new Set(carried.map((p) => p.rush))].filter((id): id is string => up(id) && (byId.get(id!)!.pos !== "QB" || id === starter)).map((id) => {
    const s = share(id, carried, (p) => p.rush === id, 0.01, 8), y = new Yards(); for (const p of carried) if (p.rush === id) y.add(w(p), p.yards, L.run[runBucket(p)]!, runTilt);
    return { ...who(id), w: r3(s), goal: r3(share(id, carried.filter((p) => p.yl <= 5), (p) => p.rush === id, s, 8)), tilt: byId.get(id!)!.pos === "QB" ? cap(y.tilt(130, L.run[0]!, inp.qbRun), 0.9) : cap(y.tilt(130, L.run[0]!), 0.3) };
  }).sort((a, b) => b.w - a.w).filter((p, i) => i < 5 && p.w > 0.02);

  // Defense, measured the same way on what opponents did.
  const dc = new Odds(), ds = new Odds(), dy = new Yards(), dr = new Yards(), dg = [0, 0, 0, 0], de = [0, 0, 0, 0], men = new Map<string, SimDefender>(); let di = 0, dx = 0;
  const man = (id: string | null) => { if (!id || !up(id)) return null; let m = men.get(id); if (!m) men.set(id, (m = { ...who(id), line: 0, field: 0, rush: 0, ball: 0 })); return m; };
  for (const p of theirs) {
    const k = w(p); if (p.drop) ds.add(k, p.sack, L.sack); if (p.run) dr.add(k, p.yards, L.run[runBucket(p)]!);
    if (p.dep !== null) { dc.add(k, p.cmp, baseComplete(p)); di += k * p.int; dx += k * L.intercept[p.dep]!; dg[p.dep]! += k; L.depth[p.zone]![p.db]!.forEach((v, d) => (de[d]! += k * v)); if (p.cmp && p.yac !== null && !inEnd(p)) dy.add(k, p.yac, L.yac[p.dep]![p.zone ? 1 : 0]!); }
    const t = man(p.t1 ?? p.a1); if (t && !p.sack) { if (p.yards <= 4) t.line += k; else t.field += k; }
    const s = man(p.sk); if (s) s.rush += k; for (const h of [man(p.h1), man(p.h2)]) if (h) h.rush += k * 0.2;
    const b = man(p.d1); if (b) b.ball += k; const i = man(p.pi); if (i) i.ball += 2 * k;
  }
  const defenders = [...men.values()].sort((a, b) => b.line + b.field + 4 * b.rush + 3 * b.ball - (a.line + a.field + 4 * a.rush + 3 * a.ball)).slice(0, 15).map((d) => ({ ...d, line: r3(d.line), field: r3(d.field), rush: r3(d.rush), ball: r3(d.ball) }));
  const kick = now.find((r) => r.pos === "K" && r.status === "ACT" && !out.has(r.id));
  const typicalGap = shape(L.clock[0]![0]!).mean;
  if (!targets.length || !runners.length || !defenders.length) throw new Error(`No usable ${season} plays or roster for ${teamCode}.`);
  return { code: teamCode, qb, targets, runners, defenders, kicker: kick ? who(kick.id) : null, out: outNamed, games: weeks.length,
    offense: { pass: cap(pass.shift(90, 0.6), 0.6), run: cap(runTilt, 0.35), depth: mix(got, want, 90), pace: cap(((paceS / Math.max(1, paceN) - typicalGap) / typicalGap) * (paceN / (paceN + 80)), 0.15) },
    defense: { complete: cap(dc.shift(180, 0.64), 0.35), yac: cap(dy.tilt(150, L.yac[1]![0]!), 0.3), int: cap(Math.log((di + 6) / (dx + 6)), 0.4), sack: cap(ds.shift(180, L.sack), 0.45), run: cap(dr.tilt(150, L.run[0]!), 0.3), depth: mix(dg, de, 220) } };
}
