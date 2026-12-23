/**
 * Game model v2 (docs/GAME_PROTOCOL.md, amendment 2). Adds quarterback, efficiency matchups and missing players to
 * the Elo baseline. Ridge regression on margin and total. No market price is an input anywhere.
 */
import { countedGames } from "@/lib/nfl/playoffs";
import path from "node:path";
import { duck, lit, rows as query } from "@/lib/history/duck";
import { intelPath } from "@/lib/intel/derive";
import { knownOut } from "@/lib/intel/context";
import { NAMED_STARTERS, stillReported, type ReportedOut } from "./reported-out";
import { phi, type GameFeatures, type GameRow, type QbGame } from "./model";

const S = ["pass_epa", "rush_epa", "success_rate", "pressure"] as const;
type Split = (typeof S)[number];
export type TeamGame = { gameId: string; season: number; week: number; team: string; opp: string; plays: number } & Record<Split, number | null>;
export type V2Inputs = {
  team: TeamGame[];
  /** Offensive touches by player and game. */
  touches: { gameId: string; team: string; id: string; n: number }[];
  /** Defensive plays by player and game. */
  stops: { gameId: string; team: string; id: string; n: number }[];
  /** Players known out, by season|week|team, with position. */
  out: Map<string, { id: string; pos: string; name: string; /** Chance he sits, for a player who is listed but not ruled out. */ chance?: number }[]>;
  roof: Map<string, string | null>;
  /** Teams with game designations filed, by season|week|team. */
  reported: Set<string>;
  /** Players counted out on a named report, before the official one. */
  early?: ReportedOut[];
};
export type Missing = { skill: number; line: number; defense: number; players: { id: string; name: string; pos: string; share: number; side: "offense" | "line" | "defense"; /** Team games in a row without him. 0 means he played in the last one. */ missed?: number }[] };
type SideX = { eff: number; form: number; qb: number; pass: number; rush: number; success: number; pressure: number; skill: number; line: number; defense: number; pace: number };
export type V2Row = { gameId: string; season: number; week: number; home: string; away: string; homeScore: number | null; awayScore: number | null; eloProb: number; eloMargin: number;
  elo: number; site: number; rest: number; dome: number; h: SideX; a: SideX; missing: { home: Missing; away: Missing };
  /** The roof was not on file yet, so the stadium's usual one was used. */ roofAssumed?: boolean };

export const SETS = {
  M: ["elo", "site", "rest", "eff", "form"],
  Q: ["elo", "site", "rest", "eff", "form", "qb"],
  S: ["elo", "site", "rest", "eff", "form", "qb", "pass", "rush", "success", "pressure"],
  QI: ["elo", "site", "rest", "eff", "form", "qb", "skill", "line", "defense"],
  I: ["elo", "site", "rest", "eff", "form", "qb", "pass", "rush", "success", "pressure", "skill", "line", "defense"],
} as const;
export type SetName = keyof typeof SETS;

export async function loadV2Inputs(dir: string): Promise<V2Inputs> {
  const db = await duck();
  try {
    const team = await query<TeamGame>(db, `SELECT game_id AS "gameId", season::INT AS season, week::INT AS week, team, opp, plays::DOUBLE AS plays, pass_epa::DOUBLE AS pass_epa, rush_epa::DOUBLE AS rush_epa, success_rate::DOUBLE AS success_rate, (pressured::DOUBLE / nullif(dropbacks, 0)) AS pressure
      FROM read_parquet(${lit(intelPath(dir, "team_ctx"))}) ORDER BY season, week`);
    const touches = await query<V2Inputs["touches"][number]>(db, `SELECT game_id AS "gameId", team, gsis_id id, (coalesce(targets,0) + coalesce(carries,0))::DOUBLE n FROM read_parquet(${lit(intelPath(dir, "usage"))}) WHERE gsis_id IS NOT NULL AND position <> 'QB'`);
    const files = (d: string, f: string) => lit(path.join(dir, "files", d, f));
    const stops = await query<V2Inputs["stops"][number]>(db, `SELECT game_id AS "gameId", team, player_id id,
        (coalesce(def_tackles_solo,0) + 0.5 * coalesce(def_tackle_assists,0) + 2 * coalesce(def_sacks,0) + coalesce(def_qb_hits,0) + 1.5 * coalesce(def_pass_defended,0) + 2 * coalesce(def_interceptions,0))::DOUBLE n
      FROM read_parquet(${files("stats_player", "*.parquet")}, union_by_name = true) WHERE ${countedGames("season_type")} AND position_group IN ('DL', 'LB', 'DB')`);
    const status = await query<{ season: number; week: number; team: string; id: string; pos: string; name: string; report: string | null; roster: string | null }>(db, `
      WITH i AS (SELECT season, week, team, gsis_id id, any_value(position) pos, any_value(full_name) AS name, any_value(report_status) report FROM read_parquet(${files("injuries", "*.parquet")}, union_by_name = true) WHERE gsis_id IS NOT NULL GROUP BY ALL),
        r AS (SELECT season, week, team, gsis_id id, any_value(coalesce(depth_chart_position, position)) pos, any_value(full_name) AS name, any_value(status) roster FROM read_parquet(${files("weekly_rosters", "*.parquet")}, union_by_name = true) WHERE gsis_id IS NOT NULL GROUP BY ALL)
      SELECT coalesce(i.season, r.season)::INT AS season, coalesce(i.week, r.week)::INT AS week, coalesce(i.team, r.team) AS team, coalesce(i.id, r.id) AS id, coalesce(i.pos, r.pos) AS pos, coalesce(i.name, r.name) AS name, i.report, r.roster
      FROM i FULL JOIN r ON i.season = r.season AND i.week = r.week AND i.team = r.team AND i.id = r.id
      WHERE i.report IN ('Out', 'Doubtful') OR r.roster IN ('RES', 'CUT', 'PUP', 'SUS', 'NWT', 'RET', 'EXE', 'UFA', 'RSN', 'RSR')`);
    const out: V2Inputs["out"] = new Map();
    for (const s of status) {
      if (!knownOut(s.report, s.roster)) continue;
      const k = `${s.season}|${s.week}|${s.team}`;
      (out.get(k) ?? out.set(k, []).get(k)!).push({ id: s.id, pos: s.pos, name: s.name });
    }
    // Before a week's rosters are published, players on reserve last week are still treated as out.
    const last = status.reduce((m, s) => (s.season > m.season || (s.season === m.season && s.week > m.week) ? { season: s.season, week: s.week } : m), { season: 0, week: 0 });
    for (const s of status) {
      if (s.season !== last.season || s.week !== last.week || !knownOut(null, s.roster)) continue;
      const k = `${s.season}|${s.week + 1}|${s.team}`;
      (out.get(k) ?? out.set(k, []).get(k)!).push({ id: s.id, pos: s.pos, name: s.name });
    }
    const reported = new Set((await query<{ k: string }>(db, `SELECT DISTINCT concat(season::INT, '|', week::INT, '|', team) AS k FROM read_parquet(${files("injuries", "*.parquet")}, union_by_name = true) WHERE report_status IS NOT NULL`)).map((r) => r.k));
    const roof = new Map((await query<{ id: string; roof: string | null }>(db, `SELECT game_id id, roof FROM read_parquet(${files("schedules", "games.parquet")})`)).map((r) => [r.id, r.roof]));
    const early = stillReported(reported);
    for (const p of early) {
      const k = `${p.season}|${p.week}|${p.team}`, list = out.get(k) ?? out.set(k, []).get(k)!;
      if (!list.some((x) => x.id === p.id)) list.push({ id: p.id, pos: p.pos, name: p.name });
    }
    return { team, touches, stops, out, roof, reported, early };
  } finally { db.closeSync(); }
}

const W = 0.12, CARRY = 0.6, DECAY = 0.75;
/** Home games of memory for how often a stadium is covered. */
const ROOF_GAMES = 24;
type State = { off: Record<Split, number>; def: Record<Split, number>; pace: number; season: number; touch: Map<string, number>; stop: Map<string, number>; lineOut: Set<string>; lastOut: Set<string> | null; games: number; seen: Map<string, number> };
const zero = () => Object.fromEntries(S.map((k) => [k, 0])) as Record<Split, number>;
const LINE = new Set(["T", "G", "C", "OT", "OG", "OL", "LT", "RT", "LG", "RG"]);

/** Pregame rows for every game. State moves only after the whole week has been read. */
export function buildV2(feats: readonly GameFeatures[], inp: V2Inputs): V2Row[] {
  const league = { ...zero(), pace: 62 };
  const team = new Map<string, State>();
  const stats = new Map(inp.team.map((t) => [`${t.gameId}|${t.team}`, t]));
  const group = (list: V2Inputs["touches"]) => { const m = new Map<string, V2Inputs["touches"]>(); for (const x of list) (m.get(`${x.gameId}|${x.team}`) ?? m.set(`${x.gameId}|${x.team}`, []).get(`${x.gameId}|${x.team}`)!).push(x); return m; };
  const touches = group(inp.touches), stops = group(inp.stops);
  const get = (code: string, season: number) => {
    let t = team.get(code);
    if (!t) team.set(code, (t = { off: zero(), def: zero(), pace: 0, season, touch: new Map(), stop: new Map(), lineOut: new Set(), lastOut: null, games: 0, seen: new Map() }));
    if (t.season !== season) { for (const k of S) { t.off[k] *= CARRY; t.def[k] *= CARRY; } t.pace *= CARRY; t.season = season; t.touch.clear(); t.stop.clear(); t.lineOut.clear(); t.lastOut = null; t.games = 0; t.seen.clear(); }
    return t;
  };
  const missing = (t: State, key: string): Missing => {
    const list = inp.out.get(key) ?? [], total = (m: Map<string, number>) => [...m.values()].reduce((s, v) => s + v, 0) || 1;
    const nt = total(t.touch), ns = total(t.stop), players: Missing["players"] = [];
    let skill = 0, line = 0, defense = 0;
    for (const p of list) {
      if (p.chance !== undefined) { skill += p.chance * (t.touch.get(p.id) ?? 0) / nt; defense += p.chance * (t.stop.get(p.id) ?? 0) / ns; continue; }
      const a = (t.touch.get(p.id) ?? 0) / nt, d = (t.stop.get(p.id) ?? 0) / ns;
      if (a > 0.02) { skill += a; players.push({ ...p, share: a, side: "offense", missed: t.games - (t.seen.get(p.id) ?? 0) }); }
      if (d > 0.02) { defense += d; players.push({ ...p, share: d, side: "defense", missed: t.games - (t.seen.get(p.id) ?? 0) }); }
    }
    // Linemen have no box score. One counts once he was available for a game this season and is now out.
    for (const p of list) if (LINE.has(p.pos) && (t.lineOut.has(p.id) || (t.lastOut && !t.lastOut.has(p.id)))) { line += p.chance ?? 1; if (p.chance === undefined) players.push({ ...p, share: 0, side: "line" }); }
    return { skill, line: Math.min(4, line), defense, players };
  };
  const sorted = [...feats].sort((a, b) => a.game.season - b.game.season || a.game.week - b.game.week);
  const out: V2Row[] = [], roofs = new Map<string, number[]>(), indoors = (roof: string) => (["dome", "closed"].includes(roof) ? 1 : 0);
  // The schedule leaves a retractable roof blank until the game is played. Blank means "as this stadium usually is", not outdoors.
  const covered = (g: GameRow) => { const roof = inp.roof.get(g.gameId), past = g.neutral ? [] : roofs.get(g.home) ?? []; return roof ? indoors(roof) : past.length ? past.reduce((s, v) => s + v, 0) / past.length : 0; };
  for (let i = 0; i < sorted.length;) {
    let j = i; while (j < sorted.length && sorted[j]!.game.season === sorted[i]!.game.season && sorted[j]!.game.week === sorted[i]!.game.week) j++;
    const week = sorted.slice(i, j); i = j;
    for (const f of week) {
      const g = f.game, h = get(g.home, g.season), a = get(g.away, g.season);
      const mh = missing(h, `${g.season}|${g.week}|${g.home}`), ma = missing(a, `${g.season}|${g.week}|${g.away}`);
      const x = (o: State, d: State, fx: GameFeatures["home"], own: Missing, opp: Missing): SideX => ({ eff: fx.eff, form: fx.form, qb: fx.qb, pass: o.off.pass_epa + d.def.pass_epa, rush: o.off.rush_epa + d.def.rush_epa,
        success: o.off.success_rate + d.def.success_rate, pressure: o.off.pressure + d.def.pressure, skill: own.skill, line: own.line, defense: opp.defense, pace: o.pace + d.pace });
      out.push({ gameId: g.gameId, season: g.season, week: g.week, home: g.home, away: g.away, homeScore: g.homeScore, awayScore: g.awayScore, eloProb: f.eloProb, eloMargin: f.eloMargin,
        elo: f.home.elo, site: f.home.site, rest: f.home.rest, dome: covered(g), h: x(h, a, f.home, mh, ma), a: x(a, h, f.away, ma, mh), missing: { home: mh, away: ma }, ...(inp.roof.get(g.gameId) ? {} : { roofAssumed: true }) });
    }
    for (const { game: g } of week) {
      if (g.homeScore === null) continue;
      const roof = inp.roof.get(g.gameId), past = roofs.get(g.home) ?? roofs.set(g.home, []).get(g.home)!; if (roof && !g.neutral) { past.push(indoors(roof)); if (past.length > ROOF_GAMES) past.shift(); }
      const hs = stats.get(`${g.gameId}|${g.home}`), as = stats.get(`${g.gameId}|${g.away}`);
      const h = get(g.home, g.season), a = get(g.away, g.season);
      if (hs && as) {
        for (const k of S) {
          if (hs[k] === null || as[k] === null) continue;
          const hv = hs[k]! - league[k], av = as[k]! - league[k];
          const next = [h.off[k] + W * (hv - a.def[k] - h.off[k]), a.off[k] + W * (av - h.def[k] - a.off[k]), h.def[k] + W * (av - a.off[k] - h.def[k]), a.def[k] + W * (hv - h.off[k] - a.def[k])] as const;
          [h.off[k], a.off[k], h.def[k], a.def[k]] = next; league[k] += 0.02 * ((hs[k]! + as[k]!) / 2 - league[k]);
        }
        const p = (hs.plays + as.plays) / 2 - league.pace; h.pace += W * (p - h.pace); a.pace += W * (p - a.pace); league.pace += 0.02 * p;
      }
      for (const [t, code] of [[h, g.home], [a, g.away]] as const) {
        t.games += 1;
        for (const [m, src] of [[t.touch, touches], [t.stop, stops]] as const) {
          for (const [k, v] of m) m.set(k, v * DECAY);
          for (const x of src.get(`${g.gameId}|${code}`) ?? []) { m.set(x.id, (m.get(x.id) ?? 0) + x.n); t.seen.set(x.id, t.games); }
        }
      }
    }
    for (const { game: g } of week) for (const code of [g.home, g.away]) {
      const t = get(code, g.season), now = (inp.out.get(`${g.season}|${g.week}|${code}`) ?? []).filter((p) => LINE.has(p.pos) && p.chance === undefined);
      if (t.lastOut) for (const p of now) if (!t.lastOut.has(p.id)) t.lineOut.add(p.id);
      t.lastOut = new Set(now.map((p) => p.id));
    }
  }
  return out;
}

export type V2Fit = { set: SetName; lambda: number; margin: Ridge; total: Ridge; sigma: number; totalSigma: number; games: number };
export type Ridge = { keys: string[]; mean: number[]; sd: number[]; beta: number[]; intercept: number };
const SIDE_KEYS = new Set(["eff", "form", "qb", "pass", "rush", "success", "pressure", "skill", "line", "defense"]);
export const marginX = (r: V2Row, k: string) => SIDE_KEYS.has(k) ? r.h[k as keyof SideX] - r.a[k as keyof SideX] : (r[k as "elo"] as number);
export const totalX = (r: V2Row, k: string) => k === "elo" ? Math.abs(r.elo) : k === "site" ? Math.abs(r.site) : k === "rest" ? 0 : k === "dome" ? r.dome : k === "pace" ? r.h.pace : r.h[k as keyof SideX] + r.a[k as keyof SideX];

export function ridge(X: number[][], y: number[], keys: string[], lambda: number, center: boolean): Ridge {
  const n = X.length, p = keys.length, avg = (j: number) => X.reduce((s, r) => s + r[j]!, 0) / n;
  // The margin has no intercept beyond home field, and its inputs are home minus away, so they are not centered.
  const mean = keys.map((_, j) => (center ? avg(j) : 0));
  const sd = keys.map((_, j) => { const m = avg(j); return Math.sqrt(X.reduce((s, r) => s + (r[j]! - m) ** 2, 0) / n) || 1; });
  const my = center ? y.reduce((s, v) => s + v, 0) / n : 0;
  const Z = X.map((r) => r.map((v, j) => (v - mean[j]!) / sd[j]!));
  const M = keys.map((_, j) => [...keys.map((__, k) => Z.reduce((s, r) => s + r[j]! * r[k]!, 0) + (j === k ? (keys[j] === "site" || keys[j] === "elo" ? 1 : lambda) : 0)), Z.reduce((s, r, i) => s + r[j]! * (y[i]! - my), 0)]);
  for (let c = 0; c < p; c++) for (let r = 0; r < p; r++) { if (r === c) continue; const q = M[r]![c]! / M[c]![c]!; for (let k = c; k <= p; k++) M[r]![k]! -= q * M[c]![k]!; }
  return { keys, mean, sd, beta: M.map((r, j) => r[p]! / r[j]!), intercept: my };
}
export const apply = (m: Ridge, x: number[]) => m.beta.reduce((s, b, j) => s + b * (x[j]! - m.mean[j]!) / m.sd[j]!, m.intercept);

export function fitV2Game(rows: readonly V2Row[], set: SetName, lambda: number): V2Fit {
  const mk = [...SETS[set]] as string[], tk = [...mk.filter((k) => k !== "site" && k !== "rest"), "pace", "dome"];
  const margin = ridge(rows.map((r) => mk.map((k) => marginX(r, k))), rows.map((r) => r.homeScore! - r.awayScore!), mk, lambda, false);
  const total = ridge(rows.map((r) => tk.map((k) => totalX(r, k))), rows.map((r) => r.homeScore! + r.awayScore!), tk, lambda, true);
  const fit = { set, lambda, margin, total, sigma: 1, totalSigma: 1, games: rows.length };
  const rm = (g: (r: V2Row) => number) => Math.sqrt(rows.reduce((s, r) => s + g(r) ** 2, 0) / rows.length);
  fit.sigma = rm((r) => predictV2(fit, r).margin - (r.homeScore! - r.awayScore!)); fit.totalSigma = rm((r) => predictV2(fit, r).total - (r.homeScore! + r.awayScore!));
  return fit;
}
export function predictV2(m: V2Fit, r: V2Row) {
  const x = m.margin.keys.map((k) => marginX(r, k)), margin = apply(m.margin, x), total = apply(m.total, m.total.keys.map((k) => totalX(r, k)));
  return { margin, total, home: (total + margin) / 2, away: (total - margin) / 2, homeWin: phi(margin / m.sigma), parts: m.margin.keys.map((key, j) => ({ key, points: m.margin.beta[j]! * x[j]! / m.margin.sd[j]! })) };
}

/** The displayed score: the average margin and total in whole points, never a tie, favorite kept. */
export function displayScore(margin: number, total: number) {
  const home = Math.max(0, Math.round((total + margin) / 2)), away = Math.max(0, Math.round((total - margin) / 2));
  return home === away ? (margin >= 0 ? { home: home + 1, away } : { home, away: away + 1 }) : { home, away };
}

/** A listed quarterback who is known out is replaced by the teammate who threw most recently. Upcoming week only. */
export function withAvailableQbs(games: readonly GameRow[], qbs: readonly QbGame[], out: V2Inputs["out"], season: number, week: number, named = NAMED_STARTERS): GameRow[] {
  const order = new Map(games.map((g) => [g.gameId, g.season * 100 + g.week]));
  const swap = (id: string | null, team: string) => {
    const gone = new Set((out.get(`${season}|${week}|${team}`) ?? []).map((p) => p.id));
    const coach = named.find((p) => p.season === season && p.week === week && p.team === team);
    if (coach && !gone.has(coach.id)) return coach.id;
    if (!id || !gone.has(id)) return id;
    const next = qbs.filter((q) => q.team === team && !gone.has(q.qb) && Math.floor((order.get(q.gameId) ?? 0) / 100) === season)
      .sort((a, b) => order.get(b.gameId)! - order.get(a.gameId)! || b.dropbacks - a.dropbacks)[0];
    return next?.qb ?? "unknown";
  };
  return games.map((g) => (g.season === season && g.week === week && g.homeScore === null ? { ...g, homeQb: swap(g.homeQb, g.home), awayQb: swap(g.awayQb, g.away) } : g));
}

/** The model's inputs in the groups a reader sees. Points are from the home team's side and sum to the margin. */
export const PART_OF: Record<string, "strength" | "home" | "qb" | "efficiency" | "form" | "rest" | "missing"> = {
  elo: "strength", site: "home", qb: "qb", eff: "efficiency", pass: "efficiency", rush: "efficiency", success: "efficiency", pressure: "efficiency",
  form: "form", rest: "rest", skill: "missing", line: "missing", defense: "missing",
};
export function groupParts(parts: { key: string; points: number }[]) {
  const sum = new Map<(typeof PART_OF)[string], number>();
  for (const p of parts) sum.set(PART_OF[p.key]!, (sum.get(PART_OF[p.key]!) ?? 0) + p.points);
  return [...sum].map(([key, points]) => ({ key, points }));
}
