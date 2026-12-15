// Signed session cookie: "<issued>.<signature>.<appwrite session secret>".
'use strict';

const {
  COOKIE_NAME, COOKIE_MAX_AGE, SESSION_MAX_LIFETIME, COOKIE_SECURE,
  REQUIRE_VERIFIED_EMAIL, emailAllowed,
} = require('./config.js');
const { sign, matches } = require('./crypto.js');
const cache = require('./session-cache.js');
const { fetchUser, revoke, SessionError, DENIED } = require('./appwrite.js');
const { cookieHeader, appendSetCookie, parseCookies } = require('./http.js');

function packSession(session) {
  const signature = sign('session', `${session.issued}.${session.secret}`);
  return `${session.issued}.${signature}.${session.secret}`;
}

function readSession(req) {
  const cookies = parseCookies(req.headers.cookie);
  const cookie = cookies[COOKIE_NAME];
  if (!cookie || cookie.length > 4096) return null;
  const parts = cookie.split('.');
  if (parts.length < 3) return null;
  const issued = Number(parts[0]);
  const signature = parts[1];
  const secret = parts.slice(2).join('.');
  if (!secret || !Number.isFinite(issued)) return null;
  if (!matches(signature, sign('session', `${issued}.${secret}`))) return null;
  const session = { secret, issued, expired: Date.now() / 1000 - issued > SESSION_MAX_LIFETIME };
  return session;
}

function setSession(res, session) {
  const remaining = session.issued + SESSION_MAX_LIFETIME - Math.floor(Date.now() / 1000);
  appendSetCookie(res, cookieHeader(COOKIE_NAME, packSession(session), {
    maxAge: Math.max(0, Math.min(COOKIE_MAX_AGE, remaining)),
  }));
}

function clearSession(res) {
  appendSetCookie(res, cookieHeader(COOKIE_NAME, '', { clear: true }));
}

function accessDenied(user) {
  const email = String(user.email || '').toLowerCase();
  if (REQUIRE_VERIFIED_EMAIL && !(email && user.email_verified)) return 'email_not_verified';
  if (!emailAllowed(email)) return 'email_not_allowed';
  return null;
}

async function sessionUser(secret) {
  let user = cache.get(secret);
  if (user === null || user === undefined) {
    user = await fetchUser(secret);
    if (user) cache.put(secret, user);
  }
  return user;
}

async function openSession(req, userId, token, via) {
  let secret;
  try {
    secret = await require('./appwrite.js').createSession(userId, token, req);
  } catch (e) {
    if (e instanceof SessionError) throw e;
    throw new SessionError(require('./appwrite.js').UNAVAILABLE, 503, e.name || 'error');
  }
  let user;
  try {
    user = await fetchUser(secret);
  } catch (e) {
    cache.drop(secret);
    await revoke(secret);
    throw e;
  }
  const denied = user ? accessDenied(user) : 'session_not_valid';
  if (denied) {
    cache.drop(secret);
    await revoke(secret);
    throw new SessionError(DENIED, 403, denied);
  }
  cache.put(secret, user);
  return { secret, issued: Math.floor(Date.now() / 1000), via, user };
}

async function currentUser(req) {
  const session = readSession(req);
  if (!session || session.expired) return null;
  try {
    const user = await sessionUser(session.secret);
    if (!user || accessDenied(user)) return null;
    return user;
  } catch (e) {
    if (e instanceof SessionError && e.status === 403) return null;
    throw e;
  }
}

module.exports = {
  readSession,
  setSession,
  clearSession,
  accessDenied,
  sessionUser,
  openSession,
  currentUser,
  packSession,
  COOKIE_SECURE,
};
