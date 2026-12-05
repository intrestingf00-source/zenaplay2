'use strict';

/**
 * Admin API: login, live round control, game settings, players, round history.
 * Kept separate from the player API and mounted under /api/admin.
 */

const express = require('express');
const { wrap, fail } = require('../http');

module.exports = function adminRoutes({
  db,
  engine,
  crash,
  keno,
  mines,
  plinko,
  chicken,
  auth,
  throttled,
  telegram,
  presence,
}) {
  const router = express.Router();
  const adminOnly = auth.requireAdmin;

  router.post(
    '/login',
    wrap(async (req, res) => {
      const ip = req.ip || 'unknown';
      if (throttled(`admin:${ip}`, 10, 10 * 60 * 1000)) {
        return fail(res, 429, 'too_many', 'Too many attempts, wait 10 minutes');
      }
      if (!auth.checkAdminPassword(req.body.password)) {
        return fail(res, 401, 'wrong_admin', 'Wrong admin password');
      }
      res.json({ token: auth.signAdmin() });
    })
  );

  router.get(
    '/overview',
    adminOnly,
    wrap(async (req, res) => {
      const [
        users,
        rounds,
        stats,
        payments,
        crashStats,
        kenoState,
        minesState,
        minesRecent,
        plinkoState,
        plinkoRecent,
        chickenState,
        chickenRecent,
      ] = await Promise.all([
        db.listUsers({ limit: 150 }),
        db.listRounds({ limit: 40, includeEmpty: true }),
        db.getStats(),
        db.listPayments({ status: 'pending', limit: 40 }),
        db.getCrashStats(),
        keno.state(),
        mines.state(),
        db.listMinesRounds({ limit: 25 }),
        plinko.state(),
        db.listPlinkoDrops({ limit: 25 }),
        chicken.state(),
        db.listChickenRounds({ limit: 25 }),
      ]);
      res.json({
        state: engine.state(),
        config: engine.cfg,
        stats,
        users: presence ? users.map((u) => ({ ...u, online: presence.isOnline(u.id) })) : users,
        rounds,
        payments,
        crash: { state: crash.state(), stats: crashStats, config: crash.cfg },
        keno: { state: kenoState, stats: kenoState.stats, config: keno.cfg },
        mines: { state: minesState, stats: minesState.stats, config: mines.cfg, recent: minesRecent },
        plinko: {
          state: plinkoState,
          stats: plinkoState.stats,
          config: plinko.cfg,
          recent: plinkoRecent,
        },
        chicken: {
          state: chickenState,
          stats: chickenState.stats,
          config: chicken.cfg,
          recent: chickenRecent,
        },
        dbMode: db.mode,
      });
    })
  );

  router.post(
    '/config',
    adminOnly,
    wrap(async (req, res) => {
      const config = await engine.updateConfig(req.body || {});
      res.json({ ok: true, config });
    })
  );

  router.post(
    '/round/end',
    adminOnly,
    wrap(async (req, res) => {
      const result = await engine.forceEnd();
      res.json({ ok: true, result });
    })
  );

  router.post(
    '/round/cancel',
    adminOnly,
    wrap(async (req, res) => {
      const result = await engine.cancelRound();
      res.json({ ok: true, result });
    })
  );

  router.post(
    '/round/start',
    adminOnly,
    wrap(async (req, res) => {
      const round = await engine.adminStart();
      res.json({ ok: true, round });
    })
  );

  /* ------------------------------- crash ------------------------------ */

  router.post(
    '/crash/config',
    adminOnly,
    wrap(async (req, res) => {
      const config = await crash.updateConfig(req.body || {});
      res.json({ ok: true, config });
    })
  );

  router.post(
    '/crash/stop',
    adminOnly,
    wrap(async (req, res) => {
      const result = await crash.forceCrash();
      res.json({ ok: true, result });
    })
  );

  /* -------------------------------- keno ------------------------------- */

  router.post(
    '/keno/config',
    adminOnly,
    wrap(async (req, res) => {
      const config = await keno.updateConfig(req.body || {});
      res.json({ ok: true, config });
    })
  );

  /* ------------------------------- mines ------------------------------- */

  router.post(
    '/mines/config',
    adminOnly,
    wrap(async (req, res) => {
      const config = await mines.updateConfig(req.body || {});
      res.json({ ok: true, config });
    })
  );

  /* ------------------------------- plinko ------------------------------ */

  router.post(
    '/plinko/config',
    adminOnly,
    wrap(async (req, res) => {
      const config = await plinko.updateConfig(req.body || {});
      res.json({ ok: true, config });
    })
  );

  /* ------------------------------ chicken ------------------------------ */

  router.post(
    '/chicken/config',
    adminOnly,
    wrap(async (req, res) => {
      const config = await chicken.updateConfig(req.body || {});
      res.json({ ok: true, config });
    })
  );

  router.post(
    '/pause',
    adminOnly,
    wrap(async (req, res) => {
      const config = await engine.updateConfig({ paused: !!req.body.paused });
      res.json({ ok: true, config });
    })
  );

  router.get(
    '/users',
    adminOnly,
    wrap(async (req, res) => {
      const users = await db.listUsers({ limit: 200, search: req.query.search || '' });
      res.json({
        users: presence ? users.map((u) => ({ ...u, online: presence.isOnline(u.id) })) : users,
      });
    })
  );

  router.post(
    '/users/:id/balance',
    adminOnly,
    wrap(async (req, res) => {
      const delta = Math.round(Number(req.body.delta) || 0);
      if (!delta) return fail(res, 400, 'positive_amount', 'Amount cannot be zero');
      if (Math.abs(delta) > 1000000) return fail(res, 400, 'too_large', 'Amount too large');
      const user = await db.adjustBalance(req.params.id, delta);
      if (!user) return fail(res, 404, 'player_not_found', 'Player not found');
      res.json({ ok: true, user });
    })
  );

  /* Approve/reject a Telebirr deposit or withdrawal request. Approving moves
     the money; rejecting only closes the request. */
  router.post(
    '/payments/:id',
    adminOnly,
    wrap(async (req, res) => {
      const action = req.body.action;
      if (action !== 'approve' && action !== 'reject') {
        return fail(res, 400, 'positive_amount', 'Unknown action');
      }
      const payment = await db.getPaymentById(req.params.id);
      if (!payment) return fail(res, 404, 'request_not_found', 'Request not found');
      if (payment.status !== 'pending') {
        return fail(res, 409, 'already_decided', 'This request was already handled');
      }
      if (action === 'reject') {
        const updated = await db.setPaymentStatus(payment.id, 'rejected');
        return res.json({ ok: true, request: updated });
      }

      const user = await db.getUserById(payment.userId);
      if (!user) return fail(res, 404, 'player_not_found', 'Player not found');
      if (payment.type === 'withdraw' && (user.balance || 0) < payment.amount) {
        return fail(res, 400, 'insufficient_player_funds', 'The player does not have that much left');
      }
      const delta = payment.type === 'withdraw' ? -payment.amount : payment.amount;
      const updatedUser = await db.adjustBalance(payment.userId, delta);
      const updated = await db.setPaymentStatus(payment.id, 'approved');
      res.json({ ok: true, request: updated, user: updatedUser });
    })
  );

  /* ---------------------------- telegram bot --------------------------- */

  /* Bot status for the Broadcast panel: is the token set, is the webhook
     registered, and how many players would a broadcast reach. */
  router.get(
    '/telegram',
    adminOnly,
    wrap(async (req, res) => {
      res.json(await telegram.status(req.query.refresh === '1'));
    })
  );

  /* The bot token from @BotFather, pasted in the panel. It is stored on the
     server (never returned here) and the bot is restarted with it, so /start
     and the chat menu button work even when the host has no environment. */
  router.post(
    '/telegram/secret',
    adminOnly,
    wrap(async (req, res) => {
      const body = req.body || {};
      const token = String(body.token || '').trim();
      const publicUrl = String(body.publicUrl || '').trim();
      if (token && !/^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(token)) {
        return fail(res, 400, 'bad_token', 'That is not a bot token (it looks like 123456:ABC…)');
      }
      if (publicUrl && !/^https:\/\/[^\s]+$/i.test(publicUrl)) {
        return fail(res, 400, 'bad_url', 'The public address must start with https://');
      }

      const saved = await db.saveBotSettings({ token, publicUrl });
      telegram.applyBotSettings(saved);
      telegram.stop();
      const started = await telegram.start();
      res.json({ ok: true, started: !!started, status: await telegram.status(true) });
    })
  );

  /* Points the chat's menu button at the Mini App right now, without a restart.
     The bot repairs it on its own too; this is the manual lever for a host that
     was asleep, or for checking what Telegram has stored. */
  router.post(
    '/telegram/menu',
    adminOnly,
    wrap(async (req, res) => {
      const button = await telegram.ensureMenuButton();
      res.json({ ok: !!button, button: button || null, status: await telegram.status(true) });
    })
  );

  /* Sends one post to every Telegram player. A photo, if present, arrives as a
     data: URL from the panel (no upload middleware); everything else is text.
     The job runs in the background so the panel can show progress. */
  router.post(
    '/broadcast',
    adminOnly,
    wrap(async (req, res) => {
      let textEn = String(req.body.textEn || '').trim();
      const textAm = String(req.body.textAm || '').trim();
      const photoRaw = String(req.body.photo || '').trim();

      if (!textEn && !textAm && !photoRaw) {
        return fail(res, 400, 'broadcast_empty', 'Write the message first');
      }
      if (textEn.length > 3800 || textAm.length > 3800) {
        return fail(res, 400, 'broadcast_long', 'Keep the message under 3800 characters');
      }

      let photo = null;
      let photoMime = '';
      if (photoRaw) {
        const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(photoRaw);
        if (!match) return fail(res, 400, 'broadcast_photo', 'Attach a JPG, PNG or WebP image');
        photo = Buffer.from(match[2], 'base64');
        photoMime = match[1].toLowerCase();
        if (photo.length > 4 * 1024 * 1024) {
          return fail(res, 400, 'broadcast_photo_big', 'The photo must be smaller than 4 MB');
        }
      }
      if (photo && Math.max(textEn.length, textAm.length) > 1000) {
        return fail(res, 400, 'broadcast_caption', 'A photo caption is limited to 1000 characters');
      }
      if (!textEn) textEn = textAm;

      const job = await telegram.startBroadcast({ textEn, textAm, photo, photoMime });
      if (job.error) return fail(res, 400, 'broadcast_failed', job.error);
      res.json({ ok: true, job: telegram.jobView(job) });
    })
  );

  router.get(
    '/broadcast/:id',
    adminOnly,
    wrap(async (req, res) => {
      const job = telegram.getJob(req.params.id);
      if (!job) return fail(res, 404, 'broadcast_missing', 'Broadcast not found');
      res.json({ job: telegram.jobView(job) });
    })
  );

  router.post(
    '/users/:id/ban',
    adminOnly,
    wrap(async (req, res) => {
      const user = await db.setBanned(req.params.id, !!req.body.banned);
      if (!user) return fail(res, 404, 'player_not_found', 'Player not found');
      res.json({ ok: true, user });
    })
  );

  return router;
};
