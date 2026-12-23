/**
 * Model v3 (docs/INDEPENDENT_PROTOCOL.md, protocol v3). Two steps on top of the v2.4 pieces:
 *   C7  the room   a player's share, from his own recent shares and everyone else available at his team
 *   C8  the team   carries, touchdowns per throw, yards per carry, catch rate and yards per catch,
 *                  from schedule-adjusted team strength, expected margin and target depth
 * Pure functions over facts known before kickoff. Fitting lives in v3-fit.ts.
 */
import { effortWeek } from "@/lib/nfl/playoffs";
import { P, type Snapshot } from "@/lib/independent/features";
import { posOf, type Pos } from "@/lib/independent/forecast";
import type { Counting, TeamGame } from "@/lib/independent/types";
import { knownOut, type Ctx } from "./context";
import type { Adjusted, QbRole } from "./model";

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const logit = (p: number) => Math.log(p / (1 - p));
const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));
const lin = (x: readonly number[], w: readonly number[]) => x.reduce((a, v, i) => a + v * w[i]!, 0);
const logShare = (p: number) => logit(clamp(p, 0.003, 0.95));

// ---------------------------------------------------------------- schedule-adjusted team strength

const RATES = {
  yardsPerCatch: ["receivingYards", "receptions"], passTd: ["passingTds", "attempts"],
  yardsPerCarry: ["rushingYards", "carries"], carries: ["carries", null],
} as const satisfies Record<string, readonly [Counting, Counting | null]>;
export type RateKey = keyof typeof RATES;
/** Each team's effect on a rate, as a share above or below the league, after removing its opponents' effects. */
export type TeamStrength = Record<RateKey, { offense: Record<string, number>; defense: Record<string, number> }>;

const HALF_LIFE = 10, SEASON_CARRY = 0.5, RIDGE = 6, TD_RIDGE = 15, HOME_RIDGE = 20;

function solve(A: number[][], b: number[]) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]!]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[p]![c]!)) p = r;
    [M[c], M[p]] = [M[p]!, M[c]!];
    for (let r = c + 1; r < n; r++) {
      const f = M[r]![c]! / M[c]![c]!;
      if (f) for (let k = c; k <= n; k++) M[r]![k]! -= f * M[c]![k]!;
    }
  }
  const w = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = M[i]![n]!;
    for (let k = i + 1; k < n; k++) s -= M[i]![k]! * w[k]!;
    w[i] = s / M[i]![i]!;
  }
  return w;
}

/** Offense and defense strengths from games before (season, week), solved together so a schedule cannot flatter a team. */
export function teamStrength(teams: readonly TeamGame[], season: number, week: number): TeamStrength {
  const past = teams.filter((t) => t.final && t.stats && t.season >= season - 2 && (t.season < season || (t.season === season && t.week < week)));
  const names = [...new Set(past.map((t) => t.team))].sort(), at = new Map(names.map((t, i) => [t, i])), n = names.length;
  const decay = 0.5 ** (1 / HALF_LIFE);
  return Object.fromEntries((Object.entries(RATES) as [RateKey, readonly [Counting, Counting | null]][]).map(([key, [num, den]]) => {
    const size = 2 * n + 1, A = Array.from({ length: size }, () => new Array<number>(size).fill(0)), y = new Array<number>(size).fill(0);
    const count = (t: TeamGame) => (den ? t.stats![den] : 1);
    const total = past.reduce((s, t) => s + count(t), 0), league = past.reduce((s, t) => s + t.stats![num], 0) / total, typical = total / past.length;
    for (const t of past) {
      const age = week - t.week + 18 * (season - t.season);
      const weight = decay ** age * SEASON_CARRY ** (season - t.season) * (count(t) / typical);
      if (weight < 1e-4 || !at.has(t.opponent)) continue;
      const gap = (den && !t.stats![den] ? league : t.stats![num] / count(t)) / league - 1;
      const cells = [[at.get(t.team)!, 1], [n + at.get(t.opponent)!, 1], [2 * n, t.home ? 0.5 : -0.5]] as const;
      for (const [p, a] of cells) { y[p]! += weight * a * gap; for (const [q, b] of cells) A[p]![q]! += weight * a * b; }
    }
    for (let i = 0; i < 2 * n; i++) A[i]![i]! += key === "passTd" ? TD_RIDGE : RIDGE;
    A[2 * n]![2 * n]! += HOME_RIDGE;
    const w = n ? solve(A, y) : [];
    return [key, { offense: Object.fromEntries(names.map((t, i) => [t, w[i]!])), defense: Object.fromEntries(names.map((t, i) => [t, w[n + i]!])) }];
  })) as TeamStrength;
}

const strength = (t: TeamStrength, key: RateKey, side: "offense" | "defense", team: string) => Math.log(clamp(1 + (t[key][side][team] ?? 0), key === "carries" ? 0.4 : 0.5, key === "carries" ? 2 : 1.8));

// ---------------------------------------------------------------- the room

export type Mate = { id: string; pos: Pos | null; available: boolean; questionable: boolean; weeksSinceActive: number; targets: number; carries: number };

const roomKey = (s: Snapshot) => `${s.row.gameId}|${s.row.team}`;
/** Everyone on each team's roster with a recent role. A game-day inactive still counts as available unless the report ruled him out. */
export function rooms(snaps: readonly Snapshot[]): Map<string, Mate[]> {
  const out = new Map<string, Mate[]>();
  const rate = (s: Snapshot, a: number, b: number) => { const d = s.playerSum(b, 1); return d > 0 ? s.playerSum(a, 1) / d : 0; };
  for (const s of snaps) {
    if (!s.row.active && s.row.rosterStatus !== "ACT" && s.row.rosterStatus !== "INA") continue;
    const m: Mate = {
      id: s.row.id, pos: posOf(s.row.position), available: !knownOut(s.row.reportStatus, s.row.rosterStatus), questionable: s.row.reportStatus === "Questionable",
      weeksSinceActive: s.weeksSinceActive ?? 99, targets: rate(s, P.targets, P.teamTargets), carries: rate(s, P.carries, P.teamCarries),
    };
    if (m.targets <= 0.005 && m.carries <= 0.005) continue;
    (out.get(roomKey(s)) ?? out.set(roomKey(s), []).get(roomKey(s))!).push(m);
  }
  return out;
}

export type V3Input = { s: Snapshot; pos: Pos; ctx: Ctx | undefined; mates: readonly Mate[]; teams: TeamStrength };
export const inputFor = (s: Snapshot, pos: Pos, ctx: Ctx | undefined, all: Map<string, Mate[]>, teams: TeamStrength): V3Input =>
  ({ s, pos, ctx, mates: (all.get(roomKey(s)) ?? []).filter((m) => m.id !== s.row.id), teams });

export type ShareStat = "targets" | "carries";
const SHARE_FIELDS: Record<ShareStat, [number, number]> = { targets: [P.targets, P.teamTargets], carries: [P.carries, P.teamCarries] };

/** Decayed share pulled toward the position's average by k team plays. */
function share(i: V3Input, stat: ShareStat, decay: number, k: number, prior: number) {
  const [a, b] = SHARE_FIELDS[stat];
  return (i.s.playerSum(a, decay) + k * prior) / (i.s.playerSum(b, decay) + k);
}

/** The feature row behind a share. Its order is fixed: the fitted weights depend on it. */
export function shareRow(i: V3Input, stat: ShareStat, prior: number): number[] {
  const { s, pos } = i, [a, b] = SHARE_FIELDS[stat];
  const now = share(i, stat, 1, 6, prior), l = logShare(now);
  const last = s.lastGames.at(-1);
  const lastGame = ((last?.[a] ?? 0) + 12 * prior) / ((last?.[b] ?? 0) + 12);
  const same = i.ctx?.avail?.sameTeam ? 1 : 0, vacated = i.ctx?.avail?.vacated[stat] ?? 0;
  const here = i.mates.filter((m) => m.available), group = here.filter((m) => m.pos === pos);
  // A questionable or long-absent teammate counts for part of his usual share.
  const load = (list: Mate[]) => now + list.reduce((t, m) => t + m[stat] * (m.questionable ? 0.75 : 1) * (m.weeksSinceActive > 8 ? 0.5 : 1), 0);
  const team = load(here), unit = load(group), rank = 1 + group.filter((m) => m[stat] > now).length;
  const questionable = s.row.reportStatus === "Questionable" ? 1 : 0, practice = s.row.practiceStatus ?? "", away = s.weeksSinceActive ?? 0, week = effortWeek(s.row.week);
  return [
    1, l,
    logShare(lastGame) - l, logShare(share(i, stat, 0, 6, prior)) - l, logShare(share(i, stat, 7, 10, prior)) - l, logShare(share(i, stat, 9, 10, prior)) - l,
    l ** 2, l ** 3 / 10,
    same, logShare(now / (1 - Math.min(0.9, vacated))) - l, vacated,
    Math.log(clamp(team, 0.3, 2)), Math.log(clamp(unit, 0.03, 2)), Math.log(clamp(now / unit, 0.02, 1)), rank === 1 ? 1 : 0, rank === 2 ? 1 : 0, rank >= 4 ? 1 : 0,
    questionable, questionable && practice.startsWith("Did Not") ? 1 : 0, !questionable && practice.startsWith("Limited") ? 1 : 0,
    away === 2 ? 1 : 0, away > 2 && away < 9 ? 1 : 0, away >= 9 ? 1 : 0,
    week <= 4 ? 1 : 0, week <= 4 ? same : 0, week / 18, week >= 17 ? 1 : 0,
  ];
}

// ---------------------------------------------------------------- the team

const margin = (i: V3Input) => (i.ctx?.expMargin ?? 0) / 7;
const both = (i: V3Input, key: RateKey) => [strength(i.teams, key, "offense", i.s.row.team), strength(i.teams, key, "defense", i.s.row.opponent)];
const TYPICAL_DEPTH: Record<Pos, number> = { WR: 11, TE: 7.5, RB: 0.5, QB: 8 };
const depth = (i: V3Input) => { const t = i.s.playerSum(P.targets, 4); return (t > 8 ? i.s.playerSum(P.airYards, 4) / t : TYPICAL_DEPTH[i.pos]) / 5; };

export type TeamPiece = "carries" | "passTd" | "rushYds" | "catch" | "recYds";
/** Which players each piece applies to. */
export const PIECE_FOR: Record<TeamPiece, readonly Pos[]> = { carries: ["RB", "QB"], passTd: ["QB"], rushYds: ["RB"], catch: ["WR"], recYds: ["TE"] };
export function teamRow(piece: TeamPiece, i: V3Input, current: number): number[] {
  const { s } = i, home = s.row.home ? 1 : 0;
  if (piece === "carries") return [1, Math.log(current / 27), ...both(i, "carries"), margin(i), i.ctx?.proe ?? 0, home, ...both(i, "yardsPerCatch"), ...both(i, "yardsPerCarry"), effortWeek(s.row.week) / 18, effortWeek(s.row.week) >= 17 ? 1 : 0];
  if (piece === "passTd") return [1, logit(clamp(current, 0.002, 0.6)), ...both(i, "passTd"), margin(i), home];
  if (piece === "rushYds") return [1, Math.log(current), ...both(i, "yardsPerCarry"), margin(i)];
  return [1, piece === "catch" ? logit(clamp(current, 0.05, 0.98)) : Math.log(current), depth(i)];
}

// ---------------------------------------------------------------- parameters and use

export type ShareFit = { prior: number; w: number[]; conc: number; /** log spread: level, role size, early-career. */ spread?: [number, number, number] };
export type V3Params = {
  shares: { targets: Partial<Record<Pos, ShareFit>>; carries: Partial<Record<Pos, ShareFit>> };
  /** A named starter's share of throws in a full game, and the chance he leaves early. */
  starter: { mean: number; conc: number; pi: number; left: number; leftConc: number };
  /** `scale` is the size, concentration or shape that goes with the piece. */
  team: Record<TeamPiece, { w: number[]; scale: number }>;
};

export function shareConc(f: ShareFit, mean: number, games: number) {
  return f.spread ? Math.exp(f.spread[0] + f.spread[1] * (logit(clamp(mean, 0.01, 0.9)) + 2) + f.spread[2] / (1 + games / 4)) : f.conc;
}

/** C7 and C8. `a` is the v2.4 result (level C6) and is not changed. */
export function applyV3(a: Adjusted, i: V3Input, p: V3Params, level: "C7" | "C8", role: QbRole): Adjusted {
  const q = a.parts, out: Adjusted = { parts: { volume: { ...q.volume }, share: { ...q.share }, rates: { ...q.rates }, yards: { ...q.yards } }, exit: a.exit, factors: [...a.factors] };
  const to = out.parts;
  for (const stat of ["targets", "carries"] as const) {
    const f = p.shares[stat][i.pos], was = to.share[stat];
    if (!f || !was) continue;
    const mean = clamp(sigmoid(lin(shareRow(i, stat, f.prior), f.w)), 0.0005, 0.97);
    to.share[stat] = { mean, conc: shareConc(f, mean, i.s.playerEvents) };
    out.factors.push({ key: stat === "targets" ? "roomTargets" : "roomCarries", multiplier: mean / was.mean, evidence: { share: mean, available: i.mates.filter((m) => m.available && m.pos === i.pos).length } });
  }
  if (i.pos === "QB" && role === "starter" && to.share.attempts) {
    to.share.attempts = { mean: p.starter.mean, conc: p.starter.conc };
    out.exit = { pi: p.starter.pi, mean: p.starter.left, conc: p.starter.leftConc };
  }
  if (level === "C7") return out;
  const piece = (k: TeamPiece, current: number | undefined) => (current !== undefined && PIECE_FOR[k].includes(i.pos) ? lin(teamRow(k, i, current), p.team[k].w) : null);
  const carries = piece("carries", to.volume.carries?.mean), passTd = piece("passTd", to.rates.passTd?.mean), rushYds = piece("rushYds", to.yards.rushYds?.mean), caught = piece("catch", to.rates.catch?.mean), recYds = piece("recYds", to.yards.recYds?.mean);
  if (carries !== null) to.volume.carries = { mean: clamp(Math.exp(carries), 12, 45), size: p.team.carries.scale };
  if (passTd !== null) to.rates.passTd = { mean: clamp(sigmoid(passTd), 0.005, 0.15), conc: p.team.passTd.scale };
  if (rushYds !== null) to.yards.rushYds = { ...to.yards.rushYds!, mean: clamp(Math.exp(rushYds), 1.5, 9), shape: p.team.rushYds.scale };
  if (caught !== null) to.rates.catch = { mean: clamp(sigmoid(caught), 0.2, 0.95), conc: p.team.catch.scale };
  if (recYds !== null) to.yards.recYds = { ...to.yards.recYds!, mean: clamp(Math.exp(recYds), 3, 25), shape: p.team.recYds.scale };
  return out;
}
