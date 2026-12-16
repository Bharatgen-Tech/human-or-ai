// Cookie / body / IP helpers for the auth routes (no Express).
'use strict';

const { CLIENT_IP_HEADER, COOKIE_SECURE, ALLOWED_ORIGINS, normalizeOrigin, BASE_PATH } = require('./config.js');

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    let v = part.slice(i + 1).trim();
    try { v = decodeURIComponent(v); } catch { /* keep raw */ }
    if (k) out[k] = v;
  }
  return out;
}

function cookieHeader(name, value, { maxAge, clear } = {}) {
  const parts = [
    `${name}=${clear ? '' : encodeURIComponent(value)}`,
    `Path=${BASE_PATH || '/'}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (COOKIE_SECURE) parts.push('Secure');
  if (clear) parts.push('Max-Age=0');
  else if (typeof maxAge === 'number') parts.push(`Max-Age=${Math.max(0, Math.floor(maxAge))}`);
  return parts.join('; ');
}

function appendSetCookie(res, line) {
  const prev = res.getHeader('Set-Cookie');
  if (!prev) res.setHeader('Set-Cookie', line);
  else if (Array.isArray(prev)) res.setHeader('Set-Cookie', [...prev, line]);
  else res.setHeader('Set-Cookie', [prev, line]);
}

function clientIp(req) {
  if (CLIENT_IP_HEADER) {
    const raw = req.headers[CLIENT_IP_HEADER.toLowerCase()] || req.headers[CLIENT_IP_HEADER];
    if (raw) return String(raw).split(',')[0].trim() || '0.0.0.0';
  }
  const xf = req.headers['x-forwarded-for'];
  if (xf) return String(xf).split(',')[0].trim() || '0.0.0.0';
  return (req.socket && req.socket.remoteAddress) || '0.0.0.0';
}

function requestHost(req) {
  const xfHost = req.headers['x-forwarded-host'];
  if (xfHost) return String(xfHost).split(',')[0].trim();
  return String(req.headers.host || 'localhost');
}

function requestScheme(req) {
  const proto = req.headers['x-forwarded-proto'];
  if (proto) return String(proto).split(',')[0].trim() === 'https' ? 'https' : 'http';
  return COOKIE_SECURE ? 'https' : 'http';
}

function sameOriginOk(req) {
  const origin = req.headers.origin;
  if (origin) {
    const n = normalizeOrigin(origin);
    return Boolean(n && ALLOWED_ORIGINS.has(n));
  }
  const referer = req.headers.referer;
  if (referer) {
    try {
      const n = normalizeOrigin(new URL(referer).origin);
      return Boolean(n && ALLOWED_ORIGINS.has(n));
    } catch {
      return false;
    }
  }
  // No Origin/Referer: allow (some browsers omit on same-site navigations); form_token still required.
  return true;
}

function wantsJson(req) {
  const ctype = String(req.headers['content-type'] || '').toLowerCase();
  const accept = String(req.headers.accept || '').toLowerCase();
  const xrw = String(req.headers['x-requested-with'] || '').toLowerCase();
  return ctype.includes('application/json') || accept.includes('application/json') || xrw === 'patram';
}

function wantsAuthJson(req, path) {
  return path.startsWith('/api/') || String(req.headers.accept || '').includes('application/json');
}

async function readBodyFields(req) {
  const ctype = String(req.headers['content-type'] || '').toLowerCase();
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 65536) break;
    chunks.push(c);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (ctype.includes('application/json')) {
    try {
      const data = JSON.parse(raw || '{}');
      if (!data || typeof data !== 'object') return {};
      const out = {};
      for (const [k, v] of Object.entries(data)) if (typeof k === 'string' && typeof v === 'string') out[k] = v;
      return out;
    } catch {
      return {};
    }
  }
  const out = {};
  for (const part of raw.split('&')) {
    if (!part) continue;
    const i = part.indexOf('=');
    const k = decodeURIComponent((i < 0 ? part : part.slice(0, i)).replace(/\+/g, ' '));
    const v = decodeURIComponent((i < 0 ? '' : part.slice(i + 1)).replace(/\+/g, ' '));
    if (k) out[k] = v;
  }
  return out;
}

function sendJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', Buffer.byteLength(payload));
  for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
  res.end(payload);
}

function sendHtml(res, status, html, extraHeaders = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', Buffer.byteLength(html));
  for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
  res.end(html);
}

function redirect(res, location, status = 303) {
  res.statusCode = status;
  // App paths ('/login', '/') get the sub-path; full addresses (Google, PUBLIC_URL) are left alone.
  const loc = BASE_PATH && location.startsWith('/') && !location.startsWith('//') ? BASE_PATH + location : location;
  res.setHeader('Location', loc);
  res.setHeader('Cache-Control', 'no-store');
  res.end();
}

module.exports = {
  parseCookies,
  cookieHeader,
  appendSetCookie,
  clientIp,
  requestHost,
  requestScheme,
  sameOriginOk,
  wantsJson,
  wantsAuthJson,
  readBodyFields,
  sendJson,
  sendHtml,
  redirect,
};
