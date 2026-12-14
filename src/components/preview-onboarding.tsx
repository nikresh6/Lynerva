"use client";

import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";

export const PREVIEW_PREFS_KEY = "huddlemark-preview-preferences-v1";
type Direction = "both" | "over" | "under";
export type PreviewPreferences = { team: string; direction: Direction; unit: string; complete: boolean };
const empty: PreviewPreferences = { team: "", direction: "both", unit: "", complete: false };
const divisions = [
  ["AFC East", ["BUF","MIA","NE","NYJ"]], ["AFC North", ["BAL","CIN","CLE","PIT"]],
  ["AFC South", ["HOU","IND","JAX","TEN"]], ["AFC West", ["DEN","KC","LV","LAC"]],
  ["NFC East", ["DAL","NYG","PHI","WAS"]], ["NFC North", ["CHI","DET","GB","MIN"]],
  ["NFC South", ["ATL","CAR","NO","TB"]], ["NFC West", ["ARI","LAR","SF","SEA"]],
] as const;
const teams: Record<string,string> = {
 BUF:"Buffalo Bills",MIA:"Miami Dolphins",NE:"New England Patriots",NYJ:"New York Jets",BAL:"Baltimore Ravens",CIN:"Cincinnati Bengals",CLE:"Cleveland Browns",PIT:"Pittsburgh Steelers",HOU:"Houston Texans",IND:"Indianapolis Colts",JAX:"Jacksonville Jaguars",TEN:"Tennessee Titans",DEN:"Denver Broncos",KC:"Kansas City Chiefs",LV:"Las Vegas Raiders",LAC:"Los Angeles Chargers",DAL:"Dallas Cowboys",NYG:"New York Giants",PHI:"Philadelphia Eagles",WAS:"Washington Commanders",CHI:"Chicago Bears",DET:"Detroit Lions",GB:"Green Bay Packers",MIN:"Minnesota Vikings",ATL:"Atlanta Falcons",CAR:"Carolina Panthers",NO:"New Orleans Saints",TB:"Tampa Bay Buccaneers",ARI:"Arizona Cardinals",LAR:"Los Angeles Rams",SF:"San Francisco 49ers",SEA:"Seattle Seahawks",
};
export function readPreviewPreferences(): PreviewPreferences {
  try {
    const p = JSON.parse(window.localStorage.getItem(PREVIEW_PREFS_KEY) || "null");
    if (!p || typeof p !== "object") return empty;
    return { team: typeof p.team === "string" && teams[p.team] ? p.team : "", direction: p.direction === "over" || p.direction === "under" ? p.direction : "both", unit: typeof p.unit === "string" && Number(p.unit)>0 && Number(p.unit)<=100000 ? p.unit : "", complete: p.complete === true };
  } catch { return empty; }
}

export function PreviewOnboarding({onPreferences}: {onPreferences:(value:PreviewPreferences)=>void}) {
  const [open,setOpen]=useState(false);
  const [step,setStep]=useState(0);
  const [prefs,setPrefs]=useState<PreviewPreferences>(empty);
  const [query,setQuery]=useState("");
  const [storageError,setStorageError]=useState(false);
  const title=useRef<HTMLHeadingElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  const onPreferencesRef=useRef(onPreferences);
  useEffect(()=>{onPreferencesRef.current=onPreferences},[onPreferences]);
  useEffect(()=>{
    const frame=window.requestAnimationFrame(()=>{
      const stored=readPreviewPreferences();
      setPrefs(stored); onPreferencesRef.current(stored);
      if(!stored.complete)setOpen(true);
    });
    return ()=>window.cancelAnimationFrame(frame);
  },[]);
  useEffect(()=>{if(open)title.current?.focus();},[open,step]);
  const validUnit=prefs.unit===""||(Number.isFinite(Number(prefs.unit))&&Number(prefs.unit)>0&&Number(prefs.unit)<=100000);
  const close=()=>{setOpen(false);window.requestAnimationFrame(()=>trigger.current?.focus());};
  const save=(e?:FormEvent)=>{e?.preventDefault();if(!validUnit)return;const value={...prefs,complete:true};setPrefs(value);try{window.localStorage.setItem(PREVIEW_PREFS_KEY,JSON.stringify(value));setStorageError(false);}catch{setStorageError(true);}onPreferences(value);close();};
  const selectedTeam=teams[prefs.team]||"All NFL teams";
  const headings=["Make Huddlemark yours.","Which team do you follow?","What do you like to research?","Set a tracking unit.","Your research setup is ready."];
  return <>
    <button ref={trigger} className="hm-setup-link" type="button" onClick={()=>{setStep(0);setOpen(true);}}> {prefs.complete?"Edit preferences":"Set up your preview"} </button>
    {storageError&&<small role="status">Preferences apply to this visit only. Browser storage is unavailable.</small>}
    {open&&<section className="hm-setup-screen" role="region" aria-label="Huddlemark preferences">
      <div className="hm-setup-top"><button type="button" onClick={close} aria-label="Close setup">×</button><div role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={5} aria-valuenow={step+1} className="hm-setup-progress"><i style={{width:(step+1)*20+"%"}}/></div><span>{step+1}/5</span></div>
      <form onSubmit={e=>{e.preventDefault();if(step===4)save();else if(validUnit)setStep(n=>n+1);}}>
        <div className="hm-setup-content" key={step}>
          <h2 ref={title} tabIndex={-1}>{headings[step]}</h2>
          {step===0&&<><p>Choose what you want to follow. You can change these preferences at any time.</p><div className="hm-setup-playbook" aria-hidden="true"><svg viewBox="0 0 320 150"><path d="M26 120H294M26 78H294M26 36H294" stroke="currentColor" opacity=".14"/><path className="hm-setup-route" d="M56 120V78Q56 36 100 36H151M162 120V95Q162 78 181 78H264M255 120V44" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round"/><g fill="currentColor"><circle cx="56" cy="120" r="7"/><circle cx="162" cy="120" r="7"/><circle cx="255" cy="120" r="7"/></g></svg><span>Player research · Matchups · Results</span></div></>}
          {step===1&&<><p>Team preference is optional. You can still research the entire league.</p><input className="hm-setup-search" value={query} onChange={e=>setQuery(e.target.value)} aria-label="Find your NFL team" placeholder="Search teams"/><button className="hm-setup-option hm-setup-all" aria-pressed={!prefs.team} type="button" onClick={()=>setPrefs(p=>({...p,team:""}))}>All teams <span>{!prefs.team?"✓":""}</span></button><div className="hm-setup-teamlist">{divisions.map(([division,codes])=>{const visible=codes.filter(t=>(teams[t]+" "+t).toLowerCase().includes(query.toLowerCase().trim()));return visible.length?<div key={division}><h3>{division}</h3>{visible.map(t=><button className="hm-setup-option" key={t} type="button" aria-pressed={prefs.team===t} onClick={()=>setPrefs(p=>({...p,team:t}))}><span><b>{t}</b> {teams[t]}</span><span>{prefs.team===t?"✓":""}</span></button>)}</div>:null})}</div></>}
          {step===2&&<><p>Choose your preferred direction. Research always remains available for both sides when supported.</p>{([{id:"both",label:"Both",detail:"Compare over and under"},{id:"over",label:"Overs",detail:"Above the market line"},{id:"under",label:"Unders",detail:"Below the market line"}] as const).map(o=><button className="hm-setup-option hm-setup-direction" type="button" key={o.id} aria-pressed={prefs.direction===o.id} onClick={()=>setPrefs(p=>({...p,direction:o.id}))}><span><strong>{o.label}</strong><small>{o.detail}</small></span><span>{prefs.direction===o.id?"✓":""}</span></button>)}</>}
          {step===3&&<><p>Optional. A unit is a dollar amount used to display hypothetical tracking results. This does not place a bet or move money.</p><label className="hm-setup-unit"><span>$</span><input type="number" min=".01" max="100000" step=".01" inputMode="decimal" value={prefs.unit} onChange={e=>setPrefs(p=>({...p,unit:e.target.value}))} placeholder="0.00" aria-label="Tracking unit in dollars" aria-invalid={!validUnit}/></label>{!validUnit&&<p role="alert">Enter an amount between $0.01 and $100,000, or leave it blank.</p>}</>}
          {step===4&&<><p>Review your choices. No real-money activity is enabled in this preview.</p><dl className="hm-setup-summary"><div><dt>Favorite team</dt><dd>{selectedTeam}</dd></div><div><dt>Direction</dt><dd>{prefs.direction==="both"?"Both":prefs.direction==="over"?"Overs":"Unders"}</dd></div><div><dt>Tracking unit</dt><dd>{prefs.unit?"$"+Number(prefs.unit).toFixed(2):"Not set"}</dd></div></dl><p className="hm-overview-note">Team and direction are saved preferences. Sample markets are not complete league coverage.</p></>}
        </div>
        <div className="hm-setup-actions">{step>0?<button type="button" className="hm-setup-back" onClick={()=>setStep(n=>n-1)}>Back</button>:<button type="button" className="hm-setup-back" onClick={save}>Skip setup</button>}<button className="hm-setup-next" type="submit" disabled={step===3&&!validUnit}>{step===4?"Open Huddlemark":"Continue"}</button></div>
      </form>
    </section>}
  </>;
}
