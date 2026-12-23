/** League averages per team-game, from final games before each week only (trailing two seasons). */
import { COUNTING, type Counting, type TeamGame, weekIndex } from "./types";

export type LeagueMean = Record<Counting | "plays", number>;

export function leagueMeans(teams: readonly TeamGame[], seasonsBack = 2): Map<number, LeagueMean> {
  const weeks = [...new Set(teams.map((t) => weekIndex(t.season, t.week)))].sort((a, b) => a - b);
  const out = new Map<number, LeagueMean>();
  const finals = teams.filter((t) => t.final && t.stats);
  for (const w of weeks) {
    const season = Math.floor(w / 100);
    const prior = finals.filter((t) => weekIndex(t.season, t.week) < w && t.season > season - seasonsBack);
    if (!prior.length) continue;
    const mean = {} as LeagueMean;
    for (const c of COUNTING) mean[c] = prior.reduce((s, t) => s + t.stats![c], 0) / prior.length;
    mean.plays = prior.reduce((s, t) => s + (t.plays ?? 0), 0) / prior.length;
    out.set(w, mean);
  }
  return out;
}
