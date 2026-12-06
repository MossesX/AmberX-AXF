# Text Threads (johnny.amberxai.com): the web app built with Node, served with the API by uvicorn on :7095.
#
# Build context is the repo root (the server needs framework/python for axHub's wall check):
#   docker build -f apps/text-threads/Dockerfile -t text-threads:latest .
# or through apps/text-threads/docker-compose.yml (deploy/install-text-threads.sh does that).
#
# The image holds code only. Uploads and extracted media live in the private data volume mounted at /data
# (TT_DATA_DIR), never under web/dist. Secrets (TT_SHARE_SECRET, TT_WALL_SECRET, the database password) come from the
# environment at run time, never from the image.

# ---- 1. web: npm ci + vite build → /web/dist ----
FROM node:22-bookworm-slim AS web
WORKDIR /web
COPY apps/text-threads/web/package.json apps/text-threads/web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY apps/text-threads/web/ ./
RUN npm run build

# ---- 2. server: Python 3.12 + uvicorn ----
FROM python:3.12-slim-bookworm AS server
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1
# Test-only packages (pytest, httpx) are left out of the image.
COPY apps/text-threads/server/requirements.txt /tmp/requirements.txt
RUN grep -viE '^(pytest|httpx)([<>=!~ ;\[]|$)' /tmp/requirements.txt > /tmp/requirements.run.txt \
    && pip install -r /tmp/requirements.run.txt \
    && rm -f /tmp/requirements*.txt

# Same layout as the repo, so server/auth.py finds framework/python/axf_server through AXF_ROOT.
WORKDIR /app/apps/text-threads
COPY framework/python/axf_server /app/framework/python/axf_server
COPY apps/text-threads/server ./server
RUN rm -rf ./server/tests
COPY --from=web /web/dist ./web/dist

# An unprivileged user owns the data folder; the host folder is chowned to the same id by the installer.
RUN groupadd --system --gid 10095 textthreads \
    && useradd --system --uid 10095 --gid 10095 --home-dir /data --no-create-home --shell /usr/sbin/nologin textthreads \
    && mkdir -p /data && chown 10095:10095 /data && chmod 700 /data

ENV AXF_ROOT=/app \
    PYTHONPATH=/app/framework/python \
    TT_DATA_DIR=/data \
    TT_WEB_DIST=/app/apps/text-threads/web/dist \
    TT_PUBLIC_URL=https://johnny.amberxai.com

USER 10095:10095
EXPOSE 7095
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD ["python", "-c", "import sys, urllib.request; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:7095/api/health', timeout=4).status == 200 else 1)"]

# Behind Traefik on the Docker network only (no published port): forwarded headers are trusted from the proxy.
# Keep-alive outlasts Traefik's idle connections so a slow phone between 5 MB chunks never hits a closed socket.
CMD ["uvicorn", "server.main:app", "--host", "0.0.0.0", "--port", "7095", \
     "--proxy-headers", "--forwarded-allow-ips", "*", \
     "--timeout-keep-alive", "120", "--timeout-graceful-shutdown", "20", "--no-server-header"]
