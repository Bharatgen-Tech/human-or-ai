// GET /api/scoreboard  (Vercel function): aggregate totals per source, safe to show publicly.
'use strict';

const { scoreboard } = require('../lib/core.js');
const store = require('../lib/redis-store.js');
const { send } = require('../lib/http.js');

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return send(res, 405, { error: 'method not allowed' }, { Allow: 'GET' });
  try {
    const rows = await store.all();
    send(res, 200, { first_games: scoreboard(rows, true), all_games: scoreboard(rows, false) }, { 'Cache-Control': 'no-store' });
  } catch (e) {
    console.error(e.message);
    send(res, 503, { error: e.code === 'NO_STORAGE' ? 'storage not configured' : 'storage unavailable' });
  }
};
