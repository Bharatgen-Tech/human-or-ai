// GET /api/leaderboard?limit=10&me=<name>&lang=<code>  (Vercel function; lang: one language's board, or leave out for all)
'use strict';
const api = require('../lib/api.js');
const store = require('../lib/host-store.js');
const { run } = require('../lib/http.js');

module.exports = (req, res) => run(req, res, 'GET', ({ query }) => api.getLeaderboard(store, query));
