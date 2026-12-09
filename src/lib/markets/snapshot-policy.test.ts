import { describe, it, expect } from "vitest";
import { snapshotMetadata, ACTIVE_SNAPSHOT_MS, SNAPSHOT_RETENTION_MS } from "./snapshot-policy";
const now = Date.parse("2026-12-08T20:00:00Z");
const iso = (t: number) => new Date(t).toISOString();
describe("cached market snapshot contract", () => {
  it("keeps capture time rather than relabeling an older feed as new", () => {
    const meta = snapshotMetadata(iso(now - 11 * 60_000), now, 10 * 60_000, now);
    expect(meta).toMatchObject({ status: "stale", eligible: false, ageMs: 11 * 60_000 });
  });
  it("distinguishes an expired observation from a missing observation", () => {
    expect(snapshotMetadata(iso(now - ACTIVE_SNAPSHOT_MS - 1), now - ACTIVE_SNAPSHOT_MS - 1, 600_000, now)).toMatchObject({ status: "expired", eligible: false });
    expect(snapshotMetadata(iso(now - SNAPSHOT_RETENTION_MS - 1), now - SNAPSHOT_RETENTION_MS - 1, 600_000, now).status).toBe("unavailable");
  });
  it("rejects malformed and future timestamps and honors a stale flag", () => {
    expect(snapshotMetadata("bad", now, 600_000, now).status).toBe("unavailable");
    expect(snapshotMetadata(iso(now + 120_000), now, 600_000, now).status).toBe("unavailable");
    expect(snapshotMetadata(iso(now - 500), now, 600_000, now, true).status).toBe("stale");
    expect(snapshotMetadata(iso(now - 500), now, 600_000, now)).toMatchObject({ status: "fresh", eligible: true });
  });
});
