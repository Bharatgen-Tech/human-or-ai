// Shared logic for the answers API: validation, CSV export and the scoreboard.
// Used by server/server.js (any Node host) and api/*.js (Vercel functions).
'use strict';

const crypto = require('node:crypto');

const SOURCES = new Set(['human', 'tts']);
const GUESSES = new Set(['human', 'ai']);
const MAX_BODY = 64 * 1024;
const MAX_BATCH = 50;

// Order of columns in results.csv.
const CSV_FIELDS = [
  'answer_id', 'player_id', 'game_id', 'first_game', 'position', 'clip_id', 'source',
  'guess', 'correct', 'heard_full', 'ms_to_answer', 'replays', 'answered_at', 'received_at', 'ref', 'device',
];

function str(v, max) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s.length > 0 && s.length <= max ? s : null;
}

function int(v, min, max) {
  return Number.isInteger(v) && v >= min && v <= max ? v : null;
}

// Returns a clean answer record, or null if the input is not a valid answer.
function cleanAnswer(a) {
  if (!a || typeof a !== 'object') return null;
  const rec = {
    answer_id: str(a.answer_id, 120),
    player_id: str(a.player_id, 64),
    game_id: str(a.game_id, 64),
    first_game: a.first_game === true,
    position: int(a.position, 1, 50),
    clip_id: str(a.clip_id, 64),
    source: SOURCES.has(a.source) ? a.source : null,
    guess: GUESSES.has(a.guess) ? a.guess : null,
    heard_full: a.heard_full !== false,
    ms_to_answer: int(a.ms_to_answer, 0, 3600000),
    replays: int(a.replays, 0, 1000),
    answered_at: str(a.answered_at, 40),
    received_at: new Date().toISOString(),
    ref: str(a.ref, 40) || '',
    device: str(a.device, 20) || '',
  };
  for (const k of ['answer_id', 'player_id', 'game_id', 'position', 'clip_id', 'source', 'guess']) {
    if (rec[k] === null) return null;
  }
  if (rec.ms_to_answer === null) rec.ms_to_answer = '';
  if (rec.replays === null) rec.replays = 0;
  if (rec.answered_at === null) rec.answered_at = '';
  rec.correct = (rec.source === 'tts') === (rec.guess === 'ai');
  return rec;
}

function csvCell(v) {
  const s = String(v ?? '');
  // Quote when needed; prefix formula-like values so spreadsheets don't execute them.
  const safe = /^[=+\-@]/.test(s) ? "'" + s : s;
  return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

function toCsv(rows) {
  const lines = [CSV_FIELDS.join(',')];
  for (const r of rows) lines.push(CSV_FIELDS.map((f) => csvCell(r[f])).join(','));
  return lines.join('\n') + '\n';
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

module.exports = { cleanAnswer, toCsv, scoreboard, tokenOk, CSV_FIELDS, MAX_BODY, MAX_BATCH };
