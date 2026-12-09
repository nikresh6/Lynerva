import {createECDH} from "node:crypto";
const key=createECDH("prime256v1");key.generateKeys();
console.log("PUSH_VAPID_PUBLIC_KEY="+key.getPublicKey().toString("base64url"));
console.log("PUSH_VAPID_PRIVATE_KEY="+key.getPrivateKey().toString("base64url"));
console.log("PUSH_VAPID_SUBJECT=mailto:your-real-contact@example.com");
// Set values as server environment variables; never commit the private key.
