/**
 * The model results page's data: a compact digest of the committed evaluation reports
 * (docs/eval/phase14) plus prospective tracking counts. Built by the weekly job, never by a page.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Counting, Family } from "./types";
import { FAMILY_STATS } from "./types";

export type Metrics = { n: number; logScore: number; crps: number; mae: number; bias: number; c80: number };
export type PeriodResult = {
  period: string;
  published: Metrics; baseline: Metrics; opportunity: Metrics;
  /** Opportunity model minus the best baseline, mean log score per forecast, with a game-resampled 95 percent interval. */
  gain: { value: number; lo: number; hi: number; games: number } | null;
};
export type StatPerformance = {
  stat: Counting; family: Family; published: string; baseline: string; periods: PeriodResult[];
  reliability: { line: number; bins: { p: number; observed: number; n: number }[] } | null;
};
export type ModelPerformance = {
  model: string; protocol: string; builtAt: string; fittedOn: string;
  stats: StatPerformance[];
  availability: { period: string; model: number; statusOnly: number; n: number }[];
  prospective: { frozen: number; settled: number; inactive: number; weeks: number[] };
};

type Summary = { n: number; logScore: number; crps: number; mae: number; bias: number; coverage: { c80: number }; lines: { line: number; reliability: { p: number; observed: number; n: number }[] }[] };
type Test = { candidate: string; against: string; logScoreDiff: number; ci95: [number, number]; games: number };
type PeriodReport = { results: Record<string, Record<string, { primary: Summary }>>; decisions?: Record<string, { bestBaseline: string; tests: Test[] }>; sameRuleOnHoldout?: Record<string, { bestBaseline: string; tests: Test[] }>; availability: { n: number; model: { logLoss: number }; statusOnly: { logLoss: number } } };

const metrics = (s: Summary | undefined): Metrics => ({
  n: s?.n ?? 0, logScore: s?.logScore ?? 0, crps: s?.crps ?? 0, mae: s?.mae ?? 0, bias: s?.bias ?? 0, c80: s?.coverage.c80 ?? 0,
});
const r = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;
const rm = (m: Metrics): Metrics => ({ n: m.n, logScore: r(m.logScore), crps: r(m.crps), mae: r(m.mae, 2), bias: r(m.bias, 2), c80: r(m.c80) });

/** Only what the results page reads. The full reports stay in .huddlemark-local/phase14/research and are not committed. */
export function slimReport(full: unknown): unknown {
  const metric = (s: Summary) => ({ n: s.n, logScore: s.logScore, crps: s.crps, mae: s.mae, bias: s.bias, coverage: { c80: s.coverage.c80 }, lines: s.lines.slice(0, 1).map((l) => ({ line: l.line, reliability: l.reliability })) });
  const period = (r: PeriodReport) => ({
    results: Object.fromEntries(Object.entries(r.results).map(([stat, by]) => [stat, Object.fromEntries(Object.entries(by).map(([model, v]) => [model, { primary: metric(v.primary) }]))])),
    ...(r.decisions ? { decisions: r.decisions } : {}), ...(r.sameRuleOnHoldout ? { sameRuleOnHoldout: r.sameRuleOnHoldout } : {}), availability: r.availability,
  });
  const f = full as Partial<PeriodReport> & { holdoutA?: PeriodReport; holdoutB?: PeriodReport };
  if (f.holdoutA && f.holdoutB) return { ...f, holdoutA: period(f.holdoutA), holdoutB: period(f.holdoutB) };
  return { ...f, ...period(f as PeriodReport) };
}

export function buildPerformance(dir = join(process.cwd(), "docs", "eval", "phase14"), prospective: ModelPerformance["prospective"], now = new Date()): ModelPerformance | null {
  const vPath = join(dir, "validation.json");
  const hPath = join(dir, "holdout.json");
  if (!existsSync(vPath) || !existsSync(hPath)) return null;
  const v = JSON.parse(readFileSync(vPath, "utf8")) as PeriodReport & { model: string; protocol: string };
  const h = JSON.parse(readFileSync(hPath, "utf8")) as { published: Record<Counting, string>; fittedOn: string; holdoutA: PeriodReport; holdoutB: PeriodReport };
  const periods: [string, PeriodReport, Record<string, { bestBaseline: string; tests: Test[] }>][] = [
    ["Validation, 2023 and 2024", v, v.decisions!],
    ["Holdout, 2025", h.holdoutA, h.holdoutA.sameRuleOnHoldout!],
    ["Holdout, 2026 weeks 1 to 14", h.holdoutB, h.holdoutB.sameRuleOnHoldout!],
  ];
  const stats: StatPerformance[] = [];
  for (const family of ["receiving", "rushing", "passing"] as Family[]) {
    for (const stat of FAMILY_STATS[family]!) {
      const published = h.published[stat];
      const baseline = v.decisions![stat]!.bestBaseline;
      const rel = h.holdoutA.results[stat]?.[published]?.primary.lines[0];
      stats.push({
        stat, family, published, baseline,
        reliability: rel ? { line: rel.line, bins: rel.reliability } : null,
        periods: periods.map(([period, rep, dec]) => {
          const res = rep.results[stat]!;
          const t = dec[stat]?.tests.find((x) => x.candidate === "I1");
          return {
            period, published: rm(metrics(res[published]?.primary)), baseline: rm(metrics(res[baseline]?.primary)), opportunity: rm(metrics(res.I1?.primary)),
            gain: t ? { value: r(t.logScoreDiff, 4), lo: r(t.ci95[0], 4), hi: r(t.ci95[1], 4), games: t.games } : null,
          };
        }),
      });
    }
  }
  return {
    model: v.model, protocol: v.protocol, builtAt: now.toISOString(), fittedOn: h.fittedOn, stats, prospective,
    availability: periods.map(([period, rep]) => ({ period, model: r(rep.availability.model.logLoss, 4), statusOnly: r(rep.availability.statusOnly.logLoss, 4), n: rep.availability.n })),
  };
}
