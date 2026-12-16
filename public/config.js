// Game settings. Edit these without touching app.js.
window.GAME_CONFIG = {
  // Where names, answers and scores are sent. 'api' (relative) works on Vercel, with server/server.js,
  // and under a sub-path such as playground.bharatgen.com/human-or-ai/ (see BASE_PATH in DEPLOY-AWS.md).
  // Set to null to keep everything on this laptop only (names and the leaderboard then cover this laptop alone).
  apiUrl: 'api',

  // Clips per game: this many different voices, each as its human or AI version (see deck.js).
  gameLength: 10,

  // Score needed for the Voice Detective badge.
  badgeThreshold: 8,

  // Rows on the leaderboard.
  leaderboardSize: 10,

  // Name of the AI voice, as shown to players (BharatGen's text-to-speech model family).
  ttsName: 'Sooktam',

  // "Continue with Google" on the name screen, next to typing a name. Paste the OAuth client ID from
  // Google Cloud (APIs & Services > Credentials > OAuth client ID, type "Web application", with
  // https://human-or-ai-booth.vercel.app as an authorised JavaScript origin), and set the same value as
  // GOOGLE_CLIENT_ID in the Vercel project. Leave empty to offer typing a name only.
  googleClientId: '',
};
