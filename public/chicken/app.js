'use strict';

/**
 * Chicken Road page — canvas game scene.
 *
 * The whole play area is one <canvas> drawn like a first-person road: dashes
 * race to a vanishing point, multiplier badges are painted on the asphalt,
 * traffic swells as it gets close, and the chicken stands in the near
 * foreground. The server still owns the run — every step is one request and
 * the answer carries the whole round — so the scene only draws what the
 * server paid.
 *
 * Layout of this file:
 *   1. identity, API and wallet plumbing shared by every game page
 *   2. a small WebAudio kit (no audio files)
 *   3. the scene: backdrop, road, traffic, chicken, particles
 *   4. HUD + controls, then the game flow
 */

(function () {
  const t = (key, vars) => window.I18n.t(key, vars);
  const $ = (id) => document.getElementById(id);

  const tg = window.Telegram && window.Telegram.WebApp;
  if (tg) {
    try {
      tg.ready();
      tg.expand();
      if (tg.setHeaderColor) tg.setHeaderColor('#0a0710');
      if (tg.setBackgroundColor) tg.setBackgroundColor('#0a0710');
      if (tg.disableVerticalSwipes) tg.disableVerticalSwipes();
    } catch (err) {
      /* older Telegram clients */
    }
  }

  const params = new URLSearchParams(location.search);
  const devMode = params.get('dev') === '1';
  const calm = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const fmt = (n) => Math.max(0, Math.round(Number(n) || 0)).toLocaleString('en-US');
  const mult = (n) => {
    const value = Number(n) || 0;
    return value >= 100 ? String(Math.round(value)) : value.toFixed(2);
  };
  const shortHash = (v) => (v ? String(v).slice(0, 10) + '…' + String(v).slice(-6) : '');
  const live = () => !!K.round && K.round.status === 'live';

  /* ------------------------------- state ---------------------------------- */

  const K = {
    token: '',
    me: null,
    paused: false,
    config: { minBet: 10, maxBet: 500, houseEdge: 4, maxMultiplier: 1000 },
    ladder: [1],
    lanes: 20,
    round: null,
    amount: 10,
    busy: false,
    result: null,
    fx: '', // guards the crash / win animation to one run
    seenLive: '', // the round id this page has watched while live
    shown: { mult: 1, cash: 0 },
    anim: {},
    animTo: {},
  };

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
      if (window.Presence) window.Presence.beat(K.token);
      paintWallet();
    } catch (err) {
      K.token = '';
      K.me = null;
      paintWallet();
      if (devMode) setResult('chicken.signInFailed', {}, 'bad');
    }
  }

  /* -------------------------------- wallet -------------------------------- */

  function paintWallet() {
    $('walletAmount').textContent = fmt(K.me ? K.me.balance : 0);
    $('walletChip').href = devMode ? '/?wallet=1&dev=1' : '/?wallet=1';
    paintAvatar();
  }

  // The Telegram profile picture, with the player's initial until it loads.
  function paintAvatar() {
    const box = $('avatar');
    if (!box) return;
    box.href = devMode ? '/?wallet=1&dev=1' : '/?wallet=1';
    const name = String((K.me && (K.me.username || '')) || '').trim();
    const initial = (name.charAt(0) || '?').toUpperCase();
    const photo = String((K.me && K.me.photoUrl) || '').trim();

    if (!photo) {
      box.dataset.photo = '';
      box.innerHTML = '<span></span>';
      box.firstChild.textContent = initial;
      return;
    }
    if (box.dataset.photo === photo) return;
    box.dataset.photo = photo;

    const img = new Image();
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.onerror = function () {
      box.dataset.photo = '';
      box.innerHTML = '<span></span>';
      box.firstChild.textContent = initial;
    };
    img.src = photo;
    box.innerHTML = '';
    box.appendChild(img);
  }

  function applyBalance(balance) {
    if (balance == null) return;
    if (!K.me) K.me = { balance: 0 };
    K.me.balance = balance;
    paintWallet();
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

  /* --------------------------------- audio -------------------------------- */

  const sound = { muted: false, ctx: null, bus: null, noise: null, amb: null };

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
        const len = Math.floor(sound.ctx.sampleRate * 0.6);
        sound.noise = sound.ctx.createBuffer(1, len, sound.ctx.sampleRate);
        const data = sound.noise.getChannelData(0);
        for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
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

  function noiseBurst(opts) {
    const ctx = audio();
    if (!ctx) return;
    const {
      type = 'bandpass',
      from = 800,
      to = 300,
      dur = 0.3,
      level = 0.08,
      q = 1.2,
      delay = 0,
      attack = 0.01,
    } = opts || {};
    const at = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = sound.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(from, at);
    if (to !== from) filter.frequency.exponentialRampToValueAtTime(to, at + dur);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, at);
    env.gain.exponentialRampToValueAtTime(level, at + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    src.connect(filter);
    filter.connect(env);
    env.connect(sound.bus);
    src.start(at);
    src.stop(at + dur + 0.05);
  }

  function blip(freq, endFreq, dur, type, level, delay) {
    const ctx = audio();
    if (!ctx) return;
    const at = ctx.currentTime + (delay || 0);
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, at);
    if (endFreq && endFreq !== freq) osc.frequency.exponentialRampToValueAtTime(endFreq, at + dur);
    env.gain.setValueAtTime(0.0001, at);
    env.gain.exponentialRampToValueAtTime(level || 0.08, at + 0.01);
    env.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    osc.connect(env);
    env.connect(sound.bus);
    osc.start(at);
    osc.stop(at + dur + 0.04);
  }

  // Low traffic rush under a live run. Fades rather than clicks.
  function startAmbient() {
    const ctx = audio();
    if (!ctx || sound.amb) return;
    const src = ctx.createBufferSource();
    src.buffer = sound.noise;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 320;
    filter.Q.value = 0.6;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, ctx.currentTime);
    env.gain.linearRampToValueAtTime(0.03, ctx.currentTime + 0.8);
    src.connect(filter);
    filter.connect(env);
    env.connect(sound.bus);
    src.start();
    sound.amb = { src, env };
  }

  function stopAmbient() {
    if (!sound.amb || !sound.ctx) return;
    const { src, env } = sound.amb;
    sound.amb = null;
    const at = sound.ctx.currentTime;
    try {
      env.gain.cancelScheduledValues(at);
      env.gain.setValueAtTime(Math.max(0.0001, env.gain.value), at);
      env.gain.linearRampToValueAtTime(0.0001, at + 0.35);
      src.stop(at + 0.4);
    } catch (err) {
      /* already stopped */
    }
  }

  function sfxHop() {
    blip(430, 700, 0.12, 'triangle', 0.05);
    noiseBurst({ from: 1700, to: 640, dur: 0.12, level: 0.028, q: 2.4 });
  }

  function sfxLand() {
    blip(230, 140, 0.09, 'sine', 0.05, 0.17);
  }

  function sfxPass() {
    noiseBurst({ type: 'bandpass', from: 340, to: 1500, dur: 0.42, level: 0.03, q: 3.2, delay: 0.05 });
  }

  function sfxWin() {
    [523, 659, 784, 1047].forEach(function (f, i) {
      blip(f, f, 0.18, 'sine', 0.07, i * 0.075);
    });
    [1319, 1568, 2093].forEach(function (f, i) {
      blip(f, f, 0.14, 'triangle', 0.035, 0.3 + i * 0.07);
    });
    noiseBurst({ from: 5200, to: 2200, dur: 0.4, level: 0.02, q: 1.4, delay: 0.2 });
  }

  function sfxCrash() {
    const ctx = audio();
    if (!ctx) return;
    const src = ctx.createBufferSource();
    src.buffer = sound.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 900;
    const env = ctx.createGain();
    const at = ctx.currentTime;
    env.gain.setValueAtTime(0.0001, at);
    env.gain.exponentialRampToValueAtTime(0.24, at + 0.01);
    env.gain.exponentialRampToValueAtTime(0.0001, at + 0.34);
    src.connect(filter);
    filter.connect(env);
    env.connect(sound.bus);
    src.start(at);
    src.stop(at + 0.36);
    blip(180, 46, 0.44, 'sawtooth', 0.1);
    noiseBurst({ from: 2600, to: 900, dur: 0.28, level: 0.06, q: 6, delay: 0.02 });
  }

  function sfxStart() {
    blip(320, 640, 0.14, 'triangle', 0.05);
    blip(640, 960, 0.12, 'sine', 0.04, 0.08);
  }

  function paintSound() {
    const btn = $('soundBtn');
    btn.textContent = sound.muted ? '🔇' : '🔊';
    btn.setAttribute('aria-pressed', sound.muted ? 'false' : 'true');
    btn.setAttribute('aria-label', sound.muted ? 'Sound off' : 'Sound on');
    if (sound.muted) stopAmbient();
    else if (live()) startAmbient();
  }

  function haptic(kind) {
    if (!tg || !tg.HapticFeedback) return;
    try {
      if (kind === 'success') tg.HapticFeedback.notificationOccurred('success');
      else if (kind === 'error') tg.HapticFeedback.notificationOccurred('error');
      else if (kind === 'medium') tg.HapticFeedback.impactOccurred('medium');
      else tg.HapticFeedback.impactOccurred('light');
    } catch (err) {
      /* no haptics */
    }
  }

  /* ================================ SCENE ================================= */

  const ARENA = $('arena');
  const canvas = $('scene');
  const ctx = canvas.getContext('2d');

  /* Camera sits this far behind the chicken, in lane units. */
  const CAM_DEPTH = 3.7;
  /* Half the road length seen inside a lane, in lane units. Bigger means a
     taller band on screen and longer stretches of road to watch. */
  const ROAD_HALF = 2.9;
  /* Pavement width outside each kerb, in lane units. */
  const WALK = 0.48;
  /* How much of the stage the road fills. Above 1 the camera sits closer: the
     chicken, traffic and discs read bigger and the pavement is trimmed off the
     top and bottom edges, while the whole asphalt band stays on screen. */
  const CAM_ZOOM = 1.35;
  const Z_FAR = 34;
  const HOP_MS = 400;
  const LANE_MAX = 20;

  const view = { w: 360, h: 320, dpr: 1, horizon: 96, vk: 640 };
  const cam = { z: -CAM_DEPTH, target: -CAM_DEPTH, shake: 0, flash: 0, tone: '255,90,70', flashAt: 0 };
  const chick = { z: 0, hopStart: -1e6, tumbleStart: -1e6, cheerStart: -1e6, cheer: '' };

  const parts = [];
  const floats = [];
  const traffic = [];

  /* Stable pseudo-random, so the same world looks the same every frame. */
  function hash01(n) {
    const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  }

  /* Top-down camera: the road runs left to right, so lanes are columns and
     the chicken holds station a third of the way across. */
  let SCALE = 76;
  const depthOf = (x, z) => z - (cam.z + CAM_DEPTH) + 1;
  const unitAt = () => SCALE;
  const yAt = (x) => view.h * 0.5 + x * SCALE;
  const xAt = (x, z) => view.w * 0.3 + (z - (cam.z + CAM_DEPTH)) * SCALE;

  function resize() {
    const rect = ARENA.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    view.w = Math.max(240, Math.round(rect.width));
    view.h = Math.max(220, Math.round(rect.height));
    view.dpr = dpr;
    canvas.width = Math.round(view.w * dpr);
    canvas.height = Math.round(view.h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    view.horizon = Math.round(view.h * 0.3);
    view.vk = (view.h * 0.86 - view.horizon) * CAM_DEPTH;
  }

  function quad(x0, y0, x1, y1, x2, y2, x3, y3, fill) {
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x3, y3);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }

  /* ------------------------------ the world ------------------------------- */

  /* Top-down board, like the reference game: a wide asphalt band that fills
     the stage, dashed lane lines, dark multiplier discs and traffic sliding
     up and down inside the lanes. */

  function fitScale() {
    SCALE = Math.min((view.h * CAM_ZOOM) / (ROAD_HALF * 2 + WALK * 2), view.w / 4.5);
  }

  const ROAD_TOP = () => yAt(-ROAD_HALF);
  const ROAD_BOT = () => yAt(ROAD_HALF);

  function quad(x0, y0, x1, y1, x2, y2, x3, y3, fill) {
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x3, y3);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }

  function rr(x, y, w, h, r) {
    const rad = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }

  function shade(hex, amount) {
    const m = /^#([0-9a-f]{6})$/i.exec(hex);
    if (!m) return hex;
    const n = parseInt(m[1], 16);
    const r = clamp(((n >> 16) & 255) + amount, 0, 255);
    const g = clamp(((n >> 8) & 255) + amount, 0, 255);
    const b = clamp((n & 255) + amount, 0, 255);
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }

  /* Dark ground the road sits on: the strips above and below the pavement
     stay near-black, with a faint lift behind the asphalt so the road edge
     reads without a bright wash around it. */
  function drawBackdrop() {
    const bg = ctx.createLinearGradient(0, 0, 0, view.h);
    bg.addColorStop(0, '#080b14');
    bg.addColorStop(0.5, '#0d1220');
    bg.addColorStop(1, '#06080f');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, view.w, view.h);

    const cy = (ROAD_TOP() + ROAD_BOT()) / 2;
    const lift = ctx.createRadialGradient(view.w / 2, cy, SCALE * 0.2, view.w / 2, cy, Math.max(view.w, view.h) * 0.72);
    lift.addColorStop(0, 'rgba(96, 116, 160, 0.16)');
    lift.addColorStop(0.55, 'rgba(40, 52, 80, 0.05)');
    lift.addColorStop(1, 'rgba(0, 0, 0, 0.34)');
    ctx.fillStyle = lift;
    ctx.fillRect(0, 0, view.w, view.h);
  }

  function drawRoad() {
    const top = ROAD_TOP();
    const bottom = ROAD_BOT();
    const pad = Math.max(4, SCALE * 0.06);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.13)';
    ctx.fillRect(0, top - pad, view.w, bottom - top + pad * 2);

    const g = ctx.createLinearGradient(0, top, 0, bottom);
    g.addColorStop(0, '#74787d');
    g.addColorStop(0.45, '#5f6368');
    g.addColorStop(1, '#4e5257');
    ctx.fillStyle = g;
    ctx.fillRect(0, top, view.w, bottom - top);

    // both kerbs cast a soft shade back onto the asphalt
    const shadeTop = ctx.createLinearGradient(0, top, 0, top + SCALE * 0.5);
    shadeTop.addColorStop(0, 'rgba(10, 14, 22, 0.38)');
    shadeTop.addColorStop(1, 'rgba(10, 14, 22, 0)');
    ctx.fillStyle = shadeTop;
    ctx.fillRect(0, top, view.w, SCALE * 0.5);
    const shadeBot = ctx.createLinearGradient(0, bottom - SCALE * 0.5, 0, bottom);
    shadeBot.addColorStop(0, 'rgba(10, 14, 22, 0)');
    shadeBot.addColorStop(1, 'rgba(10, 14, 22, 0.38)');
    ctx.fillStyle = shadeBot;
    ctx.fillRect(0, bottom - SCALE * 0.5, view.w, SCALE * 0.5);

    const lane = K.round ? K.round.lane : 0;
    const first = Math.floor(cam.z + CAM_DEPTH) - 1;

    for (let n = first; n <= first + 9; n++) {
      const x0 = xAt(0, n);
      const x1 = xAt(0, n + 1);
      if (x1 < -20 || x0 > view.w + 20) continue;
      if (n % 2 === 0) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
        ctx.fillRect(x0, top, x1 - x0, bottom - top);
      }
      if (n < lane) {
        ctx.fillStyle = 'rgba(46, 224, 138, 0.09)';
        ctx.fillRect(x0, top, x1 - x0, bottom - top);
      }
      if (live() && n === lane) {
        ctx.fillStyle = 'rgba(255, 182, 46, 0.11)';
        ctx.fillRect(x0, top, x1 - x0, bottom - top);
      }
    }

    ctx.save();
    ctx.setLineDash([Math.max(7, SCALE * 0.17), Math.max(6, SCALE * 0.13)]);
    ctx.lineWidth = Math.max(2, SCALE * 0.045);
    // the painted lines fade out near both kerbs
    const lineFade = ctx.createLinearGradient(0, top, 0, bottom);
    lineFade.addColorStop(0, 'rgba(255, 255, 255, 0)');
    lineFade.addColorStop(0.16, 'rgba(255, 255, 255, 0.72)');
    lineFade.addColorStop(0.84, 'rgba(255, 255, 255, 0.72)');
    lineFade.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.strokeStyle = lineFade;
    for (let n = first; n <= first + 10; n++) {
      const sx = xAt(0, n);
      if (sx < -20 || sx > view.w + 20) continue;
      ctx.beginPath();
      ctx.moveTo(sx, top + 2);
      ctx.lineTo(sx, bottom - 2);
      ctx.stroke();
    }
    ctx.restore();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.lineWidth = Math.max(2, SCALE * 0.05);
    ctx.beginPath();
    ctx.moveTo(0, top);
    ctx.lineTo(view.w, top);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, bottom);
    ctx.lineTo(view.w, bottom);
    ctx.stroke();
  }

  /* Dark discs painted in the lanes ahead, with the multiplier they pay. */
  function drawBadges() {
    const lane = K.round ? K.round.lane : 0;
    const fatal = K.round && K.round.status === 'lost' && K.round.fatalLane ? K.round.fatalLane - 1 : -1;
    const cy = (ROAD_TOP() + ROAD_BOT()) / 2;
    const worst = Math.min(LANE_MAX, lane + 5);

    for (let n = lane + 1; n <= worst; n++) {
      const cx = xAt(0, n + 0.5);
      if (cx < -60 || cx > view.w + 60) continue;
      const r = SCALE * 0.31;
      const hot = n === lane + 1;
      const val = K.ladder ? K.ladder[n] || 1 : 1;

      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      const disc = ctx.createRadialGradient(cx, cy - r * 0.4, r * 0.1, cx, cy, r);
      disc.addColorStop(0, n === fatal ? '#5d2a28' : '#565a60');
      disc.addColorStop(1, n === fatal ? '#241413' : '#33363b');
      ctx.fillStyle = disc;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.lineWidth = Math.max(1, r * 0.07);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.86, 0, Math.PI * 2);
      ctx.clip();
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.22)';
      ctx.lineWidth = Math.max(1, r * 0.045);
      for (let i = -3; i <= 3; i++) {
        ctx.beginPath();
        ctx.moveTo(cx - r, cy + i * r * 0.2);
        ctx.lineTo(cx + r, cy + i * r * 0.2);
        ctx.stroke();
      }
      ctx.restore();

      ctx.save();
      ctx.font = '700 ' + Math.max(7, r * 0.74).toFixed(1) + 'px Orbitron, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = n === fatal ? '#ffb3aa' : '#ffffff';
      ctx.fillText(mult(val) + 'x', cx, cy + r * 0.04);
      ctx.restore();

      if (hot && discClear(n)) {
        // soft glow on the next lane's disc, never a hard target ring
        ctx.save();
        ctx.shadowColor = 'rgba(255, 47, 60, 0.8)';
        ctx.shadowBlur = Math.max(6, r * 0.55);
        ctx.beginPath();
        ctx.arc(cx, cy, r * 0.9, -0.4, Math.PI * 1.68);
        ctx.strokeStyle = 'rgba(255, 74, 84, 0.92)';
        ctx.lineWidth = Math.max(2, r * 0.13);
        ctx.lineCap = 'round';
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  /* A car crossing the "next lane" disc would make its marker look like a
     halo around the car, so the marker steps back while one is on it. */
  function discClear(lane) {
    const t = performance.now() / 1000;
    const span = ROAD_HALF + 1.2;
    for (let i = 0; i < traffic.length; i++) {
      const car = traffic[i];
      if (car.lane !== lane) continue;
      const p = (((t * car.speed + car.phase) % 1) + 1) % 1;
      const x = car.dir > 0 ? -span + p * span * 2 : span - p * span * 2;
      if (Math.abs(x) < 1.2) return false;
    }
    return true;
  }

  /* A striped road barrier, seen from above. */
  function drawBarricade(cx, cy) {
    const W = SCALE * 0.88;
    const H = SCALE * 0.24;
    ctx.save();
    ctx.translate(cx, cy);

    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    rr(-W / 2 + 2, -H / 2 + 4, W, H, H * 0.25);
    ctx.fill();

    // legs poking out at both ends
    ctx.fillStyle = '#c9ccd2';
    rr(-W / 2 - H * 0.18, -H * 0.1, H * 0.3, H * 1.2, H * 0.12);
    ctx.fill();
    rr(W / 2 - H * 0.12, -H * 0.1, H * 0.3, H * 1.2, H * 0.12);
    ctx.fill();

    rr(-W / 2, -H / 2, W, H, H * 0.25);
    ctx.save();
    ctx.clip();
    ctx.fillStyle = '#ffb020';
    ctx.fillRect(-W / 2, -H / 2, W, H);
    ctx.fillStyle = '#33363b';
    const step = H * 0.9;
    for (let sx = -W / 2 - H; sx < W / 2 + H; sx += step * 2) {
      ctx.beginPath();
      ctx.moveTo(sx, H / 2);
      ctx.lineTo(sx + H, -H / 2);
      ctx.lineTo(sx + H + step, -H / 2);
      ctx.lineTo(sx + step, H / 2);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    rr(-W / 2, -H / 2, W, H, H * 0.25);
    ctx.strokeStyle = 'rgba(20, 24, 32, 0.5)';
    ctx.lineWidth = Math.max(1, H * 0.06);
    ctx.stroke();
    ctx.restore();
  }

  /* One barricade holds the lane the chicken is standing in, keeping the
     traffic off it. As soon as the chicken crosses, the barricade goes with
     it to the new lane. */
  function drawBarricades() {
    const lane = K.round ? K.round.lane : 0;
    // one barricade travels with the chicken in its current lane (once it
    // has crossed safely), the other stays in the previous lane; both are
    // centered in their lanes, never on a divider line
    const by = yAt(ROAD_HALF * 0.4);
    drawBarricade(xAt(0, lane + 0.5), by);
    if (lane >= 1) drawBarricade(xAt(0, lane - 0.5), by);
  }

  /* ----------------------------- the street ------------------------------- */

  /* Pavements either side of the road: a soft grey band that darkens away
     from the kerb, paving joints and a bright curb line. */
  function drawSidewalks() {
    const top = ROAD_TOP();
    const bottom = ROAD_BOT();
    const sw = SCALE * WALK;

    for (const side of [-1, 1]) {
      const y0 = side < 0 ? top - sw : bottom;
      const g = ctx.createLinearGradient(0, y0, 0, y0 + sw);
      g.addColorStop(side < 0 ? 0 : 1, '#767c88');
      g.addColorStop(side < 0 ? 1 : 0, '#a9afba');
      ctx.fillStyle = g;
      ctx.fillRect(0, y0, view.w, sw);
    }

    // paving joints, kept on the same rhythm as the street furniture
    ctx.strokeStyle = 'rgba(18, 22, 32, 0.15)';
    ctx.lineWidth = Math.max(1, SCALE * 0.018);
    const gap = 0.85;
    const first = Math.floor((cam.z - CAM_DEPTH) / gap) - 1;
    ctx.beginPath();
    for (let k = first; k < first + 24; k++) {
      const sx = xAt(0, k * gap);
      if (sx < -20 || sx > view.w + 20) continue;
      ctx.moveTo(sx, top - sw);
      ctx.lineTo(sx, top);
      ctx.moveTo(sx, bottom);
      ctx.lineTo(sx, bottom + sw);
    }
    ctx.stroke();

    ctx.fillStyle = 'rgba(244, 246, 252, 0.5)';
    ctx.fillRect(0, top - sw, view.w, Math.max(2, SCALE * 0.035));
    ctx.fillRect(0, bottom + sw - Math.max(2, SCALE * 0.035), view.w, Math.max(2, SCALE * 0.035));
    ctx.fillStyle = 'rgba(10, 14, 24, 0.28)';
    ctx.fillRect(0, top - sw - Math.max(2, SCALE * 0.02), view.w, Math.max(2, SCALE * 0.02));
    ctx.fillRect(0, bottom + sw, view.w, Math.max(2, SCALE * 0.02));
  }

  /* A tree seen from above: shadow, then a round leafy canopy. */
  function treeTop(cx, cy, r) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.2)';
    ctx.beginPath();
    ctx.arc(cx + r * 0.22, cy + r * 0.3, r, 0, Math.PI * 2);
    ctx.fill();
    const g = ctx.createRadialGradient(cx - r * 0.4, cy - r * 0.4, r * 0.15, cx, cy, r);
    g.addColorStop(0, '#3f8a4f');
    g.addColorStop(1, '#235c33');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
    ctx.beginPath();
    ctx.arc(cx - r * 0.3, cy - r * 0.3, r * 0.45, 0, Math.PI * 2);
    ctx.fill();
  }

  /* Street lamps on the pavement, with a warm pool of light on the road. */
  function lampTop(cx, cy, side) {
    const poolY = side < 0 ? ROAD_TOP() + SCALE * 0.4 : ROAD_BOT() - SCALE * 0.4;
    const g = ctx.createRadialGradient(cx, poolY, 0, cx, poolY, SCALE * 0.72);
    g.addColorStop(0, 'rgba(255, 232, 168, 0.22)');
    g.addColorStop(1, 'rgba(255, 232, 168, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(cx, poolY, SCALE * 0.72, SCALE * 0.46, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#2c3242';
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(2, SCALE * 0.07), 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffe9b0';
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(1.5, SCALE * 0.045), 0, Math.PI * 2);
    ctx.fill();
  }

  function drawStreetProps() {
    const gap = 2.35;
    const start = Math.floor((cam.z - CAM_DEPTH) / gap);
    for (let k = start - 1; k < start + 9; k++) {
      const cx = xAt(0, (k + 0.5) * gap);
      if (cx < -50 || cx > view.w + 50) continue;
      const yTop = ROAD_TOP() - SCALE * 0.24;
      const yBottom = ROAD_BOT() + SCALE * 0.24;
      if (k % 2 === 0) {
        lampTop(cx, yTop, -1);
        treeTop(cx, yBottom, SCALE * 0.16);
      } else {
        treeTop(cx, yTop, SCALE * 0.16);
        lampTop(cx, yBottom, 1);
      }
    }
  }

  function drawFinish() {
    const zf = K.lanes;
    const cx = xAt(0, zf);
    if (cx < -60 || cx > view.w + 60) return;
    const top = ROAD_TOP();
    const bottom = ROAD_BOT();
    const rows = 8;
    const cols = 2;
    const w = SCALE * 0.42;
    const h = (bottom - top) / rows;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        ctx.fillStyle = (r + c) % 2 === 0 ? '#f7f7f2' : '#23262d';
        ctx.fillRect(cx - w / 2 + (c * w) / cols, top + r * h, w / cols + 0.5, h + 0.5);
      }
    }
    ctx.font = '800 ' + Math.max(7, SCALE * 0.2).toFixed(1) + 'px Orbitron, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.fillText(t('chicken.finish'), cx, top - Math.max(8, SCALE * 0.22));
  }

  /* Vehicle shapes, in lane units: len runs along the lane, wide across it. */
  const VEHICLE_SHAPES = {
    sedan: { len: 1.0, wide: 0.46 },
    hatch: { len: 0.8, wide: 0.44 },
    taxi: { len: 1.0, wide: 0.46 },
    police: { len: 1.06, wide: 0.48 },
    suv: { len: 1.14, wide: 0.5 },
    van: { len: 1.2, wide: 0.52 },
    truck: { len: 1.15, wide: 0.52 },
    bus: { len: 1.3, wide: 0.56 },
  };

  const VEHICLE_KINDS = ['sedan', 'sedan', 'hatch', 'hatch', 'taxi', 'suv', 'van', 'truck', 'bus', 'police'];

  const VEHICLE_PAINTS = {
    sedan: ['#ff5252', '#3ba7ff', '#8b5cf6', '#2ee08a', '#f2f4ff', '#ff7ab8', '#ffb020'],
    hatch: ['#ffb020', '#3ba7ff', '#ff7ab8', '#c9d2e3', '#ff5252'],
    taxi: ['#ffc02e'],
    police: ['#e9eef8'],
    suv: ['#2f3c55', '#4c5670', '#7a4d3a', '#38455f'],
    van: ['#f2f4ff', '#c9d2e3', '#ffb020', '#3ba7ff'],
    truck: ['#3ba7ff', '#ff5252', '#8b5cf6', '#2ee08a'],
    bus: ['#3ba7ff', '#ff5252', '#ffb020'],
  };

  /**
   * One vehicle seen from above, nose pointing up the screen.
   * W is across the lane, H is its length.
   */
  function drawVehicleTop(W, H, color, kind, light) {
    const r = Math.min(W, H) * 0.24;
    const long = kind === 'truck' || kind === 'bus' || kind === 'van';

    ctx.fillStyle = 'rgba(0, 0, 0, 0.3)';
    rr(-W / 2 + 3, -H / 2 + 5, W, H, r);
    ctx.fill();

    // wheels
    ctx.fillStyle = '#15181f';
    const ww = W * 0.15;
    const wh = H * (long ? 0.1 : 0.16);
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        rr(sx * (W / 2) - (sx > 0 ? ww : 0), sy * (H / 2) - (sy > 0 ? wh : 0), ww, wh, ww * 0.35);
        ctx.fill();
      }
    }

    const body = ctx.createLinearGradient(-W / 2, 0, W / 2, 0);
    body.addColorStop(0, shade(color, -32));
    body.addColorStop(0.35, color);
    body.addColorStop(0.7, shade(color, 18));
    body.addColorStop(1, shade(color, -38));
    rr(-W / 2, -H / 2, W, H, r);
    ctx.fillStyle = body;
    ctx.fill();
    ctx.strokeStyle = 'rgba(12, 16, 24, 0.5)';
    ctx.lineWidth = Math.max(1, W * 0.03);
    ctx.stroke();

    // a glassy sheen down one flank, so the roof catches the light
    ctx.save();
    rr(-W / 2, -H / 2, W, H, r);
    ctx.clip();
    const sheen = ctx.createLinearGradient(-W / 2, -H / 2, W / 2, H / 2);
    sheen.addColorStop(0, 'rgba(255, 255, 255, 0.17)');
    sheen.addColorStop(0.45, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(-W / 2, -H / 2, W, H);
    ctx.restore();

    // glass, roof and lights are laid out differently per body style
    ctx.fillStyle = 'rgba(20, 32, 48, 0.92)';
    rr(-W * 0.31, -H * 0.43, W * 0.62, H * 0.15, r * 0.4);
    ctx.fill();
    rr(-W * 0.29, H * (kind === 'bus' ? 0.34 : 0.2), W * 0.58, H * 0.11, r * 0.35);
    ctx.fill();

    if (kind === 'bus') {
      ctx.fillStyle = shade(color, 34);
      rr(-W * 0.36, -H * 0.2, W * 0.72, H * 0.46, r * 0.3);
      ctx.fill();
      ctx.fillStyle = 'rgba(233, 238, 248, 0.4)';
      rr(-W * 0.24, -H * 0.14, W * 0.3, H * 0.12, 2);
      ctx.fill();
      rr(-W * 0.24, H * 0.14, W * 0.3, H * 0.12, 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(18, 24, 34, 0.45)';
      for (let i = -2; i <= 2; i++) {
        ctx.fillRect(-W * 0.47, i * H * 0.14, W * 0.05, H * 0.055);
        ctx.fillRect(W * 0.42, i * H * 0.14, W * 0.05, H * 0.055);
      }
    } else if (kind === 'truck') {
      // cab at the front, ribbed cargo box over the rear
      ctx.fillStyle = shade(color, 26);
      rr(-W * 0.45, -H * 0.06, W * 0.9, H * 0.52, r * 0.3);
      ctx.fill();
      ctx.strokeStyle = 'rgba(12, 16, 24, 0.3)';
      ctx.lineWidth = Math.max(1, W * 0.022);
      for (let i = 1; i <= 3; i++) {
        ctx.beginPath();
        ctx.moveTo(-W * 0.42, -H * 0.06 + (H * 0.52 * i) / 4);
        ctx.lineTo(W * 0.42, -H * 0.06 + (H * 0.52 * i) / 4);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(20, 32, 48, 0.9)';
      rr(-W * 0.28, -H * 0.42, W * 0.56, H * 0.14, r * 0.3);
      ctx.fill();
    } else if (kind === 'van') {
      ctx.fillStyle = shade(color, 28);
      rr(-W * 0.33, -H * 0.24, W * 0.66, H * 0.52, r * 0.3);
      ctx.fill();
      ctx.strokeStyle = 'rgba(240, 243, 250, 0.5)';
      ctx.lineWidth = Math.max(1, W * 0.022);
      for (const sx of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(sx * W * 0.38, -H * 0.34);
        ctx.lineTo(sx * W * 0.38, H * 0.3);
        ctx.stroke();
      }
    } else {
      ctx.fillStyle = shade(color, 26);
      rr(-W * 0.33, -H * 0.19, W * 0.66, H * 0.3, r * 0.3);
      ctx.fill();
    }

    ctx.fillStyle = '#fff0b8';
    ctx.fillRect(-W * 0.38, -H / 2 + H * 0.015, W * 0.16, H * 0.03);
    ctx.fillRect(W * 0.22, -H / 2 + H * 0.015, W * 0.16, H * 0.03);
    ctx.fillStyle = '#ff5b4c';
    ctx.fillRect(-W * 0.38, H / 2 - H * 0.045, W * 0.16, H * 0.03);
    ctx.fillRect(W * 0.22, H / 2 - H * 0.045, W * 0.16, H * 0.03);

    if (kind === 'taxi') {
      ctx.fillStyle = '#fff6d8';
      rr(-W * 0.15, -H * 0.07, W * 0.3, H * 0.09, 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(22, 24, 30, 0.85)';
      for (let i = 0; i < 4; i++) {
        ctx.fillRect(-W * 0.46 + i * W * 0.24, -H * 0.26, W * 0.11, H * 0.03);
        ctx.fillRect(-W * 0.46 + i * W * 0.24, H * 0.2, W * 0.11, H * 0.03);
      }
    } else if (kind === 'police') {
      ctx.fillStyle = '#1b2130';
      ctx.fillRect(-W * 0.5, -H * 0.03, W, H * 0.075);
      if (light) {
        ctx.fillStyle = '#ff3b3b';
        rr(-W * 0.36, -H * 0.16, W * 0.32, H * 0.075, 2);
        ctx.fill();
        ctx.fillStyle = '#3b6dff';
        rr(W * 0.04, -H * 0.16, W * 0.32, H * 0.075, 2);
        ctx.fill();
      }
    } else if (kind === 'suv') {
      ctx.strokeStyle = 'rgba(240, 243, 250, 0.55)';
      ctx.lineWidth = Math.max(1, W * 0.025);
      for (const sx of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(sx * W * 0.41, -H * 0.35);
        ctx.lineTo(sx * W * 0.41, H * 0.35);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(232, 238, 248, 0.25)';
      rr(-W * 0.28, -H * 0.3, W * 0.56, H * 0.12, 2);
      ctx.fill();
    }
  }

  /* Traffic slides up and down inside the lanes ahead. */
  function buildTraffic() {
    traffic.length = 0;
    for (let n = 0; n < LANE_MAX; n++) {
      const roll = hash01(n * 5.3);
      // at most two cars per lane, so they never stack on top of each other
      const count = roll < 0.4 ? 1 : 2;
      for (let i = 0; i < count; i++) {
        const seed = n * 31 + i * 7;
        const kind = VEHICLE_KINDS[Math.floor(hash01(seed + 2) * VEHICLE_KINDS.length) % VEHICLE_KINDS.length];
        const paints = VEHICLE_PAINTS[kind] || VEHICLE_PAINTS.sedan;
        traffic.push({
          lane: n,
          kind,
          color: paints[Math.floor(hash01(seed + 3) * paints.length) % paints.length],
          // every car in a lane shares one speed, so they never catch up
          // with each other and stack on top of one another
          dir: n % 2 === 0 ? 1 : -1,
          speed: 0.24 + hash01(n * 9.7) * 0.2,
          // cars in one lane are spread evenly over the whole run, so they
          // never catch up with each other
          phase: (i / count) % 1,
          light: kind === 'police' ? true : hash01(seed + 8) > 0.72,
        });
      }
    }
  }

  function drawTraffic(now) {
    const lane = K.round ? K.round.lane : 0;
    const t = now / 1000;
    const list = traffic
      .filter((car) => car.lane > lane && car.lane <= lane + 7)
      .sort((a, b) => b.lane - a.lane);

    // cars slide in from under the kerbs, so keep them on the asphalt
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, ROAD_TOP(), view.w, ROAD_BOT() - ROAD_TOP());
    ctx.clip();

    for (let i = 0; i < list.length; i++) {
      const car = list[i];
      const p = (((t * car.speed + car.phase) % 1) + 1) % 1;
      // cars run well past the kerbs, so they slide in from off the asphalt
      // and same-lane cars keep a clear gap
      const span = ROAD_HALF + 1.2;
      const x = car.dir > 0 ? -span + p * span * 2 : span - p * span * 2;
      const shape = VEHICLE_SHAPES[car.kind] || VEHICLE_SHAPES.sedan;
      const W = SCALE * shape.wide;
      const H = SCALE * shape.len;

      ctx.save();
      ctx.translate(xAt(0, car.lane + 0.5), yAt(x));
      if (car.dir < 0) ctx.scale(1, -1);
      drawVehicleTop(W, H, car.color, car.kind, car.light);
      ctx.restore();
    }
    ctx.restore();
  }

  /* ------------------------------- chicken -------------------------------- */

  function leg(hipX, phase) {
    ctx.save();
    ctx.translate(hipX, -34);
    ctx.rotate(phase);
    ctx.strokeStyle = '#f7a11a';
    ctx.lineWidth = 6.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 30);
    ctx.stroke();
    ctx.lineWidth = 5.5;
    ctx.beginPath();
    ctx.moveTo(-8, 34);
    ctx.lineTo(0, 30);
    ctx.lineTo(8, 34);
    ctx.stroke();
    ctx.restore();
  }

  /** The chicken, drawn in a 130-unit-tall box with its feet at (0, 0). */
  function chickenArt(now, st) {
    const time = now / 1000;
    const body = ctx.createLinearGradient(0, -130, 0, 0);
    body.addColorStop(0, '#ffffff');
    body.addColorStop(0.55, '#fdfbf5');
    body.addColorStop(1, '#e7dcc6');

    const outline = 'rgba(72, 54, 40, 0.32)';

    // feet
    leg(-13, st.run ? Math.sin(time * 13) * 0.34 : 0);
    leg(11, st.run ? Math.sin(time * 13 + Math.PI) * 0.34 : 0);

    // tail feathers
    ctx.save();
    ctx.translate(-34, -70);
    ctx.rotate(-0.35);
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.ellipse(-4, -i * 7, 20 - i * 2, 7, -0.5 + i * 0.16, 0, Math.PI * 2);
      ctx.fillStyle = i === 0 ? '#efe6d2' : '#f8f2e4';
      ctx.fill();
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    ctx.restore();

    // body
    ctx.beginPath();
    ctx.ellipse(-4, -62, 37, 35, 0, 0, Math.PI * 2);
    ctx.fillStyle = body;
    ctx.fill();
    ctx.strokeStyle = outline;
    ctx.lineWidth = 2.4;
    ctx.stroke();

    // belly shade
    ctx.beginPath();
    ctx.ellipse(-6, -46, 26, 15, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(226, 213, 188, 0.5)';
    ctx.fill();

    // wing
    const flap = st.flap || 0;
    ctx.save();
    ctx.translate(-14, -58);
    ctx.rotate(-0.24 - flap * 0.55);
    ctx.beginPath();
    ctx.ellipse(0, 0, 17, 12, -0.15, 0, Math.PI * 2);
    ctx.fillStyle = '#f3ecdc';
    ctx.fill();
    ctx.strokeStyle = 'rgba(72, 54, 40, 0.42)';
    ctx.lineWidth = 2.2;
    ctx.stroke();
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.moveTo(-9 + i * 3, -1 + i * 3.4);
      ctx.quadraticCurveTo(0, 4 + i * 3.4, 9 - i, -1 + i * 2.6);
      ctx.strokeStyle = 'rgba(196, 178, 148, 0.9)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }
    ctx.restore();

    // head
    ctx.beginPath();
    ctx.arc(20, -102, 27, 0, Math.PI * 2);
    ctx.fillStyle = body;
    ctx.fill();
    ctx.strokeStyle = outline;
    ctx.lineWidth = 2.4;
    ctx.stroke();

    // comb
    ctx.beginPath();
    ctx.moveTo(2, -124);
    ctx.quadraticCurveTo(5, -140, 14, -129);
    ctx.quadraticCurveTo(19, -146, 27, -130);
    ctx.quadraticCurveTo(35, -142, 38, -124);
    ctx.closePath();
    const comb = ctx.createLinearGradient(0, -146, 0, -118);
    comb.addColorStop(0, '#ff5a4a');
    comb.addColorStop(1, '#d92b1d');
    ctx.fillStyle = comb;
    ctx.fill();
    ctx.strokeStyle = 'rgba(140, 24, 16, 0.5)';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // beak
    ctx.beginPath();
    ctx.moveTo(44, -107);
    ctx.lineTo(66, -99);
    ctx.lineTo(44, -91);
    ctx.closePath();
    const beak = ctx.createLinearGradient(44, -107, 66, -91);
    beak.addColorStop(0, '#ffcf46');
    beak.addColorStop(1, '#ff8b00');
    ctx.fillStyle = beak;
    ctx.fill();
    ctx.strokeStyle = 'rgba(160, 80, 0, 0.35)';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // wattle
    ctx.beginPath();
    ctx.moveTo(43, -92);
    ctx.quadraticCurveTo(52, -80, 43, -78);
    ctx.quadraticCurveTo(35, -82, 36, -95);
    ctx.closePath();
    ctx.fillStyle = '#e3372a';
    ctx.fill();

    // eye
    if (st.tumble > 0.35) {
      ctx.strokeStyle = '#20242e';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(27, -115);
      ctx.lineTo(37, -105);
      ctx.moveTo(37, -115);
      ctx.lineTo(27, -105);
      ctx.stroke();
    } else {
      const blink = st.blink ? 0.16 : 1;
      ctx.beginPath();
      ctx.ellipse(30, -108, 9.5, 10.5 * blink, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = 'rgba(80, 60, 40, 0.28)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      if (blink > 0.5) {
        ctx.beginPath();
        ctx.arc(33, -108, 4.8, 0, Math.PI * 2);
        ctx.fillStyle = '#1d2130';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(34.8, -110, 1.7, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
      }
    }

    // blush
    ctx.beginPath();
    ctx.ellipse(22, -92, 5.5, 3.2, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 154, 150, 0.45)';
    ctx.fill();
  }

  function drawChicken(now) {
    const d = depthOf(0, chick.z);
    if (d < 0.5) return;
    const px = unitAt(0, chick.z);
    const cx = xAt(0, chick.z);
    const gy = yAt(0, chick.z);

    const hopP = clamp((now - chick.hopStart) / HOP_MS, 0, 1);
    const hopping = hopP > 0 && hopP < 1;
    const arc = hopping ? Math.sin(Math.PI * hopP) : 0;
    const lift = arc * 0.55;
    const bob = calm || hopping ? 0 : Math.sin(now / 620) * 0.012;
    const tumbling = chick.tumbleStart > 0 && now - chick.tumbleStart < 900;
    const tumble = tumbling ? clamp((now - chick.tumbleStart) / 900, 0, 1) : 0;
    const cheerT = clamp((now - chick.cheerStart) / 1000, 0, 1);
    const blink = Math.sin(now / 1400) > 0.985;

    const size = SCALE * 0.8;
    const scale = size / 130;

    // shadow on the asphalt
    ctx.save();
    ctx.globalAlpha = 0.34 * (1 - arc * 0.55);
    ctx.fillStyle = '#0a1018';
    ctx.beginPath();
    ctx.ellipse(cx, gy, 0.34 * px * (1 - arc * 0.35), 0.1 * px * (1 - arc * 0.3), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.translate(cx, gy - lift * px - bob * px);
    if (tumble > 0) {
      ctx.rotate(tumble * 1.5);
      ctx.translate(tumble * 0.22 * px, -Math.sin(tumble * Math.PI) * 0.16 * px);
    } else if (cheerT > 0 && cheerT < 1) {
      const jump = Math.abs(Math.sin(cheerT * Math.PI * 3));
      ctx.translate(0, -jump * 0.14 * px);
      ctx.rotate(Math.sin(cheerT * Math.PI * 6) * 0.05);
    }
    ctx.scale(scale * (1 + arc * 0.1), scale * (1 - arc * 0.08));
    chickenArt(now, {
      run: live(),
      flap: arc,
      tumble,
      blink,
    });
    ctx.restore();

    // multiplier chip under its feet, like the reference game
    if (K.round) {
      const label = mult(K.round.multiplier || 1) + 'x';
      const chipH = Math.max(11, px * 0.22);
      ctx.save();
      ctx.font = '800 ' + Math.max(8, chipH * 0.55).toFixed(1) + 'px Orbitron, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const chipW = ctx.measureText(label).width + chipH * 0.7;
      const chipY = gy + px * 0.08;
      rr(cx - chipW / 2, chipY, chipW, chipH, chipH * 0.28);
      ctx.fillStyle = 'rgba(32, 64, 122, 0.92)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.4)';
      ctx.lineWidth = Math.max(1, chipH * 0.05);
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.fillText(label, cx, chipY + chipH * 0.52);
      ctx.restore();
    }
  }

  /** The car that ends the run swerves across in front of the chicken. */
  function drawKiller(now) {
    if (!K.round || K.round.status !== 'lost' || !K.round.fatalLane) return;
    const elapsed = (now - chick.tumbleStart) / 1000;
    if (elapsed > 1.4) return;
    const p = clamp(elapsed / 0.36, 0, 1);
    const eased = 1 - Math.pow(1 - p, 3);
    // it arrives from the top edge of the lane and stops on the chicken
    const span = ROAD_HALF + 0.4;
    const x = -span + eased * span;
    const W = SCALE * 0.64;
    const H = SCALE * 1.5;

    ctx.save();
    ctx.translate(xAt(0, chick.z), yAt(x));
    drawVehicleTop(W, H, '#ff5252', 'truck', true);
    ctx.restore();
  }

  /* ------------------------------- effects -------------------------------- */

  function burst(kind, x, y, count, spread) {
    if (calm) return;
    for (let i = 0; i < count; i++) {
      const life = kind === 'coin' ? 0.95 : kind === 'feather' ? 1.1 : kind === 'smoke' ? 0.8 : 0.55;
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * (spread || 2.2);
      const speed = (kind === 'dust' ? 26 : 70) + Math.random() * (kind === 'dust' ? 24 : 130);
      parts.push({
        kind,
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        life: 0,
        max: life + Math.random() * 0.3,
        size: 2 + Math.random() * (kind === 'confetti' ? 4 : 3),
        rot: Math.random() * 6.28,
        spin: (Math.random() - 0.5) * 9,
        tone: Math.random(),
      });
    }
  }

  function floatText(text, x, y, color) {
    if (calm) return;
    floats.push({ text, x, y, life: 0, max: 1.05, color: color || '#ffdca0' });
  }

  function stepEffects() {
    const px = unitAt(0, chick.z);
    const x = xAt(0, chick.z);
    const y = yAt(0, chick.z);
    burst('dust', x - 0.16 * px, y, 7, 2.4);
    burst('dust', x + 0.16 * px, y, 6, 2.4);
    burst('spark', x, y - 0.3 * px, 3, 1.6);
    if (K.round) floatText(mult(K.round.multiplier) + 'x', x + 0.3 * px, y - 0.9 * px, '#ffe0a8');
  }

  function crashEffects() {
    const px = unitAt(0, chick.z);
    const x = xAt(0, chick.z);
    const y = yAt(0, chick.z) - 0.45 * px;
    burst('feather', x, y, 18, 3.4);
    burst('spark', x, y, 10, 3.6);
    burst('smoke', x, y, 7, 2.6);
    cam.shake = 13;
    cam.flash = 0.9;
    cam.tone = '255, 84, 62';
  }

  function winEffects() {
    const px = unitAt(0, chick.z);
    const x = xAt(0, chick.z);
    const y = yAt(0, chick.z) - 0.5 * px;
    burst('coin', x, y, 18, 2.8);
    burst('confetti', x, y, 16, 3.8);
    burst('spark', x, y, 8, 3);
    cam.flash = 0.5;
    cam.tone = '46, 224, 138';
  }

  function updateEffects(dt) {
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.life += dt;
      p.vy += (p.kind === 'coin' ? 620 : p.kind === 'feather' ? 190 : p.kind === 'dust' ? -20 : 260) * dt;
      p.vx *= 0.985;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.spin * dt;
      if (p.life >= p.max) parts.splice(i, 1);
    }
    for (let i = floats.length - 1; i >= 0; i--) {
      const f = floats[i];
      f.life += dt;
      f.y -= 46 * dt;
      if (f.life >= f.max) floats.splice(i, 1);
    }
    cam.shake *= Math.pow(0.0016, dt);
    if (cam.shake < 0.15) cam.shake = 0;
    cam.flash = Math.max(0, cam.flash - dt * 1.9);
  }

  function drawParticles() {
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      const a = clamp(1 - p.life / p.max, 0, 1);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      if (p.kind === 'dust') {
        ctx.fillStyle = 'rgba(224, 214, 192, 0.55)';
        ctx.beginPath();
        ctx.arc(0, 0, p.size * 2.2, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === 'smoke') {
        ctx.fillStyle = 'rgba(130, 132, 146, 0.35)';
        ctx.beginPath();
        ctx.arc(0, 0, p.size * 3, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === 'feather') {
        ctx.fillStyle = '#fdf8ec';
        ctx.beginPath();
        ctx.ellipse(0, 0, p.size * 1.6, p.size * 2.6, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === 'coin') {
        ctx.fillStyle = '#ffc23c';
        ctx.beginPath();
        ctx.arc(0, 0, p.size * 1.7, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255, 246, 200, 0.9)';
        ctx.beginPath();
        ctx.arc(-p.size * 0.4, -p.size * 0.4, p.size * 0.6, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === 'confetti') {
        ctx.fillStyle = ['#2ee08a', '#ffb62e', '#8b5cf6', '#ff5a3c'][Math.floor(p.tone * 4) % 4];
        ctx.fillRect(-p.size, -p.size * 1.6, p.size * 2, p.size * 3.2);
      } else {
        ctx.fillStyle = '#ffe08a';
        ctx.fillRect(-p.size * 0.4, -p.size * 2.4, p.size * 0.8, p.size * 4.8);
      }
      ctx.restore();
    }

    for (let i = 0; i < floats.length; i++) {
      const f = floats[i];
      const a = clamp(1 - f.life / f.max, 0, 1);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.font = '800 14px Orbitron, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = f.color;
      ctx.shadowColor = 'rgba(0, 0, 0, 0.6)';
      ctx.shadowBlur = 6;
      ctx.fillText(f.text, f.x, f.y);
      ctx.restore();
    }
  }

  /* ------------------------------- rendering ------------------------------- */

  function updateCamera(dt) {
    const k = calm ? 1 : Math.min(1, dt * 8);
    cam.z += (cam.target - cam.z) * k;
    if (Math.abs(cam.target - cam.z) < 0.002) cam.z = cam.target;
  }

  function render(now, dt) {
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    ctx.clearRect(0, 0, view.w, view.h);

    ctx.save();
    if (cam.shake > 0.15) {
      ctx.translate((Math.random() - 0.5) * cam.shake, (Math.random() - 0.5) * cam.shake);
    }

    fitScale();

    drawBackdrop();
    drawSidewalks();
    drawRoad();
    drawStreetProps();
    drawBadges();
    drawFinish();
    drawTraffic(now);
    drawBarricades();
    drawChicken(now);
    drawKiller(now);
    drawParticles();
    ctx.restore();

    if (cam.flash > 0.01) {
      ctx.fillStyle = 'rgba(' + cam.tone + ',' + (cam.flash * 0.5).toFixed(3) + ')';
      ctx.fillRect(0, 0, view.w, view.h);
    }
  }

  let lastFrame = 0;
  function loop(now) {
    if (!lastFrame) lastFrame = now;
    const dt = Math.min(0.05, (now - lastFrame) / 1000);
    lastFrame = now;
    updateCamera(dt);
    updateEffects(dt);
    render(now, dt);
    if (live()) startAmbient();
    else stopAmbient();
    requestAnimationFrame(loop);
  }

  /* ---------------------------------- hud --------------------------------- */

  // Numbers roll into place instead of snapping.
  function tween(key, to, apply) {
    if (K.animTo[key] === to) {
      if (!K.anim[key]) apply(to);
      return;
    }
    K.animTo[key] = to;
    if (K.anim[key]) cancelAnimationFrame(K.anim[key]);
    const from = K.shown[key];
    if (from === to) {
      K.anim[key] = 0;
      apply(to);
      return;
    }
    const dur = 420;
    const t0 = performance.now();
    const frame = function (now) {
      const p = Math.min(1, (now - t0) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      const value = from + (to - from) * eased;
      K.shown[key] = value;
      apply(value);
      if (p < 1) {
        K.anim[key] = requestAnimationFrame(frame);
      } else {
        K.shown[key] = to;
        K.anim[key] = 0;
        apply(to);
      }
    };
    K.anim[key] = requestAnimationFrame(frame);
  }

  function pop(el) {
    el.classList.remove('pop');
    void el.offsetWidth;
    el.classList.add('pop');
  }

  function paintHud() {
    const round = K.round;
    const lane = round ? round.lane : 0;

    const shownMult = round ? (round.status === 'lost' ? 0 : round.multiplier) : 1;
    if (K.animTo.mult !== shownMult) pop($('multValue'));
    tween('mult', shownMult, function (v) {
      $('multValue').innerHTML = mult(v) + '<span>x</span>';
    });

    $('nextValue').textContent =
      live() && round.nextMultiplier != null ? mult(round.nextMultiplier) + 'x' : '—';

    let cash = null;
    if (live() && lane > 0) cash = Math.floor(round.amount * round.multiplier);
    else if (round && round.payout) cash = round.payout;

    if (cash == null) {
      if (K.anim.cash) cancelAnimationFrame(K.anim.cash);
      K.anim.cash = 0;
      K.animTo.cash = null;
      K.shown.cash = 0;
      $('cashValue').textContent = '—';
      $('cashValue').classList.remove('live');
    } else {
      $('cashValue').classList.add('live');
      if (K.animTo.cash !== cash) pop($('cashValue'));
      tween('cash', cash, function (v) {
        $('cashValue').textContent = fmt(v);
      });
    }

    $('laneTag').textContent = String(lane);
    ARENA.dataset.live = live() ? '1' : '0';
    const hint = $('tapHint');
    if (live()) hint.removeAttribute('hidden');
    else hint.setAttribute('hidden', '');
  }

  function paintState() {
    const status = K.round ? K.round.status : '';
    const key =
      status === 'live'
        ? 'chicken.live'
        : status === 'lost'
          ? 'chicken.bust'
          : status === 'cashed'
            ? 'chicken.cashed'
            : status === 'won'
              ? 'chicken.clearedTag'
              : K.paused
                ? 'chicken.paused'
                : 'chicken.ready';
    $('stateTag').textContent = t(key);
    $('stage').dataset.status = status || (K.paused ? 'paused' : 'idle');
  }

  function paintActions() {
    const running = live();
    const ended = !!K.round && !running;
    const stepBtn = $('stepBtn');
    const cashBtn = $('cashBtn');
    const lane = K.round ? K.round.lane : 0;

    stepBtn.classList.toggle('again', ended);
    stepBtn.classList.toggle('pulse', running && !K.busy);
    stepBtn.disabled = K.busy || (!running && K.paused);
    stepBtn.textContent = running
      ? t('chicken.step')
      : ended
        ? t('chicken.again')
        : K.paused
          ? t('chicken.paused')
          : t('chicken.placeBet');

    const payout = running && lane ? Math.floor(K.round.amount * K.round.multiplier) : 0;
    cashBtn.disabled = K.busy || !running || !lane;
    cashBtn.textContent = payout
      ? t('chicken.cashout', { amount: fmt(payout) })
      : t('chicken.cashoutPlain');

    $('amount').disabled = running || K.busy;
    paintQuick();
  }

  function paintFair() {
    const line = $('fairness');
    if (!K.round) {
      line.hidden = true;
      line.textContent = '';
      line.title = '';
      return;
    }
    line.hidden = false;
    if (live()) {
      line.textContent = t('chicken.hashLabel') + ' ' + shortHash(K.round.seedHash);
      line.title = K.round.seedHash || '';
    } else {
      line.textContent = t('chicken.seedLabel') + ' ' + shortHash(K.round.seed);
      line.title = K.round.seed || '';
    }
  }

  /* Scene + chicken state follow the round. */
  function syncScene(instant) {
    const round = K.round;
    let z = 0;
    // A live run stands on the disc it just cleared. A lost one has to stand in
    // the lane it was jumping into — the car comes down that lane, so dying on
    // the disc behind it made the hit look like it happened behind the jump.
    if (round) z = round.status === 'lost' ? (round.fatalLane || 1) + 0.5 : round.lane + 0.5;
    chick.z = z;
    cam.target = z - CAM_DEPTH;
    if (instant || Math.abs(cam.target - cam.z) > 9) cam.z = cam.target;
  }

  function resetFx() {
    K.fx = '';
    cam.flash = 0;
    cam.shake = 0;
  }

  function paintAll(instant) {
    paintHud();
    paintState();
    paintActions();
    paintFair();
    syncScene(instant === true);
    const bare = !K.round || K.round.status === 'live';
    if (bare) chick.tumbleStart = -1e6;
  }

  function msg(text, kind) {
    const box = $('result');
    box.textContent = text || '';
    if (kind) box.setAttribute('data-kind', kind);
    else box.removeAttribute('data-kind');
  }

  function setResult(key, vars, kind) {
    K.result = key ? { key, vars: vars || {}, kind } : null;
    msg(key ? t(key, vars || {}) : '', kind);
  }

  function repaintResult() {
    if (K.result) msg(t(K.result.key, K.result.vars), K.result.kind);
  }

  function showBanner(text, kind) {
    const el = $('banner');
    el.textContent = text;
    el.className = 'banner';
    void el.offsetWidth;
    el.className = 'banner show ' + (kind || '');
  }

  /* -------------------------------- controls ------------------------------- */

  function paintLimits() {
    $('limits').textContent = t('chicken.limits', {
      min: fmt(K.config.minBet),
      max: fmt(K.config.maxBet),
    });
  }

  function buildQuick() {
    const values = [10, 20, 50, 100].filter((v) => v >= K.config.minBet && v <= K.config.maxBet);
    $('quick').innerHTML = values
      .map((v) => '<button type="button" data-amount="' + v + '">' + fmt(v) + '</button>')
      .join('');
    paintQuick();
  }

  function paintQuick() {
    Array.prototype.forEach.call($('quick').children, function (btn) {
      btn.classList.toggle('active', Number(btn.dataset.amount) === Number($('amount').value));
      btn.disabled = live() || K.busy;
    });
  }

  function applyRound(round, balance) {
    applyBalance(balance);
    const prev = K.round;
    const jump = !round || !prev || round.id !== prev.id;
    K.round = round;
    if (round) {
      K.amount = round.amount;
      $('amount').value = String(round.amount);
    }
    if (!round || round.status === 'live') resetFx();
    paintAll(jump);
    paintLimits();
  }

  /* ---------------------------------- flow --------------------------------- */

  async function startRound() {
    if (K.busy) return;
    if (K.paused) {
      msg(t('chicken.pausedMsg'), 'bad');
      return;
    }
    const amount = Math.round(Number($('amount').value) || 0);
    if (!amount || amount < K.config.minBet) {
      msg(t('chicken.needAmount'), 'bad');
      return;
    }
    if (amount > K.config.maxBet) {
      msg(t('chicken.overMax', { max: fmt(K.config.maxBet) }), 'bad');
      return;
    }

    K.busy = true;
    paintAll();
    try {
      const data = await api('/api/chicken/start', { amount });
      resetFx();
      applyRound(data.round, data.balance);
      setResult('chicken.started', {}, null);
      chick.hopStart = -1e6;
      chick.cheerStart = -1e6;
      sfxStart();
      haptic('light');
    } catch (err) {
      msg(err.message, 'bad');
      if (err.code === 'round_active') syncRound();
    } finally {
      K.busy = false;
      paintAll();
    }
  }

  async function step() {
    if (K.busy) return;
    if (!live()) return startRound();

    K.busy = true;
    paintAll();
    try {
      const data = await api('/api/chicken/step', {});
      applyRound(data.round, data.balance);
      const round = data.round;
      if (round.status === 'lost') {
        setResult('chicken.lost', { lane: round.fatalLane, amount: fmt(round.amount) }, 'bad');
      } else if (round.status === 'won') {
        setResult(
          'chicken.cleared',
          { amount: fmt(round.payout), mult: mult(round.multiplier) },
          'ok'
        );
      } else {
        haptic('light');
        chick.hopStart = performance.now();
        stepEffects();
        setResult('chicken.safe', { lane: round.lane, mult: mult(round.multiplier) }, null);
      }
    } catch (err) {
      msg(err.message, 'bad');
      if (err.code === 'no_round') syncRound();
    } finally {
      K.busy = false;
      paintAll();
    }
  }

  async function cashout() {
    if (K.busy || !live() || !K.round.lane) return;

    K.busy = true;
    paintAll();
    try {
      const data = await api('/api/chicken/cashout', {});
      applyRound(data.round, data.balance);
      setResult(
        'chicken.win',
        { amount: fmt(data.round.payout), mult: mult(data.round.multiplier) },
        'ok'
      );
    } catch (err) {
      msg(err.message, 'bad');
      if (err.code === 'no_round') syncRound();
    } finally {
      K.busy = false;
      paintAll();
    }
  }

  /* --------------------------------- state --------------------------------- */

  async function refreshState() {
    try {
      const state = await api('/api/chicken/state');
      K.config = state.config;
      K.paused = !!state.paused;
      K.lanes = (state.limits && state.limits.lanes) || K.lanes;
      if (Array.isArray(state.ladder) && state.ladder.length) K.ladder = state.ladder;
      buildQuick();
      paintLimits();
      paintAll();
    } catch (err) {
      /* the page still works with the defaults it has */
    }
  }

  async function syncRound() {
    if (!K.token) return;
    try {
      const data = await api('/api/chicken/round');
      if (data.round && (!K.round || data.round.id !== K.round.id || data.round.status !== K.round.status)) {
        applyRound(data.round, null);
        if (data.round.status === 'live') {
          K.amount = data.round.amount;
          $('amount').value = String(data.round.amount);
        }
        paintAll(true);
      } else if (!data.round && K.round && K.round.status === 'live') {
        K.round = null;
        setResult('chicken.roundClosed', {}, 'bad');
        paintAll(true);
      }
    } catch (err) {
      /* signed out */
    }
  }

  /* -------------------------------- listeners ------------------------------ */

  $('stepBtn').addEventListener('click', function () {
    if (live()) step();
    else startRound();
  });

  $('cashBtn').addEventListener('click', cashout);

  // Tapping the road moves the chicken — the way these games are played.
  canvas.addEventListener('pointerdown', function (event) {
    if (!live() || K.busy) return;
    event.preventDefault();
    step();
  });

  $('amount').addEventListener('input', function (event) {
    K.amount = Math.round(Number(event.target.value) || 0);
    paintQuick();
  });

  $('quick').addEventListener('click', function (event) {
    const btn = event.target.closest('button[data-amount]');
    if (!btn || btn.disabled) return;
    K.amount = Number(btn.dataset.amount);
    $('amount').value = String(K.amount);
    paintQuick();
  });

  $('soundBtn').addEventListener('click', function () {
    sound.muted = !sound.muted;
    try {
      localStorage.setItem('tb_chicken_mute', sound.muted ? '1' : '0');
    } catch (err) {
      /* private mode */
    }
    if (!sound.muted) {
      const ctx = audio();
      if (ctx) blip(660, 880, 0.12, 'triangle', 0.05);
    }
    paintSound();
  });

  if (window.I18n) {
    window.I18n.onChange(function () {
      paintAll();
      paintLimits();
      repaintResult();
    });
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return;
    refreshState();
    syncRound();
    refreshMe();
  });

  window.addEventListener('resize', function () {
    resize();
  });
  if (window.ResizeObserver) new ResizeObserver(function () { resize(); }).observe(ARENA);

  /* ---------------------------------- boot --------------------------------- */

  (async function boot() {
    try {
      sound.muted = localStorage.getItem('tb_chicken_mute') === '1';
    } catch (err) {
      sound.muted = false;
    }
    paintSound();

    K.ladder = [1];
    for (let i = 1; i <= LANE_MAX; i++) K.ladder.push(1);

    resize();
    buildTraffic();
    buildQuick();
    paintAll(true);
    paintLimits();
    requestAnimationFrame(loop);

    await signIn();
    await refreshState();

    const balance = K.me && K.me.balance ? K.me.balance : K.config.minBet;
    K.amount = Math.max(K.config.minBet, Math.min(K.config.maxBet, Math.min(50, balance)));
    $('amount').value = String(K.amount);
    $('amount').min = String(K.config.minBet);

    buildQuick();
    await syncRound();
    paintAll(true);

    setInterval(refreshState, 15000);
    setInterval(function () {
      if (live()) syncRound();
    }, 8000);
    setInterval(refreshMe, 20000);
  })();

  /* Animate the reactions in one place: each finished run fires once. */
  const reactionTimer = setInterval(function () {
    const round = K.round;
    if (!round) return;
    if (round.status === 'live') {
      K.seenLive = round.id;
      return;
    }
    if (K.seenLive !== round.id) return;
    const key = round.id + ':' + round.status;
    if (K.fx === key) return;
    K.fx = key;

    if (round.status === 'lost') {
      chick.tumbleStart = performance.now();
      chick.cheerStart = -1e6;
      crashEffects();
      sfxCrash();
      haptic('error');
      showBanner(t('chicken.bust'), 'bad');
    } else {
      chick.cheerStart = performance.now();
      chick.cheer = round.status;
      winEffects();
      sfxWin();
      haptic('success');
      const label = round.status === 'won' ? t('chicken.clearedTag') : '+' + fmt(round.payout) + ' ETB';
      showBanner(label, 'good');
    }
  }, 90);
})();
