'use strict';
const $ = (s) => document.querySelector(s);
const show = (id, on) => { $(id).hidden = !on; };
let me = null;

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

async function api(url, opts) {
  const r = await fetch(url, { credentials: 'same-origin', ...opts });
  if (r.status === 401 && url !== '/api/login') { showLogin(); throw new Error('auth'); }
  return r;
}

function showLogin() {
  me = null;
  show('#app', false); show('#login', true);
}

async function start() {
  try {
    const r = await fetch('/api/me', { credentials: 'same-origin' });
    if (!r.ok) return showLogin();
    me = await r.json();
  } catch { return showLogin(); }
  show('#login', false); show('#app', true);
  $('#hello').textContent = 'Hi, ' + me.name.charAt(0).toUpperCase() + me.name.slice(1);
  const picker = $('#picker');
  picker.replaceChildren();
  if (me.role === 'parent' && me.people.length) {
    me.people.forEach((p) => picker.append(new Option(p.charAt(0).toUpperCase() + p.slice(1), p)));
    picker.value = me.people.includes(me.name) ? me.name : me.people[0];
    show('#pickerWrap', true);
  } else show('#pickerWrap', false);
  load();
}

function money(v, cur) {
  const n = Number(v);
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur && cur.length === 3 ? cur : 'USD' }).format(n); }
  catch { return '$' + n.toFixed(2); }
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

async function load() {
  const box = $('#accounts');
  $('#appMsg').textContent = '';
  box.replaceChildren(el('p', 'empty', 'Loading…'));
  const as = me.role === 'parent' ? $('#picker').value : '';
  let data;
  try {
    const r = await api('/api/accounts' + (as ? '?as=' + encodeURIComponent(as) : ''));
    if (!r.ok) throw new Error();
    data = await r.json();
  } catch (e) {
    if (e.message === 'auth') return;
    box.replaceChildren();
    $('#appMsg').textContent = 'Could not reach the bank right now. Try again in a few minutes.';
    return;
  }
  box.replaceChildren();
  if (!data.accounts.length) box.append(el('p', 'empty', 'No account is linked to this person yet.'));
  data.accounts.forEach((a) => {
    const card = el('div', 'card');
    card.append(el('p', 'acct', a.name), el('p', 'bal', money(a.balance, a.currency)));
    if (a.available != null && a.available !== a.balance)
      card.append(el('p', 'sub', 'Available ' + money(a.available, a.currency)));
    if (a.date) card.append(el('p', 'sub', 'Updated ' + new Date(a.date * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })));
    if (!a.transactions.length) card.append(el('p', 'empty',
      a.txNote === 'loading' ? 'Transactions are still loading. Check back in a few minutes.'
      : a.txNote ? 'Transactions are not available for this account.'
      : 'No transactions in the last 45 days.'));
    let lastDay = null;
    a.transactions.forEach((t) => {
      const day = t.posted ? new Date(t.posted * 1000).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) : 'Pending';
      if (day !== lastDay) { card.append(el('p', 'day', day)); lastDay = day; }
      const row = el('div', 'tx');
      const left = el('span', null, t.description);
      if (t.pending && t.posted) left.append(el('small', 'pend', 'Pending'));
      const n = Number(t.amount);
      const right = el('span', 'amt ' + (n >= 0 ? 'pos' : 'neg'), (n >= 0 ? '+' : '') + money(n, a.currency));
      row.append(left, right);
      card.append(row);
    });
    box.append(card);
  });
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#loginMsg').textContent = '';
  const r = await api('/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: $('#name').value, pin: $('#pin').value }),
  });
  if (r.ok) { $('#pin').value = ''; start(); }
  else $('#loginMsg').textContent = r.status === 429 ? 'Too many tries. Wait 15 minutes and try again.' : 'Name or passcode is wrong.';
});
$('#picker').addEventListener('change', load);
$('#logout').addEventListener('click', async () => { await fetch('/api/logout', { method: 'POST' }); showLogin(); });

start();
