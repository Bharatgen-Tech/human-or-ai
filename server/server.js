// Reference backend for the "Human or AI?" booth game.
// Zero dependencies: runs on any machine with Node 18+.
// - Serves the game from ../public
// - POST /api/answers      saves answers (deduplicated by answer_id)
// - GET  /api/scoreboard   per-source totals (aggregate only, safe for a booth screen)
// - GET  /api/results.csv  every answer as CSV (needs ADMIN_TOKEN)
//
// Answers are appended to data/answers.jsonl, one JSON object per line,
// so nothing is lost if the process restarts.

'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.webmanifest': 'application/manifest+json',
};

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

function createStore(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'answers.jsonl');
  const rows = [];
  const ids = new Set();
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line);
        if (!ids.has(r.answer_id)) { ids.add(r.answer_id); rows.push(r); }
      } catch { /* skip a partly written last line */ }
    }
  }
  return {
    rows,
    add(recs) {
      const fresh = [];
      for (const r of recs) {
        if (ids.has(r.answer_id)) continue;
        ids.add(r.answer_id);
        fresh.push(r);
      }
      if (fresh.length) {
        fs.appendFileSync(file, fresh.map((r) => JSON.stringify(r)).join('\n') + '\n');
        rows.push(...fresh);
      }
      return fresh.length;
    },
  };
}

function send(res, status, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(status, {
    'Content-Type': isObj ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    ...headers,
  });
  res.end(isObj ? JSON.stringify(body) : body);
}

function tokenOk(given, expected) {
  if (!expected || typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function serveStatic(req, res, urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return send(res, 400, 'Bad request'); }
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.join(PUBLIC_DIR, path.normalize(rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Forbidden');
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'Not found');
    const ext = path.extname(file).toLowerCase();
    // Clips have content-hashed names, so they can be cached for a long time.
    const cache = ext === '.mp3' || ext === '.m4a' || ext === '.png'
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': cache,
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

function createServer({ dataDir = path.join(ROOT, 'data'), adminToken = process.env.ADMIN_TOKEN, allowOrigin = process.env.ALLOW_ORIGIN || '' } = {}) {
  const store = createStore(dataDir);

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://local');
    const p = url.pathname;

    if (p.startsWith('/api/')) {
      // CORS, only if the game is hosted on a different domain from this API.
      if (allowOrigin) {
        res.setHeader('Access-Control-Allow-Origin', allowOrigin);
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      }
      if (req.method === 'OPTIONS') return send(res, 204, '');

      if (p === '/api/answers' && req.method === 'POST') {
        let size = 0;
        const chunks = [];
        req.on('data', (c) => {
          size += c.length;
          if (size > MAX_BODY) { send(res, 413, { error: 'too large' }); req.destroy(); return; }
          chunks.push(c);
        });
        req.on('end', () => {
          if (res.writableEnded) return;
          let body;
          try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, { error: 'bad json' }); }
          const list = Array.isArray(body?.answers) ? body.answers.slice(0, MAX_BATCH) : [];
          const clean = [];
          const rejected = [];
          for (const a of list) {
            const c = cleanAnswer(a);
            if (c) clean.push(c); else rejected.push(a?.answer_id ?? null);
          }
          const saved = store.add(clean);
          // Every valid id is acknowledged (new or duplicate), so the phone can drop it from its queue.
          send(res, 200, { saved, duplicates: clean.length - saved, accepted: clean.map((c) => c.answer_id), rejected });
        });
        return;
      }

      if (p === '/api/scoreboard' && req.method === 'GET') {
        return send(res, 200, {
          first_games: scoreboard(store.rows, true),
          all_games: scoreboard(store.rows, false),
        }, { 'Cache-Control': 'no-store' });
      }

      if (p === '/api/results.csv' && req.method === 'GET') {
        if (!tokenOk(url.searchParams.get('token'), adminToken)) return send(res, 401, 'Admin token required');
        return send(res, 200, toCsv(store.rows), {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="results.csv"',
          'Cache-Control': 'no-store',
        });
      }

      return send(res, 404, { error: 'not found' });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    serveStatic(req, res, p);
  });

  return { server, store };
}

module.exports = { createServer, cleanAnswer, toCsv, scoreboard };

if (require.main === module) {
  const port = Number(process.env.PORT) || 8080;
  if (!process.env.ADMIN_TOKEN) {
    console.warn('ADMIN_TOKEN is not set: results.csv download is disabled until you set it.');
  }
  createServer().server.listen(port, () => {
    console.log(`Human or AI? running at http://localhost:${port}`);
  });
}
