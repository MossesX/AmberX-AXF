# syntax=docker/dockerfile:1
#
# xgallery.amberxai.com: X Gallery, one container. The FastAPI server (server/main.py) answers /api and serves the
# built web app (dist/) for every other path. All data is in axf-data (namespace `xgallery`); the container keeps
# nothing on disk, so it has no volume and can be replaced at any time.
#
# Build context is the repo root (the root .dockerignore keeps .git, node_modules, dist and .axf-console out):
#
#     docker build -f apps/xgallery/Dockerfile -t xgallery:latest .
#
# deploy/install-xgallery.sh builds and runs it behind Coolify's Traefik. Nothing secret is baked in: the server
# reads XGALLERY_SECRET, XGALLERY_OWNER_PASSWORD_HASH, AXF_DATA_URL and AXF_DATA_TOKEN from its environment.

# ---- the web app (Vite, typecheck + build -> dist/) ----
FROM node:22-bookworm-slim AS web
WORKDIR /src/apps/xgallery
# Manifests first, so a source edit does not re-run the install.
COPY apps/xgallery/package.json apps/xgallery/package-lock.json* ./
RUN --mount=type=cache,target=/root/.npm \
    if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi
COPY apps/xgallery/ ./
RUN npm run build

# ---- the server ----
FROM python:3.12-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PORT=7290 \
    XGALLERY_DIST=/app/dist
# ffmpeg + ffprobe: video posters, dimensions and durations (server/routes/media.py finds them on PATH).
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY apps/xgallery/server/requirements.txt ./server/requirements.txt
RUN pip install -r server/requirements.txt
COPY apps/xgallery/server ./server
COPY --from=web /src/apps/xgallery/dist ./dist
# Unprivileged; uploads spool through /tmp and go straight to axf-data.
RUN useradd --system --uid 10001 --no-create-home --shell /usr/sbin/nologin xgallery
USER xgallery
EXPOSE 7290
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD python -c "import os,urllib.request; urllib.request.urlopen('http://127.0.0.1:%s/api/health' % os.environ.get('PORT','7290'), timeout=4)" || exit 1
# Only Coolify's proxy reaches the container (no published port), so its X-Forwarded-* headers are trusted:
# the server sees https and the visitor's address (secure cookies, the login rate limit).
CMD ["sh", "-c", "exec uvicorn server.main:app --host 0.0.0.0 --port \"${PORT:-7290}\" --proxy-headers --forwarded-allow-ips='*'"]
