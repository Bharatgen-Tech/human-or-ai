# Human or AI? (BharatGen booth game)

A listening game: players hear 10 voice clips, some real people and some BharatGen's text-to-speech
model Sooktam, and call each one Human or AI against the clock. Played on the booth laptop and on phones.
README.md explains the game and its data; DEPLOY-AWS.md explains hosting it on AWS.

## Layout

- `public/`: the game, plain HTML/CSS/JS with no build step. `app.js` is the game flow (name, then language choice, then the clips), `deck.js` decides which clips each game gets (one deck per language), `languages.js` lists English and the 22 languages, `config.js` holds settings, and `clips/` has the MP3s plus `manifest.json` (each clip has a `lang`; none means English).
- `lib/`: server logic shared by every host.
  - `api.js`: every endpoint, written over a small store interface.
  - `core.js`: validation, CSV, the leaderboard.
  - `auth/`: Appwrite Google OAuth + email OTP (same model as param25-techfest-bff). Default-deny gate when `APPWRITE_*` + `FORM_SECRET` are set.
  - Stores: `pg-store.js` (Postgres), `file-store.js`, `redis-store.js` (Upstash REST), `redis-tcp-store.js` (any Redis), and `store.js`, which picks one from the environment (`DATABASE_URL` first).
- `server/server.js`: standalone Node server. Serves `public/` and `/api`. This is what runs on AWS. Postgres needs `npm install` (`pg`).
- `api/`: the same endpoints as Vercel functions, for the Vercel deployment.
- `tools/`:
  - `prepare-clips.mjs`: turns recordings into game clips, one language or many (`All_lang_*` folders); needs ffmpeg.
  - `migrate-data.mjs`: copies data between stores.
  - `scoreboard.mjs`: stats from results.csv.
- `test/`: API tests on every store, deck rules, and an end-to-end browser test (Playwright).

## Commands

```bash
npm start            # node server/server.js on :8080 (storage: DATABASE_URL, else REDIS_URL, else Upstash, else data/)
npm test             # API + deck tests; Redis tests need redis-server; Postgres tests need a reachable DATABASE_URL
npm run test:e2e     # full games in Chromium at laptop and phone sizes (needs Playwright)
npm run clips -- <folder>   # rebuild public/clips from recordings (needs ffmpeg)
```

Run `npm test` and `npm run test:e2e` before every commit that touches `public/`, `lib/`, `server/` or `api/`.

## Rules for this repo

- Keep the browser JS dependency-free. The server may use `pg` for Postgres; the Redis client in `lib/redis-tcp-store.js` stays hand-written.
- These are duplicated between browser and server and must stay identical:
  - `cleanName` (in `public/app.js` and `lib/core.js`);
  - `formatTime` (m:ss.cc, in both files).
- Every screen must fit a 1280×600 laptop window without scrolling, and the clip screen must fit phones down to the iPhone SE. The e2e test checks both.
- Languages (Kritika, 16 Dec 2026): the player picks exactly one language per game, English included. Signed in with an account name, the player isn't asked for a name. Clips carry `lang`; the language screen lists only languages that have clips. `POST /api/deal` takes `{ version, takes }` for per-language decks.
- A clip's label never changes: human recordings are `source: "human"`, Sooktam clips are `source: "tts"`. Don't put both versions of one `voice` in a game (see `deck.js`).
- Production data: never run the admin `reset`, delete keys, or overwrite stores without the user's explicit go-ahead. `migrate-data.mjs` only adds missing data.
- Secrets (`ADMIN_TOKEN`, `DATABASE_URL`, `REDIS_URL` with its password, Upstash tokens) live only in environment variables or the secrets store. Never commit them or print them.
- Wording is BharatGen's: plain, factual, a little cheeky in the game copy. Model name is Sooktam (`ttsName` in config.js).

## Attempts (Kritika, 16 Dec 2026)

- With the sign-in gate on, a signed-in player can play again under their own name. Every finished game is saved in `hoa:games` with its attempt number (per account and name); quit games don't count. The board shows each name's best game and its number of tries (`core.bestPerName`). Signed out, a name still gets one game.
- Never delete and rewrite a store row to "update" it (the store has no hset): add rows and work out the best one when reading.
