CREATE TABLE IF NOT EXISTS context_research_cohorts (
 id text PRIMARY KEY,
 kickoff_at timestamptz NOT NULL,
 captured_at timestamptz NOT NULL,
 candidate_count integer NOT NULL,
 CHECK (captured_at < kickoff_at)
);
CREATE TABLE IF NOT EXISTS context_research_forecasts (
 id text PRIMARY KEY,
 cohort_id text NOT NULL REFERENCES context_research_cohorts(id),
 ticker text NOT NULL,
 family text NOT NULL,
 captured_at timestamptz NOT NULL,
 kickoff_at timestamptz NOT NULL,
 baseline_bps integer NOT NULL,
 challenger_bps integer,
 version_id text,
 features jsonb NOT NULL,
 context_id text NOT NULL,
 CHECK (captured_at < kickoff_at),
 CHECK (baseline_bps BETWEEN 0 AND 10000),
 CHECK (challenger_bps IS NULL OR challenger_bps BETWEEN 0 AND 10000)
);
CREATE INDEX IF NOT EXISTS context_research_forecasts_kickoff_idx ON context_research_forecasts(kickoff_at);
CREATE INDEX IF NOT EXISTS context_research_forecasts_ticker_idx ON context_research_forecasts(ticker);
CREATE TABLE IF NOT EXISTS context_research_outcomes (
 forecast_id text PRIMARY KEY REFERENCES context_research_forecasts(id),
 outcome integer NOT NULL CHECK (outcome IN (0,1)),
 settled_at timestamptz NOT NULL,
 observed_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS context_research_versions (
 id text PRIMARY KEY,
 trained_at timestamptz NOT NULL,
 payload jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS context_research_versions_time_idx ON context_research_versions(trained_at);

CREATE TABLE IF NOT EXISTS context_research_attempts (
 ticker text PRIMARY KEY,
 attempted_at timestamptz NOT NULL,
 attempts integer NOT NULL
);
