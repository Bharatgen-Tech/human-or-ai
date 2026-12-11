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
