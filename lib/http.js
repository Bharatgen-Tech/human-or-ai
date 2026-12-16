// Small HTTP helpers shared by the Vercel functions and the reference server.
'use strict';

const { MAX_BODY } = require('./core.js');

function send(res, status, body, headers = {}) {
  const isObj = typeof body === 'object' && body !== null && !Buffer.isBuffer(body);
  res.statusCode = status;
  res.setHeader('Content-Type', isObj ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(isObj ? JSON.stringify(body) : body);
}

// Returns the parsed JSON body, or throws with .status set.
async function readJson(req) {
  // On Vercel, req.body is already parsed (and its getter throws on invalid JSON).
  let pre;
  try { pre = req.body; } catch { throw Object.assign(new Error('bad json'), { status: 400 }); }
  if (pre !== undefined && pre !== null && pre !== '') {
    if (typeof pre === 'object' && !Buffer.isBuffer(pre)) return pre;
    const text = Buffer.isBuffer(pre) ? pre.toString('utf8') : String(pre);
    if (text.length > MAX_BODY) throw Object.assign(new Error('too large'), { status: 413 });
    try { return JSON.parse(text); } catch { throw Object.assign(new Error('bad json'), { status: 400 }); }
  }
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw Object.assign(new Error('too large'), { status: 413 });
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw Object.assign(new Error('bad json'), { status: 400 }); }
}

function query(req) {
  return new URL(req.url, 'http://local').searchParams;
}

// Runs one API handler from lib/api.js for a request and writes its answer.
// Storage problems become 503, which tells the game to keep its data and try again later.
// When Appwrite auth is configured, every API call (except /api/health) needs a session.
async function run(req, res, method, handler) {
  const auth = require('./auth');
  let user = req.authUser || null;
  if (auth.AUTH_ENABLED) {
    let path = '/api/unknown';
    try {
      path = new URL(req.url, 'http://local').pathname;
    } catch { /* keep default */ }
    if (!path.startsWith('/api/')) path = `/api/${path.replace(/^\//, '')}`;
    const g = await auth.gate(req, res, path);
    if (!g.allowed) return;
    user = g.user || user;
  }
  if (req.method !== method) return send(res, 405, { error: 'method not allowed' }, { Allow: method });
  let body = null;
  if (method === 'POST') {
    try { body = await readJson(req); } catch (e) { return send(res, e.status || 400, { error: e.message }); }
  }
  try {
    const out = await handler({ body, query: query(req), headers: req.headers, user });
    send(res, out.status, out.body, out.headers);
  } catch (e) {
    console.error(e.message);
    send(res, 503, { error: e.code === 'NO_STORAGE' ? 'storage not configured' : 'storage unavailable' });
  }
}

module.exports = { send, readJson, query, run };
