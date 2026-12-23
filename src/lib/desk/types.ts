/** The private market board: one Kalshi contract next to Huddlemark's own chance for the same event. */

export const DESK_VERSION = "market-desk-v1";
export const DESK_KEY = "desk:board";

export type PlayerStat = "passingYards" | "passingTds" | "interceptions" | "rushingYards" | "receivingYards" | "receptions" | "anyTd";
export type GameStat = "winner" | "total" | "spread" | "teamTotal";
export type DeskStat = PlayerStat | GameStat;
export const PLAYER_STATS: PlayerStat[] = ["passingYards", "passingTds", "interceptions", "rushingYards", "receivingYards", "receptions", "anyTd"];
export const GAME_STATS: GameStat[] = ["winner", "spread", "total", "teamTotal"];
export const DESK_STATS: DeskStat[] = [...GAME_STATS, ...PLAYER_STATS];

export type Side = "yes" | "no";
export type Quote = { yesBid: number | null; yesAsk: number | null; noBid: number | null; noAsk: number | null;
  /** Contracts for sale at the asking price. Null when Kalshi did not say. */
  yesSize: number | null; noSize: number | null };

/** A contract as Kalshi lists it, matched to a stored game. Prices in basis points of a dollar. */
export type Contract = Quote & {
  ticker: string; event: string; stat: DeskStat;
  gameId: string; kickoff: string; home: string; away: string;
  /** The team the contract is about. Null for a game total. */
  team: string | null;
  /** The player name as listed. Null for game markets. */
  player: string | null;
  /** Yes needs at least this many. Null for a winner market. */
  line: number | null;
  volume: number;
  title: string;
};

export type Rung = Quote & {
  ticker: string; line: number | null; volume: number;
  /** Huddlemark's chance of yes, 0 to 1. */
  chance: number;
  /** The better side at the current asking price, after the fee. Null when neither side is quoted. */
  best: { side: Side; price: number; chance: number; edge: number; roi: number; /** 0 to 100, or null when the line is not gradable. */ grade: number | null } | null;
};

/** What each source projected and how much it counted. Player markets only. */
export type DeskMix = { ours: number; parts: { source: string; value: number; weight: number; at: string }[]; /** The sources are too far apart to trust the average. No grade and no bet. */ apart?: true };

/** Every line of one market: a player's receiving yards, or a game's total. */
export type DeskMarket = {
  id: string; stat: DeskStat; gameId: string; kickoff: string; home: string; away: string;
  team: string | null; playerId: string | null; name: string; position: string | null;
  mean: number | null; range: [number, number] | null;
  activeChance: number | null; report: string | null;
  forecastModel: string; forecastAt: string;
  /** A regular in the same position group with no market of his own. The market is shown without a grade and never bet. */
  unclear?: string;
  mix?: DeskMix;
  rungs: Rung[];
};

export type DeskBoard = {
  season: number; week: number; pricedAt: string; markets: DeskMarket[];
  /** Contracts with a price but no Huddlemark forecast, by reason. */
  unmatched: { reason: string; count: number }[];
  /** Series Kalshi did not answer for in this read. */
  gaps: string[];
  playerForecasts: boolean;
};
