// Server-rendered login / OTP pages, styled like the BharatGen booth game.
'use strict';

const { GOOGLE_ENABLED, ALLOWED_EMAIL_DOMAINS, BASE_PATH } = require('./config.js');
const B = BASE_PATH; // sub-path prefix for links, '' at the root
const { formToken } = require('./crypto.js');

const ERRORS = {
  expired: 'This page expired. Please try again.',
  email: 'Enter a valid email address.',
  rate: 'Too many attempts. Please wait a few minutes and try again.',
  send: 'Could not send a code to that address. Please try again.',
  code: 'Invalid or expired code.',
  denied: 'This account is not allowed to sign in here.',
  blocked: 'This account has been blocked. If you think that\'s a mistake, contact an administrator.',
  unavailable: 'Could not reach the sign-in service. Please try again.',
  oauth_state: 'That sign-in link is no longer valid. Please try again.',
  google_cancelled: 'Google sign-in was cancelled or failed.',
  google_failed: 'Google sign-in failed. Please try again.',
  google_unverified: 'Your Google account has no verified email address.',
};

const GOOGLE_ICON = `<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
<path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
<path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
<path fill="#FBBC05" d="M10.53 28.59a14.5 14.5 0 0 1 0-9.18l-7.98-6.19a24.01 24.01 0 0 0 0 21.56l7.98-6.19z"/>
<path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
</svg>`;

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function shell(bodyHtml) {
  return `<!DOCTYPE html>
<html lang="en-IN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#FBFBFC">
<title>Sign in · Human or AI?</title>
<link rel="icon" type="image/png" href="${B}/brand/favicon.png">
<link rel="preload" href="${B}/brand/fonts/bricolage-600.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${B}/auth/auth.css?v=2">
</head>
<body class="auth-body">
<div class="aura" aria-hidden="true"></div>
<header class="auth-top">
  <img class="logo" src="${B}/brand/logo.svg" alt="BharatGen" width="1810" height="448">
</header>
<main class="auth-main">
  <div class="auth-stack">
    <p class="auth-title">Human or <span class="ul">AI?<svg viewBox="0 0 300 18" width="300" height="18" preserveAspectRatio="none" aria-hidden="true"><path fill="none" stroke="#F59222" stroke-width="5" stroke-linecap="round" d="M4 12 C 60 4, 120 16, 180 9 S 270 6, 296 10"/></svg></span></p>
    <div class="auth-card">${bodyHtml}</div>
  </div>
</main>
</body>
</html>`;
}

function loginPage(errorKey = '') {
  const err = errorKey && ERRORS[errorKey]
    ? `<div class="callout error" role="alert">${escapeHtml(ERRORS[errorKey])}</div>`
    : '';
  const google = GOOGLE_ENABLED
    ? `<a class="btn google-signin" href="${B}/auth/google">${GOOGLE_ICON}<span>Continue with Google</span></a>`
    : '';
  const authOr = GOOGLE_ENABLED ? '<p class="auth-or">or</p>' : '';
  const domains = [...ALLOWED_EMAIL_DOMAINS].sort().map((d) => `@${d}`).join(' or ');
  const sub = domains
    ? `<p class="sub">Open to ${escapeHtml(domains)} accounts.</p>`
    : '<p class="sub">Sign in to play Human or AI?</p>';
  return shell(`
<h1>Sign in</h1>
${sub}
${err}
${google}
${authOr}
<form class="auth-form" method="post" action="${B}/auth/otp/send">
  <input type="hidden" name="form_token" value="${formToken()}">
  <div class="field">
    <label for="otp-email">Email address</label>
    <input id="otp-email" type="email" name="email" inputmode="email" autocomplete="email" placeholder="name@company.com" maxlength="254" required>
  </div>
  <button class="btn primary" type="submit">Continue with email OTP</button>
</form>`);
}

function otpPage(email, errorKey = '', minutes = 15) {
  const err = errorKey && ERRORS[errorKey]
    ? `<div class="callout error" role="alert">${escapeHtml(ERRORS[errorKey])}</div>`
    : '';
  return shell(`
<h1>Check your email</h1>
${err}
<form class="auth-form" method="post" action="${B}/auth/otp/verify">
  <input type="hidden" name="form_token" value="${formToken()}">
  <p class="sub">We sent a 6-digit code to <strong>${escapeHtml(email)}</strong>. It works for ${minutes} minutes. Check spam if it is not there yet.</p>
  <div class="field">
    <label for="otp-code">Code</label>
    <input id="otp-code" class="code-input" name="code" placeholder="000000" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]*" maxlength="6" required>
  </div>
  <button class="btn primary" type="submit">Continue</button>
  <p class="code-links"><a href="${B}/login">Use a different address</a></p>
</form>`);
}

function noticePage(title, message, href = '/', action = 'Try again') {
  return shell(`
<h1>${escapeHtml(title)}</h1>
<p class="sub">${escapeHtml(message)}</p>
<p><a class="btn primary" href="${escapeHtml(href)}">${escapeHtml(action)}</a></p>`);
}

module.exports = { ERRORS, loginPage, otpPage, noticePage, escapeHtml };
