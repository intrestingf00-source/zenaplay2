'use strict';

/**
 * Telegram Back button.
 *
 * Every game page loads this: the native back arrow returns the player to the
 * entry (game list) page the bot opened, instead of leaving the Mini App.
 */
(function () {
  const tg = window.Telegram && window.Telegram.WebApp;
  if (!tg || !tg.BackButton) return;

  const dev = new URLSearchParams(location.search).get('dev') === '1';
  const entry = dev ? '/?dev=1' : '/';

  function goBack() {
    try {
      if (tg.HapticFeedback) tg.HapticFeedback.impactOccurred('light');
    } catch (err) {
      /* no haptics */
    }
    location.assign(entry);
  }

  try {
    tg.BackButton.onClick(goBack);
    tg.BackButton.show();
  } catch (err) {
    /* older Telegram clients */
  }
})();
