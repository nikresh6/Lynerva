import type {Metadata} from "next";
import {ManualTracker} from "@/components/manual-tracker";
import {ScreenHeading} from "@/components/consumer-ui";
import Link from "next/link";
export const metadata:Metadata={title:"Private tracker"};
export default function TrackerPage(){const preview=process.env.HUDDLEMARK_READ_ONLY_PREVIEW==="true";return <div className="space-y-6"><ScreenHeading kicker="Private workspace" title="Your record" description="Maintain your own records independently of the published model scorecard." action={<Link href="/profile" prefetch={false} className="hm-button">Profile</Link>}/>{preview?<section className="hm-panel"><h2 className="hm-h2">Private records are not copied to previews</h2><p className="hm-subtitle mt-2">The existing tracker is available on production.</p></section>:<ManualTracker/>}</div>;}
