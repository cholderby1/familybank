'use strict';
// One-time: connect Arvest through Plaid Link on this computer.
// Saves PLAID_ACCESS_TOKEN into .env (never shown on screen).
const http = require('http');
const fs = require('fs');
const path = require('path');

const envFile = path.join(__dirname, '..', '.env');
const { PLAID_CLIENT_ID: ID, PLAID_SECRET: SEC, PLAID_ACCESS_TOKEN: TOK, PLAID_ENV: ENV } = process.env;
const BASE = `https://${ENV === 'sandbox' ? 'sandbox' : 'production'}.plaid.com`;

if (!ID || !SEC) { console.log('Fill in PLAID_CLIENT_ID and PLAID_SECRET in .env first.'); process.exit(0); }
if (TOK) { console.log('Already linked. Linking again would use another of your 10 free Plaid connections.'); process.exit(0); }

async function plaid(p, body) {
  const r = await fetch(BASE + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'PLAID-CLIENT-ID': ID, 'PLAID-SECRET': SEC },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error_message || 'HTTP ' + r.status); e.code = j.error_code; throw e; }
  return j;
}

const page = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect Arvest</title>
<body style="font:16px system-ui;max-width:480px;margin:40px auto;padding:0 16px">
<h1>Connect Arvest</h1>
<p>This uses one of your 10 free Plaid connections, so do it once.</p>
<button id="b" style="font:inherit;padding:12px 18px">Connect bank</button>
<p id="m"></p>
<script src="https://cdn.plaid.com/link/v2/stable/link-initialize.js"></script>
<script>
var m = document.getElementById('m');
document.getElementById('b').onclick = async function () {
  var r = await fetch('/token', { method: 'POST' });
  var j = await r.json();
  if (!j.link_token) { m.textContent = 'Could not start: ' + (j.error || 'unknown error'); return; }
  Plaid.create({
    token: j.link_token,
    onSuccess: async function (pt) {
      var x = await fetch('/exchange', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ public_token: pt }) });
      m.textContent = x.ok ? 'Connected. You can close this page and go back to the terminal.' : 'Saving failed. Check the terminal.';
    },
    onExit: function (e) { if (e) m.textContent = 'Link closed: ' + (e.display_message || e.error_code || 'error'); }
  }).open();
};
</script>`;

const body = (req) => new Promise((res) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => res(d)); });
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(page); }
    if (req.method === 'POST' && req.url === '/token') {
      const j = await plaid('/link/token/create', {
        client_name: 'Family Bank', language: 'en', country_codes: ['US'],
        user: { client_user_id: 'family-bank-owner' },
        products: ['auth'], optional_products: ['transactions'],
      });
      return send(res, 200, { link_token: j.link_token });
    }
    if (req.method === 'POST' && req.url === '/exchange') {
      const { public_token } = JSON.parse(await body(req));
      const j = await plaid('/item/public_token/exchange', { public_token });
      fs.appendFileSync(envFile, `PLAID_ACCESS_TOKEN=${j.access_token}\n`);
      console.log('Connected. Saved PLAID_ACCESS_TOKEN to .env. Next: npm run accounts');
      send(res, 200, { ok: true });
      return setTimeout(() => server.close(() => process.exit(0)), 500);
    }
    res.writeHead(404); res.end();
  } catch (e) {
    console.log('Plaid error: ' + (e.code || e.message));
    send(res, 500, { error: e.code || e.message });
  }
});
server.listen(8080, '127.0.0.1', () => console.log('Open http://localhost:8080 in your browser.'));
