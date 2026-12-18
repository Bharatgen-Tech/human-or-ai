/* Human or AI? Booth game for a laptop. Plain JS, no build step.
   Flow: name + leaderboard -> choose languages -> how to play -> 10 clips (timed) -> score and answers -> high score -> next player.
   Clips come from a deck shared by every laptop (deck.js), so neighbouring games never get the same voice.
   The clock starts when the first clip appears and stops at the last answer. */
(function () {
  'use strict';

  const CFG = Object.assign({
    apiUrl: 'api',
    gameLength: 10,
    badgeThreshold: 8,
    leaderboardSize: 10,
    ttsName: 'Sooktam',
    googleClientId: '',
  }, window.GAME_CONFIG || {});
  const API = CFG.apiUrl ? String(CFG.apiUrl).replace(/\/$/, '') : null;

  // Everything kept on the laptop, so nothing is lost if the network drops.
  const LS = {
    answers: 'hoa_answer_queue', // answers not yet sent
    jobs: 'hoa_jobs',            // name claims and scores not yet sent
    names: 'hoa_names',          // names already used on this laptop
    scores: 'hoa_scores',        // scores from this laptop, for the leaderboard while offline
    epoch: 'hoa_epoch',          // changes when the leaderboard is reset on the server
    deck: 'hoa_deck',            // this laptop's own deck, used only when the server can't be reached (positions per language)
  };

  const $ = (id) => document.getElementById(id);
  const el = {
    banner: $('placeholder-banner'), who: $('who'), whoName: $('who-name'),
    authUser: $('auth-user'), logout: $('btn-logout'), logoutScore: $('btn-logout-score'),
    form: $('name-form'), name: $('name-input'), start: $('btn-start'), nameErr: $('name-error'),
    board: $('board'), boardEmpty: $('board-empty'), boardLang: $('board-lang'),
    howtoName: $('howto-name'), go: $('btn-go'),
    langName: $('lang-name'), langGrid: $('lang-grid'), langCount: $('lang-count'), langGo: $('btn-lang-go'),
    langBack: $('btn-lang-back'),
    qNum: $('q-num'), qTotal: $('q-total'), steps: $('steps'), clock: $('clock'),
    play: $('btn-play'), wave: $('wave'), qHint: $('q-hint'),
    human: $('btn-human'), ai: $('btn-ai'), quit: $('btn-quit'),
    scoreName: $('score-name'), scoreNum: $('score-num'), scoreTotal: $('score-total'),
    msg: $('score-msg'), sub: $('score-sub'), scoreTime: $('score-time'), badge: $('badge'), reveal: $('reveal'), end: $('btn-end'),
    highEyebrow: $('high-eyebrow'), highTitle: $('high-title'), highNum: $('high-num'), highTotal: $('high-total'), highName: $('high-name'),
    highTime: $('high-time'), highLang: $('high-lang'), highYou: $('high-you'), challenge: $('btn-challenge'),
    share: $('btn-share'), quitDialog: $('quit-dialog'), googleWrap: $('google-wrap'), googleBtn: $('google-btn'),
  };

  /* ---------- small helpers ---------- */

  function store(key, val) {
    try {
      if (val === undefined) return JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify(val));
    } catch (e) { return null; }
    return val;
  }

  function uid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // m:ss.cc (minutes, seconds, hundredths). Same as formatTime in lib/core.js.
  function formatTime(ms) {
    const cs = Math.floor(Math.max(0, ms) / 10);
    const m = Math.floor(cs / 6000);
    const s = Math.floor((cs % 6000) / 100);
    return m + ':' + String(s).padStart(2, '0') + '.' + String(cs % 100).padStart(2, '0');
  }

  // Same rules as cleanName in lib/core.js: keep the two the same.
  const NAME_RE = /^[\p{L}\p{M}][\p{L}\p{M} .'’-]*$/u;
  function cleanName(raw) {
    if (typeof raw !== 'string') return null;
    let name = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
    if (!name || name.length > 24 || !NAME_RE.test(name)) return null;
    if (name === name.toLowerCase()) name = name.replace(/(^|[\s-])(\p{Ll})/gu, (m, a, b) => a + b.toUpperCase());
    const key = name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
    return key ? { name, key } : null;
  }

  function show(screen) {
    stopConfetti();
    document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-' + screen));
    document.body.dataset.screen = screen;
    el.who.hidden = !(game && (screen === 'howto' || screen === 'question'));
    window.scrollTo(0, 0);
  }
  const current = () => (document.querySelector('.screen.active') || {}).id;

  const params = new URLSearchParams(location.search);
  const ref = (params.get('ref') || '').replace(/[^\w-]/g, '').slice(0, 40);
  const device = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) ? 'mobile' : 'desktop';

  /* ---------- network ---------- */

  async function request(path, { method = 'GET', body, timeout = 5000 } = {}) {
    const ctl = window.AbortController ? new AbortController() : null;
    const t = ctl && setTimeout(() => ctl.abort(), timeout);
    try {
      return await fetch(API + path, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
        keepalive: method === 'POST',
        signal: ctl ? ctl.signal : undefined,
      });
    } finally { clearTimeout(t); }
  }

  // A list kept on the laptop and sent when possible, with backoff while the network is down.
  // send(items) returns the items it is done with; throwing means "try again later".
  function makeQueue(key, send) {
    return {
      items: store(key) || [],
      busy: false,
      retryMs: 2000,
      timer: null,
      save() { store(key, this.items); },
      push(item) { this.items.push(item); this.save(); this.flush(); },
      async flush() {
        if (!API || this.busy || !this.items.length) return;
        if (navigator.onLine === false) return this.later();
        this.busy = true;
        try {
          const done = await send(this.items.slice());
          this.items = this.items.filter((i) => !done.includes(i) && !done.some((d) => d.id && d.id === i.id));
          this.save();
          this.retryMs = 2000;
          this.busy = false;
          if (this.items.length && done.length) this.flush();
        } catch (e) {
          this.busy = false;
          this.later();
        }
      },
      later() {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.flush(), this.retryMs);
        this.retryMs = Math.min(this.retryMs * 2, 30000);
      },
      // Waits until everything is sent, or the time runs out.
      async settle(ms) {
        const until = Date.now() + ms;
        this.flush();
        while (this.items.length && Date.now() < until) await sleep(100);
        return !this.items.length;
      },
    };
  }

  const answers = makeQueue(LS.answers, async (items) => {
    const batch = items.slice(0, 20);
    const res = await request('/answers', { method: 'POST', body: { answers: batch } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    // Drop anything the server accepted (new or duplicate) or rejected as invalid; keep the rest.
    const ids = new Set([].concat(data.accepted || [], data.rejected || []));
    return batch.filter((a) => ids.has(a.answer_id));
  });

  // Name claims and scores, sent one at a time and in order.
  const jobs = makeQueue(LS.jobs, async (items) => {
    const job = items[0];
    const res = await request(job.path, { method: 'POST', body: job.body });
    if (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429)) return [job];
    throw new Error('HTTP ' + res.status);
  });

  window.addEventListener('online', () => { answers.flush(); jobs.flush(); });

  /* ---------- names and the leaderboard ---------- */

  const usedNames = () => store(LS.names) || {};
  // Set when the sign-in gate is on and this person is signed in (Google or email code). Then the server
  // knows who is playing, so the same person can play again under their own name, and each finished game
  // is saved as their next attempt. This laptop's own list of used names is skipped: it can't tell people apart.
  let signedIn = false;
  let authReady = Promise.resolve();
  const localScores = () => store(LS.scores) || [];

  // When the leaderboard is reset on the server, forget this laptop's copies too.
  function syncEpoch(epoch) {
    const prev = store(LS.epoch);
    if (prev !== null && prev !== epoch) {
      store(LS.names, {});
      store(LS.scores, []);
      jobs.items = [];
      jobs.save();
    }
    store(LS.epoch, epoch);
  }

  // Returns { result: 'ok' | 'taken' | 'invalid', name }, where name is how the name was first written.
  async function claimName(n, g) {
    const local = signedIn ? null : usedNames()[n.key];
    if (local) return { result: 'taken', name: local };
    const body = { name: n.name, player_id: g.playerId, game_id: g.id };
    if (API) {
      try {
        const res = await request('/players', { method: 'POST', body });
        if (res.status === 409) {
          const data = await res.json().catch(() => ({}));
          return { result: 'taken', name: data.name || n.name };
        }
        if (res.status === 400) return { result: 'invalid' };
        if (!res.ok) throw new Error('HTTP ' + res.status);
      } catch (e) {
        // Offline or the server is busy: this laptop's own list still stops repeats here,
        // and the claim is sent when the network is back.
        jobs.push({ id: 'claim:' + g.id, path: '/players', body });
      }
    }
    if (!signedIn) {
      const names = usedNames();
      names[n.key] = n.name;
      store(LS.names, names);
    }
    return { result: 'ok', name: n.name };
  }

  // The leaderboard from the server, plus any scores from this laptop it doesn't have yet.
  // The language a game was played in: its one language; none sent counts as English, several as 'mix'.
  // lib/core.js (gameLang) works this out the same way for the server's board.
  const gameLang = (langs) => (!langs || !langs.length ? 'en' : langs.length === 1 ? langs[0] : 'mix');
  const langLabel = (code) => (code === 'mix' ? 'Mixed' : HoaLanguages.info(code).name);

  // `lang`: one language's board (a code), or null for every language ranked together.
  async function loadBoard(meKey, lang) {
    let server = null;
    if (API) {
      try {
        const q = '?limit=50' + (meKey ? '&me=' + encodeURIComponent(meKey) : '') + (lang ? '&lang=' + encodeURIComponent(lang) : '');
        const res = await request('/leaderboard' + q, { timeout: 4000 });
        if (res.ok) server = await res.json();
      } catch (e) { /* offline: local scores only */ }
    }
    if (server && server.epoch != null) syncEpoch(String(server.epoch));
    // One row per name per language, as on the server.
    const rows = new Map();
    for (const r of (server ? server.top : [])) {
      const n = cleanName(r.name);
      const l = r.lang || 'en';
      if (n) rows.set(n.key + '|' + l, { name: r.name, key: n.key, lang: l, score: r.score, total: r.total, ms: r.ms, attempts: r.attempts || 1 });
    }
    const langs = new Set((server && server.langs ? server.langs : []).map((x) => x.code));
    // Add this laptop's scores the server hasn't got yet (all of them when the server can't be reached).
    const pending = new Set(jobs.items.filter((j) => j.path === '/scores').map((j) => j.body.game_id));
    let unsent = 0;
    for (const r of localScores()) {
      const l = gameLang(r.languages);
      const id = r.name_key + '|' + l;
      if (server && !pending.has(r.game_id)) continue;
      langs.add(l);
      if (lang && l !== lang) continue;
      const prev = rows.get(id);
      if (prev && (prev.score > r.score || (prev.score === r.score && prev.ms <= r.ms))) continue;
      if (!prev) unsent += 1;
      rows.set(id, { name: r.name, key: r.name_key, lang: l, score: r.score, total: r.total, ms: r.ms, attempts: prev ? prev.attempts + 1 : 1 });
    }
    const ranked = Array.from(rows.values()).sort((a, b) => (b.score - a.score) || (a.ms - b.ms));
    ranked.forEach((r, i) => { r.rank = i + 1; });
    let me = meKey ? ranked.find((r) => r.key === meKey) || null : null;
    // Further down than the 50 rows fetched, the server says where this player stands.
    if (!me && server && server.me) me = Object.assign({ key: meKey }, server.me);
    return { top: ranked, players: (server ? server.players : 0) + unsent, me, lang: lang || null, langs: [...langs] };
  }

  function renderBoard(board, highlightKey) {
    const tbody = el.board.tBodies[0];
    tbody.innerHTML = '';
    const rows = board.top.slice(0, CFG.leaderboardSize);
    for (const r of rows) {
      const tr = document.createElement('tr');
      if (r.rank === 1) tr.className = 'top';
      if (highlightKey && r.key === highlightKey) tr.className = 'me';
      for (const v of [r.rank, r.name, r.score + '/' + r.total, formatTime(r.ms)]) {
        const td = document.createElement('td');
        td.textContent = v;
        tr.appendChild(td);
      }
      // The name shortens itself (…) so the language and tries labels after it always show.
      const nm = document.createElement('span');
      nm.className = 'b-name';
      nm.textContent = r.name;
      tr.cells[1].replaceChildren(nm);
      if (!board.lang) { // on the all-languages board, every score says which language it was played in
        const tag = document.createElement('span');
        tag.className = 'b-lang';
        tag.textContent = langLabel(r.lang);
        tr.cells[1].appendChild(tag);
      }
      if (r.attempts > 1) {
        const tries = document.createElement('span');
        tries.className = 'tries';
        tries.textContent = r.attempts + ' tries';
        tr.cells[1].appendChild(tries);
      }
      tbody.appendChild(tr);
    }
    el.board.hidden = !rows.length;
    el.boardEmpty.hidden = !!rows.length;
    el.boardEmpty.textContent = board.lang
      ? `No ${langLabel(board.lang)} scores yet. The crown is up for grabs.`
      : 'No scores yet. The crown is up for grabs.';
    renderBoardLangs(board);
  }

  // The language picker above the board: "All languages", then each language that has scores, in the
  // order of the language list. The language being shown stays listed even before it has a score.
  let boardLang = '';
  function renderBoardLangs(board) {
    const have = new Set(board.langs);
    if (board.lang) have.add(board.lang);
    const codes = HoaLanguages.LIST.map((l) => l.code).filter((c) => have.has(c));
    codes.push(...[...have].filter((c) => c !== 'mix' && !HoaLanguages.isCode(c)).sort()); // codes the list doesn't know
    if (have.has('mix')) codes.push('mix');
    const want = ['', ...codes];
    const now = [...el.boardLang.options].map((o) => o.value);
    if (want.join(',') !== now.join(',')) {
      el.boardLang.innerHTML = '';
      for (const c of want) el.boardLang.add(new Option(c ? langLabel(c) : 'All languages', c));
    }
    el.boardLang.value = board.lang || '';
    el.boardLang.hidden = codes.length < 2; // one language so far: nothing to pick between
  }

  // Each board load gets a number, and only the newest one is drawn: a slow 20-second refresh that comes back
  // after the player has picked another language (or after a game) can't put the old board back.
  let boardSeq = 0;
  async function refreshStartBoard() {
    const mine = ++boardSeq;
    const board = await loadBoard(null, boardLang || null);
    if (mine === boardSeq) renderBoard(board);
  }

  /* ---------- clips ---------- */

  let manifest = { version: 'v0', clips: [] };
  const blobUrls = new Map(); // clip id -> object URL once preloaded
  // How many clips a game has: gameLength, or fewer if the chosen languages don't have that many voices.
  const gameSize = (langs) => Math.min(CFG.gameLength,
    HoaDeck.voiceCount(langs ? manifest.clips.filter((c) => langs.includes(HoaDeck.langOf(c))) : manifest.clips));

  // The clips for one game, from the language the player chose. Each language has its own
  // deck of voices: allocate() says how many voices each language gives this game, and the server hands out the next places
  // in each language's deck, so games started on different laptops at the same moment still get different voices.
  // If the server can't be reached, this laptop deals from its own decks (games on this laptop still never repeat soon).
  async function dealClips(langs) {
    const count = gameSize(langs);
    const takes = HoaDeck.allocate(HoaDeck.capacityByLanguage(manifest.clips, langs), count, Math.random, langs.includes('en') ? 'en' : null);
    if (API) {
      try {
        const res = await request('/deal', { method: 'POST', body: { version: manifest.version, takes }, timeout: 4000 });
        if (res.ok) {
          const d = await res.json();
          if (d.seed && d.starts && Object.keys(takes).every((c) => Number.isInteger(d.starts[c]))) {
            return { clips: HoaDeck.dealLanguages(manifest.clips, d.seed, d.starts, takes), deck: 'shared' };
          }
        }
      } catch (e) { /* offline: use this laptop's deck */ }
    }
    const local = store(LS.deck) || {};
    if (!local.seed) local.seed = uid();
    const pos = Object.assign({}, local.pos);
    const starts = {};
    for (const c of Object.keys(takes)) {
      const key = manifest.version + ':' + c;
      starts[c] = pos[key] || 0;
      pos[key] = starts[c] + takes[c];
    }
    local.pos = pos;
    store(LS.deck, local);
    return { clips: HoaDeck.dealLanguages(manifest.clips, 'local-' + local.seed, starts, takes), deck: 'local' };
  }

  // Fills the browser's cache with every clip, two at a time, so later games start at once
  // and still work if the network drops.
  function warmCache(clips) {
    const list = HoaDeck.shuffle(clips, Math.random).slice(0, 400); // 22 languages is a lot to cache: the first 400 will do
    const next = () => {
      const c = list.pop();
      if (!c) return;
      fetch('clips/' + c.file).then((r) => r.blob()).catch(() => {}).then(() => setTimeout(next, 100));
    };
    next(); next();
  }

  function preload(clips) {
    return Promise.all(clips.map((c) => {
      if (blobUrls.has(c.id)) return null;
      return fetch('clips/' + c.file)
        .then((r) => { if (!r.ok) throw new Error(); return r.blob(); })
        .then((b) => { blobUrls.set(c.id, URL.createObjectURL(b)); })
        .catch(() => { /* fall back to streaming the file directly */ });
    }));
  }

  const clipSrc = (c) => blobUrls.get(c.id) || 'clips/' + c.file;

  /* ---------- audio ---------- */

  const audio = new Audio();
  audio.preload = 'auto';
  let onAudioStart = null;
  let onAudioEnd = null;
  let onAudioError = null;

  function playClip(clip, { onStart, onEnd, onError } = {}) {
    audio.pause();
    onAudioStart = onStart || null;
    onAudioEnd = onEnd || null;
    onAudioError = onError || null;
    if (audio.dataset.clip !== clip.id) {
      audio.src = clipSrc(clip);
      audio.dataset.clip = clip.id;
    }
    audio.currentTime = 0;
    const p = audio.play();
    if (p && p.catch) p.catch(() => { if (onAudioError) onAudioError(); });
  }
  function stopAudio() { onAudioStart = null; onAudioEnd = null; onAudioError = null; audio.pause(); }
  audio.addEventListener('playing', () => { if (onAudioStart) onAudioStart(); });
  audio.addEventListener('ended', () => { if (onAudioEnd) onAudioEnd(); });
  audio.addEventListener('error', () => { if (onAudioError) onAudioError(); });

  /* ---------- game ---------- */

  let game = null;
  let clockTimer = null;

  function newGame(n) {
    return {
      id: uid(), playerId: uid(), name: n.name, key: n.key, clips: [], deck: null,
      answers: [], index: 0, q: null, started: false, startedAt: null, ms: null, saved: false, langs: null, picked: null,
    };
  }

  async function submitName(e) {
    e.preventDefault();
    if (el.start.disabled) return;
    const n = cleanName(el.name.value);
    if (!n) {
      return nameError(el.name.value.trim()
        ? 'Letters only, please, up to 24 of them.'
        : 'We need something to call you. Your first name works.');
    }
    busy(true, 'Checking…');
    // Know whether this person is signed in before checking the name (a few seconds at most).
    await Promise.race([authReady, new Promise((r) => setTimeout(r, 4000))]);
    const g = newGame(n);
    const { result, name: takenBy } = await claimName(n, g);
    busy(false);
    if (result === 'taken' || result === 'invalid') dropAccountName();
    if (result === 'taken') {
      return nameError(signedIn
        ? `Someone else already plays as ${takenBy}. Add your surname or an initial.`
        : `${takenBy} has already played. Each name gets one shot.`);
    }
    if (result === 'invalid') return nameError('Letters only, please, up to 24 of them.');
    begin(g);
  }

  function busy(on, text) {
    el.start.disabled = on;
    el.name.disabled = on;
    if (on) el.start.textContent = text;
    else el.start.innerHTML = playLabel();
  }

  // Signed in with a usable account name: play under it, without asking for a name again.
  let accountName = null;
  const playLabel = () => (accountName ? `Play as ${accountName.name} ` : 'Let’s play ') + '<span aria-hidden="true">→</span>';
  function applyAccountName() {
    document.body.classList.toggle('named', Boolean(accountName));
    if (!accountName) return;
    el.name.value = accountName.name;
    if (!el.start.disabled) el.start.innerHTML = playLabel();
    if (document.activeElement === el.name) el.start.focus();
  }
  // The account name didn't work (taken by someone else, say): bring the name box back so they can type another.
  function dropAccountName() {
    if (!accountName) return;
    accountName = null;
    document.body.classList.remove('named');
    if (!el.start.disabled) el.start.innerHTML = playLabel();
  }

  // The languages the manifest has clips for, in the usual order (English first).
  function availableLanguages() {
    const have = new Set(manifest.clips.map(HoaDeck.langOf));
    const known = HoaLanguages.LIST.filter((l) => have.has(l.code));
    const unknown = [...have].filter((c) => !HoaLanguages.isCode(c)).sort().map(HoaLanguages.info);
    return known.concat(unknown);
  }

  // The name is ours: let the player choose one language, then show the rules.
  // With clips in one language only, there is nothing to choose and the rules come straight away.
  function begin(g) {
    game = g;
    el.langName.textContent = g.name;
    el.howtoName.textContent = g.name;
    el.whoName.textContent = g.name;
    const langs = availableLanguages();
    if (langs.length <= 1) return startDeal(g, langs.map((l) => l.code));
    g.picked = new Set();
    renderLanguages(langs);
    show('lang');
  }

  function renderLanguages(langs) {
    el.langGrid.innerHTML = '';
    for (const l of langs) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'lang-chip';
      b.dataset.lang = l.code;
      b.setAttribute('aria-pressed', 'false');
      const native = document.createElement('span');
      native.className = 'l-native';
      native.lang = l.code;
      native.textContent = l.native;
      const name = document.createElement('span');
      name.className = 'l-name';
      name.textContent = l.name;
      b.append(native, name);
      b.addEventListener('click', () => toggleLanguage(l.code));
      el.langGrid.appendChild(b);
    }
    paintLanguages();
  }

  function toggleLanguage(code) {
    if (!game || !game.picked) return;
    const was = game.picked.has(code);
    game.picked.clear();
    if (!was) game.picked.add(code);
    paintLanguages();
  }

  // One language per game (Kritika, 16 Dec 2026): the player picks exactly one, English included.
  function paintLanguages() {
    const picked = game.picked;
    [...el.langGrid.children].forEach((b) => b.setAttribute('aria-pressed', picked.has(b.dataset.lang) ? 'true' : 'false'));
    const code = [...picked][0];
    el.langGo.disabled = !code;
    el.langGo.innerHTML = code ? 'Next <span aria-hidden="true">→</span>' : 'Pick a language';
    el.langCount.textContent = code
      ? `${HoaLanguages.info(code).name} it is. All ${gameSize([code])} voices will be in it.`
      : 'Tap the language you’d like to hear.';
  }

  function confirmLanguages() {
    if (!game || !game.picked || game.picked.size !== 1) return;
    startDeal(game, [...game.picked]);
  }

  // Deal this game's clips from the chosen languages and load them while the player reads the rules.
  function startDeal(g, langs) {
    g.langs = langs;
    el.go.disabled = true;
    el.go.textContent = 'Getting your voices…';
    show('howto');
    dealClips(langs)
      .then((d) => {
        if (game !== g) return null;
        g.clips = d.clips;
        g.deck = d.deck;
        el.qTotal.textContent = g.clips.length;
        el.steps.innerHTML = g.clips.map(() => '<li></li>').join('');
        setTimeout(() => { if (game === g) warmCache(manifest.clips.filter((c) => langs.includes(HoaDeck.langOf(c)))); }, 3000);
        return Promise.race([preload(g.clips), sleep(6000)]);
      })
      .then(() => {
        if (game !== g) return;
        el.go.disabled = false;
        el.go.innerHTML = 'Bring it on <span aria-hidden="true">→</span>';
        el.go.focus();
      });
  }

  /* ---------- Sign in with Google (shown only when googleClientId is set in config.js) ---------- */

  function setupGoogle() {
    if (!CFG.googleClientId || !API) return;
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.onload = () => {
      if (!window.google || !google.accounts || !google.accounts.id) return;
      google.accounts.id.initialize({
        client_id: CFG.googleClientId,
        callback: (r) => googleSignIn(r && r.credential),
        auto_select: false,
        cancel_on_tap_outside: true,
      });
      const width = Math.min(400, Math.max(240, el.form.getBoundingClientRect().width || 320));
      google.accounts.id.renderButton(el.googleBtn, { theme: 'outline', size: 'large', shape: 'pill', text: 'continue_with', width });
      el.googleWrap.hidden = false;
    };
    document.head.appendChild(script);
  }

  async function googleSignIn(credential) {
    if (!credential || current() !== 'screen-start' || el.start.disabled) return;
    clearNameError();
    busy(true, 'Signing in…');
    const g = newGame({ name: '', key: '' });
    let res = null;
    try {
      res = await request('/players', { method: 'POST', body: { google_credential: credential, player_id: g.playerId, game_id: g.id }, timeout: 8000 });
    } catch (e) { res = null; }
    busy(false);
    // The next player at this laptop must not be signed in as this one.
    if (window.google && google.accounts) google.accounts.id.disableAutoSelect();
    const data = res ? await res.json().catch(() => ({})) : {};
    if (!res) return nameError('Couldn’t reach Google just now. Type your name instead.');
    if (res.status === 409 && data.error === 'google_used') return nameError(`This Google account has already played${data.name ? ' as ' + data.name : ''}. One shot each.`);
    if (res.status === 409) return nameError(`${data.name || 'That name'} is taken. Type a different name instead.`);
    if (!res.ok || !data.name) return nameError('Google sign-in didn’t work. Type your name instead.');
    const n = cleanName(data.name);
    if (!n) return nameError('Google sign-in didn’t work. Type your name instead.');
    Object.assign(g, { name: n.name, key: n.key, google: true });
    const names = usedNames();
    names[n.key] = n.name;
    store(LS.names, names);
    begin(g);
  }

  function nameError(text) {
    el.nameErr.textContent = text;
    el.nameErr.hidden = false;
    el.name.setAttribute('aria-invalid', 'true');
    el.name.focus();
    el.name.select();
  }

  function clearNameError() {
    el.nameErr.hidden = true;
    el.name.removeAttribute('aria-invalid');
  }

  // The clock starts as soon as the first clip is on screen and runs, without pausing, until the last answer.
  function startGame() {
    if (!game || game.started || !game.clips.length) return;
    game.started = true;
    game.startedAt = performance.now();
    show('question');
    showQuestion();
    tick();
    clockTimer = setInterval(tick, 100);
    playCurrent(); // inside the click, so the browser allows sound
  }

  const clockNow = () => (game.startedAt === null ? 0 : performance.now() - game.startedAt);

  function tick() {
    if (game) el.clock.textContent = formatTime(game.ms !== null ? game.ms : clockNow());
  }

  function stopClock() {
    clearInterval(clockTimer);
    clockTimer = null;
    if (game && game.ms === null) game.ms = Math.round(clockNow());
    tick();
  }

  function setQuestionState(state) {
    // state: 'playing' | 'idle'. The answer buttons work at any time until the player answers.
    const q = game.q;
    el.play.classList.toggle('playing', state === 'playing');
    el.wave.classList.toggle('on', state === 'playing');
    el.play.classList.toggle('played', q.firstDone);
    el.play.setAttribute('aria-label', q.firstDone ? 'Play clip again' : 'Play clip');
    el.human.disabled = q.answered;
    el.ai.disabled = q.answered;
  }

  function showQuestion() {
    const clip = game.clips[game.index];
    game.q = {
      clip, started: false, firstDone: false, heardFull: false, failed: false, errors: 0, plays: 0,
      endedAt: null, answered: false, shownAt: clockNow(),
    };
    el.qNum.textContent = game.index + 1;
    paintSteps();
    el.qHint.textContent = 'Listening…';
    el.human.classList.remove('picked');
    el.ai.classList.remove('picked');
    setQuestionState('idle');
  }

  function paintSteps() {
    Array.from(el.steps.children).forEach((li, i) => {
      li.className = i < game.index ? 'done' : i === game.index ? 'now' : '';
    });
  }

  // The first play of a clip is over (it ended, the player replayed it, or it won't play).
  function firstPlayOver(q) {
    if (q.answered) return;
    q.firstDone = true;
  }

  function playCurrent() {
    const q = game && game.q;
    if (!q || q.answered) return;
    // Pressing play once the clip has started counts as a replay.
    if (q.started) firstPlayOver(q);
    q.plays += 1;
    el.qHint.textContent = q.firstDone ? 'Playing it again…' : 'Listening…';
    setQuestionState('playing');
    playClip(q.clip, {
      onStart() { q.started = true; },
      onEnd() {
        if (!q.heardFull) { q.heardFull = true; q.endedAt = performance.now(); }
        firstPlayOver(q);
        el.qHint.textContent = 'Now choose: Human or AI?';
        setQuestionState('idle');
      },
      onError() {
        q.errors += 1;
        // Don't trap the player: after a second failure, let them guess (flagged in the data).
        if (q.errors >= 2) { q.failed = true; firstPlayOver(q); }
        el.qHint.textContent = q.failed
          ? 'This clip won’t play. Take your best guess.'
          : 'The clip didn’t play. Click ▶ to try again.';
        setQuestionState('idle');
      },
    });
  }

  function answer(guess) {
    const q = game && game.q;
    if (!q || q.answered || !game.started) return;
    q.answered = true;
    stopAudio();
    (guess === 'ai' ? el.ai : el.human).classList.add('picked');
    setQuestionState('idle');

    const correct = (q.clip.source === 'tts') === (guess === 'ai');
    game.answers.push({ clip: q.clip, guess, correct });
    answers.push({
      answer_id: game.id + ':' + q.clip.id,
      player_id: game.playerId,
      player_name: game.name,
      game_id: game.id,
      first_game: true,
      position: game.index + 1,
      clip_id: q.clip.id,
      source: q.clip.source,
      guess,
      heard_full: q.heardFull,
      ms_to_answer: q.endedAt ? Math.round(performance.now() - q.endedAt) : null,
      clock_ms: Math.round(clockNow() - q.shownAt),
      replays: Math.max(0, q.plays - 1),
      answered_at: new Date().toISOString(),
      ref,
      device,
      lang: HoaDeck.langOf(q.clip),
    });

    game.index += 1;
    if (game.index >= game.clips.length) stopClock();
    setTimeout(() => {
      if (!game) return;
      if (game.index >= game.clips.length) return showScore();
      showQuestion();
      playCurrent();
    }, 280);
  }

  // Quit asks first. A quitter's name is freed, so they can come back and play again.
  function quit() {
    if (!game) return;
    if (el.quitDialog.showModal) {
      el.quitDialog.returnValue = '';
      el.quitDialog.showModal();
    } else if (window.confirm('Leaving so soon? Your score won’t be saved, but you can play again later.')) {
      quitNow();
    }
  }

  el.quitDialog.addEventListener('close', () => { if (el.quitDialog.returnValue === 'quit') quitNow(); });

  function quitNow() {
    if (!game) return;
    const g = game;
    stopAudio();
    clearInterval(clockTimer);
    clockTimer = null;
    const names = usedNames();
    delete names[g.key];
    store(LS.names, names);
    jobs.push({ id: 'release:' + g.id, path: '/release', body: { name: g.name, player_id: g.playerId, game_id: g.id } });
    game = null;
    goToStart();
  }

  /* ---------- score ---------- */

  function showScore() {
    const total = game.answers.length;
    const score = game.answers.filter((a) => a.correct).length;
    const aiClips = game.answers.filter((a) => a.clip.source === 'tts');
    const fooled = aiClips.filter((a) => a.guess === 'human').length;
    const humansMissed = game.answers.filter((a) => a.clip.source === 'human' && a.guess === 'ai').length;
    const tts = CFG.ttsName;
    const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : n + ' times');
    const people = (n) => (n === 1 ? 'one real person' : n + ' real people');
    game.score = score;
    paintSteps();

    el.scoreName.textContent = game.name;
    el.scoreNum.textContent = score;
    el.scoreTotal.textContent = total;
    el.scoreTime.textContent = formatTime(game.ms);

    if (score === total) {
      el.msg.textContent = 'Flawless. Are you even human?';
      el.sub.textContent = `Every voice, called right. ${tts} is taking notes.`;
    } else if (score >= CFG.badgeThreshold) {
      el.msg.textContent = 'Sharp ears. Annoyingly sharp.';
      el.sub.textContent = fooled
        ? `${tts} still slipped past you ${times(fooled)}.`
        : `You caught every ${tts} clip, but called ${people(humansMissed)} a robot. Rude.`;
    } else if (fooled) {
      el.msg.textContent = `${tts} got you. Good.`;
      el.sub.textContent = `You took ${tts} for a real person ${fooled} of ${aiClips.length} times. We’ll take that as a compliment.`;
    } else {
      el.msg.textContent = 'Plot twist: the humans fooled you.';
      el.sub.textContent = `You called ${people(humansMissed)} AI. They’d like a word.`;
    }
    el.badge.hidden = score < CFG.badgeThreshold;
    renderReveal();
    saveScore();
    if (isPhoneLayout()) prepareShareCard();

    show('score');
    confetti(score >= CFG.badgeThreshold ? 260 : 160);
    answers.flush();
  }

  function saveScore() {
    if (game.saved) return;
    game.saved = true;
    const rec = {
      name: game.name, name_key: game.key, player_id: game.playerId, game_id: game.id,
      score: game.score, total: game.answers.length, ms: game.ms,
      finished_at: new Date().toISOString(), ref, device, languages: game.langs || ['en'],
    };
    const list = localScores();
    list.push(rec);
    store(LS.scores, list.slice(-1000));
    jobs.push({ id: 'score:' + game.id, path: '/scores', body: rec });
  }

  function renderReveal() {
    el.reveal.innerHTML = '';
    game.answers.forEach((a, i) => {
      const li = document.createElement('li');
      li.className = a.correct ? 'ok' : 'no';
      const isAi = a.clip.source === 'tts';
      const btn = document.createElement('button');
      btn.className = 'mini';
      btn.type = 'button';
      btn.textContent = '▶';
      btn.setAttribute('aria-label', 'Play clip ' + (i + 1) + ' again');
      btn.addEventListener('click', () => {
        el.reveal.querySelectorAll('.mini').forEach((b) => { b.textContent = '▶'; });
        btn.textContent = '■';
        playClip(a.clip, { onEnd: () => { btn.textContent = '▶'; }, onError: () => { btn.textContent = '▶'; } });
      });
      const tag = document.createElement('span');
      tag.className = 'tag ' + (isAi ? 'ai' : 'human');
      const l = HoaLanguages.info(HoaDeck.langOf(a.clip));
      tag.textContent = `${i + 1}. ${isAi ? 'AI (' + CFG.ttsName + ')' : 'Human'}${game.langs && game.langs.length > 1 ? ' · ' + l.name : ''}`;
      const mark = document.createElement('span');
      mark.className = 'mark';
      mark.textContent = a.correct ? '😄' : '😢';
      mark.setAttribute('role', 'img');
      mark.setAttribute('aria-label', a.correct ? 'you got it right' : 'you got it wrong');
      li.append(btn, tag, mark);
      el.reveal.appendChild(li);
    });
  }

  // On a phone there's no next player waiting, so the score can be shared instead: as a picture of the
  // score card where the phone can share files (most can), else as a line of text.
  const shareText = (g) => `I scored ${g.score}/${g.answers.length} on Human or AI? in ${formatTime(g.ms)}. `
    + `Think you can tell ${CFG.ttsName} from a real person? 🎧`;
  const shareUrl = () => location.origin + location.pathname + '?ref=share';

  // Draws the score card as a 1080×1350 PNG (the 4:5 shape feeds and chats show whole).
  // Made as soon as the score shows, so tapping Share can open the share sheet straight away:
  // phones only allow it right after a tap, with no waiting in between.
  async function drawShareCard(g, msg, sub) {
    const W = 1080, H = 1350;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    const display = '"Bricolage Grotesque", system-ui, sans-serif';
    const body = '"Inter", system-ui, sans-serif';
    // The brand fonts and logo, but never more than 1.5 s of waiting: system fonts are fine too.
    const upTo = (p) => Promise.race([p, new Promise((r) => setTimeout(r, 1500))]).catch(() => {});
    await upTo(Promise.all([
      document.fonts.load(`700 100px ${display}`), document.fonts.load(`600 100px ${display}`),
      document.fonts.load(`500 40px ${body}`), document.fonts.load(`600 40px ${body}`), document.fonts.load(`400 40px ${body}`),
    ]));
    const logo = new Image(1810, 448); // the SVG has no size of its own, so Safari needs one to draw it
    logo.src = 'brand/logo-white.svg';
    const logoOk = await upTo(logo.decode().then(() => true));

    // Ground, saffron glow and the neel/kesar band, as on the card on screen.
    ctx.fillStyle = '#0A3D73';
    ctx.fillRect(0, 0, W, H);
    const glow = ctx.createRadialGradient(W * 0.92, H * 0.05, 0, W * 0.92, H * 0.05, W * 0.55);
    glow.addColorStop(0, 'rgba(245,146,34,.3)');
    glow.addColorStop(1, 'rgba(245,146,34,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#05539C'; ctx.fillRect(0, 0, W / 2, 16);
    ctx.fillStyle = '#F59222'; ctx.fillRect(W / 2, 0, W / 2, 16);

    const text = (t, x, y, font, color, align = 'center', spacing = 0) => {
      ctx.font = font; ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = 'alphabetic';
      if ('letterSpacing' in ctx) ctx.letterSpacing = spacing + 'px';
      ctx.fillText(t, x, y);
      if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
    };
    // Wraps t to lines no wider than max, centred; returns the y below the last line.
    const para = (t, y, font, color, max, lh) => {
      ctx.font = font;
      const lines = [];
      let line = '';
      for (const w of String(t).split(/\s+/).filter(Boolean)) {
        const tryLine = line ? line + ' ' + w : w;
        if (line && ctx.measureText(tryLine).width > max) { lines.push(line); line = w; } else line = tryLine;
      }
      if (line) lines.push(line);
      for (const l of lines.slice(0, 3)) { text(l, W / 2, y, font, color); y += lh; }
      return y;
    };

    if (logoOk) ctx.drawImage(logo, 90, 92, 90 * 1810 / 448, 90);
    text('Human or AI?', W - 90, 155, `600 46px ${display}`, '#FFFFFF', 'right');

    text(`${g.name}’s score`.toUpperCase(), W / 2, 380, `600 36px ${body}`, '#FFC27A', 'center', 4);

    // The score: the number with the hand-drawn saffron underline, then "/10" in a softer white.
    const num = String(g.score);
    const of = '/' + g.answers.length;
    ctx.font = `700 400px ${display}`;
    const nw = ctx.measureText(num).width;
    ctx.font = `700 170px ${display}`;
    const ow = ctx.measureText(of).width;
    const x0 = (W - nw - ow - 16) / 2;
    text(num, x0, 740, `700 400px ${display}`, '#FFFFFF', 'left');
    text(of, x0 + nw + 16, 740, `700 170px ${display}`, 'rgba(255,255,255,.6)', 'left');
    ctx.strokeStyle = '#F59222'; ctx.lineWidth = 18; ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x0 + 6, 790);
    ctx.bezierCurveTo(x0 + nw * 0.3, 770, x0 + nw * 0.6, 806, x0 + nw - 6, 782);
    ctx.stroke();

    let y = para(msg, 900, `700 62px ${display}`, '#FFFFFF', 900, 74);
    para(sub, y + 6, `400 38px ${body}`, 'rgba(255,255,255,.82)', 880, 52);

    // Time chip, and the Voice Detective badge when it was earned.
    const badge = g.score >= CFG.badgeThreshold;
    const chip = (x, w, label, strong) => {
      ctx.fillStyle = 'rgba(255,255,255,.12)';
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, 1130, w, 84, 42); else ctx.rect(x, 1130, w, 84);
      ctx.fill();
      ctx.font = `500 34px ${body}`;
      const lw = ctx.measureText(label + ' ').width;
      ctx.font = `600 34px ${body}`;
      const sw = ctx.measureText(strong).width;
      const tx = x + (w - lw - sw) / 2;
      text(label + ' ', tx, 1184, `500 34px ${body}`, 'rgba(255,255,255,.8)', 'left');
      text(strong, tx + lw, 1184, `600 34px ${body}`, '#FFFFFF', 'left');
    };
    if (badge) {
      chip(150, 340, 'Time', formatTime(g.ms));
      ctx.fillStyle = 'rgba(255,255,255,.95)';
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(530, 1130, 400, 84, 42); else ctx.rect(530, 1130, 400, 84);
      ctx.fill();
      ctx.fillStyle = '#F59222'; ctx.beginPath(); ctx.arc(576, 1172, 30, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#05539C'; ctx.beginPath(); ctx.arc(576, 1172, 24, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.arc(572, 1168, 9, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(579, 1175); ctx.lineTo(587, 1183); ctx.stroke();
      text('Voice Detective', 622, 1184, `600 36px ${display}`, '#0A3D73', 'left');
    } else {
      chip(W / 2 - 180, 360, 'Time', formatTime(g.ms));
    }

    text(`Can you tell ${CFG.ttsName} from a real person?`, W / 2, 1282, `500 32px ${body}`, 'rgba(255,255,255,.72)');
    text(location.host, W / 2, 1322, `600 30px ${body}`, '#FFC27A');

    return new Promise((resolve) => c.toBlob((b) => resolve(b), 'image/png'));
  }

  // Same test as the stylesheet uses to show Share instead of End game.
  const isPhoneLayout = () => !!(window.matchMedia
    && matchMedia('(hover: none) and (pointer: coarse), (max-width: 600px)').matches);

  function prepareShareCard() {
    if (!game || !el.share) return;
    const g = game;
    g.card = drawShareCard(g, el.msg.textContent, el.sub.textContent)
      .then((blob) => (blob ? new File([blob], `human-or-ai-${g.score}-of-${g.answers.length}.png`, { type: 'image/png' }) : null))
      .catch(() => null);
    g.card.then((f) => { g.cardFile = f; });
  }

  async function shareScore() {
    if (!game) return;
    const g = game;
    const text = shareText(g);
    const url = shareUrl();
    // No waiting here: phones only open the share sheet straight after a tap. If the picture isn't
    // ready yet (it takes well under a second), the text goes instead.
    const file = g.cardFile;
    const withPicture = !!(file && navigator.canShare && navigator.canShare({ files: [file] }));
    if (withPicture) {
      try { await navigator.share({ files: [file], title: 'Human or AI?', text: text + ' ' + url }); return; } catch (e) {
        if (e && e.name === 'AbortError') return;
      }
    } else if (navigator.share) {
      try { await navigator.share({ title: 'Human or AI?', text, url }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
    }
    window.open('https://wa.me/?text=' + encodeURIComponent(text + ' ' + url), '_blank', 'noopener');
  }

  /* ---------- high score ---------- */

  async function endGame() {
    if (!game) return;
    stopAudio();
    el.end.disabled = true;
    el.end.textContent = 'Saving…';
    await jobs.settle(3000); // let this score reach the server, so the board is up to date
    const lang = gameLang(game.langs);
    const board = await loadBoard(game.key, lang); // the score to beat is in the language just played
    boardLang = lang; // and the start screen's board opens on it for the next player
    boardSeq += 1; // a start-screen refresh still on its way is now out of date
    el.end.disabled = false;
    el.end.innerHTML = 'End game <span aria-hidden="true">→</span>';

    const mine = { name: game.name, key: game.key, score: game.score, total: game.answers.length, ms: game.ms };
    const top = board.top[0] || mine;
    // Signed-in players can play again, so the top row may be their own earlier, better game.
    const isTop = top.key === game.key && top.score === mine.score && top.ms === mine.ms;
    const ownCrown = top.key === game.key && !isTop;
    el.highTitle.textContent = isTop ? 'New high score! 👑' : 'The score to beat';
    el.highNum.textContent = top.score;
    el.highTotal.textContent = top.total;
    el.highName.textContent = top.name;
    el.highTime.textContent = formatTime(top.ms);
    el.highLang.textContent = langLabel(lang);
    el.highEyebrow.textContent = `${langLabel(lang)} leaderboard`;
    const rank = board.me ? board.me.rank : null;
    const place = rank ? ` That’s #${rank}.` : '';
    const tries = signedIn && board.me && board.me.attempts > 1 ? ` That’s ${board.me.attempts} games in ${langLabel(lang)}, best one kept.` : '';
    el.highYou.textContent = isTop
      ? `${game.name}, you’re on top in ${langLabel(lang)}. For now. Who dares to beat ${top.score}/${top.total}?`
      : `${game.name}, you scored ${mine.score}/${mine.total} in ${formatTime(mine.ms)}.${place}${tries}`
        + (ownCrown ? ` Your best, ${top.score}/${top.total}, still holds the crown.` : ' The crown is still up for grabs.');

    show('high');
    if (isTop) confetti(220);
    el.challenge.focus();
  }

  function goToStart() {
    stopAudio();
    game = null;
    el.form.reset();
    applyAccountName();
    clearNameError();
    show('start');
    (accountName ? el.start : el.name).focus();
    refreshStartBoard();
  }

  /* ---------- confetti (tiny canvas, no library) ---------- */

  function stopConfetti() {
    confettiRun += 1;
    const cv = $('confetti');
    cv.getContext('2d').clearRect(0, 0, cv.width, cv.height);
  }

  let confettiRun = 0;
  function confetti(count) {
    const run = ++confettiRun;
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const cv = $('confetti');
    const ctx = cv.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    cv.width = innerWidth * dpr;
    cv.height = innerHeight * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const colors = ['#05539C', '#F59222', '#D6EAFB', '#E6E1D8', '#0A3D73', '#FCDDB8'];
    const bits = Array.from({ length: count }, () => ({
      x: innerWidth / 2 + (Math.random() - 0.5) * innerWidth * 0.4,
      y: innerHeight * 0.35,
      vx: (Math.random() - 0.5) * 16,
      vy: -Math.random() * 16 - 4,
      r: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.3,
      w: 7 + Math.random() * 7,
      h: 9 + Math.random() * 9,
      c: colors[(Math.random() * colors.length) | 0],
    }));
    const t0 = performance.now();
    (function frame(t) {
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      for (const b of bits) {
        b.vy += 0.35; b.vx *= 0.99; b.x += b.vx; b.y += b.vy; b.r += b.vr;
        ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(b.r);
        ctx.fillStyle = b.c;
        ctx.fillRect(-b.w / 2, -b.h / 2, b.w, b.h);
        ctx.restore();
      }
      if (run === confettiRun && t - t0 < 3500) requestAnimationFrame(frame);
      else ctx.clearRect(0, 0, innerWidth, innerHeight);
    })(t0);
  }

  /* ---------- wiring ---------- */

  el.form.addEventListener('submit', submitName);
  el.name.addEventListener('input', clearNameError);
  el.go.addEventListener('click', startGame);
  el.play.addEventListener('click', playCurrent);
  el.human.addEventListener('click', () => answer('human'));
  el.ai.addEventListener('click', () => answer('ai'));
  el.quit.addEventListener('click', quit);
  el.langGo.addEventListener('click', confirmLanguages);
  el.langBack.addEventListener('click', quitNow); // the name is freed, as when quitting a game
  el.end.addEventListener('click', endGame);
  el.share.addEventListener('click', shareScore);
  el.challenge.addEventListener('click', goToStart);

  document.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.repeat) return;
    if (current() !== 'screen-question' || el.quitDialog.open) return;
    const k = e.key.toLowerCase();
    if (k === 'h') answer('human');
    else if (k === 'a') answer('ai');
    else if (k === 'r') playCurrent();
  });

  // Greeting chip cycles through greetings in Indian languages, quickly. Starts with Tamil.
  function greet() {
    const g = $('greet');
    if (!g || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
    const list = [['ta', 'வணக்கம்'], ['bn', 'নমস্কার'], ['te', 'నమస్కారం'], ['mr', 'नमस्कार'], ['gu', 'નમસ્તે'], ['kn', 'ನಮಸ್ಕಾರ'],
      ['ml', 'നമസ്കാരം'], ['hi', 'नमस्ते'], ['or', 'ନମସ୍କାର'], ['pa', 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ'], ['as', 'নমস্কাৰ'], ['en', 'Hello']];
    let i = 0;
    setInterval(() => {
      g.classList.add('out');
      setTimeout(() => {
        i = (i + 1) % list.length;
        g.lang = list[i][0];
        g.textContent = list[i][1];
        g.classList.remove('out');
      }, 160);
    }, 1000);
  }

  function setLogoutVisible(on) {
    if (el.logout) el.logout.hidden = !on;
    if (el.logoutScore) el.logoutScore.hidden = !on;
  }

  async function setupAuthChrome() {
    // Sign out stays visible until we know auth is off, so a failed /api/me cannot hide the only exit.
    setLogoutVisible(true);
    try {
      const res = await fetch((API || 'api') + '/me', { credentials: 'same-origin', cache: 'no-store' });
      if (res.status === 401) {
        window.location.href = 'login';
        return;
      }
      if (!res.ok) return;
      const me = await res.json();
      if (!me.auth_enabled) {
        setLogoutVisible(false);
        return;
      }
      if (!me.authenticated) {
        window.location.href = 'login';
        return;
      }
      if (el.authUser) {
        el.authUser.hidden = false;
        el.authUser.textContent = me.email || me.name || 'Signed in';
      }
      signedIn = true;
      // The account's first name goes on the board (Google gives one; email sign-in may not, and then the name box stays).
      // Skipped if the player has already started typing a name.
      const full = String(me.name || '').trim();
      if (!el.name.value.trim()) {
        accountName = cleanName(full.split(/\s+/)[0] || '');
        applyAccountName();
      }
      const note = $('name-note');
      if (note) note.textContent = accountName
        ? `Signed in as ${accountName.name}. Play as often as you like. Your best score goes on the leaderboard.`
        : 'Play as often as you like. Your best score goes on the leaderboard.';
    } catch {
      /* keep Sign out: the page is already behind the auth gate */
    }
  }

  function init() {
    document.querySelectorAll('[data-tts]').forEach((n) => { n.textContent = CFG.ttsName; });
    document.querySelectorAll('[data-badge]').forEach((n) => { n.textContent = CFG.badgeThreshold; });
    document.querySelectorAll('[data-count]').forEach((n) => { n.textContent = CFG.gameLength; });
    document.querySelectorAll('[data-board-size]').forEach((n) => { n.textContent = CFG.leaderboardSize; });
    greet();
    authReady = setupAuthChrome();
    setupGoogle();
    refreshStartBoard();
    // Keep the board fresh while the start screen waits for the next player (other laptops may be playing).
    setInterval(() => { if (current() === 'screen-start' && !document.hidden) refreshStartBoard(); }, 20000);
    el.boardLang.addEventListener('change', () => { boardLang = el.boardLang.value; refreshStartBoard(); });

    fetch('clips/manifest.json', { cache: 'no-cache' })
      .then((r) => { if (!r.ok) throw new Error(); return r.json(); })
      .then((m) => {
        const clips = (m.clips || []).filter((c) => c && c.id && c.file && (c.source === 'tts' || c.source === 'human'));
        if (!clips.length) throw new Error('no clips');
        manifest = { version: String(m.version || 'v0').replace(/[^\w-]/g, '').slice(0, 40) || 'v0', clips };
        if (m.placeholder) el.banner.hidden = false;
        document.querySelectorAll('[data-count]').forEach((x) => { x.textContent = gameSize(); });
      })
      .then(() => {
        el.name.disabled = false;
        el.start.disabled = false;
        el.start.innerHTML = playLabel();
        if (current() === 'screen-start') (accountName ? el.start : el.name).focus();
      })
      .catch(() => {
        el.start.textContent = 'Not available';
        el.nameErr.hidden = false;
        el.nameErr.textContent = 'Couldn’t load the game. Check the internet connection and refresh the page.';
      });
    answers.flush();
    jobs.flush();
  }

  // Exposed for testing only.
  window.__hoa = { get game() { return game; }, get manifest() { return manifest; }, answers, jobs, audio, cleanName };

  init();
})();
