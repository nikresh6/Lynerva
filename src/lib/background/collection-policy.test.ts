import { describe, expect, it } from "vitest";
import { DAY, MINUTE, EMPTY_COLLECTION_STATE, planCollection, parseCollectionState } from "./collection-policy";
const t = (s: string) => Date.parse(s);
const sun = t("2026-12-13T18:00:00Z"), late = t("2026-12-13T21:25:00Z");
describe("schedule-driven research collection", () => {
  it("allows at most one upstream attempt per rolling 24h on an off day, even after failure", () => {
    const now = t("2026-12-08T18:00:00Z");
    expect(planCollection(now, [sun], true, EMPTY_COLLECTION_STATE)).toMatchObject({ mode: "standby", marketDue: true, projectionDue: true });
    const state = { ...EMPTY_COLLECTION_STATE, lastMarketAttemptAt: now, lastProjectionAttemptAt: now };
    expect(planCollection(now + 23 * 60 * MINUTE, [sun], true, state).marketDue).toBe(false);
    expect(planCollection(now + DAY, [sun], true, state).marketDue).toBe(true);
  });
  it("uses independent cadence and respects the existing quarter-hour scheduler floor", () => {
    const now = sun - 120 * MINUTE;
    const state = { ...EMPTY_COLLECTION_STATE, lastMarketAttemptAt: now - 15 * MINUTE, lastProjectionAttemptAt: now - 15 * MINUTE };
    expect(planCollection(now, [sun, late], true, state)).toMatchObject({ mode: "pregame", marketMinutes: 15, projectionMinutes: 30, marketDue: true, projectionDue: false });
    expect(planCollection(sun - 20 * MINUTE, [sun], true, EMPTY_COLLECTION_STATE)).toMatchObject({ marketMinutes: 15, projectionMinutes: 15 });
    expect(planCollection(sun - 240 * MINUTE, [sun], true, EMPTY_COLLECTION_STATE)).toMatchObject({ marketMinutes: 30, projectionMinutes: 60 });
    expect(planCollection(sun - 420 * MINUTE, [sun], true, EMPTY_COLLECTION_STATE)).toMatchObject({ marketMinutes: 60, projectionMinutes: 120 });
  });
  it("does not treat later games as live or missing schedule as a game-free day", () => {
    expect(planCollection(sun, [sun, late], true, EMPTY_COLLECTION_STATE)).toMatchObject({ mode: "game-day", nextKickoffAt: new Date(late).toISOString() });
    expect(planCollection(late + MINUTE, [sun, late], true, EMPTY_COLLECTION_STATE)).toMatchObject({ mode: "postgame", marketDue: false });
    expect(planCollection(sun + 180 * MINUTE, [sun], true, EMPTY_COLLECTION_STATE).gradeDue).toBe(true);
    expect(planCollection(sun, [], false, EMPTY_COLLECTION_STATE)).toMatchObject({ mode: "schedule-unavailable", marketDue: false, gradeDue: false });
    expect(planCollection(sun, [], true, EMPTY_COLLECTION_STATE).mode).toBe("offseason");
  });
  it("uses Central time for evening games and rejects corrupt/future state", () => {
    const kickoff = t("2026-12-11T01:15:00Z");
    expect(planCollection(t("2026-12-10T23:15:00Z"), [kickoff], true, EMPTY_COLLECTION_STATE).mode).toBe("pregame");
    expect(parseCollectionState({ lastMarketAttemptAt: kickoff + DAY, lastProjectionAttemptAt: "invalid" }, kickoff)).toEqual(EMPTY_COLLECTION_STATE);
  });
});
