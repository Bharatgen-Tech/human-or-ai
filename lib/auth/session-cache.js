// Short-lived cache of Appwrite user records keyed by a hash of the session secret.
'use strict';

const crypto = require('node:crypto');
const { SESSION_CACHE_TTL, APPWRITE_TIMEOUT } = require('./config.js');

const HOLD_MS = APPWRITE_TIMEOUT + 5000;
const MAX = 50000;

const entries = new Map(); // key -> { exp, userId, user }
const keysOf = new Map();  // userId -> Set(keys)
const held = new Map();    // userId -> until

function keyOf(secret) {
  return crypto.createHash('sha256').update(secret).digest('hex');
}

function get(secret) {
  const k = keyOf(secret);
  const e = entries.get(k);
  if (!e) return null;
  if (e.exp <= Date.now()) {
    forget(k);
    return null;
  }
  return e.user;
}

function put(secret, user) {
  const userId = user && user.$id;
  if (!userId) return;
  if ((held.get(userId) || 0) > Date.now()) return;
  const k = keyOf(secret);
  forget(k);
  if (entries.size >= MAX) prune();
  if (entries.size >= MAX) return;
  entries.set(k, { exp: Date.now() + SESSION_CACHE_TTL * 1000, userId, user });
  if (!keysOf.has(userId)) keysOf.set(userId, new Set());
  keysOf.get(userId).add(k);
}

function drop(secret) {
  forget(keyOf(secret));
}

function dropUser(userId) {
  held.set(userId, Date.now() + HOLD_MS);
  const keys = keysOf.get(userId);
  if (!keys) return 0;
  let n = 0;
  for (const k of keys) {
    if (entries.delete(k)) n += 1;
  }
  keysOf.delete(userId);
  return n;
}

function forget(k) {
  const e = entries.get(k);
  if (!e) return;
  entries.delete(k);
  const set = keysOf.get(e.userId);
  if (set) {
    set.delete(k);
    if (!set.size) keysOf.delete(e.userId);
  }
}

function prune() {
  const now = Date.now();
  for (const [k, e] of entries) if (e.exp <= now) forget(k);
  for (const [uid, until] of held) if (until <= now) held.delete(uid);
}

module.exports = { get, put, drop, dropUser };
