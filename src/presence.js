'use strict';

/**
 * Lightweight presence: a player counts as online while they keep making
 * authenticated requests (any game, wallet or profile call). The map lives in
 * this server process only — it is a "live dot", not durable data, so it is
 * deliberately not stored in MongoDB.
 */

const TTL_MS = 60 * 1000;
const seen = new Map(); // userId -> last activity timestamp

function touch(userId) {
  const id = String(userId || '');
  if (id) seen.set(id, Date.now());
}

function isOnline(userId, now = Date.now()) {
  const at = seen.get(String(userId || ''));
  return !!at && now - at < TTL_MS;
}

function onlineIds(now = Date.now()) {
  const out = [];
  for (const [id, at] of seen) {
    if (now - at < TTL_MS) out.push(id);
    else seen.delete(id);
  }
  return out;
}

function count(now = Date.now()) {
  return onlineIds(now).length;
}

module.exports = { touch, isOnline, onlineIds, count, TTL_MS };
