// End-to-end check: plays the booth game in a laptop-sized browser against the reference server.
// Run: node test/game.e2e.mjs [screenshot-folder]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createServer } = require('../server/server.js');

const shots = process.argv[2];
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoa-e2e-'));
const { server } = createServer({ dataDir, adminToken: 't' });
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}/`;
const manifest = JSON.parse(fs.readFileSync(new URL('../public/clips/manifest.json', import.meta.url)));

const browser = await chromium.launch({ args: ['--autoplay-policy=user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: shots ? 2 : 1 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('dialog', (d) => d.accept());

const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, name + '.png') }); };
const active = () => page.evaluate(() => document.querySelector('.screen.active').id);
// No screen may need scrolling at laptop size.
async function fits(label) {
  const [h, inner] = await page.evaluate(() => [document.documentElement.scrollHeight, innerHeight]);
  assert.ok(h <= inner, `${label}: page is ${h}px tall in a ${inner}px window`);
}
async function enterName(name) {
  await page.fill('#name-input', name);
  await page.press('#name-input', 'Enter');
}

// Plays one game; `rightUntil` = how many answers (from the first) are correct. Uses the keyboard for odd clips.
async function play(rightUntil) {
  await page.evaluate(() => { const a = window.__hoa.audio; a.defaultPlaybackRate = 16; a.playbackRate = 16; });
  await page.click('#btn-go');
  const clips = await page.evaluate(() => window.__hoa.game.clips.map((c) => ({ id: c.id, source: c.source })));
  assert.equal(clips.length, 10);
  assert.equal(new Set(clips.map((c) => c.id)).size, 10, 'no clip twice in a game');
  for (const c of clips) assert.ok(manifest.clips.some((m) => m.id === c.id && m.source === c.source));
  for (let i = 0; i < 10; i++) {
    if (i === 0) assert.equal(await page.locator('#btn-human').isDisabled(), true, 'locked until the clip ends');
    await page.locator('#btn-human:not([disabled])').waitFor({ timeout: 15000 });
    if (i === 3) { await fits('question'); await shot('3-question'); }
    const right = clips[i].source === 'tts' ? 'ai' : 'human';
    const guess = i < rightUntil ? right : (right === 'ai' ? 'human' : 'ai');
    if (i % 2) await page.keyboard.press(guess === 'ai' ? 'a' : 'h');
    else await page.click('#btn-' + guess);
  }
  await page.locator('#screen-score.active').waitFor();
  return clips;
}

try {
  await page.goto(base + '?ref=booth');
  await page.locator('#btn-start:not([disabled])').waitFor({ timeout: 15000 });
  assert.equal(await page.isVisible('#board-empty'), true, 'empty leaderboard message');
  await fits('start');
  await shot('1-start-empty');

  // Name checks.
  await enterName('   ');
  assert.match(await page.textContent('#name-error'), /type your first name/);
  await enterName('Asha2');
  assert.match(await page.textContent('#name-error'), /letters only/);

  // Game 1: Asha, 8/10.
  await enterName('asha');
  await page.locator('#screen-howto.active').waitFor();
  assert.equal(await page.textContent('#howto-name'), 'Asha');
  assert.equal(await page.locator('.rules li').count(), 4);
  await fits('howto');
  await shot('2-howto');
  const clips1 = await play(8);
  assert.equal(await page.textContent('#score-num'), '8');
  assert.equal(await page.isVisible('#badge'), true, 'badge at 8/10');
  assert.equal(await page.locator('#reveal li').count(), 10, 'every answer shown');
  assert.equal(await page.locator('#reveal li.no').count(), 2);
  assert.match(await page.textContent('#score-time'), /^\d:\d\d\.\d$/);
  assert.notEqual(await page.textContent('#score-time'), '0:00.0', 'the clock ran');
  assert.equal(await page.isVisible('.photo-hint'), true);
  await page.waitForTimeout(3700); // confetti gone
  await fits('score');
  await shot('4-score');

  await page.click('#btn-end');
  await page.locator('#screen-high.active').waitFor();
  assert.equal(await page.textContent('#high-title'), 'New high score!');
  assert.equal(await page.textContent('#high-num'), '8');
  assert.equal(await page.textContent('#high-name'), 'Asha');
  await page.waitForTimeout(3700);
  await fits('high');
  await shot('5-high-new');

  // Challenge: back to the name screen, with Asha on the leaderboard.
  await page.click('#btn-challenge');
  await page.locator('#screen-start.active').waitFor();
  await page.locator('#board tbody tr').first().waitFor();
  assert.deepEqual(await page.locator('#board tbody tr').first().locator('td').allTextContents().then((t) => t.slice(0, 3)), ['1', 'Asha', '8/10']);
  await enterName(' ASHA ');
  assert.match(await page.textContent('#name-error'), /Asha has already played/);
  assert.equal(await active(), 'screen-start', 'the game does not start');
  await fits('start with error');
  await shot('6-name-taken');

  // Game 2: Ravi, 0/10.
  await enterName('Ravi');
  await page.locator('#screen-howto.active').waitFor();
  const clips2 = await play(0);
  assert.notDeepEqual(clips2.map((c) => c.id), clips1.map((c) => c.id), 'a new random set and order each game');
  assert.equal(await page.textContent('#score-num'), '0');
  assert.equal(await page.isVisible('#badge'), false, 'no badge below 8/10');
  assert.equal(await page.textContent('#score-msg'), 'Sooktam outdid your ears.');
  await page.click('#btn-end');
  await page.locator('#screen-high.active').waitFor();
  assert.equal(await page.textContent('#high-title'), 'High score to beat');
  assert.equal(await page.textContent('#high-name'), 'Asha');
  assert.match(await page.textContent('#high-you'), /Ravi, you scored 0\/10 in .* #2 of 2\./);
  await shot('7-high-to-beat');

  // Offline name check: the game still starts, and the claim reaches the server later.
  await page.click('#btn-challenge');
  await page.locator('#screen-start.active').waitFor();
  await page.route('**/api/players', (r) => r.abort());
  await enterName('Meera');
  await page.locator('#screen-howto.active').waitFor();
  await page.unroute('**/api/players');
  await page.evaluate(() => window.__hoa.jobs.flush());
  await page.waitForFunction(() => window.__hoa.jobs.items.length === 0, null, { timeout: 10000 });
  const taken = await fetch(base + 'api/players', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Meera', player_id: 'x', game_id: 'x' }) });
  assert.equal(taken.status, 409, 'the offline claim was sent');

  // Quit mid-game: back to the name screen, no score saved, the name stays used.
  await page.click('#btn-go');
  await page.click('#btn-quit');
  await page.locator('#screen-start.active').waitFor();
  await enterName('Meera');
  assert.match(await page.textContent('#name-error'), /already played/);

  // Everything reached the server.
  await page.waitForFunction(() => window.__hoa.answers.items.length === 0, null, { timeout: 10000 });
  const board = await fetch(base + 'api/leaderboard').then((r) => r.json());
  assert.deepEqual(board.top.map((r) => [r.name, r.score]), [['Asha', 8], ['Ravi', 0]]);
  assert.ok(board.top[0].ms > 0);
  const sb = await fetch(base + 'api/scoreboard').then((r) => r.json());
  assert.equal(sb.all_games.answers, 20);

  assert.deepEqual(errors, []);
  console.log('e2e: names, how-to, timed 8/10 and 0/10 games, score + answers, high score, challenge, leaderboard, offline claim, quit.');
} finally {
  await browser.close();
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
