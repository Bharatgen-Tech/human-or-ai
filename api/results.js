// GET /api/results.csv?token=...  every answer
// GET /api/scores.csv?token=...   one row per player (vercel.json maps both .csv paths here)
// Needs the ADMIN_TOKEN environment variable set in the Vercel project.
'use strict';
const api = require('../lib/api.js');
const store = require('../lib/redis-store.js');
const { run } = require('../lib/http.js');

module.exports = (req, res) => run(req, res, 'GET', ({ query }) => api.getResults(store, query, process.env.ADMIN_TOKEN));
