// Storage for the reference server (server/server.js): everything in memory, every change
// appended to <dataDir>/store.jsonl so nothing is lost if the process restarts.
// Implements the store interface described in lib/api.js.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

function createFileStore(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'store.jsonl');
  const hashes = new Map();
  const kv = new Map();
  const hash = (name) => {
    if (!hashes.has(name)) hashes.set(name, new Map());
    return hashes.get(name);
  };

  function apply([op, a, b, c]) {
    if (op === 'hset') hash(a).set(b, c);
    else if (op === 'hdel') hash(a).delete(b);
    else if (op === 'set') kv.set(a, b);
    else if (op === 'del') { hashes.delete(a); kv.delete(a); }
  }
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { apply(JSON.parse(line)); } catch { /* skip a partly written last line */ }
    }
  }
  function log(ops) {
    if (!ops.length) return;
    fs.appendFileSync(file, ops.map((o) => JSON.stringify(o)).join('\n') + '\n');
    ops.forEach(apply);
  }

  return {
    async hsetnx(name, pairs) {
      const h = hash(name);
      const seen = new Set();
      const ops = [];
      const out = pairs.map(([f, v]) => {
        if (h.has(f) || seen.has(f)) return false;
        seen.add(f);
        ops.push(['hset', name, f, v]);
        return true;
      });
      log(ops);
      return out;
    },
    async hget(name, field) { return hash(name).has(field) ? hash(name).get(field) : null; },
    async hvals(name) { return [...hash(name).values()]; },
    async hdel(name, field) {
      if (!hash(name).has(field)) return 0;
      log([['hdel', name, field]]);
      return 1;
    },
    async hincrby(name, field, n) {
      const v = (parseInt(hash(name).get(field), 10) || 0) + n;
      log([['hset', name, field, String(v)]]);
      return v;
    },
    async get(key) { return kv.has(key) ? kv.get(key) : null; },
    async set(key, value) { log([['set', key, value]]); return 'OK'; },
    async del(...keys) { log(keys.map((k) => ['del', k])); return keys.length; },
  };
}

module.exports = { createFileStore };
