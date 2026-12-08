// Game settings. Edit these without touching app.js.
window.GAME_CONFIG = {
  // Where names, answers and scores are sent. '/api' works on Vercel and with server/server.js.
  // Set to null to keep everything on this laptop only (names and the leaderboard then cover this laptop alone).
  apiUrl: '/api',

  // Clips per game, drawn at random from every clip in clips/manifest.json (human and AI mixed).
  gameLength: 10,

  // Score needed for the Voice Detective badge.
  badgeThreshold: 8,

  // Rows on the leaderboard.
  leaderboardSize: 10,

  // Name of the AI voice, as shown to players (BharatGen's text-to-speech model family).
  ttsName: 'Sooktam',
};
