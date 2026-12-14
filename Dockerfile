# The "Human or AI?" game: the page, the voice clips and the API in one small Node server.
# No npm packages are needed. Build:  docker build -t human-or-ai .
# Run:   docker run -p 8080:8080 -e ADMIN_TOKEN=... -e REDIS_URL=redis://... human-or-ai
# See DEPLOY-AWS.md for every setting.
# The official Node image, from Amazon ECR Public (no Docker Hub rate limits on AWS).
FROM public.ecr.aws/docker/library/node:22-alpine

WORKDIR /app
ENV NODE_ENV=production PORT=8080 DATA_DIR=/app/data

COPY package.json ./
COPY lib ./lib
COPY server ./server
COPY public ./public
COPY tools/migrate-data.mjs ./tools/migrate-data.mjs

# Only used when neither REDIS_URL nor Upstash is set (a single server keeping data in a file).
RUN mkdir -p /app/data && chown node:node /app/data
VOLUME /app/data

USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/api/health >/dev/null || exit 1
CMD ["node", "server/server.js"]
