CREATE TABLE IF NOT EXISTS nfl_context_observations (
 id text PRIMARY KEY,
 game_id text NOT NULL,
 kickoff_at timestamptz NOT NULL,
 captured_at timestamptz NOT NULL,
 payload jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS nfl_context_game_time_idx ON nfl_context_observations(game_id,captured_at);
CREATE TABLE IF NOT EXISTS nfl_context_daily (
 id text PRIMARY KEY,
 season integer NOT NULL,
 captured_at timestamptz NOT NULL,
 payload jsonb NOT NULL
);
ALTER TABLE nfl_games ADD COLUMN IF NOT EXISTS venue_location text;
ALTER TABLE nfl_games ADD COLUMN IF NOT EXISTS home_coach text;
ALTER TABLE nfl_games ADD COLUMN IF NOT EXISTS away_coach text;
ALTER TABLE nfl_games ADD COLUMN IF NOT EXISTS observed_temperature_f double precision;
ALTER TABLE nfl_games ADD COLUMN IF NOT EXISTS observed_wind_mph double precision;
