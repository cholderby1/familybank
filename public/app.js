'use strict';
const $ = (s) => document.querySelector(s);
const show = (id, on) => { $(id).hidden = !on; };
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
let me = null;
let tab = 'chores';
let pollTimer = null;

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

async function api(url, opts) {
  const r = await fetch(url, { credentials: 'same-origin', ...opts });
  if (r.status === 401 && url !== '/api/login') { showLogin(); throw new Error('auth'); }
  return r;
}
const post = (url, body) => api(url, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
});

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function money(v, cur) {
  const n = Number(v);
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur && cur.length === 3 ? cur : 'USD' }).format(n); }
  catch { return '$' + n.toFixed(2); }
}
const cents = (c) => money(c / 100, 'USD');
const when = (iso) => new Date(iso).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function showLogin() {
  me = null;
  clearInterval(pollTimer);
  show('#app', false); show('#login', true);
}

async function start() {
  try {
    const r = await fetch('/api/me', { credentials: 'same-origin' });
    if (!r.ok) return showLogin();
    me = await r.json();
  } catch { return showLogin(); }
  show('#login', false); show('#app', true);
  $('#hello').textContent = 'Hi, ' + cap(me.name);

  const picker = $('#picker');
  picker.replaceChildren();
  if (me.role === 'parent' && me.people.length) {
    me.people.forEach((p) => picker.append(new Option(cap(p), p)));
    picker.value = me.people.includes(me.name) ? me.name : me.people[0];
    show('#pickerWrap', true);
  } else show('#pickerWrap', false);

  const who = $('#cWho');
  who.replaceChildren(new Option('Either child (first to tap)', ''));
  (me.kids || []).forEach((k) => who.append(new Option('Only ' + cap(k), k)));
  show('#choreForm', me.role === 'parent');
  show('#selfForm', me.role === 'child');
  $('#cRepeat').value = 'once';
  syncRepeat();
  setDefaultDue();

  setTab('chores');
  clearInterval(pollTimer);
  pollTimer = setInterval(() => { if (!document.hidden && tab === 'chores' && me) loadChores(true); }, 30000);
}

function setTab(t) {
  tab = t;
  $('#tabChores').setAttribute('aria-selected', String(t === 'chores'));
  $('#tabBank').setAttribute('aria-selected', String(t === 'bank'));
  show('#viewChores', t === 'chores');
  show('#viewBank', t === 'bank');
  if (t === 'chores') loadChores(); else loadBank();
}

/* ---------------- Bank ---------------- */
async function loadBank() {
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

/* ---------------- Chores ---------------- */
const ERRORS = {
  taken: 'Someone already took that one.',
  limit: 'You are at your limit of chores at once. Finish one first.',
  expired: 'That chore has expired.',
  forbidden: 'That chore is not for you.',
  state: 'That chore changed. The list has been refreshed.',
  nochore: 'That chore is gone.',
  nodb: 'Chores are not set up yet (no database connected).',
  db: 'The chore database is not reachable right now. Try again in a minute.',
  pending: 'You already have several waiting for a parent to check. Wait until they are looked at.',
};

function setDefaultDue() {
  const d = new Date(Date.now() + 86400e3);
  d.setHours(17, 0, 0, 0);
  const p = (n) => String(n).padStart(2, '0');
  $('#cDue').value = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

let lastChores = [];
let lastRecurring = [];
let limit = 3;

async function loadChores(quiet) {
  const msg = $('#choreMsg');
  if (!quiet) msg.textContent = '';
  let data;
  try {
    const r = await api('/api/chores');
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      msg.textContent = ERRORS[j.error] || 'Could not load chores. Try again in a minute.';
      return;
    }
    data = await r.json();
  } catch (e) { if (e.message !== 'auth' && !quiet) msg.textContent = 'Could not load chores. Check your connection.'; return; }
  msg.textContent = '';
  lastChores = data.chores;
  limit = data.limit;
  // Do not redraw the list under someone who is typing in it (the pay box on a review card).
  const typing = document.activeElement;
  if (quiet && typing && typing.tagName === 'INPUT' && $('#chores').contains(typing)) return;
  if (me.role === 'parent') {
    try {
      const rr = await api('/api/chores/recurring');
      if (rr.ok) lastRecurring = (await rr.json()).recurring;
    } catch (e) { /* keep the old list */ }
  }
  renderChores();
}

function actionBtn(label, cls, fn) {
  const b = el('button', 'small ' + cls, label);
  b.type = 'button';
  b.addEventListener('click', async () => {
    b.disabled = true;
    await fn();
    b.disabled = false;
  });
  return b;
}

async function doAction(id, name, body) {
  const msg = $('#choreMsg');
  try {
    const r = await post(`/api/chores/${id}/${name}`, body);
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      msg.textContent = ERRORS[j.error] || 'That did not work. Try again.';
    } else msg.textContent = '';
  } catch (e) { if (e.message !== 'auth') msg.textContent = 'Could not reach the server.'; }
  await loadChores(true);
}

function choreCard(c) {
  const card = el('div', 'card chore');
  const row = el('div', 'row');
  const t = el('span', 't', c.title);
  if (me.role === 'parent' && c.status === 'open') t.append(el('span', 'badge', c.assignedTo ? 'Only ' + cap(c.assignedTo) : 'Either child'));
  if (c.repeats && me.role === 'parent') t.append(el('span', 'badge', 'Repeats'));
  if (c.kind === 'self') t.append(el('span', 'badge', 'Reported by ' + cap(c.claimedBy)));
  const awaitingPay = c.kind === 'self' && c.status === 'done';
  const noPay = c.kind === 'self' && c.status === 'declined';
  row.append(t, el('span', 'pay', noPay ? '' : awaitingPay ? (me.role === 'parent' ? 'You set the pay' : 'Parent sets the pay') : cents(c.amountCents)));
  card.append(row);
  if (c.details) {
    const d = el('details', 'instr');
    d.append(el('summary', null, 'Instructions'), el('div', null, c.details));
    if (c.status === 'claimed' && me.role === 'child') d.open = true;
    card.append(d);
  }
  const late = c.status === 'claimed' && new Date(c.dueAt) < new Date();
  if (c.kind === 'self') card.append(el('p', 'meta', 'Reported ' + when(c.doneAt || c.dueAt)));
  else card.append(el('p', 'meta' + (late ? ' late' : ''), (late ? 'Overdue, was due ' : 'Due ') + when(c.dueAt)));
  if (c.claimedBy && me.role === 'parent' && c.kind !== 'self') card.append(el('p', 'meta', 'Taken by ' + cap(c.claimedBy)));
  if (c.reviewNote && c.status === 'claimed') card.append(el('p', 'note', 'Sent back: ' + c.reviewNote));
  if (c.status === 'declined') card.append(el('p', 'note', 'Not approved' + (c.reviewNote ? ': ' + c.reviewNote : '.')));
  return card;
}

function section(box, title, list, decorate) {
  if (!list.length) return;
  box.append(el('h2', null, title));
  list.forEach((c) => { const card = choreCard(c); decorate && decorate(card, c); box.append(card); });
}

function renderChores() {
  const box = $('#chores');
  box.replaceChildren();
  const by = (s) => lastChores.filter((c) => c.status === s);

  if (me.role === 'parent') {
    section(box, 'Waiting for your review', by('done'), (card, c) => {
      if (c.kind === 'self') {
        card.append(el('p', 'meta', cap(c.claimedBy) + ' did this on their own. It was not on the list.'));
        const lab = el('label', null, 'Pay for this ($, enter 0 for none)');
        const amt = document.createElement('input');
        amt.type = 'number'; amt.inputMode = 'decimal'; amt.min = '0'; amt.max = '500'; amt.step = '0.01';
        amt.id = 'pay' + c.id; lab.htmlFor = amt.id;
        card.append(lab, amt);
        card.append(actionBtn('Approve', '', async () => {
          if (amt.value.trim() === '') { $('#choreMsg').textContent = 'Enter the pay first. Use 0 if there is none.'; amt.focus(); return; }
          await doAction(c.id, 'approve', { amount: amt.value });
        }));
        card.append(actionBtn('Decline', 'alt', async () => {
          const note = prompt('Why not? (optional, they will see it)');
          if (note === null) return;
          await doAction(c.id, 'decline', { note });
        }));
        return;
      }
      card.append(el('p', 'meta', cap(c.claimedBy) + ' says it is done.'));
      card.append(actionBtn('Approve', '', () => doAction(c.id, 'approve')));
      card.append(actionBtn('Send back', 'alt', async () => {
        const note = prompt('What needs fixing? (optional)');
        if (note === null) return;
        await doAction(c.id, 'return', { note });
      }));
    });
    section(box, 'Approved: pay in Arvest', by('approved'), (card, c) => {
      card.append(el('p', 'meta', 'Send ' + cents(c.amountCents) + ' to ' + cap(c.claimedBy) + ' in the Arvest app, then tap Paid.'));
      card.append(actionBtn('Mark paid', '', () => doAction(c.id, 'paid')));
    });
    section(box, 'In progress', by('claimed'), (card, c) => {
      card.append(actionBtn('Release to list', 'alt', () => doAction(c.id, 'release')));
      card.append(actionBtn('Cancel', 'alt', () => doAction(c.id, 'cancel')));
    });
    section(box, 'Open', by('open'), (card, c) => {
      card.append(actionBtn('Cancel', 'alt', () => doAction(c.id, 'cancel')));
    });
    const old = lastChores.filter((c) => ['paid', 'expired', 'cancelled', 'declined'].includes(c.status));
    section(box, 'Recent (last 30 days)', old, (card, c) => {
      card.append(el('p', 'meta', cap(c.status) + (c.claimedBy ? ' · ' + cap(c.claimedBy) : '')));
      if (c.status === 'expired' || c.status === 'cancelled') card.append(actionBtn('Repost', 'alt', () => repost(c)));
    });
  } else {
    const mine = by('claimed');
    section(box, 'Available', by('open'), (card, c) => {
      const full = mine.length >= limit;
      const b = actionBtn(full ? 'At your limit' : 'Take it', '', async () => {
        await doAction(c.id, 'claim');
      });
      b.disabled = full;
      card.append(b);
    });
    section(box, 'Mine', mine, (card, c) => {
      card.append(actionBtn('Mark done', '', () => doAction(c.id, 'done')));
    });
    section(box, 'Waiting for a parent to check', by('done'));
    section(box, 'Approved, waiting to be paid', by('approved'));
    section(box, 'Paid', by('paid'));
    section(box, 'Not approved', by('declined'));
  }
  renderRecurring();
  if (!box.children.length) box.append(el('p', 'empty', me.role === 'parent' ? 'No chores yet. Post one above.' : 'No chores right now.'));
}

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function clock(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return ((h + 11) % 12 + 1) + ':' + String(m).padStart(2, '0') + (h < 12 ? ' AM' : ' PM');
}
function daysText(d) {
  if (d.length === 7) return 'Every day';
  if (d.join() === '1,2,3,4,5') return 'Weekdays';
  return d.map((n) => DAY[n]).join(', ');
}

async function doRecurring(id, name, body) {
  const msg = $('#choreMsg');
  try {
    const r = await post(`/api/chores/recurring/${id}/${name}`, body);
    if (!r.ok) msg.textContent = 'That did not work. Try again.'; else msg.textContent = '';
  } catch (e) { if (e.message !== 'auth') msg.textContent = 'Could not reach the server.'; }
  await loadChores(true);
}

function renderRecurring() {
  const box = $('#recurring');
  box.replaceChildren();
  if (me.role !== 'parent' || !lastRecurring.length) return;
  box.append(el('h2', null, 'Repeating chores'));
  lastRecurring.forEach((t) => {
    const card = el('div', 'card chore');
    const row = el('div', 'row');
    const title = el('span', 't', t.title);
    if (!t.active) title.append(el('span', 'badge', 'Paused'));
    row.append(title, el('span', 'pay', cents(t.amountCents)));
    card.append(row);
    card.append(el('p', 'meta', daysText(t.days) + ' · appears ' + clock(t.postTime) + ', due ' + clock(t.dueTime)));
    card.append(el('p', 'meta', t.assignedTo ? 'Only ' + cap(t.assignedTo) : 'Either child'));
    card.append(actionBtn(t.active ? 'Pause' : 'Resume', 'alt', () => doRecurring(t.id, 'pause', { active: !t.active })));
    card.append(actionBtn('Delete', 'alt', async () => {
      if (!confirm('Delete "' + t.title + '"? Copies already on the list that nobody has taken will be cancelled.')) return;
      await doRecurring(t.id, 'delete');
    }));
    box.append(card);
  });
}

function repost(c) {
  $('#cTitle').value = c.title;
  $('#cDetails').value = c.details || '';
  $('#cAmount').value = (c.amountCents / 100).toFixed(2);
  $('#cWho').value = c.assignedTo || '';
  setDefaultDue();
  $('#choreForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('#cTitle').focus();
}

function syncRepeat() {
  const v = $('#cRepeat').value;
  show('#onceBox', v === 'once');
  show('#repeatBox', v !== 'once');
  show('#daysBox', v === 'pick');
  $('#choreSubmit').textContent = v === 'once' ? 'Post chore' : 'Save repeating chore';
}
$('#cRepeat').addEventListener('change', syncRepeat);

$('#selfForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('#choreMsg');
  msg.textContent = '';
  try {
    const r = await post('/api/chores/self', { title: $('#sTitle').value, details: $('#sDetails').value });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { msg.textContent = j.message || ERRORS[j.error] || 'Could not send that.'; return; }
    $('#sTitle').value = ''; $('#sDetails').value = '';
  } catch (err) { if (err.message !== 'auth') msg.textContent = 'Could not reach the server.'; return; }
  loadChores(true);
});

$('#choreForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('#choreMsg');
  msg.textContent = '';
  msg.classList.remove('ok');
  const mode = $('#cRepeat').value;
  let url = '/api/chores', body = {
    title: $('#cTitle').value, details: $('#cDetails').value, amount: $('#cAmount').value,
    assignedTo: $('#cWho').value || null,
  };
  if (mode === 'once') {
    const due = new Date($('#cDue').value);
    if (isNaN(due)) { msg.textContent = 'Pick a due date and time.'; return; }
    body.dueAt = due.toISOString();
  } else {
    url = '/api/chores/recurring';
    body.days = mode === 'daily' ? [0, 1, 2, 3, 4, 5, 6]
      : mode === 'weekdays' ? [1, 2, 3, 4, 5]
      : [...document.querySelectorAll('input[name=day]:checked')].map((x) => Number(x.value));
    body.postTime = $('#cPost').value;
    body.dueTime = $('#cDueTime').value;
    if (!body.days.length) { msg.textContent = 'Pick at least one day.'; return; }
  }
  try {
    const r = await post(url, body);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { msg.textContent = j.message || ERRORS[j.error] || 'Could not post that chore.'; return; }
    $('#cTitle').value = ''; $('#cDetails').value = ''; $('#cAmount').value = ''; $('#cWho').value = '';
    document.querySelectorAll('input[name=day]').forEach((x) => { x.checked = false; });
    setDefaultDue();
  } catch (err) { if (err.message !== 'auth') msg.textContent = 'Could not reach the server.'; return; }
  loadChores(true);
});

/* ---------------- Login and wiring ---------------- */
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
$('#picker').addEventListener('change', loadBank);
$('#tabChores').addEventListener('click', () => setTab('chores'));
$('#tabBank').addEventListener('click', () => setTab('bank'));
$('#logout').addEventListener('click', async () => { await fetch('/api/logout', { method: 'POST' }); showLogin(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && me && tab === 'chores') loadChores(true); });

start();
