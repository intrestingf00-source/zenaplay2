'use strict';

/**
 * Chicken Road page.
 *
 * The server decides the fatal lane when the run starts; this file only draws
 * the road, moves the chicken and plays the traffic. Every step is one request,
 * and the answer carries the whole run, so what the player sees is what the
 * server paid.
 *
 * Presentation notes:
 *  - the road is a tall stack of lanes that the camera follows by translating it
 *    inside a fixed viewport, so the whole street scrolls as one piece;
 *  - traffic, light bokeh, speed streaks and shake all live on separate layers
 *    so they can have their own depth and timing;
 *  - the HUD numbers tween, and every finished run fires particles once.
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

  /* Road geometry. These must match --lane-h and --pave in style.css. */
  const LANE_H = 44;
  const PAVE = 54;
  const SKY = 150; // night-sky strip above the finish, so the top of the road is scenery
  const CAR_COLORS = ['#ffb62e', '#8b5cf6', '#2ee08a', '#ff5a3c', '#4aa8ff', '#f1eefc', '#ff8ac0'];
  const KINDS = ['car', 'car', 'van', 'truck'];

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
    hopTimer: 0,
  };

  const fmt = (n) => Math.max(0, Math.round(Number(n) || 0)).toLocaleString('en-US');
  const mult = (n) => {
    const value = Number(n) || 0;
    return value >= 100 ? String(Math.round(value)) : value.toFixed(2);
  };
  const shortHash = (v) => (v ? String(v).slice(0, 10) + '…' + String(v).slice(-6) : '');
  const live = () => !!K.round && K.round.status === 'live';
  const chickenBottom = (lane) => (lane <= 0 ? 8 : PAVE + (lane - 1) * LANE_H + 2);

  // Stable pseudo-random so a lane always looks the same while the page is open.
  const rnd = (seed) => {
    const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
    return x - Math.floor(x);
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

  // A tiny WebAudio kit: hop, landing, traffic passing, skid, coins and a low
  // city bed while a run is live. No files.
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
    filter.frequency.value = 340;
    filter.Q.value = 0.6;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, ctx.currentTime);
    env.gain.linearRampToValueAtTime(0.035, ctx.currentTime + 0.8);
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
    blip(480, 720, 0.11, 'triangle', 0.05);
    noiseBurst({ from: 1600, to: 620, dur: 0.12, level: 0.03, q: 2.4 });
  }

  function sfxLand() {
    blip(240, 150, 0.09, 'sine', 0.05, 0.16);
  }

  function sfxPass() {
    // one car swishing past the player
    noiseBurst({ type: 'bandpass', from: 320, to: 1500, dur: 0.5, level: 0.035, q: 3.2, delay: 0.06 });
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
    env.gain.exponentialRampToValueAtTime(0.22, at + 0.01);
    env.gain.exponentialRampToValueAtTime(0.0001, at + 0.34);
    src.connect(filter);
    filter.connect(env);
    env.connect(sound.bus);
    src.start(at);
    src.stop(at + 0.36);
    blip(180, 48, 0.42, 'sawtooth', 0.1);
    // tyres gripping the asphalt just before the hit
    noiseBurst({ from: 2600, to: 900, dur: 0.28, level: 0.06, q: 6, delay: 0.03 });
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
      else tg.HapticFeedback.impactOccurred('light');
    } catch (err) {
      /* no haptics */
    }
  }

  /* --------------------------- vehicles and road -------------------------- */

  function wheelSvg(cx, cy, r) {
    return (
      '<g class="wheel">' +
      '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="#0d0d12"/>' +
      '<circle cx="' + cx + '" cy="' + cy + '" r="' + (r * 0.46).toFixed(1) + '" fill="#5b5b6b"/>' +
      '<line x1="' + cx + '" y1="' + cy + '" x2="' + cx + '" y2="' + (cy - r + 0.6) + '" stroke="#2a2a35" stroke-width="1.2"/>' +
      '<line x1="' + cx + '" y1="' + cy + '" x2="' + (cx + r - 0.6) + '" y2="' + cy + '" stroke="#2a2a35" stroke-width="1.2"/>' +
      '</g>'
    );
  }

  function carSvg(color) {
    return (
      '<svg viewBox="0 0 56 28">' +
      '<ellipse cx="28" cy="25.6" rx="22" ry="2.8" fill="rgba(0,0,0,.34)"/>' +
      '<path d="M6 19v-6c0-2 1.4-3.4 3.4-3.7L15 8l4-4h14l5 5 6 1.6c2 .5 3 2 3 4V19c0 1.6-1.2 2.6-2.8 2.6H8.8C7.2 21.6 6 20.6 6 19Z" fill="' + color + '"/>' +
      '<path d="M19 9.5h10.5l4.5 4.5H19V9.5Z" fill="#101827" opacity=".85"/>' +
      '<path d="M31.5 9.5H36l4 4.5h-8.5V9.5Z" fill="#101827" opacity=".72"/>' +
      '<rect x="7" y="15" width="42" height="1.8" fill="rgba(255,255,255,.18)"/>' +
      wheelSvg(16, 21, 4.4) +
      wheelSvg(40, 21, 4.4) +
      '<rect x="48" y="12" width="4" height="2.4" rx="1" fill="#ffe9a8"/>' +
      '<rect x="6" y="12" width="3" height="2.4" rx="1" fill="#ff6b5e"/>' +
      '</svg>'
    );
  }

  function vanSvg(color) {
    return (
      '<svg viewBox="0 0 64 30">' +
      '<ellipse cx="32" cy="27.4" rx="25" ry="2.8" fill="rgba(0,0,0,.34)"/>' +
      '<path d="M4 21V11c0-2.2 1.6-4 3.8-4.3L26 5l6-2h12l3 2h10c2 0 3 1.4 3 3.4V21c0 1.6-1.2 2.8-2.8 2.8H6.8C5.2 23.8 4 22.6 4 21Z" fill="' + color + '"/>' +
      '<path d="M9 10.5h13v5H9zM26 10.5h8.5v5H26zM38 10.5h8v5h-8z" fill="#101827" opacity=".8"/>' +
      '<rect x="5" y="17.4" width="54" height="2" fill="rgba(255,255,255,.16)"/>' +
      wheelSvg(16, 23, 4.2) +
      wheelSvg(47, 23, 4.2) +
      '<rect x="56" y="13.6" width="4" height="2.4" rx="1" fill="#ffe9a8"/>' +
      '<rect x="4" y="13.6" width="3" height="2.4" rx="1" fill="#ff6b5e"/>' +
      '</svg>'
    );
  }

  function truckSvg(color) {
    return (
      '<svg viewBox="0 0 78 34">' +
      '<ellipse cx="39" cy="31" rx="31" ry="3.2" fill="rgba(0,0,0,.36)"/>' +
      // trailer
      '<rect x="2" y="6" width="44" height="20" rx="2" fill="' + color + '"/>' +
      '<rect x="4" y="8" width="40" height="3.4" fill="rgba(255,255,255,.22)"/>' +
      '<rect x="4" y="14" width="40" height="1.6" fill="rgba(0,0,0,.24)"/>' +
      // cab
      '<path d="M48 26V12c0-1.6 1-2.6 2.6-2.6h9l4 4.2h8c1.8 0 3 1.4 3 3.2V26c0 1.2-.9 2-2.1 2H50.1C49 28 48 27.2 48 26Z" fill="' + color + '"/>' +
      '<path d="M52 13.4h6.5l3.4 3.8H52v-3.8Z" fill="#101827" opacity=".82"/>' +
      '<path d="M63 13.4h3l3.2 3.8H63v-3.8Z" fill="#101827" opacity=".7"/>' +
      '<rect x="2" y="26" width="74" height="1.8" fill="rgba(0,0,0,.28)"/>' +
      wheelSvg(15, 28, 4.6) +
      wheelSvg(28, 28, 4.6) +
      wheelSvg(57, 28, 4.6) +
      '<rect x="73" y="20" width="4" height="2.6" rx="1" fill="#ffe9a8"/>' +
      '<rect x="2" y="20" width="3" height="2.6" rx="1" fill="#ff6b5e"/>' +
      '</svg>'
    );
  }

  const VEHICLE = { car: carSvg, van: vanSvg, truck: truckSvg };
  const VEHICLE_SIZE = { car: [50, 25], van: [58, 27], truck: [70, 31] };

  function buildRoad() {
    const rows = [];
    for (let lane = K.lanes; lane >= 1; lane--) {
      const rev = lane % 2 === 0;
      // The far lanes are busier, so the last few steps feel like rush hour.
      const count = lane > K.lanes - 4 ? 3 : 2;
      const cars = [];
      for (let i = 0; i < count; i++) {
        const seed = lane * 41 + i * 13;
        const kind = KINDS[Math.floor(rnd(seed) * KINDS.length)];
        const color = CAR_COLORS[Math.floor(rnd(seed + 3) * CAR_COLORS.length)];
        const size = VEHICLE_SIZE[kind];
        const base = kind === 'truck' ? 3.6 : kind === 'van' ? 3.2 : 2.7;
        const dur = (base + rnd(seed + 7) * 1.8).toFixed(2);
        const delay = (-(rnd(seed + 11) * Number(dur))).toFixed(2);
        const jitter = ((rnd(seed + 17) - 0.5) * 10).toFixed(1);
        cars.push(
          '<span class="car k-' + kind + (rev ? ' rev' : '') + ' lit" ' +
            'style="--w:' + size[0] + 'px;--h:' + size[1] + 'px;--jitter:' + jitter + 'px;' +
            'animation-duration:' + dur + 's;animation-delay:' + delay + 's">' +
            VEHICLE[kind](color) +
            '</span>'
        );
      }
      rows.push(
        '<div class="lane" data-lane="' + lane + '">' +
          '<div class="traffic" aria-hidden="true">' + cars.join('') + '</div>' +
          '<span class="barrier" aria-hidden="true"><i></i></span>' +
          '<span class="lane-mult">' + mult(K.ladder[lane] || 1) + 'x</span>' +
          '</div>'
      );
    }
    $('lanes').innerHTML = rows.join('');
    $('road').style.height = SKY + PAVE * 2 + K.lanes * LANE_H + 'px';
    $('laneMax').textContent = '/' + K.lanes;
    $('impact').innerHTML = carSvg('#ff5a3c');
  }

  function setCamera(lane, instant) {
    const road = $('road');
    const wrap = $('roadWrap');
    const wrapH = wrap.clientHeight || 274;
    // Keep the chicken a little above the middle of the viewport. The street is
    // taller than the viewport and hangs from its bottom edge, so climbing pulls
    // it down; it must never be pushed up, which would empty the frame.
    const y = Math.max(0, Math.round(chickenBottom(lane) - wrapH * 0.54));
    // Light orbs drift slower than the street for a little depth.
    wrap.style.setProperty('--cam', y + 'px');
    if (instant) {
      road.classList.add('instant');
      road.style.transform = 'translateY(' + y + 'px)';
      void road.offsetWidth;
      road.classList.remove('instant');
    } else {
      road.style.transform = 'translateY(' + y + 'px)';
    }
  }

  function clearFx() {
    K.fx = '';
    $('roadWrap').classList.remove('hit', 'won');
    $('impact').classList.remove('hit');
    $('chicken').classList.remove('knocked', 'cheer');
  }

  function paintRoad(instant) {
    const round = K.round;
    const lane = round ? round.lane : 0;
    const ended = !!round && round.status !== 'live';
    const fatal = round && round.status === 'lost' ? round.fatalLane : null;
    const wrap = $('roadWrap');

    Array.prototype.forEach.call($('lanes').children, function (el) {
      const n = Number(el.dataset.lane);
      // A lane the chicken has crossed (or is standing in) is closed behind it:
      // the sign goes up and its traffic stops where it is.
      const crossed = !!round && (fatal ? n < fatal : n <= lane);
      el.classList.toggle('passed', crossed);
      el.classList.toggle('closed', crossed);
      el.classList.toggle('fatal', !!fatal && n === fatal);
      el.classList.toggle('next', live() && n === lane + 1);
    });

    const chicken = $('chicken');
    chicken.style.bottom = chickenBottom(lane) + 'px';
    chicken.classList.toggle('idle', !live() && !fatal);
    chicken.classList.toggle('running', live());
    if (fatal) chicken.classList.add('knocked');
    else chicken.classList.remove('knocked');

    $('impact').style.bottom = chickenBottom(fatal || lane) + 6 + 'px';
    wrap.classList.toggle('live', live());
    if (live()) K.seenLive = round.id;
    setCamera(lane, instant === true);

    const p = Math.min(1, lane / K.lanes);
    $('rail').style.setProperty('--p', p.toFixed(3));
    $('rail').classList.toggle('done', ended);

    if (live()) startAmbient();
    else stopAmbient();

    // Play the crash / win animation once, and only for a run this page watched
    // live, so a restored finished round does not replay its celebration.
    if (ended && K.seenLive === round.id && K.fx !== round.id + ':' + round.status) {
      K.fx = round.id + ':' + round.status;
      if (round.status === 'lost') {
        $('impact').classList.add('hit');
        wrap.classList.add('hit');
        crashFx();
        sfxCrash();
        haptic('error');
      } else {
        wrap.classList.add('won');
        chicken.classList.add('cheer');
        winFx();
        sfxWin();
        haptic('success');
      }
    }
  }

  /* -------------------------------- particles ------------------------------ */

  function wrapPoint(el, fx, fy) {
    const box = el.getBoundingClientRect();
    const wrap = $('roadWrap').getBoundingClientRect();
    return {
      x: box.left - wrap.left + box.width * fx,
      y: box.top - wrap.top + box.height * fy,
    };
  }

  function spawnFx(kind, at, count, spread) {
    const layer = $('fx');
    if (!layer) return;
    for (let i = 0; i < count; i++) {
      const dot = document.createElement('i');
      dot.className = 'fx-dot ' + kind;
      const life = kind === 'coin' ? 900 : kind === 'feather' ? 780 : 520;
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * (spread || 2.2);
      const speed = (kind === 'dust' ? 16 : 46) + Math.random() * (kind === 'dust' ? 16 : 70);
      const dx = Math.cos(angle) * speed;
      const dy = Math.sin(angle) * speed + (kind === 'coin' ? 26 : 18);
      dot.style.setProperty('--x', at.x.toFixed(1) + 'px');
      dot.style.setProperty('--y', at.y.toFixed(1) + 'px');
      dot.style.setProperty('--dx', dx.toFixed(1) + 'px');
      dot.style.setProperty('--dy', dy.toFixed(1) + 'px');
      dot.style.setProperty('--rot', ((Math.random() - 0.5) * 540).toFixed(0) + 'deg');
      dot.style.setProperty('--t', (life + Math.random() * 260).toFixed(0) + 'ms');
      dot.style.setProperty('--s', (0.7 + Math.random() * 0.7).toFixed(2));
      dot.style.setProperty('--d', (Math.random() * 90).toFixed(0) + 'ms');
      layer.appendChild(dot);
      dot.addEventListener('animationend', function () {
        dot.remove();
      });
    }
  }

  function hopFx() {
    const chicken = $('chicken');
    chicken.classList.remove('hop');
    void chicken.offsetWidth;
    chicken.classList.add('hop');
    clearTimeout(K.hopTimer);
    K.hopTimer = setTimeout(function () {
      chicken.classList.remove('hop');
    }, 460);

    spawnFx('dust', wrapPoint(chicken, 0.5, 0.94), 7, 2.6);
    spawnFx('spark', wrapPoint(chicken, 0.5, 0.6), 3, 1.4);
    sfxHop();
    setTimeout(sfxLand, 210);
    setTimeout(sfxPass, 120);
  }

  function crashFx() {
    const chicken = $('chicken');
    const at = wrapPoint(chicken, 0.5, 0.5);
    spawnFx('feather', at, 16, 3.4);
    spawnFx('spark', at, 10, 3.6);
    spawnFx('smoke', at, 6, 2.4);
    const impact = $('impact');
    const hit = wrapPoint(impact, 0.2, 0.6);
    spawnFx('spark', hit, 8, 2.8);
  }

  function winFx() {
    const chicken = $('chicken');
    const at = wrapPoint(chicken, 0.5, 0.4);
    spawnFx('coin', at, 18, 2.8);
    spawnFx('spark', at, 8, 3.2);
    spawnFx('confetti', at, 14, 3.6);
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
      line.title = K.round.seedHash;
    } else {
      line.textContent = t('chicken.seedLabel') + ' ' + shortHash(K.round.seed);
      line.title = K.round.seed;
    }
  }

  function paintAll(instant) {
    paintHud();
    paintState();
    paintActions();
    paintFair();
    paintRoad(instant);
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
    K.round = round;
    if (round) {
      K.amount = round.amount;
      $('amount').value = String(round.amount);
    }
    if (!round || round.status === 'live') clearFx();
    paintAll();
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
      clearFx();
      applyRound(data.round, data.balance);
      setResult('chicken.started', {}, null);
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
        hopFx();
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
      if (Array.isArray(state.ladder) && state.ladder.length) {
        const changed = state.ladder.length !== K.ladder.length || state.ladder.some((v, i) => v !== K.ladder[i]);
        K.ladder = state.ladder;
        if (changed) buildRoad();
      }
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
        K.round = data.round;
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
      buildRoad();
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
    setCamera(K.round ? K.round.lane : 0, true);
  });

  /* ---------------------------------- boot --------------------------------- */

  (async function boot() {
    try {
      sound.muted = localStorage.getItem('tb_chicken_mute') === '1';
    } catch (err) {
      sound.muted = false;
    }
    paintSound();

    K.ladder = [1];
    for (let i = 1; i <= 20; i++) K.ladder.push(1);
    buildRoad();
    paintAll(true);
    paintLimits();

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
})();
