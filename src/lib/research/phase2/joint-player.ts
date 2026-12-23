/** Summarize *joint* active-game simulation draws, never multiply independent marginal probabilities.
 * A future validated simulator must supply complete joint draws; this does not create those draws. */
export type PlayerDraw = { rushingTds: number; receivingTds: number; returnTds: number; passingTds: number; rushingYards: number; receivingYards: number; passingYards: number; receptions: number; interceptions: number; fumblesLost: number; weight: number };
export type FantasyRules = { reception: number; passingTd: number; interception: number; fumbleLost: number; returnTd: number };
export function summarizePlayerDraws(draws: readonly PlayerDraw[], rules: FantasyRules) {
  if (!draws.length || !Object.values(rules).every(Number.isFinite)) throw new Error("Missing joint draws or scoring rules");
  const integerKeys = ["rushingTds", "receivingTds", "returnTds", "passingTds", "receptions", "interceptions", "fumblesLost"] as const;
  if (draws.some(d => !Object.values(d).every(Number.isFinite) || d.weight < 0 || integerKeys.some(k => !Number.isSafeInteger(d[k]) || d[k] < 0))) throw new Error("Invalid joint draw");
  const total = draws.reduce((s, d) => s + d.weight, 0);
  if (!Number.isFinite(total) || total <= 0) throw new Error("Invalid draw weights");
  const rows = draws.map(d => ({ w: d.weight / total, tds: d.rushingTds + d.receivingTds + d.returnTds,
    points: 6 * (d.rushingTds + d.receivingTds) + rules.returnTd * d.returnTds + rules.passingTd * d.passingTds + (d.rushingYards + d.receivingYards) / 10 + d.passingYards / 25 + rules.reception * d.receptions + rules.interception * d.interceptions + rules.fumbleLost * d.fumblesLost }));
  const pmf: Record<number, number> = {};
  for (const r of rows) pmf[r.tds] = (pmf[r.tds] ?? 0) + r.w;
  const points = [...rows].filter(r => r.w > 0).sort((a, b) => a.points - b.points);
  const quantile = (p: number) => { let c = 0; for (const r of points) { c += r.w; if (c >= p - 1e-12) return r.points; } return points.at(-1)!.points; };
  return { expectedTds: rows.reduce((s, r) => s + r.w * r.tds, 0), anytimeTd: rows.reduce((s, r) => s + r.w * Number(r.tds >= 1), 0), tdMass: pmf,
    fantasy: { mean: rows.reduce((s, r) => s + r.w * r.points, 0), floor: quantile(0.1), median: quantile(0.5), ceiling: quantile(0.9) } };
}
