import type { BuildStep, PlayerIntel } from "./types";
import type { Counting } from "../independent/types";
const order: BuildStep["key"][] = ["role", "opponent", "qb", "script", "earned", "td", "depth", "teammates", "room", "team"];
/** Candidate stages above the published model never appear as applied adjustments. */
export function selectedTrace(p: Pick<PlayerIntel, "forecast" | "steps" | "modelFor">, stat: Counting): { steps: BuildStep[]; reason: "reconciled" | "baseline" | "unreconciled" } {
  const selected = p.modelFor[stat] ?? "";
  const dist = p.forecast.find(d => d.stat === stat);
  if (!/^C[0-8]$/.test(selected)) return { steps: [], reason: "baseline" };
  const cap = Number(selected[1]) + 1;
  // From C7 the share already includes teammates, so the older teammate step just before it folds into that one.
  const steps = p.steps.filter(s => order.indexOf(s.key) >= 0 && order.indexOf(s.key) <= cap && !(s.key === "teammates" && cap > 7) && Number.isFinite(s.means[stat]));
  const last = steps.at(-1)?.means[stat];
  if (!dist || last === undefined || !Number.isFinite(dist.mean) || Math.abs(last - dist.mean) > 0.06 || steps.some((s, i) => i > 0 && order.indexOf(s.key) <= order.indexOf(steps[i - 1]!.key))) return { steps: [], reason: "unreconciled" };
  return { steps, reason: "reconciled" };
}
