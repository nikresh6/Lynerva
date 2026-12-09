import type {Metadata} from "next";
import {getSavedResults} from "@/lib/research/consumer-data";
import {ResultsDashboard} from "@/components/results-dashboard";
import {ScoreValidationPanel} from "@/components/score-validation-panel";
export const metadata:Metadata={title:"Weekly results"};
export const dynamic="force-dynamic";
export default async function Results(){const data=await getSavedResults();return <div className="space-y-5"><ResultsDashboard weeks={data?.weeks??[]}/><ScoreValidationPanel weeks={data?.weeks??[]}/></div>;}
