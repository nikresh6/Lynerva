// RFC 8291 single-record aes128gcm and RFC 8292 VAPID. No external SDK or
// paid delivery service. Never log endpoint, encryption keys or JWT.
import {createECDH,createHmac,createCipheriv,createPrivateKey,sign,randomBytes} from "node:crypto";
import {safePushEndpoint,type ResearchNotificationKind} from "./policy";
export function decodeKey(v:string,bytes:number){
 if(!/^[A-Za-z0-9_-]+$/.test(v))throw Error("Invalid key");
 const b=Buffer.from(v,"base64url");if(b.length!==bytes||b.toString("base64url")!==v)throw Error("Invalid key");return b;
}
export function validDeviceKeys(p256dh:string,auth:string){
 try{const p=decodeKey(p256dh,65);decodeKey(auth,16);if(p[0]!==4)return false;const ec=createECDH("prime256v1");ec.generateKeys();ec.computeSecret(p);return true;}catch{return false;}
}
const mac=(key:Buffer,data:Buffer)=>createHmac("sha256",key).update(data).digest();
const expand=(key:Buffer,info:Buffer,len:number)=>mac(key,Buffer.concat([info,Buffer.from([1])])).subarray(0,len);
export function encryptPush(message:string,clientPublic:Buffer,auth:Buffer,salt=randomBytes(16),privateKey?:Buffer){
 const ec=createECDH("prime256v1");if(privateKey)ec.setPrivateKey(privateKey);else ec.generateKeys();
 const publicKey=ec.getPublicKey(),shared=ec.computeSecret(clientPublic);
 const ikm=expand(mac(auth,shared),Buffer.concat([Buffer.from("WebPush: info\0"),clientPublic,publicKey]),32);
 const prk=mac(salt,ikm),key=expand(prk,Buffer.from("Content-Encoding: aes128gcm\0"),16),nonce=expand(prk,Buffer.from("Content-Encoding: nonce\0"),12);
 const plain=Buffer.concat([Buffer.from(message),Buffer.from([2])]);if(plain.length>3800)throw Error("Push payload too large");
 const cipher=createCipheriv("aes-128-gcm",key,nonce),encrypted=Buffer.concat([cipher.update(plain),cipher.final(),cipher.getAuthTag()]);
 const header=Buffer.alloc(5);header.writeUInt32BE(4096,0);header[4]=publicKey.length;
 return Buffer.concat([salt,header,publicKey,encrypted]);
}
export function pushConfig(){
 try{
 const pub=process.env.PUSH_VAPID_PUBLIC_KEY??"",priv=process.env.PUSH_VAPID_PRIVATE_KEY??"",subject=process.env.PUSH_VAPID_SUBJECT??"";
 const publicKey=decodeKey(pub,65),privateKey=decodeKey(priv,32);
 if(!/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/.test(subject))return null;
 const ec=createECDH("prime256v1");ec.setPrivateKey(privateKey);if(!ec.getPublicKey().equals(publicKey))return null;
 return {pub,publicKey,privateKey,subject};
 }catch{return null;}
}
export function vapidAuthorization(endpoint:string,config:NonNullable<ReturnType<typeof pushConfig>>,now=Date.now()){
 const key=createPrivateKey({key:{kty:"EC",crv:"P-256",x:config.publicKey.subarray(1,33).toString("base64url"),y:config.publicKey.subarray(33).toString("base64url"),d:config.privateKey.toString("base64url")},format:"jwk"});
 const b64=(o:object)=>Buffer.from(JSON.stringify(o)).toString("base64url");
 const jwt=b64({typ:"JWT",alg:"ES256"})+"."+b64({aud:new URL(endpoint).origin,exp:Math.floor(now/1000)+3600,sub:config.subject});
 return "vapid t="+jwt+"."+sign("sha256",Buffer.from(jwt),{key,dsaEncoding:"ieee-p1363"}).toString("base64url")+", k="+config.pub;
}
export async function sendResearchPush(device:{endpoint:string;p256dh:string;auth_secret:string},kind:ResearchNotificationKind,config:NonNullable<ReturnType<typeof pushConfig>>){
 if(!safePushEndpoint(device.endpoint)||!validDeviceKeys(device.p256dh,device.auth_secret))return "invalid";
 const body=encryptPush(JSON.stringify({kind}),decodeKey(device.p256dh,65),decodeKey(device.auth_secret,16));
 const reply=await fetch(device.endpoint,{method:"POST",headers:{Authorization:vapidAuthorization(device.endpoint,config),"Content-Encoding":"aes128gcm","Content-Type":"application/octet-stream",TTL:"300",Urgency:"normal"},body:new Uint8Array(body),redirect:"error",signal:AbortSignal.timeout(7000)});
 await reply.body?.cancel().catch(()=>undefined);
 return reply.status===404||reply.status===410?"expired":reply.ok?"accepted":reply.status===429?"rate-limited":"failed";
}
