// Vercel catch-all for /login, /logout and /auth/* (see vercel.json rewrites).
'use strict';

const auth = require('../lib/auth');

function publicPath(req) {
  const q = req.query || {};
  if (typeof q.p === 'string' && q.p.startsWith('/')) return q.p.split('?')[0];
  // Fallbacks if rewrite forgot ?p=
  const url = String(req.url || '');
  if (url.includes('/login')) return '/login';
  if (url.includes('/logout')) return '/logout';
  if (url.includes('/auth/')) {
    const m = url.match(/\/auth\/[a-z0-9/_-]+/i);
    if (m) return m[0].split('?')[0];
  }
  return '/login';
}

module.exports = async (req, res) => {
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
  const path = publicPath(req);
  const search = (() => {
    try {
      return new URL(req.url || '/', 'http://local').search;
    } catch {
      return '';
    }
  })();
  const url = new URL(`${proto}://${host}${path}${search}`);

  try {
    const handled = await auth.dispatchAuth(req, res, url);
    if (handled === false && !res.headersSent) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'not found' }));
    }
  } catch (e) {
    console.error(e);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'internal error' }));
    }
  }
};
