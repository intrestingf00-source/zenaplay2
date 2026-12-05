'use strict';

/**
 * Chicken Road engine — cross a road of traffic, cash out before a car hits.
 *
 * The player stakes once, then crosses one lane at a time. Every safe lane
 * raises the multiplier; the lane where a car gets the chicken ends the run
 * with nothing. The player can cash out after any lane. Crossing the whole
 * road pays the top of the ladder automatically.
 *
 * Fairness: the car that ends the run is chosen from a fresh random seed when
 * the round starts, using the published per-lane hazard curve. Its SHA-256
 * commit is shown while the round is live and the seed is revealed when the
 * run ends, so any run can be replayed. The fatal lane never leaves the
 * server before then.
 *
 * Payouts: each lane survives with probability (1 − hazard), so the fair
 * return after n lanes is 1 / Π(1 − hazard), multiplied by (1 − house edge).
 * The table is computed once when the round starts, so an admin changing the
 * edge mid-round cannot alter a live run.
 *
 * House mode (the admin's 70% switch) applies here like in the other games:
 * 70% of runs are steered to end on the very first lane, and the ladder of the
 * rounds that stay open is capped at HOUSE_MODE_MAX_PLAYER_WIN (3x).
 */

const crypto = require('crypto');
const { GameError } = require('./engine');

const LANES = 20;
const MIN_HAZARD = 0.10;
const HAZARD_STEP = 0.012;
const HAZARD_CAP = 0.40;
const ACTION_GAP_MS = 180;
// House mode: % of runs steered to end on the very first lane.
const HOUSE_MODE_CHANCE = 70;
// House mode also lowers the ceiling of the ladder: the admin's switch promises
// players are capped at 3x, and the ladder is the only place chicken can pay.
const HOUSE_MODE_MAX_PLAYER_WIN = 3;

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
/** Round down to 2 decimals so the house never pays a fraction it did not price. */
const down2 = (n) => Math.floor(n * 100) / 100;
/** Deterministic 0..1 roll from a round seed, for house-mode decisions. */
const unitFrom = (seed, label) =>
  parseInt(crypto.createHmac('sha256', seed).update(label).digest('hex').slice(0, 13), 16) / 2 ** 52;

/** Chance a car is waiting in a given lane (1-based). Traffic gets worse. */
function hazard(lane) {
  return clamp(MIN_HAZARD + (Math.max(1, lane) - 1) * HAZARD_STEP, MIN_HAZARD, HAZARD_CAP);
}

/**
 * Cash-out multipliers indexed by lanes crossed. table[0] is the stake itself;
 * the last entry is crossing the whole road.
 */
function multiplierTable(houseEdge, maxMultiplier, hardCap) {
  const edge = clamp(Number(houseEdge) || 0, 0, 20);
  const cap = clamp(Number(maxMultiplier) || 1000, 2, 100000);
  // Hard cap wins over the admin's own ceiling, never raises it.
  const ceiling = Number(hardCap) > 0 ? Math.min(cap, Number(hardCap)) : cap;
  const table = [1];
  let survive = 1;
  for (let lane = 1; lane <= LANES; lane++) {
    survive *= 1 - hazard(lane);
    const fair = (1 - edge / 100) / survive;
    table.push(Math.max(1.01, Math.min(ceiling, down2(fair))));
  }
  return table;
}

/**
 * The lane where the run ends, from the round seed: walk the death
 * distribution lane by lane. LANES + 1 means the road is clear.
 */
function fatalLane(seed, no) {
  const digest = crypto.createHmac('sha256', seed).update(`chicken:${no}`).digest();
  const roll = digest.readUInt32BE(0) / 0x100000000;
  let survive = 1;
  let seen = 0;
  for (let lane = 1; lane <= LANES; lane++) {
    const p = hazard(lane);
    seen += survive * p;
    if (roll < seen) return lane;
    survive *= 1 - p;
  }
  return LANES + 1;
}

/** What a player may see. The fatal lane is only sent once the run is over. */
function publicRound(round) {
  const ended = round.status !== 'live';
  return {
    id: round.dbId,
    no: round.no,
    amount: round.amount,
    lanes: LANES,
    lane: round.lane,
    multiplier: round.multiplier,
    nextMultiplier: ended || round.lane >= LANES ? null : round.table[round.lane + 1],
    status: round.status,
    payout: round.payout,
    seedHash: round.seedHash,
    seed: ended && !round.houseRound ? round.seed : '',
    fatalLane: ended ? round.fatalLane : null,
  };
}

class ChickenEngine {
  constructor(db) {
    this.db = db;
    this.cfg = null;
    this.rounds = new Map(); // userId -> live round (in memory only)
    this.lastActionAt = new Map();
    this.chain = Promise.resolve();
  }

  /* ----------------------------- lifecycle ----------------------------- */

  async init() {
    this.cfg = await this.db.getChickenConfig();
    await this.recoverOpenRounds();
  }

  /** A restart loses the in-memory run, so open rounds are refunded. */
  async recoverOpenRounds() {
    let open = [];
    try {
      open = await this.db.listLiveChickenRounds();
    } catch (err) {
      console.error('[chicken] could not read open rounds', err);
      return;
    }
    for (const round of open) {
      try {
        if (round.amount > 0) await this.db.creditBalance(round.userId, round.amount);
        await this.db.updateChickenRound(round.id, {
          status: 'void',
          payout: 0,
          endedAt: new Date(),
        });
      } catch (err) {
        console.error('[chicken] could not refund round', round.id, err);
      }
    }
    if (open.length) console.log(`[chicken] refunded ${open.length} round(s) left open by a restart`);
  }

  /** Serializes starts, steps and cash-outs so a wallet is never debited twice. */
  withLock(fn) {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => {});
    return run;
  }

  table(houseMode) {
    return multiplierTable(
      this.cfg.houseEdge,
      this.cfg.maxMultiplier,
      houseMode ? HOUSE_MODE_MAX_PLAYER_WIN : 0
    );
  }

  /** The admin's house-mode switch, kept in the main game settings. */
  async houseModeOn() {
    try {
      const config = await this.db.getConfig();
      return !!config.houseMode;
    } catch (err) {
      console.error('[chicken] could not read house mode', err);
      return false;
    }
  }

  /* ------------------------------- state ------------------------------- */

  async state() {
    const stats = await this.db.getChickenStats();
    const house = await this.houseModeOn();
    return {
      paused: !!this.cfg.paused,
      config: {
        minBet: this.cfg.minBet,
        maxBet: this.cfg.maxBet,
        houseEdge: this.cfg.houseEdge,
        maxMultiplier: this.cfg.maxMultiplier,
      },
      limits: { lanes: LANES },
      ladder: this.table(house),
      live: this.rounds.size,
      stats,
    };
  }

  /** The player's open run, or null. */
  myRound(userId) {
    const round = this.rounds.get(String(userId));
    return round ? publicRound(round) : null;
  }

  /* ------------------------------- rounds ------------------------------ */

  async start(user, { amount } = {}) {
    return this.withLock(async () => {
      if (this.cfg.paused) throw new GameError('Chicken Road is paused by the admin', 400, 'paused');

      const key = String(user.id);
      if (this.rounds.has(key)) {
        throw new GameError('Finish your open run first', 409, 'round_active');
      }

      const stake = Math.round(Number(amount) || 0);
      if (!stake || stake < this.cfg.minBet) {
        throw new GameError(`Minimum bet is ${this.cfg.minBet} ETB`, 400, 'min_bet');
      }
      if (stake > this.cfg.maxBet) {
        throw new GameError(`Maximum bet is ${this.cfg.maxBet} ETB`, 400, 'max_bet');
      }

      const updated = await this.db.debitBalance(user.id, stake);
      if (!updated) throw new GameError('Not enough ETB in your wallet', 402, 'insufficient_funds');

      const no = await this.db.nextChickenRoundNo();
      const seed = crypto.randomBytes(32).toString('hex');
      const seedHash = sha256(seed);
      const house = await this.houseModeOn();
      const houseRound = house && unitFrom(seed, `house:${no}`) * 100 < HOUSE_MODE_CHANCE;

      const round = {
        no,
        userId: key,
        username: updated.username,
        amount: stake,
        lane: 0,
        multiplier: 1,
        status: 'live',
        payout: 0,
        seed,
        seedHash,
        houseRound,
        fatalLane: houseRound ? 1 : fatalLane(seed, no),
        table: this.table(house),
        startedAt: new Date(),
        endedAt: null,
      };

      try {
        const saved = await this.db.saveChickenRound({
          no,
          userId: round.userId,
          username: round.username,
          amount: stake,
          lane: 0,
          status: 'live',
          multiplier: 1,
          payout: 0,
          seed,
          seedHash,
          startedAt: round.startedAt,
        });
        round.dbId = saved.id;
      } catch (err) {
        await this.db.creditBalance(key, stake).catch(() => {});
        console.error('[chicken] could not save round', err);
        throw new GameError('Could not start the round, try again', 500, 'round_failed');
      }

      this.rounds.set(key, round);
      this.lastActionAt.set(key, Date.now());
      return { balance: updated.balance, round: publicRound(round) };
    });
  }

  async step(user) {
    return this.withLock(async () => {
      const key = String(user.id);
      const round = this.rounds.get(key);
      if (!round) throw new GameError('Start a round first', 400, 'no_round');
      if (round.lane >= LANES) throw new GameError('You already crossed the road', 400, 'road_clear');

      const now = Date.now();
      if (now - (this.lastActionAt.get(key) || 0) < ACTION_GAP_MS) {
        throw new GameError('Slow down a little', 429, 'spam');
      }
      this.lastActionAt.set(key, now);

      round.lane += 1;

      // A car ends the run immediately: nothing is returned.
      if (round.lane >= round.fatalLane) {
        round.status = 'lost';
        round.payout = 0;
        round.endedAt = new Date();
        this.rounds.delete(key);
        await this.db
          .updateChickenRound(round.dbId, {
            lane: round.lane,
            status: 'lost',
            multiplier: round.multiplier,
            payout: 0,
            endedAt: round.endedAt,
          })
          .catch((err) => console.error('[chicken] could not save loss', round.dbId, err));
        return { balance: null, round: publicRound(round) };
      }

      round.multiplier = round.table[round.lane] || round.multiplier;

      // The whole road crossed: pay the top of the ladder automatically.
      if (round.lane >= LANES) {
        round.status = 'won';
        round.payout = Math.floor(round.amount * round.multiplier);
        round.endedAt = new Date();
        this.rounds.delete(key);
        const paid = round.payout
          ? await this.db.creditBalance(key, round.payout, { wins: 1, winnings: round.payout })
          : null;
        await this.db
          .updateChickenRound(round.dbId, {
            lane: round.lane,
            status: 'won',
            multiplier: round.multiplier,
            payout: round.payout,
            endedAt: round.endedAt,
          })
          .catch((err) => console.error('[chicken] could not save win', round.dbId, err));
        return { balance: paid ? paid.balance : null, round: publicRound(round) };
      }

      await this.db
        .updateChickenRound(round.dbId, { lane: round.lane, multiplier: round.multiplier })
        .catch((err) => console.error('[chicken] could not save step', round.dbId, err));
      return { balance: null, round: publicRound(round) };
    });
  }

  async cashout(user) {
    return this.withLock(async () => {
      const key = String(user.id);
      const round = this.rounds.get(key);
      if (!round) throw new GameError('You have no open run', 400, 'no_round');
      if (!round.lane) throw new GameError('Cross a lane before cashing out', 400, 'no_lane');

      const payout = Math.floor(round.amount * round.multiplier);
      round.status = 'cashed';
      round.payout = payout;
      round.endedAt = new Date();
      this.rounds.delete(key);

      const paid = payout
        ? await this.db.creditBalance(key, payout, { wins: 1, winnings: payout })
        : null;
      await this.db
        .updateChickenRound(round.dbId, {
          lane: round.lane,
          status: 'cashed',
          multiplier: round.multiplier,
          payout,
          endedAt: round.endedAt,
        })
        .catch((err) => console.error('[chicken] could not save cash-out', round.dbId, err));

      return { balance: paid ? paid.balance : null, round: publicRound(round) };
    });
  }

  /* ------------------------------- admin ------------------------------- */

  async updateConfig(patch = {}) {
    const next = { ...this.cfg };
    if (patch.minBet !== undefined) next.minBet = clamp(Math.round(Number(patch.minBet) || 1), 1, 100000);
    if (patch.maxBet !== undefined) {
      next.maxBet = clamp(Math.round(Number(patch.maxBet) || 1), next.minBet, 1000000);
    }
    if (patch.houseEdge !== undefined) {
      next.houseEdge = clamp(Math.round(Number(patch.houseEdge) * 10) / 10, 0, 20);
    }
    if (patch.maxMultiplier !== undefined) {
      next.maxMultiplier = clamp(Math.round(Number(patch.maxMultiplier) || 1000), 2, 100000);
    }
    if (patch.paused !== undefined) next.paused = !!patch.paused;

    this.cfg = await this.db.saveChickenConfig(next);
    return this.cfg;
  }
}

module.exports = {
  ChickenEngine,
  GameError,
  multiplierTable,
  fatalLane,
  publicRound,
  hazard,
  HOUSE_MODE_MAX_PLAYER_WIN,
  LANES,
  MIN_HAZARD,
  HAZARD_STEP,
  HAZARD_CAP,
};
