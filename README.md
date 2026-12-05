# 💣 Time Bomb Games

A games menu with six wallet games:

- **Time Bomb** (`/game`) — a game of chicken. The fuse starts at 30s; every fixed-fee push
  grows the pot and resets the fuse. When it hits 00:00 nobody can push anymore and the
  last depositor takes **90%** of the pot — the house keeps **10%**.
- **Crash** (`/crash`) — a shared rocket. Bets open for a few seconds, then the multiplier
  climbs; cash out before it flies away and keep `bet × multiplier`. The crash point is
  provably fair (commit hash before, seed after) and the house edge is configurable.
- **Keno** (`/keno`) — an 80-number ticket with 20 drawn, run in shared 60-second rounds:
  **30 s to place a ticket**, then a **30 s draw** in the ball blower, one ball every
  1.5 s. Four bet modes: **Straight** (pay per hit), **Hit All** (2–7 picks, pay only if
  every pick is drawn), **Against** (8–10 picks, pay only if none is drawn) and **Halves**
  (Top / Even / Bottom, no picks). Every paytable returns 80% of stakes (20% house edge). The round's
  seed is committed (SHA-256) while betting and stored with each settled ticket, so any
  result can be replayed.
- **Mines** (`/mines`) — a 5×5 field hiding **1–24 bombs**, set by the admin (the player
  cannot change the count). Stake once, then open tiles one
  at a time: every diamond raises the multiplier, a bomb ends the round. Cash out after
  any safe tile, and clearing the whole field pays the top of the table automatically.
  The ladder starts at 1.06x, 1.10x, 1.20x and 1.30x for the first four safe tiles, then
  every further tile multiplies the payout by 1.33x (floored to two decimals), capped by
  the admin's max-multiplier setting (1000x by default).
  Each round commits its seed before the first tile and reveals it at the end, one round
  per player at a time, restored on refresh and refunded if the server restarts.
- **Plinko** (`/plinko`) — one ball, **12 rows of pegs**, **13 buckets**, three risk
  levels (low 5.6x edge / medium 21x / high 60x). No shared round: every drop is its own
  bet, so the game is alive with a single player. Each drop's path is derived from its
  own seed, published with the result; the paytables return 88.9–91.6% of stakes, and
  the house-edge switch steers 70% of drops into the centre buckets and caps the rest
  at 3x.
- **Chicken Road** (`/chicken`) — cross a road of traffic one lane at a time. Survive a
  lane and the multiplier climbs (1.06x, 1.20x, 1.37x … 128.14x across **20 lanes** at
  the default 4% edge); a car ends the run with nothing. Cash out whenever you like, and
  clearing the whole road pays the top of the ladder. Each run commits its seed before
  the first step and reveals it when the run ends.

- **Player apps** (`/`, `/game`, `/crash`, `/keno`, `/mines`, `/plinko`, `/chicken`): mobile-first Telegram Mini Apps. No sign-up or password — the player's Telegram name is the account. Live countdown ring, pot, last depositor, live push feed, animated crash chart, auto cash-out, wallet, leaderboard, round history.
- **Admin panel** (`/admin`): a menu on the left (Overview / Time Bomb / Crash / Keno / Mines / Plinko / Chicken Road / Deposits / Players / Bomb rounds). The Overview lists every game with its live state, a pause switch, Manage and Play. Inside a game: pause/resume, force-settle, cancel & refund, manual round start, live settings (fee, fuse, house cut) or **Crash settings (min/max bet, betting window, house edge, pause, crash now)**; plus deposit requests, **deposit / withdraw player wallets**, bans, round history and house earnings.
- **English / አማርኛ** toggle on every page; the choice is remembered per device.
- **Realtime** over Socket.IO; timers and money are settled by the server only.
- **Storage** MongoDB Atlas via `MONGODB_URI` — wallets, rounds, payments, referrals and every game's history.

## Project layout

```
time-bomb/
  server.js               # app boot, sockets, static mounts
  src/
    engine.js             # authoritative fuse + settlement
    crash.js              # authoritative crash rounds, provably-fair points
    keno.js               # authoritative keno draws, bet modes, paytables, seeds
    mines.js              # authoritative mines rounds, layouts, payout table, seeds
    plinko.js             # authoritative plinko drops, paths, paytables, steering
    chicken.js            # authoritative chicken road runs, lane ladder, seeds
    db.js                 # MongoDB / memory storage
    auth.js               # Telegram initData verification, sessions, admin password
    telegram.js           # bot menu (bilingual), referrals, admin broadcast
    http.js               # async wrapper, rate limiting, JSON errors
    routes/
      game.js             # /api  — players
      crash.js            # /api/crash — crash bets and cash-outs
      keno.js             # /api/keno — number picks and draws
      mines.js            # /api/mines — stake, reveal and cash-out
      plinko.js           # /api/plinko — drops and the caller's history
      chicken.js          # /api/chicken — stake, step and cash-out
      admin.js            # /api/admin — admin panel
  public/
    menu/                 # games menu (root)
    game/                 # Time Bomb: index.html, app.js, style.css
    crash/                # Crash: index.html, app.js, style.css
    keno/                 # Keno: index.html, app.js, style.css
    mines/                # Mines: index.html, app.js, style.css
    plinko/               # Plinko: index.html, app.js, style.css (canvas board)
    chicken/              # Chicken Road: index.html, app.js, style.css (canvas road scene)
    admin/                # admin app:  index.html, admin.js, admin.css
    shared/i18n.js        # English + Amharic dictionary and toggle
```

The two apps share only the API and the `shared/` dictionary — no shared page or
stylesheet — so each can be changed or deployed separately.

## Languages

Every visible string goes through `public/shared/i18n.js` (`window.I18n.t(key)`),
with static markup marked by `data-i18n`, `data-i18n-ph` or `data-i18n-html`.
Both tables hold the same keys; add a key to **both** `en` and `am` when you
introduce new text. Server errors return a stable `code` (for example
`insufficient_funds`) which the clients translate too. Bump the `?v=` query on
the scripts in both `index.html` files when you change JS so cached phones pick
it up.

## Run locally

```bash
cd time-bomb
cp .env.example .env      # optional: fill MONGODB_URI / ADMIN_PASSWORD
npm install
npm start
```

Open http://127.0.0.1:3000 (games menu), http://127.0.0.1:3000/game (Time Bomb),
http://127.0.0.1:3000/crash (Crash), http://127.0.0.1:3000/keno (Keno),
http://127.0.0.1:3000/mines (Mines), http://127.0.0.1:3000/plinko (Plinko),
http://127.0.0.1:3000/chicken (Chicken Road) and http://127.0.0.1:3000/admin.
Without `ADMIN_PASSWORD` the server prints a temporary admin password in the console.
Data lives in MongoDB Atlas. Put the connection string in `MONGODB_URI`; on boot the
server logs `[db] connected to MongoDB (database: timebomb)`, and `/healthz` reports
`"db":"mongo"` with a `dbPing` round-trip so a dead cluster is visible. Atlas must
allow this machine's IP in **Network Access** (or `0.0.0.0/0`). With no `MONGODB_URI`
at all a local run uses an in-memory store and says so, but a hosted deploy
(`RENDER`, or `NODE_ENV=production`) refuses to start instead of losing wallets on a
restart. `MONGODB_DB` overrides the database name (default `timebomb`), which is how
the test suite runs against a scratch database.
Without `TELEGRAM_BOT_TOKEN` the game can still be opened in a normal browser for local
testing and gets a “Local Player” account per browser (`?name=Abebe` overrides the name).

## Telegram Mini App setup

The player page is meant to run inside Telegram. Telegram passes a signed `initData`
payload, the server verifies it with `TELEGRAM_BOT_TOKEN`, and the Telegram profile
name / id become the player account. There is nothing for the player to type.

1. In **@BotFather**: `/newbot` (or pick your bot) → copy the **API token** into
   `TELEGRAM_BOT_TOKEN`.
2. Deploy this app over **HTTPS** (Telegram refuses plain HTTP Mini Apps).
3. `/newapp` in @BotFather (or **Bot Settings → Menu Button**) and point the Web App URL
   at `https://your-domain/`.
4. Open the bot in Telegram and tap the menu button. Accounts are created automatically
   the first time each Telegram user opens the game.

Server-side safety: the HMAC hash and the `auth_date` (max 24h) are both checked, so a
forged `initData` is rejected. With a bot token configured, sign-in accepts Telegram
payloads only. Old username/password accounts from earlier versions are not linked to
a Telegram id and are effectively retired.

## Telegram bot — menu, referrals and broadcast

The same bot that signs players in also talks to them. With `TELEGRAM_BOT_TOKEN`
and `PUBLIC_URL` set, the server registers its webhook on boot
(`https://<your-domain>/api/telegram/webhook`, guarded by a secret header) and
publishes its commands with `setMyCommands`. Without `PUBLIC_URL` it falls back to
long polling, so a local `npm start` answers the bot too — but only while that
process runs, and only one process may poll the bot at a time.

`/start` sends `public/welcome.jpg` with the welcome text as its caption and the
menu keyboard underneath, in one message. The bot speaks **English by default**;
the 🌐 button (or `/language`) switches that player to Amharic and the choice is
stored on their player row, so every later message uses it. Button labels follow
the chosen language too.

| Button | What it does |
| ------ | ------------ |
| 🎮 PLAY | opens the Mini App at `PLAY_URL` (`https://zenaplay2.onrender.com`) inside Telegram |
| 💳 DEPOSIT | the Telebirr steps, with the number from the admin panel |
| 🏧 WITHDRAW | how cash-out works |
| 🎁 REFERRAL & EARN | personal invite link, friends joined, money earned |
| ☎️ CONTACT US | the admin's handle; any plain message is forwarded to `TELEGRAM_ADMIN_ID` |
| 🌐 አማርኛ / English | switches the menu language |

On boot the bot also points the chat's menu button (next to the message box) at the
same Mini App with `setChatMenuButton`, and repairs it for each player the first
time they use `/start` (a button set by hand in BotFather or by an older build is
replaced when it does not point at `PLAY_URL`), so PLAY and that button always
open the live game. If Telegram refuses the Mini App buttons because the app's
URL has not been linked to the bot yet, the menu is resent with plain links
instead of failing outright — link the URL in BotFather (`/setmenubutton`) to get
the real in-Telegram Mini App back. A stored button can also be dropped on the
Telegram side, so the default is re-set outright every half hour and at every
boot, a repair that failed is retried within a minute instead of after ten, and
if Telegram refuses the Mini App button the chat falls back to the plain command
list (`/play` still sends PLAY) rather than keeping a button that opens nothing.
`POST /api/admin/telegram/menu` re-points it immediately, without a restart.

Telegram shows a Mini App inside an iframe in its web clients (`web.telegram.org`),
so the server sends `Content-Security-Policy: frame-ancestors 'self'
https://telegram.org https://*.telegram.org` on every page and never
`X-Frame-Options` there — a `SAMEORIGIN` frame guard made the menu button open a
blank frame, which looks exactly like a dead button. The admin panel keeps the
strict `frame-ancestors 'self'` guard. If Telegram refuses the Mini App button
because the URL has not been linked in BotFather, the chat is moved to the plain
command list (`type: commands` — `default` is a no-op for Telegram) and the
Mini App button is retried within a minute, so linking the URL in BotFather
restores it without a restart.

Every few minutes the bot re-checks its webhook with `getWebhookInfo` and
re-registers it if Telegram dropped it or the address drifted (a redeploy can do
that), and if Telegram refuses the webhook on boot it long-polls instead of going
silent — so the menu keeps answering without a restart. A button tap is
acknowledged before any database work and replaced with a fresh message when the
old one is gone, so a slow or expired message never leaves a dead button.

If the host has no `TELEGRAM_BOT_TOKEN` (a Render deploy created without it, or an
environment that cannot be edited), the token can be pasted into the admin panel:
**Broadcast → Telegram bot → Bot token**. It is saved in the database, the bot is
restarted with it and registers its webhook from `PLAY_URL`, so START, the chat
menu button and the broadcast all work without touching the host's settings. The
token is never sent back to the panel; saving a new one replaces it, and the
`TELEGRAM_BOT_TOKEN` variable still wins when both exist.

`npm run bot` runs the bot **without** the web server or the game engines, in long
polling. Use it when a hosted deployment (Render) serves the site but has no bot
token in its environment: the menu answers from whichever machine runs the
command, and no second set of rounds starts. Updates that queued up while nothing
was polling are skipped on start, and only one process may poll the bot at a
time. For 24/7 operation set `TELEGRAM_BOT_TOKEN` and `PUBLIC_URL` on the host
and let the normal `npm start` register the webhook instead.

Screens opened from the welcome photo are posted as a new message (a
photo has no text to edit), and every button works from both the photo and the
text menu.

Every Telegram user who starts the bot becomes a player account — the same wallet
they play with in the Mini App — so a broadcast reaches everyone who ever opened
the bot.

**Referral & earn — 10 ETB per friend.** Every player gets a personal link
(`https://t.me/<bot>?start=ref_<id>`). When a **new** player opens the bot through
that link:

- the invite is recorded once (a second link, or the same person again, never pays),
- `REFERRAL_BONUS` — **10 ETB** by default — is credited to the inviter's wallet
  immediately, counted in their *Earned* total and their friend count,
- the inviter gets a Telegram message: “*Name* joined with your link — +10 ETB”.

Only brand-new accounts pay out (an existing player tapping a link is not a new
referral), self-referral is ignored, and a banned inviter is not credited. The admin
panel’s **Players** list shows `🤝 N invited · X ETB bonus` under each inviter.

## The admin panel's live dot

Every player page loads `/shared/live.js` and, once signed in, sends a small
`POST /api/presence` heartbeat every 15 seconds (plus one when the app comes back
to the foreground, and a `leave` when it closes). Together with any authenticated
request and an open socket, that keeps `src/presence.js` current; a player is
online while the last beat is under a minute old. The server pushes the new set to
every open admin panel the moment it changes (`presence.onChange`), so the green
dot and the `N online` counter move within a second instead of waiting for a
poll. Presence is in-memory only — it is a live indicator, not saved data.

**Broadcast — photo and text.** Admin → **Broadcast** in the panel, or straight
from Telegram in a single message (only accounts in `TELEGRAM_ADMIN_ID`):

```
/broadcast Free 100 ETB for the first 10 players tonight
/broadcast_photo_text Big win on Chicken Road     ← with the photo attached
```

The post goes out to every player immediately, and the bot replies with
“Sending to N players…” and then the delivered / failed count. A bare `/broadcast`
with no text still asks for the post and shows a preview with a
**SEND TO EVERYONE** button.

- Panel: pick a photo (JPG/PNG/WebP, under 4 MB), write the English message and,
  optionally, the Amharic one. Each player receives the language they chose in the
  bot, so a bilingual audience gets a bilingual post.
- The send runs in the background at about 22 messages a second; the panel shows
  delivered / failed counts. Players who blocked the bot count as failed, and the
  job stops early with the reason if the first dozen all fail.

## Topping up player wallets

Players have no payment gateway; the admin funds them. In `/admin` → **Players**, search
by name or Telegram ID (the ID is shown under each name), press **Deposit**, type the
amount and confirm. **Withdraw** takes money back out but never below zero.

## Crash — cash out before it flies away

One round for everybody: a betting window (`betSeconds`, default 7s), then the
multiplier climbs from 1.00x until the round crashes. A player may cash out at any
moment while the round is running and is paid `floor(bet × multiplier)`; auto cash-out
fires at the chosen multiplier. Bets are taken from the wallet when placed and refunded
if the player cancels during the betting window.

**Provably fair.** Before each round the server generates a random seed, publishes its
SHA-256 commit, and derives the crash point from `HMAC-SHA256(seed, roundNo)`. After the
crash it reveals the seed, so anyone can recompute the result. The clients show the
commit while betting and the seed after the crash (with a copy button).

**House edge.** `houseEdge` (default 20%) is applied directly in the crash distribution:
`P(crash ≥ m) = (1 − edge) / m`. Cashing out at any target therefore returns
`1 − edge` of the stake in expectation, and house profit per round is
`stakes − payouts`, shown in `/admin`.

**House edge mode.** Admin → Overview → *House edge mode* (the switch at the top of the
panel, above “Your games”) switches every game from the fair game to the 70%
house game (and back, live):

- rounds **without bets** play the normal curve, so the board still shows the big
  multipliers that bring players in (they stay provably fair);
- rounds **with bets** crash at 3x or below — 70% of them under 1.35x and below
  every armed auto cash-out — so the house takes about 70% of staked rounds;
- keno rounds with tickets draw mostly numbers nobody picked in 70% of rounds
  (*Against* picks are pulled in instead, *Halves* leans to the other half);
- plinko drops land in the three centre buckets 70% of the time, and the remaining
  steered drops never pay more than 3x;
- mines rounds with bets hit a bomb on the first tile in 70% of rounds, and the
  other rounds pay at most 3x;
- **Chicken Road** ends on the first lane in 70% of rounds, and the ladder of the
  rounds that stay open is capped at 3x (the discs and the cash-out button show
  the capped ladder, so a capped run never promises more than it pays).

A round whose result was picked for the house is not provably fair, so it does not
publish a seed; fair rounds, and every round with the switch off, still do.

With the switch **off** every game uses its published fair curves and paytables.

Admin controls: min/max bet, betting window, house edge, pause (refunds the open
betting window and stops new rounds), and **Crash now**, which ends the flying round
immediately — everybody still in loses. Rounds and their bets are stored (Mongo) for
history and accounting.

## Plinko — one ball, three risk levels

`/plinko` is an instant game: there is no shared round clock, so it is fully alive with
one player online. A drop costs the stake and sends a ball through **12 rows of pegs**
into one of **13 buckets**; that bucket's multiplier is paid on the stake.

| Risk | Edge bucket | Middle buckets | RTP |
| ---- | ----------- | -------------- | --- |
| Low | 5.6x | 0.5x – 1.4x | 91.6% |
| Medium | 21x | 0.4x – 2x | 88.9% |
| High | 60x | 0.1x – 5x | 89.6% |

RTP is computed from the exact binomial chance of every bucket (`C(12,k) / 4096`), not
estimated, and the admin panel and the page both read it from that same table.

**Fairness.** Every drop gets a fresh 32-byte seed. Step *i* of the ball is the low bit of
byte *i* of `HMAC-SHA256(seed, "plinko:<no>:path")` — 0 is left, 1 is right — and the
bucket is the number of right turns. The seed is returned with the result next to its
SHA-256 commit, so any drop can be replayed:

```bash
node -e "const c=require('crypto');const s='SEED_HERE';const d=c.createHmac('sha256',s).update('plinko:DROP_NO:path').digest();console.log('bucket',[...d.slice(0,12)].map(b=>b&1).reduce((a,b)=>a+b,0))"
```

**House edge mode** (the switch on the Overview) steers **70%** of drops into the three
centre buckets; of the steered drops, the other 30% land in a bucket paying 1.1x–3x —
never above 3x. A steered drop stores no seed, so it cannot be replayed, exactly like a
rigged crash round. With the switch off, the paytable above is what players get.

Admin controls: min/max bet, pause, house profit, best multiplier and the recent drops
table, all inside Admin → Plinko.

## Chicken Road — cross the traffic

`/chicken` is a solo ladder game: stake once, then cross one lane at a time. Every lane
you survive raises the multiplier; a car ends the run with nothing. Cash out whenever you
like — clearing all **20 lanes** pays the top of the ladder automatically.

Lane *k* holds a car with probability `0.10 + (k − 1) × 0.012`, capped at 40%, so the
traffic gets worse the further you go and only a carefully timed run clears the road.
The multiplier after *n* lanes is `(1 − edge) / Π(1 − hazard)` floored to two decimals:
1.06x, 1.20x, 1.37x … 128.14x for the whole road at the default 4% edge, which still
returns 96% of stakes.

**Fairness.** Every run gets a fresh 32-byte seed. The fatal lane is drawn from
`HMAC-SHA256(seed, "chicken:<no>")` read as one uniform number and walked through the
exact death distribution; the seed is returned with the result next to its SHA-256
commit. The fatal lane never leaves the server before the run ends.

Admin controls (Admin → Chicken Road): min/max bet, house edge, max win multiplier and
pause. Open runs can always be finished or cashed out, and a restart refunds the ones
left open.

## Environment variables

| Variable         | Required | Purpose                                            |
| ---------------- | -------- | -------------------------------------------------- |
| `TELEGRAM_BOT_TOKEN` | prod | Bot token: Mini App sign-in, bot menu, broadcast. Can also be pasted in the admin panel, which wins over this variable |
| `PUBLIC_URL`     | bot      | https address; the bot registers its webhook from it |
| `PLAY_URL`       | no       | Mini App opened by PLAY and the chat menu button (default `https://zenaplay2.onrender.com`) |
| `TELEGRAM_ADMIN_ID` | bot | Telegram id(s) allowed to `/broadcast` (comma separated) |
| `TELEGRAM_CONTACT` | no     | Handle shown by “Contact us” (e.g. `@yourname`)    |
| `REFERRAL_BONUS` | no       | ETB paid to the inviter per new player who joins with their link (default 10) |
| `MONGODB_URI`    | prod     | MongoDB Atlas connection string                    |
| `MONGODB_DB`     | no       | Database name inside the cluster (default `timebomb`) |
| `JWT_SECRET`     | prod     | Signs player/admin sessions                        |
| `ADMIN_PASSWORD` | prod     | Admin panel password                               |
| `ALLOW_DEV_LOGIN`| no       | `1` = allow browser sign-in outside Telegram       |
| `PORT`           | no       | Server port (Render sets it)                       |
| `HOST`           | no       | Bind address (defaults to 127.0.0.1, 0.0.0.0 on Render) |

## Deploy on Render

1. Push this repo to GitHub.
2. **New → Blueprint** and point at the repo (`render.yaml` is included), or **New → Web Service**:
   - **Root Directory**: `time-bomb`
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Health Check Path**: `/healthz`
3. Add `MONGODB_URI`, `JWT_SECRET`, `ADMIN_PASSWORD` in the Render dashboard.
4. In MongoDB Atlas → Network Access, allow `0.0.0.0/0` (Render's IPs are dynamic).
5. Deploy, then open `/admin` and set the entry fee / fuse / house cut.

Render's free plan spins down when idle; the live timer is in memory, so a spin-down
settles the round on wake. Use a paid instance for real continuous play. Run **one**
instance — the engine is a single in-process authority, not a clustered one.

## Money model

This build keeps an internal ETB wallet (no payment gateway). New players get a
configurable demo balance; the admin deposits/withdraws from the Players table.
Winner payouts and house cuts are recorded per round for accounting.
