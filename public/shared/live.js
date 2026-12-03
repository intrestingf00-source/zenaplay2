'use strict';

/**
 * Presence heartbeat.
 *
 * The admin panel shows a live dot next to every player. An authenticated
 * request proves a player is there, but a page that just sits on a board (or
 * the menu, which only polls the public /api/state) sends nothing signed in, so
 * the dot used to lag behind. Every page calls Presence.beat(token) after
 * sign-in and this keeps the server told: a beat every 15 seconds, one straight
 * away when the app comes back to the foreground, and a "leave" when it closes.
 */
(function () {
  const BEAT_MS = 15000;
  let token = '';
  let timer = null;
  let wired = false;

  function send(leave) {
    if (!token) return;
    try {
      fetch('/api/presence', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify(leave ? { leave: true } : {}),
        cache: 'no-store',
        keepalive: !!leave,
      }).catch(function () {
        /* offline or signed out: the next beat tries again */
      });
    } catch (err) {
      /* no fetch on this client */
    }
  }

  function wire() {
    if (wired) return;
    wired = true;
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) send(false);
    });
    window.addEventListener('pagehide', function () {
      send(true);
    });
  }

  function beat(nextToken) {
    if (nextToken) token = String(nextToken);
    if (!token) return;
    wire();
    send(false);
    if (!timer) {
      timer = setInterval(function () {
        send(false);
      }, BEAT_MS);
    }
  }

  window.Presence = { beat: beat };
})();
