'use strict';

/**
 * Lightweight presence for the admin panel's live dot.
 *
 * A player is online while they keep sending authenticated requests (a wallet
 * call, a game bet, the /api/presence heartbeat every page sends) or while one
 * of their sockets is open. The map lives in this server process only — it is a
 * "live dot", not durable data, so it is deliberately not stored in MongoDB.
 *
 * Every change is published straight away through `onChange`, so an admin panel
 * that is already open sees a dot move in about a second instead of waiting for
 * the next poll.
 */

const TTL_MS = 60 * 1000; // no heartbeat for a minute → offline
const SWEEP_MS = 1500; // how often the idle timer re-checks that TTL

const seen = new Map(); // userId -> last authenticated activity
const sockets = new Map(); // userId -> open socket count
const listeners = new Set();
let lastSignature = '';
let sweep = null;

const key = (userId) => String(userId == null ? '' : userId);

/** The current online ids, dropping anything that went quiet. */
function snapshot(now = Date.now()) {
  const ids = new Set();
  for (const [id, at] of seen) {
    if (now - at < TTL_MS) ids.add(id);
    else seen.delete(id);
  }
  for (const [id, open] of sockets) {
    if (open > 0) ids.add(id);
    else sockets.delete(id);
  }
  return [...ids].sort();
}

/** Tells every listener when the set of online players actually changed. */
function publish() {
  const ids = snapshot();
  const signature = ids.join(',');
  if (signature === lastSignature) return;
  lastSignature = signature;
  for (const fn of listeners) {
    try {
      fn(ids);
    } catch (err) {
      /* one broken listener must not stop the others */
    }
  }
}

function touch(userId) {
  const id = key(userId);
  if (!id) return;
  seen.set(id, Date.now());
  publish();
}

/** A page hid or closed: stop counting activity (open sockets still count). */
function clear(userId) {
  const id = key(userId);
  if (!id) return;
  if (seen.delete(id)) publish();
}

function attach(userId) {
  const id = key(userId);
  if (!id) return;
  sockets.set(id, (sockets.get(id) || 0) + 1);
  publish();
}

function detach(userId) {
  const id = key(userId);
  if (!id) return;
  const open = (sockets.get(id) || 0) - 1;
  if (open > 0) sockets.set(id, open);
  else sockets.delete(id);
  publish();
}

function isOnline(userId, now = Date.now()) {
  const id = key(userId);
  if (!id) return false;
  if ((sockets.get(id) || 0) > 0) return true;
  const at = seen.get(id);
  return !!at && now - at < TTL_MS;
}

function onlineIds(now = Date.now()) {
  return snapshot(now);
}

function count(now = Date.now()) {
  return snapshot(now).length;
}

/**
 * Subscribes to changes; the first subscriber starts the timer that expires
 * quiet players. Returns the unsubscribe function.
 */
function onChange(fn) {
  listeners.add(fn);
  if (!sweep) {
    sweep = setInterval(publish, SWEEP_MS);
    if (sweep.unref) sweep.unref();
  }
  return () => listeners.delete(fn);
}

module.exports = { touch, clear, attach, detach, isOnline, onlineIds, count, onChange, TTL_MS };
