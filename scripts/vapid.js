'use strict';
// Makes the three settings that turn on notifications. Run: npm run vapid
// The private key is a secret: put it in .env and Render's Environment page only.
const crypto = require('crypto');

const ecdh = crypto.createECDH('prime256v1');
ecdh.generateKeys();
const pub = ecdh.getPublicKey().toString('base64url'); // 65 bytes, uncompressed
let priv = ecdh.getPrivateKey();
if (priv.length < 32) priv = Buffer.concat([Buffer.alloc(32 - priv.length), priv]);

console.log('VAPID_PUBLIC_KEY=' + pub);
console.log('VAPID_PRIVATE_KEY=' + priv.toString('base64url'));
console.log('VAPID_SUBJECT=mailto:YOUR-EMAIL-HERE');
