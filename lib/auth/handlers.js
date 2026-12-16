// Auth route handlers: login, email OTP, Google OAuth/PKCE, logout.
'use strict';

const crypto = require('node:crypto');
const {
  GOOGLE_ENABLED, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_AUTH_URL, GOOGLE_TOKEN_URL,
  PUBLIC_URL, ALLOWED_ORIGINS, ALLOWED_EMAIL_DOMAINS, OTP_PENDING_COOKIE, OAUTH_STATE_COOKIE,
  OTP_WINDOW, OTP_SEND_PER_EMAIL, OTP_SEND_PER_IP, OTP_VERIFY_PER_USER, OTP_VERIFY_PER_IP,
  OAUTH_CALLBACK_PER_IP, APPWRITE_TIMEOUT, emailAllowed, originUrl, googleRedirectUri, BASE_PATH,
} = require('./config.js');
const { sign, matches, formToken, formTokenOk, encryptPending, decryptPending } = require('./crypto.js');
const limiter = require('./rate-limit.js');
const cache = require('./session-cache.js');
const {
  SessionError, UNAVAILABLE, DENIED, BLOCKED,
  sendEmailOtp, findUser, googleLoginToken, revoke,
} = require('./appwrite.js');
const { readSession, setSession, clearSession, openSession, currentUser, accessDenied, sessionUser } = require('./session.js');
const {
  parseCookies, cookieHeader, appendSetCookie, clientIp, requestHost, requestScheme,
  sameOriginOk, wantsJson, readBodyFields, sendJson, sendHtml, redirect,
} = require('./http.js');
const { ERRORS, loginPage, otpPage, noticePage } = require('./pages.js');

const OTP_PENDING_TTL = 15 * 60;
const EMAIL_RE = /^[^@\s]+@[^@\s]+$/;
const GATE_ERRORS = new Set(['blocked', 'denied']);

function maskEmail(email) {
  const [name, domain] = String(email).split('@');
  return `${name.slice(0, 1)}${'•'.repeat(Math.max(name.length - 1, 2))}@${domain}`;
}

function emailKey(email) {
  let [local, domain] = email.toLowerCase().split('@');
  local = local.split('+')[0];
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    local = local.replace(/\./g, '');
    domain = 'gmail.com';
  }
  return `${local}@${domain}`;
}

function setPending(res, userId, email) {
  const token = encryptPending({ u: userId, e: email, t: Math.floor(Date.now() / 1000) });
  appendSetCookie(res, cookieHeader(OTP_PENDING_COOKIE, token, { maxAge: OTP_PENDING_TTL }));
}

function readPending(req) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[OTP_PENDING_COOKIE];
  if (!token) return null;
  return decryptPending(token, OTP_PENDING_TTL);
}

function clearPending(res) {
  appendSetCookie(res, cookieHeader(OTP_PENDING_COOKIE, '', { clear: true }));
}

function clearOAuthState(res) {
  appendSetCookie(res, cookieHeader(OAUTH_STATE_COOKIE, '', { clear: true }));
}

function pkceVerifier(state) {
  return sign('pkce', state);
}

function redirectLogin(res, error = '') {
  redirect(res, error ? `/login?e=${encodeURIComponent(error)}` : '/login');
}

function jsonAuthError(res, key, status, { reset } = {}) {
  const payload = { detail: ERRORS[key] || key, form_token: formToken() };
  if (reset) payload.reset = true;
  sendJson(res, status, payload);
}

async function handleLoginGet(req, res, url) {
  const e = url.searchParams.get('e') || '';
  if (!GATE_ERRORS.has(e)) {
    try {
      if (await currentUser(req)) return redirect(res, '/');
    } catch {
      /* show login */
    }
  }
  const html = loginPage(ERRORS[e] ? e : '');
  if (GATE_ERRORS.has(e)) {
    const session = readSession(req);
    if (session) {
      cache.drop(session.secret);
      await revoke(session.secret);
    }
    // Build response with cleared cookies via a dummy writeHead path:
    clearSession(res);
    clearPending(res);
  }
  sendHtml(res, 200, html);
}

async function handleOtpSend(req, res) {
  const jsonMode = wantsJson(req);
  if (!sameOriginOk(req)) {
    return jsonMode ? jsonAuthError(res, 'expired', 400) : redirectLogin(res, 'expired');
  }
  const fields = await readBodyFields(req);
  const emailRaw = fields.email || '';
  const formTok = fields.form_token || '';

  const fail = (key, status) => {
    if (jsonMode) return jsonAuthError(res, key, status);
    return redirectLogin(res, key);
  };

  if (emailRaw.length > 254 || formTok.length > 128 || !formTokenOk(formTok)) return fail('expired', 400);
  const email = emailRaw.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return fail('email', 400);
  const ip = clientIp(req);
  if (!(limiter.allow(`otp-send:ip:${ip}`, OTP_SEND_PER_IP, OTP_WINDOW)
    && limiter.allow(`otp-send:email:${emailKey(email)}`, OTP_SEND_PER_EMAIL, OTP_WINDOW))) {
    return fail('rate', 429);
  }
  if (!emailAllowed(email)) return fail('denied', 403);

  try {
    const existing = await findUser(email);
    if (existing && existing.status === false) return fail('blocked', 403);
    const userId = await sendEmailOtp(email, req);
    if (jsonMode) {
      setPending(res, userId, email);
      return sendJson(res, 200, {
        sent: true,
        shown: maskEmail(email),
        minutes: OTP_PENDING_TTL / 60,
        form_token: formToken(),
      });
    }
    setPending(res, userId, email);
    return redirect(res, '/auth/otp/verify');
  } catch (err) {
    if (err instanceof SessionError) {
      if (err.status === 403) return fail(err.reason === 'user_blocked' ? 'blocked' : 'denied', 403);
      if (err.status === 429) return fail('rate', 429);
      return fail('send', 503);
    }
    return fail('unavailable', 503);
  }
}

async function handleOtpVerifyGet(req, res, url) {
  const pending = readPending(req);
  if (!pending) return redirectLogin(res);
  const e = url.searchParams.get('e') || '';
  sendHtml(res, 200, otpPage(pending.e, ERRORS[e] ? e : '', OTP_PENDING_TTL / 60));
}

async function handleOtpVerifyPost(req, res) {
  const jsonMode = wantsJson(req);
  if (!sameOriginOk(req)) {
    return jsonMode ? jsonAuthError(res, 'expired', 400) : redirectLogin(res, 'expired');
  }
  const pending = readPending(req);
  if (!pending) {
    if (jsonMode) {
      clearPending(res);
      return jsonAuthError(res, 'expired', 400, { reset: true });
    }
    clearPending(res);
    return redirectLogin(res, 'expired');
  }
  const fields = await readBodyFields(req);
  const code = (fields.code || '').trim();
  const formTok = fields.form_token || '';
  if (code.length > 16 || formTok.length > 128 || !formTokenOk(formTok)) {
    clearPending(res);
    return jsonMode ? jsonAuthError(res, 'expired', 400) : redirectLogin(res, 'expired');
  }
  if (!(code && /^[0-9A-Za-z]+$/.test(code))) {
    return jsonMode ? jsonAuthError(res, 'code', 400) : redirect(res, '/auth/otp/verify?e=code');
  }
  const ip = clientIp(req);
  if (!(limiter.allow(`otp-verify:ip:${ip}`, OTP_VERIFY_PER_IP, OTP_WINDOW)
    && limiter.allow(`otp-verify:user:${pending.u}`, OTP_VERIFY_PER_USER, OTP_WINDOW))) {
    return jsonMode ? jsonAuthError(res, 'rate', 429) : redirect(res, '/auth/otp/verify?e=rate');
  }
  try {
    const session = await openSession(req, pending.u, code, 'otp');
    clearPending(res);
    setSession(res, session);
    if (jsonMode) return sendJson(res, 200, { ok: true });
    return redirect(res, '/');
  } catch (err) {
    if (err instanceof SessionError) {
      if (err.status === 403) {
        clearPending(res);
        const key = err.reason === 'user_blocked' ? 'blocked' : 'denied';
        return jsonMode ? jsonAuthError(res, key, 403, { reset: true }) : redirectLogin(res, key);
      }
      const key = ({ 429: 'rate', 502: 'unavailable', 503: 'unavailable' })[err.status] || 'code';
      return jsonMode ? jsonAuthError(res, key, err.status) : redirect(res, `/auth/otp/verify?e=${key}`);
    }
    return jsonMode ? jsonAuthError(res, 'unavailable', 503) : redirect(res, '/auth/otp/verify?e=unavailable');
  }
}

async function handleOtpCancel(req, res) {
  clearPending(res);
  sendJson(res, 200, { ok: true, form_token: formToken() });
}

async function handleGoogleStart(req, res, url) {
  if (!GOOGLE_ENABLED) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }
  const scheme = requestScheme(req);
  const host = requestHost(req);
  const origin = originUrl(scheme, host);
  if (!url.searchParams.get('canonical') && !ALLOWED_ORIGINS.has(origin)) {
    return redirect(res, `${PUBLIC_URL}${BASE_PATH}/auth/google?canonical=1`);
  }
  const redirectUri = googleRedirectUri(origin);
  const state = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(pkceVerifier(state)).digest('base64url');
  const q = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  appendSetCookie(res, cookieHeader(OAUTH_STATE_COOKIE, state, { maxAge: 600 }));
  redirect(res, `${GOOGLE_AUTH_URL}?${q}`);
}

async function googleIdentity(code, state, redirectUri) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), APPWRITE_TIMEOUT);
  let r;
  try {
    r = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri,
        code_verifier: pkceVerifier(state),
      }),
      signal: ctrl.signal,
    });
  } catch (e) {
    throw new SessionError(UNAVAILABLE, 503, e.name || 'google_fetch');
  } finally {
    clearTimeout(t);
  }
  if (!r.ok) throw new SessionError('Google sign-in failed. Please try again.', 400, `google_token_${r.status}`);
  const data = await r.json();
  let claims;
  try {
    const payload = String(data.id_token).split('.')[1];
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch (e) {
    throw new SessionError('Google sign-in failed. Please try again.', 502, 'google_bad_id_token');
  }
  const issuers = new Set(['https://accounts.google.com', 'accounts.google.com']);
  if (
    !claims || !issuers.has(claims.iss) || claims.aud !== GOOGLE_CLIENT_ID
    || typeof claims.exp !== 'number' || claims.exp < Date.now() / 1000
  ) {
    throw new SessionError('Google sign-in failed. Please try again.', 400, 'google_bad_claims');
  }
  const email = String(claims.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email) || !(claims.email_verified === true || claims.email_verified === 'true')) {
    throw new SessionError('Your Google account has no verified email address.', 403, 'google_email_unverified');
  }
  return { email, name: String(claims.name || '').slice(0, 128) };
}

async function handleGoogleCallback(req, res, url) {
  if (!GOOGLE_ENABLED) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }
  clearOAuthState(res);
  const cookies = parseCookies(req.headers.cookie);
  const expected = cookies[OAUTH_STATE_COOKIE];
  const state = url.searchParams.get('state') || '';
  const code = url.searchParams.get('code') || '';
  const error = url.searchParams.get('error') || '';
  if (!expected || !state || !matches(state, expected)) return redirectLogin(res, 'oauth_state');
  if (error || !code) return redirectLogin(res, 'google_cancelled');
  if (!limiter.allow(`oauth-callback:ip:${clientIp(req)}`, OAUTH_CALLBACK_PER_IP, OTP_WINDOW)) {
    return redirectLogin(res, 'rate');
  }
  try {
    if (code.length > 2048) throw new SessionError('Google sign-in failed. Please try again.', 400, 'code_too_long');
    const origin = originUrl(requestScheme(req), requestHost(req));
    const identity = await googleIdentity(code, state, googleRedirectUri(origin));
    if (!emailAllowed(identity.email)) throw new SessionError(DENIED, 403, 'email_not_allowed');
    const { userId, token } = await googleLoginToken(identity.email, identity.name);
    const session = await openSession(req, userId, token, 'google');
    setSession(res, session);
    return redirect(res, '/');
  } catch (err) {
    if (err instanceof SessionError) {
      const key = err.reason === 'google_email_unverified' ? 'google_unverified'
        : err.reason === 'user_blocked' ? 'blocked'
          : err.status === 403 ? 'denied'
            : err.status === 429 ? 'rate'
              : err.status >= 500 ? 'unavailable'
                : 'google_failed';
      return redirectLogin(res, key);
    }
    return redirectLogin(res, 'unavailable');
  }
}

async function handleLogout(req, res) {
  const session = readSession(req);
  if (session) {
    cache.drop(session.secret);
    await revoke(session.secret);
  }
  clearSession(res);
  clearPending(res);
  if (wantsJson(req)) return sendJson(res, 200, { ok: true });
  redirect(res, '/login');
}

async function handleAuthState(req, res, url) {
  const e = url.searchParams.get('e') || '';
  let signedIn = false;
  if (!GATE_ERRORS.has(e)) {
    try { signedIn = Boolean(await currentUser(req)); } catch { /* */ }
  }
  const pending = signedIn ? null : readPending(req);
  sendJson(res, 200, {
    authenticated: signedIn,
    google_enabled: GOOGLE_ENABLED,
    otp_email: true,
    allowed_domains: [...ALLOWED_EMAIL_DOMAINS].sort(),
    form_token: formToken(),
    pending_email: pending && pending.e ? maskEmail(pending.e) : null,
    minutes: OTP_PENDING_TTL / 60,
    error: (GATE_ERRORS.has(e) || !signedIn) && ERRORS[e] ? ERRORS[e] : null,
  });
}

async function handleMe(req, res) {
  const { AUTH_ENABLED } = require('./config.js');
  if (!AUTH_ENABLED) return sendJson(res, 200, { authenticated: false, auth_enabled: false });
  try {
    const user = await currentUser(req);
    if (!user) return sendJson(res, 401, { detail: 'Not authenticated', login: require('./config.js').withBase('/login') });
    sendJson(res, 200, {
      authenticated: true,
      auth_enabled: true,
      id: user.$id,
      name: user.name,
      email: user.email,
      email_verified: user.email_verified,
      labels: user.labels,
    });
  } catch {
    sendJson(res, 503, { detail: UNAVAILABLE });
  }
}

module.exports = {
  handleLoginGet,
  handleOtpSend,
  handleOtpVerifyGet,
  handleOtpVerifyPost,
  handleOtpCancel,
  handleGoogleStart,
  handleGoogleCallback,
  handleLogout,
  handleAuthState,
  handleMe,
  readSession,
  sessionUser,
  accessDenied,
  clearSession,
  setSession,
  ERRORS,
  GATE_ERRORS,
  UNAVAILABLE,
  BLOCKED,
  DENIED,
  noticePage,
  OTP_PENDING_TTL,
};
