// The game served under a sub-path, as on playground.bharatgen.com/human-or-ai/ (BASE_PATH).
// Runs the real server in a child process, because BASE_PATH is read once at start.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const servers = [];

async function start(env, port) {
  const dir = mkdtempSync(join(tmpdir(), 'hoa-base-'));
  const child = spawn(process.execPath, ['server/server.js'], {
    cwd: root,
    env: {
      PATH: process.env.PATH, PORT: String(port), DATA_DIR: dir, BASE_PATH: '/human-or-ai', ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  servers.push({ child, dir });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 8000);
    child.stdout.on('data', (d) => { if (String(d).includes('running at')) { clearTimeout(t); resolve(); } });
    child.on('exit', (code) => reject(new Error('server exited ' + code)));
  });
  return `http://127.0.0.1:${port}`;
}

let open, gated;
before(async () => {
  open = await start({}, 18931);
  gated = await start({
    APPWRITE_ENDPOINT: 'http://127.0.0.1:9/v1', APPWRITE_PROJECT_ID: 'test', FORM_SECRET: 'x'.repeat(40),
    PUBLIC_URL: 'https://playground.example.com',
  }, 18932);
});
after(() => { for (const s of servers) { s.child.kill(); rmSync(s.dir, { recursive: true, force: true }); } });

const get = (url, opts = {}) => fetch(url, { redirect: 'manual', ...opts });

test('the bare sub-path adds the slash, so relative links stay inside the game', async () => {
  const r = await get(open + '/human-or-ai?ref=share');
  assert.equal(r.status, 308);
  assert.equal(r.headers.get('location'), '/human-or-ai/?ref=share');
});

test('page, clips and api work under the sub-path', async () => {
  const page = await get(open + '/human-or-ai/');
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /src="app.js"/);
  assert.match(html, /href="logout"/);
  assert.equal((await get(open + '/human-or-ai/clips/manifest.json')).status, 200);
  assert.equal((await get(open + '/human-or-ai/api/health')).status, 200);
  const board = await get(open + '/human-or-ai/api/leaderboard');
  assert.equal(board.status, 200);
  assert.ok('top' in await board.json());
});

test('also works when the proxy already took the sub-path off', async () => {
  assert.equal((await get(open + '/api/health')).status, 200);
  assert.equal((await get(open + '/')).status, 200);
});

test('sign-in redirects, links and cookies stay under the sub-path', async () => {
  const r = await get(gated + '/human-or-ai/');
  assert.ok([302, 303].includes(r.status), 'status ' + r.status);
  assert.match(r.headers.get('location'), /^\/human-or-ai\/login/);
  const login = await get(gated + '/human-or-ai/login');
  assert.equal(login.status, 200);
  const html = await login.text();
  assert.match(html, /href="\/human-or-ai\/auth\/auth.css\?v=2"/);
  assert.match(html, /href="\/human-or-ai\/brand\/fonts\/bricolage-600\.woff2"/);
  assert.match(html, /class="auth-title">Human or <span class="ul">AI\?/);
  assert.match(html, /<path fill="none" stroke="#F59222"/);
  assert.match(html, /action="\/human-or-ai\/auth\/otp\/send"/);
  assert.doesNotMatch(html, /(href|src|action)="\/(auth|brand|login)/);
  const css = await get(gated + '/human-or-ai/auth/auth.css');
  assert.equal(css.status, 200);
  assert.match(await css.text(), /url\("\.\.\/brand\/fonts\//);
  const out = await get(gated + '/human-or-ai/logout', { method: 'POST', headers: { origin: 'https://playground.example.com' } });
  assert.match(out.headers.get('location') || '', /^\/human-or-ai\/login/);
  const cookies = out.headers.getSetCookie().join('\n');
  assert.match(cookies, /Path=\/human-or-ai;/);
  assert.doesNotMatch(cookies, /Path=\/;/);
});

test('odd paths under the prefix are parsed once, not sliced by length', async () => {
  const r = await get(open + '/human-or-ai//evil.example/api/health');
  assert.notEqual(r.status, 500);
  assert.ok(!(r.headers.get('location') || '').includes('evil.example'));
  assert.equal((await get(open + '/human-or-ai/api/health?x=1')).status, 200);
});
