import { afterEach, describe, expect, it, vi } from "vitest";
import { metricCount, newJobScope, providerBucket, runInJobScope, telemetrySlot, trackedFetch } from "./metrics";
afterEach(() => vi.unstubAllGlobals());
describe("bounded per-job metrics", () => {
  it("keeps concurrent jobs isolated and counts only actual HTTP calls", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string) => new Response(null, { status: input.includes("sleeper") ? 429 : 200 })));
    const a = newJobScope(), b = newJobScope();
    await Promise.all([
      runInJobScope(a, async () => { await trackedFetch("https://external-api.kalshi.com/path?secret=x"); metricCount("cacheHits"); }),
      runInJobScope(b, async () => { await trackedFetch("https://api.sleeper.com/path"); }),
    ]);
    expect(a.metrics.providers.kalshi).toMatchObject({ requests: 1, ok: 1, errors: 0 });
    expect(b.metrics.providers.sleeper).toMatchObject({ requests: 1, errors: 1, rateLimited: 1 });
    expect(a.metrics.counters.cacheHits).toBe(1);
    expect(b.metrics.counters.cacheHits).toBeUndefined();
    expect(JSON.stringify(a.metrics)).not.toContain("secret");
  });
  it("bounds retention by reusing a slot after seven days and hides unknown hosts", () => {
    expect(telemetrySlot(60000)).toBe(telemetrySlot(60000 + 7 * 86400000));
    expect(providerBucket("https://private.example/path?token=secret")).toBe("other");
  });
});
