import {describe,it,expect} from "vitest";
import {safePushEndpoint,isDeliveryWindow,digestEvent} from "./policy";
describe("notification delivery policy",()=>{
 it("restricts outbound requests to known push services",()=>{expect(safePushEndpoint("https://fcm.googleapis.com/fcm/send/token")).toBe(true);expect(safePushEndpoint("https://web.push.apple.com/Q")).toBe(true);for(const url of ["http://localhost/x","https://fcm.googleapis.com.evil.test/fcm/send/x","https://fcm.googleapis.com:444/fcm/send/x","https://user@fcm.googleapis.com/fcm/send/x","https://169.254.169.254/x"])expect(safePushEndpoint(url)).toBe(false);});
 it("respects local quiet hours",()=>{const t=Date.parse("2026-12-08T15:00:00Z");expect(isDeliveryWindow(t,"America/Chicago")).toBe(true);expect(isDeliveryWindow(t,"Pacific/Honolulu")).toBe(false);expect(isDeliveryWindow(t,"bad")).toBe(false);});
 it("distinguishes recent reports from stale and missing reports",()=>{const t=Date.parse("2026-12-08T15:00:00Z");expect(digestEvent("2026-12-08T12:00:00Z",t).kind).toBe("digest");expect(digestEvent("2026-12-01T12:00:00Z",t).kind).toBe("status");expect(digestEvent(null,t).id).toBe("status:no-report");});
});
