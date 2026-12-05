#!/usr/bin/env bash
# X Gallery at xgallery.amberxai.com: install or update the app's container (run as root from a checkout of
# AmberX-AXF; safe to re-run, every step is idempotent).
#
#   sudo bash deploy/install-xgallery.sh               check, build the image, (re)start the container, log the deploy
#   sudo bash deploy/install-xgallery.sh --check       only the checks (proxy, data store, secrets, DNS); changes nothing
#   sudo bash deploy/install-xgallery.sh --if-changed  the 5-minute cron: does the same as an install, but only when
#                                                      apps/xgallery or this script changed since the running container
#
# What it does:
#   1. builds xgallery:latest from apps/xgallery/Dockerfile (context: the repo root): the web app (Vite) and the
#      FastAPI server (uvicorn, ffmpeg installed) in one image
#   2. keeps the app's secrets in $STATE_DIR/env (root only, 0600): see "Environment" below
#   3. runs the container `xgallery` on Coolify's network behind Coolify's Traefik (https://$DOMAIN, http→https
#      redirect, Let's Encrypt), no published port, and joins it to the internal `axf-data` network (the data store)
#   4. waits for /api/health, then appends one deploy-log@1 record (target xgallery)
#   5. installs /etc/cron.d/xgallery: every 5 minutes, re-run with --if-changed (the checkout itself is kept current
#      by the console's update script; this never pulls)
# The old container keeps serving until the new image has built; a failed build changes nothing.
#
# Environment (names only; no value is ever written to the repo, the log or the container's labels). A value given on
# the command line is saved to $STATE_DIR/env and kept on every later run:
#   XGALLERY_SECRET               cookie signing (owner session, visitor id). Made once (32 random bytes) when not given.
#   XGALLERY_OWNER_PASSWORD_HASH  the owner's password hash. Required. Make one with
#                                   docker run --rm -it xgallery:latest python -m server.routes.auth
#                                 and pass it once: XGALLERY_OWNER_PASSWORD_HASH='scrypt$…' bash deploy/install-xgallery.sh
#   AXF_DATA_URL, AXF_DATA_TOKEN  the data store (namespace `xgallery` only). Read from $AXF_DATA_CONF/env/xgallery.env,
#                                 which deploy/install-data.sh writes (service `xgallery`); re-run that installer once
#                                 when the file is not there yet.
#   Optional, saved the same way: XGALLERY_SHARE_SECRET, XGALLERY_OWNER_NAME, XGALLERY_MAX_UPLOAD_MB,
#   XGALLERY_LOGIN_MAX_ATTEMPTS, XGALLERY_LOGIN_WINDOW_SECONDS. XGALLERY_PUBLIC_URL is always https://$DOMAIN.
#
# DNS (done once, Dec 5 2026; nothing to do on a re-run): A record `xgallery` → 31.97.13.252 (the VPS), TTL 300, in
# the amberxai.com zone at Hostinger. The step, should the record ever have to be made again: the Hostinger connector,
# `dns_records_list` first, `dns_records_update` with `overwrite: false` (nothing else in the zone is touched), read
# the zone back, then one line in the DNS log on axHub (project `shared`, area `data`, path `dns/log.md`). This script
# only reads DNS: it reports where $DOMAIN points and never changes a record.
#
# Launch order: expected state first (expected-state@1), then this script. Roll back:
#   docker rm -f xgallery; rm -f /etc/cron.d/xgallery        ($STATE_DIR and all gallery data in axf-data are kept)
set -euo pipefail

DIR="${AXF_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
# shellcheck source=framework/deploy/axf-deploy.sh
. "$DIR/framework/deploy/axf-deploy.sh"

DOMAIN="${DOMAIN:-xgallery.amberxai.com}"
NAME="${NAME:-xgallery}"
TARGET="xgallery"                                           # deploy-log@1 target (framework/core/deploy-log.mjs)
R="xgallery"                                                # Traefik router name
PORT=7290
IMAGE="$NAME:latest"
STATE_DIR="${XGALLERY_STATE_DIR:-/etc/$NAME}"
ENV_FILE="$STATE_DIR/env"
CRON_DIR="${XGALLERY_CRON_DIR:-/etc/cron.d}"
DATA_NET="${AXF_DATA_NET:-axf-data}"
DATA_CONF="${AXF_DATA_CONF:-/root/hub/data/axf-data/conf}"
DEPLOY_LOG="${AXF_DEPLOY_LOG:-$DIR/.axf-console/deploys/log.jsonl}"
LOG="${XGALLERY_LOG:-/var/log/$NAME-update.log}"
HEALTH_WAIT="${XGALLERY_HEALTH_WAIT:-60}"
# Saved in $ENV_FILE and handed to the container. The two data-store keys are resolved separately (see below).
KEYS=(XGALLERY_SECRET XGALLERY_OWNER_PASSWORD_HASH XGALLERY_SHARE_SECRET XGALLERY_OWNER_NAME XGALLERY_MAX_UPLOAD_MB
  XGALLERY_LOGIN_MAX_ATTEMPTS XGALLERY_LOGIN_WINDOW_SECONDS)

MODE=install
case "${1:-}" in --check) MODE=check ;; --if-changed) MODE=changed ;; "") ;; *) echo "Unknown option: $1" >&2; exit 2 ;; esac

say() { echo -e "\033[1;33m[$NAME]\033[0m $*"; }
die() { say "$*"; exit 1; }
[ "$(id -u)" -eq 0 ] || [ -n "${XGALLERY_DRY:-}" ] || die "Run this as root."
command -v docker >/dev/null || die "Docker is not installed; this VPS runs Coolify, so something is wrong. Stopping."

# What the running container was built from: the app's tree and this script. Empty outside a git checkout.
build_key() {
  local tree
  tree="$(git -C "$DIR" rev-parse HEAD:apps/xgallery 2>/dev/null || true)"
  [ -n "$tree" ] || return 0
  printf '%s-%s\n' "$tree" "$(sha256sum "${BASH_SOURCE[0]}" | cut -c1-16)"
}
KEY="$(build_key)"
SHA="$(git -C "$DIR" rev-parse HEAD 2>/dev/null || true)"

if [ "$MODE" = changed ]; then
  # One run at a time, and nothing to do while the container runs what the checkout holds.
  [ -d "$STATE_DIR" ] || exit 0
  exec 9> "$STATE_DIR/update.lock"
  flock -n 9 || exit 0
  running="$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null || true)"
  have="$(docker inspect -f '{{index .Config.Labels "axf.xgallery.key"}}' "$NAME" 2>/dev/null || true)"
  if [ "$running" = true ] && [ -n "$KEY" ] && [ "$have" = "$KEY" ]; then exit 0; fi
  export AXF_DEPLOY_WHO="${AXF_DEPLOY_WHO:-update}"
  say "$(date -u +%Y-%m-%dT%H:%M:%SZ) apps/xgallery changed (or the container is not running): updating"
fi

# ---------------------------------------------------------------------------------------------------- checks

problems=0
fail() { say "NOT READY: $*"; problems=$((problems + 1)); }

# 1. Coolify's Traefik owns 80/443; the gallery sits behind it.
NET=""
if axf_coolify_proxy_running; then NET="$(axf_coolify_network)"; say "Coolify proxy is running (network $NET)."
else fail "Coolify's proxy (coolify-proxy) is not running. Start it in Coolify, then re-run."; fi

# 2. The app is in this checkout.
[ -f "$DIR/apps/xgallery/Dockerfile" ] && [ -f "$DIR/apps/xgallery/server/main.py" ] && [ -f "$DIR/apps/xgallery/package.json" ] \
  || fail "apps/xgallery is not complete in $DIR (Dockerfile, server/main.py, package.json). Update the checkout, then re-run."

# 3. The data store: its network, and this app's own address + token (given now, else install-data's file, else kept).
docker network inspect "$DATA_NET" >/dev/null 2>&1 || fail "The docker network $DATA_NET is not there. Run deploy/install-data.sh first."
DATA_URL="${AXF_DATA_URL:-}"; DATA_TOKEN="${AXF_DATA_TOKEN:-}"
[ -n "$DATA_URL" ] || DATA_URL="$(axf_env_value "$DATA_CONF/env/$NAME.env" AXF_DATA_URL)"
[ -n "$DATA_TOKEN" ] || DATA_TOKEN="$(axf_env_value "$DATA_CONF/env/$NAME.env" AXF_DATA_TOKEN)"
[ -n "$DATA_URL" ] || DATA_URL="$(axf_env_value "$ENV_FILE" AXF_DATA_URL)"
[ -n "$DATA_TOKEN" ] || DATA_TOKEN="$(axf_env_value "$ENV_FILE" AXF_DATA_TOKEN)"
if [ -n "$DATA_URL" ] && [ -n "$DATA_TOKEN" ]; then say "Data store: $DATA_URL (token found)."
else fail "No AXF_DATA_URL / AXF_DATA_TOKEN for the gallery. Re-run deploy/install-data.sh (it writes $DATA_CONF/env/$NAME.env), then re-run this."; fi

# 4. Secrets: given now, else kept. The signing secret is made on the first install; the owner's hash is Brett's.
declare -A VAL
for k in "${KEYS[@]}"; do
  VAL[$k]="${!k:-}"
  [ -n "${VAL[$k]}" ] || VAL[$k]="$(axf_env_value "$ENV_FILE" "$k")"
done
case "${VAL[XGALLERY_SECRET]}" in *$'\n'*) fail "XGALLERY_SECRET holds a line break." ;; esac
if [ -n "${VAL[XGALLERY_SECRET]}" ] && [ "${#VAL[XGALLERY_SECRET]}" -lt 16 ]; then fail "XGALLERY_SECRET is shorter than 16 characters."; fi
HAVE_HASH=1
if [ -z "${VAL[XGALLERY_OWNER_PASSWORD_HASH]}" ]; then HAVE_HASH=0; say "Owner password hash: not set yet (the image is built first; see below)."
else say "Owner password hash: set."; fi

# 5. DNS: reported, never changed here (the record was made once; see the header).
SERVER_IP="$(curl -fsS -4 --max-time 10 https://ifconfig.me 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}')"
DNS_IP="$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk 'NR==1{print $1}')"
if [ -n "$DNS_IP" ] && [ "$DNS_IP" = "$SERVER_IP" ]; then say "DNS: $DOMAIN -> $DNS_IP (this server)."
else say "DNS: $DOMAIN points to '${DNS_IP:-nothing}' but this server is ${SERVER_IP:-unknown}. HTTPS starts once the A record points here (the DNS step is in this script's header)."; fi

if [ "$problems" -gt 0 ]; then die "Not installing ($problems check(s) failed). Nothing was changed."; fi
if [ "$MODE" = check ]; then
  [ "$HAVE_HASH" = 1 ] || say "Still needed before the first start: XGALLERY_OWNER_PASSWORD_HASH (see this script's header)."
  say "Checks pass. Run without --check to install."
  exit 0
fi

# ---------------------------------------------------------------------------------------------------- install

# 1. The image. The running container is not touched until this has succeeded.
say "Building $IMAGE"
docker build -q -f "$DIR/apps/xgallery/Dockerfile" -t "$IMAGE" "$DIR" >/dev/null || die "docker build failed; the running container was left as it is."

# 2. The env file (0600 from the start). Empty values are left out, so the server's own defaults apply.
if [ -z "${VAL[XGALLERY_SECRET]}" ]; then
  VAL[XGALLERY_SECRET]="$(openssl rand -hex 32 2>/dev/null || head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  say "Made a new XGALLERY_SECRET (kept in $ENV_FILE)."
fi
mkdir -p "$STATE_DIR"; chmod 700 "$STATE_DIR"
(
  umask 077
  {
    echo "# Written by deploy/install-xgallery.sh. Root only (0600): handed to the container with --env-file, never copied elsewhere."
    for k in "${KEYS[@]}"; do [ -z "${VAL[$k]}" ] || printf '%s=%s\n' "$k" "${VAL[$k]}"; done
    printf 'AXF_DATA_URL=%s\nAXF_DATA_TOKEN=%s\n' "$DATA_URL" "$DATA_TOKEN"
    printf 'XGALLERY_PUBLIC_URL=https://%s\nPORT=%s\n' "$DOMAIN" "$PORT"
  } > "$ENV_FILE.tmp"
)
chmod 600 "$ENV_FILE.tmp"; mv -f "$ENV_FILE.tmp" "$ENV_FILE"

if [ "$HAVE_HASH" = 0 ]; then
  say "The image is built, but nobody could sign in: the owner's password hash is not set. Make it and pass it once:"
  say "  docker run --rm -it $IMAGE python -m server.routes.auth"
  say "  XGALLERY_OWNER_PASSWORD_HASH='<the line it printed>' bash $DIR/deploy/install-xgallery.sh"
  die "Not started. Nothing that was running has changed."
fi

# 3. The container: created on Coolify's network with its Traefik labels, joined to the data store's internal
#    network, then started (so the data store is reachable from the first request). No published port, no volume.
FROM_SHA="$(docker inspect -f '{{index .Config.Labels "axf.sha"}}' "$NAME" 2>/dev/null || true)"
RUN=(--name "$NAME" --restart unless-stopped --network "$NET" --env-file "$ENV_FILE"
  --security-opt no-new-privileges
  -l "axf.service=$NAME" -l "axf.sha=$SHA" -l "axf.xgallery.key=$KEY")
axf_router_labels RUN "$R" "$DOMAIN" "$PORT" "$NET"
axf_stop_container "$NAME"
docker create "${RUN[@]}" "$IMAGE" >/dev/null || die "docker create failed. Re-run once the cause is fixed (the old container is already stopped)."
docker network connect "$DATA_NET" "$NAME" >/dev/null || die "Could not join $NAME to the $DATA_NET network; not started."
docker start "$NAME" >/dev/null || die "docker start failed: docker logs $NAME"

# 4. The 5-minute check for a newer apps/xgallery in the checkout.
if [ -d "$CRON_DIR" ]; then
  printf '%s\n' "*/5 * * * * root bash $DIR/deploy/install-xgallery.sh --if-changed >> $LOG 2>&1" > "$CRON_DIR/$NAME"
  chmod 644 "$CRON_DIR/$NAME"
fi

# 5. Health, then the deploy log.
STATE=failed
for _ in $(seq 1 "$HEALTH_WAIT"); do
  if docker exec "$NAME" python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:$PORT/api/health', timeout=2)" >/dev/null 2>&1; then
    STATE=done; break
  fi
  sleep 1
done
[ -z "$SHA" ] || axf_deploy_log "$DEPLOY_LOG" "$TARGET" "$SHA" "" "$STATE" "$FROM_SHA"
[ "$STATE" = done ] || die "$NAME did not answer /api/health in ${HEALTH_WAIT}s: docker logs $NAME"
code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "https://$DOMAIN/api/health" 2>/dev/null || true)"
if [ "$code" = 200 ]; then say "Live at https://$DOMAIN"
else say "The container is healthy; https://$DOMAIN answered '${code:-nothing}' so far (the first certificate can take a minute)."; fi
