// The game's API, written once over a small key-value store interface, so the Vercel functions
// (api/*.js, Upstash Redis) and the reference server (server/server.js, a local file) behave the same.
//
// Store interface (all async):
//   hsetnx(hash, [[field, value], ...]) -> [true if written, ...]
//   hget(hash, field) -> string | null      hvals(hash) -> [string]
//   hdel(hash, field) -> number             hincrby(hash, field, n) -> number (the new value)
//   get(key) / set(key, value)              del(key, ...)
//
// Handlers return { status, body, headers? }.
'use strict';

const crypto = require('node:crypto');
const core = require('./core.js');
const google = require('./google.js');

const KEYS = {
  answers: 'hoa:answers', // answer_id -> answer
  players: 'hoa:players', // name key -> who claimed the name (one game per name)
  scores: 'hoa:scores',   // name key -> final score
  epoch: 'hoa:epoch',     // changes on reset, so booth laptops forget their local copies
  deal: 'hoa:deal',       // the deck of voices: its seed, and how far each clip set has been dealt
  google: 'hoa:google',   // Google account (hashed) -> name key, so one Google account plays once
  games: 'hoa:games',     // game id -> every finished game, with its attempt number
  attempts: 'hoa:attempts', // account:name key (or name key when signed out) -> finished games so far;
                            // also "g:<game id>" -> 1, so a game is counted once even when sent twice at once
};

// The signed-in account (Appwrite sign-in, Google or email code), kept only as a hash. null when signed out.
function accountKey(user) {
  const id = user && (user.$id || user.id);
  return id ? crypto.createHash('sha256').update('account:' + id).digest('hex').slice(0, 32) : null;
}

const ok = (status, body, headers) => ({ status, body, headers });
const noStore = { 'Cache-Control': 'no-store' };

function parseAll(values) {
  const rows = [];
  for (const v of values || []) {
    try { rows.push(JSON.parse(v)); } catch { /* skip */ }
  }
  return rows;
}

async function allAnswers(store) {
  return parseAll(await store.hvals(KEYS.answers))
    .sort((a, b) => String(a.received_at).localeCompare(String(b.received_at)));
}

// POST /api/answers  { answers: [...] }
async function postAnswers(store, body) {
  const list = Array.isArray(body && body.answers) ? body.answers.slice(0, core.MAX_BATCH) : [];
  const clean = [];
  const rejected = [];
  for (const a of list) {
    const c = core.cleanAnswer(a);
    if (c) clean.push(c); else rejected.push(a && a.answer_id != null ? a.answer_id : null);
  }
  const written = clean.length ? await store.hsetnx(KEYS.answers, clean.map((c) => [c.answer_id, JSON.stringify(c)])) : [];
  const saved = written.filter(Boolean).length;
  // Every valid id is acknowledged (new or duplicate), so the game can drop it from its queue.
  return ok(200, { saved, duplicates: clean.length - saved, accepted: clean.map((c) => c.answer_id), rejected });
}

// POST /api/players  { name, player_id, game_id }
// Claims a first name for one game. 201 when claimed, 200 when this same game claimed it already,
// 409 when anyone else has played under that name. A signed-in player can play again under a name their
// own account claimed before: each finished game is one more attempt (see postScore).
async function postPlayer(store, body, user) {
  if (body && body.google_credential) return postGooglePlayer(store, body);
  const n = core.cleanName(body && body.name);
  if (!n) return ok(400, { ok: false, error: 'invalid_name' });
  const playerId = core.str(body.player_id, 64);
  const gameId = core.str(body.game_id, 64);
  if (!playerId || !gameId) return ok(400, { ok: false, error: 'missing_ids' });
  const account = accountKey(user);
  const rec = { name: n.name, name_key: n.key, player_id: playerId, game_id: gameId, claimed_at: new Date().toISOString() };
  if (account) rec.account = account;
  const [claimed] = await store.hsetnx(KEYS.players, [[n.key, JSON.stringify(rec)]]);
  if (claimed) return ok(201, { ok: true, name: n.name });
  const prev = parseAll([await store.hget(KEYS.players, n.key)])[0];
  if (prev && prev.game_id === gameId) return ok(200, { ok: true, name: prev.name });
  // Same signed-in account, new game: the name stays theirs (the claim isn't moved, so nobody can
  // slip in between), and this game may play under it.
  if (prev && account && prev.account === account) return ok(200, { ok: true, name: prev.name, again: true });
  return ok(409, { ok: false, error: 'name_taken', name: prev ? prev.name : n.name });
}

// POST /api/players  { google_credential, player_id, game_id }
// Signs in with Google instead of typing a name. The name on the board is the first name, or the first
// name and an initial if that name is taken. 409 if this Google account has played already.
async function postGooglePlayer(store, body) {
  const playerId = core.str(body.player_id, 64);
  const gameId = core.str(body.game_id, 64);
  if (!playerId || !gameId) return ok(400, { ok: false, error: 'missing_ids' });
  let who = null;
  try { who = await google.verify(body.google_credential); } catch { who = null; }
  if (!who || !who.sub) return ok(401, { ok: false, error: 'google_failed' });

  // The account id is kept only as a hash; no email address is stored.
  const gkey = crypto.createHash('sha256').update('google:' + who.sub).digest('hex').slice(0, 32);
  const prevKey = await store.hget(KEYS.google, gkey);
  if (prevKey) {
    const prev = parseAll([await store.hget(KEYS.players, prevKey)])[0];
    if (prev && prev.game_id === gameId) return ok(200, { ok: true, name: prev.name });
    return ok(409, { ok: false, error: 'google_used', name: prev ? prev.name : '' });
  }

  const tidy = (s) => String(s || '').normalize('NFC').replace(/[^\p{L}\p{M} .'’-]/gu, ' ').replace(/\s+/g, ' ').trim();
  const given = tidy(who.given_name) || tidy(who.name).split(' ')[0];
  const family = tidy(who.family_name);
  const names = [given, family && `${given} ${family[0]}`, family && `${given} ${family}`].filter(Boolean);
  for (const candidate of names) {
    const n = core.cleanName(candidate);
    if (!n) continue;
    const rec = { name: n.name, name_key: n.key, player_id: playerId, game_id: gameId, google: gkey, claimed_at: new Date().toISOString() };
    const [claimed] = await store.hsetnx(KEYS.players, [[n.key, JSON.stringify(rec)]]);
    if (!claimed) continue;
    const [linked] = await store.hsetnx(KEYS.google, [[gkey, n.key]]);
    if (!linked) { // the same account signed in twice at once
      await store.hdel(KEYS.players, n.key);
      return ok(409, { ok: false, error: 'google_used', name: '' });
    }
    return ok(201, { ok: true, name: n.name });
  }
  return ok(409, { ok: false, error: 'name_taken', name: given });
}

// Removes a claim and, if it came from Google, its link to the account.
async function dropClaim(store, nameKey) {
  const claim = parseAll([await store.hget(KEYS.players, nameKey)])[0];
  const n = await store.hdel(KEYS.players, nameKey);
  if (claim && claim.google) await store.hdel(KEYS.google, claim.google);
  return n;
}

// POST /api/release  { name, player_id, game_id }
// A player who quits before the end gets their name back, so they can play again later.
// Only the game that claimed the name can release it, and only while it has no score.
async function postRelease(store, body) {
  const n = core.cleanName(body && body.name);
  const playerId = core.str(body && body.player_id, 64);
  const gameId = core.str(body && body.game_id, 64);
  if (!n || !playerId || !gameId) return ok(400, { ok: false, error: 'send name, player_id and game_id' });
  const claim = parseAll([await store.hget(KEYS.players, n.key)])[0];
  if (!claim) return ok(200, { ok: true, released: false });
  if (claim.game_id !== gameId || claim.player_id !== playerId) return ok(403, { ok: false, error: 'not_your_game' });
  if (await store.hget(KEYS.scores, n.key)) return ok(409, { ok: false, error: 'already_scored' });
  await dropClaim(store, n.key);
  return ok(200, { ok: true, released: true });
}

// POST /api/scores  { name, player_id, game_id, score, total, ms, ... }
// Every finished game is kept in hoa:games with its attempt number: the player's 1st, 2nd, 3rd finished game
// under that name (per signed-in account and name, else per name; a game quit halfway never gets here, so it
// doesn't count). hoa:scores keeps each name's first game, as before; the leaderboard and scores.csv take each
// name's best game from both (core.bestPerName), so no row is ever deleted and rewritten.
async function postScore(store, body, user) {
  const rec = core.cleanScore(body);
  if (!rec) return ok(400, { ok: false, error: 'invalid_score' });
  // The name must belong to this game. If the claim never arrived (the laptop was offline), make it now.
  const claim = await postPlayer(store, { name: rec.name, player_id: rec.player_id, game_id: rec.game_id }, user);
  if (claim.status === 409) return claim;
  const seen = parseAll([await store.hget(KEYS.games, rec.game_id)])[0];
  if (seen) return ok(200, { ok: true, saved: false, attempt: seen.attempt }); // a retry of a game already saved

  // Only one copy of a game gets to count, even when the same score arrives twice at the same moment.
  const [mine] = await store.hsetnx(KEYS.attempts, [['g:' + rec.game_id, '1']]);
  if (!mine) {
    const won = parseAll([await store.hget(KEYS.games, rec.game_id)])[0];
    return ok(200, { ok: true, saved: false, attempt: won ? won.attempt : null });
  }
  const account = accountKey(user);
  if (account) rec.account = account;
  rec.attempt = await store.hincrby(KEYS.attempts, account ? account + ':' + rec.name_key : rec.name_key, 1);
  await store.hsetnx(KEYS.games, [[rec.game_id, JSON.stringify(rec)]]);
  await store.hsetnx(KEYS.scores, [[rec.name_key, JSON.stringify(rec)]]);
  return ok(201, { ok: true, saved: true, attempt: rec.attempt });
}

// POST /api/deal  { version, count }  or  { version, takes: { en: 4, hi: 3, ... } }
// Hands out the next places in the shared deck of voices for this clip set (version), and the deck's seed.
// public/deck.js turns those into clips. Positions are never handed out twice, so games started at the same
// moment on different laptops get different voices.
//   { version, count }  one deck for the whole clip set: answers { seed, start, count }.
//   { version, takes }  one deck per language, for games that span languages: `takes` says how many voices the game
//                       takes from each language; answers { seed, starts: { en: 12, hi: 3, ... }, takes }.
async function postDeal(store, body) {
  const version = typeof (body && body.version) === 'string' && /^[\w-]{1,40}$/.test(body.version) ? body.version : null;
  if (!version) return ok(400, { ok: false, error: 'send version and count' });

  if (body.takes !== undefined) {
    const takes = {};
    const entries = body.takes && typeof body.takes === 'object' && !Array.isArray(body.takes) ? Object.entries(body.takes) : [];
    if (!entries.length || entries.length > core.MAX_LANGS) return ok(400, { ok: false, error: 'send takes: { language: count }' });
    for (const [code, n] of entries) {
      if (!core.LANG_RE.test(code) || core.int(n, 1, 50) === null) return ok(400, { ok: false, error: 'send takes: { language: count }' });
      takes[code] = n;
    }
    await store.hsetnx(KEYS.deal, [['seed', crypto.randomBytes(8).toString('hex')]]);
    const codes = Object.keys(takes);
    const ends = [];
    for (const code of codes) ends.push(await store.hincrby(KEYS.deal, 'pos:' + version + ':' + code, takes[code]));
    const seed = await store.hget(KEYS.deal, 'seed');
    const starts = {};
    codes.forEach((code, i) => { starts[code] = ends[i] - takes[code]; });
    return ok(200, { ok: true, seed, starts, takes }, noStore);
  }

  const count = core.int(body && body.count, 1, 50);
  if (count === null) return ok(400, { ok: false, error: 'send version and count' });
  await store.hsetnx(KEYS.deal, [['seed', crypto.randomBytes(8).toString('hex')]]);
  const [end, seed] = [await store.hincrby(KEYS.deal, 'pos:' + version, count), await store.hget(KEYS.deal, 'seed')];
  return ok(200, { ok: true, seed, start: end - count, count }, noStore);
}

// GET /api/leaderboard?limit=10&me=<name>&lang=<code>  (lang: one language's board; leave out for all)
async function getLeaderboard(store, query) {
  const limit = Math.min(50, Math.max(1, parseInt(query.get('limit'), 10) || 10));
  const me = core.cleanName(query.get('me') || '');
  const [values, games, epoch] = await Promise.all([store.hvals(KEYS.scores), store.hvals(KEYS.games), store.get(KEYS.epoch)]);
  const lang = /^([a-z]{2,3})$/.test(query.get('lang') || '') ? query.get('lang') : null; // one language, or all
  const board = core.leaderboard(core.bestPerName(parseAll(values), parseAll(games)), { limit, me: me && me.key, lang });
  return ok(200, { epoch: epoch || '0', ...board }, noStore);
}

// GET /api/health: 200 when the server can reach its storage (for load balancer health checks).
async function getHealth(store, kind) {
  await store.get(KEYS.epoch);
  return ok(200, { ok: true, storage: kind }, noStore);
}

// GET /api/scoreboard: aggregate totals per source, safe to show publicly.
async function getScoreboard(store) {
  const rows = await allAnswers(store);
  return ok(200, { first_games: core.scoreboard(rows, true), all_games: core.scoreboard(rows, false) }, noStore);
}

// GET /api/results.csv?token=...   every answer
// GET /api/scores.csv?token=...    (= results?table=scores) one row per player, best first
// GET /api/games.csv?token=...     (= results?table=games) every finished game, with its attempt number
async function getResults(store, query, adminToken) {
  if (!core.tokenOk(query.get('token'), adminToken)) return ok(401, 'Admin token required');
  const table = ['scores', 'games'].includes(query.get('table')) ? query.get('table') : 'results';
  const csv = table === 'scores'
    ? core.scoresCsv(core.bestPerName(parseAll(await store.hvals(KEYS.scores)), parseAll(await store.hvals(KEYS.games))))
    : table === 'games' ? core.gamesCsv(parseAll(await store.hvals(KEYS.games)))
      : core.toCsv(await allAnswers(store));
  return ok(200, csv, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${table}.csv"`,
    ...noStore,
  });
}

// POST /api/admin  (Authorization: Bearer <ADMIN_TOKEN>)
//   { "action": "release", "name": "Priya" }  lets that name play again (removes its claim and score)
//   { "action": "reset", "confirm": "RESET" }  erases every answer, name and score, e.g. after testing
async function postAdmin(store, body, token, adminToken) {
  if (!core.tokenOk(token, adminToken)) return ok(401, { ok: false, error: 'admin token required' });
  const action = body && body.action;
  if (action === 'release') {
    const n = core.cleanName(body.name);
    if (!n) return ok(400, { ok: false, error: 'invalid_name' });
    const [claims, scores] = await Promise.all([dropClaim(store, n.key), store.hdel(KEYS.scores, n.key)]);
    // Its games leave the board too, and a signed-out player under this name starts again at attempt 1.
    const games = parseAll(await store.hvals(KEYS.games)).filter((g) => g.name_key === n.key);
    for (const g of games) await store.hdel(KEYS.games, g.game_id);
    await store.hdel(KEYS.attempts, n.key);
    return ok(200, { ok: true, released: n.name, had_claim: claims > 0, had_score: scores > 0 || games.length > 0 });
  }
  if (action === 'reset') {
    if (body.confirm !== 'RESET') return ok(400, { ok: false, error: 'send "confirm": "RESET" to erase everything' });
    await store.del(KEYS.answers, KEYS.players, KEYS.scores, KEYS.deal, KEYS.google, KEYS.games, KEYS.attempts);
    const epoch = crypto.randomBytes(6).toString('hex');
    await store.set(KEYS.epoch, epoch);
    return ok(200, { ok: true, reset: true, epoch });
  }
  return ok(400, { ok: false, error: 'unknown action' });
}

function bearer(headers) {
  const h = headers && (headers.authorization || headers.Authorization);
  const m = typeof h === 'string' && h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

module.exports = {
  KEYS, postAnswers, postPlayer, postRelease, postDeal, getHealth, postScore, getLeaderboard, getScoreboard, getResults, postAdmin, bearer, allAnswers,
};
