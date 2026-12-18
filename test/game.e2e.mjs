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
// The main games run on the English clips only (no language screen); the language part further down
// spreads them over the 23 languages itself.
const fullManifest = JSON.parse(fs.readFileSync(new URL('../public/clips/manifest.json', import.meta.url)));
const manifest = { ...fullManifest, version: fullManifest.version + 'en', clips: fullManifest.clips.filter((c) => !c.lang || c.lang === 'en') };
const englishOnly = (c) => c.route('**/clips/manifest.json', (r) => r.fulfill({ json: manifest }));
const cardOut = process.env.HOA_CARD_OUT; // optional: where to save the phone's share picture
const voiceOf = new Map(manifest.clips.map((c) => [c.id, c.voice || c.id]));

const browser = await chromium.launch({ args: ['--autoplay-policy=user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: shots ? 2 : 1 });
await englishOnly(ctx);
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
  assert.match(await page.textContent('#high-you'), /Ravi, you scored 0\/10 in .* #2\. The crown/);
  assert.doesNotMatch(await page.textContent('#high-you'), /of \d+/);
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
    await englishOnly(mctx);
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
      // The score card is ready as a picture before Share is tapped.
      await m.waitForFunction(() => window.__hoa.game.cardFile, null, { timeout: 10000 });
      const card = await m.evaluate(async () => {
        const f = window.__hoa.game.cardFile;
        const img = await createImageBitmap(f);
        const url = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); });
        return { type: f.type, name: f.name, w: img.width, h: img.height, size: f.size, url };
      });
      assert.equal(card.type, 'image/png');
      assert.deepEqual([card.w, card.h], [1080, 1350]);
      assert.match(card.name, /^human-or-ai-\d+-of-10\.png$/);
      assert.ok(card.size > 30000, 'the card has something drawn on it');
      if (cardOut) fs.writeFileSync(cardOut, Buffer.from(card.url.split(',')[1], 'base64'));
    } else {
      await m.tap('#btn-human');
      await m.waitForFunction(() => document.getElementById('q-num').textContent === '2');
      await m.tap('#btn-quit');
      await m.tap('#quit-dialog button[value=quit]');
      await m.locator('#screen-start.active').waitFor();
    }
    await mctx.close();
  }

  // ---- Many languages: the same game with the clips split between the 23 languages (by voice, so twins stay together). ----
  const Languages = require('../public/languages.js');
  const codes = Languages.LIST.map((l) => l.code);
  const voiceList = [...new Set(manifest.clips.map((c) => c.voice || c.id))].sort();
  // Hindi and Tamil get 30 voices each (enough for a one-language game); the rest are spread over the other 21.
  const others = codes.filter((c) => c !== 'hi' && c !== 'ta');
  const langOfVoice = new Map(voiceList.map((v, i) => [v, i < 30 ? 'hi' : i < 60 ? 'ta' : others[i % others.length]]));
  const multi = { ...manifest, version: 'mlang1', clips: manifest.clips.map((c) => ({ ...c, lang: langOfVoice.get(c.voice || c.id) })) };
  const langOfClip = new Map(multi.clips.map((c) => [c.id, c.lang]));
  const withLanguages = (c) => c.route('**/clips/manifest.json', (r) => r.fulfill({ json: multi }));
  const gameClips = (pg) => pg.evaluate(() => window.__hoa.game.clips.map((c) => ({ id: c.id, source: c.source, voice: c.voice })));
  async function playFast(pg) {
    await pg.evaluate(() => { window.__hoa.audio.muted = true; window.__hoa.audio.defaultPlaybackRate = 16; });
    await pg.locator('#btn-go:not([disabled])').waitFor({ timeout: 15000 });
    await pg.click('#btn-go');
    for (let i = 0; i < 10; i++) {
      await pg.waitForFunction((n) => document.getElementById('q-num').textContent === String(n) && !window.__hoa.game.q.answered, i + 1);
      await pg.click(i % 2 ? '#btn-ai' : '#btn-human');
    }
    await pg.locator('#screen-score.active').waitFor();
  }

  const lctx = await browser.newContext({ viewport: { width: 1280, height: 600 } });
  await withLanguages(lctx);
  const lp = await lctx.newPage();
  lp.on('pageerror', (e) => errors.push('languages: ' + e.message));
  await lp.goto(base);
  await lp.locator('#btn-start:not([disabled])').waitFor({ timeout: 15000 });

  // Neha: one language, Hindi. Exactly one can be picked: a new tap moves the choice, tapping it again clears it.
  await lp.fill('#name-input', 'Neha');
  await lp.press('#name-input', 'Enter');
  await lp.locator('#screen-lang.active').waitFor();
  assert.equal(await lp.textContent('#lang-name'), 'Neha');
  assert.equal(await lp.locator('.lang-chip').count(), 23, 'English and the 22 languages');
  const [lh, linner] = await lp.evaluate(() => [document.documentElement.scrollHeight, innerHeight]);
  assert.ok(lh <= linner, `language screen is ${lh}px tall in a ${linner}px window`);
  assert.equal(await lp.locator('.lang-chip[aria-pressed=true]').count(), 0, 'nothing picked at the start, English included');
  assert.equal(await lp.locator('#btn-lang-all').count(), 0, 'no Pick all');
  assert.equal(await lp.isDisabled('#btn-lang-go'), true, 'needs a language');
  await lp.click('.lang-chip[data-lang=en]');
  await lp.click('.lang-chip[data-lang=ta]');
  assert.equal(await lp.locator('.lang-chip[aria-pressed=true]').count(), 1, 'one language at a time');
  assert.equal(await lp.getAttribute('.lang-chip[data-lang=ta]', 'aria-pressed'), 'true');
  await lp.click('.lang-chip[data-lang=ta]'); // off
  assert.equal(await lp.isDisabled('#btn-lang-go'), true);
  await lp.click('.lang-chip[data-lang=hi]');
  assert.equal(await lp.isDisabled('#btn-lang-go'), false);
  assert.match(await lp.textContent('#lang-count'), /^Hindi it is/);
  await shot('8-languages');
  await lp.click('#btn-lang-go');
  await lp.locator('#screen-howto.active').waitFor();
  await lp.locator('#btn-go:not([disabled])').waitFor({ timeout: 15000 });
  assert.deepEqual(await lp.evaluate(() => window.__hoa.game.langs), ['hi']);
  const neha = await gameClips(lp);
  assert.equal(neha.length, 10);
  assert.equal(new Set(neha.map((c) => c.voice)).size, 10, 'no voice twice');
  assert.deepEqual([...new Set(neha.map((c) => langOfClip.get(c.id)))], ['hi'], 'only Hindi plays');
  await playFast(lp);
  await lp.click('#btn-end');
  await lp.locator('#screen-high.active').waitFor();
  assert.doesNotMatch(await lp.textContent('#reveal li:first-child .tag'), /·/, 'one language: no language tag on each clip');
  // The score to beat is the Hindi one, and says so.
  assert.equal(await lp.textContent('#high-eyebrow'), 'Hindi leaderboard');
  assert.equal(await lp.textContent('#high-lang'), 'Hindi');
  assert.equal(await lp.textContent('#high-name'), 'Neha');
  const [hsh, hih] = await lp.evaluate(() => [document.documentElement.scrollHeight, innerHeight]);
  assert.ok(hsh <= hih, `high score screen with its language: ${hsh}px tall in ${hih}px`);
  if (shots) await lp.screenshot({ path: path.join(shots, '9-high-hindi.png') });

  // Omar: goes Back from the language screen (his name is freed), then picks everything.
  await lp.click('#btn-challenge');
  await lp.locator('#screen-start.active').waitFor();
  // The board opens on Hindi, the language just played; the picker offers All plus the languages with scores.
  await lp.locator('#board tbody tr').first().waitFor();
  assert.equal(await lp.inputValue('#board-lang'), 'hi');
  assert.deepEqual(await lp.locator('#board tbody tr td:nth-child(2)').allTextContents(), ['Neha']);
  assert.deepEqual(await lp.locator('#board-lang option').allTextContents(), ['All languages', 'English', 'Hindi']);
  // All languages: every row says which language it was played in.
  await lp.selectOption('#board-lang', '');
  await lp.waitForFunction(() => document.querySelectorAll('#board tbody .b-lang').length > 1);
  const tags = await lp.locator('#board tbody .b-lang').allTextContents();
  assert.ok(tags.includes('Hindi') && tags.includes('English'), 'language tags: ' + tags.join(', '));
  const [lsh, lih] = await lp.evaluate(() => [document.documentElement.scrollHeight, innerHeight]);
  assert.ok(lsh <= lih, `start screen with the language picker: ${lsh}px tall in ${lih}px`);
  if (shots) await lp.screenshot({ path: path.join(shots, '9-board-languages.png') });
  await lp.fill('#name-input', 'Omar');
  await lp.press('#name-input', 'Enter');
  await lp.locator('#screen-lang.active').waitFor();
  await lp.click('#btn-lang-back');
  await lp.locator('#screen-start.active').waitFor();
  await lp.waitForFunction(() => window.__hoa.jobs.items.length === 0, null, { timeout: 10000 });
  await lp.fill('#name-input', 'Omar');
  await lp.press('#name-input', 'Enter');
  await lp.locator('#screen-lang.active').waitFor();
  await lp.click('.lang-chip[data-lang=ta]');
  await lp.click('#btn-lang-go');
  await lp.locator('#btn-go:not([disabled])').waitFor({ timeout: 15000 });
  const omar = await gameClips(lp);
  assert.equal(omar.length, 10);
  assert.deepEqual([...new Set(omar.map((c) => langOfClip.get(c.id)))], ['ta'], 'only Tamil plays');
  assert.notDeepEqual(omar.map((c) => c.id).sort(), neha.map((c) => c.id).sort(), 'every player gets a new set');
  await lctx.close();

  // Phone: the language screen fits the width, in two columns.
  const pctx = await browser.newContext({ ...devices['iPhone SE'] });
  await withLanguages(pctx);
  const pp = await pctx.newPage();
  pp.on('pageerror', (e) => errors.push('phone languages: ' + e.message));
  await pp.goto(base);
  await pp.locator('#btn-start:not([disabled])').waitFor({ timeout: 15000 });
  await pp.fill('#name-input', 'Pia');
  await pp.tap('#btn-start');
  await pp.locator('#screen-lang.active').waitFor();
  const [pw, piw] = await pp.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  assert.ok(pw <= piw, `phone language screen: ${pw}px wide in ${piw}px`);
  await pp.tap('.lang-chip[data-lang=sat]');
  await pp.tap('.lang-chip[data-lang=ta]');
  await pp.tap('#btn-lang-go');
  await pp.locator('#btn-go:not([disabled])').waitFor({ timeout: 15000 });
  assert.deepEqual(await pp.evaluate(() => window.__hoa.game.langs), ['ta']);
  await pctx.close();

  // The answers carry each clip's language; the scores carry the languages chosen.
  const answersCsv = await csv('api/results.csv?token=t');
  const nehaRows = answersCsv.filter((r) => r.player_name === 'Neha');
  assert.equal(nehaRows.length, 10);
  for (const r of nehaRows) assert.equal(r.lang, langOfClip.get(r.clip_id), 'lang column matches the clip');
  assert.equal((await csv('api/scores.csv?token=t')).find((r) => r.name === 'Neha').languages, 'hi');

  assert.deepEqual(errors, []);
  console.log('e2e: names, how-to, answering mid-clip, running clock, replays, shared deck, 8/10 and 0/10 games, score + answers, high score, challenge, leaderboard, offline claim + deal, quit, phones, language choice (laptop and phone), per-language games.');
} finally {
  await browser.close();
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
