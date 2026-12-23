/**
 * Which nflverse files Huddlemark keeps, and which columns of each. Pure, so it is tested without a network.
 *
 * Betting-market columns (spreads, totals, moneylines, odds and the win probabilities built from them) appear
 * inside otherwise eligible files. They are dropped before anything is written to disk, so no stored file,
 * feature or model ever sees them. Photo URLs are dropped too: the image rights are not covered.
 */

export type Dataset = {
  /** Local name. */
  id: string;
  /** Registry source (src/lib/governance/sources.ts). */
  sourceId: string;
  release: string;
  /** File name; `{season}` is replaced for per-season files. */
  file: string;
  perSeason: boolean;
  /** When set, only these columns are kept. Otherwise every column except the dropped ones. */
  allow?: readonly string[];
  /** Columns the build needs. A missing one fails ingestion instead of producing silent gaps. */
  require: readonly string[];
  /** Raised when `allow` changes, so stored files are fetched again with the new columns. */
  columnsVersion?: number;
};

const MARKET = /(^|_)(spread_line|total_line|moneyline|spread_odds|over_odds|under_odds)$|^vegas_|^(over|under)_odds$|_moneyline$/;
const IMAGE = /headshot|_url$|^url$/;

export const isMarketField = (column: string) => MARKET.test(column);

/** First season stored. 2017 is burn-in history for the 2018 season's first forecasts. */
export const FIRST_SEASON = 2017;

const PBP_COLUMNS = [
  "game_id", "play_id", "season", "week", "season_type", "game_date", "home_team", "away_team", "posteam", "defteam",
  "qtr", "down", "ydstogo", "yardline_100", "half_seconds_remaining", "game_seconds_remaining", "score_differential",
  "wp", "ep", "epa", "success", "play_type", "pass", "rush", "qb_dropback", "qb_scramble", "sack", "pass_attempt",
  "rush_attempt", "complete_pass", "interception", "touchdown", "pass_touchdown", "rush_touchdown", "yards_gained",
  "passing_yards", "receiving_yards", "rushing_yards", "air_yards", "yards_after_catch", "passer_player_id",
  "receiver_player_id", "rusher_player_id", "td_player_id", "two_point_attempt", "qb_kneel", "qb_spike",
  "aborted_play", "fumble_lost", "penalty", "no_huddle", "shotgun", "roof", "surface",
  // Columns version 2 (Intelligence overhaul): tactical, situational and defender fields. All are nflfastR
  // play-by-play (CC-BY-4.0); "wp" is nflfastR's own model, the market-based "vegas_*" fields stay dropped.
  "drive", "fixed_drive", "series", "goal_to_go", "game_half", "posteam_score", "defteam_score", "first_down",
  "pass_length", "pass_location", "run_location", "run_gap", "xpass", "pass_oe", "cp", "cpoe",
  "xyac_mean_yardage", "xyac_epa", "air_epa", "yac_epa", "qb_epa", "wpa", "qb_hit", "tackled_for_loss", "fumble",
  "passer_player_name", "receiver_player_name", "rusher_player_name",
  "sack_player_id", "half_sack_1_player_id", "half_sack_2_player_id", "qb_hit_1_player_id", "qb_hit_2_player_id",
  "tackle_for_loss_1_player_id", "tackle_for_loss_2_player_id", "pass_defense_1_player_id", "pass_defense_2_player_id",
  "interception_player_id", "solo_tackle_1_player_id", "assist_tackle_1_player_id", "forced_fumble_player_1_player_id",
] as const;

export const DATASETS: readonly Dataset[] = [
  { id: "players", sourceId: "nflverse-players", release: "players", file: "players.parquet", perSeason: false, require: ["gsis_id", "display_name", "position"] },
  { id: "schedules", sourceId: "nflverse-schedules", release: "schedules", file: "games.parquet", perSeason: false, require: ["game_id", "season", "week", "game_type", "gameday", "gametime", "home_team", "away_team", "home_score", "away_score", "roof"] },
  { id: "player_week", sourceId: "nflverse-player-stats", release: "stats_player", file: "stats_player_week_{season}.parquet", perSeason: true, require: ["player_id", "season", "week", "season_type", "team", "opponent_team", "position", "attempts", "completions", "passing_yards", "passing_tds", "passing_interceptions", "carries", "rushing_yards", "rushing_tds", "targets", "receptions", "receiving_yards", "receiving_tds"] },
  { id: "team_week", sourceId: "nflverse-team-stats", release: "stats_team", file: "stats_team_week_{season}.parquet", perSeason: true, require: ["team", "season", "week", "season_type", "opponent_team", "attempts", "carries", "passing_yards", "rushing_yards"] },
  { id: "weekly_rosters", sourceId: "nflverse-weekly-rosters", release: "weekly_rosters", file: "roster_weekly_{season}.parquet", perSeason: true, require: ["season", "week", "team", "gsis_id", "position", "status"] },
  { id: "injuries", sourceId: "nflverse-injuries", release: "injuries", file: "injuries_{season}.parquet", perSeason: true, require: ["season", "week", "team", "gsis_id", "report_status"] },
  { id: "pbp", sourceId: "nflverse-pbp", release: "pbp", file: "play_by_play_{season}.parquet", perSeason: true, allow: PBP_COLUMNS, columnsVersion: 2, require: ["game_id", "play_id", "posteam", "pass_attempt", "rush_attempt", "passer_player_id", "receiver_player_id", "rusher_player_id"] },
];

export function keptColumns(dataset: Dataset, columns: readonly string[]): { kept: string[]; excluded: string[] } {
  const missing = dataset.require.filter((c) => !columns.includes(c));
  if (missing.length) throw new Error(`${dataset.id}: missing required columns ${missing.join(", ")}`);
  const allowed = (c: string) => !isMarketField(c) && !IMAGE.test(c) && (!dataset.allow || dataset.allow.includes(c));
  return { kept: columns.filter(allowed), excluded: columns.filter((c) => !allowed(c)) };
}

export const fileFor = (dataset: Dataset, season: number | null) => dataset.file.replace("{season}", String(season ?? ""));
