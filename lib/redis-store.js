// Storage for Vercel: Upstash Redis over its REST API (no SDK needed).
// Add Upstash Redis to the Vercel project from the Marketplace (Storage tab): it sets
// KV_REST_API_URL and KV_REST_API_TOKEN automatically. UPSTASH_REDIS_REST_URL/TOKEN also work.
// Implements the store interface described in lib/api.js.
'use strict';

function config() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ''), token } : null;
}

async function call(path, body) {
  const cfg = config();
  if (!cfg) {
    const err = new Error('Storage is not set up: add Upstash Redis to the Vercel project.');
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

const cmd = async (...args) => (await call('', args)).result;

async function pipeline(cmds) {
  const results = await call('/pipeline', cmds);
  for (const r of results) if (r.error) throw new Error('Redis error: ' + r.error);
  return results.map((r) => r.result);
}

module.exports = {
  config,
  async hsetnx(hash, pairs) {
    if (!pairs.length) return [];
    const results = await pipeline(pairs.map(([f, v]) => ['HSETNX', hash, f, v]));
    return results.map((r) => Number(r) === 1);
  },
  hget: (hash, field) => cmd('HGET', hash, field),
  hvals: async (hash) => (await cmd('HVALS', hash)) || [],
  hdel: async (hash, field) => Number(await cmd('HDEL', hash, field)),
  hincrby: async (hash, field, n) => Number(await cmd('HINCRBY', hash, field, n)),
  get: (key) => cmd('GET', key),
  set: (key, value) => cmd('SET', key, value),
  del: (...keys) => cmd('DEL', ...keys),
};
