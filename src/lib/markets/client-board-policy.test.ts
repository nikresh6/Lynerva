import {describe,it,expect} from "vitest";
import {clientBoardView} from "./client-board-policy";
import type {MarketOpportunity} from "./types";
const now=Date.parse("2026-12-09T05:00:00Z"),legacy={isLive:false} as MarketOpportunity,upcoming={...legacy,scheduledKickoffAt:"2026-12-10T18:00:00Z"},live={...legacy,isLive:true};
describe("browser board regression",()=>{it("renders nonempty stale API rows even without kickoff",()=>{expect(clientBoardView({stale:true,fetchedAt:"saved",opportunities:[legacy,upcoming,live]},now)).toEqual({stale:true,opportunities:[legacy,upcoming]});});it("never treats missing kickoff as fresh",()=>{expect(clientBoardView({stale:false,fetchedAt:"saved",opportunities:[legacy,upcoming]},now).opportunities).toEqual([upcoming]);});it("keeps archived data visible on a failed refresh",()=>{expect(clientBoardView({fetchedAt:"saved",opportunities:[legacy]},now,true).opportunities).toEqual([legacy]);});});
