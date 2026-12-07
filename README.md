# Tech-Connect-2026
Design assets for Tech Connect 2026

## Human or AI? Booth game

Visitors scan a QR code at the BharatGen booth, hear 10 short voice clips on their phone, and guess for each one: **Human** or **AI**. At the end they get a score, confetti, a *Voice Detective* badge at 8/10 or more, a WhatsApp share button, and a reveal of which clips were AI.

Phase 1 compares two sources only: **real human** recordings and **BharatGen TTS**, both in Indian English.

### Try it locally

Needs Node 18+ and nothing else.

```bash
npm start
```

Open http://localhost:8080. The game ships with placeholder tones and shows a yellow "Placeholder audio" banner until the real clips are in.

### Adding the real audio

1. Put the recordings in two folders:
   ```
   my-audio/human/   real human recordings
   my-audio/tts/     BharatGen TTS output
   ```
   Any format ffmpeg reads is fine (wav, mp3, m4a…). Aim for **10+ clips per source, 5–8 seconds each**.
2. If the human and the TTS read the **same sentence**, give both files the same name (e.g. `s07.wav` in each folder). A game then never plays both versions of one sentence back to back, which would make it too easy.
3. Run:
   ```bash
   npm run clips -- my-audio
   ```
   This trims silence, sets every clip to the same loudness (−16 LUFS), converts to small mono MP3s with names that don't give the answer away, writes `public/clips/manifest.json`, and removes the placeholder banner. Needs `ffmpeg`.

### How a game is built

- 10 clips per game, of which **4 to 6 are AI** (random), so players can't count their way to a score.
- Clips the player hasn't heard yet are picked first, so "Play again" gives fresh voices.
- The Human/AI buttons unlock only after the clip has played to the end. Players can replay.
- The Start tap also unlocks audio on iPhones; all 10 clips load before Start is enabled.

Settings (clips per game, AI range, badge score, share link, API address) are in `public/config.js`.

### Data

Each answer is saved on the phone first, then sent to the server, and retried automatically if the signal drops. Every answer has a unique id, so a retry never counts twice.

| Endpoint | What it does |
|---|---|
| `POST /api/answers` | Saves answers |
| `GET /api/scoreboard` | Live totals per source (aggregate only, fine for a booth screen) |
| `GET /api/results.csv?token=…` | Every answer as CSV. Set `ADMIN_TOKEN` when starting the server |

`results.csv` columns: `answer_id, player_id, game_id, first_game, position, clip_id, source, guess, correct, heard_full, ms_to_answer, replays, answered_at, received_at, ref, device`. No names, phone numbers or emails are collected.

`ref` shows where a player came from: open the game as `…/?ref=booth` on the QR code; WhatsApp shares add `?ref=wa` automatically.

### Scoreboard and headline stat

```bash
npm run scoreboard -- results.csv
```

Prints, per source, how often listeners judged it human, with a 95% range, and the headline line:

> Visitors judged our AI voice human **X%** of the time, versus **Y%** for real human voices.

By default only each player's **first game** and **fully heard clips** count, so repeat players and broken clips don't skew the number. Add `--all` to count everything.

### Hosting (to be decided)

`server/server.js` is a dependency-free Node server that serves the game and stores answers in `data/answers.jsonl`. It runs as-is on any small VM or Node host (Render, Railway, Fly.io, a company server):

```bash
ADMIN_TOKEN=choose-a-secret PORT=8080 npm start
```

To host the page on a static CDN instead and keep the API elsewhere, set `apiUrl` in `public/config.js` to the API's address and start the server with `ALLOW_ORIGIN=https://your-game-domain`. Swapping the backend for Supabase, Firebase or similar only means changing the `fetch` call in `queue.flush()` in `public/app.js`.

### Before the event

- [ ] Real clips in (`npm run clips`), placeholder banner gone
- [ ] Internal round with ~20 colleagues: check the clips aren't too easy or too hard
- [ ] Hosting chosen, HTTPS on, `ADMIN_TOKEN` set
- [ ] `og:image` in `public/index.html` changed to the full `https://…/og-image.png` address (WhatsApp previews need it)
- [ ] QR code points to `…/?ref=booth`; a short link makes it easy to change the target later
- [ ] Test on iPhone Safari and a low-end Android on mobile data
- [ ] A few earphones at the booth for the noisy hall

### Tests

```bash
npm test            # server: saving, duplicates, CSV, scoreboard, file access
npm run test:e2e    # plays two full games in a phone-sized browser (needs Playwright)
```

### Files

```
public/            the game (index.html, app.js, styles.css, config.js, clips/)
server/server.js   reference server: static files + answers API
tools/             prepare-clips, placeholders, scoreboard, share image
test/              server tests and end-to-end test
```
