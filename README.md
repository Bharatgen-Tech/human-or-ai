# human-or-ai
Design assets for Tech Connect 2026

## Human or AI? Booth game

A listening game for the BharatGen booth, played on a **laptop** (it works on phones too). Each visitor answers *What should we call you?*, reads four quick rules, then hears **10 voice clips** and calls each one **Human** or **AI**, against the clock. They see their score, time and every answer (with a *Voice Detective* badge at 8/10 or more), take a photo of it, and end the game. The next screen shows the **high score to beat** and a **Challenge the high score** button; the next player then sees the **leaderboard** while typing their name.

The voices are **real people** and **Sooktam**, BharatGen's text-to-speech model. The model name shown to players is set by `ttsName` in `public/config.js`.

### Look and wording

The game follows bharatgen.com: the BharatGen logo, Bricolage Grotesque headings and Inter body text (served from `public/brand/`), neel blue `#05539C` and kesar saffron `#F59222`, charcoal headings, the hand-drawn saffron underline, pill buttons, the rotating greeting chip, the stone colour of the Sooktam card, and the site's plain, factual tone. The Sooktam description is the site's own wording.

### Try it locally

Needs Node 18+ and nothing else.

```bash
npm start
```

Open http://localhost:8080.

### How a game works

1. **Name + leaderboard.** *What should we call you?* The player types their first name. **Each name can play once**: the same name in any capitals or spacing ("Priya", "priya ", "PRIYA") is refused with "Priya has already played" and the game doesn't start. Two different people called Priya can add an initial ("Priya K"). Names in Indian scripts work. Or the player taps **Continue with Google** (once it's set up, see below), and their first name goes on the board (with an initial if the name is taken); each Google account plays once. The top 10 is shown alongside: highest score first, faster time breaks a tie. Times show hundredths (`0:41.23`).
2. **Language.** Right after the name, the player picks **one** language to hear: English or one of the 22 languages of India's Eighth Schedule (Assamese to Urdu). Every voice in the game is in that language. *Back* frees the name again. Signed in with a Google account, the player plays under the account's name and skips the name box. If the clips are in one language only, this screen is skipped.
3. **How to play.** Four short rules, then **Start the game**. While the player reads, the game gets their 10 clips (from the chosen languages) and loads them.
4. **10 clips.** 10 different voices from the chosen languages, each played as its human or its AI version, each played as its human or its AI version (3 to 7 of each per game, about half and half), in a random order. The languages share the 10 as evenly as they can (English plus 2 more: 4, 3 and 3, the extra one going to a random language), and with more than 10 languages picked, English plus a random few play. See *Which clips a game gets* below. The Human/AI buttons work **from the start of each clip**, even while it plays. Keys: **H** human, **A** AI, **R** replay. *Quit game* asks first ("Leaving so soon?"); quitting saves no score and **frees the name**, so the player can come back and play again later.
   **The clock** starts when the first clip appears and runs without pausing until the last answer, so listening, replays and thinking all count. The player's time is that total.
5. **Score.** A dark score card made for photos (score, time, a cheeky one-line verdict, the badge at 8/10+), and every answer (Human or AI (Sooktam), 😄 right or 😢 wrong) with a ▶ to hear it again. On the booth laptop: take a photo, then **End game**. **On a phone** there is no next player, so instead: "Screenshot this", and **Share my score** (the phone's share sheet; WhatsApp where there isn't one).
6. **High score** (booth laptop). "New high score! 👑" when this player is top, otherwise "The score to beat", with the leader's name, score and time, and where this player ranks. **Challenge the high score** takes the next player back to step 1.

Settings (clips per game, badge score, leaderboard size, API address) are in `public/config.js`.

Everything is kept on the laptop first and sent to the server when it can be, retried automatically if the network drops. If the server can't be reached when a name is typed, the laptop's own list of names still stops repeats, and the name is registered on the server once the network is back.

### Which clips a game gets

**English has 100 voices** and each other language has its own set. Each voice is a real person's recording plus Sooktam's clone of that voice (`T023__<name>.wav` is the clone of `<name>.wav`), so 200 clips. A clip's label never changes: a human recording is always *Human*, a Sooktam clip always *AI*.

- **One voice per game at most.** A game never has both versions of a voice.
- **Neighbouring games never share a voice**, in either version. Voices come from one shuffled deck shared by every laptop. The server hands out the next 10 places in it to each new game (`POST /api/deal`), so even two games started in the same second get different voices. When the deck runs out it is reshuffled, and the first half of the new order avoids the voices dealt last. A voice comes back after at least 5 games, typically about 10.
- **Fresh and random every game:** which languages (when more are picked than fit), which voices, human or AI for each, and the order.
- **One deck per language.** Each language has its own shuffled deck, and `POST /api/deal` hands out the next places in each language's deck (`{ version, takes: { en: 4, hi: 3, ta: 3 } }`), so the rule above holds inside every language. A clip's language is its `lang` in `manifest.json`; a clip without one is English.
- If a laptop can't reach the server, it deals from its own deck, so games on that laptop still never repeat a voice soon. Only then can two laptops get the same voice.

`public/deck.js` has the logic, and `test/deck.test.mjs` checks every rule above.

### Audio

The 200 clips in `public/clips/` (100 human, 100 Sooktam) came from the *Human Audio* and *TTS Audio (AI)* bundles. `tools/clip-map.json` (not deployed) records each clip's original file, its voice, its length and where it was cut.

**Lengths are matched.** The human recordings were 4.7–16.7 s long and the Sooktam clips 1.4–4.6 s, so length alone would have given every answer away. Each human recording is cut at the quietest moment (a pause between words) near the length of its Sooktam clone, with a short fade. Now both run about 1.5–5 s: human median 3.1 s, Sooktam 2.8 s (each clip keeps a quarter second of natural room at each end). **For longer clips, longer Sooktam lines are needed**: the human recordings are long enough already, and are cut to match whatever the Sooktam lines are. Run with `--keep-length` to keep whole recordings instead.

**To add the other languages** (the layout the recordings come in):

```
All_lang_human_audio/Hindi_Ref/000123.wav        All_lang_tts_audio/Hindi_Gen/xx_001__000123.wav
All_lang_human_audio/Ind_English_Ref/...         All_lang_tts_audio/Ind_English_Gen/...
```

Run `npm run clips -- path/to/folder` on the folder holding those two. Each language folder is matched to a language by its name (`public/languages.js` has the list; `Ind_English` is English), and each AI clip is paired with the human recording named after `__`, as for English. The new clips are **added** to what is there, English included; add `--fresh` to start from nothing. Every clip is tagged with its language in the manifest, and the game's start screen only offers languages that have clips.

**To add or replace English clips** (keep it to one complete set: the folder you give replaces the English clips, other languages stay):

1. Put the recordings in two folders inside one folder, one with *human* in its name and one named `ai`/`tts` or with *(AI)* or *TTS* in its name. The bundles' own folders, *Human Audio* and *TTS Audio (AI)*, work as they are. Any format ffmpeg reads is fine.
2. Name each AI clone after the person's recording, as now (`T023__name.wav` for `name.wav`), so the two count as one voice. A clip with no partner is a voice of its own.
3. Run `npm run clips -- path/to/folder`. This trims silence, evens out loudness (−16 LUFS), matches lengths, converts to small mono MP3s with names that don't give the answer away, and writes `public/clips/manifest.json`. Needs `ffmpeg`. Then deploy.

A new clip set gets a new version, and the deck starts afresh for it. Unchanged recordings keep their clip ids, so results from before and after line up.

### Data — what is stored where

Two separate stores:

**1. Appwrite (identity — only when the sign-in gate is on)**  
Users, email verification, sessions, and OTP tokens live in Appwrite. This app never writes those into Redis/files. The browser holds a signed HttpOnly cookie (`session`) whose payload is an Appwrite session secret; Appwrite is the source of truth. A short in-memory cache remembers the user for `SESSION_CACHE_TTL` seconds so most requests do not call Appwrite.

**2. Game store (Postgres / Redis / Upstash / `data/store.jsonl`)** — keys:

| Key | Fields / values |
|---|---|
| `hoa:players` | `name_key` → `{ name, name_key, player_id, game_id, claimed_at, google? }` |
| `hoa:google` | `sha256(google:sub)[:32]` → `name_key` (one game per Google account; **no email**) |
| `hoa:scores` | `name_key` → `{ name, score, time_ms, … }` (the name's first finished game) |
| `hoa:games` | `game_id` → every finished game, with `attempt` (1st, 2nd, 3rd… game under that name) |
| `hoa:attempts` | `sha256(account)[:32]:name_key`, or `name_key` when signed out → games finished so far; `g:<game_id>` → 1 once a game is counted |
| `hoa:answers` | `answer_id` → full answer row (clip, guess, timing, device, …) |
| `hoa:deal` | Shared deck cursor / seed for voice dealing |
| `hoa:epoch` | Bumped on admin reset so booth laptops drop local caches |

Personal data in the game store: the **display name** on the leaderboard, optional hashed Google `sub`, and answer metadata. Sign-in **email** stays in Appwrite only.

| Endpoint | What it does |
|---|---|
| `POST /api/players` | Claims a first name (409 if it has played), or signs in with Google (GIS) |
| `POST /api/release` | Frees the name of a player who quit (only their own game, only without a score) |
| `POST /api/answers` | Saves answers |
| `POST /api/scores` | Saves a player's final score and time |
| `POST /api/deal` | The next places in the shared deck of voices (one deck per language), for a new game |
| `GET /api/leaderboard` | Top scores: names, scores and times only |
| `GET /api/scoreboard` | Totals per source (how often each was judged human) |
| `GET /api/me` | Signed-in Appwrite user (or `{ auth_enabled: false }`) |
| `GET /api/results.csv?token=…` | Every answer as CSV (needs `ADMIN_TOKEN`) |
| `GET /api/scores.csv?token=…` | One row per player per language (their best game in it), best first: rank, name, score, time, language |
| `POST /api/admin` | Release a name, or reset everything (needs `ADMIN_TOKEN`) |
| `GET /api/health` | 200 when the server can reach its storage (for load balancers; public) |

`results.csv` columns: `answer_id, player_id, player_name, game_id, first_game, position, clip_id, source, guess, correct, heard_full, ms_to_answer, clock_ms, replays, answered_at, received_at, ref, device`.

**Let someone play again** (for example if their game was interrupted):

```bash
curl -X POST https://human-or-ai-booth.vercel.app/api/admin \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"release","name":"Priya"}'
```

**Clear everything before the event** (after your own test games). This erases all names, scores and answers, and reshuffles the deck, and the booth laptops forget their copies the next time they load the leaderboard:

```bash
curl -X POST https://human-or-ai-booth.vercel.app/api/admin \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"reset","confirm":"RESET"}'
```

### Sign-in gate (Google + email OTP)

The whole app can sit behind the same **Appwrite** auth as `param25-techfest-bff`: Google OAuth (PKCE) and email one-time codes. When configured, unauthenticated browsers are sent to `/login`; APIs return 401. Brand assets and `/api/health` stay public.

Copy `.env.example` → `.env` and set at least:

| Variable | Purpose |
|---|---|
| `APPWRITE_ENDPOINT` | Appwrite API base (`…/v1`) |
| `APPWRITE_PROJECT_ID` | Project id |
| `FORM_SECRET` | ≥32 chars; signs session cookies (`openssl rand -hex 32`) |
| `PUBLIC_URL` | Public origin(s), e.g. `https://your-host` |
| `APPWRITE_API_KEY` | `users.read` + `users.write` (needed for Google) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Web OAuth client; redirect URI `{PUBLIC_URL}/auth/callback` |
| `ALLOWED_EMAIL_DOMAINS` | Optional allow-list (e.g. `bharatgen.com`) |
| `AUTH_REQUIRED=1` | Fail startup if auth env is missing |

Email OTP works with Appwrite + `FORM_SECRET` alone. Google also needs the client id/secret and API key. Same Appwrite project as the techfest BFF is fine.

Routes: `/login`, `/auth/google`, `/auth/callback`, `/auth/otp/send`, `/auth/otp/verify`, `/logout`, `/api/me`.

### Continue with Google on the name screen (optional, separate)

After sign-in, the name screen can still offer **Continue with Google** instead of typing a name (one game per Google account for the leaderboard). That uses GIS + `GOOGLE_CLIENT_ID` / `googleClientId` in `public/config.js` and is independent of the Appwrite gate above.

1. In Google Cloud Console: **APIs & Services → Credentials → Create credentials → OAuth client ID**, type **Web application**. Under *Authorised JavaScript origins* add your game origin.
2. Paste the Client ID as `googleClientId` in `public/config.js` (and as `GOOGLE_CLIENT_ID` for the server).

Only the first name is shown on the board; the account is stored as a hash — no email in the game store.

### Scoreboard and headline stat

```bash
npm run scoreboard -- results.csv
```

Prints, per source, how often listeners judged it human, with a 95% range, and the headline line:

> Visitors took Sooktam for a real person **X%** of the time, versus **Y%** for real human voices.

By default only **fully heard clips** count, so a clip that failed to play doesn't skew the number. Add `--all` to count everything.

### Deploying on Vercel

**Live:** https://human-or-ai-booth.vercel.app (Vercel team *BharatGen Marketing*, project `human-or-ai-booth`, deployed with the Vercel CLI: `vercel deploy --prod`). `ADMIN_TOKEN` is already set; its value is in the project's Environment Variables. Storage is connected: Upstash for Redis, database `human-or-ai-answers`, Free plan, region iad1 (eviction off, so nothing is ever dropped).

The repo is ready for Vercel as it is: `vercel.json` serves `public/` and the functions in `api/` handle names, answers and scores, stored in **Upstash Redis**, which Vercel offers as a one-click add-on.

1. In Vercel: **Add New → Project → Import** `Bharatgen-Tech/human-or-ai`. Leave the framework as *Other*; no build step is needed. Deploy.
2. **Storage → Create Database → Upstash for Redis**, connect it to this project. This adds `KV_REST_API_URL` and `KV_REST_API_TOKEN` for you.
3. **Settings → Environment Variables**: add `ADMIN_TOKEN` (any long secret, used to download the CSV).
4. Redeploy so the new settings take effect.
5. If the game lives on a branch other than `main`, either set it as the production branch (**Settings → Git**) or merge it. Preview deployments sit behind Vercel's login by default, which would block visitors.

Until step 2 is done the game still plays: everything stays queued on the laptop and is sent once storage is connected.

Check it worked: `https://<your-app>.vercel.app/api/scoreboard` should return JSON, and `…/api/results.csv?token=<ADMIN_TOKEN>` downloads the answers.

From a laptop with the Vercel CLI, `npx vercel --prod` in this folder deploys the same thing.

### AWS and other hosting

**See [DEPLOY-AWS.md](DEPLOY-AWS.md)** for running the game on your own AWS node or cluster: Docker, systemd or Kubernetes, ElastiCache or any Redis, HTTPS, health checks, and moving the data across from Vercel with `tools/migrate-data.mjs`.

In short: `server/server.js` is a Node server with the same API as the Vercel functions. It keeps data in Postgres (`DATABASE_URL`), Redis (`REDIS_URL`), Upstash (`KV_REST_API_URL` + `KV_REST_API_TOKEN`) or, for a single server, a file in `data/`. Postgres needs `npm install` (the `pg` package).

```bash
npm install
ADMIN_TOKEN=choose-a-secret DATABASE_URL=postgres://127.0.0.1:5432/human_or_ai PORT=8080 npm start
```

### Before the event

- [x] Real clips in (English: 100 voices, each human and Sooktam)
- [ ] Clips for the 22 languages in (see *To add the other languages*), then a listen-through of each language
- [ ] Internal round with ~20 colleagues: check the clips aren't too easy or too hard
- [ ] **Reset** the data after your test games (see *Data* above), so test names don't block real visitors
- [ ] Booth laptop: open the live link in full screen (F11), volume up, headphones plugged in; the game fits any laptop window from 1280×600
- [x] Phones work too (one column; the clip screen fits without scrolling; tap hints instead of keyboard keys), so the same link can go on a QR code
- [ ] Check the laptop's internet; if it drops mid-event the game keeps working and catches up later
- [ ] Someone at the booth who knows how to release a name if a game is interrupted

### Tests

```bash
npm test            # the deck rules, and the API on both backends: names, deal, scores, leaderboard, answers, CSVs, admin
npm run test:e2e    # plays full games in a laptop-sized browser: answering mid-clip, the clock, replays (needs Playwright)
```

### Files

```
public/            the game (index.html, app.js, deck.js, languages.js, styles.css, config.js, clips/, brand/, auth/)
api/               Vercel functions (thin wrappers around lib/api.js) + auth.js (also serves /api/me; Hobby allows 12 functions, middleware counts as one)
lib/               API logic, Postgres/Redis/file stores, and lib/auth (Appwrite Google + OTP gate)
server/server.js   standalone Node server for AWS or any other host (see DEPLOY-AWS.md)
middleware.js      Vercel Edge bounce to /login when auth env is set
.env.example       Appwrite / Google / store env vars
Dockerfile         container image of that server
CLAUDE.md          notes for Claude Code working on this repo
tools/             prepare-clips, migrate-data, clip-map.json, placeholders, scoreboard, share image
test/              server tests and end-to-end test
```
