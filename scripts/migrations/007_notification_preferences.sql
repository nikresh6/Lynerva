ALTER TABLE research_push_devices ADD COLUMN IF NOT EXISTS topics integer NOT NULL DEFAULT 12;
ALTER TABLE research_push_devices ADD COLUMN IF NOT EXISTS last_events jsonb NOT NULL DEFAULT '{}'::jsonb;
