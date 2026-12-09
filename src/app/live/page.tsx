import type { Metadata } from "next";
import { LiveGameStrip } from "@/components/live-game-strip";
import { PageHeading } from "@/components/page-heading";

export const metadata: Metadata = { title: "Live NFL" };

export default function LivePage() {
  return (
    <>
      <PageHeading
        title="Live NFL scoreboard"
        description="Follow game scores. Huddlemark’s research collection stops at kickoff; live market projections are not maintained."
      />
      <LiveGameStrip games={[]} />
      <p className="rounded-xl border bg-surface p-4 text-sm text-muted">Pregame research is available on the Explore page. Completed games are evaluated in Results.</p>
    </>
  );
}
