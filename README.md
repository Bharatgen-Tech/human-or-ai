# Tech-Connect-2026
Design assets for Tech Connect 2026

## Human or AI? Booth game

A listening game for the BharatGen booth, played on a **laptop**. Each visitor types their first name, reads four quick rules, then hears **10 voice clips** and calls each one **Human** or **AI**, against the clock. They see their score, time and every answer (with a *Voice Detective* badge at 8/10 or more), take a photo of it, and end the game. The next screen shows the **high score to beat** and a **Challenge the high score** button; the next player then sees the **leaderboard** while typing their name.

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

1. **Name + leaderboard.** The player types their first name. **Each name can play once**: the same name in any capitals or spacing ("Priya", "priya ", "PRIYA") is refused with "Priya has already played" and the game doesn't start. Two different people called Priya can add an initial ("Priya K"). Names in Indian scripts work. The top 10 is shown alongside: highest score first, faster time breaks a tie.
2. **How to play.** Four short rules, then **Start the clock**.
3. **10 clips.** Drawn at random from all 20 clips (human and AI mixed), in a random order, new for every player. The clock starts when the first clip appears and stops at the last answer. The Human/AI buttons unlock only when the clip has played to the end; players can replay it. Keys: **H** human, **A** AI, **R** replay. *Quit game* (bottom left) ends a game without a score; the name stays used.
4. **Score.** Score, time, a one-line verdict, the badge at 8/10+, and every answer with a ▶ to hear it again. A prompt asks the player to take a photo, then **End game**.
5. **High score.** "New high score!" when this player is top, otherwise "High score to beat", with the leader's name, score and time, and where this player ranks. **Challenge the high score** takes the next player back to step 1.

Settings (clips per game, badge score, leaderboard size, API address) are in `public/config.js`.

Everything is kept on the laptop first and sent to the server when it can be, retried automatically if the network drops. If the server can't be reached when a name is typed, the laptop's own list of names still stops repeats, and the name is registered on the server once the network is back.

### Audio

The 20 clips in `public/clips/` (10 human, 10 Sooktam) came from the two IndicTIMIT bundles. `tools/clip-map.json` records which original file each clip is (it isn't deployed). To replace or add clips:

1. Put the recordings in two folders, `my-audio/human/` and `my-audio/ai/` (or `tts/`). Any format ffmpeg reads is fine.
2. If a person and the AI read the **same sentence**, give both files the same name; a game then never plays both.
3. Run `npm run clips -- my-audio`. This trims silence, sets every clip to the same loudness (−16 LUFS), converts to small mono MP3s with names that don't give the answer away, and writes `public/clips/manifest.json`. Needs `ffmpeg`.

### Data

| Endpoint | What it does |
|---|---|
| `POST /api/players` | Claims a first name (409 if it has played) |
| `POST /api/answers` | Saves answers |
| `POST /api/scores` | Saves a player's final score and time |
| `GET /api/leaderboard` | Top scores: names, scores and times only |
| `GET /api/scoreboard` | Totals per source (how often each was judged human) |
| `GET /api/results.csv?token=…` | Every answer as CSV (needs `ADMIN_TOKEN`) |
| `GET /api/scores.csv?token=…` | One row per player, best first: rank, name, score, time |
| `POST /api/admin` | Release a name, or reset everything (needs `ADMIN_TOKEN`) |

`results.csv` columns: `answer_id, player_id, player_name, game_id, first_game, position, clip_id, source, guess, correct, heard_full, ms_to_answer, replays, answered_at, received_at, ref, device`. The only personal detail collected is the first name the player types, which is shown on the leaderboard (the name screen says so).

**Let someone play again** (for example if their game was interrupted):

```bash
curl -X POST https://human-or-ai-booth.vercel.app/api/admin \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"release","name":"Priya"}'
```

**Clear everything before the event** (after your own test games). This erases all names, scores and answers, and the booth laptops forget their copies the next time they load the leaderboard:

```bash
curl -X POST https://human-or-ai-booth.vercel.app/api/admin \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"reset","confirm":"RESET"}'
```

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

1. In Vercel: **Add New → Project → Import** `tejasdhawade-345/tech-connect-2026`. Leave the framework as *Other*; no build step is needed. Deploy.
2. **Storage → Create Database → Upstash for Redis**, connect it to this project. This adds `KV_REST_API_URL` and `KV_REST_API_TOKEN` for you.
3. **Settings → Environment Variables**: add `ADMIN_TOKEN` (any long secret, used to download the CSV).
4. Redeploy so the new settings take effect.
5. If the game lives on a branch other than `main`, either set it as the production branch (**Settings → Git**) or merge it. Preview deployments sit behind Vercel's login by default, which would block visitors.

Until step 2 is done the game still plays: everything stays queued on the laptop and is sent once storage is connected.

Check it worked: `https://<your-app>.vercel.app/api/scoreboard` should return JSON, and `…/api/results.csv?token=<ADMIN_TOKEN>` downloads the answers.

From a laptop with the Vercel CLI, `npx vercel --prod` in this folder deploys the same thing.

### Other hosting

`server/server.js` is a dependency-free Node server with the same API, storing everything in `data/store.jsonl`. It runs as-is on any small VM or Node host (Render, Railway, Fly.io, a company server):

```bash
ADMIN_TOKEN=choose-a-secret PORT=8080 npm start
```

To host the page on a static CDN instead and keep the API elsewhere, set `apiUrl` in `public/config.js` to the API's address and start the server with `ALLOW_ORIGIN=https://your-game-domain`. The API logic lives in `lib/api.js` over a small key-value interface, so another store only needs those few functions (see `lib/file-store.js`).

### Before the event

- [x] Real clips in (20: 10 human, 10 Sooktam)
- [ ] Internal round with ~20 colleagues: check the clips aren't too easy or too hard
- [ ] **Reset** the data after your test games (see *Data* above), so test names don't block real visitors
- [ ] Booth laptop: open the live link in full screen (F11), volume up, headphones plugged in; the game fits any laptop window from 1280×600
- [ ] Check the laptop's internet; if it drops mid-event the game keeps working and catches up later
- [ ] Someone at the booth who knows how to release a name if a game is interrupted

### Tests

```bash
npm test            # the API on both backends: names, scores, leaderboard, answers, CSVs, admin, file access
npm run test:e2e    # plays two full games in a laptop-sized browser (needs Playwright)
```

### Files

```
public/            the game (index.html, app.js, styles.css, config.js, clips/, brand/)
api/               Vercel functions (thin wrappers around lib/api.js)
lib/               the API logic, validation, Upstash Redis and file storage
server/server.js   standalone Node server for any other host
tools/             prepare-clips, clip-map.json, placeholders, scoreboard, share image
test/              server tests and end-to-end test
```
