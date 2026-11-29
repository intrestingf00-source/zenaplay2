# 💣 Time Bomb Games

A games menu with four wallet games:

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
  Multipliers are the exact odds of clearing *n* tiles with *k* bombs
  (`C(25,k) / C(25−k,n)`) minus a configurable house edge (3% default, about 97% RTP).
  Each round commits its seed before the first tile and reveals it at the end, one round
  per player at a time, restored on refresh and refunded if the server restarts.

- **Player apps** (`/`, `/game`, `/crash`, `/keno`, `/mines`): mobile-first Telegram Mini Apps. No sign-up or password — the player's Telegram name is the account. Live countdown ring, pot, last depositor, live push feed, animated crash chart, auto cash-out, wallet, leaderboard, round history.
- **Admin panel** (`/admin`): a menu on the left (Overview / Time Bomb / Crash / Keno / Mines / Deposits / Players / Bomb rounds). The Overview lists every game with its live state, a pause switch, Manage and Play. Inside a game: pause/resume, force-settle, cancel & refund, manual round start, live settings (fee, fuse, house cut) or **Crash settings (min/max bet, betting window, house edge, pause, crash now)**; plus deposit requests, **deposit / withdraw player wallets**, bans, round history and house earnings.
- **English / አማርኛ** toggle on every page; the choice is remembered per device.
- **Realtime** over Socket.IO; timers and money are settled by the server only.
- **Storage** MongoDB via `MONGODB_URI`, with an in-memory fallback for local play.

## Project layout

```
time-bomb/
  server.js               # app boot, sockets, static mounts
  src/
    engine.js             # authoritative fuse + settlement
    crash.js              # authoritative crash rounds, provably-fair points
    keno.js               # authoritative keno draws, bet modes, paytables, seeds
    mines.js              # authoritative mines rounds, layouts, payout table, seeds
    db.js                 # MongoDB / memory storage
    auth.js               # Telegram initData verification, sessions, admin password
    http.js               # async wrapper, rate limiting, JSON errors
    routes/
      game.js             # /api  — players
      crash.js            # /api/crash — crash bets and cash-outs
      keno.js             # /api/keno — number picks and draws
      mines.js            # /api/mines — stake, reveal and cash-out
      admin.js            # /api/admin — admin panel
  public/
    menu/                 # games menu (root)
    game/                 # Time Bomb: index.html, app.js, style.css
    crash/                # Crash: index.html, app.js, style.css
    keno/                 # Keno: index.html, app.js, style.css
    mines/                # Mines: index.html, app.js, style.css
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
http://127.0.0.1:3000/mines (Mines) and http://127.0.0.1:3000/admin.
Without `ADMIN_PASSWORD` the server prints a temporary admin password in the console.
Without `MONGODB_URI` it runs in memory mode (data resets on restart).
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
panel, above “Your games”) switches crash and
keno from the fair game to the 70% house game (and back, live):

- rounds **without bets** play the normal curve, so the board still shows the big
  multipliers that bring players in (they stay provably fair);
- rounds **with bets** crash at 3x or below — 70% of them under 1.35x and below
  every armed auto cash-out — so the house takes about 70% of staked rounds;
- keno rounds with tickets draw mostly numbers nobody picked in 70% of rounds
  (*Against* picks are pulled in instead, *Halves* leans to the other half).

A round whose result was picked for the house is not provably fair, so it does not
publish a seed; fair rounds, and every round with the switch off, still do.

With the switch **off** both games use their published fair curves and paytables.

Admin controls: min/max bet, betting window, house edge, pause (refunds the open
betting window and stops new rounds), and **Crash now**, which ends the flying round
immediately — everybody still in loses. Rounds and their bets are stored (Mongo) for
history and accounting.

## Environment variables

| Variable         | Required | Purpose                                            |
| ---------------- | -------- | -------------------------------------------------- |
| `TELEGRAM_BOT_TOKEN` | prod | Bot token used to verify Mini App `initData`     |
| `MONGODB_URI`    | prod     | MongoDB Atlas connection string                    |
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
