/**
 * How much of each limited resource is used, and what scheduled work to hold back. At 70% nonessential
 * work slows, at 85% low-priority work pauses, at 95% only essential work runs. A figure that cannot be
 * read is treated with caution, never as zero. Nothing here buys capacity.
 *
 * Default limits are the free plans' published ones (checked 2026-12-16; see docs/OPERATIONS.md).
 */
export type BudgetLevel = "normal" | "reduce" | "pause-low" | "essential-only";
export type Priority = "essential" | "normal" | "low";
export type Metric = { name: string; used: number | null; limit: number };
export type MetricState = Metric & { share: number | null; level: BudgetLevel };

type Env = Record<string, string | undefined>;
const LEVELS: BudgetLevel[] = ["normal", "reduce", "pause-low", "essential-only"];
const DEFAULT_THRESHOLDS = [70, 85, 95];

function thresholds(value?: string) {
  const parts = (value ?? "").split(",").map(Number);
  const valid = parts.length === 3 && parts.every((n, i) => n > (parts[i - 1] ?? 0) && n <= 100);
  return (valid ? parts : DEFAULT_THRESHOLDS).map((n) => n / 100);
}

export function budgetLevel(metrics: Metric[], custom?: string): { level: BudgetLevel; metrics: MetricState[] } {
  const steps = thresholds(custom);
  const states = metrics.map((metric) => {
    const share = metric.used === null ? null : metric.used / metric.limit;
    const level = share === null ? "reduce" : LEVELS[steps.filter((step) => share >= step).length]!;
    return { ...metric, share, level };
  });
  const level = LEVELS[Math.max(0, ...states.map((state) => LEVELS.indexOf(state.level)))]!;
  return { level, metrics: states };
}

const number = (value: string | undefined) => (value?.trim() && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null);
const limit = (value: string | undefined, fallback: number) => number(value) || fallback;

export function budgetMetrics(env: Env, measured: { storageBytes: number; jobSeconds: number; outboundRequests: number }): Metric[] {
  const metrics: Metric[] = [
    { name: "storage", used: measured.storageBytes, limit: limit(env.HUDDLEMARK_LIMIT_STORAGE_GB, 1) * 1e9 },
    // Wall time of jobs this month. It overstates CPU time, which errs on the safe side.
    { name: "job-compute-seconds", used: measured.jobSeconds, limit: limit(env.HUDDLEMARK_LIMIT_JOB_SECONDS, 14_400) },
    { name: "outbound-requests", used: measured.outboundRequests, limit: limit(env.HUDDLEMARK_LIMIT_OUTBOUND, 20_000) },
  ];
  // Only the database host can see these. The owner reports them; unreported counts as unknown.
  if (env.VERCEL || env.RAILWAY_PUBLIC_DOMAIN || env.RENDER) {
    const transfer = number(env.HUDDLEMARK_USAGE_TRANSFER_GB);
    metrics.push(
      { name: "db-transfer", used: transfer === null ? null : transfer * 1e9, limit: limit(env.HUDDLEMARK_LIMIT_TRANSFER_GB, 5) * 1e9 },
      { name: "db-compute-hours", used: number(env.HUDDLEMARK_USAGE_CU_HOURS), limit: limit(env.HUDDLEMARK_LIMIT_CU_HOURS, 100) },
    );
  }
  return metrics;
}
