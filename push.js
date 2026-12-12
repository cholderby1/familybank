'use strict';
// Web Push notifications, written with Node's built-in crypto so no extra package is needed.
// Notifications carry only a short sentence. Bank data never goes through here.
// Turned on by three settings: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT (see README).
const crypto = require('crypto');
const express = require('express');
const { Pool } = require('pg');

const PUB = process.env.VAPID_PUBLIC_KEY || '';
const PRIV = process.env.VAPID_PRIVATE_KEY || '';
const SUBJECT = process.env.VAPID_SUBJECT || '';
const MAX_DEVICES = 5; // per person
const HOSTS = ['.googleapis.com', '.mozilla.com', '.push.apple.com', '.windows.com']; // real push services only

const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 20000, idleTimeoutMillis: 10000 })
  : null;
if (pool) pool.on('error', (e) => console.error('push db idle error', e.message));
const enabled = !!(pool && PUB && PRIV && SUBJECT);

const b64u = (b) => Buffer.from(b).toString('base64url');
const unb64u = (s) => Buffer.from(String(s), 'base64url');
const hkdf = (ikm, salt, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));

// RFC 8291 (aes128gcm). `o` lets the test use the fixed keys from the RFC.
function encrypt(plain, p256dh, auth, o = {}) {
  const ua = unb64u(p256dh), authSecret = unb64u(auth);
  if (ua.length !== 65 || ua[0] !== 4 || authSecret.length !== 16) throw new Error('bad subscription keys');
  const ecdh = crypto.createECDH('prime256v1');
  if (o.asPrivate) ecdh.setPrivateKey(o.asPrivate); else ecdh.generateKeys();
  const asPub = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(ua);
  const salt = o.salt || crypto.randomBytes(16);
  const prk = hkdf(shared, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), ua, asPub]), 32);
  const cek = hkdf(prk, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(prk, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const sealed = Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0); head.writeUInt32BE(4096, 16); head[20] = 65;
  return Buffer.concat([head, asPub, sealed]);
}

// RFC 8292 (VAPID): proves to the push service that this server sent it.
let signingKey = null;
function vapid(endpoint, pub = PUB, priv = PRIV, subject = SUBJECT) {
  if (!signingKey) {
    const p = unb64u(pub);
    signingKey = crypto.createPrivateKey({
      key: { kty: 'EC', crv: 'P-256', x: b64u(p.subarray(1, 33)), y: b64u(p.subarray(33, 65)), d: b64u(unb64u(priv).length < 32 ? Buffer.concat([Buffer.alloc(32 - unb64u(priv).length), unb64u(priv)]) : unb64u(priv)) },
      format: 'jwk',
    });
  }
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }));
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), { key: signingKey, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${pub}`;
}

async function send(sub, payload) {
  const r = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
      TTL: '86400', Urgency: 'high', Authorization: vapid(sub.endpoint),
    },
    body: encrypt(Buffer.from(JSON.stringify(payload)), sub.p256dh, sub.auth),
    signal: AbortSignal.timeout(10000),
  });
  return r.status;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY,
  user_name TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_subs_user ON push_subs (user_name);`;
let ready = null;
const init = () => (ready ||= pool.query(SCHEMA).catch((e) => { ready = null; throw e; }));

// Tell some people something. Never throws and never blocks the request that caused it.
async function notify(names, payload) {
  if (!enabled || !names || !names.length) return 0;
  let sent = 0;
  try {
    await init();
    const { rows } = await pool.query('SELECT endpoint, p256dh, auth FROM push_subs WHERE user_name = ANY($1)', [names]);
    await Promise.all(rows.map(async (s) => {
      try {
        const st = await send(s, payload);
        if (st === 404 || st === 410) await pool.query('DELETE FROM push_subs WHERE endpoint=$1', [s.endpoint]);
        else if (st >= 200 && st < 300) sent++;
        else console.error('push refused, status', st);
      } catch (e) { console.error('push failed', e.message); }
    }));
  } catch (e) { console.error('push error', e.message); }
  return sent;
}

function mount(app, { auth }) {
  const r = express.Router();
  r.use(auth);
  const wrap = (fn) => async (req, res) => {
    try { await fn(req, res); } catch (e) { console.error('push route', e.message); res.status(500).json({ error: 'server' }); }
  };

  r.get('/key', (req, res) => res.json({ enabled, key: enabled ? PUB : null }));

  r.post('/subscribe', wrap(async (req, res) => {
    if (!enabled) return res.status(503).json({ error: 'off' });
    const s = (req.body || {}).subscription || {};
    const endpoint = String(s.endpoint || ''), p256dh = String((s.keys || {}).p256dh || ''), auth = String((s.keys || {}).auth || '');
    let host = '';
    try { const u = new URL(endpoint); if (u.protocol === 'https:') host = u.hostname; } catch { /* bad url */ }
    if (!host || endpoint.length > 600 || !HOSTS.some((h) => host.endsWith(h))) return res.status(400).json({ error: 'endpoint' });
    if (unb64u(p256dh).length !== 65 || unb64u(auth).length !== 16) return res.status(400).json({ error: 'keys' });
    await init();
    await pool.query(
      `INSERT INTO push_subs (endpoint, user_name, p256dh, auth) VALUES ($1,$2,$3,$4)
       ON CONFLICT (endpoint) DO UPDATE SET user_name=$2, p256dh=$3, auth=$4, created_at=now()`,
      [endpoint, req.user.name, p256dh, auth]);
    await pool.query(
      `DELETE FROM push_subs WHERE user_name=$1 AND endpoint NOT IN
         (SELECT endpoint FROM push_subs WHERE user_name=$1 ORDER BY created_at DESC LIMIT ${MAX_DEVICES})`, [req.user.name]);
    res.json({ ok: true });
  }));

  r.post('/unsubscribe', wrap(async (req, res) => {
    if (!enabled) return res.json({ ok: true });
    await init();
    await pool.query('DELETE FROM push_subs WHERE endpoint=$1 AND user_name=$2', [String((req.body || {}).endpoint || ''), req.user.name]);
    res.json({ ok: true });
  }));

  r.post('/test', wrap(async (req, res) => {
    const sent = await notify([req.user.name], { title: 'Family Bank', body: 'Notifications are working on this phone.', tag: 'test' });
    res.json({ sent });
  }));

  app.use('/api/push', r);
}

module.exports = { mount, notify, enabled, _t: { encrypt, vapid, send } };
