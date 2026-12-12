'use strict';
// Usage:
//   node scripts/setup.js init
//   node --env-file=.env scripts/setup.js accounts
//   node scripts/setup.js adduser <name> <parent|child> [accountId,accountId]
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');

const root = path.join(__dirname, '..');
const envFile = path.join(root, '.env');
const usersFile = path.join(root, 'data', 'users.json');
const [cmd, ...args] = process.argv.slice(2);

async function init() {
  if (fs.existsSync(envFile)) return console.log('.env already exists. Open it and make sure it has the lines shown in the README.');
  fs.writeFileSync(envFile,
    'PLAID_CLIENT_ID=\nPLAID_SECRET=\nPLAID_ENV=production\nSESSION_SECRET=' + crypto.randomBytes(32).toString('hex') + '\n',
    { mode: 0o600 });
  console.log('Created .env. Open it and paste your Plaid client ID and Production secret after the = signs.');
}

async function accounts() {
  const { PLAID_CLIENT_ID: id, PLAID_SECRET: sec, PLAID_ACCESS_TOKEN: tok, PLAID_ENV: env } = process.env;
  if (!id || !sec || !tok) return console.log('Fill in .env and run "npm run link" first.');
  const r = await fetch(`https://${env === 'sandbox' ? 'sandbox' : 'production'}.plaid.com/accounts/get`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'PLAID-CLIENT-ID': id, 'PLAID-SECRET': sec },
    body: JSON.stringify({ access_token: tok }),
  });
  const d = await r.json();
  if (!r.ok) return console.log('Plaid error: ' + (d.error_code || r.status));
  d.accounts.forEach((a) => console.log(`${a.name}${a.mask ? ' ••' + a.mask : ''} (${a.subtype || a.type})\n  id: ${a.account_id}\n  balance: ${a.balances.current}\n`));
}

function ask(q) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl._writeToOutput = (s) => { if (s.includes(q)) process.stdout.write(s); };
  return new Promise((res) => rl.question(q, (a) => { rl.close(); console.log(); res(a); }));
}

async function adduser() {
  const [nameRaw, role, ids] = args;
  const name = (nameRaw || '').toLowerCase();
  if (!name || !['parent', 'child'].includes(role)) return console.log('Usage: adduser <name> <parent|child> [accountId,accountId]');
  const pin = await ask('Passcode for ' + name + ' (6+ characters): ');
  if (pin.length < 6) return console.log('Too short.');
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pin, salt, 32).toString('hex');
  let users = [];
  try { users = JSON.parse(fs.readFileSync(usersFile, 'utf8')); } catch {}
  users = users.filter((u) => u.name !== name);
  users.push({ name, role, salt, hash, accounts: ids ? ids.split(',').map((s) => s.trim()) : [] });
  fs.writeFileSync(usersFile, JSON.stringify(users, null, 2), { mode: 0o600 });
  console.log('Saved ' + name + '.');
}

({ init, accounts, adduser }[cmd] || (async () => console.log('Commands: init, accounts, adduser')))().catch((e) => console.log('Error: ' + e.message));
