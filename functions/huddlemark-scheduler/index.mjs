// Existing Neon scheduler, authenticated dispatch only. No public read triggers collection.
// Use the public production domain, not a team/deployment alias.
const origin = "https://huddlemark.vercel.app";
const routes = new Map([
  ["/markets", "/api/cron/markets"],
  ["/nflverse", "/api/cron/nflverse"],
  ["/scorecards", "/api/cron/scorecards"],
  ["/grading", "/api/cron/grading"],
]);
export default {
  async fetch(request) {
    const path = new URL(request.url).pathname;
    const route = routes.get(path);
    if (!route || request.method !== "POST" || !request.headers.get("x-neon-trigger-invocation-id")) {
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }
    const secret = process.env.CRON_SECRET;
    if (!secret) return Response.json({ error: "Scheduler not configured" }, { status: 503 });
    try {
      const reply = await fetch(new URL(route, origin), {
        headers: { Accept: "application/json", Authorization: `Bearer ${secret}` },
        redirect: "error",
        signal: AbortSignal.timeout(60_000),
      });
      if (!reply.ok) {
        console.error("[huddlemark-scheduler] failed", route, reply.status, reply.headers.get("x-vercel-error") ?? "no-platform-code");
        // Acknowledge the trigger, not the failed upstream job. The next
        // scheduled heartbeat retries at the existing cadence, not a retry storm.
        return Response.json({ ok: false, job: route, status: reply.status, retry: "next-scheduled-tick" });
      }
      const result = await reply.json();
      if((path==="/markets"||path==="/scorecards")&&(reply.status!==202||result.accepted!==true)){
        console.error("[huddlemark-scheduler] unexpected acknowledgment",route,reply.status);
        return Response.json({ok:false,job:route,status:reply.status,retry:"next-scheduled-tick"});
      }
      console.info("[huddlemark-scheduler] dispatch acknowledged", route, reply.status, result.accepted ?? null);
      return Response.json({ ok: true, job: route, status: reply.status });
    } catch (error) {
      console.error("[huddlemark-scheduler] failed", route, String(error));
      return Response.json({ ok: false, job: route, retry: "next-scheduled-tick" });
    }
  },
};
