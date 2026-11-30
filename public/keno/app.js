'use strict';

(function () {
  const t = (key, vars) => window.I18n.t(key, vars);
  const $ = (id) => document.getElementById(id);

  const tg = window.Telegram && window.Telegram.WebApp;
  if (tg) {
    try {
      tg.ready();
      tg.expand();
      if (tg.setHeaderColor) tg.setHeaderColor('#07050c');
      if (tg.setBackgroundColor) tg.setBackgroundColor('#07050c');
      if (tg.disableVerticalSwipes) tg.disableVerticalSwipes();
    } catch (err) {
      /* older Telegram clients */
    }
  }

  const params = new URLSearchParams(location.search);
  const devMode = params.get('dev') === '1';

  const K = {
    token: '',
    me: null,
    config: { minBet: 10, maxBet: 500, maxPicks: 10 },
    betMs: 30000,
    modes: { straight: {}, hitall: {}, against: {}, halves: {} },
    mode: 'straight',
    side: 'top',
    picks: new Set(),
    drawn: [],
    amount: 10,
    busy: false,
    round: null,
    offset: 0,
    order: null,
    ticket: null,
    last: null,
    revealTimer: 0,
    revealBase: 0,
    drawRound: 0,
    shownRound: 0,
    clearedRound: 0,
    resultDraw: null,
    solved: false,
    loadingTicket: false,
  };

  const clock = (ms) => {
    const total = Math.max(0, Math.ceil(Number(ms) / 1000));
    return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
  };

  const fmt = (n) => Math.max(0, Math.round(Number(n) || 0)).toLocaleString('en-US');
  const mult = (n) => (Number(n) >= 10 ? fmt(n) : String(Number(n).toFixed(2)).replace(/\.?0+$/, ''));

  /* ------------------------------- identity ------------------------------- */

  function devIdentity() {
    let devId = '';
    try {
      devId = localStorage.getItem('tb_dev_id') || '';
      if (!devId) {
        devId = Math.random().toString(36).slice(2, 10);
        localStorage.setItem('tb_dev_id', devId);
      }
    } catch (err) {
      devId = 'local';
    }

    // Browser play: ?name= wins, then the Telegram profile, then a generic name.
    let name = (params.get('name') || '').trim();
    if (!name && tg && tg.initDataUnsafe && tg.initDataUnsafe.user) {
      const u = tg.initDataUnsafe.user;
      name =
        [u.first_name, u.last_name].filter(Boolean).join(' ').trim() ||
        String(u.username || '').trim();
    }
    if (!name) name = 'Local Player';

    return { devId, name };
  }

  async function api(path, body) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (K.token) headers.Authorization = 'Bearer ' + K.token;
    const res = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data = {};
    try {
      data = await res.json();
    } catch (err) {
      /* empty body */
    }
    if (!res.ok) {
      let text = data.error || 'Request failed (' + res.status + ')';
      if (data.code) {
        const translated = t('err.' + data.code);
        if (translated && translated !== 'err.' + data.code) text = translated;
      }
      const error = new Error(text);
      error.status = res.status;
      error.code = data.code;
      throw error;
    }
    return data;
  }

  async function signIn() {
    const identity = devIdentity();
    const payload = {
      initData: (tg && tg.initData) || '',
      devId: identity.devId,
      devName: identity.name,
    };
    if (devMode) payload.devBypass = true;
    try {
      const data = await api('/api/auth/telegram', payload);
      K.token = data.token;
      K.me = data.user;
      paintWallet();
    } catch (err) {
      K.token = '';
      K.me = null;
      msg(err.message, 'bad');
      paintWallet();
    }
  }

  /* -------------------------------- wallet -------------------------------- */

  function paintWallet() {
    $('walletAmount').textContent = fmt(K.me ? K.me.balance : 0);
    $('walletChip').href = devMode ? '/?wallet=1&dev=1' : '/?wallet=1';
  }

  async function refreshMe() {
    if (!K.token) return;
    try {
      const data = await api('/api/me');
      K.me = data.user;
      paintWallet();
    } catch (err) {
      /* keep the last known balance */
    }
  }

  /* --------------------------------- grid --------------------------------- */

  function buildGrid() {
    const grid = $('grid');
    const cells = [];
    for (let n = 1; n <= 80; n++) {
      cells.push(`<button class="cell" type="button" role="gridcell" data-n="${n}">${n}</button>`);
    }
    grid.innerHTML = cells.join('');
    grid.addEventListener('click', function (event) {
      const cell = event.target.closest('.cell');
      if (!cell) return;
      togglePick(Number(cell.dataset.n));
    });
  }

  function bounds() {
    if (K.mode === 'hitall') return { min: 2, max: Math.min(7, K.config.maxPicks) };
    if (K.mode === 'against') return { min: 8, max: K.config.maxPicks };
    if (K.mode === 'halves') return { min: 0, max: 0 };
    return { min: 1, max: K.config.maxPicks };
  }

  // The ticket is final once it is placed: the server already stored those picks.
  function locked() {
    if (K.busy) return true;
    if (K.round && K.round.phase === 'drawing') return true;
    return !!(K.ticket && K.round && K.ticket.roundNo === K.round.no);
  }

  function togglePick(n) {
    if (K.mode === 'halves' || locked()) return;
    if (K.picks.has(n)) {
      K.picks.delete(n);
    } else {
      if (K.picks.size >= bounds().max) {
        msg(t('keno.maxPicks', { max: bounds().max }), 'bad');
        return;
      }
      K.picks.add(n);
    }
    K.drawn = [];
    paintCells();
    paintPicks();
    msg('');
  }

  function paintCells() {
    const cells = $('grid').children;
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      const n = Number(cell.dataset.n);
      const picked = K.picks.has(n);
      const drawn = K.drawn.includes(n);
      cell.disabled = locked();
      cell.classList.toggle('picked', picked);
      cell.classList.toggle('drawn', drawn && !picked);
      cell.classList.toggle('hit', picked && drawn);
      cell.classList.toggle('miss', picked && K.drawn.length > 0 && !drawn);
    }
  }

  // A number that just came out of the blower flashes so the eye catches it.
  function popCells(numbers) {
    if (!numbers || !numbers.length) return;
    const cells = $('grid').children;
    numbers.forEach(function (n) {
      const cell = cells[n - 1];
      if (!cell) return;
      cell.classList.remove('reveal');
      void cell.offsetWidth;
      cell.classList.add('reveal');
    });
  }

  // A fresh round starts with an empty ticket: nothing carries over from the last game.
  function clearBoard() {
    K.picks.clear();
    K.drawn = [];
    paintPicks();
    paintCells();
  }

  function paintPicks() {
    const b = bounds();
    $('pickCount').textContent =
      K.mode === 'halves' ? t('keno.halvesTag') : t('keno.pickCount', { n: K.picks.size, max: b.max });
    $('grid').hidden = K.mode === 'halves';
    $('halves').hidden = K.mode !== 'halves';
    paintModes();
    paintPaytable();
  }

  function paintModes() {
    const labels = {
      straight: 'keno.modeStraight',
      hitall: 'keno.modeHitAll',
      against: 'keno.modeAgainst',
      halves: 'keno.modeHalves',
    };
    Array.prototype.forEach.call($('modes').querySelectorAll('.mode-btn'), function (btn) {
      btn.classList.toggle('active', btn.dataset.mode === K.mode);
      btn.textContent = t(labels[btn.dataset.mode]);
      // Bet Against needs at least 8 picks; hide it when the admin lowers the limit.
      if (btn.dataset.mode === 'against') btn.disabled = K.config.maxPicks < 8;
    });
    Array.prototype.forEach.call($('halfChoices').querySelectorAll('button'), function (btn) {
      btn.classList.toggle('active', btn.dataset.side === K.side);
    });
    const hints = {
      straight: 'keno.hintStraight',
      hitall: 'keno.hintHitAll',
      against: 'keno.hintAgainst',
      halves: 'keno.hintHalves',
    };
    $('modeHint').textContent = t(hints[K.mode]);
  }

  function paintPaytable() {
    const list = $('paytable');
    $('payTag').textContent = '';

    if (K.mode === 'halves') {
      $('payTag').textContent = t('keno.halvesTag');
      list.innerHTML = ['top', 'even', 'bottom']
        .map(
          (side) =>
            `<li class="${side === K.side ? 'sel' : ''}"><span>${t('keno.' + side)}</span><b>${mult(
              K.modes.halves[side] || 0
            )}x</b></li>`
        )
        .join('');
      return;
    }

    if (K.mode === 'hitall') {
      const m = K.modes.hitall[K.picks.size];
      $('payTag').textContent = t('keno.picksTag', { n: K.picks.size });
      list.innerHTML =
        K.picks.size >= 2 && m
          ? `<li><span>${t('keno.allHit', { n: K.picks.size })}</span><b>${mult(m)}x</b></li>`
          : `<li class="empty">${t('keno.payEmpty')}</li>`;
      return;
    }

    if (K.mode === 'against') {
      const m = K.modes.against[K.picks.size];
      $('payTag').textContent = t('keno.picksTag', { n: K.picks.size });
      list.innerHTML =
        K.picks.size >= 8 && m
          ? `<li><span>${t('keno.noneHit', { n: K.picks.size })}</span><b>${mult(m)}x</b></li>`
          : `<li class="empty">${t('keno.payEmpty')}</li>`;
      return;
    }

    const table = K.modes.straight[String(K.picks.size)] || K.modes.straight[K.picks.size];
    $('payTag').textContent = K.picks.size ? t('keno.picksTag', { n: K.picks.size }) : '';
    if (!table) {
      list.innerHTML = `<li class="empty">${t('keno.payEmpty')}</li>`;
      return;
    }
    list.innerHTML = Object.keys(table)
      .map(Number)
      .sort((a, b) => a - b)
      .map(
        (hits) =>
          `<li><span>${t('keno.match', { n: hits })}</span><b>${mult(table[hits])}x</b></li>`
      )
      .join('');
  }

  /* -------------------------------- controls ------------------------------- */

  function paintControls() {
    $('limits').textContent = t('keno.limits', {
      min: fmt(K.config.minBet),
      max: fmt(K.config.maxBet),
    });
    const placed = !!(K.ticket && K.round && K.ticket.roundNo === K.round.no);
    const drawing = !!(K.round && K.round.phase === 'drawing');
    $('drawBtn').textContent = placed ? t('keno.ticketPlaced') : t('keno.placeBet');
    $('drawBtn').classList.toggle('placed', placed);
    $('drawBtn').disabled = K.busy || drawing || placed;
    $('quickPick').textContent = t('keno.quickPick');
    $('clearPicks').textContent = t('keno.clear');

    const quick = $('quick');
    // The four stake tiles every game shares.
    const values = [10, 20, 50, 100].filter((v) => v >= K.config.minBet && v <= K.config.maxBet);
    quick.innerHTML = values
      .map(
        (v) =>
          `<button type="button" data-amount="${v}" class="${Number(K.amount) === v ? 'active' : ''}">${fmt(v)}</button>`
      )
      .join('');
  }

  function msg(text, kind) {
    const box = $('result');
    box.textContent = text || '';
    if (kind) box.setAttribute('data-kind', kind);
    else box.removeAttribute('data-kind');
  }

  /* --------------------------------- music -------------------------------- */

  /**
   * Smooth Ethiopian jazz (tezeta) built on the fly with WebAudio: a slow
   * minor-pentatonic loop, soft electric-piano chords, a round walking bass,
   * brushed offbeats and a krar-like phrase. Nothing to download, and it only
   * wakes on the first real tap because mobile browsers lock audio until then.
   */
  const BPM = 82;
  const BEAT = 60 / BPM;
  const BAR = BEAT * 4;

  const A2 = 110.0;
  const C3 = 130.81;
  const D3 = 146.83;
  const E3 = 164.81;
  const F3 = 174.61;
  const G3 = 196.0;
  const A3 = 220.0;
  const C4 = 261.63;
  const D4 = 293.66;
  const E4 = 329.63;
  const G4 = 392.0;
  const A4 = 440.0;
  const C5 = 523.25;

  // Four bars of Am7 – Dm7 – Am7 – Em7: a slow tezeta round.
  const PROGRESSION = [
    { bass: [A2, E3, G3, C3], chord: [A3, C4, E4, G4], phrase: [E4, G4, A4, C5] },
    { bass: [D3, A2, C3, F3], chord: [D4, F3, A3, C4], phrase: [D4, E4, G4, A4] },
    { bass: [A2, C3, E3, G3], chord: [A3, C4, E4, G4], phrase: [C5, A4, G4, E4] },
    { bass: [E3, G3, C3, D3], chord: [E4, G3, C4, D4], phrase: [G4, A4, C5, A4] },
  ];

  const music = {
    want: true,
    on: false,
    ctx: null,
    bus: null,
    send: null,
    noise: null,
    timer: 0,
    bar: 0,
    next: 0,
  };

  function musicContext() {
    if (music.ctx) return music.ctx;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try {
      music.ctx = new Ctx();
    } catch (err) {
      return null;
    }

    const ctx = music.ctx;
    music.bus = ctx.createGain();
    music.bus.gain.value = 0.0001;

    // A small synthetic room takes the hard edge off every note.
    const length = Math.floor(ctx.sampleRate * 1.7);
    const ir = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = ir.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 3.4);
      }
    }
    const verb = ctx.createConvolver();
    verb.buffer = ir;
    const wet = ctx.createGain();
    wet.gain.value = 0.32;
    music.send = ctx.createGain();
    music.send.gain.value = 0.6;
    music.send.connect(verb);
    verb.connect(wet);

    const warm = ctx.createBiquadFilter();
    warm.type = 'lowpass';
    warm.frequency.value = 2600;

    music.bus.connect(warm);
    wet.connect(warm);
    warm.connect(ctx.destination);

    // One noise buffer, reused for the brushes.
    const nlen = Math.floor(ctx.sampleRate * 0.4);
    music.noise = ctx.createBuffer(1, nlen, ctx.sampleRate);
    const nd = music.noise.getChannelData(0);
    for (let i = 0; i < nlen; i++) nd[i] = Math.random() * 2 - 1;

    return ctx;
  }

  function tone(freq, at, dur, opts) {
    const ctx = music.ctx;
    if (!ctx) return;
    const o = opts || {};
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(freq, at);
    if (o.detune) osc.detune.setValueAtTime(o.detune, at);
    const attack = o.attack == null ? 0.04 : o.attack;
    const level = o.level == null ? 0.06 : o.level;
    env.gain.setValueAtTime(0.0001, at);
    env.gain.exponentialRampToValueAtTime(level, at + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    osc.connect(env);
    env.connect(music.bus);
    env.connect(music.send);
    osc.start(at);
    osc.stop(at + dur + 0.05);
  }

  function brush(at, level) {
    const ctx = music.ctx;
    if (!ctx || !music.noise) return;
    const src = ctx.createBufferSource();
    src.buffer = music.noise;
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 3400;
    band.Q.value = 0.9;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, at);
    env.gain.exponentialRampToValueAtTime(level, at + 0.02);
    env.gain.exponentialRampToValueAtTime(0.0001, at + 0.17);
    src.connect(band);
    band.connect(env);
    env.connect(music.bus);
    env.connect(music.send);
    src.start(at);
    src.stop(at + 0.22);
  }

  function scheduleBar(at, index) {
    const bar = PROGRESSION[index % PROGRESSION.length];

    // Electric piano: one soft chord held across the bar.
    bar.chord.forEach(function (freq, i) {
      tone(freq, at + i * 0.045, BAR * 0.94, {
        type: i % 2 ? 'triangle' : 'sine',
        level: 0.05,
        attack: 0.32,
      });
    });

    // Walking bass on every beat, round and low.
    bar.bass.forEach(function (freq, i) {
      tone(freq, at + i * BEAT, BEAT * 1.15, { type: 'sine', level: 0.12, attack: 0.03 });
      tone(freq * 2, at + i * BEAT, BEAT * 0.5, { type: 'triangle', level: 0.018, attack: 0.02 });
    });

    // Brushed swing under the tune.
    brush(at + BEAT * 2, 0.017);
    brush(at + BEAT * 1.5, 0.028);
    brush(at + BEAT * 3.5, 0.024);

    // Krar-like phrase every other bar: short plucked notes from the scale.
    if (index % 2 === 0) {
      bar.phrase.forEach(function (freq, i) {
        const start = at + i * BEAT + (i === 3 ? BEAT * 0.55 : 0);
        tone(freq, start, 0.48, { type: 'triangle', level: 0.045, attack: 0.012, detune: 5 });
        tone(freq, start, 0.32, { type: 'sine', level: 0.03, attack: 0.01, detune: -7 });
      });
    }
  }

  function musicTick() {
    const ctx = music.ctx;
    if (!ctx || !music.on) return;
    // After a pause the clock froze: never fire a burst of catch-up bars.
    if (music.next < ctx.currentTime) music.next = ctx.currentTime + 0.12;
    while (music.next < ctx.currentTime + 0.9) {
      scheduleBar(music.next, music.bar);
      music.bar += 1;
      music.next += BAR;
    }
  }

  function musicStart() {
    const ctx = musicContext();
    if (!ctx) return false;
    music.on = true;
    music.bar = 0;
    music.next = ctx.currentTime + 0.14;
    if (ctx.state === 'suspended') {
      const pending = ctx.resume();
      if (pending && pending.catch) pending.catch(function () {});
    }
    music.bus.gain.cancelScheduledValues(ctx.currentTime);
    music.bus.gain.setValueAtTime(Math.max(0.0001, music.bus.gain.value), ctx.currentTime);
    music.bus.gain.exponentialRampToValueAtTime(0.85, ctx.currentTime + 1.8);
    clearInterval(music.timer);
    music.timer = setInterval(musicTick, 250);
    musicTick();
    return true;
  }

  function musicStop() {
    music.on = false;
    clearInterval(music.timer);
    music.timer = 0;
    const ctx = music.ctx;
    if (!ctx || !music.bus) return;
    music.bus.gain.cancelScheduledValues(ctx.currentTime);
    music.bus.gain.setValueAtTime(Math.max(0.0001, music.bus.gain.value), ctx.currentTime);
    music.bus.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.6);
  }

  function paintMusic() {
    const btn = $('musicBtn');
    if (!btn) return;
    btn.textContent = music.want ? '🎷' : '🔇';
    btn.setAttribute('aria-pressed', music.want ? 'true' : 'false');
    btn.setAttribute('aria-label', music.want ? 'Music on' : 'Music off');
  }

  function applyMusic() {
    try {
      localStorage.setItem('tb_keno_music', music.want ? '1' : '0');
    } catch (err) {
      /* private mode */
    }
    if (music.want) musicStart();
    else musicStop();
    paintMusic();
  }

  /* --------------------------------- state --------------------------------- */

  async function refreshState() {
    try {
      const state = await api('/api/keno/state');
      K.config = state.config;
      K.modes = state.modes;
      K.betMs = (state.limits && state.limits.betMs) || K.betMs;
      if (K.mode === 'against' && K.config.maxPicks < 8) K.mode = 'straight';
      if (K.picks.size > K.config.maxPicks) {
        K.picks = new Set(Array.from(K.picks).slice(0, K.config.maxPicks));
      }
      if (Number(K.amount) < K.config.minBet || Number(K.amount) > K.config.maxBet) {
        K.amount = K.config.minBet;
        $('amount').value = String(K.amount);
      }
      applyRound(state.round, state.drawn);
      paintControls();
      paintPicks();
    } catch (err) {
      /* the draw endpoint reports its own errors */
    }
  }

  /* --------------------------------- blower -------------------------------- */

  const SPHERE_BALLS = 26;

  function sphereNumbers() {
    const taken = new Set();
    while (taken.size < SPHERE_BALLS) taken.add(1 + Math.floor(Math.random() * 80));
    return Array.from(taken);
  }

  // Fill the glass sphere with numbered balls spread evenly around its centre.
  function buildSphere() {
    const field = $('ballField');
    if (!field) return;
    field.innerHTML = '';
    sphereNumbers().forEach(function (n) {
      const ball = document.createElement('span');
      ball.className = 'mini-ball';
      const radius = 72 * Math.sqrt(Math.random());
      const angle = Math.random() * Math.PI * 2;
      ball.style.setProperty('--x', (Math.cos(angle) * radius).toFixed(1) + 'px');
      ball.style.setProperty('--y', (Math.sin(angle) * radius).toFixed(1) + 'px');
      ball.style.setProperty('--dur', (2.2 + Math.random() * 2.2).toFixed(2) + 's');
      ball.style.setProperty('--delay', (-Math.random() * 3).toFixed(2) + 's');
      ball.textContent = String(n);
      field.appendChild(ball);
    });
  }

  function resetBlower() {
    const tray = $('tray');
    if (tray) tray.innerHTML = '';
    buildSphere();
  }

  // A ball leaves the sphere and lands in the tray under it.
  function releaseBall(n) {
    const onTicket = K.picks.has(Number(n));
    const field = $('ballField');
    if (field && field.children.length) {
      const shown = new Set();
      Array.prototype.forEach.call(field.children, function (ball) {
        shown.add(Number(ball.textContent));
      });
      let next = 1 + Math.floor(Math.random() * 80);
      for (let i = 0; i < 80 && (shown.has(next) || K.drawn.indexOf(next) !== -1); i++) {
        next = 1 + Math.floor(Math.random() * 80);
      }
      const out = field.children[Math.floor(Math.random() * field.children.length)];
      out.textContent = String(next);
      out.style.setProperty('--dur', (2.2 + Math.random() * 2.2).toFixed(2) + 's');
    }
    const tray = $('tray');
    if (!tray) return;
    const ball = document.createElement('span');
    ball.className = onTicket ? 'drawn-ball on-ticket' : 'drawn-ball';
    ball.textContent = String(n);
    tray.appendChild(ball);
  }

  /* --------------------------------- round -------------------------------- */

  function paintRound() {
    const round = K.round;
    if (!round) return;
    const now = Date.now() + K.offset;
    // The poll can trail the clock by a moment: a closed bet window is already drawing.
    const drawing = round.phase === 'drawing' || now >= round.betEndsAt;
    const left = Math.max(0, (drawing ? round.drawEndsAt : round.betEndsAt) - now);
    const span = drawing ? round.drawEndsAt - round.drawStartsAt : K.betMs;
    $('roundNo').textContent = t('keno.round', { no: round.no });
    $('roundState').textContent = drawing ? t('keno.drawingPhase') : t('keno.selectPhase');
    $('roundClock').textContent = clock(left);
    const bar = $('roundBar');
    bar.classList.toggle('drawing', drawing);
    bar.classList.toggle('closing', !drawing && left < 5000);
    $('roundFill').style.transform = 'scaleX(' + Math.max(0, Math.min(1, left / (span || 1))).toFixed(4) + ')';
  }

  function currentTicket() {
    if (K.ticket && K.round && K.ticket.roundNo === K.round.no) return K.ticket;
    if (K.last && K.round && K.last.roundNo === K.round.no) return K.last;
    return null;
  }

  function paintTicketLine() {
    const line = $('ticketInfo');
    const ticket = currentTicket();
    if (!ticket) {
      line.hidden = true;
      return;
    }
    line.hidden = false;
    const picks = ticket.picks || [];
    let text =
      ticket.mode === 'halves'
        ? t('keno.ticketLineHalves', { side: t('keno.' + (ticket.side || 'top')), amount: fmt(ticket.amount) })
        : t('keno.ticketLine', { picks: picks.length, amount: fmt(ticket.amount) });
    if (picks.length && K.round && K.round.phase === 'drawing') {
      const hits = picks.filter((n) => K.drawn.includes(n)).length;
      text += ' · ' + t('keno.ticketHits', { hits, picks: picks.length });
    }
    line.textContent = text;
  }

  function applyRound(round, drawn) {
    if (!round) return;
    const changed = !K.round || K.round.no !== round.no || K.round.phase !== round.phase;
    K.round = round;
    K.offset = round.serverNow - Date.now();
    const drawing = round.phase === 'drawing';
    document.querySelector('.app').classList.toggle('drawing', drawing);
    if (drawing) startDraw(round, drawn || []);
    else endDraw(round);
    if (changed) {
      paintTicketLine();
      paintControls();
      paintCells();
    }
    paintRound();
  }

  function startDraw(round, order) {
    // Never restart a draw that is running or already finished: a poll during
    // the draw window used to rewind the board and wipe the settled result.
    if (K.drawRound === round.no && (K.revealTimer || K.solved)) return;
    K.drawRound = round.no;
    K.order = order.slice();
    K.drawn = [];
    K.solved = false;
    resetBlower();
    $('blower').classList.add('drawing');
    $('drawCount').textContent = '';
    msg(''); // the previous round's result does not belong on this draw
    paintCells();
    paintTicketLine();
    K.revealBase = round.drawStartsAt - K.offset;
    if (K.revealTimer) clearInterval(K.revealTimer);
    K.revealTimer = setInterval(revealTick, 200);
    revealTick();
    const box = $('blower').getBoundingClientRect();
    if (box.top < 8 || box.bottom > window.innerHeight - 8) {
      $('blower').scrollIntoView({ block: 'center' });
    }
  }

  function revealTick() {
    if (!K.order) return;
    const elapsed = Date.now() - K.revealBase;
    const target = Math.max(0, Math.min(K.order.length, Math.floor(elapsed / 1500)));
    if (target > K.drawn.length) {
      const fresh = [];
      while (K.drawn.length < target) {
        const n = K.order[K.drawn.length];
        K.drawn.push(n);
        fresh.push(n);
        releaseBall(n);
      }
      paintCells();
      popCells(fresh);
      paintTicketLine();
    }
    $('drawCount').textContent = K.drawn.length
      ? t('keno.drawProgress', { n: K.drawn.length, total: K.order.length })
      : '';
    if (K.drawn.length >= K.order.length && !K.solved) {
      K.solved = true;
      clearInterval(K.revealTimer);
      K.revealTimer = 0;
      $('blower').classList.remove('drawing');
      loadTicket();
    }
  }

  function endDraw(round) {
    if (K.revealTimer) {
      clearInterval(K.revealTimer);
      K.revealTimer = 0;
    }
    $('blower').classList.remove('drawing');
    K.order = null;
    // A new round brings a fresh board: the last draw's marks and picks are gone.
    // Guarded by clearedRound so this runs exactly once per round, even though
    // endDraw is called on every poll during the betting window (otherwise a
    // player's picks would be wiped every couple of seconds).
    if (K.drawRound && K.drawRound !== round.no && K.clearedRound !== round.no) {
      if (K.picks.size || K.drawn.length) {
        clearBoard();
        resetBlower();
      }
      K.clearedRound = round.no;
      // The draw is over: fetch the settled ticket once the result is available.
      if (K.shownRound !== K.drawRound) loadTicket();
    }
  }

  function resultMessage(r) {
    const m = mult(r.multiplier);
    if (r.mode === 'halves') {
      const vars = { top: r.topHits, bottom: r.bottomHits, amount: fmt(r.payout), mult: m };
      return r.payout ? t('keno.halvesWin', vars) : t('keno.halvesMiss', vars);
    }
    if (r.mode === 'hitall') {
      return r.payout
        ? t('keno.hitAllWin', { n: r.picks.length, amount: fmt(r.payout), mult: m })
        : t('keno.hitAllMiss', { hits: r.hits, n: r.picks.length });
    }
    if (r.mode === 'against') {
      return r.payout
        ? t('keno.againstWin', { n: r.picks.length, amount: fmt(r.payout), mult: m })
        : t('keno.againstMiss', { hits: r.hits });
    }
    return r.payout
      ? t('keno.hit', { n: r.hits, amount: fmt(r.payout), mult: m })
      : t('keno.miss', { n: r.hits });
  }

  async function loadTicket() {
    if (!K.token || K.loadingTicket) return;
    K.loadingTicket = true;
    try {
      const data = await api('/api/keno/ticket');
      K.ticket = data.current;
      K.last = data.last;
      paintTicketLine();
      paintControls();
      paintCells();
      const last = K.last;
      // The server settles a ticket the moment betting closes, but the numbers
      // are still dropping onto the board: never announce a result mid-draw.
      const revealDone = !K.order || K.drawn.length >= K.order.length;
      if (last && K.drawRound && last.roundNo === K.drawRound && revealDone && K.shownRound !== last.roundNo) {
        K.shownRound = last.roundNo;
        K.resultDraw = last;
        msg(resultMessage(last), last.payout ? 'ok' : 'bad');
        if (last.payout > 0 && tg && tg.HapticFeedback) {
          try { tg.HapticFeedback.notificationOccurred('success'); } catch (err) { /* no haptics */ }
        }
        refreshMe();
      }
    } catch (err) {
      /* keep the last known ticket */
    } finally {
      K.loadingTicket = false;
    }
  }

  async function placeBet() {
    if (K.busy) return;
    if (K.round && K.round.phase !== 'betting') return msg(t('keno.bettingClosed'), 'bad');
    if (K.ticket && K.round && K.ticket.roundNo === K.round.no) return;

    const b = bounds();
    if (K.mode !== 'halves') {
      if (!K.picks.size) return msg(t('keno.needPicks'), 'bad');
      if (K.picks.size < b.min) return msg(t('keno.needMore', { n: b.min }), 'bad');
    }

    const stake = Math.round(Number($('amount').value) || 0);
    if (!stake || stake <= 0) return msg(t('err.positive_amount'), 'bad');
    K.amount = stake;

    if (!K.token) await signIn();
    if (!K.token) return;

    K.busy = true;
    msg('');
    $('drawBtn').disabled = true;

    try {
      const data = await api('/api/keno/draw', {
        amount: stake,
        mode: K.mode,
        picks: K.mode === 'halves' ? [] : Array.from(K.picks),
        side: K.side,
      });

      K.ticket = data.ticket;
      if (data.round) {
        K.round = data.round;
        K.offset = data.round.serverNow - Date.now();
      }
      if (K.me) K.me.balance = data.balance;
      paintWallet();
      paintRound();
      paintTicketLine();
      paintControls();
      paintCells();
      msg(t('keno.ticketPlacedMsg', { time: clock(data.round.betEndsAt - data.round.serverNow) }), 'ok');
      await refreshState();
    } catch (err) {
      msg(err.message, 'bad');
      if (err.code === 'insufficient_funds') refreshMe();
      if (err.code === 'ticket_exists') loadTicket();
    } finally {
      K.busy = false;
      paintControls();
      paintCells();
    }
  }

  /* --------------------------------- events -------------------------------- */

  $('modes').addEventListener('click', function (event) {
    const btn = event.target.closest('.mode-btn');
    if (!btn || btn.disabled || locked() || btn.dataset.mode === K.mode) return;
    K.mode = btn.dataset.mode;
    K.picks.clear();
    K.drawn = [];
    paintCells();
    paintPicks();
    msg('');
  });

  $('halfChoices').addEventListener('click', function (event) {
    const btn = event.target.closest('button[data-side]');
    if (!btn || locked()) return;
    K.side = btn.dataset.side;
    paintPicks();
    msg('');
  });

  $('quickPick').addEventListener('click', function () {
    if (K.mode === 'halves' || locked()) return;
    const b = bounds();
    const count = K.mode === 'hitall' ? Math.min(5, b.max) : K.mode === 'against' ? Math.max(8, b.min) : K.config.maxPicks;
    const pool = [];
    for (let n = 1; n <= 80; n++) pool.push(n);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    K.picks = new Set(pool.slice(0, Math.min(count, b.max)));
    K.drawn = [];
    resetBlower();
    paintCells();
    paintPicks();
    msg('');
  });

  $('clearPicks').addEventListener('click', function () {
    if (locked()) return;
    K.picks.clear();
    K.drawn = [];
    paintCells();
    paintPicks();
    msg('');
  });

  $('amount').addEventListener('input', function (event) {
    K.amount = Math.round(Number(event.target.value) || 0);
    paintControls();
  });

  $('quick').addEventListener('click', function (event) {
    const btn = event.target.closest('button[data-amount]');
    if (!btn) return;
    K.amount = Number(btn.getAttribute('data-amount'));
    $('amount').value = String(K.amount);
    paintControls();
  });

  $('drawBtn').addEventListener('click', placeBet);

  if (window.I18n) {
    window.I18n.onChange(function () {
      paintControls();
      paintPicks();
      refreshState();
      // Keep the settle message in the language the player just switched to.
      if (K.resultDraw && $('result').textContent) {
        msg(resultMessage(K.resultDraw), K.resultDraw.payout ? 'ok' : 'bad');
      }
    });
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      // A background tab should not keep playing.
      if (music.on && music.ctx) {
        try {
          music.ctx.suspend();
        } catch (err) {
          /* not running */
        }
      }
      return;
    }
    if (music.on && music.ctx) {
      try {
        music.ctx.resume();
      } catch (err) {
        /* not running */
      }
      music.next = music.ctx.currentTime + 0.2;
    }
    refreshState();
    loadTicket();
    refreshMe();
  });

  /* --------------------------------- boot --------------------------------- */

  (async function boot() {
    buildGrid();
    buildSphere();
    await signIn();
    await refreshState();
    await loadTicket();
    K.amount = Math.min(K.config.maxBet, Math.max(K.config.minBet, 10));
    $('amount').value = String(K.amount);
    paintControls();
    paintPicks();

    try {
      music.want = localStorage.getItem('tb_keno_music') !== '0';
    } catch (err) {
      music.want = true;
    }
    paintMusic();
    $('musicBtn').addEventListener('click', function () {
      music.want = !music.want;
      applyMusic();
    });
    if (music.want) {
      // Mobile browsers keep audio locked until the first real tap.
      const unlock = function () {
        document.removeEventListener('pointerdown', unlock, true);
        document.removeEventListener('keydown', unlock, true);
        if (music.want) applyMusic();
      };
      document.addEventListener('pointerdown', unlock, true);
      document.addEventListener('keydown', unlock, true);
    }
    setInterval(refreshState, 2000);
    setInterval(paintRound, 250);
    setInterval(loadTicket, 5000);
    setInterval(refreshMe, 20000);
  })();
})();
