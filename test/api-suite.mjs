// API tests shared by the reference server (server.test.mjs) and the Vercel functions (vercel-api.test.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const google = createRequire(import.meta.url)('../lib/google.js');

export const TOKEN = 'test-token';

export function apiSuite(getBase) {
  const url = (p) => getBase() + p;
  const post = (p, body, headers = {}) => fetch(url(p), {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const answer = (over = {}) => ({
    answer_id: 'g1:c1', player_id: 'p1', player_name: 'Asha', game_id: 'g1', first_game: true, position: 1,
    clip_id: 'c1', source: 'tts', guess: 'human', heard_full: true, ms_to_answer: 900, replays: 0,
    answered_at: new Date().toISOString(), ref: 'booth', device: 'desktop', ...over,
  });
  const score = (over = {}) => ({
    name: 'Asha', player_id: 'p1', game_id: 'g1', score: 7, total: 10, ms: 61000,
    finished_at: new Date().toISOString(), ref: 'booth', device: 'desktop', ...over,
  });
  const admin = (body) => post('/api/admin', body, { Authorization: 'Bearer ' + TOKEN });

  test('answers are saved once, even when sent twice', async () => {
    const r1 = await (await post('/api/answers', { answers: [answer()] })).json();
    assert.equal(r1.saved, 1);
    const r2 = await (await post('/api/answers', { answers: [answer(), answer({ answer_id: 'g1:c2', clip_id: 'c2', source: 'human', position: 2 })] })).json();
    assert.equal(r2.saved, 1);
    assert.equal(r2.duplicates, 1);
    assert.deepEqual(r2.accepted, ['g1:c1', 'g1:c2']);
  });

  test('invalid answers are rejected, valid ones in the same batch still saved', async () => {
    const r = await (await post('/api/answers', { answers: [answer({ answer_id: 'bad', source: 'elevenlabs' }), answer({ answer_id: 'g1:c3', clip_id: 'c3', position: 3, guess: 'ai' })] })).json();
    assert.equal(r.saved, 1);
    assert.deepEqual(r.rejected, ['bad']);
  });

  test('bad JSON is a 400', async () => {
    const r = await fetch(url('/api/answers'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{nope' });
    assert.equal(r.status, 400);
  });

  test('scoreboard counts judged-human share per source', async () => {
    const s = await (await fetch(url('/api/scoreboard'))).json();
    assert.equal(s.first_games.sources.tts.heard, 2);
    assert.equal(s.first_games.sources.tts.judged_human_pct, 50);
    assert.equal(s.first_games.sources.human.judged_human_pct, 100);
  });

  test('a name can be claimed once; the same game may retry, anyone else gets 409', async () => {
    const claim = (name, game) => post('/api/players', { name, player_id: 'p-' + game, game_id: game });
    assert.equal((await claim('Asha', 'g1')).status, 201);
    assert.equal((await claim('Asha', 'g1')).status, 200, 'retry by the same game');
    for (const same of ['asha', ' ASHA ', 'A.sha']) {
      const r = await claim(same, 'g2');
      assert.equal(r.status, 409, same);
      assert.equal((await r.json()).name, 'Asha');
    }
    assert.equal((await claim('Asha K', 'g2')).status, 201, 'a different name is fine');
    assert.equal((await claim('प्रिया', 'g3')).status, 201, 'names in Indian scripts work');
    for (const bad of ['', '   ', 'x'.repeat(25), 'Asha2', '<b>', '=1+1']) {
      assert.equal((await claim(bad, 'g9')).status, 400, JSON.stringify(bad));
    }
  });

  test('scores: saved once per name, and only by the game that claimed the name', async () => {
    assert.equal((await post('/api/scores', score())).status, 201);
    assert.equal((await post('/api/scores', score())).status, 200, 'a retry is not a second score');
    assert.equal((await post('/api/scores', score({ game_id: 'g-other', player_id: 'p-other', score: 10 }))).status, 409);
    // A score whose claim never arrived (offline laptop) claims the name itself.
    assert.equal((await post('/api/scores', score({ name: 'Ravi', player_id: 'p4', game_id: 'g4', score: 7, ms: 50000 }))).status, 201);
    assert.equal((await post('/api/players', { name: 'ravi', player_id: 'p5', game_id: 'g5' })).status, 409);
    assert.equal((await post('/api/scores', score({ name: 'Meera', player_id: 'p6', game_id: 'g6', score: 4, ms: 30000 }))).status, 201);
    assert.equal((await post('/api/scores', score({ name: 'Zed', player_id: 'p7', game_id: 'g7', score: 11 }))).status, 400, 'score above total');
  });

  test('leaderboard: highest score first, faster time breaks a tie', async () => {
    const b = await (await fetch(url('/api/leaderboard?me=meera'))).json();
    assert.equal(b.players, 3);
    assert.deepEqual(b.top.map((r) => [r.rank, r.name, r.score, r.ms]), [[1, 'Ravi', 7, 50000], [2, 'Asha', 7, 61000], [3, 'Meera', 4, 30000]]);
    assert.equal(b.high.name, 'Ravi');
    assert.equal(b.me.rank, 3);
    assert.equal(b.top[0].player_id, undefined, 'no ids in the public board');
    const one = await (await fetch(url('/api/leaderboard?limit=1'))).json();
    assert.equal(one.top.length, 1);
    assert.equal(typeof one.epoch, 'string');
  });

  test('CSVs need the admin token', async () => {
    for (const p of ['/api/results.csv', '/api/scores.csv']) {
      assert.equal((await fetch(url(p))).status, 401);
      assert.equal((await fetch(url(p + '?token=wrong'))).status, 401);
    }
    const answers = (await (await fetch(url('/api/results.csv?token=' + TOKEN))).text()).trim().split('\n');
    assert.equal(answers.length, 4);
    const head = answers[0].split(',');
    assert.ok(head.includes('player_name'));
    const rows = answers.slice(1).map((l) => Object.fromEntries(l.split(',').map((v, i) => [head[i], v])));
    assert.equal(rows.find((r) => r.answer_id === 'g1:c1').correct, 'false'); // TTS judged human
    assert.equal(rows.find((r) => r.answer_id === 'g1:c3').correct, 'true');  // TTS judged AI
    const scores = (await (await fetch(url('/api/scores.csv?token=' + TOKEN))).text()).trim().split('\n');
    assert.match(scores[0], /^rank,name,score,total,time,ms/);
    assert.match(scores[1], /^1,Ravi,7,10,0:50\.00,50000,/);
  });

  test('quitting gives the name back, but only to the game that claimed it, and never after a score', async () => {
    const claim = (game) => post('/api/players', { name: 'Quitter', player_id: 'p-' + game, game_id: game });
    const release = (name, game) => post('/api/release', { name, player_id: 'p-' + game, game_id: game });
    assert.equal((await claim('gq1')).status, 201);
    assert.equal((await claim('gq2')).status, 409);
    assert.equal((await release('Quitter', 'gq2')).status, 403, 'someone else cannot release it');
    assert.equal((await (await release('quitter', 'gq1')).json()).released, true);
    assert.equal((await claim('gq2')).status, 201, 'free to play again');
    assert.equal((await release('Asha', '1')).status, 403);
    assert.equal((await post('/api/release', { name: 'Asha', player_id: 'p-g1', game_id: 'g1' })).status, 409, 'not once there is a score');
    assert.equal((await (await release('Nobody', 'gq9')).json()).released, false);
    assert.equal((await post('/api/release', { name: 'Quitter' })).status, 400);
  });

  test('Google sign-in: first name on the board, one game per Google account', async () => {
    const real = google.verify;
    google.verify = async (t) => ({
      'tok-anita': { sub: '111', given_name: 'Anita', family_name: 'Rao' },
      'tok-asha': { sub: '222', given_name: 'Asha', family_name: 'Menon' },
      'tok-odd': { sub: '333', given_name: 'Zoë 2', family_name: '' },
    }[t] || null);
    try {
      const signIn = (tok, game) => post('/api/players', { google_credential: tok, player_id: 'p-' + game, game_id: game });
      let r = await signIn('tok-anita', 'gg1');
      assert.equal(r.status, 201);
      assert.equal((await r.json()).name, 'Anita');
      assert.equal((await signIn('tok-anita', 'gg1')).status, 200, 'a retry by the same game');
      r = await signIn('tok-anita', 'gg2');
      assert.equal(r.status, 409);
      assert.deepEqual(await r.json(), { ok: false, error: 'google_used', name: 'Anita' });
      r = await signIn('tok-asha', 'gg3');
      assert.equal((await r.json()).name, 'Asha M', 'Asha is taken, so an initial is added');
      assert.equal((await (await signIn('tok-odd', 'gg4')).json()).name, 'Zoë', 'odd characters dropped');
      assert.equal((await signIn('tok-forged', 'gg5')).status, 401);
      assert.equal((await post('/api/players', { name: 'anita', player_id: 'x', game_id: 'x' })).status, 409, 'the typed name is taken too');
      // Quitting frees the Google account as well as the name.
      assert.equal((await (await post('/api/release', { name: 'Anita', player_id: 'p-gg1', game_id: 'gg1' })).json()).released, true);
      assert.equal((await signIn('tok-anita', 'gg6')).status, 201);
    } finally {
      google.verify = real;
    }
  });

  test('deal: each call gets the next places in the shared deck, never the same ones', async () => {
    const deal = (body) => post('/api/deal', body);
    const results = await Promise.all(Array.from({ length: 8 }, () => deal({ version: 'm1', count: 10 }).then((r) => r.json())));
    const starts = results.map((r) => r.start).sort((a, b) => a - b);
    assert.deepEqual(starts, [0, 10, 20, 30, 40, 50, 60, 70], 'games starting together get different places');
    assert.equal(new Set(results.map((r) => r.seed)).size, 1, 'one seed for everyone');
    assert.match(results[0].seed, /^[0-9a-f]{16}$/);
    assert.equal((await (await deal({ version: 'm2', count: 10 })).json()).start, 0, 'a new clip set starts its own count');
    assert.equal((await (await deal({ version: 'm1', count: 4 })).json()).start, 80);
    for (const bad of [{}, { version: 'm1' }, { version: 'm1', count: 0 }, { version: 'a b', count: 10 }, { version: 'm1', count: 10.5 }]) {
      assert.equal((await deal(bad)).status, 400, JSON.stringify(bad));
    }
  });

  test('deal by language: each language has its own count, and nothing is handed out twice', async () => {
    const deal = (body) => post('/api/deal', body);
    const results = await Promise.all(Array.from({ length: 6 }, () => deal({ version: 'ml1', takes: { en: 4, hi: 3, ta: 3 } }).then((r) => r.json())));
    for (const lang of ['en', 'hi', 'ta']) {
      const per = lang === 'en' ? 4 : 3;
      const starts = results.map((r) => r.starts[lang]).sort((a, b) => a - b);
      assert.deepEqual(starts, [0, 1, 2, 3, 4, 5].map((i) => i * per), lang + ': games starting together get different places');
    }
    assert.equal(new Set(results.map((r) => r.seed)).size, 1, 'one seed for everyone');
    assert.deepEqual(results[0].takes, { en: 4, hi: 3, ta: 3 });
    const next = await (await deal({ version: 'ml1', takes: { hi: 2, bn: 5 } })).json();
    assert.deepEqual(next.starts, { hi: 18, bn: 0 }, 'a language that has not been dealt yet starts at 0');
    assert.equal((await (await deal({ version: 'ml2', takes: { hi: 2 } })).json()).starts.hi, 0, 'a new clip set starts its own count');
    assert.equal((await (await deal({ version: 'ml1', count: 10 })).json()).start, 0, 'the one-deck count is separate');
    const bad = [{ version: 'ml1', takes: {} }, { version: 'ml1', takes: [] }, { version: 'ml1', takes: { EN: 3 } }, { version: 'ml1', takes: { en: 0 } },
      { version: 'ml1', takes: { en: 51 } }, { version: 'ml1', takes: { en: 1.5 } }, { version: 'ml1', takes: { english: 3 } }, { version: 'ml1', takes: 'en' },
      { version: 'ml1', takes: Object.fromEntries(Array.from({ length: 31 }, (_, i) => ['a' + String.fromCharCode(97 + (i % 26)) + String.fromCharCode(97 + Math.floor(i / 26)), 1])) }];
    for (const b of bad) assert.equal((await deal(b)).status, 400, JSON.stringify(b).slice(0, 80));
  });

  test('admin: release lets a name play again; reset erases everything and changes the epoch', async () => {
    assert.equal((await post('/api/admin', { action: 'reset', confirm: 'RESET' })).status, 401);
    assert.equal((await post('/api/admin', { action: 'reset', confirm: 'RESET' }, { Authorization: 'Bearer nope' })).status, 401);

    const rel = await (await admin({ action: 'release', name: 'MEERA' })).json();
    assert.deepEqual([rel.had_claim, rel.had_score], [true, true]);
    assert.equal((await post('/api/players', { name: 'Meera', player_id: 'p8', game_id: 'g8' })).status, 201);
    assert.equal((await (await fetch(url('/api/leaderboard'))).json()).players, 2);

    const before = (await (await fetch(url('/api/leaderboard'))).json()).epoch;
    assert.equal((await admin({ action: 'reset' })).status, 400, 'reset needs the confirm word');
    const r = await (await admin({ action: 'reset', confirm: 'RESET' })).json();
    assert.equal(r.reset, true);
    const b = await (await fetch(url('/api/leaderboard'))).json();
    assert.equal(b.players, 0);
    assert.notEqual(b.epoch, before);
    assert.equal((await (await fetch(url('/api/scoreboard'))).json()).all_games.answers, 0);
    assert.equal((await post('/api/players', { name: 'Asha', player_id: 'p9', game_id: 'g9' })).status, 201);
    const d = await (await post('/api/deal', { version: 'm1', count: 10 })).json();
    assert.equal(d.start, 0, 'reset starts a new deck');
  });
}
