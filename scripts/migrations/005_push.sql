CREATE TABLE IF NOT EXISTS research_push_devices (
 id text PRIMARY KEY,
 user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
 endpoint text NOT NULL,
 p256dh text NOT NULL,
 auth_secret text NOT NULL,
 timezone text NOT NULL,
 enabled_at timestamptz NOT NULL DEFAULT now(),
 last_attempt_at timestamptz,
 last_event text,
 last_status text
);
CREATE INDEX IF NOT EXISTS research_push_user_idx ON research_push_devices(user_id);
