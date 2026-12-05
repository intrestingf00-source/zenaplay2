'use strict';

require('dotenv').config();

const http = require('http');
const path = require('path');
const express = require('express');
const { Server } = require('socket.io');

const db = require('./src/db');
const auth = require('./src/auth');
const { createThrottle } = require('./src/http');
const { GameEngine, GameError } = require('./src/engine');
const { CrashEngine } = require('./src/crash');
const { KenoEngine } = require('./src/keno');
const { MinesEngine } = require('./src/mines');
const { PlinkoEngine } = require('./src/plinko');
const { ChickenEngine } = require('./src/chicken');
const gameRoutes = require('./src/routes/game');
const crashRoutes = require('./src/routes/crash');
const kenoRoutes = require('./src/routes/keno');
const minesRoutes = require('./src/routes/mines');
const plinkoRoutes = require('./src/routes/plinko');
const chickenRoutes = require('./src/routes/chicken');
const adminRoutes = require('./src/routes/admin');
const { createTelegram } = require('./src/telegram');
const presence = require('./src/presence');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || (process.env.RENDER ? '0.0.0.0' : '127.0.0.1');
const PUBLIC_DIR = path.join(__dirname, 'public');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: false } });
const adminNs = io.of('/admin');
const crashNs = io.of('/crash');

app.set('trust proxy', 1);
app.disable('x-powered-by');
// A broadcast photo arrives as a data: URL, so that one route needs more room
// than the normal JSON body. It is parsed here, before the small global limit.
app.use('/api/admin/broadcast', express.json({ limit: '6mb' }));
app.use(express.json({ limit: '32kb' }));

// Any authenticated player request (a game poll, a wallet call) marks that
// player as online for the admin panel's live dot.
app.use((req, res, next) => {
  const token = auth.bearer(req);
  const payload = token ? auth.verify(token) : null;
  if (payload && payload.role === 'player') presence.touch(payload.id);
  next();
});

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  // Telegram opens a Mini App inside an iframe on web.telegram.org (web and
  // desktop-web clients), so a blanket X-Frame-Options: SAMEORIGIN made the
  // chat menu button load a blank frame — from the outside the button looked
  // dead. Only the admin panel keeps the strict frame guard; every game page
  // and the API may be framed by us and by Telegram.
  const adminPath =
    req.path === '/admin' ||
    req.path.startsWith('/admin/') ||
    req.path.startsWith('/api/admin');
  res.setHeader(
    'Content-Security-Policy',
    adminPath
      ? "frame-ancestors 'self'"
      : "frame-ancestors 'self' https://telegram.org https://*.telegram.org"
  );
  if (adminPath) res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

const engine = new GameEngine(db);
const crash = new CrashEngine(db);
const keno = new KenoEngine(db);
const mines = new MinesEngine(db);
const plinko = new PlinkoEngine(db);
const chicken = new ChickenEngine(db);
const telegram = createTelegram({ db });
const { throttled } = createThrottle();

/* ------------------------------------------------------------------ */
/* Static apps: / = games menu, /game = Time Bomb, /admin, /shared     */
/* ------------------------------------------------------------------ */

app.get('/healthz', async (req, res) => {
  res.json({
    ok: true,
    db: db.mode,
    dbPing: await db.ping(),
    rounds: engine.round?.no || null,
    telegram: telegram.enabled(),
    telegramWebhook: telegram.webhookMode(),
    crash: crash.phase,
    keno: keno.cfg?.paused ? 'paused' : 'live',
    mines: mines.cfg?.paused ? 'paused' : 'live',
    plinko: plinko.cfg?.paused ? 'paused' : 'live',
    chicken: chicken.cfg?.paused ? 'paused' : 'live',
    uptime: Math.round(process.uptime()),
  });
});

// Serve the admin panel and the games without trailing-slash redirects.
app.get('/admin', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'admin', 'index.html')));
app.get('/game', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'game', 'index.html')));
app.get('/crash', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'crash', 'index.html')));
app.get('/keno', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'keno', 'index.html')));
app.get('/mines', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'mines', 'index.html')));
app.get('/plinko', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'plinko', 'index.html')));
app.get('/chicken', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'chicken', 'index.html')));

const ASSET_CACHE = process.env.NODE_ENV === 'production' ? '10m' : 0;
app.use('/shared', express.static(path.join(PUBLIC_DIR, 'shared'), { maxAge: ASSET_CACHE }));
app.use('/admin', express.static(path.join(PUBLIC_DIR, 'admin'), { extensions: ['html'], maxAge: ASSET_CACHE }));
app.use('/game', express.static(path.join(PUBLIC_DIR, 'game'), { extensions: ['html'], maxAge: ASSET_CACHE }));
app.use('/crash', express.static(path.join(PUBLIC_DIR, 'crash'), { extensions: ['html'], maxAge: ASSET_CACHE }));
app.use('/keno', express.static(path.join(PUBLIC_DIR, 'keno'), { extensions: ['html'], maxAge: ASSET_CACHE }));
app.use('/mines', express.static(path.join(PUBLIC_DIR, 'mines'), { extensions: ['html'], maxAge: ASSET_CACHE }));
app.use('/plinko', express.static(path.join(PUBLIC_DIR, 'plinko'), { extensions: ['html'], maxAge: ASSET_CACHE }));
app.use('/chicken', express.static(path.join(PUBLIC_DIR, 'chicken'), { extensions: ['html'], maxAge: ASSET_CACHE }));
// One-off files dropped straight into public/ (promo banners such as
// banner1.jpg) are served from the site root, e.g. /banner1.jpg.
app.use(express.static(PUBLIC_DIR, { maxAge: ASSET_CACHE, index: false }));
// Root is the Telegram entry menu; the games themselves live on their own paths.
app.use(express.static(path.join(PUBLIC_DIR, 'menu'), { extensions: ['html'], maxAge: ASSET_CACHE }));

/* ------------------------------------------------------------------ */
/* APIs                                                                */
/* ------------------------------------------------------------------ */

/* Telegram delivers every bot update here. The secret header proves the call
   came from Telegram and not from someone guessing the URL. */
app.post('/api/telegram/webhook', (req, res) => {
  // The token may come from the environment OR from the admin panel (stored in
  // the database). Checking the env alone made every update answer 404 whenever
  // the bot was configured from the panel — /start never reached the bot, so no
  // welcome photo and no menu came back at all.
  if (!telegram.enabled()) return res.sendStatus(404);
  if (req.get('x-telegram-bot-api-secret-token') !== telegram.webhookSecret()) {
    return res.sendStatus(403);
  }
  // Answer Telegram straight away (it retries slow webhooks); reply afterwards.
  res.sendStatus(200);
  telegram.handleUpdate(req.body);
});

app.use(
  '/api/admin',
  adminRoutes({ db, engine, crash, keno, mines, plinko, chicken, auth, throttled, telegram, presence })
);
app.use('/api/crash', crashRoutes({ db, crash, auth, throttled }));
app.use('/api/keno', kenoRoutes({ db, keno, auth, throttled }));
app.use('/api/mines', minesRoutes({ db, mines, auth, throttled }));
app.use('/api/plinko', plinkoRoutes({ db, plinko, auth, throttled }));
app.use('/api/chicken', chickenRoutes({ db, chicken, auth, throttled }));
app.use('/api', gameRoutes({ db, engine, auth, throttled, presence, botToken: telegram.botToken }));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found', code: 'not_found' }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof GameError) {
    return res.status(err.status || 400).json({ error: err.message, code: err.code || 'game_error' });
  }
  console.error('[http]', err);
  res.status(500).json({ error: 'Server error, try again', code: 'server' });
});

/* ------------------------------------------------------------------ */
/* Realtime                                                            */
/* ------------------------------------------------------------------ */

io.use(async (socket, next) => {
  const token = socket.handshake.auth?.token;
  const payload = token ? auth.verify(token) : null;
  if (payload?.role === 'player') {
    const user = await db.getUserById(payload.id);
    if (user && !user.banned) socket.user = user;
  }
  next();
});

adminNs.use((socket, next) => {
  const payload = auth.verify(socket.handshake.auth?.token);
  if (!payload || payload.role !== 'admin') return next(new Error('unauthorized'));
  next();
});

engine.emitOnline = () => io.engine.clientsCount;

engine.on('state', (state) => {
  state.online = engine.emitOnline();
  io.emit('state', state);
  adminNs.emit('state', state);
});

engine.on('tick', (tick) => io.emit('tick', tick));

engine.on('deposit', (info) => {
  io.emit('round:deposit', info);
  adminNs.emit('round:deposit', info);
});

engine.on('ended', (info) => {
  io.emit('round:ended', info);
  adminNs.emit('round:ended', info);
});

/* ------------------------------- crash ------------------------------- */

crash.emitOnline = () => crashNs.sockets.size;

crash.on('state', (state) => {
  state.online = crash.emitOnline();
  crashNs.emit('crash:state', state);
  adminNs.emit('crash:state', state);
});

crash.on('tick', (tick) => crashNs.emit('crash:tick', tick));

crash.on('betting', (info) => {
  crashNs.emit('crash:betting', info);
  adminNs.emit('crash:betting', info);
});

crash.on('bets', (info) => {
  crashNs.emit('crash:bets', info);
  adminNs.emit('crash:bets', info);
});

crash.on('cashout', (info) => {
  crashNs.emit('crash:cashout', info);
  adminNs.emit('crash:cashout', info);
});

crash.on('crashed', (info) => {
  crashNs.emit('crash:crashed', info);
  adminNs.emit('crash:crashed', info);
});

crashNs.on('connection', (socket) => {
  socket.emit('crash:state', crash.state());
});

io.on('connection', (socket) => {
  // A signed-in tab stays online while its socket is open, even when the page
  // is idle and sends no requests.
  if (socket.user) {
    presence.attach(socket.user.id);
    socket.on('disconnect', () => presence.detach(socket.user.id));
  }
  socket.emit('state', { ...engine.state(), online: engine.emitOnline() });
  io.emit('online', engine.emitOnline());
  socket.on('disconnect', () => io.emit('online', engine.emitOnline()));
});

adminNs.on('connection', (socket) => {
  socket.emit('state', { ...engine.state(), online: engine.emitOnline() });
  socket.emit('presence', presence.onlineIds());
});

// The live dots follow the presence map the moment it changes — a player opens
// the app, heartbeats, or leaves — instead of waiting for the next poll.
presence.onChange((ids) => {
  if (adminNs.sockets.size) adminNs.emit('presence', ids);
});

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

(async () => {
  await db.init();
  await engine.init();
  await crash.init();
  await keno.init();
  await mines.init();
  await plinko.init();
  await chicken.init();
  // A bot credential saved from the admin panel lives in the database, so the
  // bot answers START even on a host with no TELEGRAM_BOT_TOKEN variable.
  try {
    const bot = await db.getBotSettings();
    if (bot.token || bot.publicUrl) telegram.applyBotSettings(bot);
  } catch (err) {
    console.warn('[server] could not read the saved bot credential:', err.message);
  }
  server.listen(PORT, HOST, () => {
    console.log(`[server] Time Bomb listening on http://${HOST}:${PORT} (db: ${db.mode})`);
    console.log(`[server] Menu:  http://${HOST}:${PORT}/`);
    console.log(`[server] Game:  http://${HOST}:${PORT}/game`);
    console.log(`[server] Crash: http://${HOST}:${PORT}/crash`);
    console.log(`[server] Keno:  http://${HOST}:${PORT}/keno`);
    console.log(`[server] Mines: http://${HOST}:${PORT}/mines`);
    console.log(`[server] Plinko: http://${HOST}:${PORT}/plinko`);
    console.log(`[server] Chicken: http://${HOST}:${PORT}/chicken`);
    console.log(`[server] Admin: http://${HOST}:${PORT}/admin`);
    console.log(
      telegram.enabled()
        ? '[server] Telegram Mini App sign-in is ON.'
        : '[server] no bot token (environment or admin panel) — telegram users cannot sign in (browser dev login allowed).'
    );
    // Registers the bot menu commands and the webhook (needs PUBLIC_URL).
    telegram.start();
  });
})();

async function shutdown(signal) {
  console.log(`\n[server] ${signal} received, shutting down…`);
  telegram.stop();
  engine.stop();
  crash.stop();
  io.close();
  await db.close();
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
