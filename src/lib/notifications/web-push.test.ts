import {describe,it,expect} from "vitest";
import {createECDH,createHmac,createDecipheriv,createPublicKey,verify} from "node:crypto";
import {encryptPush,validDeviceKeys,vapidAuthorization} from "./web-push";
describe("Web Push cryptography",()=>{
 it("round trips a single RFC 8291 record using independent receiver derivation",()=>{
 const client=createECDH("prime256v1");client.generateKeys();const auth=Buffer.alloc(16,5),pub=client.getPublicKey();
 const body=encryptPush('{"kind":"digest"}',pub,auth,Buffer.alloc(16,7));
 expect(body.readUInt32BE(16)).toBe(4096);expect(body[20]).toBe(65);
 const server=body.subarray(21,86),salt=body.subarray(0,16);
 const h=(k:Buffer,v:Buffer)=>createHmac("sha256",k).update(v).digest();
 const ikm=h(h(auth,client.computeSecret(server)),Buffer.concat([Buffer.from("WebPush: info\0"),pub,server,Buffer.from([1])]));
 const prk=h(salt,ikm),key=h(prk,Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0,16),nonce=h(prk,Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0,12);
 const dec=createDecipheriv("aes-128-gcm",key,nonce);dec.setAuthTag(body.subarray(-16));const plain=Buffer.concat([dec.update(body.subarray(86,-16)),dec.final()]);expect(plain.at(-1)).toBe(2);expect(plain.subarray(0,-1).toString()).toBe('{"kind":"digest"}');
 expect(validDeviceKeys(pub.toString("base64url"),auth.toString("base64url"))).toBe(true);expect(validDeviceKeys("abc","abc")).toBe(false);
 });
 it("signs origin-scoped VAPID with an ES256 signature",()=>{const ec=createECDH("prime256v1");ec.generateKeys();const publicKey=ec.getPublicKey(),pub=publicKey.toString("base64url");const header=vapidAuthorization("https://fcm.googleapis.com/fcm/send/x",{pub,publicKey,privateKey:ec.getPrivateKey(),subject:"mailto:research@example.com"},1000);const jwt=header.split(",")[0]!.slice(8),parts=jwt.split(".");const key=createPublicKey({key:{kty:"EC",crv:"P-256",x:publicKey.subarray(1,33).toString("base64url"),y:publicKey.subarray(33).toString("base64url")},format:"jwk"});expect(verify("sha256",Buffer.from(parts.slice(0,2).join(".")),{key,dsaEncoding:"ieee-p1363"},Buffer.from(parts[2]!,"base64url"))).toBe(true);expect(JSON.parse(Buffer.from(parts[1]!,"base64url").toString()).aud).toBe("https://fcm.googleapis.com");});
});
