// GET /api/scoreboard  (Vercel function): aggregate totals per source, safe to show publicly.
'use strict';
const api = require('../lib/api.js');
const store = require('../lib/redis-store.js');
const { run } = require('../lib/http.js');

module.exports = (req, res) => run(req, res, 'GET', () => api.getScoreboard(store));
