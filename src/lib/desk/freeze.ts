/** The frozen record behind every bet: our chance, the price and the forecast it came from, before kickoff. */
import { inputHash } from "@/lib/research/prospective";
import { GRADE_VERSION } from "./grade";
import { DESK_VERSION, type DeskMarket, type Rung } from "./types";
import { kalshiTakerFeeBps } from "@/lib/markets/math";

export const marketKey = (ticker: string) => `kalshi:${ticker}`;
export type FreezeKind = "bet" | "close";

/** One row per contract, price and moment. `chance` is always the chance of yes; `side` says which side was priced. */
export function frozenRow(m: DeskMarket, r: Rung, o: { kind: FreezeKind; side: "yes" | "no"; priceBps: number; pricedAt: string; now: Date; season: number; week: number;
  /** Close rows only: this line stands for its market in Results by grade. */
  headline?: boolean }) {
  const inputs = [{ forecast: m.forecastModel, forecastAt: m.forecastAt, mean: m.mean, activeChance: m.activeChance, report: m.report },
    { source: "kalshi-markets", observedAt: o.pricedAt, yesBid: r.yesBid, yesAsk: r.yesAsk, noBid: r.noBid, noAsk: r.noAsk, yesSize: r.yesSize, noSize: r.noSize, volume: r.volume },
    ...(m.mix?.parts.map((p) => ({ projection: p.source, value: p.value, weight: p.weight, observedAt: p.at })) ?? [])];
  const hashed = inputHash({ inputs, side: o.side, kind: o.kind });
  return {
    id: `pf_desk_${inputHash({ ticker: r.ticker, hashed }).slice(0, 32)}`,
    category: "prospective", model_role: "active", model_version: DESK_VERSION, parameter_version: m.forecastModel, protocol_version: "private-desk-v1",
    market_key: marketKey(r.ticker), game_id: m.gameId, player_id: m.playerId, statistic: m.stat, threshold: r.line, direction: "over",
    generated_at: o.now, cutoff_at: new Date(m.kickoff), expected_value: m.mean, distribution: {},
    probability_bps: Math.round(r.chance * 10_000), published_probability_bps: null,
    market_price_bps: o.priceBps, price_source_id: "kalshi-markets", price_observed_at: new Date(o.pricedAt), fee_bps: kalshiTakerFeeBps(o.priceBps),
    strategy_eligible: o.kind === "bet", uncertainty: {}, inputs, input_hash: hashed,
    source_versions: { [m.forecastModel]: m.forecastAt, "kalshi-markets": o.pricedAt, ...Object.fromEntries((m.mix?.parts ?? []).map((p) => [p.source, p.at])) }, data_quality: {},
    context: { kind: o.kind, side: o.side, name: m.name, team: m.team, home: m.home, away: m.away, position: m.position, season: o.season, week: o.week, yesBid: r.yesBid, yesAsk: r.yesAsk,
      market: m.id, headline: o.headline ?? false, gradeVersion: GRADE_VERSION, grade: r.best?.grade ?? null, gradedSide: r.best?.side ?? null, gradedPriceBps: r.best ? Math.round(r.best.price * 10_000) : null },
  };
}
export type DeskRow = ReturnType<typeof frozenRow>;
