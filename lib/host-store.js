// Store used by the Vercel functions in api/. Picks Postgres / Redis / Upstash from env
// on each call so tests can toggle KV_REST_* without reloading modules.
// File storage is not used here (Vercel's filesystem is ephemeral).
'use strict';

const { pickStore } = require('./store.js');

let cached;
let cachedKey;

function envKey() {
  return [
    process.env.DATABASE_URL || '',
    process.env.POSTGRES_URL || '',
    process.env.REDIS_URL || '',
    process.env.KV_REST_API_URL || '',
    process.env.KV_REST_API_TOKEN || '',
    process.env.UPSTASH_REDIS_REST_URL || '',
    process.env.UPSTASH_REDIS_REST_TOKEN || '',
  ].join('\0');
}

function current() {
  const key = envKey();
  if (!cached || cachedKey !== key) {
    if (cached && cached.store && cached.store.close) {
      Promise.resolve(cached.store.close()).catch(() => {});
    }
    cached = pickStore({ allowFile: false });
    cachedKey = key;
  }
  return cached;
}

const store = {
  get kind() { return current().kind; },
  hsetnx: (...a) => current().store.hsetnx(...a),
  hget: (...a) => current().store.hget(...a),
  hvals: (...a) => current().store.hvals(...a),
  hdel: (...a) => current().store.hdel(...a),
  hincrby: (...a) => current().store.hincrby(...a),
  get: (...a) => current().store.get(...a),
  set: (...a) => current().store.set(...a),
  del: (...a) => current().store.del(...a),
};

module.exports = store;
