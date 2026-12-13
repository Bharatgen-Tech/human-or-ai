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
const voiceOf = new Map(manifest.clips.map((c) => [c.id, c.voice || c.id]));

const browser = await chromium.launch({ args: ['--autoplay-policy=user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: shots ? 2 : 1 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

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

const clockText = () => page.textContent('#clock');
const setRate = (r) => page.evaluate((r) => { const a = window.__hoa.audio; a.defaultPlaybackRate = r; a.playbackRate = r; }, r);

// Plays one game; `rightUntil` = how many answers (from the first) are correct. Uses the keyboard for odd clips.
// With checks: answers clip 1 while it is still playing (the clock already running), and replays clip 2.
async function play(rightUntil, { checks = false } = {}) {
  await setRate(checks ? 1 : 16);
  await page.locator('#btn-go:not([disabled])').waitFor({ timeout: 15000 });
  await page.click('#btn-go');
  const clips = await page.evaluate(() => window.__hoa.game.clips.map((c) => ({ id: c.id, source: c.source })));
  assert.equal(clips.length, 10);
  assert.equal(new Set(clips.map((c) => voiceOf.get(c.id))).size, 10, 'no voice twice in a game (not even its twin)');
  for (const c of clips) assert.ok(manifest.clips.some((m) => m.id === c.id && m.source === c.source), 'labels unchanged');
  for (let i = 0; i < 10; i++) {
    await page.waitForFunction((n) => document.getElementById('q-num').textContent === String(n) && !window.__hoa.game.q.answered, i + 1);
    const right = clips[i].source === 'tts' ? 'ai' : 'human';
    const guess = i < rightUntil ? right : (right === 'ai' ? 'human' : 'ai');
    if (i === 0) {
      assert.equal(await page.locator('#btn-human').isDisabled(), false, 'answer buttons work from the start');
      assert.equal(await page.locator('#btn-ai').isDisabled(), false);
    }
    if (checks && i === 0) {
      await page.waitForTimeout(500);
      assert.equal(await page.evaluate(() => !window.__hoa.audio.paused), true, 'clip 1 still playing');
      assert.notEqual(await clockText(), '0:00.0', 'the clock runs from the first clip');
      await page.click('#btn-' + guess); // answer mid-clip
      await setRate(16);
      continue;
    }
    if (checks && i === 1) {
      await page.locator('#btn-play.played').waitFor({ timeout: 15000 });
      await page.waitForTimeout(300);
      await setRate(1);
      await page.keyboard.press('r'); // replay
      await page.waitForTimeout(100);
      const t1 = await clockText();
      assert.equal(await page.evaluate(() => !window.__hoa.audio.paused), true, 'replaying');
      await page.waitForTimeout(400);
      assert.ok((await clockText()) > t1, 'clock runs during the replay');
      await setRate(16);
    }
    if (i === 3) { await fits('question'); await shot('3-question'); }
    await page.locator('#btn-play.played').waitFor({ timeout: 15000 }); // first play over
    if (i % 2) await page.keyboard.press(guess === 'ai' ? 'a' : 'h');
    else await page.click('#btn-' + guess);
  }
  await page.locator('#screen-score.active').waitFor();
  return clips;
}

const csv = async (p) => {
  const [head, ...lines] = (await (await fetch(base + p)).text()).trim().split('\n');
  const cols = head.split(',');
  return lines.map((l) => Object.fromEntries(l.split(',').map((v, i) => [cols[i], v])));
};

try {
  await page.goto(base + '?ref=booth');
  await page.locator('#btn-start:not([disabled])').waitFor({ timeout: 15000 });
  assert.equal(await page.isVisible('#board-empty'), true, 'empty leaderboard message');
  await fits('start');
  await shot('1-start-empty');

  // Name checks.
  await enterName('   ');
  assert.equal(await page.textContent('label[for=name-input]'), 'What should we call you?');
  assert.match(await page.textContent('#name-error'), /something to call you/);
  await enterName('Asha2');
  assert.match(await page.textContent('#name-error'), /Letters only/);

  // Game 1: Asha, 8/10.
  await enterName('asha');
  await page.locator('#screen-howto.active').waitFor();
  assert.equal(await page.textContent('#howto-name'), 'Asha');
  assert.equal(await page.locator('.rules li').count(), 4);
  await fits('howto');
  await shot('2-howto');
  const clips1 = await play(8, { checks: true });
  assert.equal(await page.textContent('#score-num'), '8');
  assert.equal(await page.isVisible('#badge'), true, 'badge at 8/10');
  assert.equal(await page.locator('#reveal li').count(), 10, 'every answer shown');
  assert.equal(await page.locator('#reveal li.no').count(), 2);
  assert.match(await page.textContent('#score-time'), /^\d:\d\d\.\d\d$/, 'hundredths');
  assert.notEqual(await page.textContent('#score-time'), '0:00.00', 'the clock ran');
  assert.equal(await page.isVisible('#btn-share'), false, 'no Share button on the booth laptop');
  assert.deepEqual(await page.locator('#reveal li .mark').allTextContents().then((t) => [...new Set(t)].sort()), ['😄', '😢']);
  assert.match(await page.textContent('#reveal li:first-child .tag'), /^1\. (Human|AI \(Sooktam\))$/);
  assert.equal(await page.locator('#reveal .yours').count(), 0, 'no "You said" line');
  assert.equal(await page.isVisible('.photo-hint'), true);
  await page.waitForTimeout(3700); // confetti gone
  await fits('score');
  await shot('4-score');

  await page.click('#btn-end');
  await page.locator('#screen-high.active').waitFor();
  // The time saved is the clock, from the first clip to the last answer; clock_ms is each clip's share.
  const rows1 = (await csv('api/results.csv?token=t')).sort((a, b) => a.position - b.position);
  assert.equal(rows1.length, 10);
  assert.deepEqual([rows1[0].heard_full, rows1[0].ms_to_answer], ['false', ''], 'clip 1 answered mid-play');
  assert.ok(Number(rows1[0].clock_ms) >= 400, 'clip 1 time counts from when it appeared');
  assert.equal(rows1[1].replays, '1');
  assert.ok(Number(rows1[1].clock_ms) >= 700, 'clip 2 counts its replay time');
  const ms1 = Number((await csv('api/scores.csv?token=t'))[0].ms);
  const sum = rows1.reduce((t, r) => t + Number(r.clock_ms), 0);
  assert.ok(sum <= ms1 + 10 && ms1 - sum < 10 * 400, `clock ${ms1} ≈ sum of clips ${sum} plus the short gaps between clips`);
  assert.equal(await page.textContent('#high-title'), 'New high score! 👑');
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
  const v1 = new Set(clips1.map((c) => voiceOf.get(c.id)));
  assert.ok(clips2.every((c) => !v1.has(voiceOf.get(c.id))), 'the next game gets 10 different voices');
  assert.equal(await page.textContent('#score-num'), '0');
  assert.equal(await page.isVisible('#badge'), false, 'no badge below 8/10');
  assert.equal(await page.textContent('#score-msg'), 'Sooktam got you. Good.');
  await page.click('#btn-end');
  await page.locator('#screen-high.active').waitFor();
  assert.equal(await page.textContent('#high-title'), 'The score to beat');
  assert.equal(await page.textContent('#high-name'), 'Asha');
  assert.match(await page.textContent('#high-you'), /Ravi, you scored 0\/10 in .* #2 of 2\. The crown/);
  await shot('7-high-to-beat');

  // Offline name check: the game still starts, and the claim reaches the server later.
  await page.click('#btn-challenge');
  await page.locator('#screen-start.active').waitFor();
  await page.route('**/api/players', (r) => r.abort());
  await page.route('**/api/deal', (r) => r.abort());
  await enterName('Meera');
  await page.locator('#screen-howto.active').waitFor();
  await page.locator('#btn-go:not([disabled])').waitFor({ timeout: 15000 });
  assert.equal(await page.evaluate(() => window.__hoa.game.deck), 'local', 'offline: this laptop deals its own clips');
  assert.equal(await page.evaluate(() => window.__hoa.game.clips.length), 10);
  await page.unroute('**/api/players');
  await page.unroute('**/api/deal');
  await page.evaluate(() => window.__hoa.jobs.flush());
  await page.waitForFunction(() => window.__hoa.jobs.items.length === 0, null, { timeout: 10000 });
  const taken = await fetch(base + 'api/players', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Meera', player_id: 'x', game_id: 'x' }) });
  assert.equal(taken.status, 409, 'the offline claim was sent');

  // Quit mid-game asks first. "Keep playing" carries on; "Quit anyway" frees the name, so Meera can come back.
  await page.click('#btn-go');
  await page.click('#btn-quit');
  await page.locator('#quit-dialog[open]').waitFor();
  assert.match(await page.textContent('#quit-dialog'), /score won’t be saved/);
  await page.keyboard.press('h'); // ignored while the pop-up is open
  await page.click('#quit-dialog button[value=stay]');
  assert.equal(await active(), 'screen-question');
  assert.equal(await page.evaluate(() => window.__hoa.game.answers.length), 0);
  await page.click('#btn-quit');
  await page.click('#quit-dialog button[value=quit]');
  await page.locator('#screen-start.active').waitFor();
  await page.waitForFunction(() => window.__hoa.jobs.items.length === 0, null, { timeout: 10000 });
  await enterName('Meera');
  await page.locator('#screen-howto.active').waitFor();
  assert.equal(await page.textContent('#howto-name'), 'Meera', 'a quitter can play again');

  // Everything reached the server.
  await page.waitForFunction(() => window.__hoa.answers.items.length === 0, null, { timeout: 10000 });
  const board = await fetch(base + 'api/leaderboard').then((r) => r.json());
  assert.deepEqual(board.top.map((r) => [r.name, r.score]), [['Asha', 8], ['Ravi', 0]]);
  assert.ok(board.top[0].ms > 0);
  const sb = await fetch(base + 'api/scoreboard').then((r) => r.json());
  assert.equal(sb.all_games.answers, 20);

  // On a phone: nothing wider than the screen, the clip screen fits, tap hints instead of keys.
  const { devices } = require('playwright');
  for (const [dev, who] of [['iPhone SE', 'Kiran'], ['iPhone 13', 'Lata'], ['Pixel 7', 'Mohan']]) {
    const mctx = await browser.newContext({ ...devices[dev] });
    const m = await mctx.newPage();
    m.on('pageerror', (e) => errors.push(dev + ': ' + e.message));
    const size = () => m.evaluate(() => [document.documentElement.scrollWidth, innerWidth, document.documentElement.scrollHeight, innerHeight]);
    await m.goto(base);
    await m.locator('#btn-start:not([disabled])').waitFor({ timeout: 15000 });
    let [w, iw] = await size();
    assert.ok(w <= iw, `${dev} start: ${w}px wide in ${iw}px`);
    await m.fill('#name-input', who);
    await m.tap('#btn-start');
    await m.locator('#btn-go:not([disabled])').waitFor({ timeout: 15000 });
    assert.equal(await m.isVisible('.rules .on-keys'), false, `${dev}: no keyboard hints`);
    await m.evaluate(() => { window.__hoa.audio.muted = true; });
    await m.tap('#btn-go');
    await m.locator('#screen-question.active').waitFor();
    const [qw, qiw, qh, qih] = await size();
    assert.ok(qw <= qiw && qh <= qih, `${dev} clip screen ${qw}x${qh} must fit ${qiw}x${qih}`);
    assert.equal(await m.isVisible('.choice kbd'), false);
    if (dev === 'Pixel 7') {
      // Play to the end: a phone gets Share instead of End game.
      for (let i = 0; i < 10; i++) {
        await m.waitForFunction((n) => document.getElementById('q-num').textContent === String(n) && !window.__hoa.game.q.answered, i + 1);
        await m.tap(i % 2 ? '#btn-ai' : '#btn-human');
      }
      await m.locator('#screen-score.active').waitFor();
      assert.equal(await m.isVisible('#btn-share'), true);
      assert.equal(await m.isVisible('#btn-end'), false);
    } else {
      await m.tap('#btn-human');
      await m.waitForFunction(() => document.getElementById('q-num').textContent === '2');
      await m.tap('#btn-quit');
      await m.tap('#quit-dialog button[value=quit]');
      await m.locator('#screen-start.active').waitFor();
    }
    await mctx.close();
  }

  assert.deepEqual(errors, []);
  console.log('e2e: names, how-to, answering mid-clip, running clock, replays, shared deck, 8/10 and 0/10 games, score + answers, high score, challenge, leaderboard, offline claim + deal, quit, phones.');
} finally {
  await browser.close();
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
