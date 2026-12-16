// POST /api/players  (Vercel function): claims a first name, once per name.
'use strict';
const api = require('../lib/api.js');
const store = require('../lib/redis-store.js');
const { run } = require('../lib/http.js');

module.exports = (req, res) => run(req, res, 'POST', ({ body, user }) => api.postPlayer(store, body, user));
