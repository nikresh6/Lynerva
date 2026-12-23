// Point-in-time rules for Phase 11 research. Pure: no database, no clock, no network.
export { isQuarantinedAt } from "../quarantine-window";

export type StoredProjection = { projected: number; capturedAt: number; latestProjected: number | null; latestCapturedAt: number | null };

/**
 * The value a source showed before the cutoff. A row keeps its first and its latest
 * capture; a revision made at or after kickoff is never used.
 */
export function pointInTimeProjection(row: StoredProjection, cutoff: number): { value: number; observedAt: number } | null {
  if (row.latestProjected !== null && row.latestCapturedAt !== null && row.latestCapturedAt < cutoff) {
    return { value: row.latestProjected, observedAt: row.latestCapturedAt };
  }
  return row.capturedAt < cutoff ? { value: row.projected, observedAt: row.capturedAt } : null;
}

export type Fold<T> = { week: number; cutoff: number; train: T[]; test: T[] };

/**
 * Walk-forward folds by week. Every training outcome must be known before the
 * earliest cutoff in the test week, or the fold throws.
 */
export function chronologicalFolds<T>(rows: T[], o: { weekOf: (r: T) => number; cutoffOf: (r: T) => number; outcomeAt: (r: T) => number; minTrainWeeks: number }): Fold<T>[] {
  const weeks = [...new Set(rows.map(o.weekOf))].sort((a, b) => a - b);
  const folds: Fold<T>[] = [];
  weeks.forEach((week, i) => {
    if (i < o.minTrainWeeks) return;
    const test = rows.filter((r) => o.weekOf(r) === week);
    const train = rows.filter((r) => o.weekOf(r) < week);
    const cutoff = Math.min(...test.map(o.cutoffOf));
    const late = train.find((r) => o.outcomeAt(r) >= cutoff);
    if (late) throw new Error(`Leak: a week ${o.weekOf(late)} training outcome is not known before the week ${week} cutoff`);
    folds.push({ week, cutoff, train, test });
  });
  return folds;
}

/** One row per underlying outcome (alternative lines and duplicate keys share one result). */
export function dedupeOutcomes<T>(rows: T[], keyOf: (r: T) => string): T[] {
  const seen = new Set<string>();
  return rows.filter((r) => {
    const k = keyOf(r);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
