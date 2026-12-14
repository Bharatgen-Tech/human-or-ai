// Storage for any Redis reached over the normal Redis protocol (TCP, optionally TLS): Redis or
// Valkey on your own server, AWS ElastiCache or MemoryDB (cluster mode off, or one shard).
// Set REDIS_URL, for example:
//   redis://127.0.0.1:6379                     Redis on the same machine, no password
//   redis://:PASSWORD@redis.internal:6379/0     password (AUTH), database 0
//   rediss://USER:PASSWORD@xxx.cache.amazonaws.com:6379   TLS with a user (ElastiCache in-transit encryption)
// No dependencies: a small client for the commands the game uses. One connection, reused, with
// automatic reconnect. Implements the store interface described in lib/api.js.
'use strict';

const net = require('node:net');
const tls = require('node:tls');

const TIMEOUT_MS = 5000;

function encode(args) {
  let out = `*${args.length}\r\n`;
  for (const a of args) {
    const s = String(a);
    out += `$${Buffer.byteLength(s)}\r\n${s}\r\n`;
  }
  return out;
}

// Parses one reply from buf at i. Returns [value, next] or null if the reply isn't complete yet.
function parse(buf, i) {
  const end = buf.indexOf('\r\n', i);
  if (end < 0) return null;
  const type = String.fromCharCode(buf[i]);
  const line = buf.toString('utf8', i + 1, end);
  const next = end + 2;
  if (type === '+') return [line, next];
  if (type === '-') return [new Error('Redis error: ' + line), next];
  if (type === ':') return [Number(line), next];
  if (type === '$') {
    const len = Number(line);
    if (len < 0) return [null, next];
    if (buf.length < next + len + 2) return null;
    return [buf.toString('utf8', next, next + len), next + len + 2];
  }
  if (type === '*') {
    const n = Number(line);
    if (n < 0) return [null, next];
    const arr = [];
    let at = next;
    for (let k = 0; k < n; k++) {
      const r = parse(buf, at);
      if (!r) return null;
      arr.push(r[0]);
      at = r[1];
    }
    return [arr, at];
  }
  throw new Error('Redis protocol error');
}

function createRedisStore(url) {
  const u = new URL(url);
  if (u.protocol !== 'redis:' && u.protocol !== 'rediss:') throw new Error('REDIS_URL must start with redis:// or rediss://');
  const opts = {
    host: u.hostname,
    port: Number(u.port) || 6379,
    secure: u.protocol === 'rediss:',
    user: decodeURIComponent(u.username || ''),
    pass: decodeURIComponent(u.password || ''),
    db: Number((u.pathname || '/').slice(1)) || 0,
  };

  let sock = null;
  let ready = null;
  let buf = Buffer.alloc(0);
  let pending = [];

  function fail(err) {
    const list = pending;
    pending = [];
    for (const p of list) { clearTimeout(p.timer); p.reject(err); }
    if (sock) sock.destroy();
    sock = null;
    ready = null;
    buf = Buffer.alloc(0);
  }

  function onData(chunk) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      let r;
      try { r = parse(buf, 0); } catch (e) { return fail(e); }
      if (!r) return;
      buf = buf.subarray(r[1]);
      const p = pending.shift();
      if (!p) continue;
      clearTimeout(p.timer);
      if (r[0] instanceof Error) p.reject(r[0]); else p.resolve(r[0]);
    }
  }

  // Sends commands on the open socket and waits for their replies, in order.
  function raw(cmds) {
    if (!sock) return Promise.reject(new Error('Redis not connected'));
    const replies = cmds.map(() => new Promise((resolve, reject) => {
      const timer = setTimeout(() => fail(new Error('Redis timeout')), TIMEOUT_MS);
      pending.push({ resolve, reject, timer });
    }));
    sock.write(cmds.map(encode).join(''));
    return Promise.all(replies);
  }

  function connect() {
    if (ready) return ready;
    ready = new Promise((resolve, reject) => {
      const s = opts.secure
        ? tls.connect({ host: opts.host, port: opts.port, servername: opts.host })
        : net.connect({ host: opts.host, port: opts.port });
      sock = s;
      const timer = setTimeout(() => s.destroy(new Error('Redis connect timeout')), TIMEOUT_MS);
      s.setNoDelay(true);
      s.setKeepAlive(true, 30000);
      s.on('data', onData);
      s.on('error', (e) => { clearTimeout(timer); if (sock === s) fail(e); reject(e); });
      s.on('close', () => { if (sock === s) fail(new Error('Redis connection closed')); });
      s.once(opts.secure ? 'secureConnect' : 'connect', async () => {
        clearTimeout(timer);
        try {
          const hello = [];
          if (opts.pass) hello.push(opts.user ? ['AUTH', opts.user, opts.pass] : ['AUTH', opts.pass]);
          if (opts.db) hello.push(['SELECT', opts.db]);
          if (hello.length) await raw(hello);
          resolve();
        } catch (e) { fail(e); reject(e); }
      });
    });
    ready.catch(() => {});
    return ready;
  }

  async function pipeline(cmds) {
    await connect();
    return raw(cmds);
  }
  const cmd = async (...args) => (await pipeline([args]))[0];

  return {
    kind: 'redis',
    command: cmd,
    async hsetnx(hash, pairs) {
      if (!pairs.length) return [];
      const out = await pipeline(pairs.map(([f, v]) => ['HSETNX', hash, f, v]));
      return out.map((r) => Number(r) === 1);
    },
    hget: (hash, field) => cmd('HGET', hash, field),
    hvals: async (hash) => (await cmd('HVALS', hash)) || [],
    hdel: async (hash, field) => Number(await cmd('HDEL', hash, field)),
    hincrby: async (hash, field, n) => Number(await cmd('HINCRBY', hash, field, n)),
    get: (key) => cmd('GET', key),
    set: (key, value) => cmd('SET', key, value),
    del: (...keys) => cmd('DEL', ...keys),
    close() { if (sock) sock.end(); sock = null; ready = null; },
  };
}

module.exports = { createRedisStore };
