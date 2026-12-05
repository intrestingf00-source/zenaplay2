'use strict';

/**
 * Chicken Road player API.
 *
 * Runs are per-player, so the page restores an open run from /round and every
 * step answers with the whole run. The multiplier ladder is public: the page
 * draws the lane chips straight from it.
 */

const express = require('express');
const { wrap, fail } = require('../http');

module.exports = function chickenRoutes({ db, chicken, auth, throttled }) {
  const router = express.Router();
  const playerOnly = auth.requirePlayer(db);

  router.get(
    '/state',
    wrap(async (req, res) => {
      res.json(await chicken.state());
    })
  );

  router.get(
    '/ladder',
    wrap(async (req, res) => {
      const ladder = chicken.table(await chicken.houseModeOn());
      res.json({ ladder, lanes: ladder.length - 1 });
    })
  );

  router.get(
    '/round',
    playerOnly,
    wrap(async (req, res) => {
      res.json({ round: chicken.myRound(req.user.id) });
    })
  );

  router.post(
    '/start',
    playerOnly,
    wrap(async (req, res) => {
      if (throttled(`chicken:${req.user.id}`, 60, 60 * 1000)) {
        return fail(res, 429, 'too_many', 'Slow down, try again in a minute');
      }
      const result = await chicken.start(req.user, { amount: req.body.amount });
      res.json({ ok: true, ...result });
    })
  );

  router.post(
    '/step',
    playerOnly,
    wrap(async (req, res) => {
      const result = await chicken.step(req.user);
      res.json({ ok: true, ...result });
    })
  );

  router.post(
    '/cashout',
    playerOnly,
    wrap(async (req, res) => {
      const result = await chicken.cashout(req.user);
      res.json({ ok: true, ...result });
    })
  );

  return router;
};
