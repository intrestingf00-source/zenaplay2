'use strict';

/**
 * Telegram bot — the door players come in through.
 *
 *  /start      bilingual menu: PLAY, DEPOSIT, WITHDRAW, REFERRAL & EARN, CONTACT US
 *  /deposit    how to top up with Telebirr
 *  /withdraw   how to cash out
 *  /referral   personal invite link + friends + earnings
 *  /contact    talk to the admin (plain messages are forwarded to the admin)
 *  /language   switch English / አማርኛ
 *  /broadcast  (admin only) send a photo + text to every player
 *
 * Every Telegram user who starts the bot becomes a player account, so the bot
 * audience and the Mini App audience are the same people.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const API_BASE = 'https://api.telegram.org';
// PLAY (and the chat's menu button) opens the live Mini App.
const DEFAULT_PLAY_URL = 'https://zenaplay2.onrender.com';
// Telegram allows about 30 messages a second across different chats.
const SEND_GAP_MS = 45;
const PENDING_TTL_MS = 15 * 60 * 1000;
const MAX_TEXT = 3800;
// A credential saved from the admin panel, used when the host has no
// environment variables. botToken()/publicUrl() read it on every call.
const runtimeBot = { token: '', publicUrl: '' };

// Commands the admin may type with the post on the same line.
const BROADCAST_COMMANDS = [
  'broadcast',
  'broadcast_text',
  'broadcast_photo_text',
  'broadcast_photo',
  'photo_text',
];

/* ------------------------------------------------------------------ */
/* Labels — the buttons carry both languages on purpose                */
/* ------------------------------------------------------------------ */

const LABELS = {
  en: {
    play: '🎮 PLAY',
    deposit: '💳 DEPOSIT',
    withdraw: '🏧 WITHDRAW',
    referral: '🎁 REFERRAL & EARN',
    contact: '☎️ CONTACT US',
    open: '🚀 OPEN APP',
    back: '⬅️ BACK',
    lang: '🌐 አማርኛ',
    share: '📤 SHARE MY LINK',
    send: '✅ SEND TO EVERYONE',
    cancel: '✖️ CANCEL',
  },
  am: {
    play: '🎮 ጨዋታ',
    deposit: '💳 ገንዘብ ማስገባት',
    withdraw: '🏧 ገንዘብ ማውጣት',
    referral: '🎁 ሪፈራል እና ገቢ',
    contact: '☎️ አግኙን',
    open: '🚀 መተግበሪያ ክፈት',
    back: '⬅️ ተመለስ',
    lang: '🌐 English',
    share: '📤 ሊንኬን አጋራ',
    send: '✅ ለሁሉም ላክ',
    cancel: '✖️ ሰርዝ',
  },
};

// English labels, kept for anything that only needs the default wording.
const LABEL = LABELS.en;
const label = (lang, key) => (LABELS[lang] || LABELS.en)[key] || LABELS.en[key];

/* ------------------------------------------------------------------ */
/* Copy                                                               */
/* ------------------------------------------------------------------ */

const COPY = {
  en: {
    welcome: () =>
      'ZenaPlay ዘና ፕለይ\n' +
      'የእረፍት ጊዜዎ ከኛ ፈታ እያሉ ጓደኞቻቸውን በመጋበዝ ተጨማሪ ገቢ እያገኙ ከኛ ጋ ዘና ይበሉ\n\n' +
      '🎰Play with responsibility ZenaPlay',
    deposit: (number) =>
      '💳 <b>Deposit</b>\n\n' +
      '1. Send the amount you want to add to Telebirr <code>' +
      number +
      '</code>.\n' +
      '2. Open the app → <b>Wallet</b> → <b>Deposit</b>.\n' +
      '3. Paste the Telebirr confirmation message and send the request.\n\n' +
      'The admin checks it and your wallet is credited.',
    depositNoNumber: () =>
      '💳 <b>Deposit</b>\n\nOpen the app → <b>Wallet</b> → <b>Deposit</b>, then paste the Telebirr ' +
      'confirmation message. The admin credits your wallet after checking it.',
    withdraw: () =>
      '🏧 <b>Withdraw</b>\n\n' +
      'Open the app → <b>Wallet</b> → <b>Withdraw</b>, type the amount and your Telebirr number.\n' +
      'The admin sends the money to that number.',
    referral: (link, friends, earned, bonus) =>
      '🎁 <b>Referral &amp; earn</b>\n\n' +
      'Get <b>' +
      bonus +
      ' ETB</b> for every person who joins with your link — paid into your wallet the moment they start the bot.\n\n' +
      '👥 Friends joined: <b>' +
      friends +
      '</b>\n' +
      '💰 Earned: <b>' +
      earned +
      ' ETB</b>\n\n' +
      'Your link:\n<code>' +
      link +
      '</code>',
    shareText: () => 'Come play Time Bomb Games with me 🎮',
    contact: (who) =>
      '☎️ <b>Contact us</b>\n\nNeed help with a deposit, a withdrawal or a game? Message the admin: ' +
      who,
    contactFallback: () =>
      '☎️ <b>Contact us</b>\n\nWrite your question here and it goes straight to the admin. ' +
      'We usually answer within a few minutes.',
    sentToAdmin: () => '✅ Sent to the admin. / ለአስተዳደሪው ተልኳል።',
    langSet: () => 'Language set to English. / ቋንቋ ወደ እንግሊዝኛ ተቀይሯል።',
    notUnderstood: () => 'Use the menu below, or write a message and the admin will see it 👇',
    adminOnly: () => 'This command is for the admin only.',
    playInside: () =>
      '🎮 Open the game from the <b>Menu</b> button at the bottom of this chat, or press PLAY below 👇',
    broadcastAsk: () =>
      '📣 <b>Broadcast</b>\n\n' +
      'Send it in one message:\n' +
      '• <code>/broadcast Your message</code> — text to everyone\n' +
      '• attach a photo and caption it <code>/broadcast_photo_text Your message</code>\n\n' +
      'Or just send the post now (text, or a photo with a caption) and I will ask before sending.',
    broadcastNeedPhoto: () =>
      'Attach the photo to the message and use <code>/broadcast_photo_text Your caption</code>.',
    broadcastEmpty: () => 'Send a text message, or a photo with a caption.',
    broadcastPreview: (count, hasPhoto, text) =>
      '📣 <b>Preview</b>' +
      (hasPhoto ? ' (with photo)' : '') +
      '\n\n' +
      text +
      '\n\n──────────\nThis goes to <b>' +
      count +
      '</b> players. Send it?',
    broadcastNone: () => 'Nobody has started the bot yet — there is no one to send to.',
    broadcastSending: (count) => '📣 Sending to ' + count + ' players…',
    broadcastDone: (sent, failed) =>
      '✅ Broadcast finished — <b>' + sent + '</b> delivered, <b>' + failed + '</b> failed.',
    broadcastCancelled: () => 'Broadcast cancelled.',
    status: (name, count) =>
      '🤖 Bot <b>@' + name + '</b> is online.\n👥 Players reachable: <b>' + count + '</b>',
  },
  am: {
    welcome: () =>
      'ZenaPlay ዘና ፕለይ\n' +
      'የእረፍት ጊዜዎ ከኛ ፈታ እያሉ ጓደኞቻቸውን በመጋበዝ ተጨማሪ ገቢ እያገኙ ከኛ ጋ ዘና ይበሉ\n\n' +
      '🎰Play with responsibility ZenaPlay',
    deposit: (number) =>
      '💳 <b>ገንዘብ ማስገባት</b>\n\n' +
      '1. ማስገባት የሚፈልጉትን መጠን ወደ ቴሌብር <code>' +
      number +
      '</code> ይላኩ።\n' +
      '2. መተግበሪያውን ከፍተው → <b>ቦርሳ</b> → <b>ገንዘብ ማስገባት</b> ይጫኑ።\n' +
      '3. ቴሌብር የላከልዎትን የማረጋገጫ መልእክት ይለጥፉና ጥያቄውን ይላኩ።\n\n' +
      'አስተዳዳሪው አረጋግጦ ቦርሳዎን ይሞላል።',
    depositNoNumber: () =>
      '💳 <b>ገንዘብ ማስገባት</b>\n\nመተግበሪያውን ከፍተው → <b>ቦርሳ</b> → <b>ገንዘብ ማስገባት</b> ይጫኑ፣ ' +
      'ከዚያ የቴሌብር የማረጋገጫ መልእክቱን ይለጥፉ። አስተዳዳሪው አረጋግጦ ቦርሳዎን ይሞላል።',
    withdraw: () =>
      '🏧 <b>ገንዘብ ማውጣት</b>\n\n' +
      'መተግበሪያውን ከፍተው → <b>ቦርሳ</b> → <b>ገንዘብ ማውጣት</b> ይጫኑ፣ መጠኑንና የቴሌብር ቁጥርዎን ያስገቡ።\n' +
      'አስተዳዳሪው ገንዘቡን ወደዚያ ቁጥር ይልካል።',
    referral: (link, friends, earned, bonus) =>
      '🎁 <b>ሪፈራል እና ገቢ</b>\n\n' +
      'በሊንክዎ ለሚቀላቀል ሰው ለእያንዳንዱ <b>' +
      bonus +
      ' ብር</b> ያግኙ — ቦቱን ሲጀምሩ ወዲያውኑ ወደ ቦርሳዎ ይገባል።\n\n' +
      '👥 የተቀላቀሉ ጓደኞች፦ <b>' +
      friends +
      '</b>\n' +
      '💰 ያገኙት፦ <b>' +
      earned +
      ' ብር</b>\n\n' +
      'ሊንክዎ፦\n<code>' +
      link +
      '</code>',
    shareText: () => 'ና ታይም ቦምብ ጨዋታዎችን አብረን እንጫወት 🎮',
    contact: (who) =>
      '☎️ <b>አግኙን</b>\n\nስለ ገንዘብ ማስገባት፣ ማውጣት ወይም ጨዋታ እርዳታ ከፈለጉ አስተዳዳሪውን ያግኙ፦ ' +
      who,
    contactFallback: () =>
      '☎️ <b>አግኙን</b>\n\nጥያቄዎን እዚህ ይጻፉ፤ በቀጥታ ወደ አስተዳዳሪው ይደርሳል። በአብዛኛው በጥቂት ደቂቃዎች ውስጥ እንመልሳለን።',
    sentToAdmin: () => '✅ ለአስተዳደሪው ተልኳል።',
    langSet: () => 'ቋንቋ ወደ አማርኛ ተቀይሯል። / Language set to Amharic.',
    notUnderstood: () => 'ከታች ያለውን ምናሌ ይጠቀሙ፣ ወይም መልእክት ይጻፉ — አስተዳዳሪው ያየዋል 👇',
    adminOnly: () => 'ይህ ትዕዛዝ ለአስተዳዳሪው ብቻ ነው።',
    playInside: () =>
      '🎮 ጨዋታውን ከዚህ ቻት ግርጌ ካለው <b>ምናሌ</b> ቁልፍ ይክፈቱ፣ ወይም ከታች PLAY ይጫኑ 👇',
    broadcastAsk: () =>
      '📣 <b>ስርጭት</b>\n\n' +
      'በአንድ መልእክት ይላኩ፦\n' +
      '• <code>/broadcast መልእክትዎ</code> — ጽሑፍ ለሁሉም\n' +
      '• ፎቶ አያይዘው <code>/broadcast_photo_text መልእክትዎ</code> ብለው ይጻፉ\n\n' +
      'ወይም የሚላከውን አሁን ይላኩ — ከመላኩ በፊት እጠይቅዎታለሁ።',
    broadcastNeedPhoto: () =>
      'ፎቶውን ከመልእክቱ ጋር አያይዘው <code>/broadcast_photo_text ጽሑፍዎ</code> ብለው ይጻፉ።',
    broadcastEmpty: () => 'ጽሑፍ ወይም ፎቶ ከጽሑፍ ጋር ይላኩ።',
    broadcastPreview: (count, hasPhoto, text) =>
      '📣 <b>ቅድመ-እይታ</b>' +
      (hasPhoto ? ' (ከፎቶ ጋር)' : '') +
      '\n\n' +
      text +
      '\n\n──────────\nይህ ለ<b>' +
      count +
      '</b> ተጫዋቾች ይላካል። ይላክ?',
    broadcastNone: () => 'እስካሁን ቦቱን የጀመረ ሰው የለም — የሚላክለት የለም።',
    broadcastSending: (count) => '📣 ለ' + count + ' ተጫዋቾች በመላክ ላይ…',
    broadcastDone: (sent, failed) =>
      '✅ ስርጭቱ ተጠናቋል — <b>' + sent + '</b> ደርሷል፣ <b>' + failed + '</b> አልደረሰም።',
    broadcastCancelled: () => 'ስርጭቱ ተሰርዟል።',
    status: (name, count) =>
      '🤖 ቦት <b>@' + name + '</b> በመስመር ላይ ነው።\n👥 የሚደረስባቸው ተጫዋቾች፦ <b>' + count + '</b>',
  },
};

const COMMANDS = [
  { command: 'start', description: 'Main menu / ዋና ምናሌ' },
  { command: 'play', description: 'Play the games / ጨዋታ ይጫወቱ' },
  { command: 'deposit', description: 'Add money / ገንዘብ ማስገባት' },
  { command: 'withdraw', description: 'Cash out / ገንዘብ ማውጣት' },
  { command: 'referral', description: 'Invite & earn / ሪፈራል' },
  { command: 'contact', description: 'Contact the admin / አግኙን' },
  { command: 'language', description: 'English / አማርኛ' },
];

/* ------------------------------------------------------------------ */
/* Small helpers                                                      */
/* ------------------------------------------------------------------ */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const esc = (value) =>
  String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

const digits = (value) => String(value == null ? '' : value).replace(/\D/g, '').slice(0, 12);

function botToken() {
  return String(runtimeBot.token || process.env.TELEGRAM_BOT_TOKEN || '').trim();
}

function publicUrl() {
  const value = String(runtimeBot.publicUrl || process.env.PUBLIC_URL || '')
    .trim()
    .replace(/\/+$/, '');
  // A token from the panel usually means a host without environment variables:
  // the Mini App address is this deployment's own https address.
  if (!value && runtimeBot.token) return playUrl();
  return value;
}

/** Applies a credential saved from the admin panel. No restart needed. */
function applyBotSettings(settings = {}) {
  runtimeBot.token = String((settings && settings.token) || '').trim();
  runtimeBot.publicUrl = String((settings && settings.publicUrl) || '')
    .trim()
    .replace(/\/+$/, '');
}

/** The live Mini App opened by PLAY and by the chat's menu button. */
function playUrl() {
  return (
    String(process.env.PLAY_URL || '')
      .trim()
      .replace(/\/+$/, '') || DEFAULT_PLAY_URL
  );
}

function adminIds() {
  return String(process.env.TELEGRAM_ADMIN_ID || '')
    .split(/[\s,]+/)
    .map((id) => digits(id))
    .filter(Boolean);
}

function contactHandle() {
  return String(process.env.TELEGRAM_CONTACT || '').trim();
}

/** ETB paid to the inviter for each new player who joins with their link. */
function referralBonus() {
  const value = Number(process.env.REFERRAL_BONUS);
  if (!Number.isFinite(value) || value < 0 || value > 5000) return 10;
  return Math.round(value);
}

function refCode(userId) {
  const clean = String(userId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  return clean ? `ref_${clean}` : '';
}

function parseRefCode(payload) {
  const match = /^(?:ref[_-])?([a-zA-Z0-9_-]{1,40})$/.exec(String(payload || '').trim());
  return match ? match[1] : '';
}

/** Same name rule as the Mini App sign-in, without importing auth.js. */
function displayName(from) {
  const full = [from.first_name, from.last_name].filter(Boolean).join(' ').trim();
  const fallback = from.username ? String(from.username) : `Player ${String(from.id).slice(-4)}`;
  return (full || fallback).slice(0, 32);
}

function parseCommand(text) {
  if (!text || text[0] !== '/') return null;
  const match = /^\/([a-zA-Z0-9_]+)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/.exec(text);
  if (!match) return null;
  return { name: match[1].toLowerCase(), args: (match[2] || '').trim() };
}

function largestPhoto(message) {
  const sizes = Array.isArray(message.photo) ? message.photo : [];
  return sizes.length ? sizes[sizes.length - 1].file_id : '';
}

/**
 * Telegram rejects a whole message when one of its `web_app` buttons is not
 * allowed for the bot (the Mini App URL has not been linked in BotFather yet,
 * or the chat is not a private chat). That would take the entire menu down, so
 * the same buttons are retried as ordinary https links instead.
 */
function isButtonError(err) {
  return /BUTTON_URL_INVALID|BUTTON_TYPE_INVALID|BUTTON_INVALID|unsupported button/i.test(
    String((err && err.message) || '')
  );
}

function downgradeMarkup(markup) {
  if (!markup || !Array.isArray(markup.inline_keyboard)) return markup;
  const rows = markup.inline_keyboard.map((row) =>
    (Array.isArray(row) ? row : []).map((button) => {
      if (button && button.web_app && button.web_app.url) {
        const copy = { ...button, url: button.web_app.url };
        delete copy.web_app;
        return copy;
      }
      return button;
    })
  );
  return { ...markup, inline_keyboard: rows };
}

/* ------------------------------------------------------------------ */
/* Bot factory                                                        */
/* ------------------------------------------------------------------ */

function createTelegram({ db, fetchImpl }) {
  const doFetch = fetchImpl || globalThis.fetch;
  const me = { user: null, at: 0 };
  const webhookInfo = { info: null, at: 0 };
  const menuBtn = { value: null, at: 0 };
  const awaitingPost = new Map(); // admin chat id -> expiry
  const pendingPost = new Map(); // admin chat id -> { text, photoFileId, at }
  const menuChecked = new Map(); // chat id (or '' for the default) -> last repair
  const MENU_RECHECK_MS = 10 * 60 * 1000;
  // A repair that failed is retried in a minute, not after the whole window:
  // one blip used to leave that chat's button dead for ten.
  const MENU_RETRY_MS = 60 * 1000;
  // Telegram can drop a stored menu button on its own, and reading it back is
  // not proof it still opens, so the default is re-set outright this often.
  const MENU_FORCE_MS = 30 * 60 * 1000;
  let menuForcedAt = 0;
  const jobs = new Map();
  let jobSeq = 0;
  let polling = false;
  let watchdog = null;

  const t = (lang, key, ...args) => {
    const table = COPY[lang] || COPY.en;
    const entry = table[key] ?? COPY.en[key];
    return typeof entry === 'function' ? entry(...args) : String(entry ?? '');
  };

  const isAdmin = (id) => adminIds().includes(digits(id));

  function webhookSecret() {
    return crypto
      .createHmac('sha256', 'time-bomb-bot-webhook')
      .update(botToken() || 'no-token')
      .digest('hex')
      .slice(0, 48);
  }

  /* ------------------------------- HTTP ------------------------------- */

  async function call(method, payload) {
    const token = botToken();
    if (!token) {
      const err = new Error('TELEGRAM_BOT_TOKEN is not set');
      err.code = 'no_token';
      throw err;
    }
    return request(`${API_BASE}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload || {}),
    });
  }

  async function callForm(method, form) {
    const token = botToken();
    if (!token) {
      const err = new Error('TELEGRAM_BOT_TOKEN is not set');
      err.code = 'no_token';
      throw err;
    }
    return request(`${API_BASE}/bot${token}/${method}`, { method: 'POST', body: form });
  }

  /** A call whose inline keyboard falls back to plain links if Telegram refuses
   *  its `web_app` buttons (Mini App not linked to the bot in BotFather). */
  async function callSafe(method, payload) {
    try {
      return await call(method, payload);
    } catch (err) {
      const markup = payload && payload.reply_markup;
      if (!markup || !isButtonError(err)) throw err;
      console.warn(
        `[telegram] ${method}: web_app buttons were refused (${err.message}). ` +
          'Link the Mini App in BotFather (/setmenubutton) — sending plain links for now.'
      );
      return call(method, { ...payload, reply_markup: downgradeMarkup(markup) });
    }
  }

  async function request(url, options, retry = true) {
    const res = await doFetch(url, options);
    let body = null;
    try {
      body = await res.json();
    } catch {
      /* no json */
    }
    if (body && body.ok) return body.result;

    const description = (body && body.description) || `Telegram HTTP ${res.status}`;
    const err = new Error(description);
    err.status = res.status;
    const retryAfter = Number(body && body.parameters && body.parameters.retry_after) || 0;
    if (retry && res.status === 429 && retryAfter > 0) {
      await sleep(Math.min(retryAfter, 30) * 1000);
      return request(url, options, false);
    }
    throw err;
  }

  /* ---------------------------- keyboards ----------------------------- */

  /** PLAY opens the Mini App inside Telegram. */
  function playButton(lang) {
    const url = playUrl();
    if (url.startsWith('https://')) return { text: label(lang, 'play'), web_app: { url } };
    if (url) return { text: label(lang, 'play'), url };
    return { text: label(lang, 'play'), callback_data: 'm:play' };
  }

  function openButton(url, lang) {
    const target = url || publicUrl() || playUrl();
    if (target.startsWith('https://')) return { text: label(lang, 'open'), web_app: { url: target } };
    if (target) return { text: label(lang, 'open'), url: target };
    return { text: label(lang, 'open'), callback_data: 'm:play' };
  }

  function menuKeyboard(lang = 'en') {
    return {
      inline_keyboard: [
        [playButton(lang)],
        [
          { text: label(lang, 'deposit'), callback_data: 'm:dep' },
          { text: label(lang, 'withdraw'), callback_data: 'm:wd' },
        ],
        [
          { text: label(lang, 'referral'), callback_data: 'm:ref' },
          { text: label(lang, 'contact'), callback_data: 'm:contact' },
        ],
        [{ text: label(lang, 'lang'), callback_data: 'm:lang' }],
      ],
    };
  }

  function screenKeyboard(lang = 'en') {
    return {
      inline_keyboard: [
        [openButton(publicUrl() || playUrl(), lang)],
        [{ text: label(lang, 'back'), callback_data: 'm:menu' }],
      ],
    };
  }

  function referralKeyboard(link, lang = 'en') {
    const rows = [];
    if (link) {
      const share = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(
        t(lang, 'shareText')
      )}`;
      rows.push([{ text: label(lang, 'share'), url: share }]);
    }
    rows.push([openButton(publicUrl() || playUrl(), lang)]);
    rows.push([{ text: label(lang, 'back'), callback_data: 'm:menu' }]);
    return { inline_keyboard: rows };
  }

  function confirmKeyboard(lang = 'en') {
    return {
      inline_keyboard: [
        [
          { text: label(lang, 'send'), callback_data: 'b:go' },
          { text: label(lang, 'cancel'), callback_data: 'b:no' },
        ],
      ],
    };
  }

  /* ----------------------------- sending ------------------------------ */

  function sendMessage(chatId, text, extra = {}) {
    return callSafe('sendMessage', {
      chat_id: chatId,
      text: String(text).slice(0, 4096),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...extra,
    });
  }

  function sendPhoto(chatId, photo, caption, extra = {}) {
    const payload = {
      chat_id: chatId,
      photo,
      parse_mode: 'HTML',
      disable_notification: false,
      ...extra,
    };
    if (caption) payload.caption = String(caption).slice(0, 1024);
    return call('sendPhoto', payload);
  }

  async function sendPhotoBytes(chatId, buffer, mime, caption, extra = {}) {
    const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
    // A FormData body can only be sent once, so build a fresh one per attempt.
    const form = (markup) => {
      const body = new FormData();
      body.append('chat_id', String(chatId));
      if (caption) {
        body.append('caption', String(caption).slice(0, 1024));
        body.append('parse_mode', 'HTML');
      }
      if (markup) body.append('reply_markup', JSON.stringify(markup));
      body.append('photo', new Blob([buffer], { type: mime || 'image/jpeg' }), `photo.${ext}`);
      return body;
    };
    const markup = extra.reply_markup;
    try {
      return await callForm('sendPhoto', form(markup));
    } catch (err) {
      if (!markup || !isButtonError(err)) throw err;
      console.warn(
        `[telegram] sendPhoto: web_app buttons were refused (${err.message}). ` +
          'Link the Mini App in BotFather (/setmenubutton) — sending plain links for now.'
      );
      return callForm('sendPhoto', form(downgradeMarkup(markup)));
    }
  }

  /**
   * Shows a screen from a button tap. The /start welcome is a photo message, and
   * a photo has no text to edit, so the old photo is removed and the screen is
   * sent as a fresh message with its own buttons.
   */
  async function swapScreen(chatId, message, view) {
    const messageId = message && message.message_id;
    const notText = message && (message.photo || message.video || message.document) && messageId;
    if (notText) {
      try {
        await call('deleteMessage', { chat_id: chatId, message_id: messageId });
      } catch {
        /* message too old to delete */
      }
      return sendMessage(chatId, view.text, { reply_markup: view.reply_markup });
    }
    if (!messageId) return sendMessage(chatId, view.text, { reply_markup: view.reply_markup });
    try {
      return await editMessage(chatId, messageId, view.text, view.reply_markup);
    } catch (err) {
      // The message was deleted, or is too old to edit: send a fresh screen so
      // the tap always does something instead of silently doing nothing.
      console.warn('[telegram] could not edit the screen, sending a new one:', err.message);
      return sendMessage(chatId, view.text, { reply_markup: view.reply_markup });
    }
  }

  async function editMessage(chatId, messageId, text, replyMarkup) {
    try {
      await callSafe('editMessageText', {
        chat_id: chatId,
        message_id: messageId,
        text: String(text).slice(0, 4096),
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        reply_markup: replyMarkup,
      });
    } catch (err) {
      if (/message is not modified/i.test(err.message)) return;
      throw err;
    }
  }

  /** public/welcome.jpg, read once and reused for every /start. */
  let welcomeBytes;
  function welcomePhoto() {
    if (welcomeBytes !== undefined) return welcomeBytes;
    try {
      welcomeBytes = fs.readFileSync(path.join(__dirname, '..', 'public', 'welcome.jpg'));
    } catch (err) {
      console.warn('[telegram] public/welcome.jpg not found:', err.message);
      welcomeBytes = null;
    }
    return welcomeBytes;
  }

  /** /start: the welcome photo with the menu buttons attached underneath. */
  async function sendWelcome(chatId, lang) {
    const view = await menuScreen(null, lang);
    const photo = welcomePhoto();
    if (photo) {
      try {
        return await sendPhotoBytes(chatId, photo, 'image/jpeg', view.text, {
          reply_markup: view.reply_markup,
        });
      } catch (err) {
        console.warn('[telegram] welcome photo failed, sending text instead:', err.message);
      }
    }
    return sendMessage(chatId, view.text, { reply_markup: view.reply_markup });
  }

  /* ------------------------------ players ----------------------------- */

  /** Opens (or finds) the player account. `created` is true only for a new player. */
  async function ensureUser(from) {
    if (!from || !from.id) return { user: null, created: false };
    try {
      const existing = await db.getUserByTelegramId(String(from.id));
      if (existing) return { user: existing, created: false };
      const cfg = await db.getConfig();
      const user = await db.upsertTelegramUser({
        telegramId: String(from.id),
        username: displayName(from),
        photoUrl: String(from.photo_url || ''),
        startingBalance: cfg.startingBalance,
      });
      return { user, created: !!user };
    } catch (err) {
      console.error('[telegram] could not open the player account:', err.message);
      return { user: null, created: false };
    }
  }

  /** English by default; a player switches to Amharic from the menu button. */
  async function resolveLang(user) {
    return user && user.lang === 'am' ? 'am' : 'en';
  }

  async function botUsername() {
    if (me.user && me.user.username) return me.user.username;
    try {
      me.user = await call('getMe');
      me.at = Date.now();
      return me.user.username || '';
    } catch {
      return '';
    }
  }

  async function referralLink(user) {
    const name = await botUsername();
    if (!name || !user) return '';
    return `https://t.me/${name}?start=${refCode(user.id)}`;
  }

  /* ----------------------------- screens ------------------------------ */

  async function menuScreen(user, lang) {
    const text = t(lang, 'welcome');
    return { text, reply_markup: menuKeyboard(lang) };
  }

  async function depositScreen(lang) {
    let number = '';
    try {
      const cfg = await db.getConfig();
      number = digits(cfg.telebirrNumber);
    } catch {
      /* config missing */
    }
    const text = number ? t(lang, 'deposit', esc(number)) : t(lang, 'depositNoNumber');
    return { text, reply_markup: screenKeyboard(lang) };
  }

  async function withdrawScreen(lang) {
    return { text: t(lang, 'withdraw'), reply_markup: screenKeyboard(lang) };
  }

  async function referralScreen(user, lang) {
    const link = await referralLink(user);
    const stats = user ? await db.referralStats(user.id) : { friends: 0, earned: 0 };
    const text = t(
      lang,
      'referral',
      link ? esc(link) : '—',
      String(stats.friends || 0),
      String(Math.round(stats.earned || 0)),
      String(referralBonus())
    );
    return { text, reply_markup: referralKeyboard(link, lang) };
  }

  async function contactScreen(lang) {
    const who = contactHandle();
    const text = who ? t(lang, 'contact', esc(who)) : t(lang, 'contactFallback');
    return { text, reply_markup: screenKeyboard(lang) };
  }

  async function screen(user, lang, name) {
    if (name === 'deposit') return depositScreen(lang);
    if (name === 'withdraw') return withdrawScreen(lang);
    if (name === 'referral') return referralScreen(user, lang);
    if (name === 'contact') return contactScreen(lang);
    return menuScreen(user, lang);
  }

  /* --------------------------- broadcasting --------------------------- */

  function jobView(job) {
    return {
      id: job.id,
      total: job.total,
      sent: job.sent,
      failed: job.failed,
      done: job.sent + job.failed,
      running: job.running,
      error: job.error || '',
      lastError: job.lastError || '',
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
    };
  }

  /** One delivery, retried as plain text if the admin's markup was not valid HTML. */
  async function deliver(chatId, post, text) {
    try {
      if (post.photoFileId) return await sendPhoto(chatId, post.photoFileId, text);
      if (post.photo) return await sendPhotoBytes(chatId, post.photo, post.photoMime, text);
      return await sendMessage(chatId, text);
    } catch (err) {
      if (!/can't parse entities|unsupported start tag|unclosed|can't find end tag/i.test(err.message)) throw err;
      const safe = esc(text);
      if (post.photoFileId) return sendPhoto(chatId, post.photoFileId, safe);
      if (post.photo) return sendPhotoBytes(chatId, post.photo, post.photoMime, safe);
      return sendMessage(chatId, safe);
    }
  }

  async function runJob(job, post, targets) {
    let streak = 0;
    for (const target of targets) {
      const text = target.lang === 'am' && post.textAm ? post.textAm : post.textEn;
      try {
        await deliver(target.telegramId, post, text);
        job.sent += 1;
        streak = 0;
      } catch (err) {
        job.failed += 1;
        job.lastError = err.message;
        streak += 1;
        // A blocked bot / wrong token fails for everyone: stop instead of hammering.
        if (streak >= 12 && job.sent === 0) {
          job.error = err.message;
          break;
        }
      }
      await sleep(SEND_GAP_MS);
    }
    job.running = false;
    job.finishedAt = Date.now();
  }

  /** Reports the result of a running broadcast back to the admin's chat. */
  function announceJob(chatId, lang, job) {
    const timer = setInterval(async () => {
      if (job.running) return;
      clearInterval(timer);
      await sendMessage(chatId, t(lang, 'broadcastDone', job.sent, job.failed)).catch(() => {});
    }, 1200);
    if (timer.unref) timer.unref();
  }

  async function startBroadcast(post) {
    let targets = [];
    try {
      targets = await db.listBroadcastTargets();
    } catch (err) {
      console.error('[telegram] could not list players:', err.message);
    }
    const job = {
      id: `j${++jobSeq}`,
      total: targets.length,
      sent: 0,
      failed: 0,
      running: false,
      error: '',
      lastError: '',
      startedAt: Date.now(),
      finishedAt: null,
    };
    jobs.set(job.id, job);
    // Keep only the last handful around for the panel.
    for (const key of [...jobs.keys()].slice(0, Math.max(0, jobs.size - 5))) jobs.delete(key);

    if (!botToken()) {
      job.error = 'TELEGRAM_BOT_TOKEN is not set';
      job.finishedAt = Date.now();
      return job;
    }
    if (!targets.length) {
      job.finishedAt = Date.now();
      return job;
    }
    job.running = true;
    runJob(job, post, targets).catch((err) => {
      job.running = false;
      job.error = err.message;
      job.finishedAt = Date.now();
    });
    return job;
  }

  function getJob(id) {
    return jobs.get(String(id)) || null;
  }

  /* ------------------------------ updates ----------------------------- */

  const nn = (value) => /^\d+$/.test(String(value || ''));

  async function onStart(message, user, lang, args, created) {
    const chatId = message.chat.id;
    // Repairs a menu button that points somewhere else (an old build, BotFather).
    ensureMenuButton(chatId).catch(() => {});
    const code = parseRefCode(args);

    // Referral & earn: a bonus per NEW player, never on an existing account,
    // never for yourself, and only once per invited player.
    if (code && user && created) {
      const attached = await db.attachReferrer(user.id, code);
      if (attached) {
        const bonus = referralBonus();
        const record = bonus > 0
          ? await db.createReferral({
              referrerId: code,
              friendId: user.id,
              friendName: user.username,
              amount: bonus,
            })
          : null;
        const paid = record ? await db.creditReferral(code, bonus) : null;
        if (record && paid) {
          await db.settleReferral(record.id);
          console.log(`[telegram] referral paid: ${bonus} ETB to ${code} for ${user.username}`);
          if (nn(paid.telegramId) && paid.telegramId !== String(message.from.id)) {
            await sendMessage(
              paid.telegramId,
              `🎉 <b>${esc(user.username)}</b> joined with your link — <b>+${bonus} ETB</b> added to your wallet.\n` +
                `በሊንክዎ ተቀላቅለዋል — <b>+${bonus} ብር</b> ቦርሳዎ ገብቷል።`
            ).catch(() => {});
          }
        }
      }
    }

    await sendWelcome(chatId, lang);
  }

  async function forwardToAdmins(message) {
    const admins = adminIds();
    if (!admins.length) return false;
    let delivered = false;
    for (const adminId of admins) {
      try {
        await call('copyMessage', {
          chat_id: adminId,
          from_chat_id: message.chat.id,
          message_id: message.message_id,
        });
        delivered = true;
      } catch {
        try {
          const label = message.from && message.from.username ? `@${message.from.username}` : String(message.from?.id || '');
          await sendMessage(
            adminId,
            `📨 <b>${esc(displayName(message.from || {}))}</b> (${esc(label)})\n\n${esc(
              message.text || message.caption || '(photo)'
            )}`
          );
          delivered = true;
        } catch {
          /* admin never started the bot */
        }
      }
    }
    return delivered;
  }

  async function onMessage(message) {
    const from = message.from || {};
    const chat = message.chat || {};
    const text = String(message.text || message.caption || '').trim();
    const command = parseCommand(text);
    const privateChat = chat.type === 'private';

    if (!privateChat) {
      // Group chats: only /start gets an answer, and it points at the private chat.
      if (command && command.name === 'start') {
        const name = await botUsername();
        if (name) await sendMessage(chat.id, `👉 Open the game in a private chat: https://t.me/${name}`);
      }
      return;
    }

    const { user, created } = await ensureUser(from);
    const lang = await resolveLang(user, from);

    if (user && !user.lang) await db.setUserLang(user.id, lang);

    /* --------------------- admin broadcast composer -------------------- */
    if (isAdmin(chat.id)) {
      if (command && BROADCAST_COMMANDS.includes(command.name)) {
        const needsPhoto = command.name !== 'broadcast' && command.name !== 'broadcast_text';
        const photoFileId = largestPhoto(message);
        const body = String(command.args || '').trim().slice(0, MAX_TEXT);

        // Bare /broadcast: no post yet — ask for it and keep the two-step flow.
        if (!body && !photoFileId) {
          awaitingPost.set(chat.id, Date.now() + PENDING_TTL_MS);
          pendingPost.delete(chat.id);
          await sendMessage(chat.id, t(lang, 'broadcastAsk'), {
            reply_markup: { force_reply: true, selective: true },
          });
          return;
        }
        if (needsPhoto && !photoFileId) {
          await sendMessage(chat.id, t(lang, 'broadcastNeedPhoto'));
          return;
        }

        let count = 0;
        try {
          count = (await db.listBroadcastTargets()).length;
        } catch {
          /* no targets */
        }
        if (!count) {
          await sendMessage(chat.id, t(lang, 'broadcastNone'));
          return;
        }

        // The post is already here: send it to everyone straight away.
        const job = await startBroadcast({
          textEn: body,
          textAm: '',
          photoFileId,
          photo: null,
          photoMime: '',
        });
        if (job.error) {
          await sendMessage(chat.id, `⚠️ ${esc(job.error)}`);
          return;
        }
        await sendMessage(chat.id, t(lang, 'broadcastSending', job.total));
        announceJob(chat.id, lang, job);
        return;
      }
      const awaiting = awaitingPost.get(chat.id);
      if (awaiting && Date.now() < awaiting) {
        awaitingPost.delete(chat.id);
        const photoFileId = largestPhoto(message);
        if (!photoFileId && !text) {
          await sendMessage(chat.id, t(lang, 'broadcastEmpty'));
          return;
        }
        pendingPost.set(chat.id, {
          textEn: text.slice(0, MAX_TEXT),
          photoFileId,
          at: Date.now(),
        });
        let count = 0;
        try {
          count = (await db.listBroadcastTargets()).length;
        } catch {
          /* ignore */
        }
        if (!count) {
          pendingPost.delete(chat.id);
          await sendMessage(chat.id, t(lang, 'broadcastNone'));
          return;
        }
        await sendMessage(chat.id, t(lang, 'broadcastPreview', count, !!photoFileId, esc(text || '📷')), {
          reply_markup: confirmKeyboard(lang),
        });
        return;
      }
      if (command && command.name === 'status') {
        let count = 0;
        try {
          count = (await db.listBroadcastTargets()).length;
        } catch {
          /* ignore */
        }
        const name = (await botUsername()) || '—';
        await sendMessage(chat.id, t(lang, 'status', esc(name), count));
        return;
      }
    }

    /* ---------------------------- commands ---------------------------- */
    if (command) {
      switch (command.name) {
        case 'start':
          return onStart(message, user, lang, command.args, created);
        case 'menu':
        case 'help': {
          const view = await menuScreen(user, lang);
          return sendMessage(chat.id, view.text, { reply_markup: view.reply_markup });
        }
        case 'play': {
          const view = await menuScreen(user, lang);
          return sendMessage(chat.id, t(lang, 'playInside'), { reply_markup: view.reply_markup });
        }
        case 'deposit':
        case 'withdraw':
        case 'referral':
        case 'contact': {
          const view = await screen(user, lang, command.name);
          return sendMessage(chat.id, view.text, { reply_markup: view.reply_markup });
        }
        case 'language': {
          const next = lang === 'am' ? 'en' : 'am';
          if (user) await db.setUserLang(user.id, next);
          const view = await menuScreen(user, next);
          return sendMessage(chat.id, t(next, 'langSet') + '\n\n' + view.text, {
            reply_markup: view.reply_markup,
          });
        }
        case 'broadcast':
        case 'status':
          return sendMessage(chat.id, t(lang, 'adminOnly'));
        default:
          return sendMessage(chat.id, t(lang, 'notUnderstood'), {
            reply_markup: menuKeyboard(lang),
          });
      }
    }

    /* ------------------- plain message → the admin -------------------- */
    const delivered = await forwardToAdmins(message);
    if (delivered) {
      await sendMessage(chat.id, t(lang, 'sentToAdmin'), { reply_markup: menuKeyboard(lang) });
    } else {
      await sendMessage(chat.id, t(lang, 'notUnderstood'), { reply_markup: menuKeyboard(lang) });
    }
  }

  async function onCallback(query) {
    // Answer Telegram first, before any database work. A tap that waits on
    // sign-in or referral stats spins in the client and can expire, which is
    // what made the menu buttons feel dead and need a second tap.
    await call('answerCallbackQuery', { callback_query_id: query.id }).catch(() => {});
    try {
      await runCallback(query);
    } catch (err) {
      console.error('[telegram] callback failed:', err.message);
      // Never leave a dead button: put the menu back so the player can carry on.
      const chatId =
        (query.message && query.message.chat && query.message.chat.id) || (query.from && query.from.id);
      try {
        const view = await menuScreen(null, 'en');
        await sendMessage(chatId, t('en', 'notUnderstood'), { reply_markup: view.reply_markup });
      } catch {
        /* the chat is gone */
      }
    }
  }

  async function runCallback(query) {
    const data = String(query.data || '');
    const message = query.message || {};
    const chatId = message.chat ? message.chat.id : query.from && query.from.id;
    const messageId = message.message_id;
    const from = query.from || {};
    const { user } = await ensureUser(from);
    const lang = await resolveLang(user, from);

    if (data === 'b:go' || data === 'b:no') {
      if (!isAdmin(chatId)) return;
      const post = pendingPost.get(chatId);
      pendingPost.delete(chatId);
      if (data === 'b:no') {
        return sendMessage(chatId, t(lang, 'broadcastCancelled'));
      }
      if (!post) return sendMessage(chatId, t(lang, 'broadcastEmpty'));
      const job = await startBroadcast({
        textEn: post.textEn,
        textAm: '',
        photoFileId: post.photoFileId,
        photo: null,
        photoMime: '',
      });
      if (!job.total) return sendMessage(chatId, t(lang, 'broadcastNone'));
      if (job.error) return sendMessage(chatId, `⚠️ ${esc(job.error)}`);
      await sendMessage(chatId, t(lang, 'broadcastSending', job.total));
      announceJob(chatId, lang, job);
      return;
    }

    if (data === 'm:menu') {
      const view = await menuScreen(user, lang);
      return swapScreen(chatId, message, view);
    }

    if (data === 'm:lang') {
      const next = lang === 'am' ? 'en' : 'am';
      if (user) await db.setUserLang(user.id, next);
      const view = await menuScreen(user, next);
      return swapScreen(chatId, message, view);
    }

    if (data === 'm:play') {
      return sendMessage(chatId, t(lang, 'playInside'), { reply_markup: menuKeyboard(lang) });
    }

    const names = { 'm:dep': 'deposit', 'm:wd': 'withdraw', 'm:ref': 'referral', 'm:contact': 'contact' };
    if (names[data]) {
      const view = await screen(user, lang, names[data]);
      return swapScreen(chatId, message, view);
    }
  }

  async function handleUpdate(update) {
    if (!update || typeof update !== 'object') return;
    // Any tap or message repairs that chat's own menu button, so a player who
    // joined through an older build gets a working button without /start.
    const query = update.callback_query || null;
    const message = update.message || (query && query.message) || null;
    const chat = (message && message.chat) || (query && query.from) || null;
    if (chat && chat.id && (!chat.type || chat.type === 'private')) {
      repairMenuButton(chat.id);
    }
    try {
      if (update.callback_query) return await onCallback(update.callback_query);
      if (update.message) return await onMessage(update.message);
    } catch (err) {
      console.error('[telegram] update failed:', err.message);
    }
  }

  /* ------------------------------- status ----------------------------- */

  async function status(refresh = false) {
    const enabled = !!botToken();
    let targets = [];
    try {
      targets = await db.listBroadcastTargets();
    } catch {
      targets = [];
    }
    const langs = { en: 0, am: 0 };
    for (const target of targets) langs[target.lang === 'am' ? 'am' : 'en'] += 1;

    if (enabled && (refresh || !me.user || Date.now() - me.at > 10 * 60 * 1000)) {
      try {
        me.user = await call('getMe');
        me.at = Date.now();
      } catch (err) {
        me.user = null;
        console.warn('[telegram] getMe failed:', err.message);
      }
    }

    if (enabled && (refresh || !webhookInfo.info || Date.now() - webhookInfo.at > 60000)) {
      try {
        webhookInfo.info = await call('getWebhookInfo');
      } catch {
        webhookInfo.info = null;
      }
      webhookInfo.at = Date.now();
    }

    if (enabled && (refresh || !menuBtn.value || Date.now() - menuBtn.at > 60000)) {
      try {
        menuBtn.value = await call('getChatMenuButton', {});
      } catch {
        menuBtn.value = null;
      }
      menuBtn.at = Date.now();
    }

    const button = menuBtn.value || {};
    const info = webhookInfo.info || {};
    return {
      enabled,
      source: runtimeBot.token ? 'panel' : enabled ? 'env' : '',
      hasMainWebApp: !!(me.user && me.user.has_main_web_app),
      menuButton: {
        type: button.type || '',
        text: button.text || '',
        url: (button.web_app && button.web_app.url) || '',
        matches: !!(button.web_app && String(button.web_app.url || '').replace(/\/+$/, '') === playUrl()),
      },
      botUsername: (me.user && me.user.username) || '',
      botName: (me.user && me.user.first_name) || '',
      targets: targets.length,
      langs,
      publicUrl: publicUrl(),
      webhook: {
        url: info.url || '',
        pending: Number(info.pending_update_count) || 0,
        lastError: info.last_error_message || '',
        lastErrorAt: info.last_error_date || 0,
      },
      admins: adminIds().length,
      contact: contactHandle(),
      referralBonus: referralBonus(),
      playUrl: playUrl(),
    };
  }

  /* -------------------------------- boot ------------------------------ */

  /**
   * Points the chat's menu button (next to the message box) at the Mini App.
   * BotFather or an older build may have left a different address there, so the
   * current one is read first and only replaced when it is not this Mini App.
   * `chatId` sets it for one player; omit it to set the default for everyone.
   */
  async function ensureMenuButton(chatId, force) {
    const url = playUrl();
    if (!url.startsWith('https://')) return null;
    const scope = chatId ? { chat_id: chatId } : {};
    const wanted = { type: 'web_app', text: 'PLAY', web_app: { url } };
    // Telegram stores the address with a trailing slash, so compare without one.
    const same = (value) => String(value || '').replace(/\/+$/, '') === url;
    const where = chatId ? ` for ${chatId}` : '';
    try {
      const current = await call('getChatMenuButton', scope);
      if (!force && current && current.type === 'web_app' && current.web_app && same(current.web_app.url)) {
        return current;
      }
      await call('setChatMenuButton', { ...scope, menu_button: wanted });
      console.log(`[telegram] menu button${where} now opens ${url}`);
      return wanted;
    } catch (err) {
      console.warn(
        `[telegram] could not set the menu button${where}: ${err.message}` +
          ' — the Mini App must be linked in BotFather (/newapp or /setmenubutton).'
      );
      // A refused web_app button must not leave the chat with a button that
      // opens nothing: fall back to the plain command list, where /play still
      // sends the PLAY button. A network / server error is left alone (the next
      // check retries), so a blip cannot wipe a button that still works.
      if (err.status !== 400 && !/BUTTON_|web_app|WEB_APP|unsupported/i.test(err.message)) {
        return null;
      }
      try {
        // `default` is a no-op for Telegram (botMenuButtonDefault keeps the
        // stored button), so a refused Mini App button has to be replaced with
        // the command list explicitly — otherwise the chat keeps a button that
        // opens nothing and the repair looks successful every time.
        await call('setChatMenuButton', { ...scope, menu_button: { type: 'commands' } });
        console.warn(`[telegram] menu button${where} fell back to the command list.`);
        return { type: 'commands', fallback: true };
      } catch {
        return null;
      }
    }
  }

  /**
   * Repairs a menu button at most once every ten minutes. The boot-time set
   * can be lost when the host comes up before its network is ready, and a
   * player may already carry a button left by an older build — without this
   * the button next to the message box would keep doing nothing.
   */
  function repairMenuButton(chatId) {
    const key = chatId ? String(chatId) : '';
    if (Date.now() - (menuChecked.get(key) || 0) < MENU_RECHECK_MS) return;
    menuChecked.set(key, Date.now());
    const retrySoon = () => menuChecked.set(key, Date.now() - MENU_RECHECK_MS + MENU_RETRY_MS);
    ensureMenuButton(chatId ? key : undefined)
      .then((res) => {
        // Only a stored Mini App button earns the full wait; a refused one (now
        // on the command list) is retried in a minute, so fixing BotFather is
        // picked up without waiting for the half-hourly forced set.
        if (!res || res.fallback) retrySoon();
      })
      .catch(retrySoon);
  }

  /**
   * Re-sets the default button even when Telegram reads it back as correct.
   * A stored button is invisible to the bot until someone taps it, and one
   * dropped on the Telegram side otherwise stayed dead until a restart.
   */
  function assertMenuButton() {
    if (Date.now() - menuForcedAt < MENU_FORCE_MS) return;
    menuForcedAt = Date.now();
    ensureMenuButton(undefined, true).catch(() => {});
  }

  /** Points Telegram at this deployment's webhook. True when it took. */
  async function registerWebhook() {
    const url = publicUrl();
    if (!url.startsWith('https://')) return false;
    try {
      await call('setWebhook', {
        url: `${url}/api/telegram/webhook`,
        secret_token: webhookSecret(),
        allowed_updates: ['message', 'callback_query'],
        drop_pending_updates: false,
      });
      console.log(`[telegram] webhook registered at ${url}/api/telegram/webhook`);
      return true;
    } catch (err) {
      console.error('[telegram] setWebhook failed:', err.message);
      return false;
    }
  }

  /**
   * Telegram stops delivering to a webhook that keeps failing (a deploy, a bad
   * host) and then no button answers until someone restarts the server. Every
   * few minutes the registration is checked and repaired, so the menu keeps
   * working on its own.
   */
  function startWatchdog() {
    if (watchdog) return watchdog;
    watchdog = setInterval(async () => {
      if (!botToken()) return;
      // The button next to the message box is repaired here too: a host that
      // starts before its network is ready can lose the boot-time set, and the
      // default button is what every new player sees before their first message.
      repairMenuButton();
      assertMenuButton();
      if (!publicUrl().startsWith('https://')) {
        // No public address: polling is the only way this bot can answer.
        startPolling();
        return;
      }
      try {
        const info = await call('getWebhookInfo');
        webhookInfo.info = info;
        webhookInfo.at = Date.now();
        const wanted = `${publicUrl()}/api/telegram/webhook`;
        const current = String(info.url || '').replace(/\/+$/, '');
        const stuck = Number(info.pending_update_count) > 20 && !!info.last_error_message;
        if (current !== wanted || stuck) {
          console.warn(`[telegram] webhook drifted (${current || 'none'}) — registering it again.`);
          await registerWebhook();
        }
      } catch (err) {
        console.warn('[telegram] webhook check failed:', err.message);
        await registerWebhook();
      }
    }, 5 * 60 * 1000);
    if (watchdog.unref) watchdog.unref();
    return watchdog;
  }

  async function start() {
    const token = botToken();
    if (!token) {
      console.warn('[telegram] no bot token is set — the bot menu is off.');
      return false;
    }
    try {
      me.user = await call('getMe');
      me.at = Date.now();
      console.log(`[telegram] bot @${me.user.username} is ready.`);
      if (!me.user.has_main_web_app) {
        console.warn(
          '[telegram] no Mini App is linked in BotFather (/setmenubutton or /newapp): ' +
            'PLAY may be sent as a plain link, which opens outside Telegram. Linking ' +
            'it makes PLAY open the game as a Mini App.'
        );
      }
    } catch (err) {
      console.error('[telegram] could not reach Telegram:', err.message);
      return false;
    }
    try {
      await call('setMyCommands', { commands: COMMANDS });
    } catch (err) {
      console.warn('[telegram] setMyCommands failed:', err.message);
    }

    // The button next to the message box opens the Mini App too. Forced at
    // boot: a button left by an older build or by BotFather is replaced even
    // when Telegram happens to read back the same address.
    await ensureMenuButton(undefined, true);
    menuForcedAt = Date.now();

    const url = publicUrl();
    if (!url.startsWith('https://')) {
      // No public address yet: pull updates ourselves so the menu still answers
      // while this process runs. A deployed app sets PUBLIC_URL and uses a webhook.
      console.warn('[telegram] PUBLIC_URL is not set — using long polling (the bot answers only while this server runs).');
      startPolling();
      startWatchdog();
      return;
    }
    if (await registerWebhook()) {
      // A webhook and a poller must never run together: Telegram would split
      // the updates between them and taps would answer at random.
      polling = false;
    } else {
      // Telegram would not take the webhook: poll instead so the menu still
      // answers, and let the watchdog keep trying to register it.
      console.warn('[telegram] falling back to long polling until the webhook works.');
      startPolling();
    }
    startWatchdog();
    return true;
  }

  /** Long-polling fallback used when there is no public https webhook URL. */
  async function startPolling() {
    if (polling || !botToken()) return;
    polling = true;
    try {
      await call('deleteWebhook', { drop_pending_updates: false });
    } catch {
      /* nothing registered */
    }
    console.log('[telegram] polling for updates.');
    let offset = 0;
    while (polling) {
      try {
        const updates = await call('getUpdates', {
          offset,
          timeout: 30,
          allowed_updates: ['message', 'callback_query'],
        });
        const batch = Array.isArray(updates) ? updates : [];
        for (const update of batch) {
          offset = Math.max(offset, Number(update.update_id) + 1);
          await handleUpdate(update);
        }
        // An empty batch normally means the long poll timed out; if a proxy
        // answers instantly, this keeps the loop from spinning on the CPU.
        if (!batch.length) await sleep(250);
      } catch (err) {
        if (!polling) break;
        if (/409|terminated by other getUpdates/i.test(err.message)) {
          console.warn(
            '[telegram] another instance is already polling this bot (409). ' +
              'Stop the duplicate poller — with two, each one gets only some taps.'
          );
        } else {
          console.warn('[telegram] polling failed:', err.message);
        }
        await sleep(4000);
      }
    }
  }

  function stop() {
    polling = false;
    if (watchdog) {
      clearInterval(watchdog);
      watchdog = null;
    }
  }

  return {
    start,
    stop,
    startPolling,
    applyBotSettings,
    ensureMenuButton: () => ensureMenuButton(undefined, true),
    enabled: () => !!botToken(),
    // The token in use right now (environment or the admin panel credential).
    botToken: () => botToken(),
    // True when a public https address makes Telegram drive this bot by webhook.
    webhookMode: () => publicUrl().startsWith('https://'),
    status,
    handleUpdate,
    webhookSecret,
    startBroadcast,
    getJob,
    jobView,
    sendMessage,
    referralBonus,
    refCode,
  };
}

module.exports = {
  createTelegram,
  applyBotSettings,
  referralBonus,
  playUrl,
  refCode,
  parseRefCode,
  COMMANDS,
  LABEL,
};
