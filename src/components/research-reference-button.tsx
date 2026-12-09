"use client";
import {useState} from "react";
import {Copy,Share2} from "lucide-react";
import type {MarketOpportunity} from "@/lib/markets/types";
import {researchReference} from "@/lib/markets/research-reference";
export function ResearchReferenceButton({market}:{market:MarketOpportunity}){
 const [message,setMessage]=useState(""),[fallback,setFallback]=useState(false);
 const text=researchReference(market);
 async function copy(){try{await navigator.clipboard.writeText(text);setMessage("Saved reference copied.");setFallback(false);}catch{setFallback(true);setMessage("Select and copy the saved reference below.");}}
 async function share(){if(!navigator.share){await copy();return;}try{await navigator.share({title:"Huddlemark research reference",text});}catch(e){if(!(e instanceof DOMException&&e.name==="AbortError"))await copy();}}
 return <div className="border-t px-4 py-3"><div className="flex flex-wrap gap-2"><button type="button" className="hm-button flex-1 !min-h-11" onClick={()=>void copy()}><Copy size={15}/>Copy reference</button><button type="button" className="hm-button !min-h-11" onClick={()=>void share()} aria-label="Share saved reference"><Share2 size={17}/></button></div>{message?<p role="status" className="mt-2 text-xs text-muted">{message}</p>:null}{fallback?<textarea className="mt-2 w-full rounded-lg border p-2 text-xs" aria-label="Saved reference text" readOnly value={text} rows={5} onFocus={e=>e.target.select()}/>:null}</div>;
}
