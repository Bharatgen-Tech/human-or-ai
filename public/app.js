/* Human or AI? Booth game for a laptop. Plain JS, no build step.
   Flow: name + leaderboard -> how to play -> 10 clips (timed) -> score and answers -> high score -> next player. */
(function () {
  'use strict';

  const CFG = Object.assign({
    apiUrl: '/api',
    gameLength: 10,
    badgeThreshold: 8,
    leaderboardSize: 10,
    ttsName: 'Sooktam',
  }, window.GAME_CONFIG || {});
  const API = CFG.apiUrl ? String(CFG.apiUrl).replace(/\/$/, '') : null;

  // Everything kept on the laptop, so nothing is lost if the network drops.
  const LS = {
    answers: 'hoa_answer_queue', // answers not yet sent
    jobs: 'hoa_jobs',            // name claims and scores not yet sent
    names: 'hoa_names',          // names already used on this laptop
    scores: 'hoa_scores',        // scores from this laptop, for the leaderboard while offline
    epoch: 'hoa_epoch',          // changes when the leaderboard is reset on the server
  };

  const $ = (id) => document.getElementById(id);
  const el = {
    banner: $('placeholder-banner'), who: $('who'), whoName: $('who-name'),
    form: $('name-form'), name: $('name-input'), start: $('btn-start'), nameErr: $('name-error'),
    board: $('board'), boardEmpty: $('board-empty'), boardCount: $('board-count'),
    howtoName: $('howto-name'), go: $('btn-go'),
    qNum: $('q-num'), qTotal: $('q-total'), steps: $('steps'), clock: $('clock'),
    play: $('btn-play'), wave: $('wave'), qHint: $('q-hint'),
    human: $('btn-human'), ai: $('btn-ai'), quit: $('btn-quit'),
    scoreName: $('score-name'), scoreNum: $('score-num'), scoreTotal: $('score-total'),
    msg: $('score-msg'), sub: $('score-sub'), scoreTime: $('score-time'), badge: $('badge'), reveal: $('reveal'), end: $('btn-end'),
    highTitle: $('high-title'), highNum: $('high-num'), highTotal: $('high-total'), highName: $('high-name'),
    highTime: $('high-time'), highYou: $('high-you'), challenge: $('btn-challenge'),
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

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function formatTime(ms) {
    const tenths = Math.floor(Math.max(0, ms) / 100);
    const m = Math.floor(tenths / 600);
    const s = Math.floor((tenths % 600) / 10);
    return m + ':' + String(s).padStart(2, '0') + '.' + (tenths % 10);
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
    const local = usedNames()[n.key];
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
    const names = usedNames();
    names[n.key] = n.name;
    store(LS.names, names);
    return { result: 'ok', name: n.name };
  }

  // The leaderboard from the server, plus any scores from this laptop it doesn't have yet.
  async function loadBoard(meKey) {
    let server = null;
    if (API) {
      try {
        const q = '?limit=50' + (meKey ? '&me=' + encodeURIComponent(meKey) : '');
        const res = await request('/leaderboard' + q, { timeout: 4000 });
        if (res.ok) server = await res.json();
      } catch (e) { /* offline: local scores only */ }
    }
    if (server && server.epoch != null) syncEpoch(String(server.epoch));
    const rows = new Map();
    for (const r of (server ? server.top : [])) {
      const n = cleanName(r.name);
      if (n) rows.set(n.key, { name: r.name, key: n.key, score: r.score, total: r.total, ms: r.ms });
    }
    // Add this laptop's scores the server hasn't got yet (all of them when the server can't be reached).
    const pending = new Set(jobs.items.filter((j) => j.path === '/scores').map((j) => j.body.game_id));
    let unsent = 0;
    for (const r of localScores()) {
      if (rows.has(r.name_key) || (server && !pending.has(r.game_id))) continue;
      unsent += 1;
      rows.set(r.name_key, { name: r.name, key: r.name_key, score: r.score, total: r.total, ms: r.ms });
    }
    const ranked = Array.from(rows.values()).sort((a, b) => (b.score - a.score) || (a.ms - b.ms));
    ranked.forEach((r, i) => { r.rank = i + 1; });
    let me = meKey ? ranked.find((r) => r.key === meKey) || null : null;
    // Further down than the 50 rows fetched, the server says where this player stands.
    if (!me && server && server.me) me = Object.assign({ key: meKey }, server.me);
    return { top: ranked, players: (server ? server.players : 0) + unsent, me };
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
      tbody.appendChild(tr);
    }
    el.board.hidden = !rows.length;
    el.boardEmpty.hidden = !!rows.length;
    el.boardCount.textContent = board.players ? board.players + (board.players === 1 ? ' player' : ' players') : '';
  }

  async function refreshStartBoard() {
    renderBoard(await loadBoard(null));
  }

  /* ---------- clips ---------- */

  let manifest = [];
  const blobUrls = new Map(); // clip id -> object URL once preloaded

  // Ten clips drawn at random from all of them, human and AI mixed, in a random order.
  // (If two clips are the same sentence read by a person and by the AI, only one of them is used.)
  function pickClips() {
    const used = new Set();
    const out = [];
    for (const c of shuffle(manifest)) {
      if (out.length >= CFG.gameLength) break;
      if (c.script) {
        if (used.has(c.script)) continue;
        used.add(c.script);
      }
      out.push(c);
    }
    return out;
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
  let onAudioEnd = null;
  let onAudioError = null;

  function playClip(clip, { onEnd, onError } = {}) {
    audio.pause();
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
  function stopAudio() { onAudioEnd = null; onAudioError = null; audio.pause(); }
  audio.addEventListener('ended', () => { if (onAudioEnd) onAudioEnd(); });
  audio.addEventListener('error', () => { if (onAudioError) onAudioError(); });

  /* ---------- game ---------- */

  let game = null;
  let clockTimer = null;

  function newGame(n) {
    const clips = pickClips();
    return {
      id: uid(), playerId: uid(), name: n.name, key: n.key,
      clips, answers: [], index: 0, q: null, startedAt: null, ms: null, saved: false,
    };
  }

  async function submitName(e) {
    e.preventDefault();
    if (el.start.disabled) return;
    const n = cleanName(el.name.value);
    if (!n) {
      return nameError(el.name.value.trim()
        ? 'Please use letters only, up to 24 characters.'
        : 'Please type your first name to start.');
    }
    el.start.disabled = true;
    el.name.disabled = true;
    el.start.textContent = 'Checking…';
    const g = newGame(n);
    const { result, name: takenBy } = await claimName(n, g);
    el.start.disabled = false;
    el.name.disabled = false;
    el.start.innerHTML = 'Let’s play <span aria-hidden="true">→</span>';
    if (result === 'taken') return nameError(`${takenBy} has already played. Each name can play only once.`);
    if (result === 'invalid') return nameError('Please use letters only, up to 24 characters.');

    game = g;
    el.howtoName.textContent = n.name;
    el.whoName.textContent = n.name;
    el.qTotal.textContent = game.clips.length;
    el.steps.innerHTML = game.clips.map(() => '<li></li>').join('');
    show('howto');
    el.go.focus();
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

  // The clock starts as soon as the first question is on screen.
  function startGame() {
    if (!game || game.startedAt !== null) return;
    show('question');
    showQuestion();
    game.startedAt = performance.now();
    tick();
    clockTimer = setInterval(tick, 100);
    playCurrent(); // inside the click, so the browser allows sound
  }

  function tick() {
    if (!game || game.startedAt === null) return;
    el.clock.textContent = formatTime((game.ms !== null ? game.ms : performance.now() - game.startedAt));
  }

  function stopClock() {
    clearInterval(clockTimer);
    clockTimer = null;
    if (game && game.startedAt !== null && game.ms === null) game.ms = Math.round(performance.now() - game.startedAt);
    tick();
  }

  function setQuestionState(state) {
    // state: 'ready' | 'playing' | 'answerable'
    const q = game.q;
    el.play.classList.toggle('playing', state === 'playing');
    el.wave.classList.toggle('on', state === 'playing');
    el.play.classList.toggle('played', q.listened);
    el.play.setAttribute('aria-label', q.listened ? 'Play clip again' : 'Play clip');
    const canAnswer = (q.listened || q.failed) && !q.answered;
    el.human.disabled = !canAnswer;
    el.ai.disabled = !canAnswer;
  }

  function showQuestion() {
    const clip = game.clips[game.index];
    game.q = { clip, listened: false, failed: false, errors: 0, plays: 0, endedAt: null, answered: false };
    el.qNum.textContent = game.index + 1;
    paintSteps();
    el.qHint.textContent = 'Listening…';
    el.human.classList.remove('picked');
    el.ai.classList.remove('picked');
    setQuestionState('ready');
  }

  function paintSteps() {
    Array.from(el.steps.children).forEach((li, i) => {
      li.className = i < game.index ? 'done' : i === game.index ? 'now' : '';
    });
  }

  function playCurrent() {
    const q = game && game.q;
    if (!q || q.answered) return;
    q.plays += 1;
    el.qHint.textContent = 'Listening…';
    setQuestionState('playing');
    playClip(q.clip, {
      onEnd() {
        if (!q.listened) q.endedAt = performance.now();
        q.listened = true;
        el.qHint.textContent = 'Now choose: Human or AI?';
        setQuestionState('answerable');
      },
      onError() {
        q.errors += 1;
        // Don't trap the player: after a second failure, let them answer anyway (flagged in the data).
        if (q.errors >= 2) q.failed = true;
        el.qHint.textContent = q.failed
          ? 'This clip won’t play. Take your best guess.'
          : 'The clip didn’t play. Click to try again.';
        setQuestionState('ready');
      },
    });
  }

  function answer(guess) {
    const q = game && game.q;
    if (!q || q.answered || !(q.listened || q.failed)) return;
    q.answered = true;
    stopAudio();
    (guess === 'ai' ? el.ai : el.human).classList.add('picked');
    el.human.disabled = true;
    el.ai.disabled = true;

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
      heard_full: q.listened,
      ms_to_answer: q.endedAt ? Math.round(performance.now() - q.endedAt) : null,
      replays: Math.max(0, q.plays - 1),
      answered_at: new Date().toISOString(),
      ref,
      device,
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

  function quit() {
    if (!game) return;
    if (!window.confirm(`End ${game.name}’s game now? The score won’t be saved, and the name can’t be used again.`)) return;
    stopAudio();
    clearInterval(clockTimer);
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
      el.msg.textContent = 'A perfect score.';
      el.sub.textContent = `You spotted every ${tts} clip and every real voice.`;
    } else if (score >= CFG.badgeThreshold) {
      el.msg.textContent = 'Sharp ears.';
      el.sub.textContent = fooled
        ? `${tts} still fooled you ${times(fooled)}.`
        : `You spotted every ${tts} clip, but took ${people(humansMissed)} for AI.`;
    } else if (fooled) {
      el.msg.textContent = `${tts} outdid your ears.`;
      el.sub.textContent = `You took ${tts} for a real person ${fooled} of ${aiClips.length} times.`;
    } else {
      el.msg.textContent = 'Real voices fooled you.';
      el.sub.textContent = `You spotted every ${tts} clip, but took ${people(humansMissed)} for AI.`;
    }
    el.badge.hidden = score < CFG.badgeThreshold;
    renderReveal();
    saveScore();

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
      finished_at: new Date().toISOString(), ref, device,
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
      const mid = document.createElement('div');
      const tag = document.createElement('span');
      tag.className = 'tag ' + (isAi ? 'ai' : 'human');
      tag.textContent = `${i + 1}. ${isAi ? CFG.ttsName + ' (AI)' : 'Real person'}`;
      const yours = document.createElement('span');
      yours.className = 'yours';
      yours.textContent = 'You said ' + (a.guess === 'ai' ? 'AI' : 'human');
      mid.append(tag, yours);
      const mark = document.createElement('span');
      mark.className = 'mark ' + (a.correct ? 'ok' : 'no');
      mark.textContent = a.correct ? '✓' : '✗';
      mark.setAttribute('aria-label', a.correct ? 'correct' : 'wrong');
      li.append(btn, mid, mark);
      el.reveal.appendChild(li);
    });
  }

  /* ---------- high score ---------- */

  async function endGame() {
    if (!game) return;
    stopAudio();
    el.end.disabled = true;
    el.end.textContent = 'Saving…';
    await jobs.settle(3000); // let this score reach the server, so the board is up to date
    const board = await loadBoard(game.key);
    el.end.disabled = false;
    el.end.innerHTML = 'End game <span aria-hidden="true">→</span>';

    const mine = { name: game.name, key: game.key, score: game.score, total: game.answers.length, ms: game.ms };
    const top = board.top[0] || mine;
    const isTop = top.key === game.key;
    el.highTitle.textContent = isTop ? 'New high score!' : 'High score to beat';
    el.highNum.textContent = top.score;
    el.highTotal.textContent = top.total;
    el.highName.textContent = top.name;
    el.highTime.textContent = formatTime(top.ms);
    const rank = board.me ? board.me.rank : null;
    const place = rank ? ` That puts you #${rank} of ${board.players}.` : '';
    el.highYou.textContent = isTop
      ? `${game.name}, you’re top of the leaderboard. Who can beat ${top.score}/${top.total}?`
      : `${game.name}, you scored ${mine.score}/${mine.total} in ${formatTime(mine.ms)}.${place}`;

    show('high');
    if (isTop) confetti(220);
    el.challenge.focus();
  }

  function goToStart() {
    stopAudio();
    game = null;
    el.form.reset();
    clearNameError();
    show('start');
    el.name.focus();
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
  el.end.addEventListener('click', endGame);
  el.challenge.addEventListener('click', goToStart);

  document.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.repeat) return;
    if (current() !== 'screen-question') return;
    const k = e.key.toLowerCase();
    if (k === 'h') answer('human');
    else if (k === 'a') answer('ai');
    else if (k === 'r') playCurrent();
  });

  // Greeting chip cycles through the same greetings as bharatgen.com.
  function greet() {
    const g = $('greet');
    if (!g || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
    const list = [['hi', 'नमस्ते'], ['en', 'Hello'], ['bn', 'নমস্কার'], ['te', 'నమస్కారం'], ['mr', 'नमस्कार'], ['ta', 'வணக்கம்'],
      ['gu', 'નમસ્તે'], ['kn', 'ನಮಸ್ಕಾರ'], ['ml', 'നമസ്കാരം'], ['or', 'ନମସ୍କାର'], ['pa', 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ'], ['as', 'নমস্কাৰ']];
    let i = 0;
    setInterval(() => {
      g.classList.add('out');
      setTimeout(() => {
        i = (i + 1) % list.length;
        g.lang = list[i][0];
        g.textContent = list[i][1];
        g.classList.remove('out');
      }, 300);
    }, 2200);
  }

  function init() {
    document.querySelectorAll('[data-tts]').forEach((n) => { n.textContent = CFG.ttsName; });
    document.querySelectorAll('[data-badge]').forEach((n) => { n.textContent = CFG.badgeThreshold; });
    document.querySelectorAll('[data-count]').forEach((n) => { n.textContent = CFG.gameLength; });
    document.querySelectorAll('[data-board-size]').forEach((n) => { n.textContent = CFG.leaderboardSize; });
    greet();
    refreshStartBoard();
    // Keep the board fresh while the start screen waits for the next player (other laptops may be playing).
    setInterval(() => { if (current() === 'screen-start' && !document.hidden) refreshStartBoard(); }, 20000);

    fetch('clips/manifest.json', { cache: 'no-cache' })
      .then((r) => { if (!r.ok) throw new Error(); return r.json(); })
      .then((m) => {
        manifest = (m.clips || []).filter((c) => c && c.id && c.file && (c.source === 'tts' || c.source === 'human'));
        if (!manifest.length) throw new Error('no clips');
        if (m.placeholder) el.banner.hidden = false;
        const n = Math.min(CFG.gameLength, manifest.length);
        document.querySelectorAll('[data-count]').forEach((x) => { x.textContent = n; });
        // Load every clip up front (they are small), or give up waiting after 8 s and stream instead.
        return Promise.race([preload(manifest), sleep(8000)]);
      })
      .then(() => {
        el.name.disabled = false;
        el.start.disabled = false;
        el.start.innerHTML = 'Let’s play <span aria-hidden="true">→</span>';
        if (current() === 'screen-start') el.name.focus();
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
  window.__hoa = { get game() { return game; }, answers, jobs, audio, cleanName };

  init();
})();
