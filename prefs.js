'use strict';
// Each person's app colors, saved in Postgres (Neon) so they follow the person to any phone.
// Only a color name and a light/dark choice are stored. Bank data never goes here.
const express = require('express');
const { Pool } = require('pg');

// Keep in step with COLORS in public/app.js.
const COLORS = ['blue', 'purple', 'pink', 'red', 'orange', 'green', 'teal', 'gray'];
const MODES = ['auto', 'light', 'dark'];
const DEFAULTS = { color: 'blue', mode: 'auto' };

const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 20000, idleTimeoutMillis: 10000 })
  : null;
if (pool) pool.on('error', (e) => console.error('prefs db idle error', e.message));

const SCHEMA = `
CREATE TABLE IF NOT EXISTS user_prefs (
  user_name TEXT PRIMARY KEY,
  color TEXT NOT NULL DEFAULT 'blue',
  mode TEXT NOT NULL DEFAULT 'auto',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);`;
let ready = null;
const init = () => (ready ||= pool.query(SCHEMA).catch((e) => { ready = null; throw e; }));

module.exports = function mount(app, { auth, loadUsers }) {
  const r = express.Router();
  r.use(auth);

  // Your own colors, or (parents only) someone else's with ?as=name.
  r.get('/', async (req, res) => {
    let name = req.user.name;
    const as = req.query.as ? String(req.query.as) : '';
    if (as && as !== name) {
      if (req.user.role !== 'parent') return res.status(403).json({ error: 'forbidden' });
      if (!loadUsers().some((u) => u.name === as)) return res.status(404).json({ error: 'nouser' });
      name = as;
    }
    if (!pool) return res.json({ ...DEFAULTS, saved: false });
    try {
      await init();
      const x = await pool.query('SELECT color, mode FROM user_prefs WHERE user_name=$1', [name]);
      res.json({ ...DEFAULTS, ...(x.rows[0] || {}), saved: true });
    } catch (e) {
      console.error('prefs get', e.message);
      res.json({ ...DEFAULTS, saved: false });
    }
  });

  // Everyone sets only their own.
  r.post('/', async (req, res) => {
    const b = req.body || {};
    const color = String(b.color || ''), mode = String(b.mode || '');
    if (!COLORS.includes(color) || !MODES.includes(mode)) return res.status(400).json({ error: 'bad' });
    if (!pool) return res.status(503).json({ error: 'nodb' });
    try {
      await init();
      await pool.query(
        `INSERT INTO user_prefs (user_name, color, mode) VALUES ($1,$2,$3)
         ON CONFLICT (user_name) DO UPDATE SET color=$2, mode=$3, updated_at=now()`,
        [req.user.name, color, mode]);
      res.json({ ok: true, color, mode });
    } catch (e) {
      console.error('prefs save', e.message);
      res.status(500).json({ error: 'db' });
    }
  });

  app.use('/api/prefs', r);
};
