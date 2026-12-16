// Postgres store with the same hash/kv interface as Redis (lib/api.js).
// Set DATABASE_URL (or POSTGRES_URL), e.g.
//   postgres://user:pass@host:5432/human_or_ai
//   postgres://user:pass@host:5432/human_or_ai?sslmode=require
// Tables are created on first use: hoa_hash (hash, field, value) and hoa_kv (key, value).
'use strict';

const { Pool } = require('pg');

function poolConfig(url) {
  const cfg = {
    connectionString: url,
    max: 10,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 5000,
  };
  try {
    const u = new URL(url);
    const sslmode = (u.searchParams.get('sslmode') || '').toLowerCase();
    if (sslmode === 'disable') cfg.ssl = false;
    else if (sslmode === 'require' || sslmode === 'prefer' || process.env.PGSSL === '1') {
      cfg.ssl = { rejectUnauthorized: false };
    } else if (sslmode === 'verify-ca' || sslmode === 'verify-full') {
      cfg.ssl = { rejectUnauthorized: true };
    }
  } catch { /* use connectionString as-is */ }
  return cfg;
}

function createPgStore(url) {
  if (!url || !/^postgres(ql)?:\/\//i.test(url)) {
    throw new Error('DATABASE_URL must start with postgres:// or postgresql://');
  }
  const pool = new Pool(poolConfig(url));
  let ready = null;

  async function ensure() {
    if (!ready) {
      ready = pool.query(`
        CREATE TABLE IF NOT EXISTS hoa_hash (
          hash  text NOT NULL,
          field text NOT NULL,
          value text NOT NULL,
          PRIMARY KEY (hash, field)
        );
        CREATE TABLE IF NOT EXISTS hoa_kv (
          key   text PRIMARY KEY,
          value text NOT NULL
        );
      `).catch((e) => {
        ready = null;
        throw e;
      });
    }
    await ready;
  }

  async function q(text, params) {
    await ensure();
    return pool.query(text, params);
  }

  return {
    kind: 'postgres',
    async hsetnx(hash, pairs) {
      if (!pairs.length) return [];
      await ensure();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = [];
        for (const [field, value] of pairs) {
          const r = await client.query(
            `INSERT INTO hoa_hash (hash, field, value) VALUES ($1, $2, $3)
             ON CONFLICT (hash, field) DO NOTHING
             RETURNING field`,
            [hash, String(field), String(value)],
          );
          out.push(r.rowCount > 0);
        }
        await client.query('COMMIT');
        return out;
      } catch (e) {
        try { await client.query('ROLLBACK'); } catch { /* ignore */ }
        throw e;
      } finally {
        client.release();
      }
    },
    async hget(hash, field) {
      const r = await q('SELECT value FROM hoa_hash WHERE hash = $1 AND field = $2', [hash, String(field)]);
      return r.rows[0] ? r.rows[0].value : null;
    },
    async hvals(hash) {
      const r = await q('SELECT value FROM hoa_hash WHERE hash = $1', [hash]);
      return r.rows.map((row) => row.value);
    },
    async hgetall(hash) {
      const r = await q('SELECT field, value FROM hoa_hash WHERE hash = $1', [hash]);
      const flat = [];
      for (const row of r.rows) flat.push(row.field, row.value);
      return flat;
    },
    async hdel(hash, field) {
      const r = await q('DELETE FROM hoa_hash WHERE hash = $1 AND field = $2', [hash, String(field)]);
      return r.rowCount || 0;
    },
    async hincrby(hash, field, n) {
      const r = await q(
        `INSERT INTO hoa_hash (hash, field, value) VALUES ($1, $2, $3)
         ON CONFLICT (hash, field) DO UPDATE
           SET value = (COALESCE(NULLIF(hoa_hash.value, '')::bigint, 0) + $4::bigint)::text
         RETURNING value`,
        [hash, String(field), String(n), n],
      );
      return Number(r.rows[0].value);
    },
    async get(key) {
      const r = await q('SELECT value FROM hoa_kv WHERE key = $1', [key]);
      return r.rows[0] ? r.rows[0].value : null;
    },
    async set(key, value) {
      await q(
        `INSERT INTO hoa_kv (key, value) VALUES ($1, $2)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [key, String(value)],
      );
      return 'OK';
    },
    async del(...keys) {
      if (!keys.length) return 0;
      await ensure();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const a = await client.query('DELETE FROM hoa_hash WHERE hash = ANY($1::text[])', [keys]);
        const b = await client.query('DELETE FROM hoa_kv WHERE key = ANY($1::text[])', [keys]);
        await client.query('COMMIT');
        return (a.rowCount || 0) + (b.rowCount || 0);
      } catch (e) {
        try { await client.query('ROLLBACK'); } catch { /* ignore */ }
        throw e;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}

module.exports = { createPgStore };
