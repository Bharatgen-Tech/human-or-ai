// GET /api/health  (Vercel function): 200 when storage can be reached.
'use strict';
const api = require('../lib/api.js');
const store = require('../lib/redis-store.js');
const { run } = require('../lib/http.js');

module.exports = (req, res) => run(req, res, 'GET', () => api.getHealth(store, 'upstash'));
