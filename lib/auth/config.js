// Auth configuration from the environment. Same shape as param25-techfest-bff.
// Auth is on when APPWRITE_ENDPOINT, APPWRITE_PROJECT_ID and FORM_SECRET are set.
// Email OTP works with those alone; Google also needs GOOGLE_CLIENT_ID/SECRET and APPWRITE_API_KEY.
'use strict';

function intEnv(name, fallback) {
  const v = process.env[name];
  if (v == null || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function csv(name) {
  return new Set(
    String(process.env[name] || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

function normalizeOrigin(url) {
  try {
    const u = new URL(url.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const host = (u.hostname || 'localhost').toLowerCase();
    const port = u.port;
    const defaultPort = !port || (u.protocol === 'http:' && port === '80') || (u.protocol === 'https:' && port === '443');
    return defaultPort ? `${u.protocol}//${host}` : `${u.protocol}//${host}:${port}`;
  } catch {
    return null;
  }
}

function publicUrls() {
  const raw = process.env.PUBLIC_URL || 'http://localhost:8080';
  const origins = [];
  for (const part of raw.split(',')) {
    if (!part.trim()) continue;
    const o = normalizeOrigin(part);
    if (o) origins.push(o);
  }
  return [...new Set(origins.length ? origins : ['http://localhost:8080'])];
}

// Sub-path the game is served under, e.g. /human-or-ai for playground.bharatgen.com/human-or-ai/.
// Empty (the default) means the root of the address, as on Vercel.
function basePath() {
  const raw = String(process.env.BASE_PATH || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  if (!/^\/?[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/.test(raw) || raw.split('/').some((s) => s === '.' || s === '..')) throw new Error(`BASE_PATH must look like /human-or-ai (got ${raw})`);
  return raw.startsWith('/') ? raw : '/' + raw;
}
const BASE_PATH = basePath();
const withBase = (p) => (BASE_PATH && p.startsWith('/') && !p.startsWith('//') ? BASE_PATH + p : p);

const PUBLIC_URLS = publicUrls();
const PUBLIC_URL = PUBLIC_URLS[0];
const ALLOWED_ORIGINS = new Set(PUBLIC_URLS);

const ENDPOINT = String(process.env.APPWRITE_ENDPOINT || '').replace(/\/$/, '');
const PROJECT_ID = process.env.APPWRITE_PROJECT_ID || '';
const APPWRITE_API_KEY = process.env.APPWRITE_API_KEY || '';
const FORM_SECRET = process.env.FORM_SECRET || '';
const APPWRITE_TIMEOUT = intEnv('APPWRITE_TIMEOUT', 15) * 1000;

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const GOOGLE_ENABLED = Boolean(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET && APPWRITE_API_KEY);

const AUTH_ENABLED = Boolean(ENDPOINT && PROJECT_ID && FORM_SECRET);
const AUTH_REQUIRED = /^(1|true|yes)$/i.test(process.env.AUTH_REQUIRED || '');

const COOKIE_NAME = process.env.COOKIE_NAME || 'session';
const COOKIE_MAX_AGE = intEnv('COOKIE_MAX_AGE', 86400);
const SESSION_MAX_LIFETIME = intEnv('SESSION_MAX_LIFETIME', 604800);
const SESSION_CACHE_TTL = intEnv('SESSION_CACHE_TTL', 60);
const FORM_TOKEN_TTL = intEnv('FORM_TOKEN_TTL', 3600);
const COOKIE_SECURE = PUBLIC_URL.startsWith('https://') || /^(1|true|yes)$/i.test(process.env.COOKIE_SECURE || '');

const OTP_PENDING_COOKIE = process.env.OTP_PENDING_COOKIE || 'otp_pending';
const OAUTH_STATE_COOKIE = process.env.OAUTH_STATE_COOKIE || 'oauth_state';
const OTP_WINDOW = intEnv('OTP_WINDOW', 600);
const OTP_RESEND_SECONDS = intEnv('OTP_RESEND_SECONDS', 30);
const OTP_SEND_PER_EMAIL = intEnv('OTP_SEND_PER_EMAIL', 3);
const OTP_SEND_PER_IP = intEnv('OTP_SEND_PER_IP', 10);
const OTP_VERIFY_PER_USER = intEnv('OTP_VERIFY_PER_USER', 5);
const OTP_VERIFY_PER_IP = intEnv('OTP_VERIFY_PER_IP', 20);
const OAUTH_CALLBACK_PER_IP = intEnv('OAUTH_CALLBACK_PER_IP', 20);

const REQUIRE_VERIFIED_EMAIL = !/^(0|false|no)$/i.test(process.env.REQUIRE_VERIFIED_EMAIL || 'true');
const ALLOWED_EMAIL_DOMAINS = csv('ALLOWED_EMAIL_DOMAINS');

const SESSION_TOKEN_URL = ENDPOINT ? `${ENDPOINT}/account/sessions/token` : '';
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

const CLIENT_IP_HEADER = process.env.CLIENT_IP_HEADER || '';

function originUrl(scheme, host) {
  return normalizeOrigin(`${scheme}://${host}`) || `${scheme}://${host}`.replace(/\/$/, '').toLowerCase();
}

function googleRedirectUri(origin) {
  if (ALLOWED_ORIGINS.has(origin)) return `${origin}${BASE_PATH}/auth/callback`;
  return `${PUBLIC_URL}${BASE_PATH}/auth/callback`;
}

function emailAllowed(email) {
  if (!ALLOWED_EMAIL_DOMAINS.size) return true;
  const domain = String(email || '').toLowerCase().split('@')[1] || '';
  return ALLOWED_EMAIL_DOMAINS.has(domain);
}

module.exports = {
  BASE_PATH,
  withBase,
  AUTH_ENABLED,
  AUTH_REQUIRED,
  ENDPOINT,
  PROJECT_ID,
  APPWRITE_API_KEY,
  APPWRITE_TIMEOUT,
  FORM_SECRET,
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  GOOGLE_ENABLED,
  PUBLIC_URL,
  PUBLIC_URLS,
  ALLOWED_ORIGINS,
  COOKIE_NAME,
  COOKIE_MAX_AGE,
  SESSION_MAX_LIFETIME,
  SESSION_CACHE_TTL,
  FORM_TOKEN_TTL,
  COOKIE_SECURE,
  OTP_PENDING_COOKIE,
  OAUTH_STATE_COOKIE,
  OTP_WINDOW,
  OTP_RESEND_SECONDS,
  OTP_SEND_PER_EMAIL,
  OTP_SEND_PER_IP,
  OTP_VERIFY_PER_USER,
  OTP_VERIFY_PER_IP,
  OAUTH_CALLBACK_PER_IP,
  REQUIRE_VERIFIED_EMAIL,
  ALLOWED_EMAIL_DOMAINS,
  SESSION_TOKEN_URL,
  GOOGLE_AUTH_URL,
  GOOGLE_TOKEN_URL,
  CLIENT_IP_HEADER,
  normalizeOrigin,
  originUrl,
  googleRedirectUri,
  emailAllowed,
};
