import { describe, expect, it } from "vitest";
import { projectSleeperPpr } from "./fantasy-points";
describe("Sleeper PPR", () => {
  it("retains native Sleeper points", () => expect(projectSleeperPpr({fantasyPpr:19.64})).toBe(19.64));
  it("counts interceptions at minus one", () => expect(projectSleeperPpr({position:"QB",passingYards:250,passingTouchdowns:2,passingInterceptions:1,rushingYards:20,rushingTouchdowns:0,fumblesLost:.5})).toBeCloseTo(18));
  it("combines receiving and rushing", () => expect(projectSleeperPpr({position:"RB",rushingYards:70,rushingTouchdowns:.5,receptions:4,receivingYards:30,receivingTouchdowns:.2,fumblesLost:.1})).toBeCloseTo(18));
  it("rejects incomplete QB data", () => expect(projectSleeperPpr({position:"QB",passingYards:250})).toBeNull());
  it("accounts for kicker misses", () => expect(projectSleeperPpr({position:"K",fieldGoalsUnder40:1,fieldGoals40To49:1,fieldGoals50Plus:1,fieldGoalsMissed:1,extraPointsMade:2,extraPointsMissed:1})).toBe(12));
});
