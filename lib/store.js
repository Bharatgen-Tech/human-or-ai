// Picks where the game keeps names, answers and scores, from the environment:
//   DATABASE_URL or POSTGRES_URL                 Postgres                                  -> lib/pg-store.js
//   REDIS_URL                                   any Redis (own server, AWS ElastiCache)   -> lib/redis-tcp-store.js
//   KV_REST_API_URL + KV_REST_API_TOKEN          Upstash Redis over HTTPS                  -> lib/redis-store.js
//   (or UPSTASH_REDIS_REST_URL + _TOKEN)
//   neither                                      a file in the data folder (one server)     -> lib/file-store.js
//
// allowFile: false (Vercel functions) skips the file fallback and keeps the old Upstash
// store, which answers 503 until storage is configured.
'use strict';

const { createRedisStore } = require('./redis-tcp-store.js');
const { createFileStore } = require('./file-store.js');

function postgresUrl(env) {
  return env.DATABASE_URL || env.POSTGRES_URL || '';
}

function pickStore({ env = process.env, dataDir, allowFile = true } = {}) {
  const pg = postgresUrl(env);
  if (pg) return { kind: 'postgres', store: require('./pg-store.js').createPgStore(pg) };
  if (env.REDIS_URL) return { kind: 'redis', store: createRedisStore(env.REDIS_URL) };
  const upstash = (env.KV_REST_API_URL && env.KV_REST_API_TOKEN) || (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN);
  if (upstash) return { kind: 'upstash', store: require('./redis-store.js') };
  if (!allowFile) return { kind: 'upstash', store: require('./redis-store.js') };
  return { kind: 'file', store: createFileStore(dataDir) };
}

module.exports = { pickStore, postgresUrl };
