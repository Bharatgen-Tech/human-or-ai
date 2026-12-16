// POST /api/scores  (Vercel function): saves a player's final score and time.
'use strict';
const api = require('../lib/api.js');
const store = require('../lib/redis-store.js');
const { run } = require('../lib/http.js');

module.exports = (req, res) => run(req, res, 'POST', ({ body, user }) => api.postScore(store, body, user));
