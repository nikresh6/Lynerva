import type { SourcePerformance } from "@/lib/read/sources";

const names = ["Sample source A", "Sample source B", "Sample source C", "Sample source D"];
// statistic -> [mean miss, weight, previous weight] per source
const table: Record<string, Array<[number, number, number]>> = {
  passing_yards: [[24.6, 0.31, 0.24], [27.1, 0.23, 0.24], [31.8, 0.15, 0.2], [26.0, 0.31, 0.32]],
  receiving_yards: [[22.4, 0.2, 0.22], [19.9, 0.34, 0.3], [21.3, 0.26, 0.26], [24.0, 0.2, 0.22]],
  receptions: [[1.7, 0.22, 0.24], [1.6, 0.25, 0.25], [1.4, 0.35, 0.3], [1.9, 0.18, 0.21]],
};

export const samplePerformance = {
  season: 2026,
  coverageWeek: 2,
  sources: names.map((name, index) => ({ id: `hm-sample-data-source-${index}`, name })),
  rows: Object.entries(table).flatMap(([statistic, entries]) =>
    entries.map(([meanAbsoluteError, weight, previousWeight], index) => ({
      source: `hm-sample-data-source-${index}`, statistic, supported: true,
      learningSampleSize: 48, meanAbsoluteError, weight, baselineWeight: 0.25, previousWeight,
    }))),
} as unknown as SourcePerformance;
