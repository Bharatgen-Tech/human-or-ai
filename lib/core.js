// Shared logic: validation, CSV export, the leaderboard and the per-source scoreboard.
// Used by lib/api.js, which both server/server.js (any Node host) and api/*.js (Vercel) call.
'use strict';

const crypto = require('node:crypto');

const SOURCES = new Set(['human', 'tts']);
const GUESSES = new Set(['human', 'ai']);
const MAX_BODY = 64 * 1024;
const MAX_BATCH = 50;
const NAME_MAX = 24;
const MAX_LANGS = 30;
const LANG_RE = /^[a-z]{2,3}$/; // language codes, e.g. en, hi, mai

// Order of columns in results.csv (every answer).
const CSV_FIELDS = [
  'answer_id', 'player_id', 'player_name', 'game_id', 'first_game', 'position', 'clip_id', 'source',
  'guess', 'correct', 'heard_full', 'ms_to_answer', 'clock_ms', 'replays', 'answered_at', 'received_at', 'ref', 'device', 'lang',
];

// Order of columns in scores.csv (one row per player, best first).
const SCORE_FIELDS = [
  'rank', 'name', 'score', 'total', 'time', 'ms', 'attempts', 'player_id', 'game_id', 'finished_at', 'received_at', 'ref', 'device', 'languages', 'language',
];

const GAME_FIELDS = [
  'name', 'attempt', 'score', 'total', 'time', 'ms', 'player_id', 'game_id', 'finished_at', 'received_at', 'ref', 'device', 'languages',
];

function str(v, max) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s.length > 0 && s.length <= max ? s : null;
}

function int(v, min, max) {
  return Number.isInteger(v) && v >= min && v <= max ? v : null;
}

// A first name as shown on the leaderboard, plus the key used to stop a name playing twice.
// Letters in any script, spaces, dots, apostrophes and hyphens; up to 24 characters.
// The key ignores case, spaces and punctuation, so "Priya", "priya " and "PRIYA" are one name.
// public/app.js has a copy of this function: keep the two the same.
const NAME_RE = /^[\p{L}\p{M}][\p{L}\p{M} .'’-]*$/u;
function cleanName(raw) {
  if (typeof raw !== 'string') return null;
  let name = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!name || name.length > NAME_MAX || !NAME_RE.test(name)) return null;
  if (name === name.toLowerCase()) name = name.replace(/(^|[\s-])(\p{Ll})/gu, (m, a, b) => a + b.toUpperCase());
  const key = name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
  return key ? { name, key } : null;
}

// Returns a clean answer record, or null if the input is not a valid answer.
function cleanAnswer(a) {
  if (!a || typeof a !== 'object') return null;
  const rec = {
    answer_id: str(a.answer_id, 120),
    player_id: str(a.player_id, 64),
    player_name: (cleanName(a.player_name) || {}).name || '',
    game_id: str(a.game_id, 64),
    first_game: a.first_game !== false,
    position: int(a.position, 1, 50),
    clip_id: str(a.clip_id, 64),
    source: SOURCES.has(a.source) ? a.source : null,
    guess: GUESSES.has(a.guess) ? a.guess : null,
    heard_full: a.heard_full !== false,
    ms_to_answer: int(a.ms_to_answer, 0, 3600000),
    clock_ms: int(a.clock_ms, 0, 3600000),
    replays: int(a.replays, 0, 1000),
    answered_at: str(a.answered_at, 40),
    received_at: new Date().toISOString(),
    ref: str(a.ref, 40) || '',
    device: str(a.device, 20) || '',
    lang: typeof a.lang === 'string' && LANG_RE.test(a.lang) ? a.lang : 'en', // the clip's language
  };
  for (const k of ['answer_id', 'player_id', 'game_id', 'position', 'clip_id', 'source', 'guess']) {
    if (rec[k] === null) return null;
  }
  if (rec.ms_to_answer === null) rec.ms_to_answer = '';
  if (rec.clock_ms === null) rec.clock_ms = '';
  if (rec.replays === null) rec.replays = 0;
  if (rec.answered_at === null) rec.answered_at = '';
  rec.correct = (rec.source === 'tts') === (rec.guess === 'ai');
  return rec;
}

// The languages a player chose, as a space-separated list of codes ("en hi ta"); '' if none were sent.
function cleanLangs(v) {
  const list = Array.isArray(v) ? v : [];
  return Array.from(new Set(list.filter((c) => typeof c === 'string' && LANG_RE.test(c)))).slice(0, MAX_LANGS).join(' ');
}

// Returns a clean final-score record, or null.
function cleanScore(s) {
  if (!s || typeof s !== 'object') return null;
  const n = cleanName(s.name);
  if (!n) return null;
  const rec = {
    name: n.name,
    name_key: n.key,
    player_id: str(s.player_id, 64),
    game_id: str(s.game_id, 64),
    score: int(s.score, 0, 50),
    total: int(s.total, 1, 50),
    ms: int(s.ms, 0, 6 * 3600000),
    finished_at: str(s.finished_at, 40) || '',
    received_at: new Date().toISOString(),
    ref: str(s.ref, 40) || '',
    device: str(s.device, 20) || '',
    languages: cleanLangs(s.languages), // the languages this player chose, e.g. "en hi ta"
  };
  for (const k of ['player_id', 'game_id', 'score', 'total', 'ms']) if (rec[k] === null) return null;
  return rec.score <= rec.total ? rec : null;
}

// Best first: highest score, then fastest time, then whoever finished first.
function rankScores(rows) {
  return rows.slice().sort((a, b) => (b.score - a.score) || (a.ms - b.ms)
    || String(a.received_at).localeCompare(String(b.received_at)));
}

// m:ss.cc (minutes, seconds, hundredths). public/app.js has the same function.
function formatTime(ms) {
  const cs = Math.floor(Math.max(0, ms) / 10);
  const m = Math.floor(cs / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${m}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
}

// What the game shows: the top of the board (names, scores and times only) and, if asked, one player's place.
// The language a game was played in: its one language code. Older English-only games sent none ('en');
// older games that mixed several languages are 'mix'.
function gameLang(r) {
  const list = String((r && r.languages) || '').split(' ').filter(Boolean);
  if (!list.length) return 'en';
  return list.length === 1 ? list[0] : 'mix';
}

// `lang` limits the board to one language (a code, or 'mix'); without it every language is ranked together.
// `langs` lists the languages that have scores, with how many rows each, so the page offers only those.
function leaderboard(rows, { limit = 10, me = null, lang = null } = {}) {
  const counts = new Map();
  for (const r of rows) counts.set(gameLang(r), (counts.get(gameLang(r)) || 0) + 1);
  const langs = [...counts].map(([code, players]) => ({ code, players })).sort((a, b) => b.players - a.players || a.code.localeCompare(b.code));
  const ranked = rankScores(lang ? rows.filter((r) => gameLang(r) === lang) : rows);
  const entry = (r, i) => ({ rank: i + 1, name: r.name, score: r.score, total: r.total, ms: r.ms, attempts: r.attempts || 1, lang: gameLang(r) });
  const top = ranked.slice(0, limit).map(entry);
  let mine = null;
  if (me) {
    const i = ranked.findIndex((r) => r.name_key === me);
    if (i >= 0) mine = entry(ranked[i], i);
  }
  // players: people on this board. On the all-languages board one person can have a row per language.
  const players = lang ? ranked.length : new Set(ranked.map((r) => r.name_key)).size;
  return { players, lang: lang || null, langs, top, high: top[0] || null, me: mine };
}

function csvCell(v) {
  const s = String(v ?? '');
  // Quote when needed; prefix formula-like values so spreadsheets don't execute them.
  const safe = /^[=+\-@]/.test(s) ? "'" + s : s;
  return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

function toCsv(rows, fields = CSV_FIELDS) {
  const lines = [fields.join(',')];
  for (const r of rows) lines.push(fields.map((f) => csvCell(r[f])).join(','));
  return lines.join('\n') + '\n';
}

function scoresCsv(rows) {
  return toCsv(rankScores(rows).map((r, i) => ({ ...r, rank: i + 1, time: formatTime(r.ms), attempts: r.attempts || 1, language: gameLang(r) })), SCORE_FIELDS);
}

// Each name's best game in each language (higher score, then faster), from the first-game rows in hoa:scores and
// every game in hoa:games, with how many games that name has finished in that language. A first game sits in both
// tables, so games are counted by game_id; a row without one counts as one game.
function bestPerName(scoreRows, gameRows) {
  const best = new Map();
  const games = new Map();
  for (const r of [...scoreRows, ...gameRows]) {
    if (!r || !r.name_key) continue;
    const key = r.name_key + '|' + gameLang(r);
    if (!games.has(key)) games.set(key, new Set());
    games.get(key).add(r.game_id || 'row:' + games.get(key).size);
    const prev = best.get(key);
    if (!prev || r.score > prev.score || (r.score === prev.score && r.ms < prev.ms)) best.set(key, r);
  }
  return [...best].map(([key, r]) => ({ ...r, attempts: games.get(key).size }));
}

// Every finished game, oldest first, each with the player's attempt number.
function gamesCsv(rows) {
  const sorted = rows.slice().sort((a, b) => String(a.received_at).localeCompare(String(b.received_at)));
  return toCsv(sorted.map((r) => ({ ...r, time: formatTime(r.ms), attempt: r.attempt || 1 })), GAME_FIELDS);
}

// Per-source totals. "judged_human_pct" is the share of answers that said "human".
function scoreboard(rows, firstGamesOnly) {
  const out = {};
  const players = new Set();
  const games = new Set();
  for (const r of rows) {
    if (firstGamesOnly && !r.first_game) continue;
    players.add(r.player_id);
    games.add(r.game_id);
    const s = (out[r.source] ||= { heard: 0, judged_human: 0 });
    s.heard += 1;
    if (r.guess === 'human') s.judged_human += 1;
  }
  for (const s of Object.values(out)) {
    s.judged_human_pct = s.heard ? Math.round((1000 * s.judged_human) / s.heard) / 10 : null;
  }
  return { players: players.size, games: games.size, answers: [...Object.values(out)].reduce((n, s) => n + s.heard, 0), sources: out };
}

function tokenOk(given, expected) {
  if (!expected || typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = {
  cleanAnswer, cleanName, cleanScore, rankScores, leaderboard, gameLang, formatTime, toCsv, scoresCsv, gamesCsv, bestPerName, scoreboard, tokenOk,
  str, int, CSV_FIELDS, SCORE_FIELDS, MAX_BODY, MAX_BATCH, NAME_MAX, MAX_LANGS, LANG_RE,
};
