/**
 * Context model (independent-v2): the v1 decomposition (candidate I2) with football context applied to its
 * pieces, each piece fitted on training by its own likelihood and kept only if validation supports it
 * (docs/INDEPENDENT_PROTOCOL.md, protocol v2).
 *
 *   C1  quarterback early exit     pass-attempt share is a mixture: a full game, or a live-game exit
 *   C2  game script                team volume moves with the expected final margin
 *   C3  earned share               share outside garbage time and two-minute drills, relative to overall share
 *   C4  touchdown opportunity      end-zone targets and carries inside the 5 move touchdown rates
 *   C5  depth of target            air yards per target move yards per catch
 *   C6  teammate availability      share vacated by teammates known out, and same-team continuity (amendment v2.4)
 *
 * Every adjustment is a multiplier on one piece, so a forecast's mean can be attributed piece by piece.
 */
import { logBetaBinomial, logGammaSum, logNegBin, coordinateFit, type RateName, type VolumeStat } from "@/lib/independent/components";
import type { Parts } from "@/lib/independent/forecast";
import { betaBinomial, compound, gammaSum, mean as pmfMean, mixture, negBin, type Pmf } from "@/lib/independent/pmf";
import type { Counting } from "@/lib/independent/types";
import { U, relative, type Ctx } from "./context";

export const LEVELS = ["C0", "C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8"] as const;
export type Level = (typeof LEVELS)[number];
const at = (level: Level, min: Level) => LEVELS.indexOf(level) >= LEVELS.indexOf(min);

export type QbRole = "starter" | "next" | "backup";
export type Mix = { pi: number; mean: number; conc: number; concScale: number };
export type V2Params = {
  exit: Record<QbRole, Mix> & { nextShare: number };
  script: Record<VolumeStat, number>;
  neutral: { targets: number; carries: number };
  td: { rec: number; rush: number };
  adot: number;
  league: { ezPerTarget: number; inside5PerCarry: number; airPerTarget: number };
  /** C6 weights per share: [intercept, logit share, same team, proportional vacancy, vacancy]. Absent before v2.4. */
  avail?: { targets: number[]; carries: number[] };
};

export const NO_EFFECT: V2Params = {
  exit: { starter: { pi: 0, mean: 0.45, conc: 4, concScale: 1 }, next: { pi: 0, mean: 0.45, conc: 4, concScale: 1 }, backup: { pi: 0, mean: 0.45, conc: 4, concScale: 1 }, nextShare: 0 },
  script: { targets: 0, carries: 0, attempts: 0 },
  neutral: { targets: 0, carries: 0 },
  td: { rec: 0, rush: 0 },
  adot: 0,
  league: { ezPerTarget: 0.06, inside5PerCarry: 0.04, airPerTarget: 8 },
};

/** One step of the explanation: which piece moved, by how much (a multiplier), and why. */
export type Factor = { key: "exit" | "script" | "neutralTargets" | "neutralCarries" | "recTd" | "rushTd" | "adot" | "availTargets" | "availCarries" | "roomTargets" | "roomCarries"; multiplier: number; evidence: Record<string, number> };

/** How much a starting quarterback's rates fall as he throws more than expected (amendment v3.2). */
export type Pace = { /** touchdowns per throw */ td: number; /** yards per completion */ yards: number };
export type Adjusted = { parts: Parts; exit: { pi: number; mean: number; conc: number } | null; factors: Factor[]; pace?: Pace };

const SHRINK = { neutral: 25, ez: 40, i5: 40, adot: 25 };

export function signals(ctx: Ctx | undefined, p: V2Params) {
  const u = ctx?.usage;
  const share = (a: number, b: number) => (b > 0 ? a / b : 0);
  const tShare = u ? share(u[U.targets]!, u[U.teamTargets]!) : 0;
  const cShare = u ? share(u[U.carries]!, u[U.teamCarries]!) : 0;
  const neutralT = u && tShare > 0 ? (u[U.neutralTargets]! + SHRINK.neutral * tShare) / (u[U.teamNeutralTargets]! + SHRINK.neutral) / tShare : 1;
  const neutralC = u && cShare > 0 ? (u[U.neutralCarries]! + SHRINK.neutral * cShare) / (u[U.teamNeutralCarries]! + SHRINK.neutral) / cShare : 1;
  return {
    expMargin: ctx?.expMargin ?? 0,
    neutralT, neutralC,
    ezRel: u ? relative(u[U.ezTargets]!, u[U.targets]!, p.league.ezPerTarget, SHRINK.ez) : 1,
    i5Rel: u ? relative(u[U.inside5]!, u[U.carries]!, p.league.inside5PerCarry, SHRINK.i5) : 1,
    adotRel: u ? relative(u[U.airYards]!, u[U.targets]!, p.league.airPerTarget, SHRINK.adot) : 1,
  };
}

/**
 * Amendment v2.2: a quarterback who started the team's last game but holds under half of the team's recent
 * pass attempts (decayed share) is a newly promoted starter, and is treated like the next man up.
 */
export const NEW_STARTER_SHARE = 0.5;
export function resolveRole(role: QbRole, attemptsShare: number | undefined): QbRole {
  return role === "starter" && attemptsShare !== undefined && attemptsShare < NEW_STARTER_SHARE ? "next" : role;
}

export function adjust(pp: Parts, ctx: Ctx | undefined, p: V2Params, level: Level, isQb: boolean, role: QbRole = "starter"): Adjusted {
  const out: Parts = {
    volume: { ...pp.volume }, share: { ...pp.share }, rates: { ...pp.rates }, yards: { ...pp.yards },
  };
  const factors: Factor[] = [];
  const sg = signals(ctx, p);
  let exit: Adjusted["exit"] = null;
  if (at(level, "C1") && isQb && out.share.attempts) {
    const mix = p.exit[role];
    let mean = out.share.attempts.mean;
    if (role === "next" && p.exit.nextShare > mean) mean = p.exit.nextShare;
    out.share.attempts = { mean, conc: out.share.attempts.conc * mix.concScale };
    if (mix.pi > 0) exit = { pi: mix.pi, mean: mix.mean, conc: mix.conc };
    factors.push({ key: "exit", multiplier: (mean / pp.share.attempts!.mean) * (1 - mix.pi + mix.pi * mix.mean), evidence: { role: role === "starter" ? 0 : role === "next" ? 1 : 2, exitRate: mix.pi, remaining: mix.mean } });
  }
  if (at(level, "C2") && ctx) {
    const mult: Partial<Record<VolumeStat, number>> = {};
    for (const stat of ["targets", "carries", "attempts"] as const) {
      const v = out.volume[stat];
      if (!v) continue;
      mult[stat] = Math.exp(p.script[stat] * sg.expMargin);
      out.volume[stat] = { ...v, mean: v.mean * mult[stat]! };
    }
    factors.push({ key: "script", multiplier: mult.targets ?? mult.carries ?? mult.attempts ?? 1, evidence: { expMargin: sg.expMargin, teamRating: ctx.teamRating, oppRating: ctx.oppRating, ...mult } });
  }
  if (at(level, "C3")) {
    if (out.share.targets && p.neutral.targets) {
      const f = sg.neutralT ** p.neutral.targets;
      out.share.targets = { ...out.share.targets, mean: clamp(out.share.targets.mean * f, 0.0005, 0.97) };
      factors.push({ key: "neutralTargets", multiplier: f, evidence: { ratio: sg.neutralT } });
    }
    if (out.share.carries && p.neutral.carries && !isQb) {
      const f = sg.neutralC ** p.neutral.carries;
      out.share.carries = { ...out.share.carries, mean: clamp(out.share.carries.mean * f, 0.0005, 0.97) };
      factors.push({ key: "neutralCarries", multiplier: f, evidence: { ratio: sg.neutralC } });
    }
  }
  if (at(level, "C4")) {
    if (out.rates.recTd && p.td.rec) {
      const f = sg.ezRel ** p.td.rec;
      out.rates.recTd = { ...out.rates.recTd, mean: clamp(out.rates.recTd.mean * f, 0.0005, 0.6) };
      factors.push({ key: "recTd", multiplier: f, evidence: { endZoneRelative: sg.ezRel } });
    }
    if (out.rates.rushTd && p.td.rush && !isQb) {
      const f = sg.i5Rel ** p.td.rush;
      out.rates.rushTd = { ...out.rates.rushTd, mean: clamp(out.rates.rushTd.mean * f, 0.0005, 0.6) };
      factors.push({ key: "rushTd", multiplier: f, evidence: { goalLineRelative: sg.i5Rel } });
    }
  }
  if (at(level, "C5") && out.yards.recYds && p.adot) {
    const f = sg.adotRel ** p.adot;
    out.yards.recYds = { ...out.yards.recYds, mean: Math.max(0.5, out.yards.recYds.mean * f) };
    factors.push({ key: "adot", multiplier: f, evidence: { depthRelative: sg.adotRel } });
  }
  if (at(level, "C6") && p.avail && ctx?.avail) {
    for (const stat of ["targets", "carries"] as const) {
      const sh = out.share[stat];
      if (!sh || (stat === "carries" && isQb)) continue;
      const v = ctx.avail.vacated[stat];
      const mean = availShare(sh.mean, ctx.avail.sameTeam, v, p.avail[stat]);
      out.share[stat] = { ...sh, mean };
      factors.push({ key: stat === "targets" ? "availTargets" : "availCarries", multiplier: mean / sh.mean, evidence: { vacated: v, sameTeam: ctx.avail.sameTeam ? 1 : 0, teammatesOut: ctx.avail.out.length } });
    }
  }
  return { parts: out, exit, factors };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const logit = (p: number) => Math.log(p / (1 - p));
/** C6 feature row for one share: see amendment v2.4. */
export function availFeatures(share: number, sameTeam: boolean, vacated: number) {
  const s = clamp(share, 0.0005, 0.97);
  const v = clamp(vacated, 0, 0.9);
  return [1, logit(s), sameTeam ? 1 : 0, logit(clamp(s / (1 - v), 0.0005, 0.97)) - logit(s), v];
}
export function availShare(share: number, sameTeam: boolean, vacated: number, w: readonly number[]) {
  const z = availFeatures(share, sameTeam, vacated).reduce((a, x, i) => a + x * (w[i] ?? 0), 0);
  return clamp(1 / (1 + Math.exp(-z)), 0.0005, 0.97);
}

/** Ridge count logistic regression (Newton): k successes of n per row. The intercept is not penalized. */
export function fitCountLogit(X: readonly number[][], k: readonly number[], n: readonly number[], lambda = 1): number[] {
  const d = X[0]?.length ?? 0;
  const w = new Array<number>(d).fill(0);
  if (!d) return w;
  w[1] = 1;
  for (let it = 0; it < 40; it++) {
    const g = new Array<number>(d).fill(0);
    const H = Array.from({ length: d }, () => new Array<number>(d).fill(0));
    for (let i = 0; i < X.length; i++) {
      const x = X[i]!;
      const pr = 1 / (1 + Math.exp(-x.reduce((a, v, j) => a + v * w[j]!, 0)));
      const r = k[i]! - n[i]! * pr, q = n[i]! * pr * (1 - pr);
      for (let a = 0; a < d; a++) { g[a]! += r * x[a]!; for (let b = 0; b < d; b++) H[a]![b]! += q * x[a]! * x[b]!; }
    }
    for (let a = 1; a < d; a++) { g[a]! -= lambda * w[a]!; H[a]![a]! += lambda; }
    const M = H.map((row, i) => [...row, g[i]!]);
    for (let c = 0; c < d; c++) {
      let piv = c;
      for (let r = c + 1; r < d; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[piv]![c]!)) piv = r;
      [M[c], M[piv]] = [M[piv]!, M[c]!];
      for (let r = 0; r < d; r++) if (r !== c) { const f = M[r]![c]! / M[c]![c]!; for (let j = c; j <= d; j++) M[r]![j]! -= f * M[c]![j]!; }
    }
    let step = 0;
    for (let a = 0; a < d; a++) { const dw = M[a]![d]! / M[a]![a]!; w[a]! += dw; step = Math.max(step, Math.abs(dw)); }
    if (step < 1e-8) break;
  }
  return w;
}
const bb = (n: number, m: { mean: number; conc: number }) => betaBinomial(n, m.conc * m.mean, m.conc * (1 - m.mean));

const LEFT_EARLY = 0.45, FLAT_BELOW = 0.75, FLAT_ABOVE = 1.6;
/**
 * A rate's multiplier at each count. Teams that lead throw less and score more per throw, so the rate rises on a day
 * below the expected count and falls above it. Under 45% of the expected count he most likely left, and nothing rises.
 * Scaled so the forecast average does not move: only the spread does.
 */
export function paceFactor(count: Pmf, slope: number): (k: number) => number {
  const expected = pmfMean(count);
  if (!slope || !(expected > 0)) return () => 1;
  const raw = (k: number) => (k / expected < LEFT_EARLY ? 1 : clamp(k / expected, FLAT_BELOW, FLAT_ABOVE) ** -slope);
  const weighted = count.p.reduce((a, q, i) => a + q * (count.offset + i) * raw(count.offset + i), 0);
  return (k) => (raw(k) * expected) / weighted;
}

function yardsGiven(count: Pmf, y: { mean: number; shape: number; shift: number }, slope = 0) {
  const cache = new Map<number, Pmf>(), pace = paceFactor(count, slope);
  return compound(count, (k) => {
    let d = cache.get(k);
    if (!d) { d = gammaSum(k, y.shape, (y.mean * pace(k) + y.shift) / y.shape, y.shift); cache.set(k, d); }
    return d;
  });
}

/** Same exact compounding as v1, with the early-exit mixture on the pass-attempt share. */
export function distributionsV2(a: Adjusted): Partial<Record<Counting, Pmf>> {
  const pp = a.parts;
  const out: Partial<Record<Counting, Pmf>> = {};
  if (pp.volume.targets && pp.share.targets) {
    const targets = compound(negBin(pp.volume.targets.mean, pp.volume.targets.size), (v) => bb(v, pp.share.targets!));
    const receptions = compound(targets, (t) => bb(t, pp.rates.catch!));
    Object.assign(out, { targets, receptions, receivingYards: yardsGiven(receptions, pp.yards.recYds!), receivingTds: compound(targets, (t) => bb(t, pp.rates.recTd!)) });
  }
  if (pp.volume.carries && pp.share.carries) {
    const carries = compound(negBin(pp.volume.carries.mean, pp.volume.carries.size), (v) => bb(v, pp.share.carries!));
    Object.assign(out, { carries, rushingYards: yardsGiven(carries, pp.yards.rushYds!), rushingTds: compound(carries, (c) => bb(c, pp.rates.rushTd!)) });
  }
  if (pp.volume.attempts && pp.share.attempts) {
    const s = pp.share.attempts;
    const e = a.exit;
    const shareGiven = (v: number) => (e ? mixture([1 - e.pi, e.pi], [bb(v, s), bb(v, { mean: s.mean * e.mean, conc: e.conc })]) : bb(v, s));
    const attempts = compound(negBin(pp.volume.attempts.mean, pp.volume.attempts.size), shareGiven);
    const completions = compound(attempts, (k) => bb(k, pp.rates.cmp!));
    const td = pp.rates.passTd!, pace = paceFactor(attempts, a.pace?.td ?? 0);
    Object.assign(out, {
      attempts, completions, passingYards: yardsGiven(completions, pp.yards.passYds!, a.pace?.yards),
      passingTds: compound(attempts, (k) => bb(k, { ...td, mean: td.mean * pace(k) })), interceptions: compound(attempts, (k) => bb(k, pp.rates.int!)),
    });
  }
  return out;
}

/** Analytic means of every statistic, used for step-by-step attribution (exact for these chains). */
export function partMeans(a: Adjusted): Partial<Record<Counting, number>> {
  const pp = a.parts;
  const m: Partial<Record<Counting, number>> = {};
  if (pp.volume.targets && pp.share.targets) {
    const t = pp.volume.targets.mean * pp.share.targets.mean;
    const r = t * pp.rates.catch!.mean;
    Object.assign(m, { targets: t, receptions: r, receivingYards: r * pp.yards.recYds!.mean, receivingTds: t * pp.rates.recTd!.mean });
  }
  if (pp.volume.carries && pp.share.carries) {
    const c = pp.volume.carries.mean * pp.share.carries.mean;
    Object.assign(m, { carries: c, rushingYards: c * pp.yards.rushYds!.mean, rushingTds: c * pp.rates.rushTd!.mean });
  }
  if (pp.volume.attempts && pp.share.attempts) {
    const e = a.exit;
    const att = pp.volume.attempts.mean * pp.share.attempts.mean * (e ? 1 - e.pi + e.pi * e.mean : 1);
    const cmp = att * pp.rates.cmp!.mean;
    Object.assign(m, { attempts: att, completions: cmp, passingYards: cmp * pp.yards.passYds!.mean, passingTds: att * pp.rates.passTd!.mean, interceptions: att * pp.rates.int!.mean });
  }
  return m;
}

// ---------------------------------------------------------------- fitting (training rows only)

export type FitRow = {
  pp: Parts;
  ctx: Ctx | undefined;
  isQb: boolean;
  role: QbRole;
  /** Actual outcomes of the game being fitted: team volume and the player's line. */
  team: Record<VolumeStat, number>;
  x: Record<Counting, number>;
  teamKey: string;
  pos: string;
  estPassing: boolean;
  estReceiving: boolean;
  estRushing: boolean;
};

const grid = (lo: number, hi: number, step: number) => Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, i) => Math.round((lo + i * step) * 1e6) / 1e6);

export function fitV2(rows: readonly FitRow[], log: (m: string) => void = () => {}): V2Params {
  const p: V2Params = structuredClone(NO_EFFECT);
  // League constants (training): end-zone targets per target, carries inside the 5 per carry, air yards per target.
  let ez = 0, tg = 0, i5 = 0, car = 0, air = 0;
  for (const r of rows) {
    const u = r.ctx?.usage;
    if (!u) continue;
    ez += u[U.ezTargets]!; tg += u[U.targets]!; i5 += u[U.inside5]!; car += u[U.carries]!; air += u[U.airYards]!;
  }
  p.league = { ezPerTarget: ez / Math.max(1, tg), inside5PerCarry: i5 / Math.max(1, car), airPerTarget: air / Math.max(1, tg) };

  // C1r: quarterback role mixtures, on the pass-attempt share given the team's actual attempts.
  for (const role of ["starter", "next", "backup"] as const) {
    const qbs = rows.filter((r) => r.isQb && r.role === role && r.estPassing && r.pp.share.attempts && r.team.attempts > 0);
    const exitScore = (e: Mix & { nextShare: number }) => qbs.reduce((a, r) => {
      const s = r.pp.share.attempts!;
      const base = role === "next" ? Math.max(s.mean, e.nextShare) : s.mean;
      const n = r.team.attempts;
      const x = Math.min(n, r.x.attempts);
      const full = logBetaBinomial(x, n, base, s.conc * e.concScale);
      if (e.pi <= 0) return a + full;
      const left = logBetaBinomial(x, n, base * e.mean, e.conc);
      const mx = Math.max(full, left);
      return a + mx + Math.log((1 - e.pi) * Math.exp(full - mx) + e.pi * Math.exp(left - mx));
    }, 0);
    const fitted = coordinateFit({ pi: 0.05, mean: 0.45, conc: 4, concScale: 1, nextShare: role === "next" ? 0.8 : 0 }, {
      pi: [0, 0.01, 0.02, 0.03, 0.05, 0.08, 0.12, 0.18, 0.25, 0.35, 0.5], mean: [0.02, 0.05, 0.1, 0.2, 0.3, 0.45, 0.6, 0.75],
      conc: [0.5, 1, 2, 4, 8, 16], concScale: [0.5, 1, 1.5, 2, 3, 4, 6, 8, 12],
      ...(role === "next" ? { nextShare: [0, 0.5, 0.6, 0.7, 0.8, 0.85, 0.9, 0.95] } : {}),
    }, exitScore, 4).params;
    const { nextShare, ...mix } = fitted;
    p.exit[role] = mix;
    if (role === "next") p.exit.nextShare = nextShare;
    log(`quarterback ${role}: ${JSON.stringify(fitted)} on ${qbs.length} games`);
  }

  // C2: game script on team volume, one row per team game.
  const seen = new Set<string>();
  const teamRows = rows.filter((r) => r.ctx && !seen.has(r.teamKey) && seen.add(r.teamKey));
  for (const stat of ["targets", "carries", "attempts"] as const) {
    const data = teamRows.filter((r) => r.pp.volume[stat]);
    // Different players on one team carry identical team volume parts; any row of the team works.
    const score = (b: number) => data.reduce((a, r) => a + logNegBin(r.team[stat], r.pp.volume[stat]!.mean * Math.exp(b * r.ctx!.expMargin), r.pp.volume[stat]!.size), 0);
    let best = 0, bestS = score(0);
    for (const b of grid(-0.03, 0.03, 0.002)) { const s = score(b); if (s > bestS) { best = b; bestS = s; } }
    p.script[stat] = best;
  }
  log(`script ${JSON.stringify(p.script)} on ${teamRows.length} team games`);

  // C3: earned (neutral-script) share.
  const shareFit = (stat: "targets" | "carries", pick: (r: FitRow) => boolean, sig: (r: FitRow) => number) => {
    const data = rows.filter((r) => pick(r) && r.pp.share[stat] && r.team[stat] > 0);
    const score = (g: number) => data.reduce((a, r) => {
      const s = r.pp.share[stat]!;
      return a + logBetaBinomial(Math.min(r.team[stat], r.x[stat]), r.team[stat], clamp(s.mean * sig(r) ** g, 0.0005, 0.97), s.conc);
    }, 0);
    let best = 0, bestS = score(0);
    for (const g of grid(0, 2, 0.25)) { const s = score(g); if (s > bestS) { best = g; bestS = s; } }
    return best;
  };
  p.neutral.targets = shareFit("targets", (r) => r.estReceiving, (r) => signals(r.ctx, p).neutralT);
  p.neutral.carries = shareFit("carries", (r) => r.estRushing && !r.isQb, (r) => signals(r.ctx, p).neutralC);
  log(`neutral ${JSON.stringify(p.neutral)}`);

  // C4: touchdown opportunity.
  const rateFit = (rate: RateName, n: Counting, k: Counting, pick: (r: FitRow) => boolean, sig: (r: FitRow) => number) => {
    const data = rows.filter((r) => pick(r) && r.pp.rates[rate] && r.x[n] > 0);
    const score = (d: number) => data.reduce((a, r) => {
      const m = r.pp.rates[rate]!;
      return a + logBetaBinomial(Math.min(r.x[k], r.x[n]), r.x[n], clamp(m.mean * sig(r) ** d, 0.0005, 0.6), m.conc);
    }, 0);
    let best = 0, bestS = score(0);
    for (const d of grid(0, 1.5, 0.125)) { const s = score(d); if (s > bestS) { best = d; bestS = s; } }
    return best;
  };
  p.td.rec = rateFit("recTd", "targets", "receivingTds", (r) => r.estReceiving, (r) => signals(r.ctx, p).ezRel);
  p.td.rush = rateFit("rushTd", "carries", "rushingTds", (r) => r.estRushing && !r.isQb, (r) => signals(r.ctx, p).i5Rel);
  log(`td ${JSON.stringify(p.td)}`);

  // C5: depth of target on yards per catch.
  const yd = rows.filter((r) => r.estReceiving && r.pp.yards.recYds && r.x.receptions > 0);
  const adotScore = (e: number) => yd.reduce((a, r) => {
    const y = r.pp.yards.recYds!;
    return a + logGammaSum(r.x.receivingYards, r.x.receptions, Math.max(0.5, y.mean * signals(r.ctx, p).adotRel ** e), y.shape, y.shift);
  }, 0);
  let bestE = 0, bestES = adotScore(0);
  for (const e of grid(0, 1, 0.1)) { const s = adotScore(e); if (s > bestES) { bestE = e; bestES = s; } }
  p.adot = bestE;
  log(`adot ${p.adot}; league ${JSON.stringify(p.league)}`);

  // C6: teammate availability on the C5 shares, fitted on the player's count given actual team volume.
  const avail = { targets: [0, 1, 0, 0, 0], carries: [0, 1, 0, 0, 0] };
  for (const stat of ["targets", "carries"] as const) {
    const X: number[][] = [], k: number[] = [], n: number[] = [];
    for (const r of rows) {
      const ok = stat === "targets" ? r.estReceiving : r.estRushing && !r.isQb;
      if (!ok || !r.ctx?.avail || !(r.team[stat] > 0)) continue;
      const sh = adjust(r.pp, r.ctx, p, "C5", r.isQb, r.role).parts.share[stat];
      if (!sh) continue;
      X.push(availFeatures(sh.mean, r.ctx.avail.sameTeam, r.ctx.avail.vacated[stat]));
      k.push(Math.min(r.x[stat], r.team[stat]));
      n.push(r.team[stat]);
    }
    if (X.length) avail[stat] = fitCountLogit(X, k, n).map((x) => Math.round(x * 1e5) / 1e5);
    log(`availability ${stat}: ${JSON.stringify(avail[stat])} on ${X.length} player games`);
  }
  p.avail = avail;
  return p;
}
