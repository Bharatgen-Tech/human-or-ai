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
};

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
// 409 when anyone else has played under that name.
async function postPlayer(store, body) {
  if (body && body.google_credential) return postGooglePlayer(store, body);
  const n = core.cleanName(body && body.name);
  if (!n) return ok(400, { ok: false, error: 'invalid_name' });
  const playerId = core.str(body.player_id, 64);
  const gameId = core.str(body.game_id, 64);
  if (!playerId || !gameId) return ok(400, { ok: false, error: 'missing_ids' });
  const rec = { name: n.name, name_key: n.key, player_id: playerId, game_id: gameId, claimed_at: new Date().toISOString() };
  const [claimed] = await store.hsetnx(KEYS.players, [[n.key, JSON.stringify(rec)]]);
  if (claimed) return ok(201, { ok: true, name: n.name });
  const prev = parseAll([await store.hget(KEYS.players, n.key)])[0];
  if (prev && prev.game_id === gameId) return ok(200, { ok: true, name: prev.name });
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
async function postScore(store, body) {
  const rec = core.cleanScore(body);
  if (!rec) return ok(400, { ok: false, error: 'invalid_score' });
  // The name must belong to this game. If the claim never arrived (the laptop was offline), make it now.
  const claim = await postPlayer(store, { name: rec.name, player_id: rec.player_id, game_id: rec.game_id });
  if (claim.status === 409) return claim;
  const [saved] = await store.hsetnx(KEYS.scores, [[rec.name_key, JSON.stringify(rec)]]);
  return ok(saved ? 201 : 200, { ok: true, saved: !!saved });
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

// GET /api/leaderboard?limit=10&me=<name>
async function getLeaderboard(store, query) {
  const limit = Math.min(50, Math.max(1, parseInt(query.get('limit'), 10) || 10));
  const me = core.cleanName(query.get('me') || '');
  const [values, epoch] = await Promise.all([store.hvals(KEYS.scores), store.get(KEYS.epoch)]);
  const board = core.leaderboard(parseAll(values), { limit, me: me && me.key });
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
async function getResults(store, query, adminToken) {
  if (!core.tokenOk(query.get('token'), adminToken)) return ok(401, 'Admin token required');
  const scores = query.get('table') === 'scores';
  const csv = scores
    ? core.scoresCsv(parseAll(await store.hvals(KEYS.scores)))
    : core.toCsv(await allAnswers(store));
  return ok(200, csv, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${scores ? 'scores' : 'results'}.csv"`,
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
    return ok(200, { ok: true, released: n.name, had_claim: claims > 0, had_score: scores > 0 });
  }
  if (action === 'reset') {
    if (body.confirm !== 'RESET') return ok(400, { ok: false, error: 'send "confirm": "RESET" to erase everything' });
    await store.del(KEYS.answers, KEYS.players, KEYS.scores, KEYS.deal, KEYS.google);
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
