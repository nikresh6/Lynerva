// Versioned learning registry (Phase 11). Learning is a controlled process:
// the research runner proposes, a person commits a registry change, and only the
// single active entry per component may reach production. Experimental entries are
// never returned by activeEntry. Historical predictions keep the version they were
// made with; a new entry affects future predictions only.

export type Component = "source-weighting" | "context" | "distribution" | "calibration" | "grade" | "strategy";
export type Status = "active" | "experimental" | "rejected" | "retired";

export type RegistryEntry = {
  id: string;
  component: Component;
  status: Status;
  method: string;
  trainingWindow: { season: number; fromWeek: number; toWeek: number } | null;
  sampleSize: number;
  decidedAt: string;
  reason: string;
  /** Path of the machine-readable evaluation report behind the decision. */
  report?: string;
  params?: Record<string, unknown>;
};
export type Registry = { entries: RegistryEntry[] };

export function activeEntry(reg: Registry, component: Component): RegistryEntry {
  const active = reg.entries.filter((e) => e.component === component && e.status === "active");
  if (active.length !== 1) throw new Error(`Registry must have exactly one active ${component} entry, found ${active.length}`);
  return active[0]!;
}

/** Returns a new registry with `toId` active and the current active entry retired. Nothing is deleted. */
export function rollback(reg: Registry, component: Component, toId: string, at: string, reason: string): Registry {
  const target = reg.entries.find((e) => e.id === toId && e.component === component);
  if (!target) throw new Error(`No ${component} entry ${toId}`);
  if (target.status !== "retired" && target.status !== "active") throw new Error(`Cannot roll back to a ${target.status} entry`);
  const current = activeEntry(reg, component);
  return {
    entries: reg.entries.map((e) =>
      e.id === toId ? { ...e, status: "active", decidedAt: at, reason: `Rolled back: ${reason}` }
        : e.id === current.id && e.id !== toId ? { ...e, status: "retired", decidedAt: at, reason: `Retired by rollback to ${toId}` }
          : e),
  };
}

/**
 * Promotion criteria, fixed on 2026-12-16 before any Phase 11 candidate was scored.
 * Loss is the metric of the component (absolute error, log loss); negative diff is better.
 */
export const PROMOTION_CRITERIA = {
  minOutcomes: 300,
  minGames: 20,
  /** The candidate must be at least this much better, relative to the baseline loss. */
  minRelativeGain: 0.01,
  /** Share of test weeks in which the candidate must be no worse. */
  minWeeksBetterShare: 2 / 3,
} as const;

export type PromotionEvidence = {
  matched: boolean; n: number; games: number;
  meanDiff: number; interval: [number, number] | null; relative: number;
  weeksBetter: number; weeks: number;
};
export type PromotionDecision = { decision: "promote" | "reject" | "inconclusive"; reasons: string[] };

export function decidePromotion(e: PromotionEvidence): PromotionDecision {
  const c = PROMOTION_CRITERIA;
  if (!e.matched) return { decision: "reject", reasons: ["Candidate and baseline were not scored on the same outcomes."] };
  // Fail closed: evidence that is not a finite number never promotes anything.
  if (![e.meanDiff, e.relative, ...(e.interval ?? [])].every(Number.isFinite)) return { decision: "reject", reasons: ["The evidence contains a missing or non-finite value."] };
  if (e.meanDiff > 0) return { decision: "reject", reasons: ["Worse than the baseline on average."] };
  const reasons: string[] = [];
  if (e.n < c.minOutcomes) reasons.push(`Only ${e.n} outcomes; ${c.minOutcomes} required.`);
  if (e.games < c.minGames) reasons.push(`Only ${e.games} games; ${c.minGames} required.`);
  if (!e.interval || e.interval[1] >= 0) reasons.push("The 95% interval of the difference includes zero.");
  if (-e.relative < c.minRelativeGain) reasons.push(`Gain under ${c.minRelativeGain * 100}% of the baseline loss.`);
  if (e.weeks === 0 || e.weeksBetter / e.weeks < c.minWeeksBetterShare) reasons.push(`Better in ${e.weeksBetter} of ${e.weeks} test weeks.`);
  return reasons.length ? { decision: "inconclusive", reasons } : { decision: "promote", reasons: ["Every promotion criterion holds."] };
}

const WRITE = /\b(insert|update|delete|merge|drop|truncate|alter|create|grant|revoke|copy|vacuum|reindex|cluster|comment)\b/i;

/** The research runner only reads. Any statement that could write is refused. */
export function assertReadOnlySql(text: string): void {
  if (WRITE.test(text)) throw new Error(`Research queries are read-only: refused "${text.slice(0, 40)}"`);
}
