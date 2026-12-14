// Picks where the reference server (server/server.js) keeps its data, from the environment:
//   REDIS_URL                                   any Redis (own server, AWS ElastiCache, Valkey)  -> lib/redis-tcp-store.js
//   KV_REST_API_URL + KV_REST_API_TOKEN          Upstash Redis over HTTPS (as on Vercel)          -> lib/redis-store.js
//   (or UPSTASH_REDIS_REST_URL + _TOKEN)
//   neither                                      a file in the data folder (one server only)      -> lib/file-store.js
'use strict';

const { createRedisStore } = require('./redis-tcp-store.js');
const { createFileStore } = require('./file-store.js');

function pickStore({ env = process.env, dataDir } = {}) {
  if (env.REDIS_URL) return { kind: 'redis', store: createRedisStore(env.REDIS_URL) };
  const upstash = (env.KV_REST_API_URL && env.KV_REST_API_TOKEN) || (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN);
  if (upstash) return { kind: 'upstash', store: require('./redis-store.js') };
  return { kind: 'file', store: createFileStore(dataDir) };
}

module.exports = { pickStore };
