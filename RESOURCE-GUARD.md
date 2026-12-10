# Huddlemark resource guard

This branch starts at recovery commit 4f6ba0d. No production deployment or database changes are required to review it.

- The branch's Vercel Git deployment is disabled in vercel.json.
- Public board reads use the existing stored snapshot. Cache public anonymous pages for 60 seconds live, 120 seconds pregame, and 60 seconds for explicitly stale snapshots. Detail and personalized query paths retain private caching rules.
- Visible board polling is 60 seconds live and five minutes pregame. Failures back off, and full-feed automatic retries are capped. Manual refresh remains available.
- One-shot off-platform worker uses existing database leases and the same prediction persistence path; a four-minute deadline bounds each invocation.
- Existing Vercel scheduled jobs continue by default. Never set HUDDLEMARK_EXTERNAL_WORKER=true until all four external tasks have run successfully, a fresh nonempty board is verified, and the external scheduling cadence is verified. When enabled, old authorized Vercel job endpoints acknowledge requests without running expensive tasks. Remove the redundant external heartbeat calls only after cutover.
- Run npm ci, npm run typecheck, npm test, and npm run build in CI or a local environment. Do not test with production database credentials in a preview. Verify the worker against a separate database first.
- External hosting must be selected against actual free-plan limits. The worker is not deployed or scheduled by this branch. It requires its own securely configured database credentials. No credentials have been copied.
- For production cutover: run the external worker, verify publication/scorecard lock/settlement/ingestion, stage one build, smoke-test the board, then promote only the verified deployment. Roll back the deployment and revert the external-worker flag if the feed becomes stale. Do not pause the site.
