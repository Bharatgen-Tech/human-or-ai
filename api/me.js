// GET /api/me — signed-in user (Appwrite session), or auth_enabled:false when auth is off.
'use strict';

const auth = require('../lib/auth');

module.exports = async (req, res) => {
  const url = new URL(req.url || '/api/me', 'http://local');
  url.pathname = '/api/me';
  await auth.dispatchAuth(req, res, url);
};
