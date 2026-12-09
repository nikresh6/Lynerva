import {getSavedResults} from "@/lib/research/consumer-data";
import {ConsumerResults} from "@/components/consumer-results";
export const dynamic="force-dynamic";
export default async function ResultsPage(){const data=await getSavedResults();return <ConsumerResults weeks={data?.weeks??[]} published={data?.at??null}/>;}
