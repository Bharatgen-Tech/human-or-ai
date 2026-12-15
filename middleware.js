// Vercel Edge: when Appwrite auth is configured, bounce anonymous browsers to /login.
// Full session validity is still checked on the Node API / reference server against Appwrite.
// Signature check here only rejects forged cookies without calling Appwrite.

export const config = {
  matcher: [
    '/',
    '/index.html',
    '/app.js',
    '/config.js',
    '/deck.js',
    '/styles.css',
    '/clips/:path*',
    '/api/((?!health|auth|me).*)',
  ],
};

function authConfigured() {
  return Boolean(
    process.env.APPWRITE_ENDPOINT
    && process.env.APPWRITE_PROJECT_ID
    && process.env.FORM_SECRET,
  );
}

async function hmacHex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i += 1) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

async function sessionLooksValid(cookie) {
  if (!cookie || cookie.length > 4096) return false;
  const parts = cookie.split('.');
  if (parts.length < 3) return false;
  const issued = Number(parts[0]);
  const signature = parts[1];
  const secret = parts.slice(2).join('.');
  if (!secret || !Number.isFinite(issued)) return false;
  const maxLife = Number(process.env.SESSION_MAX_LIFETIME || 604800);
  if (Date.now() / 1000 - issued > maxLife) return false;
  const expected = await hmacHex(process.env.FORM_SECRET, `session:${issued}.${secret}`);
  // sign() in Node uses purpose:message → HMAC(`session:${issued}.${secret}`)
  // Wait: Node does createHmac.update(`session:${issued}.${secret}`) with purpose in the string.
  // crypto.js: sign('session', `${issued}.${secret}`) → HMAC(`session:${issued}.${secret}`)
  return timingSafeEqual(signature, expected);
}

export default async function middleware(request) {
  if (!authConfigured()) return;

  const name = process.env.COOKIE_NAME || 'session';
  const cookie = request.cookies.get(name)?.value;
  if (cookie && await sessionLooksValid(cookie)) return;

  const path = request.nextUrl.pathname;
  if (path.startsWith('/api/')) {
    return Response.json(
      { detail: 'Not authenticated', login: '/login' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  const login = new URL('/login', request.url);
  return Response.redirect(login, 303);
}
