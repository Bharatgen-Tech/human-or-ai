// "Sign in with Google": checks the ID token the button gives the page, using Google's tokeninfo
// endpoint. GOOGLE_CLIENT_ID (the OAuth client the button uses) must match the token's audience.
// Returns { sub, given_name, family_name, name }, or null if the token isn't valid.
// Tests replace verify() with a stand-in.
'use strict';

const google = {
  clientId: () => process.env.GOOGLE_CLIENT_ID || '',
  async verify(token) {
    const clientId = google.clientId();
    if (!clientId || typeof token !== 'string' || !token || token.length > 4096) return null;
    const res = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(token));
    if (!res.ok) return null;
    const t = await res.json();
    if (t.aud !== clientId) return null;
    if (t.iss !== 'accounts.google.com' && t.iss !== 'https://accounts.google.com') return null;
    if (!(Number(t.exp) * 1000 > Date.now())) return null;
    return { sub: String(t.sub), given_name: t.given_name || '', family_name: t.family_name || '', name: t.name || '' };
  },
};

module.exports = google;
