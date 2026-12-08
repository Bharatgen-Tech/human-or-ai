// GET /api/leaderboard?limit=10&me=<name>  (Vercel function)
'use strict';
const api = require('../lib/api.js');
const store = require('../lib/redis-store.js');
const { run } = require('../lib/http.js');

module.exports = (req, res) => run(req, res, 'GET', ({ query }) => api.getLeaderboard(store, query));
