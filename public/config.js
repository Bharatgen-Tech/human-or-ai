// Game settings. Edit these without touching app.js.
window.GAME_CONFIG = {
  // Where answers are sent. '/api' works with server/server.js.
  // Point it at another backend once hosting is decided, or set to null to keep answers on the phone only.
  apiUrl: '/api',

  // Clips per game.
  gameLength: 10,

  // How many of those are AI, picked at random in this range so players can't count their way to a score.
  aiPerGame: [4, 6],

  // Score needed for the Voice Detective badge.
  badgeThreshold: 8,

  // Link used in the WhatsApp message. null means "this page's own address".
  shareUrl: null,

  // Name of the AI voice, as shown to players (BharatGen's text-to-speech model family).
  ttsName: 'Sooktam',
};
