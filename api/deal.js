// POST /api/deal  (Vercel function): the next voices in the shared deck, so neighbouring games differ.
'use strict';
const api = require('../lib/api.js');
const store = require('../lib/redis-store.js');
const { run } = require('../lib/http.js');

module.exports = (req, res) => run(req, res, 'POST', ({ body }) => api.postDeal(store, body));
