import type { StatLine } from "@/lib/independent/types";
import { fitRidge, type Ridge } from "./phase2/regression";
import { statsFor, type Features } from "./position";

export type TeamObservation = {
  points: number;
  margin: number;
  stats: StatLine;
};
export function fitTouchdowns(rows: TeamObservation[]) {
  const fit = (
    td: "passingTds" | "rushingTds",
    chances: "attempts" | "carries",
  ) => {
    const examples = rows.flatMap((r) => {
      const n = r.stats[chances];
      if (!Number.isInteger(n) || n < 0 || n > 120)
        throw Error("Bad team total");
      return n
        ? Array(n).fill({ x: [r.points, r.margin], y: r.stats[td] / n })
        : [];
    });
    const model = fitRidge(examples, 2, 0.1 * examples.length, 10000);
    if (!model || model.intercept <= 0) throw Error("Missing team sample");
    return model;
  };
  return {
    pass: fit("passingTds", "attempts"),
    rush: fit("rushingTds", "carries"),
  };
}
/** Change only conversion rates. Keep an existing role and damp the team effect
 * since some scoring strength already enters via the player's history. */
export function scoringLine(
  f: Pick<Features, "pos" | "points" | "margin">,
  base: StatLine,
  models: ReturnType<typeof fitTouchdowns>,
) {
  const factor = (m: Ridge) => {
    const delta = [f.points, f.margin].reduce(
      (s, v, i) => s + ((v - m.center[i]!) * m.coefficients[i]!) / m.scale[i]!,
      0,
    );
    return 1 + Math.min(0.25, Math.max(-0.25, (0.5 * delta) / m.intercept));
  };
  const result = { ...base };
  for (const k of statsFor(f.pos)) {
    if (k === "passingTds")
      result[k] = Math.min(base.completions, base[k] * factor(models.pass));
    if (k === "receivingTds")
      result[k] = Math.min(base.receptions, base[k] * factor(models.pass));
    if (k === "rushingTds")
      result[k] = Math.min(base.carries, base[k] * factor(models.rush));
  }
  return result;
}
