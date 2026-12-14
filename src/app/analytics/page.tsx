import { AnalyticsFullPreview } from "@/components/picks-visual-preview";
import "../picks-home.css";
export default function Page(){ return process.env.NODE_ENV === "development" && process.env.HUDDLEMARK_VISUAL_PREVIEW === "1" ? <AnalyticsFullPreview/> : <section className="hm-picks"><h1 className="text-3xl font-semibold">Analytics</h1><p className="mt-3 text-muted">Real-data integration is not yet available for this page.</p></section>; }
