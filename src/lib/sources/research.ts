// Provider research, from graded point-in-time projections. Pure: rows in, figures out.
// Rules: only learning-eligible captures (taken before kickoff, not rebuilt after an outage) are scored;
// providers are ranked within one statistic only; Huddlemark's forecast is derived from the providers,
// so it is compared against them and never ranked among them.
import { bootstrapMeanInterval } from "@/lib/model/eval/metrics";
import { effectiveSourceCount, errorCorrelation } from "@/lib/model/eval/source-independence";
import { normalizeLearningPlayer } from "@/lib/model/source-weighting";
import type { EvalRecord } from "@/lib/results/types";

export type ProjectionRow = { week: number; playerKey: string; statistic: string; source: string; value: number; capturedAt: number; actual: number | null; eligible: boolean };
export type WeightRow = { week: number; statistic: string; source: string; weight: number; sample: number; mae: number | null; recentMae: number | null };
export type ResearchInput = { season: number; projections: ProjectionRow[]; weights: WeightRow[]; records: EvalRecord[]; minSamples: number; generatedAt: string };

export const MIN_SHARED = 30;

export type Provider = {
  source: string; name: string; forecasts: number; players: number; firstWeek: number; lastWeek: number; firstCaptured: string; lastCaptured: string;
  mae: number; bias: number;
  /** Typical miss on the player-weeks every provider covered, so providers are compared on one population. */
  sharedMae: number | null;
  /** This provider's typical miss minus the all-provider average's on the same forecasts. Negative is better. */
  vsAverage: number | null;
  weight: number | null; weightLearned: boolean | null; weightSample: number | null;
  rank: number;
  byWeek: Array<{ week: number; mae: number; n: number }>;
};
export type WeightChange = { source: string; week: number; from: number; to: number; sample: number; learned: boolean; mae: number | null; peerMae: number | null; text: string };
export type Huddlemark = {
  n: number; mae: number; consensusMae: number; modelConsensusMae: number | null;
  /** Huddlemark's miss minus the equal-weight average's, per forecast, with a 95% interval. Negative favours Huddlemark. */
  paired: { mean: number; interval: [number, number] | null };
};
export type StatResearch = {
  id: string; label: string; unit: string; decimals: number;
  providers: Provider[]; sharedForecasts: number; rankedOn: "shared" | "own";
  consensus: { mae: number; n: number } | null;
  huddlemark: Huddlemark | null;
  correlation: { sources: string[]; matrix: Array<Array<number | null>>; effective: number | null; mean: number | null; players: number } | null;
  weeks: number[];
  weights: { weeks: number[]; series: Record<string, Array<{ week: number; weight: number; learned: boolean }>>; spread: number | null; latestWeek: number | null };
  changes: WeightChange[];
};
export type ResearchData = {
  season: number; throughWeek: number | null; eligible: number; graded: number; excluded: number; minSamples: number;
  firstCaptured: string | null; lastCaptured: string | null; generatedAt: string; statistics: StatResearch[];
};

export const SOURCE_NAMES: Record<string, string> = {
  fantasypros: "FantasyPros", numberfire: "numberFire", espn: "ESPN", cbs: "CBS Sports", rotoballer: "RotoBaller", sleeper: "Sleeper", covers: "Covers", dimers: "Dimers",
};
export const STAT_LABELS: Record<string, { label: string; unit: string; decimals: number }> = {
  passing_yards: { label: "Passing yards", unit: "yards", decimals: 1 }, rushing_yards: { label: "Rushing yards", unit: "yards", decimals: 1 },
  receiving_yards: { label: "Receiving yards", unit: "yards", decimals: 1 }, receptions: { label: "Receptions", unit: "catches", decimals: 2 },
  touchdowns: { label: "Anytime touchdowns", unit: "touchdowns", decimals: 2 }, passing_touchdowns: { label: "Passing touchdowns", unit: "touchdowns", decimals: 2 },
  passing_interceptions: { label: "Interceptions", unit: "interceptions", decimals: 2 }, rushing_touchdowns: { label: "Rushing touchdowns", unit: "touchdowns", decimals: 2 },
  receiving_touchdowns: { label: "Receiving touchdowns", unit: "touchdowns", decimals: 2 },
};

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function buildResearch(input: ResearchInput): ResearchData {
  const eligible = input.projections.filter((p) => p.eligible);
  const graded = eligible.filter((p) => p.actual !== null);
  const stats = [...new Set(graded.map((p) => p.statistic))].sort();
  const statistics: StatResearch[] = stats.map((statistic) => {
    const meta = STAT_LABELS[statistic] ?? { label: statistic, unit: "units", decimals: 1 };
    const rows = graded.filter((p) => p.statistic === statistic);
    const sources = [...new Set(rows.map((p) => p.source))].sort();
    const keyOf = (p: ProjectionRow) => `${p.week}|${p.playerKey}`;
    const byKey = new Map<string, ProjectionRow[]>();
    for (const r of rows) byKey.set(keyOf(r), [...(byKey.get(keyOf(r)) ?? []), r]);
    const averageOf = (key: string) => { const g = byKey.get(key); return g && g.length >= 2 ? mean(g.map((r) => r.value)) : null; };
    const shared = [...byKey.entries()].filter(([, g]) => new Set(g.map((r) => r.source)).size === sources.length);
    const weightRows = input.weights.filter((w) => w.statistic === statistic);
    const latestWeek = weightRows.length ? Math.max(...weightRows.map((w) => w.week)) : null;

    const providers: Provider[] = sources.map((source) => {
      const own = rows.filter((r) => r.source === source);
      const errs = own.map((r) => r.value - r.actual!);
      const paired = own.flatMap((r) => { const avg = averageOf(keyOf(r)); return avg === null ? [] : [Math.abs(r.value - r.actual!) - Math.abs(avg - r.actual!)]; });
      const sharedRows = shared.map(([, g]) => g.find((r) => r.source === source)!);
      const weeks = [...new Set(own.map((r) => r.week))].sort((a, b) => a - b);
      const w = latestWeek === null ? undefined : weightRows.find((x) => x.source === source && x.week === latestWeek);
      return {
        source, name: SOURCE_NAMES[source] ?? source, forecasts: own.length, players: new Set(own.map((r) => r.playerKey)).size,
        firstWeek: weeks[0]!, lastWeek: weeks.at(-1)!, firstCaptured: iso(Math.min(...own.map((r) => r.capturedAt))), lastCaptured: iso(Math.max(...own.map((r) => r.capturedAt))),
        mae: mean(errs.map(Math.abs)), bias: mean(errs),
        sharedMae: sharedRows.length >= MIN_SHARED ? mean(sharedRows.map((r) => Math.abs(r.value - r.actual!))) : null,
        vsAverage: paired.length >= MIN_SHARED ? mean(paired) : null,
        weight: w ? w.weight : null, weightLearned: w ? w.sample >= input.minSamples : null, weightSample: w ? w.sample : null,
        rank: 0,
        byWeek: weeks.map((wk) => { const g = own.filter((r) => r.week === wk); return { week: wk, mae: mean(g.map((r) => Math.abs(r.value - r.actual!))), n: g.length }; }),
      };
    });
    const rankedOn: "shared" | "own" = shared.length >= MIN_SHARED ? "shared" : "own";
    providers.sort((a, b) => (rankedOn === "shared" ? a.sharedMae! - b.sharedMae! : a.mae - b.mae));
    providers.forEach((p, i) => { p.rank = i + 1; });

    const consensusRows = [...byKey.entries()].flatMap(([key, g]) => { const avg = averageOf(key); return avg === null ? [] : [Math.abs(avg - g[0]!.actual!)]; });
    const consensus = consensusRows.length >= MIN_SHARED ? { mae: mean(consensusRows), n: consensusRows.length } : null;

    // Huddlemark's frozen forecast against the equal-weight average, on markets with a box score.
    const hmRows = input.records.flatMap((r) => {
      if (r.family !== statistic || r.actual === null || r.modelProjection === null) return [];
      const avg = averageOf(`${r.week}|${normalizeLearningPlayer(r.subject)}`);
      if (avg === null) return [];
      return [{ hm: Math.abs(r.modelProjection - r.actual), cons: Math.abs(avg - r.actual), mc: r.consensusProjection === null ? null : Math.abs(r.consensusProjection - r.actual) }];
    });
    const diffs = hmRows.map((r) => r.hm - r.cons);
    const mcRows = hmRows.flatMap((r) => (r.mc === null ? [] : [r.mc]));
    const huddlemark: Huddlemark | null = hmRows.length >= MIN_SHARED ? {
      n: hmRows.length, mae: mean(hmRows.map((r) => r.hm)), consensusMae: mean(hmRows.map((r) => r.cons)), modelConsensusMae: mcRows.length === hmRows.length ? mean(mcRows) : null,
      paired: { mean: mean(diffs), interval: bootstrapMeanInterval(diffs, 1_000) },
    } : null;

    const corr = errorCorrelation(rows.map((r) => ({ key: keyOf(r), source: r.source, error: r.value - r.actual! })), sources);
    const off = corr.matrix.flatMap((row, i) => row.filter((v, j) => i < j && v !== null) as number[]);
    const correlation = sources.length >= 2 && off.length ? { sources, matrix: corr.matrix.map((row) => row.map((v) => (v === null ? null : Math.round(v * 100) / 100))), effective: effectiveSourceCount(corr.matrix), mean: mean(off), players: shared.length } : null;

    // Weights: stored rows only. A row built on fewer than minSamples graded forecasts is the default, not learned.
    const weeks = [...new Set(weightRows.map((w) => w.week))].sort((a, b) => a - b);
    const series: StatResearch["weights"]["series"] = {};
    for (const w of weightRows.sort((a, b) => a.week - b.week)) (series[w.source] ??= []).push({ week: w.week, weight: w.weight, learned: w.sample >= input.minSamples });
    const latest = weightRows.filter((w) => w.week === latestWeek).map((w) => w.weight);
    const changes: WeightChange[] = [];
    for (const [source, s] of Object.entries(series)) {
      for (let i = 1; i < s.length; i += 1) {
        const a = s[i - 1]!, b = s[i]!;
        if (Math.abs(b.weight - a.weight) < 0.005) continue;
        const row = weightRows.find((w) => w.source === source && w.week === b.week)!;
        const peers = weightRows.filter((w) => w.week === b.week && w.source !== source && w.mae !== null).map((w) => w.mae!);
        const peerMae = peers.length ? mean(peers) : null;
        const name = SOURCE_NAMES[source] ?? source;
        const head = `${name}'s weight on ${meta.label.toLowerCase()} moved from ${(a.weight * 100).toFixed(1)}% to ${(b.weight * 100).toFixed(1)}% in the week ${b.week} table.`;
        const text = row.sample < input.minSamples
          ? `${head} Only ${row.sample} graded forecasts were behind it, under the ${input.minSamples} needed, so this is the default weight and not a learned one.`
          : row.mae !== null && peerMae !== null
            ? `${head} Its stored typical miss was ${row.mae.toFixed(meta.decimals)} ${meta.unit} over ${row.sample} graded forecasts, against ${peerMae.toFixed(meta.decimals)} for the other providers.`
            : `${head} It rests on ${row.sample} graded forecasts. No stored miss is available to explain the move.`;
        changes.push({ source, week: b.week, from: a.weight, to: b.weight, sample: row.sample, learned: row.sample >= input.minSamples, mae: row.mae, peerMae, text });
      }
    }
    changes.sort((x, y) => Math.abs(y.to - y.from) - Math.abs(x.to - x.from));
    return {
      id: statistic, label: meta.label, unit: meta.unit, decimals: meta.decimals, providers, sharedForecasts: shared.length, rankedOn, consensus, huddlemark, correlation,
      weeks: [...new Set(rows.map((r) => r.week))].sort((a, b) => a - b),
      weights: { weeks, series, spread: latest.length ? Math.max(...latest) - Math.min(...latest) : null, latestWeek },
      changes: changes.slice(0, 4),
    };
  });
  const captured = eligible.map((p) => p.capturedAt);
  return {
    season: input.season, throughWeek: graded.length ? Math.max(...graded.map((p) => p.week)) : null,
    eligible: eligible.length, graded: graded.length, excluded: input.projections.length - eligible.length, minSamples: input.minSamples,
    firstCaptured: captured.length ? iso(Math.min(...captured)) : null, lastCaptured: captured.length ? iso(Math.max(...captured)) : null,
    generatedAt: input.generatedAt, statistics,
  };
}
