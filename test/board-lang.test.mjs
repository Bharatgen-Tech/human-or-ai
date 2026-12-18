// The leaderboard per language: each name's best game in each language, a filter for one language, and the list
// of languages that have scores.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../lib/core.js');

const row = (name, languages, score, ms, game_id, extra = {}) =>
  ({ name, name_key: name.toLowerCase(), languages, score, total: 10, ms, game_id, received_at: '2026-12-17T00:00:00Z', ...extra });

test('a game\'s language: one code, none counts as English, several are mixed', () => {
  assert.equal(core.gameLang({ languages: 'hi' }), 'hi');
  assert.equal(core.gameLang({ languages: '' }), 'en');
  assert.equal(core.gameLang({}), 'en');
  assert.equal(core.gameLang({ languages: 'en hi ta' }), 'mix');
});

test('best game per name per language, with games counted per language', () => {
  const scores = [row('Asha', 'hi', 6, 50000, 'g1')]; // first game sits in both tables
  const games = [row('Asha', 'hi', 6, 50000, 'g1', { attempt: 1 }), row('Asha', 'hi', 8, 60000, 'g2', { attempt: 2 }),
    row('Asha', 'en', 9, 40000, 'g3', { attempt: 3 })];
  const best = core.bestPerName(scores, games);
  const hi = best.find((r) => core.gameLang(r) === 'hi');
  const en = best.find((r) => core.gameLang(r) === 'en');
  assert.equal(best.length, 2);
  assert.deepEqual([hi.score, hi.attempts], [8, 2]);
  assert.deepEqual([en.score, en.attempts], [9, 1]);
});

test('the board can show one language, and lists the languages that have scores', () => {
  const rows = core.bestPerName([], [row('Asha', 'hi', 8, 60000, 'g1'), row('Ravi', 'hi', 9, 70000, 'g2'),
    row('Asha', 'en', 9, 40000, 'g3'), row('Old', '', 7, 30000, 'g4')]);
  const all = core.leaderboard(rows);
  assert.deepEqual(all.top.map((r) => [r.name, r.lang]), [['Asha', 'en'], ['Ravi', 'hi'], ['Asha', 'hi'], ['Old', 'en']]);
  assert.equal(all.lang, null);
  assert.equal(all.players, 3, 'Asha counts once though she has two rows');
  assert.match(core.scoresCsv(rows).split('\n')[1], /,en$/, 'scores.csv ends with the language');
  assert.deepEqual(all.langs, [{ code: 'en', players: 2 }, { code: 'hi', players: 2 }]);
  const hi = core.leaderboard(rows, { lang: 'hi', me: 'asha' });
  assert.deepEqual(hi.top.map((r) => r.name), ['Ravi', 'Asha']);
  assert.equal(hi.players, 2);
  assert.deepEqual([hi.me.rank, hi.me.lang], [2, 'hi']);
  assert.equal(core.leaderboard(rows, { lang: 'ta' }).top.length, 0);
});
