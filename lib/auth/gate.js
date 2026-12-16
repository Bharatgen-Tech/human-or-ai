// Default-deny auth gate. Returns { allowed } — when false, the response was already sent.
'use strict';

const { AUTH_ENABLED, COOKIE_NAME, withBase } = require('./config.js');
const { wantsAuthJson, redirect, sendJson, sendHtml, parseCookies } = require('./http.js');
const { readSession, sessionUser, accessDenied, clearSession, setSession } = require('./session.js');
const { UNAVAILABLE, BLOCKED, DENIED } = require('./appwrite.js');
const { noticePage } = require('./pages.js');
const cache = require('./session-cache.js');
const { revoke, SessionError } = require('./appwrite.js');

const AUTH_PUBLIC = new Set([
  '/login',
  '/logout',
  '/auth/state',
  '/auth/logout',
  '/auth/google',
  '/auth/callback',
  '/auth/otp/send',
  '/auth/otp/verify',
  '/auth/otp/cancel',
]);

function isPublicPath(path) {
  if (AUTH_PUBLIC.has(path)) return true;
  if (path === '/api/health') return true;
  if (path === '/favicon.ico') return true;
  if (path.startsWith('/brand/')) return true;
  if (path === '/auth/auth.css') return true;
  return false;
}

function loginFor(req, path) {
  if (path === '/' || (!path.startsWith('/api/') && !path.startsWith('/auth/'))) {
    const u = new URL(req.url, 'http://local');
    const next = path + (u.search || '');
    if (next && next !== '/') return `/login?next=${encodeURIComponent(next)}`;
  }
  return '/login';
}

function hasSessionCookie(req) {
  const cookies = parseCookies(req.headers.cookie);
  return Boolean(cookies[COOKIE_NAME]);
}

/**
 * @returns {Promise<{allowed: boolean, session?: object, user?: object}>}
 */
async function gate(req, res, path) {
  if (!AUTH_ENABLED) return { allowed: true, session: null, user: null };
  if (isPublicPath(path)) return { allowed: true, session: null, user: null };

  const session = readSession(req);
  let user = null;
  let denied = null;

  if (session && session.expired) {
    cache.drop(session.secret);
    await revoke(session.secret);
  } else if (session) {
    try {
      user = await sessionUser(session.secret);
    } catch (e) {
      if (e instanceof SessionError && e.status === 403) {
        denied = e.reason || 'user_blocked';
        cache.drop(session.secret);
        await revoke(session.secret);
      } else {
        if (wantsAuthJson(req, path)) sendJson(res, 503, { detail: UNAVAILABLE });
        else sendHtml(res, 503, noticePage('Sign-in is temporarily unavailable', UNAVAILABLE));
        return { allowed: false };
      }
    }
    if (user) {
      denied = accessDenied(user);
      if (denied) {
        cache.drop(session.secret);
        await revoke(session.secret);
        user = null;
      }
    }
  }

  if (!user) {
    if (wantsAuthJson(req, path)) {
      const payload = denied === 'user_blocked'
        ? { detail: BLOCKED, login: withBase('/login?e=blocked'), error: 'blocked' }
        : denied
          ? { detail: DENIED, login: withBase('/login?e=denied'), error: 'denied' }
          : { detail: 'Not authenticated', login: withBase('/login') };
      if (hasSessionCookie(req)) clearSession(res);
      sendJson(res, denied ? 403 : 401, payload);
    } else if (denied) {
      clearSession(res);
      redirect(res, `/login?e=${denied === 'user_blocked' ? 'blocked' : 'denied'}`);
    } else {
      if (hasSessionCookie(req)) clearSession(res);
      redirect(res, loginFor(req, path));
    }
    return { allowed: false };
  }

  // Sliding session: refresh cookie before the handler writes the response.
  setSession(res, session);
  req.authUser = user;
  return { allowed: true, session, user };
}

module.exports = { isPublicPath, gate, AUTH_PUBLIC };
