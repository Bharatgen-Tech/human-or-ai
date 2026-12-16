// Attempt numbers: a signed-in player can play again under their own name, and every finished game
// is kept with its attempt number. Calls lib/api.js directly with a signed-in user, as the sign-in gate
// hands it over (the HTTP tests in api-suite.mjs run without the gate).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const api = require('../lib/api.js');
const { createFileStore } = require('../lib/file-store.js');

const dir = mkdtempSync(join(tmpdir(), 'hoa-attempts-'));
const store = createFileStore(dir);
test.after(() => rmSync(dir, { recursive: true, force: true }));

const asha = { $id: 'user-asha', email: 'asha@example.com', name: 'Asha' };
const ravi = { $id: 'user-ravi', email: 'ravi@example.com', name: 'Ravi' };
const score = (game, over = {}) => ({
  name: 'Asha', player_id: 'p-' + game, game_id: game, score: 5, total: 10, ms: 60000,
  finished_at: new Date().toISOString(), ref: 'booth', device: 'phone', ...over,
});
const claim = (game, user, name = 'Asha') => api.postPlayer(store, { name, player_id: 'p-' + game, game_id: game }, user);

test('a signed-in player plays again under their own name; each finished game is the next attempt', async () => {
  assert.equal((await claim('g1', asha)).status, 201);
  const s1 = await api.postScore(store, score('g1', { score: 5 }), asha);
  assert.equal(s1.status, 201);
  assert.equal(s1.body.attempt, 1);

  const again = await claim('g2', asha);
  assert.equal(again.status, 200);
  assert.equal(again.body.again, true);
  const s2 = await api.postScore(store, score('g2', { score: 8, ms: 70000 }), asha);
  assert.equal(s2.body.attempt, 2);

  // A worse third game is still attempt 3, but the board keeps the best one.
  await claim('g3', asha);
  const s3 = await api.postScore(store, score('g3', { score: 3 }), asha);
  assert.equal(s3.body.attempt, 3);

  const board = await api.getLeaderboard(store, new URLSearchParams('limit=10&me=asha'));
  const row = board.body.top.find((r) => r.name === 'Asha');
  assert.equal(row.score, 8);
  assert.equal(row.attempts, 3);
  assert.equal(board.body.me.attempts, 3);
});

test('a retried score is not counted twice', async () => {
  const again = await api.postScore(store, score('g3', { score: 3 }), asha);
  assert.equal(again.status, 200);
  assert.equal(again.body.attempt, 3);
});

test('someone else signed in cannot use that name', async () => {
  const r = await claim('g9', ravi);
  assert.equal(r.status, 409);
  assert.equal(r.body.name, 'Asha');
  const s = await api.postScore(store, score('g9'), ravi);
  assert.equal(s.status, 409);
});

test('the same game sent twice at once counts once', async () => {
  await claim('g7', asha);
  const [a, b] = await Promise.all([api.postScore(store, score('g7', { score: 2 }), asha), api.postScore(store, score('g7', { score: 2 }), asha)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 201]);
  const games = (await store.hvals(api.KEYS.games)).map((v) => JSON.parse(v));
  assert.equal(games.filter((g) => g.game_id === 'g7').length, 1);
});

test('signed out, a name still gets one game', async () => {
  assert.equal((await claim('s1', null, 'Zoya')).status, 201);
  assert.equal((await api.postScore(store, score('s1', { name: 'Zoya' }), null)).body.attempt, 1);
  assert.equal((await claim('s2', null, 'Zoya')).status, 409);
});

test('older board rows without attempts count as 1', async () => {
  const old = { name: 'Old', name_key: 'old', score: 9, total: 10, ms: 50000, received_at: '2026-12-13T00:00:00Z' };
  const rows = require('../lib/core.js').bestPerName([old], []);
  assert.equal(rows[0].attempts, 1);
});

test('quitting halfway is not an attempt', async () => {
  await claim('g4', asha);
  await api.postRelease(store, { name: 'Asha', player_id: 'p-g4', game_id: 'g4' });
  await claim('g5', asha);
  const s = await api.postScore(store, score('g5'), asha);
  assert.equal(s.body.attempt, 5);
});

test('games.csv lists every finished game with its attempt number', async () => {
  const r = await api.getResults(store, new URLSearchParams('token=t&table=games'), 't');
  assert.equal(r.status, 200);
  const lines = r.body.trim().split('\n');
  assert.match(lines[0], /^name,attempt,score/);
  const asha = lines.slice(1).filter((l) => l.startsWith('Asha,'));
  assert.deepEqual(asha.map((l) => l.split(',')[1]).sort(), ['1', '2', '3', '4', '5']);
  const scores = await api.getResults(store, new URLSearchParams('token=t&table=scores'), 't');
  assert.match(scores.body.split('\n')[0], /attempts/);
});
