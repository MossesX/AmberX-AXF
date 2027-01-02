#!/usr/bin/env bash
# The AmberX shell at devconsole.amberxai.com: install or update its own container (run as root from a checkout of
# AmberX-AXF; safe to re-run, every step is idempotent). The old console (container axf-console, console.amberxai.com,
# deploy/install-console.sh) is a different container on a different host name: this script never stops, rebuilds,
# reconfigures or reads data from it, and shares no router, image, volume or database with it.
#
#   sudo bash deploy/install-devconsole.sh               check, build the image, (re)start the container, log the deploy
#   sudo bash deploy/install-devconsole.sh --check       only the checks (proxy, database, wall, DNS, and, when the
#                                                        container runs, who it lets in); changes nothing
#   sudo bash deploy/install-devconsole.sh --if-changed  the 5-minute cron: the same as an install, but only when the
#                                                        shell, its host or this script changed since the running container
#
# What it does:
#   1. builds devconsole:latest from apps/devconsole/Dockerfile (context: the repo root): the shell and every engine
#      of framework/core bundled with its small Node host (apps/devconsole/server), one process on :7310
#   2. makes the shell's own database once: role `amberx` and database `amberx` in the data container's Postgres
#      ($DB, the one axHub's data lives in), with a password made here, and sets up its walls on every install
#      (framework/core/amberx-db-schema.sql, as the Postgres admin): a schema and a role per app and plugin; the
#      login can only call the installer's functions. Nothing in the console's database is read or changed.
#      Once per database it also hands everything the console has to the owner's own account: a backup, a rehearsal
#      on a copy, then the hand-over while the container is stopped for the swap (deploy/devconsole-own.mjs).
#   3. keeps the two secrets in $STATE_DIR/env (root only, 0600): the database address and axHub's wall secret
#   4. runs the container `devconsole` on Coolify's network behind Coolify's Traefik (https://$DOMAIN, http→https
#      redirect, Let's Encrypt) and behind axHub's sign-in wall (every path; anybody signed in on axHub gets as far
#      as the host, which works out who it is: a hub admin is the owner, every other hub account a user who gets
#      nothing but a page saying AmberX is not ready for them; amberx-accounts@1), joined to the internal
#      `axf-data` network for Postgres. No published port, no volume, a read-only file system, no capabilities: the
#      container cannot store anything, so everything the shell saves is a row in Postgres.
#   5. waits for /api/health, proves a signed hub admin gets in, a signed-out caller does not and a signed-in user
#      gets only the "not ready" page, then appends one deploy-log@1
#      record (target devconsole)
#   6. installs /etc/cron.d/devconsole: every 5 minutes, re-run with --if-changed (the checkout itself is kept current
#      by the console's update script; this never pulls)
#      and /etc/cron.d/devconsole-land: every 5 minutes, the landing tick (deploy/devconsole-land.mjs --tick), which
#      turns a landing asked in the selection matrix into a pull request and never merges anything itself
#      and /etc/cron.d/devconsole-pipeline: every 2 minutes, on the odd minutes, one pass of the pipeline's driver on
#      this host. The old pipeline's line runs on the even minutes and shares the driver's lock, so the two never
#      start together, and a pass waits up to 45 seconds for the lock before it starts
#      and /etc/cron.d/devconsole-build-studio-copy: every 5 minutes until the switch, Build Studio's store read from
#      the old one into this console (deploy/build-studio-copy.mjs; it only reads the old rows, and removes itself)
#      and /etc/cron.d/devconsole-switch: every minute, one look of the switch from the old pipeline and back
#      (deploy/devconsole-switch.mjs tick). It acts only when Brett asked for the switch in the console
#      and, in the same file, one look of the proof build that follows a switch (deploy/devconsole-prove.mjs tick):
#      it only reads the build and says how far it is
#      (apps/devconsole/plugins/pipeline/drive.py pass: git worktrees, gh and the headless Claude runs are the
#      host's, the container has none). The driver does nothing until the Pipeline plugin is switched on in the
#      console, and nothing while Build Studio's driver is off there or the old pipeline is still on: only one
#      pipeline ever runs. It asks the console inside its own container (docker exec), so the wall secret never
#      leaves it. The line removes its own file once the plugin folder is gone. The sandbox never gets it.
#      and /etc/cron.d/devconsole-phone: every minute, the carrier of the console's phone notices
#      (deploy/devconsole-phone.mjs loop: four passes 15 seconds apart). The console can reach nothing outside, so a
#      build waiting for an answer, a step over its time cap, a stuck step, a failure and a landing wait there as
#      rows; the carrier takes them and sends each to the paired phone through axHub's phone service, with this
#      host's own hub token ($STATE_DIR/phone.env, else the pipeline's env file). The sandbox never gets it.
#   6b. connects the console to axHub as its own service (amberx-mcp@1): makes a token once, hands it to the
#      container (AMBERX_MCP_TOKEN in $STATE_DIR/env) and writes it, root only, to $STATE_DIR/axhub.env, the file
#      axHub reads it from (deploy/axhub/devconsole.downstream.json names the address, that file, every tool and
#      which ones are held or asked about). axHub reaches the container by name on Coolify's network; from outside
#      the wall is still in front of /mcp. The sandbox gets no token: nothing of it is offered to the hub.
#   7. runs the file service beside it (amberx-files@1, container `$NAME-files`, services/amberx-files/Dockerfile):
#      the bytes of every app's and plugin's photos, videos and files, on a folder of this server mounted into that
#      container only ($FILES_DIR, /var/lib/$NAME-files). It is on the internal `axf-data` network with no published
#      port and no route from outside, read-only except for that folder, and shares one secret with the shell's host
#      (made here, kept in the two env files). The shell's own container still has no volume. It is restarted only
#      when the service itself changed, so an update of the shell does not cut an upload off.
#      and /etc/cron.d/$NAME-files: every night, deploy/amberx-files-backup.sh (the records and the files together,
#      the newest 7 kept in $FILES_BACKUPS as hard links: a file that did not change takes no room twice).
#   8. runs the RunPod app's browser service beside it (runpod-browser-host@1, container `$NAME-browser`,
#      services/runpod-browser/Dockerfile): one real Chromium per person for the Website tab. It publishes no port
#      (Traefik owns 80/443): the shell's host reaches it by name on the internal network `$NAME-browser` (made
#      `--internal`, the two containers alone on it), and the service gets out to the sites on its list through a
#      network of its own (`$NAME-browser-out`, nothing else on it). Capped: $BROWSER_MEMORY memory (no swap),
#      $BROWSER_CPUS CPUs, $BROWSER_PIDS processes, read-only with a $BROWSER_TMP tmpfs for the profiles while a browser
#      runs, all capabilities dropped, no new privileges. It shares one secret with the host (made here, kept in the
#      two env files) and asks the host, on the host's own callback port $BROWSER_CB_PORT (never routed by Traefik),
#      for the profile key and the sealed sign-ins, both kept in axHub's Postgres. It is rebuilt and restarted only
#      when services/runpod-browser or its limits changed (the --if-changed cron checks it too), so an update of the
#      shell does not close Brett's browser. DEVCONSOLE_BROWSER=off leaves it out (and removes a running one).
# The old container keeps serving until the new image has built; a failed build changes nothing.
#
# Environment (names only; no value is ever written to the repo, the log, the image or the container's labels):
#   AXF_WALL=off|on        off = no sign-in wall in front (saved). The host then lets nobody in: it trusts only the
#                          hub's signed headers, so only /api/health answers. on = back to the wall (the default).
#   AXF_WALL_USERS=on|off  on (the default) = the wall passes every signed-in hub account on to the host. off = hub
#                          admins only, as before (the sandbox runs with off: nothing unmerged is shown to a user).
#   AXF_WALL_HUB           the hub that signs people in (https://axhub.amberxai.com)
#   AXF_WALL_SECRET        replaces the saved wall secret. Not given: the hub's secret is read from the copy the old
#                          console keeps ($DIR/.axf-console/wall-secret, read only), else what was saved before.
#   DEVCONSOLE_STATE_DIR (/etc/devconsole)  DEVCONSOLE_CRON_DIR (/etc/cron.d)  AXF_DATA_NET (axf-data)
#   DEVCONSOLE_BROWSER=on|off (on)  the RunPod app's browser service (step 8); DEVCONSOLE_BROWSER_MEMORY (2g),
#   DEVCONSOLE_BROWSER_CPUS (1.5), DEVCONSOLE_BROWSER_PIDS (256), DEVCONSOLE_BROWSER_TMP (512m) its limits
#   DEVCONSOLE_PIPELINE_LOCK_WAIT (45)  seconds a pipeline pass waits for the one-pass lock (AXF_PIPELINE_LOCK)
#   AXF_DATA_DB (axf-data-db)  AXF_DATA_PG_ADMIN (axf)  AXF_DEPLOY_LOG
#   The sandbox (sandbox.amberxai.com) is this same script run by deploy/install-sandbox.sh from a test copy of the
#   repo, with its own names: DOMAIN, NAME, DEVCONSOLE_TARGET, DEVCONSOLE_ROUTER, DEVCONSOLE_PG_ROLE,
#   DEVCONSOLE_PG_DATABASE (a database of its own), DEVCONSOLE_CRON=off (its own tick runs it) and AMBERX_SANDBOX=1
#   (written to its env file, so the shell's `amberx.host` says it is the sandbox). Run as plain
#   install-devconsole.sh, every one of them is the live default.
#
# DNS (done once, Dec 22 2026; nothing to do on a re-run): A record `devconsole` → 31.97.13.252 (the VPS), TTL 300, in
# the amberxai.com zone at Hostinger. Should the record ever have to be made again: the Hostinger connector,
# `dns_records_list` first, `dns_records_update` with `overwrite: false` (nothing else in the zone is touched), read
# the zone back, then one line in the DNS log on axHub (project `shared`, area `data`, path `dns/log.md`). This script
# only reads DNS: it reports where $DOMAIN points and never changes a record.
#
# Roll back:
#   docker rm -f devconsole devconsole-files devconsole-browser; docker network rm devconsole-browser devconsole-browser-out; rm -f /etc/cron.d/devconsole /etc/cron.d/devconsole-land /etc/cron.d/devconsole-files /etc/cron.d/devconsole-pipeline /etc/cron.d/devconsole-phone /etc/cron.d/devconsole-build-studio-copy /etc/cron.d/devconsole-switch
#   ($STATE_DIR, the `amberx` database (the sealed sign-ins are rows in it) and the files in /var/lib/devconsole-files are kept)
set -euo pipefail

DIR="${AXF_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
# shellcheck source=framework/deploy/axf-deploy.sh
. "$DIR/framework/deploy/axf-deploy.sh"

DOMAIN="${DOMAIN:-devconsole.amberxai.com}"
NAME="${NAME:-devconsole}"
TARGET="${DEVCONSOLE_TARGET:-devconsole}"                   # deploy-log@1 target (framework/core/deploy-log.mjs)
R="${DEVCONSOLE_ROUTER:-devconsole}"                        # Traefik router name
PORT=7310
IMAGE="$NAME:latest"
STATE_DIR="${DEVCONSOLE_STATE_DIR:-/etc/$NAME}"
ENV_FILE="$STATE_DIR/env"
WALL_FILE="$STATE_DIR/wall"
CRON_DIR="${DEVCONSOLE_CRON_DIR:-/etc/cron.d}"
DATA_NET="${AXF_DATA_NET:-axf-data}"
DB="${AXF_DATA_DB:-axf-data-db}"
PG_ADMIN="${AXF_DATA_PG_ADMIN:-axf}"
PG_ROLE="${DEVCONSOLE_PG_ROLE:-amberx}"
PG_DATABASE="${DEVCONSOLE_PG_DATABASE:-amberx}"
case "$PG_ROLE$PG_DATABASE" in *[!a-z0-9_]*) echo "DEVCONSOLE_PG_ROLE / DEVCONSOLE_PG_DATABASE are lower case letters, digits and _" >&2; exit 2 ;; esac
FILES_NAME="$NAME-files"                                     # the file service (amberx-files@1), internal network only
FILES_IMAGE="$FILES_NAME:latest"
FILES_PORT=7311
FILES_DIR="${DEVCONSOLE_FILES_DIR:-/var/lib/$FILES_NAME}"           # the bytes: mounted into the file service only
FILES_BACKUPS="${DEVCONSOLE_FILES_BACKUPS:-/var/lib/$FILES_NAME-backups}"   # same disk as $FILES_DIR (hard links)
FILES_ENV="$STATE_DIR/files-env"
BROWSER_NAME="$NAME-browser"                                 # the RunPod app's browser service, internal network only
BROWSER_IMAGE="$BROWSER_NAME:latest"
BROWSER_PORT=7320                                            # the service's port, on the internal network only
BROWSER_CB_PORT=7312                                         # the host's callbacks for the service (key, vault): never routed
BROWSER_NET="$NAME-browser"                                  # --internal: the host and the service, nothing else
BROWSER_OUT="$NAME-browser-out"                              # the service's own way out to the sites on its list
BROWSER_ENV="$STATE_DIR/browser-env"
BROWSER="${DEVCONSOLE_BROWSER:-on}"; [ "$BROWSER" = off ] || BROWSER=on
BROWSER_MEMORY="${DEVCONSOLE_BROWSER_MEMORY:-2g}"
BROWSER_CPUS="${DEVCONSOLE_BROWSER_CPUS:-1.5}"
BROWSER_PIDS="${DEVCONSOLE_BROWSER_PIDS:-256}"
BROWSER_TMP="${DEVCONSOLE_BROWSER_TMP:-512m}"
case "$BROWSER_MEMORY$BROWSER_CPUS$BROWSER_PIDS$BROWSER_TMP" in *[!0-9a-z.]*) echo "DEVCONSOLE_BROWSER_MEMORY / _CPUS / _PIDS / _TMP are numbers (with a unit: 2g, 512m)" >&2; exit 2 ;; esac
SANDBOX=0; [ "${AMBERX_SANDBOX:-}" != 1 ] || SANDBOX=1
CRON="${DEVCONSOLE_CRON:-on}"
LAND_LOG="${DEVCONSOLE_LAND_LOG:-/var/log/devconsole-land.log}"
PIPE_LOG="${DEVCONSOLE_PIPELINE_LOG:-/var/log/devconsole-pipeline.log}"
PIPE_DRIVE="$DIR/apps/devconsole/plugins/pipeline/drive.py"   # the pipeline's driver: runs on this host, never in the container
PIPE_LOCK="${AXF_PIPELINE_LOCK:-/run/axf-pipeline-v1.lock}"   # the one-pass lock the driver takes (the old pipeline's own lock file)
PIPE_LOCK_WAIT="${DEVCONSOLE_PIPELINE_LOCK_WAIT:-45}"         # seconds a pass waits for that lock before it starts (under a minute)
case "$PIPE_LOCK_WAIT" in ''|*[!0-9]*) PIPE_LOCK_WAIT=45 ;; esac
PHONE_LOG="${DEVCONSOLE_PHONE_LOG:-/var/log/devconsole-phone.log}"
PHONE_CARRIER="$DIR/deploy/devconsole-phone.mjs"             # the carrier of the console's phone notices: runs on this host
HUB_FILE="$STATE_DIR/axhub.env"                              # axHub's token for the console's MCP door, where axHub reads it
WALL_HUB="${AXF_WALL_HUB:-https://axhub.amberxai.com}"
CONSOLE_WSEC="$DIR/.axf-console/wall-secret"                # the hub's wall secret as the old console keeps it: read only
DEPLOY_LOG="${AXF_DEPLOY_LOG:-$DIR/.axf-console/deploys/log.jsonl}"
LOG="${DEVCONSOLE_LOG:-/var/log/$NAME-update.log}"
HEALTH_WAIT="${DEVCONSOLE_HEALTH_WAIT:-90}"

MODE=install
case "${1:-}" in --check) MODE=check ;; --if-changed) MODE=changed ;; "") ;; *) echo "Unknown option: $1" >&2; exit 2 ;; esac

say() { echo -e "\033[1;33m[$NAME]\033[0m $*"; }
die() { say "$*"; exit 1; }
[ "$(id -u)" -eq 0 ] || [ -n "${DEVCONSOLE_DRY:-}" ] || die "Run this as root."
type docker >/dev/null 2>&1 || die "Docker is not installed; this VPS runs Coolify, so something is wrong. Stopping."

# What the running container was built from: the shell (framework/core + schemas), its host and this script.
build_key() {
  local a b c
  a="$(git -C "$DIR" rev-parse HEAD:apps/devconsole 2>/dev/null || true)"
  b="$(git -C "$DIR" rev-parse HEAD:framework/core 2>/dev/null || true)"
  c="$(git -C "$DIR" rev-parse HEAD:framework/schemas 2>/dev/null || true)"
  [ -n "$a" ] && [ -n "$b" ] && [ -n "$c" ] || return 0
  printf '%s-%s\n' "$(printf '%s %s %s %s' "$a" "$b" "$c" "$(git -C "$DIR" rev-parse HEAD:services/amberx-files 2>/dev/null || true)" | sha256sum | cut -c1-24)" "$(sha256sum "${BASH_SOURCE[0]}" | cut -c1-16)"
}
# What the running file service was built from: its own folder and the two files of the framework it is made of.
files_key() {
  local a b c
  a="$(git -C "$DIR" rev-parse HEAD:services/amberx-files 2>/dev/null || true)"
  b="$(git -C "$DIR" rev-parse HEAD:framework/core/amberx-files-service.ts 2>/dev/null || true)"
  c="$(git -C "$DIR" rev-parse HEAD:framework/core/amberx-files.ts 2>/dev/null || true)"
  [ -n "$a" ] && [ -n "$b" ] && [ -n "$c" ] || return 0
  printf '%s %s %s' "$a" "$b" "$c" | sha256sum | cut -c1-24
}
# What the running browser service was built from, and the limits it runs with: a change of either restarts it.
browser_key() {
  local a
  a="$(git -C "$DIR" rev-parse HEAD:services/runpod-browser 2>/dev/null || true)"
  [ -n "$a" ] || return 0
  printf '%s %s %s %s %s %s %s' "$a" "$BROWSER_MEMORY" "$BROWSER_CPUS" "$BROWSER_PIDS" "$BROWSER_TMP" "$BROWSER_NET" "$BROWSER_OUT" | sha256sum | cut -c1-24
}
KEY="$(build_key)"
BROWSER_KEY="$(browser_key)"
SHA="$(git -C "$DIR" rev-parse HEAD 2>/dev/null || true)"

if [ "$MODE" = changed ]; then
  # One run at a time, and nothing to do while the container runs what the checkout holds.
  [ -d "$STATE_DIR" ] || exit 0
  exec 9> "$STATE_DIR/update.lock"
  flock -n 9 || exit 0
  running="$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null || true)"
  have="$(docker inspect -f '{{index .Config.Labels "axf.devconsole.key"}}' "$NAME" 2>/dev/null || true)"
  # the browser service is checked too: not running, or built from another services/runpod-browser = update
  browser_ok=1
  if [ "$BROWSER" = on ] && [ -f "$DIR/services/runpod-browser/Dockerfile" ]; then
    [ "$(docker inspect -f '{{.State.Running}}' "$BROWSER_NAME" 2>/dev/null || true)" = true ] \
      && [ -n "$BROWSER_KEY" ] && [ "$(docker inspect -f '{{index .Config.Labels "axf.browser.key"}}' "$BROWSER_NAME" 2>/dev/null || true)" = "$BROWSER_KEY" ] || browser_ok=0
  fi
  if [ "$running" = true ] && [ -n "$KEY" ] && [ "$have" = "$KEY" ] && [ "$browser_ok" = 1 ]; then exit 0; fi
  export AXF_DEPLOY_WHO="${AXF_DEPLOY_WHO:-update}"
  say "$(date -u +%Y-%m-%dT%H:%M:%SZ) the shell changed (or the container is not running): updating"
fi

# Asked inside the running container, four answers: a hub admin's signed session gets the shell (200); a signed-out
# caller does not (401); a signed-in user gets no data and runs no command (403, else "open"); and that user's page is
# the "not ready" page and nothing else ("page"; "403" from a checkout that predates it; else "open").
# The secret is read from the container's own environment, never passed as an argument.
PROBE='
const { createHmac } = require("node:crypto"); const http = require("node:http");
const secret = (process.env.AMBERX_WALL_SECRET || "").trim(); const host = process.argv[1]; const port = process.env.PORT || 7310;
const get = (path, headers, method, body) => new Promise((done) => { const r = http.request({ host: "127.0.0.1", port, path, method: method || "GET", headers: { host, ...headers } }, (res) => { let text = ""; res.setEncoding("utf8"); res.on("data", (c) => { if (text.length < 200000) text += c; }); res.on("end", () => done({ status: res.statusCode, text })); }); r.on("error", () => done({ status: 0, text: "" })); r.end(body); });
const ask = async (headers) => (await get("/api/shell", headers)).status;
const user = async () => { const who = () => session("someone", "user", ""); const read = await ask(who()); const run = (await get("/api/shell/run", { ...who(), "content-type": "application/json" }, "POST", JSON.stringify({ command: "amberx.apps", user: "admin", role: "admin" }))).status; return read === run && (read === 403 || read === 401) ? read : "open"; };
const page = async () => { const r = await get("/", { ...session("someone", "user", ""), accept: "text/html" }); if (r.status === 401) return 401; if (r.status !== 403 || /<script|amberx-desk|amberx-shell@1/.test(r.text)) return "open"; return /not ready for your account/.test(r.text) ? "page" : 403; };
const session = (user, role, perms) => { const ts = Math.floor(Date.now() / 1000); const sig = "v1." + ts + "." + createHmac("sha256", secret).update(["v1", ts, user, role, perms, host.toLowerCase()].join("|")).digest("hex"); return { "x-auth-via": "session", "x-auth-user": user, "x-auth-role": role, "x-auth-perms": perms, "x-auth-sig": sig }; };
(async () => { console.log([await ask(session("admin", "admin", "*")), await ask({}), await user(), await page()].join(" ")); })();
'
probe() { docker exec "$NAME" node -e "$PROBE" "$DOMAIN" 2>/dev/null || true; }

# ---------------------------------------------------------------------------------------------------- checks

problems=0
fail() { say "NOT READY: $*"; problems=$((problems + 1)); }

# 1. Coolify's Traefik owns 80/443; the shell sits behind it.
NET=""
if axf_coolify_proxy_running; then NET="$(axf_coolify_network)"; say "Coolify proxy is running (network $NET)."
else fail "Coolify's proxy (coolify-proxy) is not running. Start it in Coolify, then re-run."; fi

# 2. The shell and its host are in this checkout.
[ -f "$DIR/apps/devconsole/Dockerfile" ] && [ -f "$DIR/apps/devconsole/server/main.ts" ] && [ -f "$DIR/framework/core/amberx-shell.ts" ] \
  || fail "The shell is not complete in $DIR (apps/devconsole/Dockerfile, server/main.ts, framework/core/amberx-shell.ts). Update the checkout, then re-run."

# 3. Postgres: the data container's, on its internal network.
docker network inspect "$DATA_NET" >/dev/null 2>&1 || fail "The docker network $DATA_NET is not there. Run deploy/install-data.sh first."
if [ "$(docker inspect -f '{{.State.Running}}' "$DB" 2>/dev/null || true)" = true ]; then say "Postgres: $DB is running."
else fail "Postgres ($DB) is not running. Run deploy/install-data.sh first."; fi
DB_URL="$(axf_env_value "$ENV_FILE" AMBERX_DATABASE_URL)"

# 4. The wall: on unless switched off; its secret is the hub's (given now, else the old console's copy, else kept).
WALL="${AXF_WALL:-$(cat "$WALL_FILE" 2>/dev/null || echo on)}"; [ "$WALL" = off ] || WALL=on
# Whether the wall passes signed-in hub users on to the host (which gives them only the "not ready" page for now).
WALL_USERS="${AXF_WALL_USERS:-on}"; [ "$WALL_USERS" = off ] || WALL_USERS=on
# who_ok ANSWER → 0 when the four answers of the probe are the ones this install must give
who_ok() {
  case "$WALL:$WALL_USERS:$1" in
    "on:"*":200 401 403 page"|"on:off:200 401 403 403"|"off:"*":401 401 401 401") return 0 ;;
  esac; return 1
}
WHO_WANT="200 401 403 page"
WALL_SECRET="${AXF_WALL_SECRET:-}"
[ -n "$WALL_SECRET" ] || { [ ! -s "$CONSOLE_WSEC" ] || WALL_SECRET="$(head -n1 "$CONSOLE_WSEC" | tr -d '\r\n')"; }
[ -n "$WALL_SECRET" ] || WALL_SECRET="$(axf_env_value "$ENV_FILE" AMBERX_WALL_SECRET)"
if [ "$WALL" = off ]; then say "Sign-in wall: switched off (AXF_WALL=off). Nobody is let in; only /api/health answers."
elif [ "${#WALL_SECRET}" -ge 32 ]; then say "Sign-in wall: on ($WALL_HUB, $([ "$WALL_USERS" = on ] && echo "every signed-in hub account reaches the host and only a hub admin gets the console" || echo "hub admins only"); secret found)."
else fail "No wall secret (32 characters or more): pass the hub's AXHUB_WALL_SECRET once as AXF_WALL_SECRET='…', or switch the wall off with AXF_WALL=off."; fi

# 5. DNS: reported, never changed here (the record was made once; see the header).
SERVER_IP="$(curl -fsS -4 --max-time 10 https://ifconfig.me 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}' || true)"
DNS_IP="$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk 'NR==1{print $1}' || true)"   # no record yet is not an error
if [ -n "$DNS_IP" ] && [ "$DNS_IP" = "$SERVER_IP" ]; then say "DNS: $DOMAIN -> $DNS_IP (this server)."
else say "DNS: $DOMAIN points to '${DNS_IP:-nothing}' but this server is ${SERVER_IP:-unknown}. HTTPS starts once the A record points here (the DNS step is in this script's header)."; fi

if [ "$problems" -gt 0 ]; then die "Not installing ($problems check(s) failed). Nothing was changed."; fi
if [ "$MODE" = check ]; then
  if [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null || true)" = true ]; then
    got="$(probe)"
    if ! who_ok "$got"; then die "The running container answered '${got:-nothing}' to a signed admin / signed-out / signed-in user / that user's page (expected $WHO_WANT). Re-run without --check."
    elif [ "$WALL" = off ]; then say "The container lets nobody in (the wall is off)."
    else say "The container lets a signed hub admin in, nobody signed out, and gives a signed-in user only the not-ready page ($got)."; fi
  else say "The container $NAME is not running yet."; fi
  say "Checks pass. Run without --check to install."
  exit 0
fi

# ---------------------------------------------------------------------------------------------------- install

# 1. The image. The running container is not touched until this has succeeded.
say "Building $IMAGE"
DOCKER_BUILDKIT=1 docker build -q -f "$DIR/apps/devconsole/Dockerfile" -t "$IMAGE" "$DIR" >/dev/null || die "docker build failed; the running container was left as it is."
# The file service's image, when this checkout has one and it is not what runs already.
FILES=0; FILES_KEY=""
if [ -f "$DIR/services/amberx-files/Dockerfile" ]; then
  FILES=1; FILES_KEY="$(files_key)"
  FILES_HAVE="$(docker inspect -f '{{index .Config.Labels "axf.files.key"}}' "$FILES_NAME" 2>/dev/null || true)"
  FILES_UP="$(docker inspect -f '{{.State.Running}}' "$FILES_NAME" 2>/dev/null || true)"
  FILES_FRESH=0; [ "$FILES_UP" = true ] && [ -n "$FILES_KEY" ] && [ "$FILES_HAVE" = "$FILES_KEY" ] && FILES_FRESH=1
  if [ "$FILES_FRESH" != 1 ]; then
    say "Building $FILES_IMAGE"
    DOCKER_BUILDKIT=1 docker build -q -f "$DIR/services/amberx-files/Dockerfile" -t "$FILES_IMAGE" "$DIR" >/dev/null || die "docker build of the file service failed; the running containers were left as they are."
  fi
fi

# The browser service's image (services/runpod-browser is its own build context), when it is not what runs already.
BROWSER_UP=0; BROWSER_FRESH=0
if [ "$BROWSER" = on ] && [ -f "$DIR/services/runpod-browser/Dockerfile" ]; then
  BROWSER_UP=1
  [ "$(docker inspect -f '{{.State.Running}}' "$BROWSER_NAME" 2>/dev/null || true)" = true ] && [ -n "$BROWSER_KEY" ] \
    && [ "$(docker inspect -f '{{index .Config.Labels "axf.browser.key"}}' "$BROWSER_NAME" 2>/dev/null || true)" = "$BROWSER_KEY" ] && BROWSER_FRESH=1
  if [ "$BROWSER_FRESH" != 1 ]; then
    say "Building $BROWSER_IMAGE"
    DOCKER_BUILDKIT=1 docker build -q -t "$BROWSER_IMAGE" "$DIR/services/runpod-browser" >/dev/null || die "docker build of the browser service failed; the running containers were left as they are."
  fi
fi

# 2. The shell's own database, made once. The password is made here, goes to Postgres on stdin (never an argument)
#    and is kept only in the env file. A re-run keeps the saved address and changes nothing in Postgres.
if [ -z "$DB_URL" ]; then
  PG_PASSWORD="$(openssl rand -hex 24 2>/dev/null || head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  case "$PG_PASSWORD" in *[!0-9a-f]*|"") die "Could not make a database password." ;; esac
  docker exec -i "$DB" psql -q -X --set ON_ERROR_STOP=1 -U "$PG_ADMIN" -d postgres >/dev/null <<SQL || die "Could not make the $PG_DATABASE database in $DB. Nothing was started."
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '$PG_ROLE') THEN CREATE ROLE $PG_ROLE LOGIN; END IF;
END \$\$;
ALTER ROLE $PG_ROLE WITH LOGIN PASSWORD '$PG_PASSWORD';
SELECT 'CREATE DATABASE $PG_DATABASE OWNER $PG_ROLE' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '$PG_DATABASE') \gexec
REVOKE ALL ON DATABASE $PG_DATABASE FROM PUBLIC;
SQL
  DB_URL="postgresql://$PG_ROLE:$PG_PASSWORD@$DB:5432/$PG_DATABASE"
  say "Made the shell's database ($PG_DATABASE in $DB, its own role; the address is kept in $ENV_FILE)."
fi

# 3. The env file (0600 from the start) and the saved wall choice.
mkdir -p "$STATE_DIR"; chmod 700 "$STATE_DIR"
axf_save_choice "$WALL_FILE" "$WALL"
TRUST=0; [ "$WALL" = off ] || TRUST=1
# The secret the shell's host and the file service share: made once, kept in the two env files and nowhere else.
FILES_SECRET="$(axf_env_value "$ENV_FILE" AMBERX_FILES_SECRET)"
if [ "$FILES" = 1 ] && [ "${#FILES_SECRET}" -lt 32 ]; then
  FILES_SECRET="$(openssl rand -hex 32 2>/dev/null || head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  case "$FILES_SECRET" in *[!0-9a-f]*|"") die "Could not make the file service's secret." ;; esac
fi
# The secret the shell's host and the browser service share: made once, kept in the two env files and nowhere else.
BROWSER_SECRET="$(axf_env_value "$ENV_FILE" AXF_BROWSER_SECRET)"
if [ "$BROWSER_UP" = 1 ] && [ "${#BROWSER_SECRET}" -lt 32 ]; then
  BROWSER_SECRET="$(openssl rand -hex 32 2>/dev/null || head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  case "$BROWSER_SECRET" in *[!0-9a-f]*|"") die "Could not make the browser service's secret." ;; esac
fi
# axHub's token for the MCP door (amberx-mcp@1): made once, kept in the env file and in the file axHub reads. Never
# for the sandbox: a test copy is not offered to the hub.
MCP_TOKEN=""
if [ "$SANDBOX" != 1 ]; then
  MCP_TOKEN="$(axf_env_value "$ENV_FILE" AMBERX_MCP_TOKEN)"
  if [ "${#MCP_TOKEN}" -lt 32 ]; then
    MCP_TOKEN="$(openssl rand -hex 32 2>/dev/null || head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
    case "$MCP_TOKEN" in *[!0-9a-f]*|"") die "Could not make axHub's token for the console." ;; esac
  fi
fi
(
  umask 077
  {
    echo "# Written by deploy/install-devconsole.sh. Root only (0600): handed to the container with --env-file, never copied elsewhere."
    printf 'AMBERX_DATABASE_URL=%s\n' "$DB_URL"
    [ -z "$WALL_SECRET" ] || printf 'AMBERX_WALL_SECRET=%s\n' "$WALL_SECRET"
    printf 'AMBERX_TRUST_WALL=%s\nAMBERX_SHA=%s\nPORT=%s\nAMBERX_DOMAIN=%s\n' "$TRUST" "$SHA" "$PORT" "$DOMAIN"
    [ "$SANDBOX" != 1 ] || printf 'AMBERX_SANDBOX=1\n'
    [ -z "$MCP_TOKEN" ] || printf 'AMBERX_MCP_TOKEN=%s\n' "$MCP_TOKEN"
    [ "$FILES" != 1 ] || printf 'AMBERX_FILES_URL=http://%s:%s\nAMBERX_FILES_SECRET=%s\n' "$FILES_NAME" "$FILES_PORT" "$FILES_SECRET"
    [ "$BROWSER_UP" != 1 ] || printf 'AXF_BROWSER_URL=http://%s:%s\nAXF_BROWSER_SECRET=%s\nAXF_BROWSER_CALLBACK_PORT=%s\n' "$BROWSER_NAME" "$BROWSER_PORT" "$BROWSER_SECRET" "$BROWSER_CB_PORT"
  } > "$ENV_FILE.tmp"
  [ "$FILES" != 1 ] || {
    echo "# Written by deploy/install-devconsole.sh. Root only (0600): handed to the file service with --env-file."
    printf 'AMBERX_FILES_SECRET=%s\nPORT=%s\nAMBERX_FILES_ROOT=/data\n' "$FILES_SECRET" "$FILES_PORT"
  } > "$FILES_ENV.tmp"
  [ "$BROWSER_UP" != 1 ] || {
    echo "# Written by deploy/install-devconsole.sh. Root only (0600): handed to the browser service with --env-file."
    printf 'AXF_BROWSER_SECRET=%s\nPORT=%s\n' "$BROWSER_SECRET" "$BROWSER_PORT"
    printf 'AXF_BROWSER_KEY_URL=http://%s:%s/browser/key\nAXF_BROWSER_VAULT_URL=http://%s:%s/browser/vault\n' "$NAME" "$BROWSER_CB_PORT" "$NAME" "$BROWSER_CB_PORT"
  } > "$BROWSER_ENV.tmp"
)
chmod 600 "$ENV_FILE.tmp"; mv -f "$ENV_FILE.tmp" "$ENV_FILE"
if [ -n "$MCP_TOKEN" ]; then
  ( umask 077
    { echo "# Written by deploy/install-devconsole.sh. Root only (0600): axHub reads its token for the console's MCP door here (deploy/axhub/devconsole.downstream.json)."
      printf 'AMBERX_MCP_TOKEN=%s\n' "$MCP_TOKEN"; } > "$HUB_FILE.tmp" )
  chmod 600 "$HUB_FILE.tmp"; mv -f "$HUB_FILE.tmp" "$HUB_FILE"
else
  rm -f "$HUB_FILE"
fi
[ "$FILES" != 1 ] || { chmod 600 "$FILES_ENV.tmp"; mv -f "$FILES_ENV.tmp" "$FILES_ENV"; }
if [ "$BROWSER_UP" = 1 ]; then chmod 600 "$BROWSER_ENV.tmp"; mv -f "$BROWSER_ENV.tmp" "$BROWSER_ENV"; else rm -f "$BROWSER_ENV"; fi

# 4. The container: created on Coolify's network with its Traefik labels (and the wall in front of every path),
#    joined to the data network, then started. Nothing in it can be written to.
FROM_SHA="$(docker inspect -f '{{index .Config.Labels "axf.sha"}}' "$NAME" 2>/dev/null || true)"
RUN=(
  --name "$NAME" --restart unless-stopped --network "$NET" --env-file "$ENV_FILE"
  --read-only --cap-drop ALL --security-opt no-new-privileges --memory 512m --pids-limit 256
  -l "axf.service=$NAME" -l "axf.sha=$SHA" -l "axf.devconsole.key=$KEY"
)
axf_router_labels RUN "$R" "$DOMAIN" "$PORT" "$NET"
# The hub's own user id is stripped like every other X-Auth-* header a client could send, and passed on once the hub
# answers with it (the host takes it only inside the hub's signature).
AXF_WALL_HEADERS="$AXF_WALL_HEADERS,X-Auth-Uid"
[ "$WALL" = off ] || axf_wall_labels RUN "$R" "$(axf_wall_verify_url "$WALL_HUB" "$([ "$WALL_USERS" = on ] && echo / || true)")"
# The walls of the database (amberx-db@1, framework/core/amberx-db-schema.sql): a schema and a role for every app,
# every plugin and the shell, made by functions that belong to Postgres's installer role; the shell's login can only
# call them. Run as the Postgres admin on every install, before the running container is touched: one transaction,
# safe to run again. The first time it also moves the three shared tables into the schemas (counts and contents
# compared; the old tables are kept 14 days). A move that does not match changes nothing, and nothing is replaced.
# A checkout that predates the walls (an older branch in the sandbox, a roll back) gets the shared tables back.
WALLS_SQL="$DIR/framework/core/amberx-db-schema.sql"
psql_own() { docker exec -i "$DB" psql -q -X --set ON_ERROR_STOP=1 -U "$PG_ADMIN" -d "$PG_DATABASE" "$@"; }
# Everything the console has belongs to the owner's own account (version 5 of the set-up, deploy/devconsole-own.mjs).
# A checkout whose set-up is older than that, on a database that was handed over, gets the way back first: the same
# rows carry the console's id again, compared by Postgres. The running console is stopped for it (it is about to be
# replaced by this checkout's anyway), so nothing is read or saved in the middle.
WALLS_VERSION="$(sed -n "s/.*VALUES ('version', to_jsonb(\([0-9][0-9]*\))).*/\1/p" "$WALLS_SQL" 2>/dev/null | head -n1 || true)"
if [ "${WALLS_VERSION:-0}" -lt 5 ] 2>/dev/null && [ "$(printf '%s\n' "SELECT amberx_admin.ready();" | psql_own -At 2>/dev/null || echo 0)" -ge 5 ] 2>/dev/null \
  && [ -n "$(printf '%s\n' "SELECT amberx_admin.owned();" | psql_own -At -v amberx_own=owned 2>/dev/null || true)" ]; then
  docker stop -t 15 "$NAME" >/dev/null 2>&1 || true
  printf '%s\n' "SELECT amberx_admin.disown();" | psql_own >/dev/null \
    || die "This checkout predates the owner account and the $PG_DATABASE database could not be put back for it. Nothing in it was changed; the console is stopped: docker start $NAME brings the one before back."
  say "This checkout predates the owner account: every row carries the console's id again for it, the same count and contents ($PG_DATABASE)."
fi
# Everything on this console becomes the owner's own account (deploy/devconsole-own.mjs; amberx-db@1 version 5): the
# apps, plugins, settings, file records, plans, queue, history and archive that carry the console's id are given the
# owner account's id. Here, before the set-up below changes anything and while the console still runs: a backup of
# the whole database, then the hand-over tried on a copy of that backup in a Postgres of its own (this checkout's
# set-up run on the copy, count and contents of every table before and after, a second run, the way back). Only
# when that passed, and in the moment the console is stopped for the swap anyway: a last backup and the hand-over itself, one
# transaction that Postgres compares table by table. A rehearsal that does not pass, or a hand-over Postgres stops,
# leaves every row as it was and the console starts as before. Run again it finds everything handed over and
# changes nothing. A database that is new with this install has nothing to hand over yet; the next install does it.
# DEVCONSOLE_OWN=off leaves it out. The way back: node deploy/devconsole-own.mjs back --to <target>.
OWN_GO=0
OWN_TOOL="$DIR/deploy/devconsole-own.mjs"
OWN_NODE="$(command -v node 2>/dev/null || true)"
own_tool() { DEVCONSOLE_OWN_NAME="$NAME" DEVCONSOLE_OWN_DB="$PG_DATABASE" DEVCONSOLE_OWN_SETUP="$WALLS_SQL" "$OWN_NODE" "$OWN_TOOL" "$@" --to "$([ "$SANDBOX" = 1 ] && echo sandbox || echo live)"; }
if [ "${DEVCONSOLE_OWN:-on}" != off ] && [ -n "$OWN_NODE" ] && [ -f "$OWN_TOOL" ] && [ "${WALLS_VERSION:-0}" -ge 5 ] 2>/dev/null \
  && [ "$(printf '%s\n' "SELECT amberx_admin.ready();" | psql_own -At 2>/dev/null || echo 0)" -ge 2 ] 2>/dev/null; then
  if own_tool prepare >> "$LOG" 2>&1; then OWN_GO=1
  else say "The hand-over to the owner account was not started: its backup or its rehearsal on a copy did not pass (see $LOG). Nothing in $PG_DATABASE was changed; the console runs as before."; fi
fi
if grep -q "amberx_admin" "$WALLS_SQL" 2>/dev/null; then
  # Inside every schema every user is walled off too (version 4: a user id on every row, row level security forced
  # on). A checkout whose set-up is older than that, on a database that has it, gets the version before back first:
  # the console's rows stay, what other users saved is kept in the backups for 14 days.
  if [ "${WALLS_VERSION:-0}" -lt 4 ] 2>/dev/null && [ "$(printf '%s\n' "SELECT amberx_admin.ready();" | psql_own -At 2>/dev/null || echo 0)" -ge 4 ] 2>/dev/null; then
    printf '%s\n' "SELECT amberx_admin.unuser();" | psql_own >/dev/null \
      || die "This checkout predates the wall between users and the $PG_DATABASE database could not be put back for it. Nothing in it was changed and the running container was left as it is."
    say "This checkout predates the wall between users: the database was put back for it, the console's rows as they are and other users' in the backups ($PG_DATABASE)."
  fi
  psql_own -v "login=$PG_ROLE" >/dev/null < "$WALLS_SQL" \
    || die "Could not set up the schemas of the $PG_DATABASE database ($WALLS_SQL). Nothing in it was changed and the running container was left as it is."
  say "Database walls in place: every app and plugin in its own schema with its own role, and every user's rows walled off inside them ($PG_DATABASE)."
elif [ "$(printf '%s\n' "SELECT amberx_admin.ready();" | psql_own -At 2>/dev/null || echo 0)" -ge 2 ] 2>/dev/null; then
  printf '%s\n' "SELECT amberx_admin.unwall();" | psql_own >/dev/null \
    || die "This checkout predates the database walls and the shared tables could not be put back in $PG_DATABASE. Nothing in it was changed and the running container was left as it is."
  say "This checkout predates the database walls: the shared tables were put back for it ($PG_DATABASE)."
fi

# The file service (amberx-files@1): started before the shell, on the internal network only. Its one writable place
# is the folder of files; the shell's container gets no volume. Left running when it is already what this checkout
# holds, so an update of the shell does not cut an upload off.
if [ "$FILES" = 1 ] && [ "$FILES_FRESH" != 1 ]; then
  mkdir -p "$FILES_DIR" "$FILES_BACKUPS"; chmod 700 "$FILES_DIR" "$FILES_BACKUPS"
  [ -n "${DEVCONSOLE_DRY:-}" ] || chown 1000:1000 "$FILES_DIR"       # the service runs as the image's `node` user
  axf_stop_container "$FILES_NAME"
  docker create --name "$FILES_NAME" --restart unless-stopped --network "$DATA_NET" --env-file "$FILES_ENV" \
    --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges --memory 1g --pids-limit 256 \
    -v "$FILES_DIR:/data" -l "axf.service=$FILES_NAME" -l "axf.sha=$SHA" -l "axf.files.key=$FILES_KEY" "$FILES_IMAGE" >/dev/null \
    || die "docker create of the file service failed. The shell was left as it is."
  docker start "$FILES_NAME" >/dev/null || die "The file service did not start: docker logs $FILES_NAME"
  FILES_OK=0
  for _ in $(seq 1 30); do
    if docker exec "$FILES_NAME" node -e "fetch('http://127.0.0.1:$FILES_PORT/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))" >/dev/null 2>&1; then FILES_OK=1; break; fi
    sleep 1
  done
  [ "$FILES_OK" = 1 ] || die "The file service did not answer in 30s: docker logs $FILES_NAME. The shell was left as it is."
  say "File service up ($FILES_NAME on $DATA_NET, files in $FILES_DIR)."
fi

# The browser service (runpod-browser-host@1): started before the shell. No published port: the host reaches it on
# the internal network, and it gets out to the sites on its list through a network of its own. Left running when it
# is already what this checkout holds, with the same limits, so an update of the shell does not close the browser.
if [ "$BROWSER_UP" = 1 ]; then
  docker network inspect "$BROWSER_NET" >/dev/null 2>&1 || docker network create --internal "$BROWSER_NET" >/dev/null || die "Could not make the internal network $BROWSER_NET. The shell was left as it is."
  if [ "$BROWSER_FRESH" != 1 ]; then
    docker network inspect "$BROWSER_OUT" >/dev/null 2>&1 || docker network create "$BROWSER_OUT" >/dev/null || die "Could not make the browser's own network $BROWSER_OUT. The shell was left as it is."
    axf_stop_container "$BROWSER_NAME"
    docker create --name "$BROWSER_NAME" --restart unless-stopped --network "$BROWSER_OUT" --env-file "$BROWSER_ENV" \
      --memory "$BROWSER_MEMORY" --memory-swap "$BROWSER_MEMORY" --cpus "$BROWSER_CPUS" --pids-limit "$BROWSER_PIDS" \
      --read-only --tmpfs "/tmp:rw,size=$BROWSER_TMP,mode=1777" --shm-size 256m --cap-drop ALL --security-opt no-new-privileges \
      -l "axf.service=$BROWSER_NAME" -l "axf.sha=$SHA" -l "axf.browser.key=$BROWSER_KEY" "$BROWSER_IMAGE" >/dev/null \
      || die "docker create of the browser service failed. The shell was left as it is."
    docker network connect "$BROWSER_NET" "$BROWSER_NAME" >/dev/null || die "Could not join $BROWSER_NAME to the $BROWSER_NET network; not started."
    docker start "$BROWSER_NAME" >/dev/null || die "The browser service did not start: docker logs $BROWSER_NAME"
    BROWSER_OK=0
    for _ in $(seq 1 30); do
      if docker exec "$BROWSER_NAME" node -e "require('net').connect($BROWSER_PORT, '127.0.0.1').on('connect', function () { this.end(); process.exit(0); }).on('error', () => process.exit(1))" >/dev/null 2>&1; then BROWSER_OK=1; break; fi
      sleep 1
    done
    [ "$BROWSER_OK" = 1 ] || die "The browser service did not answer in 30s: docker logs $BROWSER_NAME. The shell was left as it is."
    say "Browser service up ($BROWSER_NAME: $BROWSER_MEMORY, $BROWSER_CPUS CPUs, $BROWSER_PIDS processes; on $BROWSER_NET with the shell, out through $BROWSER_OUT; no published port)."
  fi
elif [ "$(docker inspect -f '{{index .Config.Labels "axf.service"}}' "$BROWSER_NAME" 2>/dev/null || true)" = "$BROWSER_NAME" ]; then
  axf_stop_container "$BROWSER_NAME"
  say "Browser service removed ($([ "$BROWSER" = off ] && echo "DEVCONSOLE_BROWSER=off" || echo "this checkout has no services/runpod-browser"); the Website tab says it cannot be reached)."
fi

axf_stop_container "$NAME"
if [ "$OWN_GO" = 1 ]; then
  if own_tool move --stopped >> "$LOG" 2>&1; then say "Everything on this console belongs to the owner account ($PG_DATABASE): $(tail -n 1 "$LOG" 2>/dev/null)"
  else say "The hand-over to the owner account did not happen (see $LOG). Every row in $PG_DATABASE is as it was; the console starts as before."; fi
fi
docker create "${RUN[@]}" "$IMAGE" >/dev/null || die "docker create failed. Re-run once the cause is fixed (the old container is already stopped)."
docker network connect "$DATA_NET" "$NAME" >/dev/null || die "Could not join $NAME to the $DATA_NET network; not started."
[ "$BROWSER_UP" != 1 ] || docker network connect "$BROWSER_NET" "$NAME" >/dev/null || die "Could not join $NAME to the $BROWSER_NET network; not started."
docker start "$NAME" >/dev/null || die "docker start failed: docker logs $NAME"

# 5. The 5-minute check for a newer shell in the checkout.
if [ -d "$CRON_DIR" ] && [ "$CRON" != off ]; then
  printf '%s\n' "*/5 * * * * root bash $DIR/deploy/install-devconsole.sh --if-changed >> $LOG 2>&1" > "$CRON_DIR/$NAME"
  chmod 644 "$CRON_DIR/$NAME"
  # The landing tick (amberx-edit-landing@1): a landing asked in the selection matrix, in this Dev Console or the
  # sandbox, becomes a pull request (deploy/devconsole-land.mjs). It never merges: CI and the merge queue do.
  if LAND_NODE="$(command -v node 2>/dev/null)" && [ -f "$DIR/deploy/devconsole-land.mjs" ]; then
    printf '%s\n' "*/5 * * * * root flock -n /run/$NAME-land.lock $LAND_NODE $DIR/deploy/devconsole-land.mjs --tick >> $LAND_LOG 2>&1" > "$CRON_DIR/$NAME-land"
    chmod 644 "$CRON_DIR/$NAME-land"
  fi
  # The pipeline's driver (the Pipeline plugin's host part): one pass every two minutes. Never for the sandbox (a
  # sandbox builds nothing), and it does nothing until the plugin is switched on in the console. One pass at a time
  # and never beside the old pipeline's: the driver takes the old pipeline's own lock file itself. The old pipeline's
  # line runs on the even minutes (*/2) and takes that lock without waiting, so this one runs on the odd minutes
  # (two timers on the same minute made this pipeline lose the lock and skip its passes, 40 minutes of them on
  # Dec 28 2026), and it first waits up to $PIPE_LOCK_WAIT seconds for a pass that is still going to let the lock go,
  # instead of giving up at once. The wait only waits (it holds nothing afterwards); a pass that outlasts it is left
  # alone and this pass says so and ends, as before.
  if [ "$SANDBOX" != 1 ] && [ -f "$PIPE_DRIVE" ] && command -v python3 >/dev/null 2>&1; then
    {
      echo "# The Dev Console's pipeline driver (apps/devconsole/plugins/pipeline). Removes itself when the plugin is gone."
      echo "SHELL=/bin/sh"
      echo "PATH=/root/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
      echo "HOME=/root"
      echo "1-59/2 * * * * root if [ -f $PIPE_DRIVE ]; then flock -w $PIPE_LOCK_WAIT $PIPE_LOCK true; AXF_DEVCONSOLE_CONTAINER=$NAME AXF_DEVCONSOLE_DOMAIN=$DOMAIN timeout 900 python3 $PIPE_DRIVE pass >> $PIPE_LOG 2>&1; else rm -f $CRON_DIR/$NAME-pipeline; fi"
    } > "$CRON_DIR/$NAME-pipeline"
    chmod 644 "$CRON_DIR/$NAME-pipeline"
  else
    rm -f "$CRON_DIR/$NAME-pipeline"
  fi
  # The carrier of the console's phone notices (the Phone Connect plugin's host part): every minute, four passes 15
  # seconds apart, one at a time. Never for the sandbox (a test copy tells the phone nothing). The line removes its
  # own file once the carrier is gone.
  if [ "$SANDBOX" != 1 ] && [ -n "${LAND_NODE:-}" ] && [ -f "$PHONE_CARRIER" ]; then
    printf '%s\n' "* * * * * root if [ -f $PHONE_CARRIER ]; then AXF_DEVCONSOLE_CONTAINER=$NAME AXF_DEVCONSOLE_DOMAIN=$DOMAIN flock -n /run/$NAME-phone.lock timeout 120 $LAND_NODE $PHONE_CARRIER loop >> $PHONE_LOG 2>&1; else rm -f $CRON_DIR/$NAME-phone; fi" > "$CRON_DIR/$NAME-phone"
    chmod 644 "$CRON_DIR/$NAME-phone"
  else
    rm -f "$CRON_DIR/$NAME-phone"
  fi
  # Build Studio's store, kept fresh from the old one until the switch (deploy/build-studio-copy.mjs): a quick reading
  # every 5 minutes, which only reads the old rows. After the switch the tick removes the line and leaves a mark in
  # $STATE_DIR, so a later install does not put it back.
  if [ "$SANDBOX" != 1 ] && [ -n "${LAND_NODE:-}" ] && [ -f "$DIR/deploy/build-studio-copy.mjs" ]; then
    BUILD_STUDIO_COPY_CRON_DIR="$CRON_DIR" BUILD_STUDIO_COPY_STATE_DIR="$STATE_DIR" "$LAND_NODE" "$DIR/deploy/build-studio-copy.mjs" install --to live >> "$LOG" 2>&1 || true
  fi
  # The switch from the old pipeline, and back (deploy/devconsole-switch.mjs): one look a minute. It does nothing
  # until Brett asks for the switch in the console; then it carries it out and says every step there. Never for the
  # sandbox: nothing switches in a test copy.
  if [ "$SANDBOX" != 1 ] && [ -n "${LAND_NODE:-}" ] && [ -f "$DIR/deploy/devconsole-switch.mjs" ]; then
    AXF_SWITCH_CRON_DIR="$CRON_DIR" "$LAND_NODE" "$DIR/deploy/devconsole-switch.mjs" install --to live >> "$LOG" 2>&1 || true
  else
    rm -f "$CRON_DIR/$NAME-switch"
  fi
fi
# The nightly backup of the file store: the records and the files together (deploy/amberx-files-backup.sh). The
# sandbox has it too, of its own files and its own database.
if [ -d "$CRON_DIR" ] && [ "$FILES" = 1 ] && [ -f "$DIR/deploy/amberx-files-backup.sh" ]; then
  printf '%s\n' "30 3 * * * root AMBERX_FILES_VOLUME=$FILES_DIR AMBERX_FILES_BACKUPS=$FILES_BACKUPS AMBERX_FILES_DUMP_CMD='docker exec $DB pg_dump -U $PG_ADMIN -d $PG_DATABASE' bash $DIR/deploy/amberx-files-backup.sh >> /var/log/$FILES_NAME-backup.log 2>&1" > "$CRON_DIR/$FILES_NAME"
  chmod 644 "$CRON_DIR/$FILES_NAME"
fi

# 6. Health (with its database), who gets in, then the deploy log.
STATE=failed
for _ in $(seq 1 "$HEALTH_WAIT"); do
  if docker exec "$NAME" node -e "fetch('http://127.0.0.1:$PORT/api/health').then((r) => r.json()).then((j) => process.exit(j.ok && j.database === 'ready' ? 0 : 1), () => process.exit(1))" >/dev/null 2>&1; then
    STATE="done"; break
  fi
  sleep 1
done
WHO_IN=""
if [ "$STATE" = "done" ]; then
  WHO_IN="$(probe)"
  who_ok "$WHO_IN" || STATE=failed
fi
[ -z "$SHA" ] || axf_deploy_log "$DEPLOY_LOG" "$TARGET" "$SHA" "" "$STATE" "$FROM_SHA"
[ -n "$WHO_IN" ] || die "$NAME did not answer /api/health with its database in ${HEALTH_WAIT}s: docker logs $NAME"
[ "$STATE" = "done" ] || die "$NAME answered '$WHO_IN' to a signed admin / signed-out / signed-in user / that user's page (expected $WHO_WANT with the wall on): docker logs $NAME"
say "Up: the shell with its database; a signed hub admin gets in, a signed-in user gets only the not-ready page, nobody else gets anything."
if [ -n "$MCP_TOKEN" ]; then
  # asked of the door itself, with no token: 401 = it is there and wants the hub's token; anything else = not there
  if docker exec "$NAME" node -e "fetch('http://127.0.0.1:$PORT/mcp', { method: 'POST' }).then((r) => process.exit(r.status === 401 ? 0 : 1), () => process.exit(1))" >/dev/null 2>&1; then
    say "axHub service: the MCP door is open at http://$NAME:$PORT/mcp for axHub's token ($HUB_FILE; the service is described in deploy/axhub/devconsole.downstream.json)."
  else
    say "axHub service: this image has no MCP door yet (an older checkout); the token is kept for when it does."
  fi
fi
code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "https://$DOMAIN/api/health" 2>/dev/null || true)"
case "$code" in
  200|30[1278]|401|403) say "Live at https://$DOMAIN (signed out it answers $code: $([ "$WALL" = off ] && echo "no wall in front" || echo "the hub's sign-in wall"))." ;;
  *) say "The container is healthy; https://$DOMAIN answered '${code:-nothing}' so far (the first certificate can take a minute)." ;;
esac
