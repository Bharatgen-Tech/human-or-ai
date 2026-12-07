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

const { cleanAnswer, toCsv, scoreboard, tokenOk, MAX_BODY, MAX_BATCH } = require('../lib/core.js');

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
