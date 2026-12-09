import { MarketExplorer } from "@/components/market-explorer";
import { PageHeading } from "@/components/page-heading";

export default function MarketsPage() {
  return (
    <>
      <PageHeading
        title="NFL Picks"
        description="Model forecasts, observed prices and player evidence."
      />
      <MarketExplorer
        emptyMessage="No positive-edge NFL player props are available in the current snapshot."
      />
    </>
  );
}
