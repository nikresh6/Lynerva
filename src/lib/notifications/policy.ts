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
