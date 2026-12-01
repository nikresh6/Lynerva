// Railway-free scheduler. Market refresh uses the same bounded, leased
// maintenance path as the browser. No secret is sent to the public read route.
const origin = "https://huddlemark-nik-s-projects-858335de.vercel.app";
const routes = new Map([
  ["/markets", "/api/markets"],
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
    const publicRead = path === "/markets";
    if (!publicRead && !secret) return Response.json({ error: "Scheduler not configured" }, { status: 503 });
    try {
      const reply = await fetch(new URL(route, origin), {
        headers: publicRead ? { Accept: "application/json" } : { Authorization: `Bearer ${secret}` },
        redirect: "error",
        signal: AbortSignal.timeout(60_000),
      });
      if (!reply.ok) {
        console.error("[huddlemark-scheduler] failed", route, reply.status);
        return Response.json({ ok: false, job: route, status: reply.status }, { status: 502 });
      }
      const result = await reply.json();
      if (publicRead) {
        console.info("[huddlemark-scheduler] board warm request", result.fetchedAt, result.stale, result.displayedCount);
      } else {
        console.info("[huddlemark-scheduler] succeeded", route, reply.status);
      }
      return Response.json({ ok: true, job: route, status: reply.status });
    } catch (error) {
      console.error("[huddlemark-scheduler] failed", route, String(error));
      return Response.json({ ok: false, job: route }, { status: 502 });
    }
  },
};
