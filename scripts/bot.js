'use strict';

/**
 * Bot-only runner: the Telegram menu without the HTTP server or the game
 * engines, so it can run next to a hosted deployment without starting a second
 * set of rounds. Uses long polling (no PUBLIC_URL and no webhook needed).
 *
 *   npm run bot
 *
 * Updates that piled up while nothing was polling are skipped, so an old
 * /broadcast command cannot fire the moment the bot comes back.
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
// Polling is required here: a webhook would need a public https address that
// another process already owns.
process.env.PUBLIC_URL = '';

const db = require('../src/db');
const { createTelegram, playUrl } = require('../src/telegram');

const token = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
const api = (method, body) =>
  fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  }).then((res) => res.json());

(async () => {
  if (!token) {
    console.error('[bot] TELEGRAM_BOT_TOKEN is not set in .env');
    process.exit(1);
  }
  await db.init();

  const last = await api('getUpdates', { offset: -1, limit: 1 });
  const stale = last.ok && Array.isArray(last.result) && last.result.length ? last.result[0].update_id : 0;
  if (stale) await api('getUpdates', { offset: stale + 1, limit: 1 });
  console.log(`[bot] skipped updates up to ${stale}`);

  const telegram = createTelegram({ db });
  await telegram.start();
  console.log(`[bot] running in long-polling mode; PLAY opens ${playUrl()}`);

  const stop = async () => {
    telegram.stop();
    await db.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
})().catch((err) => {
  console.error('[bot] failed:', err && err.stack ? err.stack : err);
  process.exit(1);
});
