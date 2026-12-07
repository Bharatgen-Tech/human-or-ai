/* Human or AI? Booth game. Plain JS, no build step. */
(function () {
  'use strict';

  const CFG = Object.assign({
    apiUrl: '/api',
    gameLength: 10,
    aiPerGame: [4, 6],
    badgeThreshold: 8,
    shareUrl: null,
    ttsName: 'Sooktam',
  }, window.GAME_CONFIG || {});

  const LS = {
    player: 'hoa_player_id',
    played: 'hoa_played',
    heard: 'hoa_heard_clips',
    queue: 'hoa_answer_queue',
  };

  const $ = (id) => document.getElementById(id);
  const el = {
    banner: $('placeholder-banner'),
    start: $('btn-start'), startErr: $('start-error'),
    qNum: $('q-num'), qTotal: $('q-total'), steps: $('steps'),
    play: $('btn-play'), wave: $('wave'), qHint: $('q-hint'),
    human: $('btn-human'), ai: $('btn-ai'),
    scoreNum: $('score-num'), scoreTotal: $('score-total'), msg: $('score-msg'), sub: $('score-sub'),
    badge: $('badge'), share: $('btn-share'), revealBtn: $('btn-reveal'), again: $('btn-again'), reveal: $('reveal'),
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

  function randInt(min, max) { return min + Math.floor(Math.random() * (max - min + 1)); }

  function show(screen) {
    document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-' + screen));
    window.scrollTo(0, 0);
  }

  const params = new URLSearchParams(location.search);
  const ref = (params.get('ref') || '').replace(/[^\w-]/g, '').slice(0, 40);
  const device = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) ? 'mobile' : 'desktop';

  let playerId = store(LS.player);
  if (!playerId) playerId = store(LS.player, uid());

  /* ---------- answer queue: saved on the phone first, sent when possible ---------- */

  const queue = {
    items: store(LS.queue) || [],
    busy: false,
    retryMs: 2000,
    timer: null,
    push(answer) {
      this.items.push(answer);
      store(LS.queue, this.items);
      this.flush();
    },
    async flush() {
      if (!CFG.apiUrl || this.busy || !this.items.length) return;
      if (navigator.onLine === false) return this.later();
      this.busy = true;
      const batch = this.items.slice(0, 20);
      try {
        const res = await fetch(CFG.apiUrl.replace(/\/$/, '') + '/answers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ answers: batch }),
          keepalive: true,
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        // Drop anything the server accepted (new or duplicate) or rejected as invalid; keep the rest.
        const done = new Set([].concat(data.accepted || [], data.rejected || []));
        this.items = this.items.filter((a) => !done.has(a.answer_id));
        store(LS.queue, this.items);
        this.retryMs = 2000;
        this.busy = false;
        if (this.items.length) this.flush();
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
  };
  window.addEventListener('online', () => queue.flush());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) queue.flush(); });

  /* ---------- clips ---------- */

  let manifest = [];
  const blobUrls = new Map(); // clip id -> object URL once preloaded

  // Picks this game's clips: a random number of AI clips within the configured range,
  // never two recordings of the same sentence, and clips the player hasn't heard yet first.
  function pickClips() {
    const heard = new Set(store(LS.heard) || []);
    const order = (list) => {
      const s = shuffle(list);
      return s.filter((c) => !heard.has(c.id)).concat(s.filter((c) => heard.has(c.id)));
    };
    const tts = order(manifest.filter((c) => c.source === 'tts'));
    const human = order(manifest.filter((c) => c.source === 'human'));
    const n = Math.min(CFG.gameLength, tts.length + human.length);
    let aiCount = randInt(CFG.aiPerGame[0], CFG.aiPerGame[1]);
    aiCount = Math.max(n - human.length, Math.min(aiCount, tts.length, n));

    const used = new Set();
    const take = (list, count) => {
      const out = [];
      for (const c of list) {
        if (out.length >= count) break;
        if (c.script && used.has(c.script)) continue;
        if (c.script) used.add(c.script);
        out.push(c);
      }
      return out;
    };
    let picked = take(tts, aiCount).concat(take(human, n - aiCount));
    // If sentence matching left us short, top up with any unused clip.
    if (picked.length < n) {
      const ids = new Set(picked.map((c) => c.id));
      picked = picked.concat(order(manifest).filter((c) => !ids.has(c.id)).slice(0, n - picked.length));
    }
    return shuffle(picked);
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
  audio.setAttribute('playsinline', '');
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
  audio.addEventListener('ended', () => { if (onAudioEnd) onAudioEnd(); });
  audio.addEventListener('error', () => { if (onAudioError) onAudioError(); });

  /* ---------- game ---------- */

  let game = null;

  function newGame() {
    const played = !!store(LS.played);
    game = {
      id: uid(),
      firstGame: !played,
      clips: pickClips(),
      answers: [],
      index: 0,
    };
    el.qTotal.textContent = game.clips.length;
    document.querySelectorAll('[data-count]').forEach((n) => { n.textContent = game.clips.length; });
    el.steps.innerHTML = game.clips.map(() => '<li></li>').join('');
    return preload(game.clips);
  }

  function setQuestionState(state) {
    // state: 'ready' | 'playing' | 'answerable'
    const q = game.q;
    el.play.classList.toggle('playing', state === 'playing');
    el.wave.classList.toggle('on', state === 'playing');
    el.play.classList.toggle('played', q.listened);
    el.play.setAttribute('aria-label', q.listened ? 'Play clip again' : 'Play clip');
    const canAnswer = q.listened || q.failed;
    el.human.disabled = !canAnswer;
    el.ai.disabled = !canAnswer;
  }

  function showQuestion() {
    const clip = game.clips[game.index];
    game.q = { clip, listened: false, failed: false, errors: 0, plays: 0, endedAt: null };
    el.qNum.textContent = game.index + 1;
    paintSteps();
    el.qHint.textContent = game.index === 0
      ? 'Tap to play. Listen to the whole clip, then choose.'
      : 'Playing the next clip…';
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
    const q = game.q;
    q.plays += 1;
    setQuestionState('playing');
    playClip(q.clip, {
      onEnd() {
        if (!q.listened) q.endedAt = performance.now();
        q.listened = true;
        el.qHint.textContent = 'Choose below. Tap ↻ to hear it again.';
        setQuestionState('answerable');
      },
      onError() {
        q.errors += 1;
        // Don't trap the player: after a second failure, let them answer anyway (flagged in the data).
        if (q.errors >= 2) q.failed = true;
        el.qHint.textContent = q.failed
          ? 'This clip won’t play. Take your best guess.'
          : 'The clip didn’t play. Tap to try again.';
        setQuestionState('ready');
      },
    });
  }

  function answer(guess) {
    const q = game.q;
    if (!q || q.answered || !(q.listened || q.failed)) return;
    q.answered = true;
    audio.pause();
    (guess === 'ai' ? el.ai : el.human).classList.add('picked');
    el.human.disabled = true;
    el.ai.disabled = true;

    const correct = (q.clip.source === 'tts') === (guess === 'ai');
    game.answers.push({ clip: q.clip, guess, correct });
    queue.push({
      answer_id: game.id + ':' + q.clip.id,
      player_id: playerId,
      game_id: game.id,
      first_game: game.firstGame,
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
    const heard = new Set(store(LS.heard) || []);
    heard.add(q.clip.id);
    store(LS.heard, Array.from(heard));

    game.index += 1;
    setTimeout(() => {
      if (game.index >= game.clips.length) return showScore();
      showQuestion();
      playCurrent();
    }, 280);
  }

  /* ---------- score ---------- */

  function showScore() {
    const total = game.answers.length;
    const score = game.answers.filter((a) => a.correct).length;
    const aiClips = game.answers.filter((a) => a.clip.source === 'tts');
    const fooled = aiClips.filter((a) => a.guess === 'human').length;

    const tts = CFG.ttsName;
    const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : n + ' times');
    const humansMissed = game.answers.filter((a) => a.clip.source === 'human' && a.guess === 'ai').length;
    game.index = game.clips.length;
    paintSteps();
    el.scoreNum.textContent = score;
    el.scoreTotal.textContent = total;

    if (score === total) {
      el.msg.textContent = 'A perfect score.';
      el.sub.textContent = `You spotted every ${tts} clip and every real voice.`;
    } else if (score >= CFG.badgeThreshold) {
      el.msg.textContent = 'Sharp ears.';
      el.sub.textContent = fooled
        ? `${tts} still fooled you ${times(fooled)}.`
        : `You spotted every ${tts} clip, but took ${humansMissed === 1 ? 'one real person' : humansMissed + ' real people'} for AI.`;
    } else if (fooled) {
      el.msg.textContent = `${tts} outdid your ears.`;
      el.sub.textContent = `You took ${tts} for a real person ${fooled} of ${aiClips.length} times.`;
    } else {
      el.msg.textContent = 'Real voices fooled you.';
      el.sub.textContent = `You spotted every ${tts} clip, but took ${humansMissed} real people for AI.`;
    }
    el.badge.hidden = score < CFG.badgeThreshold;

    const link = new URL(CFG.shareUrl || (location.origin + location.pathname));
    link.searchParams.set('ref', 'wa');
    const text = `I scored ${score}/${total} on Human or AI?, BharatGen's listening game. Can you tell a real voice from ${tts}, their AI voice? Try it: ${link.toString()}`;
    el.share.href = 'https://wa.me/?text=' + encodeURIComponent(text);

    el.reveal.hidden = true;
    el.revealBtn.hidden = false;
    renderReveal();

    store(LS.played, true);
    show('score');
    confetti(score >= CFG.badgeThreshold ? 260 : 160);
    queue.flush();
  }

  function renderReveal() {
    el.reveal.innerHTML = '';
    game.answers.forEach((a, i) => {
      const li = document.createElement('li');
      const isAi = a.clip.source === 'tts';
      const btn = document.createElement('button');
      btn.className = 'mini';
      btn.type = 'button';
      btn.textContent = '▶';
      btn.setAttribute('aria-label', 'Replay clip ' + (i + 1));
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

  /* ---------- confetti (tiny canvas, no library) ---------- */

  function confetti(count) {
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const cv = $('confetti');
    const ctx = cv.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    cv.width = innerWidth * dpr;
    cv.height = innerHeight * dpr;
    ctx.scale(dpr, dpr);
    const colors = ['#05539C', '#F59222', '#D6EAFB', '#E6E1D8', '#0A3D73', '#FCDDB8'];
    const bits = Array.from({ length: count }, () => ({
      x: innerWidth / 2 + (Math.random() - 0.5) * innerWidth * 0.3,
      y: innerHeight * 0.35,
      vx: (Math.random() - 0.5) * 12,
      vy: -Math.random() * 14 - 4,
      r: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.3,
      w: 6 + Math.random() * 6,
      h: 8 + Math.random() * 8,
      c: colors[(Math.random() * colors.length) | 0],
    }));
    const t0 = performance.now();
    (function frame(t) {
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      for (const b of bits) {
        b.vy += 0.35; b.vx *= 0.99; b.x += b.vx; b.y += b.vy; b.r += b.vr;
        ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(b.r);
        ctx.fillStyle = b.c; ctx.strokeStyle = 'rgba(0,0,0,.08)';
        ctx.fillRect(-b.w / 2, -b.h / 2, b.w, b.h);
        ctx.restore();
      }
      if (t - t0 < 3500) requestAnimationFrame(frame);
      else ctx.clearRect(0, 0, innerWidth, innerHeight);
    })(t0);
  }

  /* ---------- wiring ---------- */

  el.start.addEventListener('click', () => {
    // This tap unlocks audio on iOS: start the first clip inside it.
    show('question');
    showQuestion();
    playCurrent();
  });
  el.play.addEventListener('click', () => { if (!game.q.answered) playCurrent(); });
  el.human.addEventListener('click', () => answer('human'));
  el.ai.addEventListener('click', () => answer('ai'));
  el.revealBtn.addEventListener('click', () => {
    el.reveal.hidden = false;
    el.revealBtn.hidden = true;
    el.reveal.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  el.again.addEventListener('click', () => {
    audio.pause();
    el.start.disabled = true;
    el.start.textContent = 'Loading…';
    show('start');
    newGame().then(ready);
  });

  function ready() {
    el.start.disabled = false;
    el.start.innerHTML = 'Start listening <span aria-hidden="true">→</span>';
  }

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
    greet();
    fetch('clips/manifest.json', { cache: 'no-cache' })
      .then((r) => { if (!r.ok) throw new Error(); return r.json(); })
      .then((m) => {
        manifest = (m.clips || []).filter((c) => c && c.id && c.file && (c.source === 'tts' || c.source === 'human'));
        if (!manifest.length) throw new Error('no clips');
        if (m.placeholder) el.banner.hidden = false;
        // Enable Start once clips are loaded, or after 6 s anyway (they'll stream instead).
        return Promise.race([newGame(), new Promise((r) => setTimeout(r, 6000))]);
      })
      .then(ready)
      .catch(() => {
        el.start.textContent = 'Not available';
        el.startErr.hidden = false;
        el.startErr.textContent = 'Couldn’t load the game. Check your connection and refresh.';
      });
    queue.flush();
  }

  // Exposed for testing only.
  window.__hoa = { get game() { return game; }, queue };

  init();
})();
