// Small helpers so the Vercel functions also run on a plain Node http server (used in tests).
'use strict';

const { MAX_BODY } = require('./core.js');

function send(res, status, body, headers = {}) {
  const isObj = typeof body === 'object' && body !== null;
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

module.exports = { send, readJson, query };
