#!/usr/bin/env node
// Copies the game's data (names, answers, scores, the voice deck, Google links, the reset marker)
// from one store to another, e.g. from Upstash on Vercel to Postgres on AWS.
// Nothing in the target is overwritten: a field already there is skipped, so running it twice is safe.
// Prints counts only, never names or credentials.
//
// From (one of):
//   FROM_DATABASE_URL=postgres://...                                          Postgres
//   FROM_REDIS_URL=redis://...                                                any Redis
//   KV_REST_API_URL + KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL + _TOKEN)   Upstash, as on Vercel
// To (one of):
//   DATABASE_URL=postgres://...                                               Postgres
//   REDIS_URL=redis://... or rediss://...                                     any Redis (e.g. ElastiCache)
//   --to-file <folder>                                                        the file store (one server)
// Add --dry-run to only count what would be copied.
//
// Example (Upstash -> Postgres):
//   KV_REST_API_URL=... KV_REST_API_TOKEN=... DATABASE_URL=postgres://user:pass@host:5432/hoa node tools/migrate-data.mjs --dry-run
//   KV_REST_API_URL=... KV_REST_API_TOKEN=... DATABASE_URL=postgres://user:pass@host:5432/hoa node tools/migrate-data.mjs

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createRedisStore } = require('../lib/redis-tcp-store.js');
const { createFileStore } = require('../lib/file-store.js');
const { createPgStore } = require('../lib/pg-store.js');

const HASHES = ['hoa:answers', 'hoa:players', 'hoa:scores', 'hoa:deal', 'hoa:google', 'hoa:games', 'hoa:attempts'];
const STRINGS = ['hoa:epoch'];

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const toFile = args.includes('--to-file') ? args[args.indexOf('--to-file') + 1] : null;
const env = process.env;

function die(msg) { console.error(msg); process.exit(1); }

async function hashPairs(store, key) {
  if (store.hgetall) {
    const flat = (await store.hgetall(key)) || [];
    const pairs = [];
    for (let i = 0; i + 1 < flat.length; i += 2) pairs.push([flat[i], flat[i + 1]]);
    return pairs;
  }
  if (store.command) {
    const flat = (await store.command('HGETALL', key)) || [];
    const pairs = [];
    for (let i = 0; i + 1 < flat.length; i += 2) pairs.push([flat[i], flat[i + 1]]);
    return pairs;
  }
  die('Source store cannot list hash fields');
}

let source;
let sourceName;
if (env.FROM_DATABASE_URL) {
  source = createPgStore(env.FROM_DATABASE_URL);
  sourceName = 'Postgres (FROM_DATABASE_URL)';
} else if (env.FROM_REDIS_URL) {
  source = createRedisStore(env.FROM_REDIS_URL);
  sourceName = 'Redis (FROM_REDIS_URL)';
} else {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) die('Set the source: FROM_DATABASE_URL, FROM_REDIS_URL, or Upstash KV_REST_API_URL and KV_REST_API_TOKEN.');
  source = {
    async command(...a) {
      const res = await fetch(url.replace(/\/$/, ''), { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(a) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) throw new Error('Upstash error: ' + (data.error || res.status));
      return data.result;
    },
    get: (...a) => source.command('GET', ...a),
    close() {},
  };
  sourceName = 'Upstash';
}

let target;
let targetName;
if (toFile) {
  target = createFileStore(toFile);
  targetName = `file store in ${toFile}`;
} else if (env.DATABASE_URL || env.POSTGRES_URL) {
  target = createPgStore(env.DATABASE_URL || env.POSTGRES_URL);
  targetName = 'Postgres (DATABASE_URL)';
} else if (env.REDIS_URL) {
  target = createRedisStore(env.REDIS_URL);
  targetName = 'Redis (REDIS_URL)';
} else {
  die('Set the target: DATABASE_URL, REDIS_URL, or --to-file <folder>.');
}

console.log(`${dryRun ? 'Dry run: ' : ''}copying from ${sourceName} to ${targetName}`);
let failed = false;
try {
  for (const key of HASHES) {
    const pairs = await hashPairs(source, key);
    let copied = 0;
    if (!dryRun) {
      for (let i = 0; i < pairs.length; i += 200) {
        copied += (await target.hsetnx(key, pairs.slice(i, i + 200))).filter(Boolean).length;
      }
    }
    console.log(`  ${key.padEnd(12)} ${String(pairs.length).padStart(6)} found${dryRun ? '' : `, ${copied} copied, ${pairs.length - copied} already there`}`);
  }
  for (const key of STRINGS) {
    const value = source.get ? await source.get(key) : await source.command('GET', key);
    let note = value === null ? 'not set' : 'found';
    if (value !== null && !dryRun) {
      if ((await target.get(key)) === null) { await target.set(key, value); note = 'copied'; } else note = 'already there';
    }
    console.log(`  ${key.padEnd(12)} ${note}`);
  }
} catch (e) {
  failed = true;
  console.error('Stopped: ' + e.message);
} finally {
  if (source.close) await source.close();
  if (target.close) await target.close();
}
process.exit(failed ? 1 : 0);
