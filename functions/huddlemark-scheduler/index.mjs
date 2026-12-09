// Existing Neon scheduler, authenticated dispatch only. No public read triggers collection.
const origin = "https://huddlemark-nik-s-projects-858335de.vercel.app";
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
        console.error("[huddlemark-scheduler] failed", route, reply.status);
        return Response.json({ ok: false, job: route, status: reply.status }, { status: 502 });
      }
      const result = await reply.json();
      console.info("[huddlemark-scheduler] dispatch acknowledged", route, reply.status, result.accepted ?? null);
      return Response.json({ ok: true, job: route, status: reply.status });
    } catch (error) {
      console.error("[huddlemark-scheduler] failed", route, String(error));
      return Response.json({ ok: false, job: route }, { status: 502 });
    }
  },
};
