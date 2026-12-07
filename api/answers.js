// POST /api/answers  (Vercel function)
'use strict';

const { cleanAnswer, MAX_BATCH } = require('../lib/core.js');
const store = require('../lib/redis-store.js');
const { send, readJson } = require('../lib/http.js');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' }, { Allow: 'POST' });
  let body;
  try { body = await readJson(req); } catch (e) { return send(res, e.status || 400, { error: e.message }); }

  const list = Array.isArray(body && body.answers) ? body.answers.slice(0, MAX_BATCH) : [];
  const clean = [];
  const rejected = [];
  for (const a of list) {
    const c = cleanAnswer(a);
    if (c) clean.push(c); else rejected.push(a && a.answer_id != null ? a.answer_id : null);
  }
  try {
    const saved = await store.add(clean);
    send(res, 200, { saved, duplicates: clean.length - saved, accepted: clean.map((c) => c.answer_id), rejected });
  } catch (e) {
    // 503 tells the phone to keep the answers and try again later.
    console.error(e.message);
    send(res, 503, { error: e.code === 'NO_STORAGE' ? 'storage not configured' : 'storage unavailable' });
  }
};
