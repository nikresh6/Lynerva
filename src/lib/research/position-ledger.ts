import {
  positions,
  statsFor,
  predictPosition,
  fantasy,
  type Features,
} from "./position";
import { scoringLine } from "./scoring-context";
import type { StatLine } from "@/lib/independent/types";
import position from "./position-v1.json";
import scoring from "./scoring-v1.json";

export type Trial = {
  game: string;
  team: string;
  player: string;
  name: string;
  issued: number;
  kick: number;
  pos: Features["pos"];
  points: number;
  role: Features["role"];
  position: StatLine;
  adjusted?: StatLine;
  reference: string;
  baseline: StatLine;
};
type Component = Pick<Trial, "game" | "team" | "player" | "kick" | "issued"> & {
  id: string;
  model: string;
  stat: string;
  mean: number;
};
type Grade = Component & { actual: number | "inactive" };
export const trialModels = { position, scoring };
export function makeTrial(
  f: Features,
  meta: Pick<Trial, "game" | "team" | "name" | "issued" | "kick">,
  locks: Component[],
) {
  const stats = statsFor(f.pos);
  const candidate = predictPosition(f, position.fits[f.pos]);
  if (
    !stats.every((k) => Number.isFinite(candidate[k])) ||
    (f.pos === "QB" && candidate.attempts < 18)
  )
    return null;
  const available = locks.filter(
    (l) =>
      l.player === f.id &&
      l.team === meta.team &&
      l.game === meta.game &&
      l.kick === meta.kick &&
      l.issued <= meta.issued &&
      l.issued < meta.kick,
  );
  const model =
    f.pos === "QB" ? ["qb-blend-v1", "qb-context-v1"] : ["independent-v2.3"];
  const reference =
    model.find((m) => available.some((l) => l.model === m)) ?? "recent";
  const original = available.filter((l) => l.model === reference);
  if (
    reference !== "recent" &&
    !stats.every((k) => original.filter((l) => l.stat === k).length === 1)
  )
    return null;
  const baseline =
    reference === "recent"
      ? f.recentMean
      : (Object.fromEntries(original.map((l) => [l.stat, l.mean])) as StatLine);
  if (
    !stats.every((k) => Number.isFinite(baseline[k])) ||
    (f.pos === "QB" && baseline.attempts < 18)
  )
    return null;
  const adjusted =
    reference === "recent" ? undefined : scoringLine(f, baseline, scoring.fit);
  const pick: Trial = {
    ...meta,
    player: f.id,
    pos: f.pos,
    role: f.role,
    points: f.points,
    reference,
    baseline,
    position: candidate,
    adjusted,
  };
  return { pick, x: f.x, baselineIds: original.map((l) => l.id) };
}
export function components(p: Trial) {
  const { game, team, name, player, kick, issued } = p;
  const models: [string, StatLine | undefined][] = [
    [position.version, p.position],
    [scoring.version, p.adjusted],
  ];
  return models.flatMap(([model, line]) => {
    if (!line) return [];
    return statsFor(p.pos).map((stat) => ({
      game,
      team,
      name,
      player,
      kick,
      issued,
      model,
      stat,
      id: [model, game, player, stat].join("/"),
      mean: line[stat],
    }));
  });
}
export function trialGrades(picks: Trial[], graded: Grade[]) {
  const index = new Map(graded.map((l) => [l.id, l]));
  return positions.flatMap((pos) => {
    const pool = picks.filter((p) => p.pos === pos);
    return [...new Set(pool.map((p) => p.reference))].map((reference) => {
      const list = pool.filter((p) => p.reference === reference);
      const matched = list.flatMap((p) => {
        const actual = {} as StatLine;
        for (const l of components(p)) {
          const g = index.get(l.id);
          if (
            !g ||
            g.kick !== p.kick ||
            g.issued !== p.issued ||
            g.team !== p.team ||
            g.mean !== l.mean ||
            g.actual === "inactive" ||
            !Number.isFinite(g.actual)
          )
            return [];
          if (actual[l.stat] !== undefined && actual[l.stat] !== g.actual)
            return [];
          actual[l.stat] = g.actual;
        }
        const y = fantasy(pos, actual);
        return [
          {
            baseline: fantasy(pos, p.baseline) - y,
            position: fantasy(pos, p.position) - y,
            adjusted: p.adjusted ? fantasy(pos, p.adjusted) - y : null,
          },
        ];
      });
      function detail(k: keyof (typeof matched)[number]) {
        const errors = matched.flatMap((m) => (m[k] === null ? [] : [m[k]]));
        if (!errors.length) return null;
        return {
          mae: errors.reduce((s, e) => s + Math.abs(e), 0) / errors.length,
          bias: errors.reduce((s, e) => s + e, 0) / errors.length,
        };
      }
      return {
        pos,
        reference,
        issued: list.length,
        n: matched.length,
        baseline: detail("baseline"),
        position: detail("position"),
        adjusted: detail("adjusted"),
      };
    });
  });
}
