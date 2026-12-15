// Plain REST client for Appwrite (no SDK). Browser never talks to Appwrite.
'use strict';

const {
  ENDPOINT, PROJECT_ID, APPWRITE_API_KEY, APPWRITE_TIMEOUT, SESSION_TOKEN_URL,
} = require('./config.js');
const { clientIp } = require('./http.js');

class SessionError extends Error {
  constructor(message, status = 400, reason = '') {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

const UNAVAILABLE = 'Could not reach the sign-in service. Please try again.';
const BLOCKED = 'This account has been blocked. If you think that\'s a mistake, contact an administrator.';
const DENIED = 'This account is not allowed to sign in here.';

function sessionClientHeaders(req) {
  if (!req) return {};
  const ua = String(req.headers['user-agent'] || '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 512) || 'UNKNOWN';
  const headers = { 'User-Agent': ua, 'X-Forwarded-User-Agent': ua };
  const ip = clientIp(req);
  if (ip) headers['X-Forwarded-For'] = ip;
  return headers;
}

async function appwrite(method, path, { session, admin, body, params, req } = {}) {
  const headers = { 'X-Appwrite-Project': PROJECT_ID, ...(req ? sessionClientHeaders(req) : {}) };
  if (session) headers['X-Appwrite-Session'] = session;
  if (admin) headers['X-Appwrite-Key'] = APPWRITE_API_KEY;
  if (body) headers['Content-Type'] = 'application/json';
  let url = `${ENDPOINT}${path}`;
  if (params) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (Array.isArray(v)) v.forEach((item) => q.append(k, item));
      else q.set(k, v);
    }
    url += `?${q}`;
  }
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), APPWRITE_TIMEOUT);
  try {
    return await fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'manual',
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(t);
  }
}

function errorType(r, json) {
  try {
    const j = json || {};
    return String(j.type || r.status);
  } catch {
    return String(r.status);
  }
}

async function readJson(r) {
  try { return await r.json(); } catch { return {}; }
}

function isBlocked(r, json) {
  if (r.status === 403) return true;
  return r.status === 401 && (json && json.type) === 'user_blocked';
}

async function fetchUser(secret) {
  const r = await appwrite('GET', '/account', { session: secret });
  const json = await readJson(r);
  if (isBlocked(r, json)) throw new SessionError(BLOCKED, 403, 'user_blocked');
  if (r.status === 401) return null;
  if (!r.ok) throw new SessionError(UNAVAILABLE, 503, errorType(r, json));
  if (json.status === false) throw new SessionError(BLOCKED, 403, 'user_blocked');
  return {
    $id: json.$id,
    name: json.name || '',
    email: json.email || '',
    email_verified: Boolean(json.emailVerification),
    labels: Array.isArray(json.labels) ? json.labels : [],
  };
}

async function createSession(userId, secret, req) {
  const headers = {
    'X-Appwrite-Project': PROJECT_ID,
    'Content-Type': 'application/json',
    ...sessionClientHeaders(req),
  };
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), APPWRITE_TIMEOUT);
  let r;
  try {
    r = await fetch(SESSION_TOKEN_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ userId, secret }),
      redirect: 'manual',
      signal: ctrl.signal,
    });
  } catch (e) {
    throw new SessionError(UNAVAILABLE, 503, e.name || 'fetch');
  } finally {
    clearTimeout(t);
  }
  const json = await readJson(r);
  if (r.status === 429) throw new SessionError('Too many attempts. Please wait a few minutes and try again.', 429, errorType(r, json));
  if (r.status >= 500) throw new SessionError(UNAVAILABLE, 503, errorType(r, json));
  if (r.status >= 300) {
    if (isBlocked(r, json)) throw new SessionError(BLOCKED, 403, 'user_blocked');
    throw new SessionError('Invalid or expired code.', 400, errorType(r, json));
  }
  const cookieName = `a_session_${PROJECT_ID}`;
  let value = null;
  const fallback = r.headers.get('X-Fallback-Cookies');
  if (fallback) {
    try {
      const parsed = JSON.parse(fallback);
      value = parsed[cookieName] || Object.values(parsed)[0] || null;
    } catch { /* ignore */ }
  }
  if (!value) {
    const setCookie = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
    for (const line of setCookie) {
      if (line.startsWith(`${cookieName}=`)) {
        value = line.slice(cookieName.length + 1).split(';')[0];
        break;
      }
    }
  }
  if (!value && json && json.secret) value = json.secret;
  if (!value) throw new SessionError('Sign-in failed. Please try again.', 502, 'no_session_returned');
  return value;
}

async function revoke(secret) {
  try {
    const r = await appwrite('DELETE', '/account/sessions/current', { session: secret });
    return r.status < 300 || r.status === 401;
  } catch {
    return false;
  }
}

async function findUser(email) {
  // Needs the server API key. Without it (email-OTP-only setups), skip the lookup.
  if (!APPWRITE_API_KEY) return null;
  const query = JSON.stringify({ method: 'equal', attribute: 'email', values: [email] });
  const r = await appwrite('GET', '/users', { admin: true, params: { 'queries[]': query } });
  const json = await readJson(r);
  if (r.status !== 200) throw new SessionError(UNAVAILABLE, 502, `users_list_${errorType(r, json)}`);
  const users = json.users || [];
  return users[0] || null;
}

async function sendEmailOtp(email, req) {
  const r = await appwrite('POST', '/account/tokens/email', {
    body: { userId: 'unique()', email },
    req,
  });
  const json = await readJson(r);
  if (isBlocked(r, json)) throw new SessionError(BLOCKED, 403, 'user_blocked');
  if (r.status === 429) throw new SessionError('Too many attempts. Please wait a few minutes and try again.', 429, errorType(r, json));
  if (!r.ok || !json.userId) throw new SessionError('Could not send a code to that address. Please try again.', 503, errorType(r, json));
  return json.userId;
}

async function googleLoginToken(email, name) {
  let user = await findUser(email);
  const existed = Boolean(user);
  if (!user) {
    const r = await appwrite('POST', '/users', { admin: true, body: { userId: 'unique()', email, name } });
    const json = await readJson(r);
    if (r.status === 409) user = await findUser(email);
    else if (r.ok) user = json;
    if (!user) throw new SessionError(UNAVAILABLE, 502, `users_create_${errorType(r, json)}`);
  }
  const userId = user.$id;
  if (user.status === false) throw new SessionError(BLOCKED, 403, 'user_blocked');

  if (!user.emailVerification) {
    if (existed) {
      const r = await appwrite('DELETE', `/users/${userId}/sessions`, { admin: true });
      if (!r.ok) {
        const json = await readJson(r);
        throw new SessionError(UNAVAILABLE, 502, `users_sessions_${errorType(r, json)}`);
      }
    }
    const r = await appwrite('PATCH', `/users/${userId}/verification`, {
      admin: true,
      body: { emailVerification: true },
    });
    if (!r.ok) {
      const json = await readJson(r);
      throw new SessionError(UNAVAILABLE, 502, `users_verify_${errorType(r, json)}`);
    }
  }

  const r = await appwrite('POST', `/users/${userId}/tokens`, {
    admin: true,
    body: { length: 64, expire: 60 },
  });
  const json = await readJson(r);
  if (!r.ok) throw new SessionError(UNAVAILABLE, 502, `users_token_${errorType(r, json)}`);
  return { userId, token: json.secret };
}

module.exports = {
  SessionError,
  UNAVAILABLE,
  BLOCKED,
  DENIED,
  fetchUser,
  createSession,
  revoke,
  findUser,
  sendEmailOtp,
  googleLoginToken,
  appwrite,
  errorType,
  readJson,
  isBlocked,
};
