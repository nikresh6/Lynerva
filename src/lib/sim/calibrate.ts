/** Fits each offense's edge so simulated scores agree with the published projection, then finds the most typical game. */
import { boxOf, dropbacks } from "./box";
import { fullGame, prepare } from "./engine";
import type { Expected, SimPack } from "./types";

type Sum = { away: number; home: number; homeWin: number; tie: number; marginSd: number };
export function survey(pack: SimPack, runs: number, edge = pack.edge, from = 1): Sum {
  const ctx = prepare(pack, edge); let a = 0, h = 0, w = 0, t = 0, mm = 0;
  for (let i = 0; i < runs; i++) { const s = fullGame(ctx, from + i).at(-1)!.after.score; a += s[0]; h += s[1]; mm += (s[1] - s[0]) ** 2; if (s[1] > s[0]) w++; else if (s[1] === s[0]) t++; }
  const m = (h - a) / runs;
  return { away: a / runs, home: h / runs, homeWin: (w + t / 2) / runs, tie: t / runs, marginSd: Math.sqrt(Math.max(0, mm / runs - m * m)) };
}

export function calibrate(pack: SimPack, runs = 900): SimPack {
  let edge: [number, number] = [0.3, 0.3];
  // The same seeds each round, so differences between rounds come from the edges and not from luck.
  for (let k = 0; k < 7; k++) {
    const s = survey(pack, runs, edge);
    edge = [edge[0] + (pack.target.away - s.away) / 11, edge[1] + (pack.target.home - s.home) / 11].map((v) => Math.max(-3, Math.min(3, v))) as [number, number];
  }
  const e = edge.map((v) => Math.round(v * 1000) / 1000) as [number, number], c = survey(pack, 3000, e, 500_001), r = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
  return { ...pack, edge: e, check: { runs: 3000, away: r(c.away), home: r(c.home), homeWin: r(c.homeWin, 3), tie: r(c.tie, 3), marginSd: r(c.marginSd) } };
}

/** The average box score of this matchup, which is what the live numbers are compared with. */
export function expected(pack: SimPack, runs = 3000, from = 700_001): SimPack["expect"] {
  const ctx = prepare(pack), blank = (s: 0 | 1): Expected => ({ points: 0, plays: 0, passRate: 0, pass: 0, rush: 0, first: 0, turnovers: 0, qb: { att: 0, cmp: 0, yds: 0 }, targets: pack.teams[s].targets.map(() => ({ tgt: 0, yds: 0 })), runners: pack.teams[s].runners.map(() => ({ car: 0, yds: 0 })) });
  const out: SimPack["expect"] = [blank(0), blank(1)], drops = [0, 0];
  for (let i = 0; i < runs; i++) {
    const g = fullGame(ctx, from + i), score = g.at(-1)!.after.score;
    boxOf(pack, g).forEach((b, s) => { const e = out[s]!, t = b.team; e.points += score[s]!; e.plays += t.plays; drops[s]! += dropbacks(b); e.pass += t.pass; e.rush += t.rush; e.first += t.first; e.turnovers += t.turnovers; e.qb.att += b.qb.att; e.qb.cmp += b.qb.cmp; e.qb.yds += b.qb.yds; b.targets.forEach((x, j) => { e.targets[j]!.tgt += x.tgt; e.targets[j]!.yds += x.yds; }); b.runners.forEach((x, j) => { e.runners[j]!.car += x.car; e.runners[j]!.yds += x.yds; }); });
  }
  const m = (v: number) => Math.round((v / runs) * 10) / 10;
  return out.map((e, s) => ({ points: m(e.points), plays: m(e.plays), passRate: Math.round((drops[s]! / e.plays) * 1000) / 1000, pass: m(e.pass), rush: m(e.rush), first: m(e.first), turnovers: m(e.turnovers), qb: { att: m(e.qb.att), cmp: m(e.qb.cmp), yds: m(e.qb.yds) }, targets: e.targets.map((x) => ({ tgt: m(x.tgt), yds: m(x.yds) })), runners: e.runners.map((x) => ({ car: m(x.car), yds: m(x.yds) })) })) as SimPack["expect"];
}

/** Among games that end on the projected score, the one whose box score sits closest to the averages of all games. */
export function typical(pack: SimPack, final: { away: number; home: number }, runs = 16000): SimPack["typical"] {
  const nine = [0, 1, 2, 3, 4, 5, 6, 7, 8], ctx = prepare(pack), stats: number[][] = [], near: { seed: number; gap: number; odd: boolean; x: number[]; away: number; home: number }[] = [];
  for (let seed = 1; seed <= runs; seed++) {
    const g = fullGame(ctx, seed), s = g.at(-1)!.after.score, gap = Math.abs(s[0] - final.away) + Math.abs(s[1] - final.home);
    const keep = seed <= 1500, close = gap <= 3 && Math.sign(s[1] - s[0]) === Math.sign(final.home - final.away) && g.at(-1)!.after.q <= 4;
    if (!keep && !close) continue;
    const x = boxOf(pack, g).flatMap((b) => [b.team.plays, b.team.pass, b.team.rush, b.team.turnovers * 1.5, b.team.td, b.qb.att, b.qb.rush, b.qb.sacked, (100 * dropbacks(b)) / Math.max(1, b.team.plays), ...nine.map((k) => b.targets[k]?.yds ?? 0), ...nine.slice(0, 5).map((k) => b.runners[k]?.yds ?? 0)]);
    if (keep) stats.push(x); if (close) near.push({ seed, gap, odd: g.some((p) => p.safety || (p.kind === "run" && p.gain <= -8) || (p.td !== undefined && p.td !== p.off)), x, away: s[0], home: s[1] });
  }
  if (!near.length) return { seed: 1, ...(() => { const s = fullGame(ctx, 1).at(-1)!.after.score; return { away: s[0], home: s[1] }; })() };
  const n = stats.length, mean = stats[0]!.map((_, j) => stats.reduce((s, v) => s + v[j]!, 0) / n), sd = mean.map((m, j) => Math.sqrt(stats.reduce((s, v) => s + (v[j]! - m) ** 2, 0) / n) || 1);
  // Every target and runner counts, so a bit player with a career day makes a game untypical.
  // What the page compares side by side counts for more: passing and rushing yards, the run and pass split, and the top players.
  const per = mean.length / 2, weigh = (j: number) => { const k = j % per; return k === 8 ? 5 : k === 1 || k === 2 || k === 6 || k === 9 || k === 10 || k === 18 ? 2 : 1; };
  // No one in the typical game may have a day that is rare for that player: nothing past 1.5 spreads, unless no game qualifies.
  const wild = (x: number[]) => x.some((v, j) => Math.abs(v - mean[j]!) > 1.5 * sd[j]!);
  // Safeties, runs that lose a pile of yards and defensive or return touchdowns are rare, so a game without them is the more typical one.
  const best = Math.min(...near.map((v) => v.gap)), exact = near.filter((v) => v.gap === best), plain = exact.filter((v) => !v.odd), calm = plain.filter((v) => !wild(v.x)), of = calm.length ? calm : plain.length ? plain : exact;
  const far = (x: number[]) => x.reduce((s, v, j) => s + weigh(j) * ((v - mean[j]!) / sd[j]!) ** 2, 0);
  const g = of.reduce((a, b) => (far(b.x) < far(a.x) ? b : a));
  return { seed: g.seed, away: g.away, home: g.home };
}
