import { AnalyticsFullPreview } from "@/components/picks-visual-preview";
import { StoredAnalytics } from "@/components/stored-analytics";
import "../picks-home.css";

export default async function Page({searchParams}:{searchParams:Promise<{data?:string}>}){
  const params=await searchParams;
  const preview=process.env.NODE_ENV==="development"&&process.env.HUDDLEMARK_VISUAL_PREVIEW==="1";
  if(preview&&params.data!=="stored") return <><div className="hm-picks hm-data-switch"><a href="/analytics?data=stored">Use recorded data ›</a></div><AnalyticsFullPreview/></>;
  return <>{preview&&<div className="hm-picks hm-data-switch"><a href="/analytics">‹ Return to sample preview</a></div>}<StoredAnalytics/></>;
}
