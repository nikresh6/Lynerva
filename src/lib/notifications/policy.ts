export const MAX_DEVICES=100,MAX_PER_USER=3;
export function safePushEndpoint(value:string){
 try{const u=new URL(value);if(u.protocol!=="https:"||u.username||u.password||u.port||u.hash||value.length>2048)return false;
 return (u.hostname==="fcm.googleapis.com"&&u.pathname.startsWith("/fcm/send/"))||(u.hostname==="updates.push.services.mozilla.com"&&u.pathname.startsWith("/wpush/"))||((u.hostname==="web.push.apple.com"||u.hostname.endsWith(".push.apple.com"))&&u.pathname.length>1);}
 catch{return false;}
}
export function validTimezone(value:string){try{return value.length<=80&&Boolean(new Intl.DateTimeFormat("en",{timeZone:value}).format());}catch{return false;}}
export function isDeliveryWindow(now:number,zone:string){
 if(!validTimezone(zone))return false;
 const hour=Number(new Intl.DateTimeFormat("en-US",{timeZone:zone,hour:"numeric",hourCycle:"h23"}).format(new Date(now)));
 return hour>=9&&hour<20;
}
export function digestEvent(reportAt:string|null,now:number){
 const t=Date.parse(reportAt??"");
 if(!Number.isFinite(t)||t>now)return {kind:"status" as const,id:"status:no-report"};
 return now-t>48*3600000?{kind:"status" as const,id:"status:"+reportAt}:{kind:"digest" as const,id:"digest:"+reportAt};
}

export const TOPICS={pregame:1,results:2,digest:4,status:8} as const;
export type ResearchNotificationKind=keyof typeof TOPICS;
export const DEFAULT_TOPICS=12;
export function validTopics(v:unknown):v is number{return typeof v==="number"&&Number.isInteger(v)&&v>=1&&v<=15;}
type Event={kind:ResearchNotificationKind;id:string};
const time=(v:string|null)=>Date.parse(v??"");
export function researchEvents(input:{marketAt:string|null;marketStoredAt:string|null;nextKickoff:string|null;settledAt:string|null;reportAt:string|null},now:number):Event[]{
 const events:Event[]=[];
 const m=time(input.marketAt),stored=time(input.marketStoredAt),kick=time(input.nextKickoff),settled=time(input.settledAt),report=time(input.reportAt);
 if(Number.isFinite(settled)&&settled<=now&&now-settled<=36*3600000)events.push({kind:"results",id:"results:"+input.settledAt});
 if(Number.isFinite(m)&&Number.isFinite(stored)&&m<=now&&stored<=now&&m<=stored+60000&&now-Math.min(m,stored)<=35*60000&&kick>now&&kick-now<=6*3600000)events.push({kind:"pregame",id:"pregame:"+new Date(kick).toISOString().slice(0,10)});
 if(Number.isFinite(report)&&report<=now&&now-report<=48*3600000)events.push({kind:"digest",id:"digest:"+input.reportAt});
 else events.push({kind:"status",id:"status:"+((Number.isFinite(report)&&report<=now)?input.reportAt:"no-report")});
 return events;
}
export function chooseResearchEvent(events:Event[],topics:unknown,last:unknown){
 const mask=validTopics(topics)?topics:DEFAULT_TOPICS;
 const seen=last&&typeof last==="object"?last as Record<string,unknown>:{};
 return events.find(e=>(mask&TOPICS[e.kind])!==0&&seen[e.kind]!==e.id)??null;
}
