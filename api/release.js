// POST /api/release  (Vercel function): a player who quit mid-game gets their name back.
'use strict';
const api = require('../lib/api.js');
const store = require('../lib/redis-store.js');
const { run } = require('../lib/http.js');

module.exports = (req, res) => run(req, res, 'POST', ({ body }) => api.postRelease(store, body));
