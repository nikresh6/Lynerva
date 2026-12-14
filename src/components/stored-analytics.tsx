"use client";
import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { Tabs, TabsList, TabsTrigger } from "./gooseui/tabs";
import { usePlayerVisuals } from "./player-visuals";
import { teamLogo } from "./subject-visual";
import { useBoardMarkets } from "./market-data-provider";
import { MarketTable } from "./market-table";
import { BetContextInsights } from "./bet-context-insights";
import { DetailsAccordionItem } from "./gooseui/details-accordion";

const labels={passingYards:"Passing yards",passingTouchdowns:"Passing TDs",passingAttempts:"Pass attempts",rushingYards:"Rushing yards",rushingAttempts:"Carries",receivingYards:"Receiving yards",receptions:"Receptions",targets:"Targets"} as const;
type Stat=keyof typeof labels;
type Player={id:string;name:string;team:string|null;position:string|null};
type Leader=Player&{average:number;games:number};
type Game={id:string;week:number|null;date:string;home:string;team:string;opponent:string}&Record<Stat,number|null>;
type Matchup={id:string;home:string;away:string;kickoff:string;week:number|null;stadium:string|null;roof:string|null};
type ResponseData={season:number;players?:Leader[];player?:Player;games?:Game[];matchups?:Matchup[];error?:string};
const tones:Record<string,string>={BUF:"#3468c9",KC:"#c8444a",LAR:"#477cdb",SEA:"#69a44c",CIN:"#e67c44",BAL:"#8570c6",PHI:"#398d87",DAL:"#8296bf",MIN:"#8f76cf",DET:"#4c9bd0",ARI:"#c55364",SF:"#c35b50"};
function statMean(games:Game[],stat:Stat){const values=games.map(g=>g[stat]).filter((v):v is number=>typeof v==="number"&&Number.isFinite(v));return values.length?values.reduce((s,v)=>s+v,0)/values.length:null;}
const fmt=(value:number|null)=>value===null?"N/A":value.toLocaleString("en-US",{maximumFractionDigits:2});
function StatTabs({stat,onChange}:{stat:Stat;onChange:(s:Stat)=>void}){
 return <Tabs value={stat} onValueChange={v=>onChange(v as Stat)} className="hm-goose-tabs"><TabsList variant="underline" aria-label="Statistic" className="hm-goose-tablist">{Object.entries(labels).map(([id,label])=><TabsTrigger key={id} value={id}>{label}</TabsTrigger>)}</TabsList></Tabs>;
}
function Crest({team}:{team:string}){return <Image unoptimized src={teamLogo(team)} alt={team} width={42} height={42} className="hm-team-mark"/>;}
function Portrait({player,url}:{player:Player;url?:string|null}){
 const [failed,setFailed]=useState(false);
 return <span className="hm-stored-portrait">{url&&!failed?<Image unoptimized src={url} alt={player.name} width={160} height={160} onError={()=>setFailed(true)}/>:player.team?<Crest team={player.team}/>:<span>{player.name.split(" ").map(x=>x[0]).slice(0,2).join("")}</span>}</span>;
}
function MatchupDetail({game,back}:{game:Matchup;back:()=>void}){
 const key=[game.away,game.home].sort().join("-");
 const board=useBoardMarkets("game="+encodeURIComponent(key)+"&status=pregame&sort=best");
 return <section className="hm-group-detail"><button type="button" className="hm-group-back" onClick={back}>‹ All matchups</button><div className="hm-game-detail-title"><Crest team={game.away}/><Crest team={game.home}/><h2>{game.away} at {game.home}</h2></div><p className="hm-overview-note">{new Date(game.kickoff).toLocaleString()} {game.stadium?" · "+game.stadium:""} {game.roof?" · "+game.roof:""}</p>
 <div className="hm-profile-body"><section><h3>Published market research</h3>{board.loading?<p role="status">Loading market snapshot…</p>:board.error&&!board.opportunities.length?<p role="status">{board.error}</p>:<><p className="hm-overview-note">{board.stale?"Saved snapshot; current quotes not verified.":board.fetchedAt?"Snapshot: "+new Date(board.fetchedAt).toLocaleString():"No published market snapshot."}</p><MarketTable markets={board.opportunities} compact emptyMessage="No published player props for this game."/>{board.hasMore&&<button type="button" className="hm-group-back" onClick={board.loadMore}>More props</button>}</>}</section>
 <aside className="hm-profile-notes"><h2>Game-day context</h2>{board.opportunities.length?Array.from(new Map(board.opportunities.map(m=>[m.canonical?.subject??m.marketTitle,m])).values()).slice(0,8).map(m=><DetailsAccordionItem key={m.platformMarketId} title={m.canonical?.subject??m.marketTitle}><BetContextInsights market={m}/></DetailsAccordionItem>):<p className="hm-overview-note">No verified model context available for this game.</p>}</aside></div></section>;
}
function PlayerProfile({player,games,stat,back}:{player:Player;games:Game[];stat:Stat;back:()=>void}){
 const [metric,setMetric]=useState(stat);
 const [windowSize,setWindowSize]=useState("5");
 const visuals=usePlayerVisuals([player.name]);
 const rows=games.filter(g=>g[metric]!==null).slice(0,windowSize==="season"?25:Number(windowSize)).reverse();
 const average=statMean(rows,metric),high=Math.max(1,...rows.map(g=>g[metric]??0)),low=Math.min(0,...rows.map(g=>g[metric]??0)),range=high-low,zero=high/range*100;
 const selectedStats:Stat[]=player.position==="QB"?["passingYards","passingTouchdowns","rushingYards"]:player.position==="RB"?["rushingYards","rushingAttempts","receptions"]:["receivingYards","receptions","targets"];
 const recent=games.slice(0,3),prior=games.slice(3,8);
 const recentAvg=statMean(recent,metric),priorAvg=statMean(prior,metric);
 const home=games.filter(g=>g.team===g.home),away=games.filter(g=>g.team!==g.home);
 const homeAvg=statMean(home,metric),awayAvg=statMean(away,metric);
 return <div className="hm-profile"><button type="button" className="hm-group-back" onClick={back}>‹ All players</button><div className="hm-profile-hero" style={{"--team-tone":tones[player.team??""]??"#527b68"} as React.CSSProperties}><Portrait player={player} url={visuals[player.name]?.imageUrl}/><div><h2>{player.name}</h2><p>{player.team&&<Crest team={player.team}/>} {player.team??"Team unavailable"} · {player.position??"Position unavailable"}</p><small>{games.length} recorded appearances</small></div></div>
 <div className="hm-profile-metrics">{selectedStats.map(s=><div key={s}><small>{labels[s]} / game</small><strong>{fmt(statMean(games,s))}</strong></div>)}</div>
 <div className="hm-profile-body"><section className="hm-profile-chart"><div className="hm-overview-heading"><h2>Game performance</h2><Tabs value={windowSize} onValueChange={setWindowSize} className="hm-goose-tabs"><TabsList variant="underline" aria-label="History period" className="hm-goose-tablist">{[{id:"5",text:"L5"},{id:"10",text:"L10"},{id:"season",text:"Season"}].map(t=><TabsTrigger key={t.id} value={t.id}>{t.text}</TabsTrigger>)}</TabsList></Tabs></div><StatTabs stat={metric} onChange={setMetric}/><div className="hm-chart-stat"><strong>{fmt(average)}</strong><span>{labels[metric]}<small>{rows.length} recorded games</small></span></div>{rows.length?<div className="hm-player-chart hm-stored-chart">{rows.map(g=><div key={g.id}><strong>{fmt(g[metric])}</strong><div className="hm-player-chart-track hm-signed-track"><span className="hm-chart-zero" style={{top:zero+"%"}}/><i style={{top:((high-Math.max(0,g[metric]??0))/range*100)+"%",height:(Math.abs(g[metric]??0)/range*100)+"%"}}/></div><small>W{g.week??"?"}</small><small>{g.opponent}</small></div>)}</div>:<p>No recorded values for this statistic.</p>}</section>
 <aside className="hm-profile-notes"><h2>Research notes</h2><article className="hm-real-note"><h3>Recent production</h3>{recentAvg!==null&&priorAvg!==null?<><p>{labels[metric]}: {fmt(recentAvg)} per game in the latest {recent.length} recorded appearances, versus {fmt(priorAvg)} in the preceding {prior.length}.</p><small>Observed history, not a forecast.</small></>:<p>Insufficient comparable records.</p>}</article><article className="hm-real-note"><h3>Home and away</h3><p>Home: {fmt(homeAvg)} · Away: {fmt(awayAvg)}</p><small>{home.length} home and {away.length} away appearances. Averages exclude missing values.</small></article></aside></div></div>;
}
export function StoredAnalytics(){
 const [section,setSection]=useState("players");
 const [stat,setStat]=useState<Stat>("passingYards");
 const [query,setQuery]=useState("");
 const [selected,setSelected]=useState<Player|null>(null);
 const [game,setGame]=useState<Matchup|null>(null);
 const [limit,setLimit]=useState(30);
 const [retry,setRetry]=useState(0);
 const [result,setResult]=useState<{key:string;data:ResponseData}|null>(null);
 const scroll=useRef(0);
 const key=selected?"player="+encodeURIComponent(selected.id):section==="matchups"?"mode=matchups":"stat="+stat;
 useEffect(()=>{const controller=new AbortController();fetch("/api/analytics?"+key,{signal:controller.signal}).then(async r=>{const data=await r.json() as ResponseData;if(!controller.signal.aborted)setResult({key,data});}).catch(()=>{if(!controller.signal.aborted)setResult({key,data:{season:0,error:"Recorded statistics could not be loaded."}});});return()=>controller.abort();},[key,retry]);
 const data=result?.key===key?result.data:null;
 const rows=(data?.players??[]).filter(p=>(p.name+" "+(p.team??"")).toLowerCase().includes(query.toLowerCase().trim()));
 const shown=rows.slice(0,limit);
 const visuals=usePlayerVisuals(shown.map(p=>p.name));
 const leader=!query.trim()?rows[0]:undefined;
 function open(player:Player){scroll.current=window.scrollY;setSelected(player);window.scrollTo({top:0,behavior:"auto"});}
 function back(){setSelected(null);setGame(null);window.requestAnimationFrame(()=>window.scrollTo({top:scroll.current,behavior:"auto"}));}
 return <section className="hm-picks hm-detail-page"><header className="hm-detail-page-head"><div><h1>Analytics</h1><p>{data?.season?data.season+" regular season":"Recorded NFL statistics"}</p></div><span className="hm-home-preview-label">Stored data</span></header>
 {game?<MatchupDetail game={game} back={back}/>:<>{!selected&&<><Tabs value={section} onValueChange={v=>{setSection(v);setQuery("");}} className="hm-goose-tabs"><TabsList variant="underline" className="hm-goose-tablist" aria-label="Analytics section"><TabsTrigger value="players">Players</TabsTrigger><TabsTrigger value="matchups">Matchups</TabsTrigger></TabsList></Tabs>{section==="players"&&<div className="hm-detail-controls hm-analytics-filter"><input aria-label="Search players" placeholder="Search players or teams" value={query} onChange={e=>setQuery(e.target.value)}/><StatTabs stat={stat} onChange={v=>{setStat(v);setLimit(30);}}/></div>}</>}
 {!data?<p role="status" className="hm-overview-note">Loading recorded data…</p>:data.error?<div role="status"><p>{data.error}</p><button type="button" className="hm-group-back" onClick={()=>{setResult(null);setRetry(n=>n+1);}}>Retry</button>{selected&&<button type="button" className="hm-group-back" onClick={back}>All players</button>}</div>:selected&&data.player?<PlayerProfile key={selected.id} player={data.player} games={data.games??[]} stat={stat} back={back}/>:section==="players"?<><p className="hm-overview-note">Ranked among up to 100 qualifying players by recorded per-game average. Minimum 3 nonmissing games and positive total workload. Not a live projection.</p><div className={"hm-leaderboard"+(leader?" hm-has-leader":"")}>{leader&&<button type="button" className="hm-leader-feature" style={{"--team-tone":tones[leader.team??""]??"#527b68"} as React.CSSProperties} onClick={()=>open(leader)}><div className="hm-leader-portrait hm-real-leader-portrait"><Portrait player={leader} url={visuals[leader.name]?.imageUrl}/></div><div className="hm-leader-copy"><small>#1 · {leader.team??"NFL"} · {leader.position??""}</small><h2>{leader.name}</h2><strong>{fmt(leader.average)}</strong><span>{labels[stat]} / game</span><span>{leader.games} games ↗</span></div></button>}<section className="hm-player-directory"><div className="hm-overview-heading"><h2>{labels[stat]} leaders</h2><span className="hm-overview-tag">{rows.length} players</span></div>{shown.map(p=><button type="button" className="hm-player-row hm-ranked-player" key={p.id} onClick={()=>open(p)}><span className="hm-rank-index">{(data.players??[]).findIndex(x=>x.id===p.id)+1}</span><Portrait player={p} url={visuals[p.name]?.imageUrl}/><span className="hm-player-identity"><strong>{p.name}</strong><small>{p.team??"NFL"} · {p.position??""} · {p.games} games</small></span><span className="hm-player-number"><strong>{fmt(p.average)}</strong><small>per game</small></span><span>›</span></button>)}{!rows.length&&<p>No qualifying recorded players match.</p>}{rows.length>limit&&<button type="button" className="hm-group-back" onClick={()=>setLimit(n=>n+30)}>Show more players</button>}</section></div></>:<div className="hm-matchup-grid">{(data.matchups??[]).map(g=><button type="button" className="hm-game-card" key={g.id} onClick={()=>{scroll.current=window.scrollY;setGame(g);window.scrollTo({top:0,behavior:"auto"});}}><span className="hm-game-teams"><span><Crest team={g.away}/><b>{g.away}</b></span><small>at</small><span><Crest team={g.home}/><b>{g.home}</b></span></span><span className="hm-game-meta">{new Date(g.kickoff).toLocaleString()} <b>›</b></span></button>)}{!data.matchups?.length&&<p>No upcoming matchups in the recorded schedule.</p>}</div>}</>}</section>;
}
