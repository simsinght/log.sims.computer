# syntax=docker/dockerfile:1

# Production image for the tvlog Next.js app. Multi-stage: install deps, build
# with Next's standalone output, then a minimal runner. Domain-generic — the
# public URLs are supplied at runtime via TVLOG_HOSTS (or BASE_URL) (see infra/compose.yaml).

FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-slim AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
# The commit being built (`--build-arg GIT_SHA=$(git rev-parse --short HEAD)`):
# shown in Settings and /api/healthz. The build context has no .git.
ARG GIT_SHA=unknown
ENV GIT_SHA=$GIT_SHA
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

# Runtime OS dependency: the Trakt import streams entries out of the uploaded
# zip with `unzip -p`. `ls` (used by the directory-source path) is in the base.
RUN apt-get update \
  && apt-get install -y --no-install-recommends unzip \
  && rm -rf /var/lib/apt/lists/*

# Next standalone output: a self-contained server.js plus only the traced
# node_modules. Static assets and public/ are not part of it and are copied
# separately. Runs as the base image's built-in non-root `node` user.
COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
COPY --from=builder --chown=node:node /app/public ./public

# Mount point for TVLOG_DATA_DIR (durable sign-ins: OAuth sessions, the OAuth
# signing key, app-password tokens). Owned by `node` (uid 1000) and 0700, so a
# named volume mounted here inherits that ownership on first use. Holds
# credentials: mount a private volume, never a shared or world-readable path.
# Without TVLOG_DATA_DIR the app keeps sign-ins in memory (lost on restart).
RUN mkdir -p /data && chown node:node /data && chmod 700 /data

# Next's image optimizer caches resized posters/stills under
# .next/cache/images, which would be lost on every deploy. Point it at the data
# volume instead: a symlink to /data/image-cache, created at start (an existing
# volume isn't re-seeded from the image, so the directory can't be baked in).
# If /data isn't writable the link is replaced by a plain directory and images
# are cached in the container as before. Bounded by images.maximumDiskCacheSize
# (next.config.ts). Holds only public TMDB/Bluesky CDN images.
RUN mkdir -p /app/.next/cache \
  && ln -s /data/image-cache /app/.next/cache/images \
  && chown -R node:node /app/.next/cache

USER node
EXPOSE 3000
# exec: node stays PID 1 and receives signals, as with a bare `node server.js`.
CMD ["sh", "-c", "mkdir -p -m 700 /data/image-cache 2>/dev/null || { rm -f /app/.next/cache/images; mkdir -p /app/.next/cache/images; }; exec node server.js"]
