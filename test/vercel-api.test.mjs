// Tests the Vercel functions in api/ against a small stand-in for the Upstash Redis REST API.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { apiSuite, TOKEN } from './api-suite.mjs';

const require = createRequire(import.meta.url);

// --- fake Upstash: the commands lib/redis-store.js uses ---
const hashes = new Map();
const kv = new Map();
let fakeDown = false;
const upstash = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  if (req.headers.authorization !== 'Bearer up-token') { res.statusCode = 401; return res.end('{"error":"unauthorized"}'); }
  if (fakeDown) { res.statusCode = 500; return res.end('{"error":"down"}'); }
  const run = ([cmd, key, ...args]) => {
    const h = hashes.get(key) || new Map();
    if (cmd.startsWith('H')) hashes.set(key, h);
    switch (cmd) {
      case 'HSETNX': if (h.has(args[0])) return { result: 0 }; h.set(args[0], args[1]); return { result: 1 };
      case 'HGET': return { result: h.has(args[0]) ? h.get(args[0]) : null };
      case 'HVALS': return { result: [...h.values()] };
      case 'HDEL': return { result: h.delete(args[0]) ? 1 : 0 };
      case 'HINCRBY': { const v = (parseInt(h.get(args[0]), 10) || 0) + Number(args[1]); h.set(args[0], String(v)); return { result: v }; }
      case 'GET': return { result: kv.has(key) ? kv.get(key) : null };
      case 'SET': kv.set(key, args[0]); return { result: 'OK' };
      case 'DEL': { let n = 0; for (const k of [key, ...args]) n += (hashes.delete(k) || kv.delete(k)) ? 1 : 0; return { result: n }; }
      default: return { error: 'unsupported ' + cmd };
    }
  };
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(req.url === '/pipeline' ? body.map(run) : run(body)));
});

// --- the functions, routed like vercel.json does ---
const fn = (name) => require(`../api/${name}.js`);
const routes = {
  '/api/answers': fn('answers'), '/api/players': fn('players'), '/api/scores': fn('scores'), '/api/deal': fn('deal'), '/api/release': fn('release'),
  '/api/leaderboard': fn('leaderboard'), '/api/scoreboard': fn('scoreboard'), '/api/admin': fn('admin'),
  '/api/results.csv': fn('results'),
};
const app = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/scores.csv') {
    u.pathname = '/api/results.csv';
    u.searchParams.set('table', 'scores');
    req.url = u.pathname + u.search;
  }
  const f = routes[u.pathname];
  if (!f) { res.statusCode = 404; return res.end(); }
  f(req, res);
});

let base;
before(async () => {
  await new Promise((r) => upstash.listen(0, r));
  await new Promise((r) => app.listen(0, r));
  base = `http://127.0.0.1:${app.address().port}`;
  process.env.ADMIN_TOKEN = TOKEN;
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.REDIS_URL;
});
after(() => { upstash.close(); app.close(); });

function useStorage(on) {
  if (on) {
    process.env.KV_REST_API_URL = `http://127.0.0.1:${upstash.address().port}`;
    process.env.KV_REST_API_TOKEN = 'up-token';
  } else {
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
  }
}

test('without storage set up, every write is a 503 so the game keeps its data and retries', async () => {
  useStorage(false);
  for (const p of ['/api/answers', '/api/players', '/api/scores']) {
    const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers: [], name: 'Asha', player_id: 'p', game_id: 'g', score: 1, total: 10, ms: 1000 }) });
    assert.equal(r.status, p === '/api/answers' ? 200 : 503, p); // an empty answer batch needs no storage
  }
  useStorage(true);
});

apiSuite(() => base);

test('wrong method is a 405', async () => {
  assert.equal((await fetch(base + '/api/players')).status, 405);
  assert.equal((await fetch(base + '/api/leaderboard', { method: 'POST', body: '{}' })).status, 405);
});

test('storage outage is a 503, not a crash', async () => {
  fakeDown = true;
  const r = await fetch(base + '/api/scores', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Kiran', player_id: 'p', game_id: 'g', score: 1, total: 10, ms: 1000 }) });
  assert.equal(r.status, 503);
  assert.equal((await fetch(base + '/api/leaderboard')).status, 503);
  fakeDown = false;
});
