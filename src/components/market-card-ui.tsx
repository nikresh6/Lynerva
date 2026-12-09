import type { MarketOpportunity } from "@/lib/markets/types";
import { cn, titleCase } from "@/lib/utils";
const FAMILY_LABEL: Record<string, string> = {
  fantasy_points: "Fantasy Points (PPR)",
  passing_yards: "Passing Yards",
  passing_touchdowns: "Passing TDs",
  rushing_yards: "Rushing Yards",
  rushing_touchdowns: "Rushing TDs",
  receiving_yards: "Receiving Yards",
  receiving_touchdowns: "Receiving TDs",
  receptions: "Receptions",
  longest_reception: "Longest Reception",
  touchdowns: "Touchdowns",
  moneyline: "Moneyline",
  spread: "Spread",
  game_total: "Game Total",
};

export function displayMarketTitle(market: MarketOpportunity) {
  const canonical = market.canonical;
  if (!canonical) return market.marketTitle;
  const label = FAMILY_LABEL[canonical.family] ?? titleCase(canonical.family);

  if (canonical.family === "moneyline") {
    return `${canonical.subject} Moneyline`;
  }

  if (
    canonical.threshold !== null &&
    ["fantasy_points","passing_yards","passing_touchdowns","rushing_yards","rushing_touchdowns","receiving_yards","receiving_touchdowns","receptions","longest_reception","touchdowns"].includes(canonical.family)
  ) {
    if (
      ["touchdowns", "rushing_touchdowns", "receiving_touchdowns"].includes(
        canonical.family,
      ) &&
      canonical.direction === "over" &&
      Number.isInteger(canonical.threshold)
    ) {
      return `${canonical.subject} ${canonical.threshold}+ ${label}`;
    }
    return `${canonical.subject} ${canonical.threshold} ${label}`;
  }

  return market.marketTitle;
}

export function displayContext(market: MarketOpportunity) {
  return market.canonical?.matchup?.replace("-", " vs ") ?? market.eventTitle;
}

export function displayPickSide(market: MarketOpportunity) {
  if (!market.recommendedSide) return "—";
  if (market.canonical?.family === "moneyline") return "To win";
  const direction = market.canonical?.direction;
  if (market.recommendedSide === "yes") {
    if (direction === "over") return "Over";
    if (direction === "under") return "Under";
    return "Yes";
  }
  if (direction === "over") return "Under";
  if (direction === "under") return "Over";
  return "No";
}

export function americanOdds(priceBps: number | null) {
  if (priceBps === null || priceBps <= 0 || priceBps >= 10_000) return "—";
  const p = priceBps / 10_000;
  const odds =
    p >= 0.5
      ? -Math.round((100 * p) / (1 - p))
      : Math.round((100 * (1 - p)) / p);
  return odds > 0 ? `+${odds}` : String(odds);
}

export function profitOn100(market: MarketOpportunity) {
  if (market.riskReturn === null || !Number.isFinite(market.riskReturn)) return null;
  return market.riskReturn * 100;
}

export function hitCount(market: MarketOpportunity) {
  const evidence = market.model.evidence;
  if (evidence.last10Hits === null || !evidence.sampleSize) return null;
  const games = Math.min(10, evidence.sampleSize);
  const hits =
    market.recommendedSide === "no"
      ? games - evidence.last10Hits
      : evidence.last10Hits;
  return { hits, games };
}

export function hitRate(market: MarketOpportunity) {
  const roleAdjusted =
    market.model.components?.roleAdjustedHistoricalProbabilityBps ?? null;
  if (roleAdjusted !== null) {
    const facing =
      market.recommendedSide === "no" ? 10_000 - roleAdjusted : roleAdjusted;
    return Math.round(facing / 100);
  }
  const count = hitCount(market);
  return count ? Math.round((count.hits / count.games) * 100) : null;
}

export function scoreTone(score: number | null) {
  if ((score ?? 0) >= 72) return "pick-card-good";
  if ((score ?? 0) >= 52) return "pick-card-watch";
  return "pick-card-low";
}

export function scoreLabel(score: number | null) {
  if ((score ?? 0) >= 80) return "Elite setup";
  if ((score ?? 0) >= 72) return "Strong setup";
  if ((score ?? 0) >= 60) return "Worth a look";
  if ((score ?? 0) >= 52) return "Watchlist";
  return "Thin edge";
}

export function edgeLabel(market: MarketOpportunity) {
  if (market.edgeBps === null) return null;
  const value = market.edgeBps / 100;
  return `${value >= 0 ? "+" : ""}${value.toFixed(1)}pp edge`;
}

export function ScoreRing({ score, size = 58 }: { score: number | null; size?: number }) {
  const value = Math.max(0, Math.min(100, score ?? 0));
  const filled = value * 3.6;
  return (
    <div
      className="score-ring relative grid shrink-0 place-items-center rounded-full"
      style={{
        width: size,
        height: size,
        background: `conic-gradient(from -90deg, transparent 0deg ${filled}deg, var(--border) ${filled}deg 360deg), conic-gradient(from -90deg, #ef5b5b 0deg, #f2b84b 180deg, #29b875 360deg)`,
      }}
    >
      <div className="grid size-[82%] place-items-center rounded-full bg-surface shadow-[inset_0_0_0_1px_var(--border)]">
        <div className="text-lg font-bold tabular leading-none">{score ?? "—"}</div>
      </div>
    </div>
  );
}

export function ScoreMovementBadge({
  market,
  compact = false,
}: {
  market: MarketOpportunity;
  compact?: boolean;
}) {
  const movement = market.scoreMovement;
  if (!movement || Math.abs(movement.delta) < 2) return null;
  const positive = movement.delta > 0;

  return (
    <span
      title={movement.detail}
      className={cn(
        "inline-flex items-center justify-center rounded-full border font-semibold tabular",
        compact ? "mt-1 px-1.5 py-0.5 text-[8px]" : "px-2 py-1 text-[10px]",
        positive
          ? "border-positive/20 bg-positive-bg text-positive"
          : "border-negative/20 bg-negative-bg text-negative",
      )}
    >
      {positive ? "+" : ""}
      {movement.delta} refresh
    </span>
  );
}

export function Metric({ label, value, emphasis }: { label: string; value: string; emphasis?: boolean }) {
  return (
    <div className="min-w-0">
      <div className="text-[10px] font-semibold uppercase leading-4 tracking-[0.05em] text-faint">{label}</div>
      <div className={cn("mt-1.5 text-[15px] font-semibold tabular leading-none", emphasis ? "text-positive" : "")}>{value}</div>
    </div>
  );
}

