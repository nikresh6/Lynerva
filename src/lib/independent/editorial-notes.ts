/** Dated, manually researched editorial facts. Presentation only; never model features or a live feed. */
type Note={name:string;team:string;kind:'out'|'injury'|'replacement'|'trade';text:string;source:string;url:string};
const patriots='https://www.reuters.com/sports/patriots-plot-plans-qb-tommy-devito-rb-treveyon-henderson-practice--flm-2026-12-16/';
const notes:Note[]=[
{name:'Drake Maye',team:'NE',kind:'out',text:'Fibula fracture; New England has used its regular-season injured-reserve return slots. Not expected to return before the playoffs.',source:'Reuters · Dec 16',url:patriots},
{name:'A.J. Brown',team:'NE',kind:'out',text:'On injured reserve with a hamstring injury. A postseason return remains possible; regular-season return slots are exhausted.',source:'Reuters · Dec 16',url:patriots},
{name:'Raheim Sanders',team:'CLE',kind:'replacement',text:'Week 14 workload increased while Quinshon Judkins was inactive with a concussion. Continued lead-back usage depends on Judkins’ return.',source:'Browns · Dec 13',url:'https://www.clevelandbrowns.com/news/browns-27-falcons-13-final-score-stats-game-recap'},
{name:'Quinshon Judkins',team:'CLE',kind:'injury',text:'Inactive in Week 14 with a concussion; Week 15 availability is not established here.',source:'Browns · Dec 13',url:'https://www.clevelandbrowns.com/news/browns-27-falcons-13-final-score-stats-game-recap'},
{name:'Emmett Johnson',team:'KC',kind:'replacement',text:'Started during Kenneth Walker’s three-game groin-injury absence. Walker returned in Week 13 and Johnson’s role contracted.',source:'KCTV · Dec 2',url:'https://www.kctv5.com/2026/12/02/kenneth-walker-set-return-against-rams-with-no-injury-designation/'},
{name:'Jayden Daniels',team:'WAS',kind:'injury',text:'Exited Week 13 with an ankle injury. Listed as a full participant on Wednesday’s Week 15 report (left elbow); reduced recent volume is not evidence of a demotion.',source:'Commanders · Dec 16',url:'https://www.commanders.com/news/commanders-vs-falcons-week-15-injury-report-2026'},
{name:'Jacoby Brissett',team:'BAL',kind:'trade',text:'Acquired from Arizona on November 6. Earlier Arizona games should not be treated as Baltimore usage.',source:'Ravens · Nov 6',url:'https://www.baltimoreravens.com/news/jacoby-brissett-ravens-trade-cardinals-finalize-2026'},
];
const normalize=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]/g,'');
export function editorialNote(name:string,team:string,season:number,week:number,now=Date.now()){if(season!==2026||week!==15||now<Date.parse('2026-12-16T22:00:00Z')||now>=Date.parse('2026-12-22T08:00:00Z'))return undefined;return notes.find(n=>normalize(n.name)===normalize(name)&&n.team===team);}
export function teamEditorialNotes(team:string,season:number,week:number,now=Date.now()){return notes.filter(n=>n.team===team&&editorialNote(n.name,team,season,week,now));}
