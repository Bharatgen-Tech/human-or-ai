// HMAC signing, single-use form tokens, and the encrypted OTP-pending cookie.
'use strict';

const crypto = require('node:crypto');
const { FORM_SECRET, FORM_TOKEN_TTL } = require('./config.js');

const usedFormTokens = new Map(); // body -> expiresAt

function sign(purpose, message) {
  return crypto.createHmac('sha256', FORM_SECRET).update(`${purpose}:${message}`).digest('hex');
}

function matches(given, expected) {
  if (typeof given !== 'string' || typeof expected !== 'string') return false;
  if (given.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

function formToken() {
  const body = `${Math.floor(Date.now() / 1000)}.${crypto.randomBytes(16).toString('base64url')}`;
  return `${body}.${sign('form', body)}`;
}

function formTokenOk(token) {
  if (typeof token !== 'string' || token.length > 128) return false;
  const i = token.lastIndexOf('.');
  if (i < 0) return false;
  const body = token.slice(0, i);
  const sig = token.slice(i + 1);
  if (!matches(sig, sign('form', body))) return false;
  const issued = Number(body.split('.', 1)[0]);
  const age = Date.now() / 1000 - issued;
  if (!(age >= 0 && age <= FORM_TOKEN_TTL)) return false;
  pruneUsed();
  if (usedFormTokens.has(body)) return false;
  usedFormTokens.set(body, Date.now() + FORM_TOKEN_TTL * 1000);
  return true;
}

function pruneUsed() {
  const now = Date.now();
  if (usedFormTokens.size < 1000) {
    for (const [k, exp] of usedFormTokens) if (exp <= now) usedFormTokens.delete(k);
    return;
  }
  for (const [k, exp] of usedFormTokens) if (exp <= now) usedFormTokens.delete(k);
}

// AES-256-GCM pending cookie, key derived from FORM_SECRET via HKDF (same idea as BFF Fernet).
function pendingKey() {
  return crypto.hkdfSync('sha256', Buffer.from(FORM_SECRET), Buffer.alloc(0), Buffer.from('otp-pending-cookie'), 32);
}

function encryptPending(obj) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', pendingKey(), iv);
  const pt = Buffer.from(JSON.stringify(obj), 'utf8');
  const ct = Buffer.concat([cipher.update(pt), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ct]).toString('base64url');
}

function decryptPending(token, ttlSec) {
  try {
    const buf = Buffer.from(token, 'base64url');
    if (buf.length < 28) return null;
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const ct = buf.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', pendingKey(), iv);
    decipher.setAuthTag(tag);
    const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
    const data = JSON.parse(pt.toString('utf8'));
    if (!data || typeof data.u !== 'string' || typeof data.e !== 'string') return null;
    if (typeof data.t === 'number' && Date.now() / 1000 - data.t > ttlSec) return null;
    return data;
  } catch {
    return null;
  }
}

module.exports = { sign, matches, formToken, formTokenOk, encryptPending, decryptPending };
