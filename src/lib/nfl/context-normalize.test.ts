import {describe,it,expect} from "vitest";
import {parseContextCsv,depthRows,snapRows,roofExposure,nullableNumber,contextCsvRows} from "./context-normalize";
describe("context source validation",()=>{
 it("parses quoted fields and preserves missing measurements",()=>{expect(parseContextCsv('a,b\n"x,y","z""q"')).toEqual([{a:"x,y",b:'z"q'}]);expect(nullableNumber("")).toBeNull();});
 it("keeps latest observed depth chart and excludes future records",()=>{const rows=parseContextCsv("dt,team,player_name,gsis_id,pos_abb,pos_slot,pos_rank\n2026-12-01T00:00:00Z,SEA,A,1,RB,1,1\n2026-12-02T00:00:00Z,SEA,B,2,RB,1,1\n2026-12-10T00:00:00Z,SEA,C,3,RB,1,1");expect(depthRows(rows,Date.parse("2026-12-03")).map(r=>r.player)).toEqual(["B"]);});
 it("rejects uncompleted and duplicate snap observations",()=>{const rows=parseContextCsv("game_id,game_type,week,team,player,pfr_player_id,position,offense_pct,offense_snaps\na,REG,1,SEA,A,p,RB,0.5,20\na,REG,1,SEA,A,p,RB,0.5,20\nb,REG,2,SEA,A,p,RB,0.8,40");expect(snapRows(rows,new Set(["a"]))).toHaveLength(1);});
 it("does not assume retractable or missing roof is closed",()=>{expect(roofExposure("closed")).toBe("sheltered");expect(roofExposure("open")).toBe("exposed");expect(roofExposure(null)).toBe("unknown");});
});

it("streams CSV across chunk boundaries without retaining full releases",async()=>{async function* chunks(){yield 'a,b\r';yield '\n"x,';yield 'y","z"';yield '"q"\r\n';}const rows=[];for await(const row of contextCsvRows(chunks()))rows.push(row);expect(rows).toEqual([{a:"x,y",b:'z"q'}]);});
