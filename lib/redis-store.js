// Answer storage for Vercel, using Upstash Redis over its REST API (no SDK needed).
// Add Upstash Redis to the Vercel project from the Marketplace (Storage tab): it sets
// KV_REST_API_URL and KV_REST_API_TOKEN automatically. UPSTASH_REDIS_REST_URL/TOKEN also work.
//
// All answers live in one hash, keyed by answer_id. HSETNX writes an answer only if that id
// is new, so a retried answer is never stored twice.
'use strict';

const KEY = 'hoa:answers';

function config() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ''), token } : null;
}

async function call(path, body) {
  const cfg = config();
  if (!cfg) {
    const err = new Error('Answer storage is not set up: add Upstash Redis to the Vercel project.');
    err.code = 'NO_STORAGE';
    throw err;
  }
  const res = await fetch(cfg.url + path, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error('Redis error: ' + (data.error || res.status));
  return data;
}

// Saves answers; returns how many were new.
async function add(records) {
  if (!records.length) return 0;
  const results = await call('/pipeline', records.map((r) => ['HSETNX', KEY, r.answer_id, JSON.stringify(r)]));
  for (const r of results) if (r.error) throw new Error('Redis error: ' + r.error);
  return results.reduce((n, r) => n + (Number(r.result) === 1 ? 1 : 0), 0);
}

// All answers, oldest first.
async function all() {
  const { result } = await call('', ['HVALS', KEY]);
  const rows = [];
  for (const v of result || []) {
    try { rows.push(JSON.parse(v)); } catch { /* skip */ }
  }
  return rows.sort((a, b) => String(a.received_at).localeCompare(String(b.received_at)));
}

module.exports = { add, all, config };
