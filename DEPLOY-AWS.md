# Running "Human or AI?" on AWS

This guide moves the game from Vercel to your own AWS application node or cluster. It is written so
that a person, or Claude Code running on the node, can follow it step by step. Read it whole first.

## What you are deploying

One Node.js process (`server/server.js`, Node 18 or newer, **no npm packages**) that:

- serves the game itself: `public/` (page, styles, scripts, fonts, 200 voice clips of about 5 MB in all);
- answers the game's API under `/api/...` (names, answers, scores, leaderboard, the voice deck, admin, CSV exports);
- keeps its data in one of three stores, chosen by environment variables (see `lib/store.js`).

The Vercel version (`api/*.js`) and this server share the same logic (`lib/api.js`), so they behave the same.

## 1. Choose where the data lives

| Option | Set | Use when |
|---|---|---|
| **P. Postgres** (preferred) | `DATABASE_URL` | Names, answers and scores in Postgres. Any number of servers. Tables are created on first start. |
| **A. Keep Upstash** (the database the Vercel site uses now) | `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Quickest move: no data to copy, any number of servers. Data stays at Upstash (on AWS, US East). |
| **B. Redis on AWS**: ElastiCache, MemoryDB, or Redis/Valkey on a node | `REDIS_URL` | Data inside your own AWS account and network. Any number of servers. |
| **C. A file on the server** | nothing (or `DATA_DIR`) | Only for **one** server process. Each copy of the server would have its own separate data. |

For P:

- URL form: `postgres://USER:PASSWORD@host:5432/dbname` (add `?sslmode=require` for RDS / managed Postgres).
- The app creates `hoa_hash` and `hoa_kv` if they are missing. Give the DB user rights to create tables, or create them yourself (see `lib/pg-store.js`).
- Security group: allow 5432 from the application nodes only.

For B:

- **ElastiCache:** use Redis OSS or Valkey with **cluster mode disabled** (or a single shard). The game's client doesn't follow cluster redirects.
- **Encryption in transit:** if it's on, the URL starts `rediss://`.
- **Auth:** with AUTH or RBAC, put the user and password in the URL. URL-encode special characters.
- **Security group:** allow port 6379 from the application nodes only. Never expose it to the internet.
- **Examples:**
  - `redis://redis.internal:6379` (no password)
  - `redis://:PASSWORD@10.0.1.20:6379/0`
  - `rediss://game:PASSWORD@master.xxxx.cache.amazonaws.com:6379`

## 2. Settings (environment variables)

| Variable | Needed | What it is |
|---|---|---|
| `ADMIN_TOKEN` | yes | Long random secret for CSV downloads and admin actions. Reuse the Vercel one if you like (Vercel → project → Settings → Environment Variables). |
| `DATABASE_URL` | option P | Postgres connection URL, as above. Preferred over Redis when both are set. |
| `REDIS_URL` | option B | Redis connection URL, as above. |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | option A | Upstash REST URL and token (Vercel env vars of the same names, or the Upstash console). |
| `BASE_PATH` | under a sub-path | `/human-or-ai` when the game lives at `playground.bharatgen.com/human-or-ai/` (section 4). Leave it out at the root of a domain. |
| `PORT` | no | Port to listen on. Default `8080` locally; Docker image defaults to `8000` (same as Patram 15). |
| `DATA_DIR` | no | Folder for option C. Default `data/` next to the code (`/data` in Docker). |
| `CLIENT_IP_HEADER` | behind a proxy | Visitor IP for auth rate limits (e.g. `CF-Connecting-IP` on Cloudflare). |
| `GOOGLE_CLIENT_ID` | only for "Continue with Google" | Must match `googleClientId` in `public/config.js`. See README, *Continue with Google*. |
| `ALLOW_ORIGIN` | rarely | Only if the page is served from a different domain from this API. |

Never commit these values. Keep them in your secrets store (AWS Secrets Manager / SSM Parameter Store, ECS task secrets, Kubernetes Secrets, or a root-only env file for systemd).

## 3. Run it

Pick the one that matches the node.

### Docker (EC2 with Docker, ECS, EKS)

```bash
docker build -t human-or-ai .
docker run -d --name human-or-ai --restart unless-stopped -p 8000:8000 \
  --env-file /etc/human-or-ai.env human-or-ai
```

The image follows the same deploy conventions as Patram 15: Node 22 bookworm-slim from Amazon ECR Public, workdir `/srv`, system user uid `10001`, data volume `/data`, port `8000`, and a built-in health check (`/api/health`). For ECS or EKS, push it to your ECR repository, then use the health check and probes below.

### systemd (straight on an EC2 / application node)

```bash
sudo useradd --system --home /opt/human-or-ai human-or-ai
sudo git clone -b main https://github.com/Bharatgen-Tech/human-or-ai /opt/human-or-ai
sudo chown -R human-or-ai /opt/human-or-ai
```

`/etc/systemd/system/human-or-ai.service`:

```ini
[Unit]
Description=Human or AI? booth game
After=network-online.target

[Service]
User=human-or-ai
WorkingDirectory=/opt/human-or-ai
EnvironmentFile=/etc/human-or-ai.env
ExecStart=/usr/bin/node server/server.js
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
```

`/etc/human-or-ai.env` (mode 600, owned by root):

```
ADMIN_TOKEN=...
REDIS_URL=...
PORT=8080
```

Then `sudo systemctl daemon-reload && sudo systemctl enable --now human-or-ai`, and check with `journalctl -u human-or-ai -f`. The first line says which storage it is using.

### Kubernetes (EKS)

A Deployment with 2 or more replicas, needing option A or B:
- container port 8000;
- env from a Secret (`ADMIN_TOKEN`, `REDIS_URL`, and auth vars if used);
- `readinessProbe` and `livenessProbe`: `httpGet` path `/api/health`, port 8000;
- resources around 50m CPU and 128Mi memory per replica is plenty.

A Service plus your usual Ingress or ALB in front. On SIGTERM the server finishes requests in flight before exiting.

## 4. In front of it

- **HTTPS is required.** Phones only allow the share button, and Google sign-in, on HTTPS. Terminate TLS at the ALB or at nginx.
- **Health check:** `GET /api/health`. It returns `200 {"ok":true,"storage":"redis"}` when the store can be reached, and `503` when it can't.
- No sticky sessions are needed, and any server can answer any request.
- The clips (`/clips/*.mp3`) have content-hashed names and are served with a one-year cache header. A CDN (CloudFront) in front is optional.
- For nginx as a reverse proxy, a plain `proxy_pass http://127.0.0.1:8000;` works. The API bodies are small (64 KB max).
- Behind Cloudflare / ingress, set `CLIENT_IP_HEADER` so auth rate limits see the visitor IP.

### Under a sub-path (playground.bharatgen.com/human-or-ai)

1. Set `BASE_PATH=/human-or-ai` and `PUBLIC_URL=https://playground.bharatgen.com`.
2. Route `/human-or-ai` and everything under `/human-or-ai/` to this server. Keeping the prefix is simplest: the server takes it off itself. If the proxy strips it instead, the proxy must also send `/human-or-ai` to `/human-or-ai/` (nginx: `location = /human-or-ai { return 308 /human-or-ai/; }`), or the page's links point outside the game.
3. The server sends `/human-or-ai` to `/human-or-ai/` (the page's links are relative), keeps sign-in cookies on `Path=/human-or-ai`, and builds sign-in redirects and the Google callback with the prefix.
4. Google sign-in: add `https://playground.bharatgen.com/human-or-ai/auth/callback` as an authorised redirect URI on the OAuth client.
5. One leaderboard with the Vercel copy: give this server the same Upstash `KV_REST_API_URL` and `KV_REST_API_TOKEN` (option A). Then there is nothing to migrate.

Check: `curl -I https://playground.bharatgen.com/human-or-ai` gives `308` to `/human-or-ai/`, and `https://playground.bharatgen.com/human-or-ai/api/health` gives `200`.

## 5. Move the data from Vercel (options P, B and C)

`tools/migrate-data.mjs` copies everything from Upstash: names, answers, scores, the voice deck, the Google links and the reset marker.
- It never overwrites data already in the target, so it is safe to run again.
- It prints counts only.
- On 14 Dec 2026 the live data was 362 answers, 41 names and 34 scores.

```bash
# The Upstash credentials: Vercel → Storage → the database → .env.local tab, or `vercel env pull`.
export KV_REST_API_URL=... KV_REST_API_TOKEN=...
export DATABASE_URL=postgres://...            # option P (or REDIS_URL=... for option B)
node tools/migrate-data.mjs --dry-run         # shows what it would copy
node tools/migrate-data.mjs                   # copies
```

For option C, use `--to-file /path/to/data` instead of `DATABASE_URL`, with the server stopped.

**Cut-over order:**
1. Migrate once.
2. Test the AWS site.
3. Point the domain or QR code at AWS.
4. Run the migration **again**. It copies anything played on Vercel in the meantime.

Scores of the same name are never duplicated.

## 6. Switch-over checklist

- [ ] `curl https://<new-domain>/api/health` gives `200` and the storage you chose.
- [ ] Play one full game on a laptop and on a phone, and check that it appears on the leaderboard.
- [ ] `https://<new-domain>/api/scores.csv?token=<ADMIN_TOKEN>` downloads.
- [ ] Update the share preview in `public/index.html`: `og:url` and `og:image` still point at `human-or-ai-booth.vercel.app`.
- [ ] If "Continue with Google" is on: add the new domain to the OAuth client's *Authorised JavaScript origins*.
- [ ] Remove your own test games with the admin `release` action, or `reset` everything before the event (README, *Data*).
- [ ] Decide what happens to the Vercel site: keep it as a fallback, or take it down so players don't split across two leaderboards.

## 7. Updating later

- **Code:** `git pull`, then restart the service, or rebuild the image and redeploy.
- **New voice clips:** need `ffmpeg` on the machine that prepares them (README, *Audio*). Commit the new `public/clips/`, then deploy as above.
- **Tests:** `npm test` (API on the file store, Upstash stand-in and a real Redis if `redis-server` is installed). `npm run test:e2e` needs Playwright and Chromium.
