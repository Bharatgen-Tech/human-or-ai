// Tests the reference server (server/server.js) with its file store.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { apiSuite, TOKEN } from './api-suite.mjs';

const require = createRequire(import.meta.url);
const { createServer } = require('../server/server.js');

let srv, base, dataDir;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoa-'));
  ({ server: srv } = createServer({ dataDir, adminToken: TOKEN }));
  await new Promise((r) => srv.listen(0, r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(() => { srv.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

apiSuite(() => base);

test('data survives a restart', async () => {
  const { store } = createServer({ dataDir, adminToken: TOKEN });
  const players = (await store.hvals('hoa:players')).map((v) => JSON.parse(v).name);
  assert.deepEqual(players, ['Asha']);
  assert.notEqual(await store.get('hoa:epoch'), null);
});

test('serves the game but not files outside public/', async () => {
  const r = await fetch(base + '/');
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Human or AI\?/);
  for (const p of ['/..%2fserver%2fserver.js', '/%2e%2e/server/server.js', '/../data/store.jsonl']) {
    const res = await fetch(base + p);
    assert.ok(res.status === 403 || res.status === 404, `${p} -> ${res.status}`);
    assert.doesNotMatch(await res.text(), /createServer|answer_id/);
  }
});

test('health check reports the storage', async () => {
  const r = await fetch(base + '/api/health');
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, storage: 'file' });
});
