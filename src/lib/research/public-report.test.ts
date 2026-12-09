import {describe,it,expect} from "vitest";
import {publicWeek,publicContext,reportRef,reportPath} from "./public-report";
describe("public report allowlist",()=>{
 const at="2026-12-08T18:00:00Z";
 it("rejects arbitrary paths, malformed dates and invalid weeks",()=>{expect(reportRef("week","../../tracker")).toBeNull();expect(reportRef("week","2026-week-23")).toBeNull();expect(reportRef("context","2026-02-30")).toBeNull();expect(reportPath(reportRef("week","2026-week-13")!)).toBe("/research/week/2026-week-13");});
 it("shares only aggregate scorecard evidence, never arbitrary embedded user or market records",()=>{const ref=reportRef("week","2026-week-13")!,s={total:2,pending:0,excluded:0,metrics:{count:2,hits:1,expectedHits:1.5,brier:.2,logLoss:.6},userId:"private-account",endpoint:"private-push"};const value=publicWeek(ref,at,{key:ref.key,frozen:s,recovered:{...s,total:0,metrics:{count:0,hits:0}},notes:"private-notes",picks:[{title:"private-tracker"}]});expect(value?.metrics[0]?.value).toBe("2");expect(JSON.stringify(value)).not.toContain("private-");});
 it("only accepts dated shadow research reports",()=>{const ref=reportRef("context","2026-12-08")!,p={mode:"shadow-only",total:3,settled:2,comparison:{rows:1,games:1,baselineBrier:.2,challengerBrier:.1},raw:"private-account"};expect(publicContext(ref,at,p)?.metrics[0]?.value).toBe("3");expect(JSON.stringify(publicContext(ref,at,p))).not.toContain("private-account");expect(publicContext(ref,at,{...p,mode:"production"})).toBeNull();});
});
