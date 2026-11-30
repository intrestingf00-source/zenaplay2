'use strict';

/**
 * Plinko engine — one ball down a 12-row peg board into one of 13 buckets.
 *
 * Unlike crash and keno there is no shared round clock: every drop is a bet of
 * its own, so a player can play alone at 3 AM and the board still feels alive.
 * That is the whole point of the game.
 *
 * Fairness: every drop gets a fresh 32-byte seed. The ball's 12 left/right
 * steps are the low bit of the first 12 bytes of HMAC-SHA256(seed,
 * `plinko:<no>:path`), and the bucket is the number of right turns. The seed is
 * returned with the drop, so anyone can replay it; its SHA-256 commit is stored
 * next to it. A drop steered by the house-edge switch stores no seed, so it
 * cannot be replayed — exactly like crash's rigged rounds and keno's steered
 * draws.
 *
 * Payouts are fixed tables per risk level, symmetric around the middle bucket.
 * Each table's return to player is computed from the exact binomial chance of
 * every bucket (see RTP below) and shown to players in the paytable strip.
 */

const crypto = require('crypto');
const { GameError } = require('./engine');

const ROWS = 12;
const BUCKETS = ROWS + 1;
const RISKS = ['low', 'medium', 'high'];
const RECENT_SIZE = 25;

/** A drop can be repeated quickly, but not faster than this. */
const ACTION_GAP_MS = 90;

/** House mode: share of drops that are steered away from the player. */
const HOUSE_MODE_CHANCE = 70;
/** …and the share of those that land in the three centre buckets. */
const HOUSE_MODE_STEER = 70;
/** A steered drop never pays more than this, whatever the paytable says. */
const HOUSE_MODE_CAP = 3;

/**
 * Bucket multipliers, bucket 0 (all left) to bucket 12 (all right).
 * Low is tight and forgiving, high is wide and swingy. The middle buckets pay
 * less than the stake — that is what pays for the 60x on the edges.
 */
const PAYOUTS = {
  low: [5.6, 2.1, 1.4, 1.2, 1.1, 0.9, 0.5, 0.9, 1.1, 1.2, 1.4, 2.1, 5.6],
  medium: [21, 4.2, 2, 1.4, 1.15, 0.7, 0.4, 0.7, 1.15, 1.4, 2, 4.2, 21],
  high: [60, 16, 5, 1.8, 1, 0.4, 0.1, 0.4, 1, 1.8, 5, 16, 60],
};

/** C(12, k) — how many of the 4096 paths end in bucket k. */
const WEIGHTS = (() => {
  const out = [];
  let value = 1;
  for (let k = 0; k <= ROWS; k += 1) {
    out.push(value);
    value = (value * (ROWS - k)) / (k + 1);
  }
  return out;
})();

const TOTAL_PATHS = 2 ** ROWS;

/** Exact return to player of a table, as a fraction of the stake. */
function rtpFor(table) {
  const sum = table.reduce((acc, multiplier, k) => acc + multiplier * WEIGHTS[k], 0);
  return sum / TOTAL_PATHS;
}

const RTP = {};
for (const risk of RISKS) RTP[risk] = rtpFor(PAYOUTS[risk]);

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const cleanRisk = (raw) => (RISKS.includes(raw) ? raw : 'medium');

/**
 * The 12 steps for a seed: byte i's low bit decides left (0) or right (1).
 * A fair drop, so every bucket gets its binomial share of the 4096 paths.
 */
function pathFromSeed(seed, no) {
  const digest = crypto.createHmac('sha256', seed).update(`plinko:${no}:path`).digest();
  const path = [];
  for (let i = 0; i < ROWS; i += 1) path.push(digest[i] & 1 ? 1 : 0);
  return path;
}

/**
 * A path that ends in `bucket`, shuffled by the seed so its shape still looks
 * like a real drop. Used only for steered drops.
 */
function pathToBucket(bucket, seed, no) {
  const order = [];
  for (let i = 0; i < ROWS; i += 1) {
    order.push({ i, key: crypto.createHmac('sha256', seed).update(`plinko:${no}:step:${i}`).digest('hex') });
  }
  order.sort((a, b) => (a.key === b.key ? a.i - b.i : a.key < b.key ? -1 : 1));
  const rights = new Set(order.slice(0, clamp(bucket, 0, ROWS)).map((x) => x.i));
  const path = [];
  for (let i = 0; i < ROWS; i += 1) path.push(rights.has(i) ? 1 : 0);
  return path;
}

/**
 * Deterministic 0..1 value from the drop's own seed. The seed is fresh 32-byte
 * randomness per drop, so these rolls are independent and uniform — the seed is
 * never published for a steered drop, so nobody can reproduce them.
 */
function unitFromSeed(seed, label) {
  const digest = crypto.createHmac('sha256', seed).update(`house:${label}`).digest('hex');
  return parseInt(digest.slice(0, 13), 16) / 2 ** 52;
}

/** Does the house-edge switch steer this drop? True for about 70% of drops. */
function isSteered(seed) {
  return unitFromSeed(seed, 'activate') * 100 < HOUSE_MODE_CHANCE;
}

/** Which bucket a steered drop lands in: centre mostly, a small win sometimes. */
function houseBucket(risk, seed) {
  const table = PAYOUTS[cleanRisk(risk)];
  const centre = [];
  const small = [];
  for (let bucket = 0; bucket < BUCKETS; bucket += 1) {
    const multiplier = table[bucket];
    // Strictly below the stake: a 1.0x bucket is a push, not a house win.
    if (multiplier < 1) centre.push(bucket);
    else if (multiplier <= HOUSE_MODE_CAP) small.push(bucket);
  }
  const pool = unitFromSeed(seed, 'steer') * 100 < HOUSE_MODE_STEER && centre.length ? centre : small;
  const options = pool.length ? pool : [Math.floor(BUCKETS / 2)];
  const index = Math.floor(unitFromSeed(seed, 'pick') * options.length) % options.length;
  return options[index];
}

/** What a player may see of a drop. Nothing that reveals steering is stored. */
function publicDrop(d) {
  return {
    id: d.id,
    no: d.no,
    amount: d.amount,
    risk: d.risk,
    bucket: d.bucket,
    multiplier: d.multiplier,
    payout: d.payout,
    path: d.path,
    seed: d.seed,
    seedHash: d.seedHash,
    at: d.createdAt,
  };
}

class PlinkoEngine {
  constructor(db) {
    this.db = db;
    this.cfg = null;
    this.lastDropAt = new Map();
    this.chain = Promise.resolve();
  }

  async init() {
    this.cfg = await this.db.getPlinkoConfig();
  }

  /** Serializes drops so one wallet can never be debited twice at once. */
  withLock(fn) {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => {});
    return run;
  }

  /** The admin's house-edge switch, kept in the main game settings. */
  async houseModeOn() {
    try {
      const config = await this.db.getConfig();
      return !!config.houseMode;
    } catch (err) {
      console.error('[plinko] could not read house mode', err);
      return false;
    }
  }

  /* ------------------------------- state ------------------------------- */

  async state() {
    const stats = await this.db.getPlinkoStats();
    return {
      paused: !!this.cfg.paused,
      config: { minBet: this.cfg.minBet, maxBet: this.cfg.maxBet },
      rows: ROWS,
      buckets: BUCKETS,
      risks: RISKS,
      // The paytable and its exact return, so the page never hardcodes either.
      payouts: PAYOUTS,
      rtp: {
        low: Math.round(RTP.low * 1000) / 10,
        medium: Math.round(RTP.medium * 1000) / 10,
        high: Math.round(RTP.high * 1000) / 10,
      },
      stats,
    };
  }

  /** The caller's own drops, newest first. */
  async myDrops(userId, limit = RECENT_SIZE) {
    const drops = await this.db.listPlinkoDrops({ limit, userId });
    return drops.map(publicDrop);
  }

  /* -------------------------------- drop -------------------------------- */

  async drop(user, { amount, risk: rawRisk } = {}) {
    return this.withLock(async () => {
      if (this.cfg.paused) throw new GameError('Plinko is paused by the admin', 400, 'paused');

      const now = Date.now();
      const key = String(user.id);
      if (now - (this.lastDropAt.get(key) || 0) < ACTION_GAP_MS) {
        throw new GameError('Slow down a little', 429, 'spam');
      }

      const stake = Math.round(Number(amount) || 0);
      if (!stake || stake < this.cfg.minBet) {
        throw new GameError(`Minimum bet is ${this.cfg.minBet} ETB`, 400, 'min_bet');
      }
      if (stake > this.cfg.maxBet) {
        throw new GameError(`Maximum bet is ${this.cfg.maxBet} ETB`, 400, 'max_bet');
      }

      const risk = cleanRisk(rawRisk);
      const table = PAYOUTS[risk];

      const updated = await this.db.debitBalance(user.id, stake);
      if (!updated) throw new GameError('Not enough ETB in your wallet', 402, 'insufficient_funds');

      this.lastDropAt.set(key, now);

      const no = await this.db.nextPlinkoDropNo();
      const seed = crypto.randomBytes(32).toString('hex');
      const seedHash = sha256(seed);

      const house = await this.houseModeOn();
      const rigged = house && isSteered(seed);

      let bucket;
      let path;
      if (rigged) {
        // Steered: pick the ending first, then a path that looks like a drop.
        bucket = houseBucket(risk, seed);
        path = pathToBucket(bucket, seed, no);
      } else {
        path = pathFromSeed(seed, no);
        bucket = path.reduce((sum, step) => sum + step, 0);
      }

      const multiplier = table[bucket];
      const payout = Math.floor(stake * multiplier);

      let paid = null;
      if (payout > 0) {
        paid = await this.db.creditBalance(key, payout, { wins: 1, winnings: payout });
      }

      const record = {
        no,
        userId: key,
        username: updated.username,
        amount: stake,
        risk,
        bucket,
        multiplier,
        payout,
        path,
        // A steered drop has no replayable seed, so it is stored empty.
        seed: rigged ? '' : seed,
        seedHash,
        createdAt: new Date(),
      };

      let saved;
      try {
        saved = await this.db.savePlinkoDrop(record);
      } catch (err) {
        console.error('[plinko] could not save drop', err);
        // The money has already moved; a missing history row is the lesser evil.
        saved = { id: '', ...record };
      }

      return {
        balance: paid ? paid.balance : updated.balance,
        drop: publicDrop({ ...saved, createdAt: record.createdAt }),
      };
    });
  }

  /* ------------------------------- admin ------------------------------- */

  async updateConfig(patch = {}) {
    const next = { ...this.cfg };
    if (patch.minBet !== undefined) next.minBet = clamp(Math.round(Number(patch.minBet) || 1), 1, 100000);
    if (patch.maxBet !== undefined) {
      next.maxBet = clamp(Math.round(Number(patch.maxBet) || 1), next.minBet, 1000000);
    }
    if (patch.paused !== undefined) next.paused = !!patch.paused;

    this.cfg = await this.db.savePlinkoConfig(next);
    return this.cfg;
  }
}

module.exports = {
  PlinkoEngine,
  GameError,
  PAYOUTS,
  RTP,
  RISKS,
  ROWS,
  BUCKETS,
  HOUSE_MODE_CAP,
  HOUSE_MODE_CHANCE,
  HOUSE_MODE_STEER,
  houseBucket,
  isSteered,
  pathFromSeed,
  pathToBucket,
  publicDrop,
  rtpFor,
  sha256,
};
