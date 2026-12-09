CREATE TABLE IF NOT EXISTS research_bookmarks (
 user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
 kind text NOT NULL,
 report_key text NOT NULL,
 saved_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,kind,report_key),
 CHECK(kind IN ('week','context'))
);
CREATE INDEX IF NOT EXISTS research_bookmarks_user_time_idx ON research_bookmarks(user_id,saved_at);
