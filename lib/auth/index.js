// Auth package entry: route dispatch + gate.
'use strict';

const cfg = require('./config.js');
const { gate, isPublicPath } = require('./gate.js');
const handlers = require('./handlers.js');
const { currentUser } = require('./session.js');

async function dispatchAuth(req, res, url) {
  const path = url.pathname;
  const method = req.method;

  if (path === '/login' && method === 'GET') {
    await handlers.handleLoginGet(req, res, url);
    return true;
  }
  if (path === '/auth/state' && method === 'GET') {
    await handlers.handleAuthState(req, res, url);
    return true;
  }
  if (path === '/auth/otp/send' && method === 'POST') {
    await handlers.handleOtpSend(req, res);
    return true;
  }
  if (path === '/auth/otp/verify' && method === 'GET') {
    await handlers.handleOtpVerifyGet(req, res, url);
    return true;
  }
  if (path === '/auth/otp/verify' && method === 'POST') {
    await handlers.handleOtpVerifyPost(req, res);
    return true;
  }
  if (path === '/auth/otp/cancel' && method === 'POST') {
    await handlers.handleOtpCancel(req, res);
    return true;
  }
  if (path === '/auth/google' && method === 'GET') {
    await handlers.handleGoogleStart(req, res, url);
    return true;
  }
  if (path === '/auth/callback' && method === 'GET') {
    await handlers.handleGoogleCallback(req, res, url);
    return true;
  }
  if ((path === '/logout' || path === '/auth/logout') && (method === 'POST' || method === 'GET' || method === 'HEAD')) {
    await handlers.handleLogout(req, res);
    return true;
  }
  if (path === '/api/me' && method === 'GET') {
    await handlers.handleMe(req, res);
    return true;
  }
  return false;
}

function assertAuthConfig() {
  if (cfg.AUTH_REQUIRED && !cfg.AUTH_ENABLED) {
    throw new Error(
      'AUTH_REQUIRED is set but auth is not configured. Set APPWRITE_ENDPOINT, APPWRITE_PROJECT_ID and FORM_SECRET.',
    );
  }
  if (cfg.AUTH_ENABLED) {
    const g = [cfg.GOOGLE_CLIENT_ID, cfg.GOOGLE_CLIENT_SECRET, cfg.APPWRITE_API_KEY];
    if (g.some(Boolean) && !cfg.GOOGLE_ENABLED) {
      throw new Error(
        'Google sign-in needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and APPWRITE_API_KEY all set (or all empty).',
      );
    }
  }
}

module.exports = {
  AUTH_ENABLED: cfg.AUTH_ENABLED,
  AUTH_REQUIRED: cfg.AUTH_REQUIRED,
  GOOGLE_ENABLED: cfg.GOOGLE_ENABLED,
  gate,
  isPublicPath,
  dispatchAuth,
  assertAuthConfig,
  currentUser,
};
