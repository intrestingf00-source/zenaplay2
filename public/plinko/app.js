'use strict';

/**
 * Plinko page. The server decides the path; this file only draws it.
 *
 * A drop is one request: POST /api/plinko/drop returns the 12 left/right steps,
 * the bucket, the multiplier and (for a fair drop) the seed. The ball is then
 * animated along those exact steps, so what the player watches is what the
 * server paid.
 */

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

  const P = {
    token: '',
    me: null,
    paused: false,
    rows: 12,
    buckets: 13,
    risks: ['low', 'medium', 'high'],
    payouts: { low: [], medium: [], high: [] },
    rtp: { low: 0, medium: 0, high: 0 },
    config: { minBet: 10, maxBet: 500 },
    risk: 'medium',
    amount: 10,
    drops: [],
    busy: false,
    /** The last winning drop, kept for the share button. */
    lastWin: null,
  };

  /* --------------------------------- audio -------------------------------- */

  // A tiny WebAudio kit: peg ticks on the way down, a bucket thud, and a chime
  // when the drop pays. No files, no dependencies — it wakes on the first tap.
  const sound = { muted: false, ctx: null, bus: null };

  function audio() {
    if (sound.muted) return null;
    if (!sound.ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      try {
        sound.ctx = new Ctx();
        sound.bus = sound.ctx.createGain();
        sound.bus.gain.value = 0.5;
        sound.bus.connect(sound.ctx.destination);
      } catch (err) {
        return null;
      }
    }
    if (sound.ctx.state === 'suspended') {
      const pending = sound.ctx.resume();
      if (pending && pending.catch) pending.catch(function () {});
    }
    return sound.ctx;
  }

  function blip(freq, endFreq, dur, type, level, delay) {
    const ctx = audio();
    if (!ctx) return;
    const at = ctx.currentTime + (delay || 0);
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, at);
    if (endFreq && endFreq !== freq) {
      osc.frequency.exponentialRampToValueAtTime(endFreq, at + dur);
    }
    env.gain.setValueAtTime(0.0001, at);
    env.gain.exponentialRampToValueAtTime(level || 0.1, at + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    osc.connect(env);
    env.connect(sound.bus);
    osc.start(at);
    osc.stop(at + dur + 0.03);
  }

  /** A peg tick, pitched up one step per row so the fall reads as a descent. */
  function pegTick(row) {
    blip(620 + row * 52 + Math.random() * 24, 520 + row * 52, 0.07, 'triangle', 0.055);
  }

  /** The ball dropping into a bucket. */
  function bucketThud() {
    blip(170, 62, 0.19, 'sine', 0.16);
    blip(340, 150, 0.06, 'square', 0.03);
  }

  /** Payout chime: two notes for a small win, a full run for a big one. */
  function winChime(big) {
    const notes = big ? [523.25, 659.25, 783.99, 1046.5, 1318.5] : [659.25, 987.77];
    notes.forEach(function (freq, i) {
      blip(freq, freq, big ? 0.5 : 0.3, 'sine', 0.11, i * 0.075);
    });
  }

  function setSound(muted) {
    sound.muted = !!muted;
    const btn = $('muteBtn');
    if (btn) {
      btn.textContent = sound.muted ? '🔇' : '🔊';
      btn.setAttribute('aria-pressed', sound.muted ? 'true' : 'false');
    }
    try {
      localStorage.setItem('tb_plinko_mute', sound.muted ? '1' : '0');
    } catch (err) {
      /* private mode */
    }
  }

  /* -------------------------------- helpers ------------------------------- */

  const fmt = (n) => Math.max(0, Math.round(Number(n) || 0)).toLocaleString('en-US');

  function mult(value) {
    const v = Number(value) || 0;
    if (v >= 10) return String(Math.round(v));
    return String(Math.round(v * 100) / 100);
  }

  function paintWallet() {
    $('walletAmount').textContent = fmt(P.me ? P.me.balance : 0);
    $('walletChip').href = devMode ? '/?wallet=1&dev=1' : '/?wallet=1';
  }

  // Notices get their own line: the limits line always shows the table stakes.
  let noticeTimer = 0;
  function msg(text, kind) {
    const box = $('notice');
    if (!box) return;
    box.textContent = text || '';
    if (kind) box.setAttribute('data-kind', kind);
    else box.removeAttribute('data-kind');
    clearTimeout(noticeTimer);
    if (text && kind === 'ok') {
      noticeTimer = setTimeout(function () {
        if (box.textContent === text) msg('');
      }, 2400);
    }
  }

  function table() {
    return P.payouts[P.risk] || [];
  }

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

    let name = (params.get('name') || '').trim();
    if (!name && tg && tg.initDataUnsafe && tg.initDataUnsafe.user) {
      const u = tg.initDataUnsafe.user;
      name = [u.first_name, u.last_name].filter(Boolean).join(' ').trim() || String(u.username || '').trim();
    }
    if (!name) name = 'Local Player';
    return { devId, name };
  }

  async function api(path, body) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (P.token) headers.Authorization = 'Bearer ' + P.token;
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
      P.token = data.token;
      if (window.Presence) window.Presence.beat(P.token);
      P.me = data.user;
    } catch (err) {
      P.token = '';
      P.me = null;
    }
    paintWallet();
  }

  async function refreshMe() {
    if (!P.token) return;
    try {
      const data = await api('/api/me');
      P.me = data.user;
      paintWallet();
    } catch (err) {
      /* keep the last known balance */
    }
  }

  /* --------------------------------- board -------------------------------- */

  const board = {
    canvas: $('board'),
    ctx: null,
    w: 0,
    h: 0,
    geo: null,
  };
  /** Current ball position, or null when idle. */
  let ball = null;
  /** Fading trail behind the ball. */
  let trail = [];
  let particles = [];
  let rafId = 0;
  let timerId = 0;
  /** Bumped per drop so stale frames/timers can never touch a newer ball. */
  let animToken = 0;
  let landTimer = 0;

  function layout() {
    const wrap = $('boardWrap');
    const cssW = Math.max(240, wrap.clientWidth);
    const cssH = Math.round(Math.min(430, Math.max(300, cssW * 1.06)));
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    board.canvas.width = Math.round(cssW * dpr);
    board.canvas.height = Math.round(cssH * dpr);
    board.canvas.style.height = cssH + 'px';
    board.ctx = board.canvas.getContext('2d');
    board.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    board.w = cssW;
    board.h = cssH;
    board.dpr = dpr;

    const bucketH = Math.round(Math.min(34, Math.max(24, cssW * 0.075)));
    const top = Math.round(cssH * 0.07);
    const gap = 10;
    const rowsH = cssH - top - bucketH - gap - 8;
    const rowH = rowsH / P.rows;
    // Keep the widest bucket inside the board with a small margin.
    const spacing = Math.min(38, (cssW - 24) / P.rows);

    board.geo = { w: cssW, h: cssH, top, rowH, spacing, bucketH, cx: cssW / 2, gap };
    draw();
  }

  function bucketTop() {
    const g = board.geo;
    return g.top + P.rows * g.rowH + g.gap * 0.4;
  }

  function bucketX(bucket) {
    const g = board.geo;
    return g.cx + (bucket - P.rows / 2) * g.spacing;
  }

  function roundRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }

  function draw() {
    const g = board.geo;
    const ctx = board.ctx;
    if (!g || !ctx) return;

    ctx.clearRect(0, 0, g.w, g.h);

    // pegs
    for (let r = 0; r < P.rows; r += 1) {
      const y = g.top + r * g.rowH;
      for (let i = 0; i <= r; i += 1) {
        const x = g.cx + (i - r / 2) * g.spacing;
        ctx.beginPath();
        ctx.arc(x, y, Math.max(1.7, g.spacing * 0.088), 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 232, 190, 0.5)';
        ctx.fill();
      }
    }

    // buckets
    const values = table();
    const bw = Math.max(15, g.spacing * 0.9);
    const bh = g.bucketH;
    const by = bucketTop();
    for (let k = 0; k < P.buckets; k += 1) {
      const value = Number(values[k] || 0);
      const x = bucketX(k) - bw / 2;
      roundRect(ctx, x, by, bw, bh, Math.min(7, bw / 3));

      if (value >= 5) {
        ctx.fillStyle = 'rgba(255, 182, 46, 0.95)';
      } else if (value >= 1.5) {
        ctx.fillStyle = 'rgba(46, 224, 138, 0.28)';
      } else if (value >= 1) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
      } else {
        ctx.fillStyle = 'rgba(255, 77, 77, 0.2)';
      }
      ctx.fill();

      ctx.fillStyle = value >= 5 ? '#241100' : value >= 1.5 ? '#a9ffd4' : value >= 1 ? '#d9d3ef' : '#ffb3ad';
      const size = Math.max(6.8, Math.min(10, g.spacing * 0.36));
      ctx.font = '700 ' + size.toFixed(1) + 'px Orbitron, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(mult(value), bucketX(k), by + bh / 2 + 0.5);
    }

    // trail
    for (let i = 0; i < trail.length; i += 1) {
      const p = trail[i];
      const alpha = ((i + 1) / trail.length) * 0.35;
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(2, g.spacing * 0.11), 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 214, 140, ' + alpha.toFixed(3) + ')';
      ctx.fill();
    }

    // ball
    if (ball) {
      const radius = Math.max(5, Math.min(9, g.spacing * 0.26));
      const glow = ctx.createRadialGradient(ball.x, ball.y, 1, ball.x, ball.y, radius * 2.6);
      glow.addColorStop(0, 'rgba(255, 214, 140, 0.55)');
      glow.addColorStop(1, 'rgba(255, 182, 46, 0)');
      ctx.beginPath();
      ctx.arc(ball.x, ball.y, radius * 2.6, 0, Math.PI * 2);
      ctx.fillStyle = glow;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(ball.x, ball.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = '#fff3d4';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255, 182, 46, 0.9)';
      ctx.stroke();
    }

    // celebration
    for (const p of particles) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = p.color;
      ctx.globalAlpha = Math.max(0, p.life);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }

  /** The exact points the ball travels: above row 0, then one per peg row. */
  function waypoints(path) {
    const g = board.geo;
    const points = [{ x: g.cx, y: g.top - g.rowH * 0.8 }];
    let rights = 0;
    for (let r = 0; r < path.length; r += 1) {
      rights += path[r];
      points.push({
        x: g.cx + (rights - (r + 1) / 2) * g.spacing,
        y: g.top + r * g.rowH + g.rowH * 0.62,
      });
    }
    return points;
  }

  function animate(path, onDone) {
    const points = waypoints(path);
    const segments = points.length - 1;
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const duration = reduced ? 360 : 1700;
    const token = (animToken += 1);
    const start = performance.now();
    trail = [];
    let lastIndex = 0;
    let done = false;

    // Put the ball on the board straight away: a slow first frame (a quick
    // re-bet, a busy main thread) must never leave the playfield empty.
    ball = { x: points[0].x, y: points[0].y };
    draw();

    function settle() {
      if (done || token !== animToken) return;
      done = true;
      ball = null;
      trail = [];
      draw();
      if (onDone) onDone();
    }

    function frame() {
      if (token !== animToken) return;
      const p = Math.min(1, (performance.now() - start) / duration);
      const f = p * segments;
      const index = Math.min(segments - 1, Math.floor(f));
      const frac = f - index;
      const from = points[index];
      const to = points[index + 1];

      // Every peg the ball clips plays a tick, rising a step per row.
      if (index !== lastIndex) {
        lastIndex = index;
        pegTick(index);
      }

      // Falls faster as it goes; the little arc is the bounce off a peg.
      const eased = 0.28 + 0.72 * frac;
      ball = {
        x: from.x + (to.x - from.x) * frac,
        y: from.y + (to.y - from.y) * eased - Math.sin(frac * Math.PI) * 2.4,
      };
      trail.push({ x: ball.x, y: ball.y });
      if (trail.length > 9) trail.shift();
      draw();

      if (p < 1) {
        tick();
        return;
      }

      const landing = points[points.length - 1];
      ball = { x: landing.x, y: bucketTop() + board.geo.bucketH * 0.45 };
      trail = [];
      draw();
      bucketThud();
      clearTimeout(landTimer);
      landTimer = setTimeout(settle, 180);
    }

    // requestAnimationFrame is paused in a background tab and can stall in some
    // webviews, so fall back to a timer: the ball always travels.
    const useRaf = !document.hidden && typeof requestAnimationFrame === 'function';
    function tick() {
      if (token !== animToken) return;
      if (useRaf) rafId = requestAnimationFrame(frame);
      else timerId = setTimeout(frame, 16);
    }

    cancelAnimationFrame(rafId);
    clearTimeout(timerId);
    clearTimeout(landTimer);
    tick();
  }

  function celebrate(big) {
    // Nothing to see while the app is in the background.
    if (document.hidden) return;
    const g = board.geo;
    particles = [];
    const count = big ? 46 : 18;
    for (let i = 0; i < count; i += 1) {
      particles.push({
        x: g.cx + (Math.random() - 0.5) * g.w * 0.5,
        y: bucketTop() - 10 - Math.random() * 16,
        vx: (Math.random() - 0.5) * 2.6,
        vy: -Math.random() * 3.4 - 0.8,
        r: 1.6 + Math.random() * 2.2,
        life: 1,
        color: ['#ffb62e', '#ff7a18', '#2ee08a', '#fff3d4'][Math.floor(Math.random() * 4)],
      });
    }

    function frame() {
      if (!particles.length) return;
      for (const p of particles) {
        p.vy += 0.12;
        p.x += p.vx;
        p.y += p.vy;
        p.life -= 0.016;
      }
      particles = particles.filter((p) => p.life > 0);
      draw();
      if (particles.length) requestAnimationFrame(frame);
      else {
        particles = [];
        draw();
      }
    }
    requestAnimationFrame(frame);
  }

  /* -------------------------------- history ------------------------------- */

  function pillClass(value) {
    if (value >= 5) return 'pill big';
    if (value > 1) return 'pill good';
    return 'pill low';
  }

  function renderHistory() {
    const box = $('history');
    if (!P.token) {
      box.innerHTML = '<span class="pill empty">' + t('plinko.needLogin') + '</span>';
      $('bestTag').textContent = '';
      return;
    }
    if (!P.drops.length) {
      box.innerHTML = '<span class="pill empty">' + t('plinko.noDrops') + '</span>';
      $('bestTag').textContent = '';
      return;
    }

    box.innerHTML = P.drops
      .slice(0, 16)
      .map((d) => '<span class="' + pillClass(d.multiplier) + '">' + mult(d.multiplier) + 'x</span>')
      .join('');

    const best = P.drops.reduce((max, d) => Math.max(max, Number(d.multiplier) || 0), 0);
    $('bestTag').textContent = best > 1 ? t('plinko.best', { mult: mult(best) }) : '';
  }

  async function loadHistory() {
    if (!P.token) {
      P.drops = [];
      renderHistory();
      return;
    }
    try {
      const data = await api('/api/plinko/my?limit=25');
      P.drops = data.drops || [];
    } catch (err) {
      P.drops = [];
    }
    renderHistory();
  }

  /* -------------------------------- controls ------------------------------ */

  function paintRisks() {
    Array.prototype.forEach.call($('risks').querySelectorAll('.risk-btn'), function (btn) {
      btn.classList.toggle('active', btn.dataset.risk === P.risk);
    });
  }

  function paintControls() {
    paintRisks();
    $('limits').textContent = P.paused
      ? t('plinko.paused')
      : t('plinko.limits', { min: fmt(P.config.minBet), max: fmt(P.config.maxBet) });
    if (P.paused) $('limits').setAttribute('data-kind', 'bad');
    else $('limits').removeAttribute('data-kind');

    $('dropBtn').disabled = P.busy || P.paused;
    $('dropBtn').textContent = P.busy ? t('plinko.dropping') : t('plinko.drop');

    const rtp = P.rtp[P.risk] || 0;
    $('rtpLine').textContent = t('plinko.rtpLine', {
      risk: t('plinko.' + P.risk),
      rtp: String(rtp).replace(/\.0$/, ''),
    });

    // The four stake tiles every game shares.
    const values = [10, 20, 50, 100].filter((v) => v >= P.config.minBet && v <= P.config.maxBet);
    $('quick').innerHTML = values
      .map(
        (v) =>
          '<button type="button" data-amount="' + v + '" class="' +
          (Number(P.amount) === v ? 'active' : '') + '">' + fmt(v) + '</button>'
      )
      .join('');
  }

  async function refreshState() {
    try {
      const state = await api('/api/plinko/state');
      P.paused = !!state.paused;
      P.config = state.config;
      P.payouts = state.payouts;
      P.rtp = state.rtp;
      P.rows = state.rows;
      P.buckets = state.buckets;
      if (Number(P.amount) < P.config.minBet || Number(P.amount) > P.config.maxBet) {
        P.amount = P.config.minBet;
        $('amount').value = String(P.amount);
      }
      layout();
      paintControls();
    } catch (err) {
      /* the drop endpoint reports its own errors */
    }
  }

  function showResult(drop) {
    const box = $('result');
    const value = Number(drop.multiplier) || 0;
    const kind = value >= 5 ? 'big' : drop.payout > drop.amount ? 'win' : 'lose';
    box.textContent =
      kind === 'lose'
        ? t('plinko.lose', { mult: mult(value), amount: fmt(drop.payout) })
        : t('plinko.win', { mult: mult(value), amount: fmt(drop.payout) });
    box.setAttribute('data-kind', kind);
    box.classList.add('show');
    setTimeout(function () {
      box.classList.remove('show');
    }, 2600);

    if (value > 1) {
      P.lastWin = drop;
      $('shareBtn').hidden = false;
    }
  }

  function haptic(kind) {
    if (!tg || !tg.HapticFeedback) return;
    try {
      tg.HapticFeedback.notificationOccurred(kind);
    } catch (err) {
      /* no haptics on this client */
    }
  }

  async function drop() {
    if (P.busy) return;
    if (P.paused) return msg(t('plinko.paused'), 'bad');

    const stake = Math.round(Number($('amount').value) || 0);
    if (!stake || stake <= 0) return msg(t('plinko.needAmount'), 'bad');
    P.amount = stake;

    if (!P.token) await signIn();
    if (!P.token) return msg(t('plinko.needLogin'), 'bad');

    P.busy = true;
    $('shareBtn').hidden = true;
    msg('');
    paintControls();

    let data;
    try {
      data = await api('/api/plinko/drop', { amount: stake, risk: P.risk });
    } catch (err) {
      P.busy = false;
      paintControls();
      msg(err.message, 'bad');
      if (err.code === 'insufficient_funds') refreshMe();
      return;
    }

    const result = data.drop;
    if (P.me) P.me.balance = data.balance;
    paintWallet();

    P.drops.unshift(result);
    if (P.drops.length > 60) P.drops.pop();
    renderHistory();

    // The ball animation is decoration: if the tab is in the background the
    // browser pauses requestAnimationFrame, and the drop must still settle.
    let settled = false;
    const finish = function () {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      // Retire the running animation, so no pending frame or landing timer can
      // resurrect a ball after the result has already been shown.
      animToken += 1;
      clearTimeout(timerId);
      clearTimeout(landTimer);
      ball = null;
      trail = [];
      P.busy = false;
      paintControls();
      showResult(result);
      if (Number(result.multiplier) >= 5) {
        celebrate(true);
        haptic('success');
        winChime(true);
      } else if (result.payout > result.amount) {
        celebrate(false);
        haptic('success');
        winChime(false);
      } else {
        blip(220, 150, 0.18, 'sine', 0.07);
      }
    };
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const watchdog = setTimeout(finish, reduced ? 800 : 2000);
    animate(result.path, finish);
  }

  /* --------------------------------- share -------------------------------- */

  function shareWin() {
    const drop = P.lastWin;
    if (!drop) return;
    const link = location.origin + '/plinko';
    const text = t('plinko.shareText', { mult: mult(drop.multiplier), amount: fmt(drop.payout) });

    if (tg && tg.openTelegramLink) {
      try {
        tg.openTelegramLink('https://t.me/share/url?url=' + encodeURIComponent(link) + '&text=' + encodeURIComponent(text));
        return;
      } catch (err) {
        /* fall through to the clipboard */
      }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text + ' ' + link).then(
        function () {
          msg(t('plinko.copied'), 'ok');
        },
        function () {
          msg(text, 'ok');
        }
      );
      return;
    }
    msg(text, 'ok');
  }

  /* -------------------------------- events -------------------------------- */

  $('risks').addEventListener('click', function (event) {
    const btn = event.target.closest('.risk-btn');
    if (!btn || P.busy || btn.dataset.risk === P.risk) return;
    P.risk = btn.dataset.risk;
    paintControls();
    draw();
  });

  $('amount').addEventListener('input', function (event) {
    P.amount = Math.round(Number(event.target.value) || 0);
    paintControls();
  });

  $('quick').addEventListener('click', function (event) {
    const btn = event.target.closest('button[data-amount]');
    if (!btn) return;
    P.amount = Number(btn.getAttribute('data-amount'));
    $('amount').value = String(P.amount);
    paintControls();
  });

  $('dropBtn').addEventListener('click', drop);
  $('shareBtn').addEventListener('click', shareWin);

  if (window.I18n) {
    window.I18n.onChange(function () {
      paintControls();
      renderHistory();
    });
  }

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) {
      // A drop settled while hidden left a frozen ball on the board.
      if (!P.busy) {
        ball = null;
        trail = [];
        draw();
      }
      refreshState();
      refreshMe();
      loadHistory();
    }
  });

  let resizeTimer = 0;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(layout, 150);
  });

  /* --------------------------------- boot --------------------------------- */

  (async function boot() {
    try {
      sound.muted = localStorage.getItem('tb_plinko_mute') === '1';
    } catch (err) {
      sound.muted = false;
    }
    setSound(sound.muted);
    $('muteBtn').addEventListener('click', function () {
      setSound(!sound.muted);
      if (!sound.muted) blip(880, 880, 0.12, 'sine', 0.1);
    });

    layout();
    await signIn();
    await refreshState();
    await loadHistory();
    P.amount = Math.min(P.config.maxBet, Math.max(P.config.minBet, 10));
    $('amount').value = String(P.amount);
    paintControls();
    draw();
    setInterval(refreshState, 30000);
    setInterval(refreshMe, 20000);
  })();
})();
