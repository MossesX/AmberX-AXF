#!/usr/bin/env bash
# One-shot VPS setup for the AXF Dev Console: the Python API + the React console + the server panel at
# https://console.amberxai.com (Debian/Ubuntu with Docker; run as root, e.g. from Hostinger's browser terminal).
#
#   curl -fsSL https://raw.githubusercontent.com/MossesX/AmberX-AXF/main/deploy/install-console.sh | bash
#   GITHUB_TOKEN=ghp_… DOMAIN=console.amberxai.com bash install-console.sh      # optional: token for CI artifact downloads
#
# What it does (safe to re-run):
#   1. clones / updates the repo into /opt/axf (the API runs installs and imports against this clone)
#   2. builds the one-container image from apps/console-web/server/Dockerfile (Node 22 + Python 3.12)
#   3. runs it as `axf-console` on Coolify's network behind Traefik (HTTPS via letsencrypt), or on port 7090 without Coolify
#   4. generates AXF_TOKEN (saved in /opt/axf/.axf-console/env) — needed by the panel for server control + terminal
#   5. installs a cron that pulls main every 5 minutes and rebuilds when it changed
#   6. puts the console behind axHub's sign-in wall (Traefik forwardAuth → https://axhub.amberxai.com/auth/verify)
#      once the hub can sign someone in; machines with the console token still reach /api and /mcp.
#      AXF_WALL=off bash install-console.sh   turns it off (saved; use it if the hub is down and you're locked out)
#      AXF_WALL=on  bash install-console.sh   always on (it also saves "on" by itself the first time the hub is ready)
#      AXF_WALL=auto bash install-console.sh  back to waiting for the hub (the default before the first success)
#      AXF_WALL_USERS=off|on bash install-console.sh   hub users (not admins) in the console: off = admins only (saved)
#
# Build watchdog (cron axf-build-watchdog), finding of Dec 6 2026. It logged no pass from Nov 30 to the hand run on
# Dec 5 because every watch in it was off or gone (sessions switched off Nov 21, rows switched off through the console
# API on Nov 29 9:48 PM ET, stale removed Nov 30) and its cron printed nothing when no watch ran. Kept: the rows watch
# only (stale UI Review, queue and merge-queue rows after a PR merged or a build was dropped; layer 2 does not do that).
# Removed from its pass: the sessions watch (builds@1 sessions; layer 2, deploy/watchdog, has every build session now).
# This script switches the rows watch on; the cron writes a pass line every minute and the phone gets one alert the
# first time a watch is skipped or fails.
set -euo pipefail

DOMAIN="${DOMAIN:-console.amberxai.com}"
REPO="${REPO:-https://github.com/MossesX/AmberX-AXF.git}"
BRANCH="${BRANCH:-main}"
NAME="${NAME:-axf-console}"
DIR="${DIR:-/opt/axf}"
PORT="${PORT:-7090}"
ENVF="$DIR/.axf-console/env"

say() { echo -e "\033[1;33m[axf]\033[0m $*"; }
[ "$(id -u)" -eq 0 ] || { echo "Run this as root."; exit 1; }
command -v docker >/dev/null || { say "Docker is required (Coolify installs it). Install Docker and re-run."; exit 1; }
command -v git >/dev/null || { apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git; }

# ---- 1. repo ----
if [ -d "$DIR/.git" ]; then
  say "Updating $DIR"; git -C "$DIR" fetch -q origin "$BRANCH" && git -C "$DIR" reset -q --hard "origin/$BRANCH"
else
  say "Cloning into $DIR"; git clone -q --branch "$BRANCH" "$REPO" "$DIR"
fi
mkdir -p "$DIR/.axf-console"
# Shared deploy helpers (Coolify run + labels, the axHub wall, auto-update): framework/deploy/axf-deploy.sh, from the
# clone just updated. Functions only; nothing runs until called below.
# shellcheck source=framework/deploy/axf-deploy.sh
. "$DIR/framework/deploy/axf-deploy.sh"

# ---- 2. secrets ----
# A token passed on the command line (AXF_TOKEN=… bash install-console.sh) replaces the saved one; otherwise the saved
# one (possibly reset from the panel or console settings) is kept.
ARG_AXF_TOKEN="${AXF_TOKEN:-}"
ARG_GITHUB_TOKEN="${GITHUB_TOKEN:-}"
if [ -f "$ENVF" ]; then
  # shellcheck disable=SC1090
  . "$ENVF"
fi
AXF_TOKEN="${ARG_AXF_TOKEN:-${AXF_TOKEN:-$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 32)}}"
# GITHUB_TOKEN lives in one root-only (0600) env file that the update script reads at run time, so no installed script
# carries it in its own text (Dec 1 2026: /usr/local/bin/axf-console-update had it in plain text). It comes from, in
# this order: the command line, the hub's .env (~/hub/.env), what an older install saved, what the file already holds.
TOKEN_ENV="${AXF_UPDATE_ENV:-/etc/axf/console-update.env}"
TOKEN_FROM="$(axf_token_env_file "$TOKEN_ENV" GITHUB_TOKEN "$ARG_GITHUB_TOKEN" "${AXF_HUB_ENV:-${HOME:-/root}/hub/.env}" "${GITHUB_TOKEN:-}")"
GITHUB_TOKEN="$(axf_env_value "$TOKEN_ENV" GITHUB_TOKEN)"
cat > "$ENVF" <<ENV
AXF_TOKEN=$AXF_TOKEN
GITHUB_TOKEN=$GITHUB_TOKEN
DOMAIN=$DOMAIN
ENV
chmod 600 "$ENVF"

# ---- 3. image ----
say "Building image (first build takes a few minutes: npm ci + pip)"
# Shared data (the root project.manifest.json's data.shared) lives in the hub's projects tree (axhub-projects@1):
#   /projects/amberx-axf/_data/<same path as in the repo>, on axHub's own Docker volume "axhub-projects"
# (Coolify → axHub → Persistent Storage, axHub deploy/coolify.md §5b). The console mounts the same volume.
# Until that volume exists, data stays in the legacy folder $PERSIST_DIR/amberx-axf.
PERSIST_DIR="${PERSIST_DIR:-/opt/axhub/persist}"
HUB_UID="${HUB_UID:-1000}"
# Undo of claude-fs@1 (Oct 18 2026): an install from that version may have moved live data into
# /Claude/projects/<project>/data on this VPS. Move it back, then remove /Claude if nothing else is left in it.
if [ -d /Claude/projects ] && ! mountpoint -q /Claude 2>/dev/null; then
  mkdir -p "$PERSIST_DIR"
  for d in /Claude/projects/*/data; do
    [ -d "$d" ] || continue
    p="$(basename "$(dirname "$d")")"; to="$PERSIST_DIR/$p"
    if [ -e "$to" ] && [ -n "$(ls -A "$to" 2>/dev/null)" ]; then say "kept $to; $d left in place for you to check"; continue; fi
    rmdir "$to" 2>/dev/null || true
    mv "$d" "$to" && say "moved $d back to $to"
  done
  find /Claude -depth -type d -empty -delete 2>/dev/null || true
  [ -d /Claude ] && say "/Claude still has files (left in place): $(find /Claude -type f | head -3 | tr '\n' ' ')" || say "removed the empty /Claude folder"
fi
docker build -q -f "$DIR/apps/console-web/server/Dockerfile" -t "$NAME:latest" "$DIR" >/dev/null

if [ -n "${AXHUB_PROJECTS_VOLUME:-}" ]; then VOL="$AXHUB_PROJECTS_VOLUME"
else
  VOLS="$(docker volume ls -q | grep -E '(^|[-_])axhub-projects$' || true)"
  if [ "$(printf '%s\n' "$VOLS" | grep -c .)" -gt 1 ]; then
    say "Several axhub-projects volumes: $(echo $VOLS). Set AXHUB_PROJECTS_VOLUME to the one axHub uses and re-run; keeping $PERSIST_DIR for now."
    VOL=""
  else VOL="$VOLS"; fi
fi
LEGACY="$PERSIST_DIR/amberx-axf"
if [ -n "$VOL" ]; then
  say "projects volume: $VOL → /projects (main copy of the shared data: /projects/amberx-axf/_data)"
  # The old console must not write the legacy folder while it is copied.
  docker stop -t 15 "$NAME" >/dev/null 2>&1 || true  # let the API shut down cleanly (alerts tell an unclean stop from a crash)
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  HELPER=(docker run --rm -v "$VOL":/projects -v "$DIR":/axf:ro -e AXF_DATA_DIR=/projects/amberx-axf/_data -e HUB_UID="$HUB_UID")
  [ -d "$LEGACY" ] && HELPER+=(-v "$LEGACY":/old:ro)
  # Once, without overwriting: copy the legacy folder in (marker only after a clean copy), seed what's missing from
  # the repo, then share the project's folders with the hub user ($HUB_UID): group $HUB_UID, setgid, group-writable.
  "${HELPER[@]}" --entrypoint sh "$NAME:latest" -c '
      set -e
      for d in _data _claude/memory _claude/instructions _claude/rules _claude/shared; do mkdir -p "/projects/amberx-axf/$d"; done
      mkdir -p /projects/_shared/_claude
      if [ -d /old ] && [ ! -e /projects/amberx-axf/_data/.legacy-copied ]; then
        { cp -a --update=none /old/. /projects/amberx-axf/_data/ 2>/dev/null || cp -a -n /old/. /projects/amberx-axf/_data/; } && touch /projects/amberx-axf/_data/.legacy-copied && echo "copied the legacy data folder in"
      fi
      node /axf/framework/cli/persist.mjs push | sed "s/^/  /"
      # files come and go while this runs (lock files, *.tmp of live writers): one that vanishes between the scan and
      # the chmod must not fail the update (Nov 19 2026: a removed agent-slots/state.lock stopped the console)
      chown -R "$HUB_UID:$HUB_UID" /projects/amberx-axf /projects/_shared 2>/dev/null || echo "some files changed while setting owners (skipped)"
      chown "$HUB_UID:$HUB_UID" /projects
      find /projects/amberx-axf /projects/_shared -type d -exec chmod 2775 {} + 2>/dev/null || echo "some folders changed while setting modes (skipped)"
      find /projects/amberx-axf /projects/_shared -type f -exec chmod ug+rw {} + 2>/dev/null || echo "some files changed while setting modes (skipped)"
    ' | sed 's/^/[axf] /'
  # Once copied, the legacy folder is renamed so nothing keeps writing a second, diverging copy (kept, not deleted).
  if [ -d "$LEGACY" ] && "${HELPER[@]}" --entrypoint sh "$NAME:latest" -c 'test -e /projects/amberx-axf/_data/.legacy-copied'; then
    mv "$LEGACY" "$LEGACY.moved-to-projects" && say "legacy folder kept as $LEGACY.moved-to-projects"
  fi
  DATA_ARGS=(-v "$VOL":/projects)
else
  [ -n "${AXHUB_PROJECTS_VOLUME:-}${VOLS:-}" ] || say "No axhub-projects volume yet (add it to axHub in Coolify: deploy/coolify.md §5b in the axHub repo); keeping $LEGACY"
  mkdir -p "$PERSIST_DIR"
  AXF_PERSIST_DIR="$PERSIST_DIR" node "$DIR/framework/cli/persist.mjs" push 2>/dev/null | sed 's/^/[axf] /' || say "node not on the host; the console seeds $LEGACY on first read"
  DATA_ARGS=(-v "$PERSIST_DIR":/persist -e AXF_PERSIST_DIR=/persist)
fi

# One-off fixes to the live shared data (idempotent; each only changes what still needs it), run in the console image
# against the same data the console will use.
docker run --rm -v "$DIR":/axf:ro "${DATA_ARGS[@]}" -e AXF_ROOT=/axf --entrypoint node "$NAME:latest" /axf/framework/cli/data-fixes.mjs 2>&1 | sed 's/^/[axf] /' || say "data fixes didn't run (the console still starts)"

# ---- 3c. plugin sidecars ----
# Container access plugin: the locked-down Docker socket proxy (never the raw socket in the console). Explicit, one plugin.
PLUGIN_ARGS=()
CA_HOST="$DIR/apps/console-web/plugins/container-access/deploy/host.sh"  # axf-plugin:container-access
[ -f "$CA_HOST" ] && { mapfile -t PLUGIN_ARGS < <(NAME="$NAME" bash "$CA_HOST" up) || say "Docker socket proxy didn't start"; }  # axf-plugin:container-access
CV_HOST="$DIR/apps/console-web/plugins/chat-viewer/deploy/host.sh"  # axf-plugin:chat-viewer
[ -f "$CV_HOST" ] && { mapfile -t CV_ARGS < <(bash "$CV_HOST" up) && PLUGIN_ARGS+=("${CV_ARGS[@]}") || say "Chat viewer mounts skipped"; }  # axf-plugin:chat-viewer
MT_HOST="$DIR/apps/console-web/plugins/maintenance/deploy/host.sh"  # axf-plugin:maintenance
[ -f "$MT_HOST" ] && { bash "$MT_HOST" up || say "Maintenance host part skipped"; }  # axf-plugin:maintenance
_PA=(); for a in "${PLUGIN_ARGS[@]}"; do [ -n "$a" ] && _PA+=("$a"); done; PLUGIN_ARGS=("${_PA[@]}")  # never pass an empty arg to docker run (it would be read as the image name)
# Sidecars of plugins whose folder is gone (label axf.plugin=<folder>) are removed; nothing is run for them.
for c in $(docker ps -aq --filter label=axf.plugin); do
  f="$(docker inspect -f '{{index .Config.Labels "axf.plugin"}}' "$c")"
  if [ -n "$f" ] && [ ! -d "$DIR/apps/console-web/plugins/$f" ]; then docker rm -f "$c" >/dev/null && say "removed the $f sidecar (plugin uninstalled)"; fi
done
for n in $(docker network ls -q --filter label=axf.plugin); do
  f="$(docker network inspect -f '{{index .Labels "axf.plugin"}}' "$n")"
  if [ -n "$f" ] && [ ! -d "$DIR/apps/console-web/plugins/$f" ]; then docker network rm "$n" >/dev/null 2>&1 || true; fi
done
for d in /etc/axf/plugins/*/; do
  if [ -d "$d" ] && [ ! -d "$DIR/apps/console-web/plugins/$(basename "$d")" ]; then rm -rf "$d"; fi
done

# ---- 4. container ----
axf_stop_container "$NAME"  # clean shutdown first (alerts: no false "unclean restart")
# the console reads what the host's headless runs and the watchdog leave (read-only) and hands watchdog passes to the host's cron
HL_DIR="${AXF_HEADLESS_DIR:-/var/tmp/axf-headless}"; mkdir -p "$HL_DIR"
COMMON=(-d --name "$NAME" --restart unless-stopped -v "$DIR":/axf -v "$HL_DIR":/var/tmp/axf-headless:ro -e AXF_WATCHDOG_HOST=request "${DATA_ARGS[@]}" -e AXF_ROOT=/axf -e AXF_STATE=/axf/.axf-console/state.json -e AXF_TOKEN="$AXF_TOKEN" -e GITHUB_TOKEN="$GITHUB_TOKEN" -e PORT="$PORT" -e AXF_GITHUB_REPO=MossesX/AmberX-AXF "${PLUGIN_ARGS[@]}")
# axf-data (deploy/install-data.sh): its URL + the console's service token, and the internal network after the start
AXF_DATA_ENV="${AXF_DATA_CONF:-/root/hub/data/axf-data/conf}/env/console.env"
[ -s "$AXF_DATA_ENV" ] && COMMON+=(--env-file "$AXF_DATA_ENV")
# The host services install with the console, and again whenever their files change (the stamp is the last commit that
# touched them), so a merge is all it takes. Every service starts in container mode: installed and idle until the
# migration moves it (deploy/host-services/migrate.mjs). AXF_HOST_SERVICES_INSTALL=off skips it.
HS_INSTALL="$DIR/deploy/install-host-services.sh"
if [ -f "$HS_INSTALL" ] && [ "${AXF_HOST_SERVICES_INSTALL:-on}" != off ] && command -v systemctl >/dev/null 2>&1 && [ "$(id -u)" = 0 ]; then
  HS_NOW="$(git -C "$DIR" log -1 --format=%H -- deploy/host-services deploy/install-host-services.sh framework/core/host-services.mjs 2>/dev/null || true)"
  if [ -n "$HS_NOW" ] && [ "$(cat /etc/axf-host/installed.rev 2>/dev/null || true)" != "$HS_NOW" ]; then
    if bash "$HS_INSTALL" >> /var/log/axf-host-install.log 2>&1; then echo "$HS_NOW" > /etc/axf-host/installed.rev; echo "host services: installed at ${HS_NOW:0:12}"
    else echo "host services: install failed (see /var/log/axf-host-install.log); the console keeps running every part itself"; fi
  fi
fi
# This run just moved the checkout (step 1): daemons the installer above did not restart, and whose own code changed
# since they started, are restarted now, one at a time (deploy/host-services/code-refresh.mjs).
[ -f "$DIR/deploy/host-services/code-refresh.mjs" ] && { node "$DIR/deploy/host-services/code-refresh.mjs" run --detach --from install-console || true; }
# host services (deploy/install-host-services.sh, HOST-SERVICES.md): the socket folder, the axf-host group (the socket's
# file mode is the auth) and AXF_HOST_API / the loopback fallback + token; nothing changes until that installer ran.
AXF_HOST_ENV="${AXF_HOST_CONSOLE_ENV:-/etc/axf-host/console.env}"
if [ -s "$AXF_HOST_ENV" ]; then
  HOST_GID="$(sed -n 's/^AXF_HOST_GID=//p' "$AXF_HOST_ENV" | head -1)"
  COMMON+=(-v /run/axf-host:/run/axf-host --env-file "$AXF_HOST_ENV" --add-host host.docker.internal:host-gateway)
  [ -n "$HOST_GID" ] && COMMON+=(--group-add "$HOST_GID")
fi
if axf_coolify_proxy_running; then
  say "Coolify proxy detected — publishing https://$DOMAIN behind Traefik"
  NET="$(axf_coolify_network)"
  R="axfconsole"
  # ---- 6. the wall (axHub sign-in, decision #77 in axHub) ----
  WALLF="$DIR/.axf-console/wall"
  axf_save_choice "$WALLF" "${AXF_WALL:-}"
  # "off" = no wall; "on" = always walled (written after the first time the hub could sign someone in, so a hub
  # outage blocks the console instead of opening it); nothing saved yet = wait until the hub is ready.
  WALL_HUB="${AXF_WALL_HUB:-https://axhub.amberxai.com}"
  WALL="$(axf_wall_mode "$WALLF" "$WALL_HUB")"
  WALL_ARGS=()
  if [ "$WALL" = "off" ]; then
    rm -f "$DIR/.axf-console/wall-waiting"
    say "Sign-in wall OFF (AXF_WALL=on bash install-console.sh turns it back on); the console uses its local settings, not the hub's look, until then"
  elif [ "$WALL" = "on" ]; then
    rm -f "$DIR/.axf-console/wall-waiting"
    say "Sign-in wall ON: browsers sign in at $WALL_HUB first (admins, plus users for what an admin granted them); the console token still works on /api and /mcp"
    say "  locked out because the hub is down? AXF_WALL=off bash $DIR/deploy/install-console.sh"
    # Plugins whose plugin.json says "wallUsers": true are open to every signed-in hub user (the plugin limits them);
    # everything else on the console needs a hub admin. The console trusts the wall's headers only with AXF_TRUST_WALL=1.
    USER_PATHS="$(axf_wall_plugin_user_paths "$DIR/apps/console-web/plugins")"
    # Signed-in hub *users* (not just admins) may open the whole console; the console itself decides what each
    # one may do (server/wall.py: page + read-only data + plugins an admin granted). AXF_WALL_USERS=off = admins only.
    axf_save_choice "$DIR/.axf-console/wall-users" "${AXF_WALL_USERS:-}"
    [ "$(cat "$DIR/.axf-console/wall-users" 2>/dev/null || echo on)" = "off" ] || USER_PATHS="/"
    # The hub signs who is signed in (X-Auth-Sig) with a secret both sides share, so nothing that reaches the console
    # without the proxy can claim to be signed in. Generated once here; copy it to the axHub app as AXHUB_WALL_SECRET.
    WSECF="$DIR/.axf-console/wall-secret"
    [ "$(axf_wall_secret "$WSECF" "${AXF_WALL_SECRET:-}")" = created ] && say "  made a wall secret: put it on the axHub app in Coolify as AXHUB_WALL_SECRET (view it with: cat $WSECF)"
    say "  until AXHUB_WALL_SECRET on the hub matches $WSECF, signed-in browsers still need the console token and hub users can't chat"
    WALL_ARGS=(-e AXF_TRUST_WALL=1 -e "AXF_WALL_SECRET=$(cat "$WSECF")" -e "AXF_WALL_HUB=$WALL_HUB")
    # Approve / Deny in the console (approvals-banner relay, Nov 7 2026): the console's own server-side axHub owner
    # sign-in, used when a browser's hub cookie doesn't reach the console. Kept in a root-only file, never in the repo;
    # AXF_HUB_RELAY_USER / AXF_HUB_RELAY_PASSWORD [/ AXF_HUB_RELAY_OWNERS] on one run save it.
    RELAYF="$DIR/.axf-console/hub-relay"
    if [ -n "${AXF_HUB_RELAY_USER:-}" ] && [ -n "${AXF_HUB_RELAY_PASSWORD:-}" ]; then
      ( umask 077; printf 'AXF_HUB_RELAY_USER=%s\nAXF_HUB_RELAY_PASSWORD=%s\nAXF_HUB_RELAY_OWNERS=%s\n' "$AXF_HUB_RELAY_USER" "$AXF_HUB_RELAY_PASSWORD" "${AXF_HUB_RELAY_OWNERS:-}" > "$RELAYF" )
    fi
    if [ -f "$RELAYF" ]; then
      while IFS= read -r line; do case "$line" in AXF_HUB_RELAY_USER=?*|AXF_HUB_RELAY_PASSWORD=?*|AXF_HUB_RELAY_OWNERS=?*) WALL_ARGS+=(-e "$line");; esac; done < "$RELAYF"
      say "  Approve / Deny in the console use the owner sign-in in $RELAYF when a browser's hub session doesn't reach the console"
    else
      say "  no owner sign-in for Approve / Deny yet: AXF_HUB_RELAY_USER=<hub admin> AXF_HUB_RELAY_PASSWORD=… bash $DIR/deploy/install-console.sh"
    fi
    axf_wall_labels WALL_ARGS "$R" "$(axf_wall_verify_url "$WALL_HUB" "$USER_PATHS")"
    [ -n "$USER_PATHS" ] && say "  hub users (not only admins) may use: $USER_PATHS"
  else
    touch "$DIR/.axf-console/wall-waiting"
    say "Sign-in wall waiting: $WALL_HUB has no sign-in yet (redeploy axHub and set AXHUB_ADMIN_PASSWORD); the 5-minute update turns it on"
  fi
  axf_coolify_run "$R" "$DOMAIN" "$PORT" "$NET" "$NAME:latest" "${COMMON[@]}" --network "$NET" "${WALL_ARGS[@]}"
  URL="https://$DOMAIN"
else
  say "No Coolify proxy — exposing port $PORT directly (put a reverse proxy with HTTPS in front before using the terminal remotely)"
  docker run "${COMMON[@]}" -p "$PORT:$PORT" "$NAME:latest" >/dev/null
  URL="http://$(curl -fsS -4 --max-time 10 https://ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}'):$PORT"
fi

docker network inspect axf-data >/dev/null 2>&1 && { docker network connect axf-data "$NAME" >/dev/null 2>&1 || true; }
[ -f "$CA_HOST" ] && NAME="$NAME" bash "$CA_HOST" attach  # axf-plugin:container-access

# ---- 5. auto-update ----
# Pull main every 5 minutes; re-run this installer when it changed, and also while the sign-in wall waits for the hub.
# Progress goes to update-status.json for the console's Activity banner. The script is root-only (0700) and carries no
# token: it reads GITHUB_TOKEN from $TOKEN_ENV (0600) when it runs and hands it to the installer through the
# environment. Nothing prints it.
AXF_UPDATE_PRELUDE="$(axf_update_env_prelude "$TOKEN_ENV" GITHUB_TOKEN)" \
AXF_UPDATE_DEPLOY="${AXF_DEPLOY_LOG:-$DIR/.axf-console/deploys/log.jsonl} console" \
# After every pull, changed or not: host daemons whose own code the pull changed are restarted, one at a time
# (deploy/host-services/code-refresh.mjs). A builds status commit or a web change restarts nothing.
AXF_UPDATE_AFTER_PULL="[ -f \"$DIR/deploy/host-services/code-refresh.mjs\" ] && node \"$DIR/deploy/host-services/code-refresh.mjs\" run --detach --from update-cron >/dev/null 2>&1 || true  # host daemons restart on new code" \
axf_update_script /usr/local/bin/axf-console-update "$DIR" "$BRANCH" /var/log/axf-console-update.log \
  "DOMAIN=\"$DOMAIN\" NAME=\"$NAME\" DIR=\"$DIR\" PORT=\"$PORT\" bash \"$DIR/deploy/install-console.sh\"" \
  "$DIR/.axf-console/update-status.json" "$DIR/.axf-console/wall-waiting"
# One run at a time (Nov 4 2026): a rebuild can take longer than 5 minutes under load, and stacked runs each rebuilt
# the image and restarted the console (five at once starved Docker and kept it down for about 12 minutes).
axf_cron_file axf-console "*/5 * * * * root flock -n /run/axf-console-update.lock /usr/local/bin/axf-console-update"
# Builds reconciler (orch-live-sync, Nov 3 2026): links open PRs and claude/* branches to their builds, records merges,
# lists orphans for the systems check; its store writes go live to main as status-only commits (builds-live.mjs).
axf_cron_file axf-builds-reconcile "*/10 * * * * root cd $DIR && node framework/cli/builds-reconcile.mjs --apply --brief >> /var/log/axf-builds-reconcile.log 2>&1"
# Build watchdog (build-watchdogs@1): one cron, every minute, for the Build orchestrator's watchdog.mjs. One watch is
# left in it, `rows`: rows left on a list after their PR merged or closed (UI Review items, the queue lists, the merge
# queue) are completed or removed, every 5 minutes by its own interval. Build sessions are not watched here any more:
# the layer-2 watchdog below has every one. The cron writes a pass line to its log every minute, and a watch that is
# skipped or fails alerts the phone once. Template deploy/cron/axf-build-watchdog. The older axf-stale-watchdog cron
# (the row cleaner on its own) is retired: its work is the `rows` watch.
rm -f /etc/cron.d/axf-stale-watchdog
axf_cron_file axf-build-watchdog "* * * * * root W=$DIR/apps/console-web/plugins/build-orchestrator/watchdog.mjs; [ -f \$W ] && cd $DIR && flock -n /run/axf-build-watchdog.lock timeout 600 node \$W cron >> /var/log/axf-build-watchdog.log 2>&1"  # axf-plugin:build-orchestrator
# The rows watch on (it was off from Nov 29 2026 with nothing saying so). Only what is off is switched, so a deploy
# with everything on writes nothing. If it cannot be switched the cron's own pass alerts the phone on its next minute.
BW_JS="$DIR/apps/console-web/plugins/build-orchestrator/watchdog.mjs"  # axf-plugin:build-orchestrator
if [ -f "${BW_JS:-}" ]; then
  BW_OFF="$(cd "$DIR" && node "$BW_JS" settings --json 2>/dev/null | grep -oE '"(enabled|rows\.enabled)": false' | grep -oE '[a-z.]*enabled' | sed 's/$/=on/' | tr '\n' ' ' || true)"
  if [ -n "${BW_OFF// /}" ]; then
    # shellcheck disable=SC2086
    (cd "$DIR" && node "$BW_JS" set $BW_OFF --by installer >/dev/null 2>&1) && say "build watchdog: switched on ($BW_OFF)" || say "build watchdog: could not switch on ($BW_OFF): node $BW_JS set $BW_OFF"
  fi
fi
# VPS reaper (vps-reaper@1, Nov 18 2026: the VPS cleans up its own ghosts): every 2 minutes finished claude -p processes,
# dead tmux axf-* sessions, ghost agent slots, ownerless heavy locks, leftover test servers and stale temp folders go.
# One source for the line: the template deploy/cron/axf-reaper.
axf_cron_file axf-reaper "$(grep -v '^#' "$DIR/deploy/cron/axf-reaper" | sed "s#__DIR__#$DIR#g")"
# Pipeline 2.0 (Brett, Nov 19 2026: fully autonomous, zero human intervention). One source for every line:
# deploy/watchdog/cron.mjs install. It writes the orchestrator tick (layer 1, every minute; replaces the old axf-pipeline
# dispatcher tick), the layer-2 watchdog (every minute: stuck statuses, dead sessions, usage limits, retried forward),
# the store audits (:17 and :47, one at a time, nice 19, main checkout only) and layer 3 (systemd timer, every 2 minutes:
# keeps the tick and layer 2 alive, alerts only when it cannot heal). It also removes the retired crons on every deploy
# so none comes back: axf-pipeline (old dispatcher), axf-auto-land (old push-banner lander) and axf-watchdog (old
# recovery watchdog, whose slot filling ran the old pipeline tick).
# The same install also checks the build watchdog's master switch (axf-build-watchdog above) and turns it on when off.
WD2_JS="$DIR/deploy/watchdog/cron.mjs"
rm -f /etc/cron.d/axf-pipeline /etc/cron.d/axf-auto-land /etc/cron.d/axf-watchdog
if [ -f "$WD2_JS" ]; then
  (cd "$DIR" && node "$WD2_JS" install --dir "$DIR") | sed 's/^/[axf] /' || say "watchdog schedules not in place or the build watchdog is off: node $WD2_JS install --dir $DIR"
  # the store audits run in the watchdog, not before every dispatch: point their build rules there (idempotent)
  (cd "$DIR" && node deploy/watchdog/audits.mjs handoff) >/dev/null 2>&1 || say "build rules not handed to the watchdog yet: node $DIR/deploy/watchdog/audits.mjs handoff"
fi
# The lander (lander@1, Pipeline 2.0, Brett Nov 18 2026: "absolutely no human intervention, ever"): a systemd service +
# timer, every minute: the one build at build-complete lands as one PR (or 2, 3+ over the size cap), main pulled in, CI
# once with the gate's build rules, merged; failures retry forward by themselves. It replaces the auto-lander@1 timer.
# Status: node deploy/lander/run.mjs status
axf_lander_install "$DIR" || echo "lander: not installed (see above)"  # axf-plugin:gate
# One build ID (build-id@1, Nov 30 2026): a build ID is made in one place, on this host, when a plan is created in Plan
# Studio. On every deploy: the expected-state watchdog's units (its timer every 20 minutes, restarted so a running one
# takes the period; it judges by build ID, with no allowed list) and the one-id migration (the store stamped once, a
# legacy record for every build that exists). Idempotent; never stops the deploy. The console itself was just started
# above on this code.
# The overnight check-in (deploy/claude-loop, in the repo since Dec 1 2026): a headless Claude session every 30
# minutes that checks the pipeline and repairs what it can; it never queues or starts a build. Its memory file and log
# live outside the checkout (~/hub/data/amberx-axf/claude-loop). A first install takes over the hand-made
# /root/claude-loop. Idempotent; never stops the deploy.
[ -f "$DIR/deploy/claude-loop/install.sh" ] && { bash "$DIR/deploy/claude-loop/install.sh" --dir "$DIR" | sed 's/^/[axf] /' || say "overnight check-in not installed: bash $DIR/deploy/claude-loop/install.sh --dir $DIR"; }
# The gate drill (gate-drill@1, deploy/gate-drill): a nightly timer that proves every pipeline gate still catches what
# it must, in a sandbox (never the live store); one phone alert only when a gate is missed. The installer also removes
# the hand-made /root/gate-drill.mjs it replaces. Idempotent; never stops the deploy.
[ -f "$DIR/deploy/gate-drill/install.sh" ] && { bash "$DIR/deploy/gate-drill/install.sh" --dir "$DIR" | sed 's/^/[axf] /' || say "gate drill not installed: bash $DIR/deploy/gate-drill/install.sh --dir $DIR"; }
# The pipeline status writer (pipeline-snapshot@1, deploy/pipeline-status): every minute the VPS writes one snapshot of
# the whole pipeline (stages, slot lanes, the active build, gates, held / stopped / failed) into the hub data folder; the
# console serves it as GET /api/pipeline/status. Read-only on the pipeline. Idempotent; never stops the deploy.
[ -f "$DIR/deploy/pipeline-status/install.sh" ] && { bash "$DIR/deploy/pipeline-status/install.sh" --dir "$DIR" | sed 's/^/[axf] /' || say "pipeline status not installed: bash $DIR/deploy/pipeline-status/install.sh --dir $DIR"; }
[ -f "$DIR/deploy/build-id/install.sh" ] && { bash "$DIR/deploy/build-id/install.sh" --dir "$DIR" | sed 's/^/[axf] /' || say "one build ID not installed: bash $DIR/deploy/build-id/install.sh --dir $DIR"; }
# Rotated Claude tokens (refresh-token-save, Nov 6 2026): the live login's renewals reach its saved copy within a minute,
# and pairs AI keys renews reach the host's logins. Builds' own copies save back by themselves (claude-headless.sh).
axf_cron_file axf-claude-token-save "* * * * * root T=$DIR/deploy/claude-token-save.mjs; [ -f \$T ] && flock -n /run/axf-claude-token-save.lock node \$T sweep >> /var/log/axf-claude-token-save.log 2>&1"
# Nightly deploy (Brett, Nov 2026): this ticks every minute; deploy/console-nightly.mjs waits for the set time in New York
# (Claude settings nightly.enabled / nightly.time) and deploys once a night when code on main changed.
axf_cron_file axf-console-nightly "* * * * * root N=$DIR/deploy/console-nightly.mjs; [ -f \$N ] && DIR=$DIR NAME=$NAME flock -n /run/axf-console-nightly.lock node \$N run >> /var/log/axf-console-nightly.log 2>&1"
# Host report for the console's systems check (mosh, Claude Code, cron, Docker…): every 15 minutes, report only.
axf_cron_file axf-doctor "*/15 * * * * root DIR=$DIR NAME=$NAME bash $DIR/deploy/console-doctor.sh --report >/dev/null 2>&1"
DIR="$DIR" NAME="$NAME" bash "$DIR/deploy/console-doctor.sh" --report </dev/null || true

# deploy-log@1: what is live on the console now (Shipped features dates features from it)
axf_deploy_log "${AXF_DEPLOY_LOG:-$DIR/.axf-console/deploys/log.jsonl}" console "$(git -C "$DIR" rev-parse HEAD 2>/dev/null || true)"

sleep 3
docker ps --filter "name=^$NAME$" --format '{{.Names}} is {{.Status}}' | sed 's/^/[axf] /'
SERVER_IP="$(curl -fsS -4 --max-time 10 https://ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')"
DNS_IP="$(getent hosts "$DOMAIN" | awk '{print $1}' | tail -n1 || true)"
[ "$DNS_IP" = "$SERVER_IP" ] || say "DNS: point an A record for $DOMAIN at $SERVER_IP (currently '${DNS_IP:-unset}'); HTTPS starts working once it resolves."
say "Dev Console:   $URL"
say "Server panel:  $URL/panel"
say "Setup check:   bash $DIR/deploy/console-doctor.sh   (fixes host issues the console banner lists)"
# Never print the token itself: this runs every 5 minutes into /var/log/axf-console-update.log (Oct 21 2026).
say "AXF_TOKEN:     ${AXF_TOKEN:0:4}…   (saved in $ENVF; view it with: cat $ENVF; a signed-in hub admin doesn't need it)"
if [ -n "$GITHUB_TOKEN" ]; then say "GITHUB_TOKEN:  set (from: $TOKEN_FROM; kept in $TOKEN_ENV, root only; the update script reads it from there)"
else say "Tip: put GITHUB_TOKEN=ghp_… in ~/hub/.env (or re-run with it) for one-click APK / Maven downloads from CI."; fi
