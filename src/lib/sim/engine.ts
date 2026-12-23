/**
 * Plays an NFL game one snap at a time. Pure and seeded: the same seed gives the same game in the job and in the
 * browser. League behavior comes from league.json (scripts/sim-tables.ts); team and player shifts come from a SimPack.
 */
import table from "./league.json";
import type { Depth, Kind, Lane, League, Play, Quantiles, Side, SimPack, SimTeam, State } from "./types";

export const LEAGUE = table as unknown as League;
const L = LEAGUE, LANES: Lane[] = ["left", "middle", "right"];
export type Rng = () => number;

export function rng(seed: number): Rng {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const shift = (p: number, by: number) => { if (p <= 0 || p >= 1) return p; const o = (p / (1 - p)) * Math.exp(by); return o / (1 + o); };
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Value of a yardage curve at u. A positive tilt moves the whole curve up without changing its floor or ceiling. */
export function curve(q: Quantiles, u: number, tilt = 0): number {
  const x = tilt ? Math.pow(u, Math.exp(-tilt)) : u;
  if (x < 0.99) { const i = Math.floor(x * 100), f = x * 100 - i; return Math.round(q[i]! + (q[i + 1]! - q[i]!) * f); }
  const [lo, hi, a, b] = x < 0.995 ? [0.99, 0.995, 99, 100] : x < 0.998 ? [0.995, 0.998, 100, 101] : [0.998, 1, 101, 102];
  return Math.round(q[a]! + ((q[b]! - q[a]!) * (x - lo)) / (hi - lo));
}
function pick(cum: number[], u: number): number { const t = u * cum[cum.length - 1]!; for (let i = 0; i < cum.length; i++) if (t < cum[i]!) return i; return cum.length - 1; }
const cumulate = (w: number[]) => { let s = 0; return w.map((v) => (s += Math.max(0, v))); };

type Prepared = { team: SimTeam; byDepth: number[][]; red: number[][]; run: number[]; goal: number[]; line: number[]; field: number[]; rush: number[]; ball: number[]; edge: number };
/** A game plan for one simulated game: a lean toward the pass on the log-odds scale. */
export type Ctx = { sides: [Prepared, Prepared]; pack: SimPack; plan: [number, number] };

export function prepare(pack: SimPack, edge: [number, number] = pack.edge): Ctx {
  const one = (s: Side): Prepared => {
    const t = pack.teams[s];
    const alive = (w: number[]) => (w.some((v) => v > 0) ? cumulate(w) : cumulate(w.map(() => 1)));
    return { team: t, edge: edge[s],
      byDepth: [0, 1, 2, 3].map((d) => alive(t.targets.map((p) => p.w[d]!))),
      red: [0, 1, 2, 3].map((d) => alive(t.targets.map((p) => p.w[d]! + p.rz))),
      run: alive(t.runners.map((p) => p.w)), goal: alive(t.runners.map((p) => p.goal)),
      line: alive(t.defenders.map((p) => p.line)), field: alive(t.defenders.map((p) => p.field)), rush: alive(t.defenders.map((p) => p.rush)), ball: alive(t.defenders.map((p) => p.ball)) };
  };
  return { sides: [one(0), one(1)], pack, plan: [0, 0] };
}

/**
 * How much a team's plan differs from game to game, beyond luck (docs/SIM_PROTOCOL.md): its run and pass split, who is
 * thrown to and who carries. Completions and yards a carry do not carry over inside a game, so they get no such swing.
 */
export const PLAN = { pass: 0.1, target: 0.13, carry: 0.45 };
/** The matchup as it plays out on one day. The seed that picks the plays also picks the plan. */
export function onDay(ctx: Ctx, seed: number): Ctx {
  const r = rng(seed ^ 0x2f6e2b1), bell = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  const side = (s: Side): Prepared => {
    const p = ctx.sides[s], t = p.team, by = t.targets.map(() => Math.exp(PLAN.target * bell())), carry = t.runners.map((x) => (x.pos === "QB" ? 1 : Math.exp(PLAN.carry * bell())));
    const again = (cum: number[], f: number[]) => cumulate(cum.map((v, i) => (v - (cum[i - 1] ?? 0)) * f[i]!));
    return { ...p, byDepth: p.byDepth.map((c) => again(c, by)), red: p.red.map((c) => again(c, by)), run: again(p.run, carry), goal: again(p.goal, carry) };
  };
  return { ...ctx, plan: [PLAN.pass * bell(), PLAN.pass * bell()], sides: [side(0), side(1)] };
}

export function kickoffState(seed: number): State {
  const opening = (rng(seed ^ 0x5bd1e995)() < 0.5 ? 0 : 1) as Side;
  return { q: 1, clock: 900, score: [0, 0], pos: (1 - opening) as Side, down: 1, dist: 10, yl: 65, phase: "kickoff", opening, had: [false, false] };
}
export const other = (s: Side) => (1 - s) as Side;
const copy = (s: State): State => ({ ...s, score: [s.score[0], s.score[1]], had: [s.had[0], s.had[1]] });
/** Seconds left in regulation, or in overtime. */
export const left = (s: State) => (s.q <= 4 ? (4 - s.q) * 900 + s.clock : s.clock);

const zoneOf = (yl: number) => (yl > 20 ? 0 : yl > 10 ? 1 : 2);
const distOf = (d: number) => (d <= 2 ? 0 : d <= 6 ? 1 : d <= 10 ? 2 : 3);
const endOf = (yl: number) => (yl <= 2 ? 0 : yl <= 5 ? 1 : yl <= 10 ? 2 : yl <= 20 ? 3 : 4);
const mood = (s: State, m: number) => (s.q >= 4 && s.clock < 360 && m > 0 ? 1 : s.q >= 4 && ((s.clock < 480 && m < 0) || (s.clock < 120 && m === 0)) ? 2 : s.q === 2 && s.clock < 120 ? 3 : 0);
/** Which row and column of the score table a snap falls in. */
export const spellOf = (q: number) => (q <= 2 ? 0 : q === 3 ? 1 : 2);
export const leadOf = (d: number) => (d <= -17 ? 0 : d <= -9 ? 1 : d <= -1 ? 2 : d === 0 ? 3 : d <= 8 ? 4 : d <= 16 ? 5 : 6);
export const fgChance = (yl: number) => 1 / (1 + Math.exp(-L.fg.a - L.fg.b * (yl + 18)));

/** Moves the clock, then ends quarters, halves and the game. */
function tick(n: State, seconds: number) {
  n.clock = Math.max(0, n.clock - seconds);
  settle(n);
}
function settle(n: State) {
  if (n.q >= 5) {
    const d = n.score[n.pos] - n.score[other(n.pos)];
    if (n.had[0] && n.had[1] && d !== 0 && (n.phase !== "try" || d > 0)) { n.phase = "over"; return; }
  }
  if (n.clock > 0 || n.phase === "try") return;
  if (n.q === 1 || n.q === 3) { n.q++; n.clock = 900; return; }
  if (n.q === 2) { n.q = 3; n.clock = 900; n.phase = "kickoff"; n.pos = n.opening; n.down = 1; n.dist = 10; n.yl = 65; return; }
  if (n.q === 4 && n.score[0] === n.score[1]) { n.q = 5; n.clock = 600; n.phase = "kickoff"; n.pos = n.opening; n.down = 1; n.dist = 10; n.yl = 65; return; }
  n.phase = "over";
}
function give(n: State, to: Side, yl: number) { n.pos = to; n.yl = clamp(Math.round(yl), 1, 99); n.down = 1; n.dist = Math.min(10, n.yl); n.phase = "play"; }
function touchdown(n: State, side: Side) { n.score[side] += 6; n.phase = "try"; n.pos = side; }
function kickNext(n: State, kicker: Side) { n.phase = "kickoff"; n.pos = kicker; n.down = 1; n.dist = 10; n.yl = 65; }

/** Go, kick and punt shares on an ordinary fourth down. */
export const fourthRow = (s: State) => L.fourth[s.dist <= 1 ? 0 : s.dist === 2 ? 1 : s.dist <= 4 ? 2 : s.dist <= 7 ? 3 : 4]![Math.min(9, Math.floor((s.yl - 1) / 10))]!;
/** Chance of a dropback here: the league's rate for this down, distance, score and clock, then the team's lean. Late with a lead or behind, teams do what the situation asks, so the lean stops there. */
export function passChance(ctx: Ctx, s: State) {
  const lead = s.score[s.pos] - s.score[other(s.pos)], md = mood(s, lead), table = L.drop[md]![s.down - 1]![distOf(s.dist)]!;
  const league = md || s.q > 4 ? table : shift(table, L.script[spellOf(s.q)]![leadOf(lead)]!);
  return { league, team: md === 1 || md === 2 ? league : shift(league, ctx.sides[s.pos].team.offense.pass + ctx.plan[s.pos]), mood: md };
}
/** Relative weight of each throw depth here, before throws into the end zone are set aside. */
export const depthWeights = (ctx: Ctx, s: State) => L.depth[zoneOf(s.yl)]![distOf(s.dist)]!.map((v, i) => v * Math.exp(ctx.sides[s.pos].team.offense.depth[i]! + ctx.sides[other(s.pos)].team.defense.depth[i]!));
export const endShare = (yl: number) => (yl <= 40 ? L.end[endOf(yl)]!.share : 0);
/** League catch rate for a throw this deep from this spot. */
export const catchBase = (yl: number, air: number, d: Depth) => (air >= yl && yl <= 40 ? L.end[endOf(yl)]!.complete : L.complete[d]![d === 3 ? 0 : zoneOf(yl)]!);
export const runBucket = (yl: number, dist: number) => (yl <= 2 ? 5 : yl <= 5 ? 4 : yl <= 10 ? 3 : yl <= 20 ? 2 : dist <= 2 ? 1 : 0);

/** What the offense does here. */
export function decide(s: State, r: Rng): "run" | "pass" | "punt" | "fg" | "kneel" | "heave" {
  const m = s.score[s.pos] - s.score[other(s.pos)], end = s.q === 2 || s.q >= 4;
  if (s.q >= 4 && m > 0 && s.clock <= (4 - s.down) * 40 + 5 && s.down < 4) return "kneel";
  if (s.q === 2 && s.clock < 25 && s.yl > 65) return "kneel";
  if (end && s.clock <= 9 && (s.q === 2 || (m <= 0 && m >= -3)) && s.yl <= 42) return "fg";
  if (end && s.clock <= 8 && s.yl > 30 && (s.q === 2 || m < 0)) return "heave";
  if (s.down === 4) {
    const late = s.q === 4 && m < 0, row = fourthRow(s);
    if ((late && s.clock < 240) || (s.q >= 5 && m < 0)) return m >= -3 && s.yl <= 38 && (s.dist > 1 || s.clock < 60) ? "fg" : "pass";
    if (late && m < -8 && s.yl <= 55 && s.dist <= 6) return "pass";
    if (s.q >= 5 && m === 0 && s.yl <= 38) return "fg";
    const u = r();
    if (u >= row[0]) return s.yl <= 43 && (u < row[0] + row[1] || s.yl <= 32) ? "fg" : "punt";
  }
  return "pass";
}

export function step(ctx: Ctx, before: State, r: Rng): Play {
  const n = copy(before), off = before.pos, def = other(off), O = ctx.sides[off], D = ctx.sides[def];
  const p: Play = { before, after: n, kind: "run", off, gain: 0, seconds: 0, points: 0 };
  const done = (seconds: number) => {
    p.seconds = Math.min(seconds, before.clock);
    if (n.q >= 5 && before.phase === "play" && (n.pos !== off || n.phase !== "play")) n.had[off] = true;
    if (p.td !== undefined && p.td !== off) n.had = [true, true];
    if (p.safety) n.had = [true, true];
    p.points = n.score[0] + n.score[1] - before.score[0] - before.score[1];
    if (p.points) p.scorer = n.score[0] > before.score[0] ? 0 : 1;
    tick(n, p.seconds);
    return p;
  };
  const dead = () => curve(L.clock[0]![1]!, r());

  if (before.phase === "kickoff") {
    p.kind = "kickoff";
    const m = before.score[off] - before.score[def];
    if (before.q === 4 && m < 0 && (before.clock < 120 || (before.clock < 270 && m < -8))) {
      p.result = "onside"; const got = r() < L.onside; p.spot = 48;
      give(n, got ? off : def, got ? 52 : 48); p.gain = got ? 1 : 0; return done(4);
    }
    if (r() < L.kickReturn) { p.result = "return"; p.td = def; p.spot = 0; touchdown(n, def); return done(13); }
    const at = curve(L.kickoff, r()); p.spot = at; give(n, def, at);
    if (before.q >= 5) n.had[off] = n.had[off] || false;
    return done(at === 65 ? 0 : 5);
  }
  if (before.phase === "try") {
    const m = before.score[off] - before.score[def], late = before.q >= 4;
    const two = late && (m === -2 || m === -5 || m === 1 || m === 5 || m === -10 || (m === -8 && r() < 0.5));
    p.kind = two ? "two" : "xp";
    const good = r() < (two ? shift(L.two, O.edge * 0.25) : L.xp);
    p.result = good ? "good" : "miss"; if (good) n.score[off] += two ? 2 : 1;
    if (two) { if (r() < 0.6) { p.qb = 0; p.target = pick(O.red[1]!, r()); } else p.runner = pick(O.goal, r()); }
    kickNext(n, off); return done(0);
  }

  const m = before.score[off] - before.score[def], md = mood(before, m), act = decide(before, r);
  const tempo = md === 1 ? 1 : (md === 2 && (before.clock < 240 || m < -8)) || md === 3 ? 2 : 0;
  // Late in a half an offense that needs points stops the clock with a timeout, a spike or the sideline. Without this, drives die in field goal range.
  const saves = tempo === 2 && before.clock < 75 && before.yl <= 75;
  const running = () => saves && r() < 0.8 ? 6 + Math.floor(r() * 5) : Math.max(4, Math.round(curve(L.clock[tempo]![0]!, r()) * (tempo === 0 ? 1.05 + O.team.offense.pace : 1.05)));

  if (act === "kneel") { p.kind = "kneel"; p.gain = -1; n.yl = Math.min(99, before.yl + 1); n.dist++; n.down++; return done(40); }
  if (act === "punt") {
    p.kind = "punt";
    if (r() < L.puntReturn) { p.td = def; p.result = "return"; p.spot = 60; touchdown(n, def); return done(12); }
    const b = before.yl >= 70 ? 0 : before.yl >= 55 ? 1 : 2, mid = [78, 62, 47][b]!;
    const to = clamp(curve(L.punt[b]!, r()) - (before.yl - mid) * (b === 2 ? 0.4 : 1), 35, 99); p.spot = Math.round(to); give(n, def, to); return done(dead() + 4);
  }
  if (act === "fg") {
    p.kind = "fg"; p.kick = before.yl + 18; const good = r() < fgChance(before.yl); p.result = good ? "good" : "miss";
    if (good) { n.score[off] += 3; kickNext(n, off); } else give(n, def, Math.min(80, 100 - before.yl - 7)); return done(4);
  }

  if (act !== "heave" && r() < L.penalty.rate) {
    let u = r(), o = L.penalty.outcomes[0]!; for (const x of L.penalty.outcomes) { o = x; if ((u -= x.w) < 0) break; }
    p.kind = "penalty"; const y = o.yards > 0 ? Math.min(o.yards, Math.max(1, Math.floor(before.yl / 2))) : -Math.min(-o.yards, Math.floor((100 - before.yl) / 2));
    p.gain = y; n.yl = clamp(before.yl - y, 1, 99);
    if (o.auto || y >= before.dist) { n.down = 1; n.dist = Math.min(10, n.yl); p.first = true; } else n.dist = Math.max(1, before.dist - y);
    return done(8);
  }

  const finish = (gain: number, seconds: number, lost: number) => {
    p.gain = Math.min(gain, before.yl); const at = before.yl - p.gain;
    if (r() < lost && at > 0) {
      p.fumble = true; p.first = false;
      if (r() < L.fumbleSix) { p.td = def; touchdown(n, def); } else give(n, def, 100 - Math.min(99, at));
      return done(8);
    }
    if (at <= 0) { p.td = off; touchdown(n, off); return done(Math.min(9, 4 + Math.round(p.gain / 14))); }
    if (at >= 100) { p.safety = true; p.gain = before.yl - 100; n.score[def] += 2; kickNext(n, off); return done(5); }
    n.yl = at;
    if (p.gain >= before.dist) { n.down = 1; n.dist = Math.min(10, at); p.first = true; } else { n.down = before.down + 1; n.dist = before.dist - p.gain; }
    if (n.down > 4) { give(n, def, 100 - at); return done(5); }
    return done(seconds);
  };
  const tackler = (gain: number) => (p.def = pick(gain <= 4 ? D.line : D.field, r()));

  const pass = act === "heave" || r() < passChance(ctx, before).team;
  if (!pass) {
    p.kind = "run"; p.runner = pick(before.yl <= 5 ? O.goal : O.run, r()); p.lane = LANES[pick(cumulate(L.runLane), r())]!;
    const b = runBucket(before.yl, before.dist);
    const gain = curve(L.run[b]!, r(), O.team.offense.run + D.team.defense.run + O.team.runners[p.runner]!.tilt + O.edge * 0.16);
    if (gain < before.yl) tackler(gain);
    return finish(gain, running(), L.fumble.run);
  }

  p.qb = 0; const qb = O.team.qb, cover = D.team.defense;
  if (act !== "heave") {
    const sack = shift(L.sack, qb.sack + cover.sack - O.edge * 0.3), u = r();
    if (u < sack) { p.kind = "sack"; p.def = pick(D.rush, r()); return finish(Math.min(-1, curve(L.sackYards, r())), running(), L.fumble.sack); }
    if (u < sack + shift(L.scramble, qb.scramble)) { p.kind = "scramble"; p.lane = r() < 0.5 ? "left" : "right"; const g = curve(L.scrambleYards, r()); if (g < before.yl) tackler(g); return finish(g, running(), L.fumble.run); }
  }
  p.kind = "pass";
  const e = endOf(before.yl), end = before.yl <= 40 && act !== "heave" && r() < endShare(before.yl);
  let d: Depth;
  if (act === "heave") d = 3; else d = pick(cumulate(depthWeights(ctx, before)), r()) as Depth;
  const far = r(); let air = 0;
  if (end) { air = before.yl + Math.floor(r() * 8); d = air >= 20 ? 3 : air >= 10 ? 2 : 1; }
  p.target = pick((before.yl <= 20 ? O.red : O.byDepth)[d]!, r());
  if (!end) { air = curve(L.air[d]!, far, d === 3 ? O.team.targets[p.target]!.deep : 0); if (air >= before.yl) air = Math.max(d ? 1 : -3, before.yl - 1 - Math.floor(r() * 3)); }
  if (act === "heave") air = Math.min(before.yl + 3, 45 + Math.floor(r() * 12));
  p.depth = d; p.air = air;
  const lane = pick(cumulate(L.lane[d]!), r()); p.lane = LANES[lane]!;
  const t = O.team.targets[p.target]!;
  const base = catchBase(before.yl, air, d);
  const int = (act === "heave" ? 0.2 : (air >= before.yl && before.yl <= 40 ? L.end[e]!.int : L.intercept[d]!)) * Math.exp(qb.int + cover.int - O.edge * 0.3);
  const u = r();
  if (u < int) {
    p.result = "int"; p.def = pick(D.ball, r()); const at = before.yl - air;
    if (r() < L.pickSix) { p.td = def; touchdown(n, def); return done(9); }
    const back = Math.max(0, curve(L.intReturn, r())); p.spot = back;
    give(n, def, at <= 0 ? 80 : Math.max(1, 100 - at - back)); return done(8);
  }
  if (u < int + (act === "heave" ? 0.08 : shift(base, qb.complete + t.complete + cover.complete + O.edge * 0.28))) {
    p.result = "complete";
    const extra = air >= before.yl ? 0 : curve(L.yac[d]![before.yl > 20 ? 0 : 1]!, r(), t.yac + cover.yac + O.edge * 0.14), gain = air + extra;
    if (gain < before.yl) tackler(gain);
    return finish(gain, running(), L.fumble.catch);
  }
  p.result = "incomplete"; if (r() < 0.32) p.def = pick(D.ball, r());
  n.down = before.down + 1; if (n.down > 4) give(n, def, 100 - before.yl);
  return done(dead());
}

export const LIMIT = 420;
/** Plays from a state to the final whistle. */
export function playOut(ctx: Ctx, from: State, seed: number): Play[] {
  const r = rng(seed), out: Play[] = []; let s = from;
  while (s.phase !== "over" && out.length < LIMIT) { const p = step(ctx, s, r); out.push(p); s = p.after; }
  return out;
}
export const fullGame = (ctx: Ctx, seed: number) => playOut(onDay(ctx, seed), kickoffState(seed), seed);
export type { Kind };
