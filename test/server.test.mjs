import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createServer } = require('../server/server.js');

let srv, base, dataDir;
const TOKEN = 'test-token';

function answer(over = {}) {
  return {
    answer_id: 'g1:c1', player_id: 'p1', game_id: 'g1', first_game: true, position: 1,
    clip_id: 'c1', source: 'tts', guess: 'human', heard_full: true, ms_to_answer: 900, replays: 0,
    answered_at: new Date().toISOString(), ref: 'wa', device: 'mobile', ...over,
  };
}
const post = (answers) => fetch(base + '/api/answers', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers }),
}).then((r) => r.json());

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoa-'));
  ({ server: srv } = createServer({ dataDir, adminToken: TOKEN }));
  await new Promise((r) => srv.listen(0, r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(() => { srv.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

test('saves answers and ignores duplicates', async () => {
  const r1 = await post([answer()]);
  assert.equal(r1.saved, 1);
  const r2 = await post([answer(), answer({ answer_id: 'g1:c2', clip_id: 'c2', source: 'human', guess: 'human', position: 2 })]);
  assert.equal(r2.saved, 1);
  assert.equal(r2.duplicates, 1);
  assert.deepEqual(r2.accepted, ['g1:c1', 'g1:c2']);
});

test('rejects invalid answers without failing the batch', async () => {
  const r = await post([answer({ answer_id: 'bad', source: 'elevenlabs' }), answer({ answer_id: 'g1:c3', clip_id: 'c3', position: 3, guess: 'ai' })]);
  assert.equal(r.saved, 1);
  assert.deepEqual(r.rejected, ['bad']);
});

test('scoreboard counts judged-human share per source', async () => {
  const s = await fetch(base + '/api/scoreboard').then((r) => r.json());
  assert.equal(s.first_games.sources.tts.heard, 2);
  assert.equal(s.first_games.sources.tts.judged_human, 1);
  assert.equal(s.first_games.sources.tts.judged_human_pct, 50);
  assert.equal(s.first_games.sources.human.judged_human_pct, 100);
});

test('CSV needs the admin token and computes correctness on the server', async () => {
  assert.equal((await fetch(base + '/api/results.csv')).status, 401);
  assert.equal((await fetch(base + '/api/results.csv?token=wrong')).status, 401);
  const csv = await fetch(base + '/api/results.csv?token=' + TOKEN).then((r) => r.text());
  const lines = csv.trim().split('\n');
  assert.equal(lines.length, 4);
  const head = lines[0].split(',');
  const rows = lines.slice(1).map((l) => Object.fromEntries(l.split(',').map((v, i) => [head[i], v])));
  assert.equal(rows.find((r) => r.answer_id === 'g1:c1').correct, 'false'); // TTS judged human
  assert.equal(rows.find((r) => r.answer_id === 'g1:c3').correct, 'true');  // TTS judged AI
});

test('data survives a restart, without duplicates', async () => {
  const { store } = createServer({ dataDir, adminToken: TOKEN });
  assert.equal(store.rows.length, 3);
});

test('serves the game but not files outside public/', async () => {
  const r = await fetch(base + '/');
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Can you tell AI voice/);
  for (const p of ['/..%2fserver%2fserver.js', '/%2e%2e/server/server.js', '/../data/answers.jsonl']) {
    const res = await fetch(base + p);
    assert.ok(res.status === 403 || res.status === 404, `${p} -> ${res.status}`);
    assert.doesNotMatch(await res.text(), /createServer|answer_id/);
  }
});
