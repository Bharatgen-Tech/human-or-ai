// In-process sliding-window rate limiter (same idea as the BFF's memory limiter).
'use strict';

const buckets = new Map(); // key -> number[] of timestamps (ms)

function allow(key, limit, windowSec) {
  const now = Date.now();
  const windowMs = windowSec * 1000;
  let hits = buckets.get(key);
  if (!hits) {
    hits = [];
    buckets.set(key, hits);
  }
  while (hits.length && hits[0] <= now - windowMs) hits.shift();
  if (hits.length >= limit) return false;
  hits.push(now);
  if (buckets.size > 20000) {
    for (const [k, arr] of buckets) {
      while (arr.length && arr[0] <= now - windowMs) arr.shift();
      if (!arr.length) buckets.delete(k);
    }
  }
  return true;
}

module.exports = { allow };
