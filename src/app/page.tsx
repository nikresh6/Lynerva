import { MarketExplorer } from "@/components/market-explorer";
import { PicksVisualPreview } from "@/components/picks-visual-preview";
import "./picks-home.css";

export default function MarketsPage() {
  return (
    <section className="hm-picks">
      <header className="hm-picks-intro">
        <div className="hm-picks-kicker mb-2">NFL / Research board</div>
        <h1>Picks</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed">
          Explore ranked player props, compare market prices with Huddlemark estimates, and open Bet Lab for the evidence.
        </p>
      </header>
      {process.env.NODE_ENV === "development" && process.env.HUDDLEMARK_VISUAL_PREVIEW === "1" ? <PicksVisualPreview /> : <MarketExplorer
        emptyMessage="No positive-edge NFL player props are available in the current snapshot."
      />}
    </section>
  );
}
