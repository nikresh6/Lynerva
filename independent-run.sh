#!/usr/bin/env bash
# Cloud worker: only the independent nflverse research pipeline. No market or projection-provider job.
set -euo pipefail
umask 077
: "${DATABASE_URL:?Set the isolated worker database URL in GitHub Actions secrets}"
export HUDDLEMARK_WORKER=github-actions
export HUDDLEMARK_MODE=collection
export HUDDLEMARK_AUDIENCE=private
export HUDDLEMARK_COLLECT_REMOTE=1
export HUDDLEMARK_KALSHI_LIVE=0
export HUDDLEMARK_KALSHI_HISTORY=0
export HUDDLEMARK_SOURCES=nflverse-release-index,nflverse-players,nflverse-schedules,nflverse-player-stats,nflverse-team-stats,nflverse-weekly-rosters,nflverse-injuries,nflverse-pbp
unset HUDDLEMARK_OFFLINE
# Hard destination guard: never connect to the original database, an arbitrary host,
# or a database with a privileged owner role. No credentials are printed.
node --input-type=module <<'JS'
const url = new URL(process.env.DATABASE_URL);
if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
    !url.hostname.endsWith('.neon.tech') ||
    decodeURIComponent(url.pathname) !== '/huddlemark_worker' ||
    decodeURIComponent(url.username) !== 'huddlemark_worker_job' ||
    url.searchParams.get('sslmode') !== 'require') {
  throw Error('Refusing: expected a dedicated TLS Neon huddlemark_worker database and restricted worker role.');
}
JS
# One run after the previous games finish; no host-side service or frequent polling.
# Non-zero exit codes stop the run. Jobs' database leases prevent overlapping writes.
npm run job -- nflverse-history
node --conditions=react-server --import tsx scripts/history-build.ts
npm run job -- independent-forecasts
# This additionally updates the context-based forecast using fresh injury/roster data, if available.
npm run job -- intel-reissue
# No fake successes: report the real immutable records and assert restricted tables are empty.
node --input-type=module <<'JS'
import postgres from 'postgres';
const sql = postgres(process.env.DATABASE_URL, {max:1,connect_timeout:15});
try {
  const [restricted] = await sql`SELECT
    (SELECT count(*) FROM market_price_snapshots) AS market_prices,
    (SELECT count(*) FROM market_settlements) AS market_settlements,
    (SELECT count(*) FROM source_projections) AS outside_projections,
    (SELECT count(*) FROM paper_decisions) AS paper_decisions`;
  if(Object.values(restricted).some(n=>Number(n)!==0)) throw Error('Restricted data found; stop the worker and inspect destination.');
  const [counts] = await sql`SELECT
    (SELECT count(*) FROM prospective_forecasts WHERE category='prospective' AND recorded_at < cutoff_at) AS prospective,
    (SELECT count(*) FROM prospective_outcomes WHERE status='final') AS final_outcomes,
    (SELECT count(*) FROM prospective_forecasts WHERE category='prospective' AND recorded_at >= cutoff_at) AS invalid_late`;
  if (Number(counts.invalid_late)!==0) throw Error('Invalid late rows detected');
  console.log('Immutable independent record counts:', JSON.stringify(counts));
  if (Number(counts.prospective)===0) throw Error('No pregame forecasts frozen yet; inspect job output and roster availability.');
} finally { await sql.end(); }
JS
