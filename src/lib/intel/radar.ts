/**
 * Breakout Radar v1: the chance a part-time receiver or running back becomes a regular over his team's next three games.
 *
 * A breakout: over the next three team games (at least two played) he averages 6+ targets (WR, TE) or 12+ carries plus
 * targets (RB), and at least 2 (RB: 4) more than over his last three. Candidates are below that line now and played at
 * least two of the last three games. Inputs are play-by-play usage only (shares, targets per dropback, red zone share,
 * depth among teammates, draft capital), all known after the last game. No injury report, no market data.
 *
 * Method: penalized logistic regression per group on standardized features, calibrated with isotonic regression on
 * leave-one-season-out predictions. The model for season S trains on every completed season before S, so the current
 * season's record is this model's out-of-sample record. Tested in docs/EVAL.md ("Breakout Radar").
 */
import { duck, lit, rows } from "@/lib/history/duck";
import { derivedPath } from "@/lib/history/build";
import { intelPath } from "./derive";

/**
 * radar-v1 was a pre-release run (2026-12-21, local only): its top running back block rested on 11 players, which
 * pushed one call to 51%. Its frozen rows stay as they are and are not part of the record. v1.1 adds MIN_BLOCK.
 */
export const RADAR_VERSION = "radar-v1.1";
/** The fewest past players either end of the calibration curve may rest on. */
const MIN_BLOCK = 50;
export type RadarGroup = "RB" | "REC";
export const RADAR_RULE: Record<RadarGroup, { min: number; jump: number }> = { RB: { min: 12, jump: 4 }, REC: { min: 6, jump: 2 } };
const LAMBDA = 10;
const FIRST_SEASON = 2019;
const FEATURES: Record<RadarGroup, string[]> = {
  RB: ["s1", "s2", "s3", "trend", "last", "base", "tpd", "rzs", "acts", "vac", "rank", "rookie", "early", "undrafted", "wk"],
  REC: ["s1", "s2", "s3", "trend", "last", "base", "tpd", "ays", "rzs", "acts", "vac", "rank", "rookie", "early", "undrafted", "wk", "te"],
};

export type RadarRow = {
  season: number; week: number; gi: number; team: string; game_id: string; id: string; name: string; pos: string; active: boolean;
  ros: string | null; yx: number | null; dn: number | null; tgt: number; car: number; ay: number; rz: number; tt: number | null; tc: number | null; td: number | null; ta: number | null; trz: number | null;
};
export type RadarExample = {
  season: number; week: number; gi: number; team: string; id: string; name: string; pos: string; g: RadarGroup;
  base: number; recent: (number | null)[]; x: Record<string, number>;
  /** 1 broke out, 0 did not, null when the window is open or he played fewer than two of the three games. */
  y: 0 | 1 | null; future: number | null;
  /** open: the upcoming game, nothing played yet. complete: all three team games are final. */
  open: boolean; complete: boolean;
  /** Still on the active roster or a game-day inactive in his last game, not on reserve, released or traded. */
  available: boolean;
};

const mean = (a: readonly number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
const groupOf = (pos: string): RadarGroup => (pos === "RB" ? "RB" : "REC");
const volume = (r: Pick<RadarRow, "tgt" | "car">, g: RadarGroup) => (g === "RB" ? r.tgt + r.car : r.tgt);
const teamVolume = (r: RadarRow, g: RadarGroup) => (g === "RB" ? (r.tt ?? 0) + (r.tc ?? 0) : r.tt ?? 0);
const share = (r: RadarRow, g: RadarGroup) => volume(r, g) / Math.max(1, teamVolume(r, g));

/**
 * Examples for every team game W from the fourth on, using games W-3 to W-1. `open` adds, per team, the game after
 * its last stored one (the upcoming game) with no label.
 */
export function radarExamples(input: readonly RadarRow[], open = false): RadarExample[] {
  const teams = new Map<string, Map<number, RadarRow[]>>();
  for (const r of input) {
    if (r.pos !== "RB" && r.pos !== "WR" && r.pos !== "TE") continue;
    const k = `${r.season}:${r.team}`;
    const byGi = teams.get(k) ?? new Map<number, RadarRow[]>();
    teams.set(k, byGi);
    byGi.set(r.gi, [...(byGi.get(r.gi) ?? []), r]);
  }
  const out: RadarExample[] = [];
  for (const byGi of teams.values()) {
    const last = Math.max(...byGi.keys());
    const players = new Map<string, Map<number, RadarRow>>();
    for (const [gi, list] of byGi) for (const r of list) players.set(r.id, (players.get(r.id) ?? new Map()).set(gi, r));
    for (let W = 4; W <= last + (open ? 1 : 0); W += 1) {
      const prev = [W - 3, W - 2, W - 1];
      const future = [W, W + 1, W + 2].filter((g) => g <= last);
      for (const r0 of byGi.get(W - 1) ?? []) {
        const g = groupOf(r0.pos);
        const hist = players.get(r0.id)!;
        const past = prev.map((gi) => hist.get(gi) ?? null);
        const played = past.filter((r): r is RadarRow => !!r?.active);
        if (played.length < 2) continue;
        const v = played.map((r) => volume(r, g));
        const base = mean(v);
        if (base >= RADAR_RULE[g].min || Math.max(...v) === 0) continue;
        let vacated = 0, rank = 1;
        for (const [id, h] of players) {
          if (id === r0.id) continue;
          const any = h.get(W - 1) ?? h.get(W - 2) ?? h.get(W - 3);
          if (!any || groupOf(any.pos) !== g) continue;
          const theirs = prev.map((gi) => h.get(gi)).filter((r): r is RadarRow => !!r?.active).map((r) => volume(r, g));
          if (h.get(W - 1)?.active && mean(theirs) > base) rank += 1;
          const earlier = [W - 4, W - 3, W - 2, W - 1].map((gi) => h.get(gi)).filter((r): r is RadarRow => !!r?.active);
          if (!h.get(W - 1)?.active && h.get(W - 2)?.active) vacated += mean(earlier.map((r) => volume(r, g)));
        }
        const teamRows = prev.map((gi) => byGi.get(gi)?.[0]).filter((r): r is RadarRow => !!r);
        const teamVol = mean(teamRows.map((r) => teamVolume(r, g)));
        const sh = past.map((r) => (r?.active ? share(r, g) : 0));
        const lastRow = past[2]?.active ? past[2] : null;
        const next = byGi.get(W)?.[0];
        const ahead = future.map((gi) => hist.get(gi)).filter((r): r is RadarRow => !!r?.active);
        const complete = future.length === 3;
        const fm = ahead.length ? mean(ahead.map((r) => volume(r, g))) : null;
        const y = complete && ahead.length >= 2 && fm !== null ? (fm >= RADAR_RULE[g].min && fm - base >= RADAR_RULE[g].jump ? 1 : 0) : null;
        out.push({
          season: r0.season, week: next?.week ?? r0.week + 1, gi: W, team: r0.team, id: r0.id, name: r0.name, pos: r0.pos, g, base,
          recent: past.map((r) => (r?.active ? volume(r, g) : null)), y, future: complete && ahead.length >= 2 ? fm : null, open: W > last, complete, available: !r0.ros || r0.ros === "ACT" || r0.ros === "INA",
          x: {
            s1: sh[0]!, s2: sh[1]!, s3: sh[2]!, trend: sh[2]! - sh[0]!, last: lastRow ? volume(lastRow, g) : 0, base,
            tpd: mean(played.map((r) => r.tgt / Math.max(1, r.td ?? 0))), ays: mean(played.map((r) => r.ay / Math.max(1, Math.abs(r.ta ?? 0)))),
            rzs: mean(played.map((r) => r.rz / Math.max(1, r.trz ?? 0))), acts: played.length, vac: vacated / Math.max(1, teamVol), rank,
            rookie: r0.yx === 0 ? 1 : 0, early: r0.dn && r0.dn <= 64 ? 1 : 0, undrafted: r0.dn ? 0 : 1, wk: W / 17, te: r0.pos === "TE" ? 1 : 0,
          },
        });
      }
    }
  }
  return out;
}

export type Logistic = { keys: string[]; mu: number[]; sd: number[]; w: number[] };
/** L2-penalized logistic regression by Newton's method; the intercept is not penalized. */
export function fitLogistic(train: readonly { x: Record<string, number>; y: number }[], keys: readonly string[], lambda: number): Logistic {
  const X = train.map((e) => keys.map((k) => e.x[k] ?? 0));
  const mu = keys.map((_, j) => mean(X.map((r) => r[j]!)));
  const sd = keys.map((_, j) => Math.sqrt(mean(X.map((r) => (r[j]! - mu[j]!) ** 2))) || 1);
  const Z = X.map((r) => [1, ...r.map((v, j) => (v - mu[j]!) / sd[j]!)]);
  const p = keys.length + 1;
  let w = new Array<number>(p).fill(0);
  for (let it = 0; it < 50; it += 1) {
    const A = Array.from({ length: p }, () => new Array<number>(p + 1).fill(0));
    Z.forEach((z, i) => {
      const pr = 1 / (1 + Math.exp(-z.reduce((a, v, j) => a + v * w[j]!, 0)));
      const d = pr * (1 - pr), r = pr - train[i]!.y;
      for (let a = 0; a < p; a += 1) {
        A[a]![p]! += r * z[a]!;
        for (let b = 0; b < p; b += 1) A[a]![b]! += d * z[a]! * z[b]!;
      }
    });
    for (let a = 1; a < p; a += 1) { A[a]![p]! += lambda * w[a]!; A[a]![a]! += lambda; }
    for (let c = 0; c < p; c += 1) {
      let piv = c;
      for (let r = c + 1; r < p; r += 1) if (Math.abs(A[r]![c]!) > Math.abs(A[piv]![c]!)) piv = r;
      [A[c], A[piv]] = [A[piv]!, A[c]!];
      for (let r = 0; r < p; r += 1) {
        if (r === c) continue;
        const f = A[r]![c]! / A[c]![c]!;
        for (let j = c; j <= p; j += 1) A[r]![j]! -= f * A[c]![j]!;
      }
    }
    const step = A.map((row, i) => row[p]! / row[i]!);
    w = w.map((v, i) => v - step[i]!);
    if (Math.max(...step.map(Math.abs)) < 1e-9) break;
  }
  return { keys: [...keys], mu, sd, w };
}
export const linear = (m: Logistic, x: Record<string, number>) => m.w[0]! + m.keys.reduce((a, k, j) => a + m.w[j + 1]! * ((x[k] ?? 0) - m.mu[j]!) / m.sd[j]!, 0);
export const logisticP = (m: Logistic, x: Record<string, number>) => 1 / (1 + Math.exp(-linear(m, x)));

export type Isotonic = { at: number; rate: number; n: number }[];
/** Pool-adjacent-violators: non-decreasing observed rates, each placed at its block's mean score. */
export function isotonic(points: readonly { p: number; y: number }[]): Isotonic {
  const blocks: { ps: number; s: number; n: number }[] = [];
  for (const q of [...points].sort((a, b) => a.p - b.p)) {
    blocks.push({ ps: q.p, s: q.y, n: 1 });
    while (blocks.length > 1 && blocks.at(-2)!.s / blocks.at(-2)!.n >= blocks.at(-1)!.s / blocks.at(-1)!.n) {
      const b = blocks.pop()!, a = blocks.at(-1)!;
      a.ps += b.ps; a.s += b.s; a.n += b.n;
    }
  }
  // Thin blocks at either end swing with a handful of players; pool them inward. Pooling keeps the curve non-decreasing.
  const pool = (a: { ps: number; s: number; n: number }, b: { ps: number; s: number; n: number }) => ({ ps: a.ps + b.ps, s: a.s + b.s, n: a.n + b.n });
  while (blocks.length > 1 && blocks.at(-1)!.n < MIN_BLOCK) blocks.push(pool(blocks.pop()!, blocks.pop()!));
  while (blocks.length > 1 && blocks[0]!.n < MIN_BLOCK) blocks.unshift(pool(blocks.shift()!, blocks.shift()!));
  return blocks.map((b) => ({ at: b.ps / b.n, rate: b.s / b.n, n: b.n }));
}
/** The calibrated chance: linear between block centers, flat beyond the ends, kept inside 0.5% to 95%. */
export function calibrated(steps: Isotonic, p: number) {
  const clamp = (v: number) => Math.min(0.95, Math.max(0.005, v));
  if (!steps.length) return clamp(p);
  if (p <= steps[0]!.at) return clamp(steps[0]!.rate);
  for (let i = 1; i < steps.length; i += 1) {
    const a = steps[i - 1]!, b = steps[i]!;
    if (p <= b.at) return clamp(a.rate + ((b.rate - a.rate) * (p - a.at)) / Math.max(1e-12, b.at - a.at));
  }
  return clamp(steps.at(-1)!.rate);
}

export type RadarModel = { group: RadarGroup; seasons: number[]; n: number; rate: number; logistic: Logistic; steps: Isotonic };
/** The model a season uses: trained on every completed season before it, calibrated on leave-one-season-out scores. */
export function fitRadar(labeled: readonly RadarExample[], group: RadarGroup, before: number): RadarModel | null {
  const pool = labeled.filter((e) => e.g === group && e.y !== null && e.season < before && e.season >= FIRST_SEASON) as (RadarExample & { y: 0 | 1 })[];
  const seasons = [...new Set(pool.map((e) => e.season))].sort();
  if (seasons.length < 3) return null;
  const points: { p: number; y: number }[] = [];
  for (const s of seasons) {
    const m = fitLogistic(pool.filter((e) => e.season !== s), FEATURES[group], LAMBDA);
    for (const e of pool) if (e.season === s) points.push({ p: logisticP(m, e.x), y: e.y });
  }
  return { group, seasons, n: pool.length, rate: mean(pool.map((e) => e.y)), logistic: fitLogistic(pool, FEATURES[group], LAMBDA), steps: isotonic(points) };
}
export const radarChance = (m: RadarModel, e: Pick<RadarExample, "x">) => calibrated(m.steps, logisticP(m.logistic, e.x));
/** The rule the old radar used: a share rising game over game, then the size of the rise. */
const risingRule = (e: RadarExample) => (e.x.s1! < e.x.s2! && e.x.s2! < e.x.s3! ? 1 : 0) + e.x.trend!;

export type RadarEvaluation = {
  seasons: [number, number]; calls: number; rate: number; brier: number; brierBase: number;
  bands: { lo: number; hi: number; calls: number; chance: number; rate: number }[];
  topTen: { weeks: number; model: number; rising: number };
};
const BANDS: [number, number][] = [[0, 0.05], [0.05, 0.1], [0.1, 0.2], [0.2, 0.3], [0.3, 1]];
/** Each test season scored by the model trained on the seasons before it. */
export function evaluateRadar(examples: readonly RadarExample[], from: number, to: number): RadarEvaluation | null {
  const scored: { e: RadarExample; p: number; base: number }[] = [];
  for (let s = from; s <= to; s += 1) {
    for (const g of ["RB", "REC"] as const) {
      const m = fitRadar(examples, g, s);
      if (!m) continue;
      for (const e of examples) if (e.g === g && e.season === s && e.y !== null) scored.push({ e, p: radarChance(m, e), base: m.rate });
    }
  }
  if (!scored.length) return null;
  const weeks = new Map<string, typeof scored>();
  for (const r of scored) weeks.set(`${r.e.season}:${r.e.week}`, [...(weeks.get(`${r.e.season}:${r.e.week}`) ?? []), r]);
  let model = 0, rising = 0, n = 0, w = 0;
  for (const list of weeks.values()) {
    if (list.length < 10) continue;
    w += 1;
    model += [...list].sort((a, b) => b.p - a.p).slice(0, 10).filter((r) => r.e.y === 1).length;
    rising += [...list].sort((a, b) => risingRule(b.e) - risingRule(a.e)).slice(0, 10).filter((r) => r.e.y === 1).length;
    n += 10;
  }
  const r4 = (v: number) => Math.round(v * 10000) / 10000;
  return {
    seasons: [from, to], calls: scored.length, rate: r4(mean(scored.map((r) => r.e.y!))),
    brier: r4(mean(scored.map((r) => (r.p - r.e.y!) ** 2))), brierBase: r4(mean(scored.map((r) => (r.base - r.e.y!) ** 2))),
    bands: BANDS.map(([lo, hi]) => {
      const s = scored.filter((r) => r.p >= lo && r.p < hi);
      return { lo, hi, calls: s.length, chance: r4(mean(s.map((r) => r.p))), rate: r4(mean(s.map((r) => r.e.y!))) };
    }).filter((b) => b.calls > 0),
    topTen: { weeks: w, model: n ? r4(model / n) : 0, rising: n ? r4(rising / n) : 0 },
  };
}

export type RadarCall = {
  id: string; name: string; pos: string; team: string; opponent: string; home: boolean; gameId: string; week: number; kickoff: number;
  group: RadarGroup; chance: number; base: number; recent: (number | null)[]; why: { key: string; value: number }[];
};
export type RadarWeek = {
  version: string; rule: typeof RADAR_RULE; season: number; trainedOn: Record<RadarGroup, { seasons: [number, number]; n: number; rate: number }>;
  calls: RadarCall[]; evaluation: RadarEvaluation | null;
  /** Settled calls frozen before kickoff: how many, how many broke out, and the average chance they were given. */
  live?: { settled: number; hits: number; chance: number };
  /** Why there are no calls, when there are none. */
  empty: "season-end" | "no-games" | null;
};

/** The week's radar: the current season's model, its calls for each team's next game, and its out-of-time record. */
export function buildRadar(rows: readonly RadarRow[], schedule: readonly RadarGame[], season: number) {
  const examples = radarExamples(rows, true);
  const models = { RB: fitRadar(examples, "RB", season), REC: fitRadar(examples, "REC", season) };
  if (!models.RB || !models.REC) return null;
  const games = new Map(schedule.map((g) => [g.team, g]));
  const calls: RadarCall[] = [];
  for (const e of examples) {
    const g = games.get(e.team);
    if (!e.open || e.season !== season || !g || g.left < 3 || !e.available) continue;
    const m = models[e.g]!;
    calls.push({
      id: e.id, name: e.name, pos: e.pos, team: e.team, opponent: g.opponent, home: g.home, gameId: g.gameId, week: g.week, kickoff: g.kickoff,
      group: e.g, chance: Math.round(radarChance(m, e) * 1000) / 1000, base: Math.round(e.base * 10) / 10, recent: e.recent, why: radarWhy(m, e.x),
    });
  }
  calls.sort((a, b) => b.chance - a.chance || a.name.localeCompare(b.name));
  const labeledNow = examples.some((e) => e.season === season && e.y !== null);
  const span = (m: RadarModel) => ({ seasons: [m.seasons[0]!, m.seasons.at(-1)!] as [number, number], n: m.n, rate: Math.round(m.rate * 10000) / 10000 });
  const week: RadarWeek = {
    version: RADAR_VERSION, rule: RADAR_RULE, season, trainedOn: { RB: span(models.RB), REC: span(models.REC) }, calls,
    evaluation: evaluateRadar(examples, season - 2, labeledNow ? season : season - 1),
    empty: calls.length ? null : schedule.length && schedule.every((g) => g.left < 3) ? "season-end" : schedule.length ? null : "no-games",
  };
  return { week, examples, models };
}

/** The two inputs that lift this player's chance most above a typical candidate's. */
export function radarWhy(m: RadarModel, x: Record<string, number>) {
  const l = m.logistic;
  return l.keys
    .map((k, j) => ({ key: k, value: x[k] ?? 0, lift: l.w[j + 1]! * ((x[k] ?? 0) - l.mu[j]!) / l.sd[j]! }))
    .filter((c) => c.lift > 0.1 && !["wk", "acts", "s1", "s2", "trend", "undrafted", "vac"].includes(c.key))
    .sort((a, b) => b.lift - a.lift)
    .slice(0, 2)
    .map(({ key, value }) => ({ key, value: Math.round(value * 1000) / 1000 }));
}

export type RadarGame = { team: string; opponent: string; home: boolean; gameId: string; week: number; kickoff: number; left: number };
/** Each team's next regular-season game that is not final, with the number of regular-season games left including it. */
export async function loadRadarSchedule(dir: string, season: number): Promise<RadarGame[]> {
  const db = await duck();
  try {
    const list = await rows<{ team: string; opponent: string; home: number; game_id: string; week: number; kickoff: string; left: string }>(db, `
      SELECT team, opponent, home, game_id, week, kickoff_ms::VARCHAR kickoff, count(*) OVER (PARTITION BY team)::VARCHAR "left",
        row_number() OVER (PARTITION BY team ORDER BY kickoff_ms) k
      FROM read_parquet(${lit(derivedPath(dir, "team_games"))})
      WHERE season = ${season} AND NOT coalesce(final, false) AND week <= CASE WHEN season >= 2021 THEN 18 ELSE 17 END
      QUALIFY k = 1 ORDER BY team`);
    return list.map((g) => ({ team: g.team, opponent: g.opponent, home: g.home === 1, gameId: g.game_id, week: g.week, kickoff: Number(g.kickoff), left: Number(g.left) }));
  } finally {
    db.closeSync();
  }
}

/** Player games 2019 on, regular season, final, with usage and team totals from play-by-play. The full order matters: the fit adds in row order, so an unordered read gave slightly different numbers after each rebuild. */
export async function loadRadarRows(dir: string): Promise<RadarRow[]> {
  const usage = lit(intelPath(dir, "usage")), games = lit(derivedPath(dir, "player_games"));
  const db = await duck();
  try {
    return await rows<RadarRow>(db, `
      WITH tg AS (SELECT game_id, team, max(team_targets) tt, max(team_designed_runs) tc, max(team_dropbacks) td, max(team_air_yards) ta, max(team_rz_targets) + max(team_rz_carries) trz
        FROM read_parquet(${usage}) GROUP BY ALL),
      g AS (SELECT DISTINCT season, week, game_id, team, kickoff_ms FROM read_parquet(${games})
        WHERE season >= ${FIRST_SEASON} AND final AND week <= CASE WHEN season >= 2021 THEN 18 ELSE 17 END),
      s AS (SELECT *, row_number() OVER (PARTITION BY season, team ORDER BY kickoff_ms)::INTEGER gi FROM g)
      SELECT s.season, s.week, s.gi, s.team, s.game_id, p.gsis_id id, p.name, p.position pos, coalesce(p.active, false) active, p.roster_status ros, p.years_exp yx, p.draft_number dn,
        coalesce(u.targets, 0) tgt, coalesce(u.carries, 0) car, coalesce(u.air_yards, 0) ay, coalesce(u.rz_targets, 0) + coalesce(u.rz_carries, 0) rz, t.tt, t.tc, t.td, t.ta, t.trz
      FROM s JOIN read_parquet(${games}) p ON p.game_id = s.game_id AND p.team = s.team
      LEFT JOIN read_parquet(${usage}) u ON u.game_id = p.game_id AND u.gsis_id = p.gsis_id
      LEFT JOIN tg t ON t.game_id = s.game_id AND t.team = s.team
      WHERE p.position IN ('RB', 'WR', 'TE') ORDER BY s.season, s.team, s.gi, p.gsis_id`);
  } finally {
    db.closeSync();
  }
}
