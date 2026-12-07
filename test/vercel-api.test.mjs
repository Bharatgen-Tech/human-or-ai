// Tests the Vercel functions in api/ against a small stand-in for the Upstash Redis REST API.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// --- fake Upstash: supports HSETNX (via /pipeline) and HVALS ---
const hashes = new Map();
let fakeDown = false;
const upstash = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  if (req.headers.authorization !== 'Bearer up-token') { res.statusCode = 401; return res.end('{"error":"unauthorized"}'); }
  if (fakeDown) { res.statusCode = 500; return res.end('{"error":"down"}'); }
  const run = ([cmd, key, ...args]) => {
    const h = hashes.get(key) || new Map();
    hashes.set(key, h);
    if (cmd === 'HSETNX') { if (h.has(args[0])) return { result: 0 }; h.set(args[0], args[1]); return { result: 1 }; }
    if (cmd === 'HVALS') return { result: [...h.values()] };
    return { error: 'unsupported ' + cmd };
  };
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(req.url === '/pipeline' ? body.map(run) : run(body)));
});

// --- the functions, routed like vercel.json does ---
const routes = {
  '/api/answers': require('../api/answers.js'),
  '/api/scoreboard': require('../api/scoreboard.js'),
  '/api/results.csv': require('../api/results.js'),
};
const app = http.createServer((req, res) => {
  const fn = routes[new URL(req.url, 'http://x').pathname];
  if (!fn) { res.statusCode = 404; return res.end(); }
  fn(req, res);
});

let base;
const answer = (over = {}) => ({
  answer_id: 'g1:c1', player_id: 'p1', game_id: 'g1', first_game: true, position: 1,
  clip_id: 'c1', source: 'tts', guess: 'human', heard_full: true, ms_to_answer: 700, replays: 1,
  answered_at: new Date().toISOString(), ref: 'booth', device: 'mobile', ...over,
});
const post = (answers) => fetch(base + '/api/answers', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers }),
});

before(async () => {
  await new Promise((r) => upstash.listen(0, r));
  await new Promise((r) => app.listen(0, r));
  base = `http://127.0.0.1:${app.address().port}`;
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

test('without storage set up, answers get 503 so phones keep them and retry', async () => {
  useStorage(false);
  const r = await post([answer()]);
  assert.equal(r.status, 503);
});

test('saves answers once, even when sent twice', async () => {
  useStorage(true);
  const r1 = await (await post([answer()])).json();
  assert.equal(r1.saved, 1);
  const r2 = await (await post([answer(), answer({ answer_id: 'g1:c2', clip_id: 'c2', source: 'human', position: 2 })])).json();
  assert.equal(r2.saved, 1);
  assert.equal(r2.duplicates, 1);
  assert.deepEqual(r2.accepted, ['g1:c1', 'g1:c2']);
});

test('invalid answers are rejected, valid ones in the same batch still saved', async () => {
  const r = await (await post([answer({ answer_id: 'x', guess: 'maybe' }), answer({ answer_id: 'g1:c3', clip_id: 'c3', position: 3, guess: 'ai' })])).json();
  assert.equal(r.saved, 1);
  assert.deepEqual(r.rejected, ['x']);
});

test('bad JSON is a 400', async () => {
  const r = await fetch(base + '/api/answers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{nope' });
  assert.equal(r.status, 400);
});

test('scoreboard', async () => {
  const s = await (await fetch(base + '/api/scoreboard')).json();
  assert.equal(s.first_games.sources.tts.heard, 2);
  assert.equal(s.first_games.sources.tts.judged_human_pct, 50);
  assert.equal(s.first_games.sources.human.heard, 1);
});

test('CSV needs ADMIN_TOKEN', async () => {
  process.env.ADMIN_TOKEN = 'secret';
  assert.equal((await fetch(base + '/api/results.csv')).status, 401);
  assert.equal((await fetch(base + '/api/results.csv?token=nope')).status, 401);
  const r = await fetch(base + '/api/results.csv?token=secret');
  assert.equal(r.status, 200);
  const lines = (await r.text()).trim().split('\n');
  assert.equal(lines.length, 4);
  assert.match(lines[0], /^answer_id,player_id/);
});

test('storage outage is a 503, not a crash', async () => {
  fakeDown = true;
  assert.equal((await post([answer({ answer_id: 'g9:c1', game_id: 'g9' })])).status, 503);
  fakeDown = false;
});
