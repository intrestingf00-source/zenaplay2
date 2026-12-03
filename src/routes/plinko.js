'use strict';

/**
 * Plinko player API. Drops are per-player and resolve inside the request, so
 * there is no round clock and no socket namespace.
 */

const express = require('express');
const { wrap, fail } = require('../http');

module.exports = function plinkoRoutes({ db, plinko, auth, throttled }) {
  const router = express.Router();
  const playerOnly = auth.requirePlayer(db);

  router.get(
    '/state',
    wrap(async (req, res) => {
      res.json(await plinko.state());
    })
  );

  router.get(
    '/my',
    playerOnly,
    wrap(async (req, res) => {
      const limit = Math.max(1, Math.min(50, Number(req.query.limit) || 25));
      res.json({ drops: await plinko.myDrops(req.user.id, limit) });
    })
  );

  router.post(
    '/drop',
    playerOnly,
    wrap(async (req, res) => {
      // Fast game, fast requests: this only stops scripted floods.
      if (throttled(`plinko:${req.user.id}`, 240, 60 * 1000)) {
        return fail(res, 429, 'too_many', 'Slow down, try again in a minute');
      }
      const result = await plinko.drop(req.user, {
        amount: req.body.amount,
        risk: req.body.risk,
      });
      res.json({ ok: true, ...result });
    })
  );

  return router;
};
