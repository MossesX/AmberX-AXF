# The file service of amberx-files@1: the bytes of every app's and plugin's photos, videos and files, on a volume of
# its own. One small Node process on :7311, on the internal network only (no published port, no route from outside).
#
# Build context is the repo root (the service's logic is framework/core/amberx-files-service.ts):
#   docker build -f services/amberx-files/Dockerfile -t devconsole-files:latest .
# deploy/install-devconsole.sh does that and runs it with the volume at /data, a read-only file system otherwise,
# and the secret it shares with the console's host from a root-only env file.

# ---- 1. build: bundle the service into one file (the bundler is the Dev Console's) ----
FROM node:22-bookworm-slim AS build
WORKDIR /src/apps/devconsole
COPY apps/devconsole/package.json apps/devconsole/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY framework/core /src/framework/core
COPY services/amberx-files /src/services/amberx-files
RUN npx esbuild /src/services/amberx-files/server.ts --bundle --platform=node --format=esm --target=node22 --outfile=/src/server.mjs

# ---- 2. run: the bundle, and ffmpeg for the small versions of photos and the stills of videos ----
FROM node:22-bookworm-slim AS run
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    PORT=7311 \
    AMBERX_FILES_ROOT=/data
WORKDIR /app
COPY --from=build /src/server.mjs ./server.mjs
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 7311
VOLUME /data
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 7311) + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server.mjs"]
