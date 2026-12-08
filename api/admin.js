// POST /api/admin  (Vercel function): release a name or reset everything. Needs ADMIN_TOKEN.
'use strict';
const api = require('../lib/api.js');
const store = require('../lib/redis-store.js');
const { run } = require('../lib/http.js');

module.exports = (req, res) => run(req, res, 'POST', ({ body, headers, query }) =>
  api.postAdmin(store, body, api.bearer(headers) || query.get('token'), process.env.ADMIN_TOKEN));
