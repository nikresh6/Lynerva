import {describe,it,expect} from "vitest";
import {researchEvents,chooseResearchEvent,validTopics} from "./policy";
const now=Date.parse("2026-12-08T18:00:00Z");
const base={marketAt:"2026-12-08T17:50:00Z",marketStoredAt:"2026-12-08T17:51:00Z",nextKickoff:"2026-12-08T20:00:00Z",settledAt:null,reportAt:null};
describe("research update preferences",()=>{
 it("requires recent saved data and upcoming kickoff",()=>{expect(researchEvents(base,now).map(e=>e.kind)).toContain("pregame");expect(researchEvents({...base,marketAt:"2026-12-08T16:00:00Z"},now).map(e=>e.kind)).not.toContain("pregame");expect(researchEvents({...base,nextKickoff:"2026-12-08T17:00:00Z"},now).map(e=>e.kind)).not.toContain("pregame");});
 it("honors topics and dedup",()=>{const events=researchEvents(base,now),p=events.find(e=>e.kind==="pregame")!;expect(chooseResearchEvent(events,1,{})).toEqual(p);expect(chooseResearchEvent(events,1,{pregame:p.id})).toBeNull();expect(chooseResearchEvent(events,8,{})?.kind).toBe("status");expect(validTopics(0)).toBe(false);expect(validTopics(16)).toBe(false);});
 it("prioritizes recorded results",()=>{expect(chooseResearchEvent(researchEvents({...base,settledAt:"2026-12-08T17:00:00Z"},now),3,{})?.kind).toBe("results");});
});
