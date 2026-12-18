'use strict';
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SECRET = process.env.SESSION_SECRET || '';
const PLAID_ID = process.env.PLAID_CLIENT_ID || '';
const PLAID_SECRET = process.env.PLAID_SECRET || '';
const PLAID_TOKEN = process.env.PLAID_ACCESS_TOKEN || '';
const PLAID_BASE = 'https://' + (process.env.PLAID_ENV === 'sandbox' ? 'sandbox' : 'production') + '.plaid.com';
if (SECRET.length < 32 || !PLAID_ID || !PLAID_SECRET || !PLAID_TOKEN) {
  console.error('Missing SESSION_SECRET or Plaid settings. See README.md.');
  process.exit(1);
}
const PORT = process.env.PORT || 3000;
const SECURE = process.env.NODE_ENV === 'production';
const USERS_FILE = path.join(__dirname, 'data', 'users.json');
const SESSION_DAYS = 30;

// ---- users (file, or USERS_JSON env var for hosts with no disk) ----
function loadUsers() {
  try {
    if (process.env.USERS_JSON) return JSON.parse(process.env.USERS_JSON);
    return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
  } catch { return []; }
}
const hashPin = (pin, salt) => crypto.scryptSync(pin, salt, 32);
function checkPin(user, pin) {
  const salt = user ? user.salt : 'dummy-salt-for-timing';
  const got = hashPin(String(pin), salt);
  const want = user ? Buffer.from(user.hash, 'hex') : Buffer.alloc(32);
  return crypto.timingSafeEqual(got, want) && !!user;
}

// ---- signed session cookie ----
const b64 = (s) => Buffer.from(s).toString('base64url');
const mac = (s) => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
function makeToken(name) {
  const body = b64(JSON.stringify({ n: name, e: Date.now() + SESSION_DAYS * 864e5 }));
  return body + '.' + mac(body);
}
function readToken(tok) {
  const [body, sig] = String(tok || '').split('.');
  if (!body || !sig) return null;
  const a = Buffer.from(sig), b = Buffer.from(mac(body));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return p.e > Date.now() ? p.n : null;
  } catch { return null; }
}
function cookie(req, name) {
  const m = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(name + '='));
  return m ? m.slice(name.length + 1) : '';
}
function auth(req, res, next) {
  const name = readToken(cookie(req, 'sid'));
  const user = name && loadUsers().find((u) => u.name === name);
  if (!user) return res.status(401).json({ error: 'auth' });
  req.user = user;
  next();
}

// ---- login rate limit ----
const fails = new Map();
const isLocked = (k) => { const f = fails.get(k); return f && f.n >= 5 && Date.now() < f.until; };
function noteFail(k) {
  const f = fails.get(k) || { n: 0 };
  if (f.until && Date.now() >= f.until) f.n = 0;
  f.n++;
  if (f.n >= 5) f.until = Date.now() + 15 * 60e3;
  fails.set(k, f);
}

// ---- Plaid (client id, secret and access token stay on this server only) ----
async function plaid(pathname, body) {
  const r = await fetch(PLAID_BASE + pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'PLAID-CLIENT-ID': PLAID_ID, 'PLAID-SECRET': PLAID_SECRET },
    body: JSON.stringify({ access_token: PLAID_TOKEN, ...body }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error('plaid ' + (j.error_code || r.status)); e.code = j.error_code; throw e; }
  return j;
}

const cache = new Map();
async function fetchAccounts(ids) {
  const key = [...ids].sort().join(',');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < 5 * 60e3) return hit.v;

  const bal = await plaid('/accounts/balance/get', { options: { account_ids: ids } });
  // Always filter again here, whatever Plaid returned.
  const accts = (bal.accounts || []).filter((a) => ids.includes(a.account_id));

  let txs = [], txNote = '';
  try {
    const day = (d) => d.toISOString().slice(0, 10);
    const t = await plaid('/transactions/get', {
      start_date: day(new Date(Date.now() - 45 * 864e5)),
      end_date: day(new Date()),
      options: { account_ids: ids, count: 250 },
    });
    txs = t.transactions || [];
  } catch (e) {
    txNote = e.code === 'PRODUCT_NOT_READY' ? 'loading' : 'unavailable';
  }

  const v = accts.map((a) => ({
    id: a.account_id,
    name: a.name + (a.mask ? ' ••' + a.mask : ''),
    currency: a.balances.iso_currency_code || 'USD',
    balance: a.balances.current,
    available: a.balances.available ?? a.balances.current,
    date: Math.floor(Date.now() / 1000),
    txNote,
    transactions: txs.filter((t) => t.account_id === a.account_id).map((t) => ({
      id: t.transaction_id,
      posted: Math.floor(Date.parse(t.date + 'T12:00:00Z') / 1000),
      amount: String(-t.amount), // Plaid shows money leaving as positive; flip it
      description: t.merchant_name || t.name,
      pending: !!t.pending,
    })).sort((x, y) => y.posted - x.posted),
  }));
  cache.set(key, { t: Date.now(), v });
  return v;
}

// ---- app ----
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use(express.json({ limit: '8kb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.post('/api/login', (req, res) => {
  if (!req.is('json')) return res.status(415).end();
  const name = String(req.body.name || '').trim().toLowerCase();
  const key = req.ip + '|' + name;
  if (isLocked(key)) return res.status(429).json({ error: 'locked' });
  const user = loadUsers().find((u) => u.name === name);
  if (!checkPin(user, req.body.pin || '')) { noteFail(key); return res.status(401).json({ error: 'bad' }); }
  fails.delete(key);
  res.setHeader('Set-Cookie', `sid=${makeToken(user.name)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}${SECURE ? '; Secure' : ''}`);
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
  res.json({ ok: true });
});

app.get('/api/me', auth, (req, res) => {
  const people = req.user.role === 'parent' ? loadUsers().filter((u) => (u.accounts || []).length).map((u) => u.name) : [];
  const kids = req.user.role === 'parent' ? loadUsers().filter((u) => u.role === 'child').map((u) => u.name) : [];
  const parents = req.user.role === 'parent' ? loadUsers().filter((u) => u.role === 'parent').map((u) => u.name) : [];
  res.json({ name: req.user.name, role: req.user.role, people, kids, parents });
});

app.get('/api/accounts', auth, async (req, res) => {
  let target = req.user;
  const as = req.query.as;
  if (as && as !== req.user.name) {
    if (req.user.role !== 'parent') return res.status(403).json({ error: 'forbidden' });
    target = loadUsers().find((u) => u.name === as);
    if (!target) return res.status(404).json({ error: 'nouser' });
  }
  const ids = target.accounts || [];
  if (!ids.length) return res.json({ accounts: [] });
  try {
    res.json({ accounts: await fetchAccounts(ids) });
  } catch (e) {
    console.error(e.message);
    res.status(502).json({ error: 'bank' });
  }
});

require('./push').mount(app, { auth });
require('./chores')(app, { auth, loadUsers });
require('./prefs')(app, { auth, loadUsers });

app.listen(PORT, () => console.log('Family bank viewer on port ' + PORT));
