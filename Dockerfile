# Single-image, single-port deployment for Human or AI?
# Serves the booth game (`public/`), `/api/*`, and Appwrite auth (`/login`, `/auth/*`) on :8000.
# Build:  docker build -t human-or-ai .
# Run:   docker run -p 8000:8000 --env-file .env human-or-ai
# See DEPLOY-AWS.md for every setting.
#
# Official Node image from Amazon ECR Public (no Docker Hub rate limits on AWS).
FROM public.ecr.aws/docker/library/node:22-bookworm-slim

WORKDIR /srv

ENV NODE_ENV=production \
    PORT=8000 \
    DATA_DIR=/data

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY lib ./lib
COPY server ./server
COPY public ./public
COPY tools/migrate-data.mjs ./tools/migrate-data.mjs

# Same uid convention as Patram 15 / techfest BFF images.
RUN useradd --system --uid 10001 --home-dir /srv --shell /usr/sbin/nologin app \
    && mkdir -p /data \
    && chown -R app:app /srv /data

USER app

# File-store fallback when neither DATABASE_URL, REDIS_URL nor Upstash is set (single replica only).
VOLUME /data

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:8000/api/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

# Set CLIENT_IP_HEADER (e.g. CF-Connecting-IP) when behind a trusted reverse proxy / ingress.
CMD ["node", "server/server.js"]
