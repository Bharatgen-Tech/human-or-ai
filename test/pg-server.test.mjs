// Tests the reference server with Postgres (lib/pg-store.js).
// Uses DATABASE_URL / POSTGRES_URL, else postgres://127.0.0.1:5432/postgres.
// Skipped when Postgres is not reachable.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { apiSuite, TOKEN } from './api-suite.mjs';

const require = createRequire(import.meta.url);
const { createServer } = require('../server/server.js');
const { createPgStore } = require('../lib/pg-store.js');

const url = process.env.DATABASE_URL || process.env.POSTGRES_URL || 'postgres://127.0.0.1:5432/postgres';

let hasPg = false;
try {
  const probe = createPgStore(url);
  await probe.get('hoa:epoch');
  await probe.close();
  hasPg = true;
} catch {
  hasPg = false;
}

let store, srv, base;

before(async () => {
  if (!hasPg) return;
  store = createPgStore(url);
  await store.del('hoa:answers', 'hoa:players', 'hoa:scores', 'hoa:deal', 'hoa:google', 'hoa:epoch');
  ({ server: srv } = createServer({ store, storeKind: 'postgres', adminToken: TOKEN }));
  await new Promise((r) => srv.listen(0, r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  if (!hasPg) return;
  srv.close();
  try { await store.del('hoa:answers', 'hoa:players', 'hoa:scores', 'hoa:deal', 'hoa:google', 'hoa:epoch'); } catch { /* */ }
  await store.close();
});

if (hasPg) {
  apiSuite(() => base);

  test('health check reports Postgres', async () => {
    assert.deepEqual(await (await fetch(base + '/api/health')).json(), { ok: true, storage: 'postgres' });
  });
} else {
  test('Postgres tests skipped: Postgres is not reachable', { skip: true }, () => {});
}
