// Tests public/deck.js: which clips each game gets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Deck = require('../public/deck.js');

// 100 voices, each with a human recording and its AI twin, plus a few loners.
const clips = [];
for (let i = 0; i < 100; i++) {
  clips.push({ id: 'h' + i, source: 'human', voice: 'v' + i });
  clips.push({ id: 't' + i, source: 'tts', voice: 'v' + i });
}
const byId = new Map(clips.map((c) => [c.id, c]));
const SEED = 'a1b2c3d4e5f60718';
const game = (n, list = clips) => Deck.deal(list, SEED, n * 10, 10);

test('a clip keeps its own label: human recordings stay human, TTS stays AI', () => {
  for (let g = 0; g < 50; g++) {
    for (const c of game(g)) assert.equal(c, byId.get(c.id));
  }
});

test('a game never has two clips of one voice (no human and AI twin together)', () => {
  for (let g = 0; g < 300; g++) {
    const voices = game(g).map((c) => c.voice);
    assert.equal(voices.length, 10);
    assert.equal(new Set(voices).size, 10, 'game ' + g);
  }
});

test('games next to each other share no voice: any 5 games in a row are all different', () => {
  for (let g = 0; g < 300; g++) {
    const seen = new Set();
    for (let k = g; k < g + 5; k++) {
      for (const c of game(k)) {
        assert.ok(!seen.has(c.voice), `voice ${c.voice} repeats within games ${g}-${g + 4}`);
        seen.add(c.voice);
      }
    }
  }
});

test('each game mixes human and AI: 3 to 7 of each, in a random order', () => {
  const counts = new Map();
  for (let g = 0; g < 400; g++) {
    const h = game(g).filter((c) => c.source === 'human').length;
    assert.ok(h >= 3 && h <= 7, 'humans: ' + h);
    counts.set(h, (counts.get(h) || 0) + 1);
  }
  assert.equal(counts.size, 5, 'every mix from 3 to 7 happens');
  assert.ok(counts.get(5) > counts.get(3), '5/5 is the most common');
});

test('every clip gets played over time, and the deck order differs by seed and round', () => {
  const used = new Set();
  for (let g = 0; g < 300; g++) for (const c of game(g)) used.add(c.id);
  assert.equal(used.size, 200);
  const deck = Deck.makeDeck(clips.map((c) => c.voice), SEED);
  const round = (r) => Array.from({ length: 100 }, (_, i) => deck.at(r * 100 + i)).join();
  assert.notEqual(round(0), round(1));
  const other = Deck.makeDeck(clips.map((c) => c.voice), 'another-seed');
  assert.notEqual(round(0), Array.from({ length: 100 }, (_, i) => other.at(i)).join());
  assert.equal(new Set(round(3).split(',')).size, 100, 'a round deals every voice once');
});

test('the same seed and place always give the same voices (every laptop agrees)', () => {
  const a = game(7).map((c) => c.voice).sort();
  const b = Deck.deal(clips, SEED, 70, 10).map((c) => c.voice).sort();
  assert.deepEqual(a, b);
});

test('clips without a twin, or without a voice id, still work', () => {
  const list = [...clips.slice(0, 40), { id: 'x1', source: 'tts' }, { id: 'x2', source: 'human', voice: 'solo' }];
  assert.equal(Deck.voiceCount(list), 22);
  for (let g = 0; g < 30; g++) {
    const got = Deck.deal(list, SEED, g * 10, 10);
    assert.equal(new Set(got.map(Deck.voiceOf)).size, 10);
  }
  assert.equal(Deck.deal(list.slice(0, 6), SEED, 0, 10).length, 3, 'never more clips than voices');
});

// ---------- languages ----------

const Languages = require('../public/languages.js');
const core = require('../lib/core.js');

// English with 100 voices, Hindi 30, Tamil 6, Santali 2; every voice has a human recording and an AI twin.
const multi = [];
const LANG_VOICES = { en: 100, hi: 30, ta: 6, sat: 2 };
for (const [lang, n] of Object.entries(LANG_VOICES)) {
  for (let i = 0; i < n; i++) {
    const clip = (source) => ({ id: `${source[0]}-${lang}-${i}`, source, voice: `${lang}-v${i}`, ...(lang === 'en' ? {} : { lang }) });
    multi.push(clip('human'), clip('tts'));
  }
}
const cap = Deck.capacityByLanguage(multi);

test('the language table: 23 entries, English first, folder names map to codes', () => {
  assert.equal(Languages.LIST.length, 23);
  assert.equal(Languages.LIST[0].code, 'en');
  assert.equal(new Set(Languages.LIST.map((l) => l.code)).size, 23, 'codes are unique');
  for (const l of Languages.LIST) assert.match(l.code, /^[a-z]{2,3}$/, l.name);
  assert.equal(Languages.codeForFolder('Hindi_Ref'), 'hi');
  assert.equal(Languages.codeForFolder('Santali_Gen'), 'sat');
  assert.equal(Languages.codeForFolder('Santhali_Ref'), 'sat', 'the spelling on the recordings');
  assert.equal(Languages.codeForFolder('Ind_English_Ref'), 'en');
  assert.equal(Languages.codeForFolder('Manipuri_Gen'), 'mni');
  assert.equal(Languages.codeForFolder('Klingon_Ref'), null);
  assert.equal(Languages.langOf({}), 'en', 'clips with no language are English');
  assert.equal(Deck.langOf({ lang: 'ta' }), 'ta');
});

test('capacityByLanguage counts voices, not clips, and can be limited to some languages', () => {
  assert.deepEqual(cap, { en: 100, hi: 30, ta: 6, sat: 2 });
  assert.deepEqual(Deck.capacityByLanguage(multi, ['en', 'ta']), { en: 100, ta: 6 });
});

test('allocate: always 10 in all, English always in, as even as it can be, never past what a language has', () => {
  for (let g = 0; g < 500; g++) {
    const t = Deck.allocate(cap, 10);
    assert.equal(Object.values(t).reduce((a, b) => a + b, 0), 10);
    assert.ok(t.en >= 1, 'English is in');
    for (const [l, n] of Object.entries(t)) assert.ok(n >= 1 && n <= cap[l], `${l} gets ${n}`);
    assert.ok(t.sat === undefined || t.sat <= 2);
    const counts = Object.entries(t).filter(([l]) => l !== 'sat' && l !== 'ta').map(([, n]) => n);
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, 'even: ' + JSON.stringify(t));
  }
  assert.deepEqual(Deck.allocate({ en: 50 }, 10), { en: 10 });
  assert.deepEqual(Deck.allocate({ en: 3, hi: 1 }, 10), { en: 3, hi: 1 }, 'a small pool: everything there is');
  const two = new Set();
  for (let g = 0; g < 200; g++) two.add(Deck.allocate({ en: 20, hi: 20, ta: 20 }, 10).en);
  assert.deepEqual([...two].sort(), [3, 4], 'leftovers go to random languages: ten over three is 4+3+3 in some order');
});

test('allocate: more languages than clips still gives English, then a random few', () => {
  const many = Object.fromEntries(Languages.LIST.map((l) => [l.code, 20]));
  const seen = new Set();
  for (let g = 0; g < 300; g++) {
    const t = Deck.allocate(many, 10);
    assert.equal(Object.keys(t).length, 10);
    assert.equal(t.en, 1, 'English plays once');
    Object.keys(t).forEach((l) => seen.add(l));
  }
  assert.equal(seen.size, 23, 'every language comes up over time');
});

test('a language game: only chosen languages, clips keep their labels, no voice twice', () => {
  for (let g = 0; g < 200; g++) {
    const takes = Deck.allocate(Deck.capacityByLanguage(multi, ['en', 'hi', 'ta']), 10);
    const starts = { en: g * 4, hi: g * 3, ta: g * 3 };
    const got = Deck.dealLanguages(multi, SEED, starts, takes);
    assert.equal(got.length, 10);
    assert.equal(new Set(got.map(Deck.voiceOf)).size, 10);
    for (const c of got) {
      assert.ok(['en', 'hi', 'ta'].includes(Deck.langOf(c)));
      assert.equal(c.source === 'human' ? c.id[0] === 'h' : c.id[0] === 't', true, 'a clip keeps its own label');
    }
    for (const l of Object.keys(takes)) assert.equal(got.filter((c) => Deck.langOf(c) === l).length, takes[l], l + ' count');
    const humans = got.filter((c) => c.source === 'human').length;
    assert.ok(humans >= 3 && humans <= 7, 'humans: ' + humans);
  }
});

test('a language game: every player gets a new shuffle, and neighbours differ', () => {
  const takes = { en: 4, hi: 3, ta: 3 };
  const games = Array.from({ length: 20 }, (_, g) => Deck.dealLanguages(multi, SEED, { en: g * 4, hi: g * 3, ta: g * 3 }, takes));
  assert.equal(new Set(games.map((x) => x.map((c) => c.id).join())).size, 20, 'no two games alike');
  const orders = new Set(games.map((x) => x.map(Deck.langOf).join()));
  assert.ok(orders.size > 10, 'the languages come in a different order from game to game');
  // Two games in a row never share an English or Hindi voice while the deck has room (English 100, Hindi 30, 4 and 3 each).
  for (let g = 0; g + 1 < 8; g++) {
    const a = new Set(games[g].map(Deck.voiceOf));
    for (const c of games[g + 1]) assert.ok(!a.has(Deck.voiceOf(c)), 'voice repeated in neighbouring games');
  }
  const again = Deck.dealLanguages(multi, SEED, { en: 0, hi: 0, ta: 0 }, takes).map(Deck.voiceOf).sort();
  assert.deepEqual(again, games[0].map(Deck.voiceOf).sort(), 'the same places always give the same voices');
});

test('a language game with a tiny language: Santali has 2 voices and plays both, no repeats', () => {
  const takes = Deck.allocate(Deck.capacityByLanguage(multi, ['en', 'sat']), 10);
  assert.equal(takes.sat, 2, 'Santali gives all it has');
  assert.equal(takes.en, 8);
  const got = Deck.dealLanguages(multi, SEED, { en: 0, sat: 0 }, takes);
  assert.equal(new Set(got.map(Deck.voiceOf)).size, 10);
});

test('answers and scores record the language', () => {
  const base = { answer_id: 'a', player_id: 'p', game_id: 'g', position: 1, clip_id: 'c', source: 'tts', guess: 'ai' };
  assert.equal(core.cleanAnswer({ ...base, lang: 'hi' }).lang, 'hi');
  assert.equal(core.cleanAnswer({ ...base }).lang, 'en', 'older clients: English');
  assert.equal(core.cleanAnswer({ ...base, lang: 'HINDI; DROP' }).lang, 'en', 'junk falls back to English');
  const sc = { name: 'Asha', player_id: 'p', game_id: 'g', score: 5, total: 10, ms: 1000 };
  assert.equal(core.cleanScore({ ...sc, languages: ['en', 'hi', 'ta', 'hi', 'x y', 5] }).languages, 'en hi ta');
  assert.equal(core.cleanScore(sc).languages, '');
  assert.ok(core.CSV_FIELDS.includes('lang') && core.SCORE_FIELDS.includes('languages'));
});
