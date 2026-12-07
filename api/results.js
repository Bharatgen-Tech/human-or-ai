// GET /api/results.csv?token=...  (Vercel function; vercel.json maps the .csv path here)
// Needs the ADMIN_TOKEN environment variable set in the Vercel project.
'use strict';

const { toCsv, tokenOk } = require('../lib/core.js');
const store = require('../lib/redis-store.js');
const { send, query } = require('../lib/http.js');

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return send(res, 405, { error: 'method not allowed' }, { Allow: 'GET' });
  if (!tokenOk(query(req).get('token'), process.env.ADMIN_TOKEN)) return send(res, 401, 'Admin token required');
  try {
    const rows = await store.all();
    send(res, 200, toCsv(rows), {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="results.csv"',
      'Cache-Control': 'no-store',
    });
  } catch (e) {
    console.error(e.message);
    send(res, 503, e.code === 'NO_STORAGE' ? 'Storage not configured' : 'Storage unavailable');
  }
};
