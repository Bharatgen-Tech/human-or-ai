// End-to-end check: plays a full game in a phone-sized browser against the real server.
// Run: node test/game.e2e.mjs [screenshot-folder]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const { createServer } = require('../server/server.js');

const shots = process.argv[2];
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoa-e2e-'));
const { server } = createServer({ dataDir, adminToken: 't' });
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({ args: ['--autoplay-policy=user-gesture-required'] });
const ctx = await browser.newContext({ ...devices['Pixel 7'], deviceScaleFactor: shots ? 2 : 1 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

try {
  await page.goto(base + '?ref=booth');
  await page.getByRole('button', { name: 'Start' }).waitFor({ timeout: 10000 });
  if (shots) await page.screenshot({ path: path.join(shots, '1-start.png') });
  await page.getByRole('button', { name: 'Start' }).click();

  const clips = await page.evaluate(() => window.__hoa.game.clips.map((c) => c.source));
  assert.equal(clips.length, 10);
  const ai = clips.filter((s) => s === 'tts').length;
  assert.ok(ai >= 4 && ai <= 6, `AI clips per game should be 4–6, got ${ai}`);

  for (let i = 0; i < 10; i++) {
    // Buttons must stay locked until the clip has played through.
    if (i === 0) assert.equal(await page.locator('#btn-human').isDisabled(), true);
    await page.locator('#btn-human:not([disabled])').waitFor({ timeout: 10000 });
    if (shots && i === 3) await page.screenshot({ path: path.join(shots, '2-question.png') });
    // Answer correctly on the first 8, wrong on the last 2.
    const source = clips[i];
    const right = source === 'tts' ? 'ai' : 'human';
    const wrong = right === 'ai' ? 'human' : 'ai';
    await page.click(i < 8 ? `#btn-${right}` : `#btn-${wrong}`);
  }

  await page.locator('#screen-score.active').waitFor();
  assert.equal(await page.textContent('#score-num'), '8');
  assert.equal(await page.isVisible('#badge'), true, 'badge shown at 8/10');
  const share = await page.getAttribute('#btn-share', 'href');
  assert.match(decodeURIComponent(share), /I scored 8\/10/);
  await page.waitForTimeout(600);
  if (shots) await page.screenshot({ path: path.join(shots, '3-score.png') });
  await page.click('#btn-reveal');
  assert.equal(await page.locator('#reveal li').count(), 10);
  assert.equal(await page.isVisible('#btn-reveal'), false, 'reveal button hides once used');
  if (shots) await page.screenshot({ path: path.join(shots, '4-reveal.png'), fullPage: true });

  // Every answer reaches the server.
  await page.waitForFunction(() => window.__hoa.queue.items.length === 0, null, { timeout: 10000 });
  const board = await fetch(base + 'api/scoreboard').then((r) => r.json());
  assert.equal(board.first_games.answers, 10);

  // A second game is not a first game.
  await page.click('#btn-again');
  await page.getByRole('button', { name: 'Start' }).waitFor();
  assert.equal(await page.evaluate(() => window.__hoa.game.firstGame), false);

  // Low score: no badge, "fooled" message.
  await page.getByRole('button', { name: 'Start' }).click();
  const clips2 = await page.evaluate(() => window.__hoa.game.clips.map((c) => c.source));
  for (let i = 0; i < clips2.length; i++) {
    await page.locator('#btn-human:not([disabled])').waitFor({ timeout: 10000 });
    await page.click(clips2[i] === 'tts' ? '#btn-human' : '#btn-ai');
  }
  await page.locator('#screen-score.active').waitFor();
  assert.equal(await page.textContent('#score-num'), '0');
  assert.equal(await page.isVisible('#badge'), false, 'no badge below 8/10');
  assert.equal(await page.textContent('#score-msg'), 'Sooktam outdid your ears.');
  if (shots) { await page.waitForTimeout(3800); await page.screenshot({ path: path.join(shots, '5-low-score.png') }); }

  assert.deepEqual(errors, []);
  console.log('e2e: 8/10 game with badge, 0/10 game without badge, answers saved, repeat play flagged.');
} finally {
  await browser.close();
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
