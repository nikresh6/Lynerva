/**
 * Breakout Watch: role changes judged against the player's own earlier role, and sorted by what created them.
 *
 *   emerging        a young player (first or second season) whose share rose in games his competition played
 *   earned          a veteran whose share rose in games his competition played
 *   conditional     the rise came in games a higher-share teammate missed; its future depends on that teammate
 *   vacated         the teammate whose games created the rise is no longer on the roster
 *   fading          share fell in games he was healthy for
 *   regression      touchdowns well above (or below) what his end-zone and goal-line opportunities usually produce
 *
 * Everything at week W uses only games before W and the roster and injury report for W. backtest() replays
 * past seasons this way and measures how much of each kind of rise survived the next three games.
 */
import { opportunity, type PlayerWeek } from "./weeks";

export type Kind = "emerging" | "earned" | "conditional" | "vacated" | "fading";
export type IncumbentState = "expected back" | "questionable" | "ruled out" | "injured reserve" | "off the roster" | "unknown";

export type Displacer = { id: string; name: string; pos: string; share: number; missed: number; state: IncumbentState };

export type RoleSignal = {
  id: string; name: string; pos: string; team: string; season: number; week: number; yearsExp: number | null;
  kind: Kind;
  /** Opportunity share (targets, or carries plus targets for running backs): last three active games, earlier games. */
  recent: number; earlier: number; rise: number; recentGames: number; earlierGames: number;
  /** Share per active game this season, oldest first, with the teammates who missed each one. */
  series: { week: number; share: number; missing: string[] }[];
  displacers: Displacer[];
  /** Underlying signals over the last four active games (receivers): air-yard share minus target share, YAC over expected per catch. */
  airGap: number | null; yacOverExpected: number | null; endZoneShare: number | null; goalLineShare: number | null;
  /** Share last season (4 or more active games), and whether he already led his group on this team before the rise. */
  prior: number | null; ledBefore: boolean;
  /** Share in neutral game situations (score within one score), recent and earlier, when there is enough neutral play. */
  neutralRecent: number | null; neutralEarlier: number | null;
};

export type TdCheck = { id: string; name: string; team: string; pos: string; tds: number; expected: number; diff: number; games: number };

type Index = { byTeamSeason: Map<string, PlayerWeek[]>; byPlayerSeason: Map<string, PlayerWeek[]> };

const group = <T>(list: readonly T[], key: (t: T) => string) => {
  const m = new Map<string, T[]>();
  for (const x of list) (m.get(key(x)) ?? m.set(key(x), []).get(key(x))!).push(x);
  return m;
};

export function buildIndex(weeks: readonly PlayerWeek[]): Index {
  return { byTeamSeason: group(weeks, (w) => `${w.team}|${w.season}`), byPlayerSeason: group(weeks, (w) => `${w.id}|${w.season}`) };
}

const groupOf = (pos: string) => (pos === "RB" ? "RB" : pos === "WR" || pos === "TE" ? "REC" : null);

function shareOf(rows: readonly PlayerWeek[]) {
  let a = 0, b = 0;
  for (const r of rows) { const o = opportunity(r); if (o) { a += o.mine; b += o.team; } }
  return b > 0 ? a / b : null;
}

function stateFor(row: PlayerWeek | undefined): IncumbentState {
  if (!row) return "off the roster";
  if (row.rosterStatus === "RES") return "injured reserve";
  if (row.reportStatus === "Out" || row.reportStatus === "Doubtful") return "ruled out";
  if (row.reportStatus === "Questionable") return "questionable";
  if (row.rosterStatus === "ACT") return "expected back";
  return "unknown";
}

/** Role signals for every receiver and running back of one team before week W. */
export function teamSignals(index: Index, team: string, season: number, W: number): RoleSignal[] {
  const all = index.byTeamSeason.get(`${team}|${season}`) ?? [];
  const before = all.filter((r) => r.week < W && r.final);
  const now = new Map(all.filter((r) => r.week === W).map((r) => [r.id, r]));
  const gameWeeks = [...new Set(before.map((r) => r.week))].sort((a, b) => a - b);
  const byPlayer = group(before, (r) => r.id);
  const out: RoleSignal[] = [];
  for (const [id, rows] of byPlayer) {
    const g = groupOf(rows[0]!.pos);
    if (!g) continue;
    const active = rows.filter((r) => r.active && opportunity(r)).sort((a, b) => a.week - b.week);
    if (active.length < 5) continue;
    // A signal describes the current role, so a player absent for 2 of the team's last 3 games has none: his last three games are old.
    if (gameWeeks.slice(-3).filter((w) => !active.some((r) => r.week === w)).length >= 2) continue;
    const recentRows = active.slice(-3);
    const earlierRows = active.slice(0, -3);
    const recent = shareOf(recentRows)!;
    const earlier = shareOf(earlierRows)!;
    if (recent === null || earlier === null) continue;
    // Competition: same group, with at least 10 percent of the opportunity in the earlier games and at least half the size of
    // this player's rise. A smaller-share teammate still counts: when he is out, his work is enough to explain the rise.
    // Backtest 2021 to 2025: earned rises kept 0.48 of the gain (was 0.47), conditional 0.51 (was 0.53), so labels move without losing accuracy.
    const competitors: { id: string; name: string; pos: string; share: number }[] = [];
    for (const [qid, qrows] of byPlayer) {
      if (qid === id || groupOf(qrows[0]!.pos) !== g) continue;
      const earlierQ = qrows.filter((r) => r.active && r.week < recentRows[0]!.week);
      if (earlierQ.length < 2) continue;
      const s = shareOf(earlierQ);
      if (s !== null && s >= Math.max(0.1, (recent - earlier) * 0.5)) competitors.push({ id: qid, name: qrows[0]!.name, pos: qrows[0]!.pos, share: s });
    }
    const missing = (week: number) => competitors.filter((c) => !(byPlayer.get(c.id) ?? []).some((r) => r.week === week && r.active)).map((c) => c.id);
    const missedIn = recentRows.map((r) => missing(r.week));
    const displacers: Displacer[] = competitors
      .map((c) => ({ ...c, missed: missedIn.filter((m) => m.includes(c.id)).length, state: stateFor(now.get(c.id)) }))
      .filter((c) => c.missed > 0);
    const vacatedGames = missedIn.filter((m) => m.length > 0).length;
    const rise = recent - earlier;
    const p = rows[0]!;
    let kind: Kind | null = null;
    if (rise >= 0.05 && recent >= 0.12) {
      if (vacatedGames >= 2) kind = displacers.some((d) => d.missed >= 2 && d.state === "off the roster") ? "vacated" : "conditional";
      else kind = (rows.at(-1)!.yearsExp ?? 9) <= 1 ? "emerging" : "earned";
    } else if (rise <= -0.05 && earlier >= 0.12 && vacatedGames === 0) kind = "fading";
    if (!kind) continue;
    const priorRows = (index.byPlayerSeason.get(`${id}|${season - 1}`) ?? []).filter((r) => r.active && opportunity(r));
    const prior = priorRows.length >= 4 ? shareOf(priorRows) : null;
    const ledBefore = earlier >= 0.15 && [...byPlayer].every(([qid, qrows]) => qid === id || groupOf(qrows[0]!.pos) !== g || (shareOf(qrows.filter((r) => r.active && r.week < recentRows[0]!.week)) ?? 0) <= earlier);
    const neutral = (list: readonly PlayerWeek[]) => {
      let a = 0, b = 0;
      for (const r of list) { const rec = g === "REC"; a += rec ? r.neutralTargets : r.neutralCarries + r.neutralTargets; b += rec ? (r.teamNeutralTargets ?? 0) : (r.teamNeutralCarries ?? 0) + (r.teamNeutralTargets ?? 0); }
      return b >= 25 ? a / b : null;
    };
    const last4 = active.slice(-4);
    const sum = (f: (r: PlayerWeek) => number) => last4.reduce((a, r) => a + f(r), 0);
    const tt = sum((r) => r.teamTargets ?? 0), tay = sum((r) => r.teamAirYards ?? 0);
    const rec = g === "REC";
    out.push({
      id, name: p.name, pos: p.pos, team, season, week: W, yearsExp: rows.at(-1)!.yearsExp, kind,
      recent, earlier, rise, recentGames: recentRows.length, earlierGames: earlierRows.length,
      series: gameWeeks.map((w) => {
        const r = active.find((x) => x.week === w);
        const o = r && opportunity(r);
        return o ? { week: w, share: o.team > 0 ? o.mine / o.team : 0, missing: missing(w).map((m) => byPlayer.get(m)![0]!.name) } : null;
      }).filter((x): x is NonNullable<typeof x> => x !== null),
      displacers,
      airGap: rec && tt > 0 && tay > 0 ? sum((r) => r.airYards) / tay - sum((r) => r.targets) / tt : null,
      yacOverExpected: rec && sum((r) => r.receptions) > 0 ? (sum((r) => r.yac) - sum((r) => r.xyac)) / sum((r) => r.receptions) : null,
      endZoneShare: rec && (sum((r) => r.teamEzTargets ?? 0)) > 0 ? sum((r) => r.ezTargets) / sum((r) => r.teamEzTargets ?? 0) : null,
      goalLineShare: !rec && sum((r) => r.teamInside5 ?? 0) > 0 ? sum((r) => r.inside5) / sum((r) => r.teamInside5 ?? 0) : null,
      prior, ledBefore, neutralRecent: neutral(recentRows), neutralEarlier: neutral(earlierRows),
    });
  }
  return out;
}

export type TdRates = { ez: number; otherTarget: number; i5: number; otherCarry: number };

export function tdRates(weeks: readonly PlayerWeek[]): TdRates {
  let ezT = 0, ezTd = 0, tg = 0, recTd = 0, i5 = 0, i5Td = 0, car = 0, rushTd = 0;
  for (const w of weeks) {
    if (!w.active) continue;
    ezT += w.ezTargets; ezTd += w.ezTds; tg += w.targets; recTd += w.recTds; i5 += w.inside5; i5Td += w.inside5Tds; car += w.carries; rushTd += w.rushTds;
  }
  return { ez: ezTd / Math.max(1, ezT), otherTarget: (recTd - ezTd) / Math.max(1, tg - ezT), i5: i5Td / Math.max(1, i5), otherCarry: (rushTd - i5Td) / Math.max(1, car - i5) };
}

/** Season touchdowns against what the player's opportunity usually produces (league conversion rates). */
export function tdCheck(index: Index, rates: TdRates, season: number, W: number): TdCheck[] {
  const out: TdCheck[] = [];
  for (const [key, rows] of index.byPlayerSeason) {
    if (!key.endsWith(`|${season}`)) continue;
    const r = rows.filter((x) => x.week < W && x.active && x.final);
    if (r.length < 5 || !groupOf(r[0]!.pos)) continue;
    const s = (f: (x: PlayerWeek) => number) => r.reduce((a, x) => a + f(x), 0);
    const tds = s((x) => x.recTds + x.rushTds);
    const expected = s((x) => x.ezTargets) * rates.ez + s((x) => x.targets - x.ezTargets) * rates.otherTarget + s((x) => x.inside5) * rates.i5 + s((x) => x.carries - x.inside5) * rates.otherCarry;
    out.push({ id: r[0]!.id, name: r[0]!.name, team: r.at(-1)!.team, pos: r[0]!.pos, tds, expected, diff: tds - expected, games: r.length });
  }
  return out;
}

// ---------------------------------------------------------------- backtest

export type Outcome = { signal: RoleSignal; future: number; futureGames: number; recency: number; incumbentReturned: boolean };

/** Recency forecast of the share: exponentially weighted (half-life three active games) over the season so far. */
function recencyShare(rows: readonly PlayerWeek[]) {
  let a = 0, b = 0, w = 1;
  for (const r of [...rows].reverse()) {
    const o = opportunity(r);
    if (!o) continue;
    a += w * o.mine; b += w * o.team; w *= 0.5 ** (1 / 3);
  }
  return b > 0 ? a / b : null;
}

export function backtest(index: Index, seasons: readonly number[], weeks: readonly number[]): Outcome[] {
  const out: Outcome[] = [];
  const teams = [...new Set([...index.byTeamSeason.keys()].map((k) => k.split("|")[0]!))];
  for (const season of seasons) {
    for (const team of teams) {
      const all = index.byTeamSeason.get(`${team}|${season}`) ?? [];
      for (const W of weeks) {
        if (!all.some((r) => r.week === W)) continue;
        for (const sig of teamSignals(index, team, season, W)) {
          const mine = all.filter((r) => r.id === sig.id && r.final);
          const future = mine.filter((r) => r.week >= W && r.active && opportunity(r)).slice(0, 3);
          if (future.length < 2) continue;
          const f = shareOf(future);
          const rec = recencyShare(mine.filter((r) => r.week < W && r.active));
          if (f === null || rec === null) continue;
          const back = sig.displacers.some((d) => all.some((r) => r.id === d.id && r.active && future.some((x) => x.week === r.week)));
          out.push({ signal: sig, future: f, futureGames: future.length, recency: rec, incumbentReturned: back });
        }
      }
    }
  }
  return out;
}

/** Share of a rise kept over the next games, Σ(future − earlier) / Σ(recent − earlier), with a player-season bootstrap. */
export function persistence(list: readonly Outcome[], draws = 1000, seed = 7) {
  const stat = (l: readonly Outcome[]) => {
    const num = l.reduce((a, o) => a + (o.future - o.signal.earlier), 0);
    const den = l.reduce((a, o) => a + (o.signal.recent - o.signal.earlier), 0);
    const resid = l.reduce((a, o) => a + (o.future - o.recency), 0) / Math.max(1, l.length);
    return { kept: den !== 0 ? num / den : NaN, residual: resid };
  };
  const base = stat(list);
  const clusters = [...group(list, (o) => `${o.signal.id}|${o.signal.season}`).values()];
  let s = seed >>> 0;
  const rand = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const kept: number[] = [], resid: number[] = [];
  for (let d = 0; d < draws && clusters.length; d += 1) {
    const sample: Outcome[] = [];
    for (let i = 0; i < clusters.length; i += 1) sample.push(...clusters[Math.floor(rand() * clusters.length)]!);
    const x = stat(sample);
    kept.push(x.kept); resid.push(x.residual);
  }
  const q = (a: number[], p: number) => { const b = [...a].sort((x, y) => x - y); return b[Math.floor(p * (b.length - 1))] ?? NaN; };
  return { n: list.length, players: clusters.length, kept: base.kept, keptCi: [q(kept, 0.025), q(kept, 0.975)], residual: base.residual, residualCi: [q(resid, 0.025), q(resid, 0.975)] };
}
