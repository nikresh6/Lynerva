-- Additive Postgres-only migration. Existing market cache rows are untouched.
CREATE TABLE IF NOT EXISTS market_feed_cache (
  id text PRIMARY KEY,
  payload jsonb NOT NULL,
  stored_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS operational_job_runs (
  job text NOT NULL,
  slot integer NOT NULL,
  started_at timestamptz NOT NULL,
  duration_ms integer NOT NULL,
  status text NOT NULL,
  metrics jsonb NOT NULL,
  PRIMARY KEY (job, slot)
);
CREATE INDEX IF NOT EXISTS operational_job_runs_started_idx ON operational_job_runs (started_at);
