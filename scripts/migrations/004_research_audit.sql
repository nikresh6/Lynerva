CREATE TABLE IF NOT EXISTS research_audit_reports (id text PRIMARY KEY,kind text NOT NULL,generated_at timestamptz NOT NULL,payload jsonb NOT NULL);
CREATE INDEX IF NOT EXISTS research_audit_kind_time_idx ON research_audit_reports(kind,generated_at);
