// Reference backend for the "Human or AI?" booth game, for hosts other than Vercel.
// Runs on Node 18+. Postgres needs the `pg` package (`npm install`).
// - Serves the game from ../public (behind Appwrite Google / email-OTP auth when configured)
// - The same API as the Vercel functions in api/ (see lib/api.js):
//   POST /api/answers, /api/players, /api/release, /api/scores, /api/deal, /api/admin
//   GET  /api/leaderboard, /api/scoreboard, /api/results.csv, /api/scores.csv, /api/games.csv, /api/health, /api/me
//
// Where data is kept depends on the environment (see lib/store.js): DATABASE_URL (Postgres),
// else REDIS_URL (any Redis, e.g. AWS ElastiCache), else Upstash over HTTPS, else data/store.jsonl.
// Run more than one copy of the server only with Postgres, Redis or Upstash: the file is per machine.
//
// Auth (optional until AUTH_REQUIRED=1): set APPWRITE_ENDPOINT, APPWRITE_PROJECT_ID, FORM_SECRET.
// Google also needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, APPWRITE_API_KEY. See .env.example.

'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const api = require('../lib/api.js');
const { createFileStore } = require('../lib/file-store.js');
const { pickStore } = require('../lib/store.js');
const { send, run } = require('../lib/http.js');
const auth = require('../lib/auth');
const { BASE_PATH } = require('../lib/auth/config.js');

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
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};

// One "bytes=a-b" range: [start, end], null for none or one we don't handle (send it all), false if it can't be met.
function byteRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start;
  let end;
  if (m[1] === '') { // the last N bytes
    const n = Number(m[2]);
    if (!n) return false;
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size) return false;
  if (start > end) return null; // not a valid range: ignore it
  return [start, end];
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
    const cache = ext === '.mp3' || ext === '.m4a' || ext === '.png' || ext === '.woff2'
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';
    // setHeader (not writeHead) so a sliding session Set-Cookie from the auth gate is kept.
    res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
    res.setHeader('Cache-Control', cache);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Accept-Ranges', 'bytes');
    // Byte ranges: Safari (iPhone and Mac) only plays audio from a server that answers them.
    const range = byteRange(req.headers.range, st.size);
    if (range === false) {
      res.statusCode = 416;
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Range', `bytes */${st.size}`);
      return res.end();
    }
    const [start, end] = range || [0, st.size - 1];
    res.statusCode = range ? 206 : 200;
    if (range) res.setHeader('Content-Range', `bytes ${start}-${end}/${st.size}`);
    res.setHeader('Content-Length', st.size ? end - start + 1 : 0);
    if (req.method === 'HEAD' || !st.size) return res.end();
    fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
  });
}

// Options: store (a store object), or dataDir (use a file there), or neither (pick from the environment).
function createServer({ store, storeKind, dataDir, adminToken = process.env.ADMIN_TOKEN, allowOrigin = process.env.ALLOW_ORIGIN || '' } = {}) {
  if (!store) {
    const picked = dataDir
      ? { kind: 'file', store: createFileStore(dataDir) }
      : pickStore({ dataDir: process.env.DATA_DIR || path.join(ROOT, 'data') });
    store = picked.store;
    storeKind = picked.kind;
  }
  storeKind = storeKind || store.kind || 'custom';

  const routes = {
    'POST /api/answers': ({ body }) => api.postAnswers(store, body),
    'POST /api/players': ({ body, user }) => api.postPlayer(store, body, user),
    'POST /api/scores': ({ body, user }) => api.postScore(store, body, user),
    'POST /api/deal': ({ body }) => api.postDeal(store, body),
    'POST /api/release': ({ body }) => api.postRelease(store, body),
    'POST /api/admin': ({ body, headers, query }) => api.postAdmin(store, body, api.bearer(headers) || query.get('token'), adminToken),
    'GET /api/leaderboard': ({ query }) => api.getLeaderboard(store, query),
    'GET /api/scoreboard': () => api.getScoreboard(store),
    'GET /api/health': () => api.getHealth(store, storeKind),
    'GET /api/results.csv': ({ query }) => api.getResults(store, query, adminToken),
    'GET /api/scores.csv': ({ query }) => {
      query.set('table', 'scores');
      return api.getResults(store, query, adminToken);
    },
    'GET /api/games.csv': ({ query }) => {
      query.set('table', 'games');
      return api.getResults(store, query, adminToken);
    },
  };

  const server = http.createServer(async (req, res) => {
    // Served under a sub-path (BASE_PATH, e.g. /human-or-ai)? Take it off, so the rest of the server sees
    // the same paths as at the root. Works whether or not the proxy in front already removed it.
    if (BASE_PATH) {
      const raw = new URL(req.url, 'http://local');
      if (raw.pathname === BASE_PATH) {
        // Without the slash, the page's relative links (api/, clips/) would point outside the game.
        res.writeHead(308, { Location: BASE_PATH + '/' + raw.search, 'Cache-Control': 'no-store' });
        return res.end();
      }
      if (raw.pathname.startsWith(BASE_PATH + '/')) req.url = raw.pathname.slice(BASE_PATH.length) + raw.search;
    }
    const url = new URL(req.url, 'http://local');
    const p = url.pathname;

    try {
      // Auth routes (/login, /auth/*) are public; everything else needs a session when auth is on.
      const handled = await auth.dispatchAuth(req, res, url);
      if (handled !== false) return;

      const g = await auth.gate(req, res, p);
      if (!g.allowed) return;

      if (p.startsWith('/api/')) {
        if (allowOrigin) {
          res.setHeader('Access-Control-Allow-Origin', allowOrigin);
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
          res.setHeader('Access-Control-Allow-Credentials', 'true');
        }
        if (req.method === 'OPTIONS') return send(res, 204, '');
        const key = Object.keys(routes).find((k) => k.endsWith(' ' + p));
        if (!key) return send(res, 404, { error: 'not found' });
        return run(req, res, key.split(' ')[0], routes[key]);
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
      serveStatic(req, res, p);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) send(res, 500, { error: 'internal error' });
    }
  });

  return { server, store, storeKind };
}

module.exports = { createServer };

if (require.main === module) {
  const port = Number(process.env.PORT) || 8080;
  try {
    auth.assertAuthConfig();
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  if (!process.env.ADMIN_TOKEN) {
    console.warn('ADMIN_TOKEN is not set: CSV downloads and admin actions are disabled until you set it.');
  }
  if (!auth.AUTH_ENABLED) {
    console.warn('Auth is off: set APPWRITE_ENDPOINT, APPWRITE_PROJECT_ID and FORM_SECRET to require sign-in.');
  } else {
    console.log(`Auth on (Google ${auth.GOOGLE_ENABLED ? 'enabled' : 'off'}; email OTP on).`);
  }
  const { server, store, storeKind } = createServer();
  server.listen(port, () => {
    console.log(`Human or AI? running at http://localhost:${port} (storage: ${storeKind})`);
    if (storeKind === 'file') console.warn('Storage is a local file: fine for one server; set DATABASE_URL or REDIS_URL before running more than one.');
  });
  const stop = () => {
    server.close(() => { if (store.close) store.close(); process.exit(0); });
    setTimeout(() => process.exit(0), 10000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
