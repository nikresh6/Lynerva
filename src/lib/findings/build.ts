import { propDistribution, propOverProbability } from "@/lib/model/prop-distribution";
import type { Evidence, Finding, FindingsRecord } from "./types";

const one = (n: number) => Math.round(n * 10) / 10;
const pct = (p: number) => Math.round(p * 100);
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const points = (to: number, from: number) => Math.round((to - from) * 100);

const workloadName = (family: string) =>
  family.startsWith("passing") ? "pass attempts"
    : family.startsWith("rushing") ? "carries"
    : family === "touchdowns" ? "chances" : "targets";

function finding(type: Finding["type"], kind: Finding["kind"], measured: string, rest: Partial<Finding> = {}): Finding {
  return { type, kind, measured, value: null, comparison: null, sampleSize: null, shift: null, ...rest };
}

/** Turns stored evidence into ranked records. Nothing here is estimated anew. */
export function buildFindings(e: Evidence): FindingsRecord {
  const drivers: Finding[] = [];
  const seen: Finding[] = [];
  const comparisons: Finding[] = [];
  const gaps: Finding[] = [];
  const gap = (measured: string) => gaps.push(finding("missing", "gap", measured));
  const stat = e.family.replaceAll("_", " ");

  const chanceAt = (mean: number) => {
    if (e.line === null || e.stdDev === null) return null;
    const over = propOverProbability({ family: e.family, threshold: e.line, mean, stdDev: e.stdDev });
    return e.direction === "under" ? 1 - over : over;
  };

  if (e.projection !== null) {
    // The stored projection already includes any teammate adjustment, so the
    // providers' own blend is reported separately from our change to it.
    const adjusted = e.rawProjection !== null && Math.abs(e.projection - e.rawProjection) >= 0.1;
    const blend = adjusted ? e.rawProjection! : e.projection;
    const blendChance = adjusted ? chanceAt(blend) : e.consensusProbability;
    if (blendChance !== null) {
      drivers.push(finding("outside_forecasts", "driver", stat, {
        value: one(blend), comparison: e.line, sampleSize: e.sourceCount,
        shift: points(blendChance, 0.5), extra: { chance: pct(blendChance) },
      }));
    }
    if (adjusted) {
      const after = chanceAt(e.projection);
      const before = chanceAt(blend);
      drivers.push(finding("teammate_change", "driver", stat, {
        value: one(e.projection), comparison: one(blend),
        shift: after !== null && before !== null ? points(after, before) : null,
      }));
    }
    if (e.stdDev !== null && propDistribution(e.family, e.line ?? 0.5).family === "normal") {
      seen.push(finding("range", "observation", stat, {
        value: one(Math.max(0, e.projection - e.stdDev)), comparison: one(e.projection + e.stdDev),
      }));
    }
  } else gap("outside_forecasts");

  const beforeInjury = e.preInjuryProbability ?? e.modelProbability;
  if (e.statisticalProbability !== null && e.consensusProbability !== null && beforeInjury !== null) {
    drivers.push(finding("history_pull", "driver", stat, {
      value: pct(e.statisticalProbability), comparison: pct(e.consensusProbability),
      sampleSize: e.historyGames, shift: points(beforeInjury, e.consensusProbability),
    }));
  }
  if (e.injury) {
    drivers.push(finding("injury", "driver", "injury report", {
      value: e.injury.status, comparison: pct(e.injury.playChance),
      shift: e.preInjuryProbability !== null && e.modelProbability !== null ? points(e.modelProbability, e.preInjuryProbability) : null,
    }));
  }

  if (e.games.length) {
    const recent = e.games.slice(0, 5);
    seen.push(finding("recent_form", "observation", stat, {
      value: one(mean(recent.map((g) => g.value))), comparison: e.line, sampleSize: recent.length,
    }));
    if (e.line !== null) {
      const cleared = e.games.filter((g) => (e.direction === "under" ? g.value < e.line! : g.value >= e.line!)).length;
      seen.push(finding("line_record", "observation", stat, { value: cleared, comparison: e.line, sampleSize: e.games.length }));
    }
  } else if (e.historyGames < 4) gap("history");

  const loads = e.games.map((g) => g.workload).filter((w): w is number => w !== null);
  const recentLoad = e.recentWorkload ?? (loads.length >= 5 ? mean(loads.slice(0, 3)) : null);
  const priorLoad = e.priorWorkload ?? (loads.length >= 5 ? mean(loads.slice(3)) : null);
  if (recentLoad !== null && priorLoad !== null) {
    seen.push(finding("workload", "observation", workloadName(e.family), { value: one(recentLoad), comparison: one(priorLoad) }));
  } else gap("workload");

  if (e.sources.length >= 2) {
    const values = e.sources.map((s) => s.value);
    seen.push(finding("source_spread", "observation", stat, {
      value: one(Math.min(...values)), comparison: one(Math.max(...values)), sampleSize: values.length,
    }));
  }
  const meetings = e.opponent ? e.games.filter((g) => g.opponent === e.opponent) : [];
  if (meetings.length) {
    seen.push(finding("opponent_history", "observation", stat, {
      value: one(mean(meetings.map((g) => g.value))), sampleSize: meetings.length, extra: { opponent: e.opponent! },
    }));
  }

  if (!e.injury) gap("injury_report");
  gap("opponent_defense");
  if (e.marketPrice !== null && e.modelProbability !== null) {
    comparisons.push(finding("market_price", "comparison", stat, {
      value: pct(e.modelProbability), comparison: pct(e.marketPrice), extra: e.line === null ? undefined : { line: e.line },
    }));
  } else gap("market_price");

  drivers.sort((a, b) => Math.abs(b.shift ?? 0) - Math.abs(a.shift ?? 0));
  return {
    version: "findings-v1", player: e.player, season: e.season, week: e.week,
    family: e.family, line: e.line, direction: e.direction,
    findings: [...drivers, ...seen, ...comparisons, ...gaps],
  };
}
