/* Which voices each game gets. Used by app.js in the browser and by the tests in Node.

   Every clip has a "voice": a human recording and its AI twin (the same sentence read by Sooktam)
   share one. Voices are dealt from one deck shared by every laptop:
   - The server hands out positions in the deck in turn (POST /api/deal), so two games never get
     the same positions, even when they start at the same moment.
   - The deck is every voice in a random order (from a seed kept on the server). When it runs out,
     the next round is a new random order whose first half avoids the voices at the end of the
     round before. So a voice comes back at the earliest about half a deck later: with 100 voices
     and 10 per game, games within 4 of each other never share a voice in any form.
   - For each voice dealt, the game plays either the human or the AI version, chosen at random
     (about half and half per game), and the 10 are played in a random order.
   A clip's source never changes here: the human recording is always "human", the TTS always "tts". */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HoaDeck = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Seeded random numbers, so every laptop computes the same deck from the same seed.
  function seeded(str) {
    let h = 1779033703 ^ str.length;
    for (let i = 0; i < str.length; i++) {
      h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
      h = (h << 13) | (h >>> 19);
    }
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    let a = (h ^ (h >>> 16)) >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffle(arr, rand) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  // The deck: position -> voice id.
  function makeDeck(voiceIds, seed) {
    const ids = Array.from(new Set(voiceIds)).sort();
    const n = ids.length;
    const half = Math.floor(n / 2);
    const rounds = [];
    function round(r) {
      while (rounds.length <= r) {
        const i = rounds.length;
        let order = shuffle(ids, seeded(seed + ':' + i));
        if (i > 0 && half) {
          const tail = new Set(rounds[i - 1].slice(n - half));
          order = order.filter((v) => !tail.has(v)).concat(order.filter((v) => tail.has(v)));
        }
        rounds.push(order);
      }
      return rounds[r];
    }
    return {
      size: n,
      at(pos) { return round(Math.floor(pos / n))[pos % n]; },
    };
  }

  const decks = new Map();
  function deckFor(clips, seed) {
    const voices = clips.map(voiceOf);
    const key = seed + '|' + voices.length + '|' + voices.slice(0, 3).join(',');
    if (!decks.has(key)) decks.set(key, makeDeck(voices, seed));
    return decks.get(key);
  }

  // A clip with no voice id is a voice of its own.
  function voiceOf(clip) { return clip.voice || clip.id; }

  // How many voices there are (the most clips a game can have without repeating one).
  function voiceCount(clips) { return new Set(clips.map(voiceOf)).size; }

  // How many human clips this game gets: about half, give or take 2 (3 to 7 of 10).
  function humanTarget(count, rand) {
    const spread = [-2, -1, -1, 0, 0, 0, 1, 1, 2];
    const k = Math.round(count / 2) + spread[Math.floor(rand() * spread.length)];
    return Math.max(0, Math.min(count, k));
  }

  // The clips for one game: the voices at deck positions start .. start+count-1,
  // each as its human or AI version, in a random order. rand defaults to Math.random.
  function deal(clips, seed, start, count, rand) {
    rand = rand || Math.random;
    const deck = deckFor(clips, String(seed));
    count = Math.min(count, deck.size);
    const byVoice = new Map();
    for (const c of clips) {
      const v = voiceOf(c);
      if (!byVoice.has(v)) byVoice.set(v, {});
      byVoice.get(v)[c.source] = c;
    }
    const voices = [];
    for (let i = 0; i < count; i++) voices.push(byVoice.get(deck.at(start + i)));

    // Voices with only one version play that one; the rest are split to reach the target mix.
    const both = shuffle(voices.filter((v) => v.human && v.tts), rand);
    const onlyHuman = voices.filter((v) => v.human && !v.tts).length;
    let humans = Math.max(0, Math.min(both.length, humanTarget(count, rand) - onlyHuman));
    const picked = voices.map((v) => (v.human && v.tts ? null : v.human || v.tts));
    for (const v of both) {
      picked[voices.indexOf(v)] = humans > 0 ? v.human : v.tts;
      humans -= 1;
    }
    return shuffle(picked, rand);
  }

  return { deal, makeDeck, voiceCount, voiceOf, seeded, shuffle };
});
