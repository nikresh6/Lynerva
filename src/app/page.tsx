import { MarketExplorer } from "@/components/market-explorer";
import { PicksVisualPreview } from "@/components/picks-visual-preview";
import "./picks-home.css";

export default function MarketsPage() {
  return (
    <section className="hm-picks">
      {!(process.env.NODE_ENV === "development" && process.env.HUDDLEMARK_VISUAL_PREVIEW === "1") && <header className="hm-picks-intro">
        <div className="min-w-0">
          <div className="hm-picks-kicker mb-2">NFL · Pregame research</div>
          <h1>Picks</h1>
          <p>NFL player props and upcoming matchups.</p>
        </div>
        <div className="hm-week-marker">
          <span>Research board</span>
          <strong>This week</strong>
        </div>
      </header>}
      {process.env.NODE_ENV === "development" && process.env.HUDDLEMARK_VISUAL_PREVIEW === "1" ? <PicksVisualPreview /> : <MarketExplorer pregameOnly
        emptyMessage="No positive-edge NFL player props are available in the current snapshot."
      />}
    </section>
  );
}
