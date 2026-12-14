// Tests the reference server with a real Redis (lib/redis-tcp-store.js), as on an AWS node with
// ElastiCache or Redis. Needs redis-server installed; skipped if it isn't.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import net from 'node:net';
import { createRequire } from 'node:module';
import { apiSuite, TOKEN } from './api-suite.mjs';

const require = createRequire(import.meta.url);
const { createServer } = require('../server/server.js');
const { createRedisStore } = require('../lib/redis-tcp-store.js');

let hasRedis = true;
try { execFileSync('redis-server', ['--version'], { stdio: 'ignore' }); } catch { hasRedis = false; }

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });

let redis, srv, base, store, port;
const PASSWORD = 'pa:ss@word';

before(async () => {
  if (!hasRedis) return;
  port = await freePort();
  redis = spawn('redis-server', ['--port', String(port), '--save', '', '--appendonly', 'no', '--requirepass', PASSWORD], { stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    const up = await new Promise((r) => { const c = net.connect(port, '127.0.0.1', () => { c.end(); r(true); }); c.on('error', () => r(false)); });
    if (up) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  store = createRedisStore(`redis://:${encodeURIComponent(PASSWORD)}@127.0.0.1:${port}/3`);
  ({ server: srv } = createServer({ store, storeKind: 'redis', adminToken: TOKEN }));
  await new Promise((r) => srv.listen(0, r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(() => {
  if (!hasRedis) return;
  store.close();
  srv.close();
  redis.kill();
});

if (hasRedis) {
  apiSuite(() => base);

  test('health check reports Redis', async () => {
    assert.deepEqual(await (await fetch(base + '/api/health')).json(), { ok: true, storage: 'redis' });
  });

  test('data is in the database named in REDIS_URL, and survives a dropped connection', async () => {
    const other = createRedisStore(`redis://:${encodeURIComponent(PASSWORD)}@127.0.0.1:${port}/3`);
    assert.ok((await other.hvals('hoa:players')).length > 0);
    await other.command('CLIENT', 'KILL', 'TYPE', 'normal', 'SKIPME', 'yes'); // drops the server's connection
    other.close();
    const r = await fetch(base + '/api/leaderboard');
    assert.equal(r.status, 200, 'reconnects by itself');
    const db0 = createRedisStore(`redis://:${encodeURIComponent(PASSWORD)}@127.0.0.1:${port}`);
    assert.deepEqual(await db0.hvals('hoa:players'), [], 'nothing written to database 0');
    db0.close();
  });

  test('a wrong password is a 503, not a crash', async () => {
    const bad = createRedisStore(`redis://:nope@127.0.0.1:${port}`);
    const { server } = createServer({ store: bad, storeKind: 'redis', adminToken: TOKEN });
    await new Promise((r) => server.listen(0, r));
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
    assert.equal(r.status, 503);
    server.close();
    bad.close();
  });
} else {
  test('Redis tests skipped: redis-server is not installed', { skip: true }, () => {});
}
