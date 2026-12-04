#!/usr/bin/env bash
# X Gallery mockup at demo.amberxai.com: one-time VPS setup (run as root from a checkout of AmberX-AXF; safe to re-run).
#
#   bash deploy/xgallery-mockup/install.sh             check, then switch demo.amberxai.com to the mockup
#   bash deploy/xgallery-mockup/install.sh --check     only the checks (archive, branch, proxy, DNS); changes nothing
#   bash deploy/xgallery-mockup/install.sh --log-only  append the deploy-log@1 record for what is live (the 2-minute
#                                                      pull runs this when a new build arrived)
#
# What it does:
#   - serves the prebuilt `xgallery-mockup-site` branch (published by .github/workflows/xgallery-mockup.yml) from
#     $WEBROOT through a small nginx:alpine container on Coolify's network, behind Coolify's Traefik (Traefik owns
#     80/443 and issues the certificate; this never starts anything on the host's 80/443)
#   - pulls that branch every 2 minutes (files are served live from $WEBROOT; the container is not restarted)
#   - replaces the old AmberX demo page (/opt/axp-demo/html, Sep 13 2026) as what demo.amberxai.com serves
#
# What it refuses to do:
#   - switch before the old page is archived: the repo $ARCHIVE_REPO must exist and hold every file of $OLD_DIR
#     (compared by content). Archive it first, then re-run.
#   - touch the old folder: $OLD_DIR (and the rest of /opt/axp-demo) stays on disk as it is.
#   - run without Coolify's proxy (no host nginx, no certbot).
#
# Roll back: docker rm -f xgallery-mockup; rm -f /etc/cron.d/xgallery-mockup. Old routes this script parked are
# listed in $STATE_DIR/parked.txt (rename them back to *.yaml / docker start the containers).
set -euo pipefail

DIR="${AXF_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
# shellcheck source=framework/deploy/axf-deploy.sh
. "$DIR/framework/deploy/axf-deploy.sh"

DOMAIN="${DOMAIN:-demo.amberxai.com}"
REPO="${REPO:-https://github.com/MossesX/AmberX-AXF.git}"
BRANCH="${BRANCH:-xgallery-mockup-site}"
NAME="${NAME:-xgallery-mockup}"
TARGET="xgallery-mockup"                                   # deploy-log@1 target (framework/core/deploy-log.mjs)
WEBROOT="${WEBROOT:-/var/www/$NAME}"
STATE_DIR="${STATE_DIR:-/etc/$NAME}"
OLD_DIR="${OLD_DIR:-/opt/axp-demo/html}"
ARCHIVE_REPO="${ARCHIVE_REPO:-MossesX/axp-demo-archive}"
DYNAMIC_DIR="${DYNAMIC_DIR:-/data/coolify/proxy/dynamic}"
DEPLOY_LOG="${AXF_DEPLOY_LOG:-$DIR/.axf-console/deploys/log.jsonl}"
LOG="/var/log/$NAME-update.log"
R="xgmock"                                                 # Traefik router name

MODE=install
case "${1:-}" in --check) MODE=check ;; --log-only) MODE=log ;; "") ;; *) echo "Unknown option: $1" >&2; exit 2 ;; esac

say() { echo -e "\033[1;33m[$NAME]\033[0m $*"; }
die() { say "$*"; exit 1; }
[ "$(id -u)" -eq 0 ] || die "Run this as root."

# The main commit a site build came from (the workflow writes it into the build commit's message), else ''.
build_sha() { git -C "$WEBROOT" log -1 --format=%s 2>/dev/null | grep -oE '[0-9a-f]{7,40}$' || true; }

if [ "$MODE" = log ]; then
  sha="$(build_sha)"
  [ -n "$sha" ] && axf_deploy_log "$DEPLOY_LOG" "$TARGET" "$sha" "${AXF_DEPLOY_WHO:-update}" "done" "${2:-}"
  exit 0
fi

# ---------------------------------------------------------------------------------------------------- checks

problems=0
fail() { say "NOT READY: $*"; problems=$((problems + 1)); }

# 1. Coolify's Traefik owns 80/443; the mockup sits behind it (never a second web server on those ports).
command -v docker >/dev/null || die "Docker is not installed; this VPS runs Coolify, so something is wrong. Stopping."
if axf_coolify_proxy_running; then NET="$(axf_coolify_network)"; say "Coolify proxy is running (network $NET)."
else fail "Coolify's proxy (coolify-proxy) is not running. Start it in Coolify, then re-run."; fi

# 2. The build branch exists (the workflow has published at least once).
if git ls-remote --exit-code --heads "$REPO" "$BRANCH" >/dev/null 2>&1; then say "Branch $BRANCH is published."
else fail "Branch $BRANCH is not on $REPO yet. Run the 'Build and publish the X Gallery mockup' workflow (or merge the mockup to main), then re-run."; fi

# 3. The old page is archived: $ARCHIVE_REPO exists and holds every file of $OLD_DIR (same bytes, any path).
archive_check() {
  local tok="${GITHUB_TOKEN:-}" tmp missing=0 f h
  [ -n "$tok" ] || tok="$(node "$DIR/framework/cli/github-token.mjs" token 2>/dev/null || true)"
  tmp="$(mktemp -d)"
  # The token goes in through git's environment config (never in argv, a file or the log).
  if [ -n "$tok" ]; then
    export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="http.https://github.com/.extraheader"
    GIT_CONFIG_VALUE_0="Authorization: Basic $(printf 'x-access-token:%s' "$tok" | base64 -w0)"; export GIT_CONFIG_VALUE_0
  fi
  if ! GIT_TERMINAL_PROMPT=0 git clone -q --depth 1 "https://github.com/$ARCHIVE_REPO.git" "$tmp/a" >/dev/null 2>&1; then
    unset GIT_CONFIG_COUNT GIT_CONFIG_KEY_0 GIT_CONFIG_VALUE_0; rm -rf "$tmp"
    fail "The archive repo $ARCHIVE_REPO does not exist (or this server can't read it). Create it and push the files of $OLD_DIR to it, then re-run."
    return
  fi
  unset GIT_CONFIG_COUNT GIT_CONFIG_KEY_0 GIT_CONFIG_VALUE_0
  (cd "$tmp/a" && git ls-files -z | xargs -0 -r sha256sum | awk '{print $1}' | sort -u) > "$tmp/have"
  [ -d "$OLD_DIR" ] || { rm -rf "$tmp"; fail "The old folder $OLD_DIR is not on this server; nothing to compare the archive with."; return; }
  while IFS= read -r -d '' f; do
    h="$(sha256sum "$f" | awk '{print $1}')"
    grep -qx "$h" "$tmp/have" || { [ "$missing" -lt 10 ] && say "  not in the archive: ${f#"$OLD_DIR"/}"; missing=$((missing + 1)); }
  done < <(find "$OLD_DIR" -type f -print0)
  rm -rf "$tmp"
  if [ "$missing" -eq 0 ]; then say "Archive $ARCHIVE_REPO holds every file of $OLD_DIR."
  else fail "$missing file(s) of $OLD_DIR are not in $ARCHIVE_REPO. Push them there, then re-run."; fi
}
archive_check

# 4. DNS: demo.amberxai.com points at this server (logged; a wrong record only delays the certificate).
SERVER_IP="$(curl -fsS -4 --max-time 10 https://ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')"
DNS_IP="$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk 'NR==1{print $1}')"
if [ -n "$DNS_IP" ] && [ "$DNS_IP" = "$SERVER_IP" ]; then say "DNS: $DOMAIN -> $DNS_IP (this server)."
else say "DNS: $DOMAIN points to '${DNS_IP:-nothing}' but this server is $SERVER_IP. Fix the A record in Hostinger; HTTPS starts once it points here."; fi

if [ "$problems" -gt 0 ]; then die "Not switching demo.amberxai.com ($problems check(s) failed). Nothing was changed."; fi
if [ "$MODE" = check ]; then say "All checks pass. Run without --check to switch."; exit 0; fi

# ---------------------------------------------------------------------------------------------------- switch

mkdir -p "$STATE_DIR"

# 1. Site files: a shallow clone of the build branch.
if [ -d "$WEBROOT/.git" ]; then
  say "Updating $WEBROOT"
  git -C "$WEBROOT" fetch -q --depth 1 origin "$BRANCH"
  git -C "$WEBROOT" reset -q --hard "origin/$BRANCH"
else
  say "Downloading the mockup into $WEBROOT"
  rm -rf "$WEBROOT"
  git clone -q --depth 1 --branch "$BRANCH" "$REPO" "$WEBROOT"
fi
[ -f "$WEBROOT/index.html" ] || die "$BRANCH has no index.html. Not switching."

# 2. Park whatever else routes demo.amberxai.com (old Traefik files, old containers). Parked, never deleted.
: > "$STATE_DIR/parked.txt.new"
if [ -d "$DYNAMIC_DIR" ]; then
  for f in "$DYNAMIC_DIR"/*.yaml "$DYNAMIC_DIR"/*.yml; do
    [ -f "$f" ] || continue
    if grep -q "Host(\`$DOMAIN\`)" "$f"; then
      mv "$f" "$f.parked-$NAME"; echo "file $f" >> "$STATE_DIR/parked.txt.new"; say "Parked old route file $f"
    fi
  done
fi
for c in $(docker ps --format '{{.Names}}'); do
  [ "$c" = "$NAME" ] && continue
  if docker inspect "$c" --format '{{json .Config.Labels}}' | grep -q "Host(\`$DOMAIN\`)"; then
    docker stop -t 15 "$c" >/dev/null; docker update --restart=no "$c" >/dev/null 2>&1 || true
    echo "container $c" >> "$STATE_DIR/parked.txt.new"; say "Stopped old container $c (kept, not removed)"
  fi
done
cat "$STATE_DIR/parked.txt.new" >> "$STATE_DIR/parked.txt"; rm -f "$STATE_DIR/parked.txt.new"

# 3. The container: nginx:alpine on Coolify's network, files read-only from $WEBROOT; Traefik routes $DOMAIN to it.
cat > "$STATE_DIR/default.conf" <<'NGINX'
server {
    listen 80;
    server_name _;
    root /usr/share/nginx/html;
    index index.html;
    location ~ /\.git { deny all; return 404; }
    location / { try_files $uri $uri/ /index.html; }
    location /assets/ { expires 1y; add_header Cache-Control "public, immutable"; try_files $uri =404; }
    location = /index.html { add_header Cache-Control "no-cache"; }
    gzip on;
    gzip_types text/css application/javascript application/json image/svg+xml;
}
NGINX
axf_stop_container "$NAME"
axf_coolify_run "$R" "$DOMAIN" 80 "$NET" nginx:alpine -d --name "$NAME" --restart unless-stopped --network "$NET" \
  -v "$WEBROOT":/usr/share/nginx/html:ro -v "$STATE_DIR/default.conf":/etc/nginx/conf.d/default.conf:ro \
  || die "docker run failed; the old page's folder is untouched."

# 4. The 2-minute pull: new build → files change in place; the deploy is logged (deploy-log@1).
AXF_UPDATE_DEPLOY="$DEPLOY_LOG $TARGET" \
  axf_update_script "/usr/local/bin/$NAME-update" "$WEBROOT" "$BRANCH" "$LOG" \
  "bash \"$DIR/deploy/xgallery-mockup/install.sh\" --log-only \"\$before\"" "$STATE_DIR/update.json"
axf_cron_file "$NAME" "*/2 * * * * root /usr/local/bin/$NAME-update >/dev/null 2>&1"

sleep 2
docker ps --filter "name=^$NAME$" --format '{{.Names}} is {{.Status}}' | sed "s/^/[$NAME] /"
code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "https://$DOMAIN/" 2>/dev/null || true)"
if [ "$code" = 200 ]; then
  axf_deploy_log "$DEPLOY_LOG" "$TARGET" "$(build_sha)"
  say "Live at https://$DOMAIN ($OLD_DIR kept on disk, archived in $ARCHIVE_REPO)."
else
  say "Container is up; https://$DOMAIN answered '${code:-nothing}' so far (the first certificate can take a minute). Re-run --check later."
  axf_deploy_log "$DEPLOY_LOG" "$TARGET" "$(build_sha)"
fi
