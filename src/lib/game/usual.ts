import hit from "./usual-range.json";

type Mass = readonly (readonly [number, number, number])[];
/** The part of the score chances shown as the usual range: the middle, with 15% cut from each end. */
const CUT = 0.15;

/** The points range a team usually lands in, from the same score chances as every other figure on the page. */
export function usualRange(mass: Mass, side: 0 | 1): [number, number] {
  const by = new Map<number, number>();
  for (const m of mass) by.set(m[side], (by.get(m[side]) ?? 0) + m[2]);
  const list = [...by].sort((a, b) => a[0] - b[0]), total = list.reduce((s, [, w]) => s + w, 0);
  const at = (c: number) => { let t = 0; for (const [points, w] of list) { t += w; if (t >= c * total - 1e-9) return points; } return list.at(-1)?.[0] ?? 0; };
  return [at(CUT), at(1 - CUT)];
}
export const usualText = (r: readonly [number, number]) => `${r[0]}–${r[1]}`;
/** How often real scores landed in the range in the backtest (scripts/score-range-study.ts). */
export const USUAL_HIT = { share: Math.round(hit.inside * 100), since: hit.since, teamGames: hit.teamGames };
