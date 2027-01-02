# The RunPod app's browser service: one real Chromium per person, its picture sent live to the desktop.
# One small Node process on :7320, on the internal network only: it publishes no port (the server's proxy owns
# 80/443; never start another web server on those). The service has no runtime dependencies of its own.
#
# Build context is this folder:
#   docker build -t devconsole-browser:latest apps/devconsole/plugins/runpod/browser
# Run it with the limits in README.md (memory, CPU, processes, read-only, no published port).

# ---- 1. build: bundle the service into one file ----
FROM node:22-bookworm-slim AS build
WORKDIR /src
COPY package.json ./
RUN npm install --no-audit --no-fund --ignore-scripts
COPY src ./src
COPY page-reader.ts ./page-reader.ts
RUN npx esbuild src/server.ts --bundle --platform=node --format=esm --target=node22 --outfile=/src/server.mjs

# ---- 2. run: the bundle, Chromium, and tini as PID 1 (reaps every child, passes signals on) ----
FROM node:22-bookworm-slim AS run
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium fonts-liberation fonts-noto-color-emoji tini ca-certificates \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    PORT=7320 \
    AXF_CHROMIUM=/usr/bin/chromium \
    AXF_BROWSER_PROFILES=/tmp/profiles \
    AXF_BROWSER_IDLE_MIN=10 \
    AXF_BROWSER_MAX=2 \
    AXF_BROWSER_MEM_MB=1536 \
    AXF_BROWSER_CPUS=1.5 \
    AXF_BROWSER_NO_SANDBOX=1
WORKDIR /app
COPY --from=build /src/server.mjs ./server.mjs
# the sealed (encrypted) profiles: a volume mounted here; the folder is the node user's so the volume takes that owner
RUN mkdir -p /data/vault && chown node:node /data/vault && chmod 700 /data/vault
ENV AXF_BROWSER_VAULT=/data/vault
USER node
EXPOSE 7320
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD ["node", "-e", "require('net').connect(Number(process.env.PORT || 7320), '127.0.0.1').on('connect', function () { this.end(); process.exit(0); }).on('error', () => process.exit(1))"]
ENTRYPOINT ["/usr/bin/tini", "-g", "--"]
CMD ["node", "server.mjs"]
