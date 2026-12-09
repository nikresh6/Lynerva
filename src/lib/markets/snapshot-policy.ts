// Retention and quote eligibility are separate. The last durable observation can
// remain inspectable without implying the quotes are current or executable.
export const ACTIVE_SNAPSHOT_MS = 35 * 60_000;
export const SNAPSHOT_RETENTION_MS = 48 * 60 * 60_000;
export const CLOCK_SKEW_MS = 60_000;
export type SnapshotStatus = "fresh" | "stale" | "expired" | "unavailable";
export type SnapshotMetadata = {
  status: SnapshotStatus;
  asOf: string | null;
  storedAt: string | null;
  ageMs: number | null;
  eligible: boolean;
};
export function snapshotMetadata(asOf: string | null, storedAt: number, maxAgeMs: number, now = Date.now(), flaggedStale = false): SnapshotMetadata {
  const capture = asOf ? Date.parse(asOf) : NaN;
  if (!Number.isFinite(capture) || !Number.isFinite(storedAt) || storedAt <= 0 ||
      capture > now + CLOCK_SKEW_MS || storedAt > now + CLOCK_SKEW_MS ||
      capture > storedAt + CLOCK_SKEW_MS || now - storedAt > SNAPSHOT_RETENTION_MS) {
    return { status: "unavailable", asOf: null, storedAt: null, ageMs: null, eligible: false };
  }
  const ageMs = Math.max(0, now - Math.min(capture, storedAt));
  const status = ageMs > ACTIVE_SNAPSHOT_MS ? "expired" : flaggedStale || ageMs >= maxAgeMs ? "stale" : "fresh";
  return { status, asOf: new Date(capture).toISOString(), storedAt: new Date(storedAt).toISOString(), ageMs, eligible: status === "fresh" };
}
