#!/usr/bin/env bash
# Text Threads at https://johnny.amberxai.com: the app + its own Postgres behind Coolify's Traefik (run as root on the VPS).
#
#   bash /opt/axf/deploy/install-text-threads.sh            # install or update (safe to re-run)
#   bash /opt/axf/deploy/install-text-threads.sh --check    # health, wall and share-link checks only; changes nothing
#   bash /opt/axf/deploy/install-text-threads.sh --dry-run  # writes the config to $TT_CONF and prints it; starts nothing
#
# What it does:
#   1. private folders: $TT_DATA (uploads + media, ~/hub/data/text-threads) and $TT_DB_DIR (Postgres), both 0700,
#      neither inside a web folder; config in $TT_CONF (0700, default /etc/axf/text-threads)
#   2. secrets, kept across runs, never printed or committed: app.env (TT_DATABASE_URL, TT_SHARE_SECRET, TT_WALL_SECRET)
#      and db.env (POSTGRES_PASSWORD), both 0600. TT_SHARE_SECRET and the database password are generated on the first
#      run; the wall secret is the one the console already shares with axHub ($DIR/.axf-console/wall-secret)
#   3. Traefik labels (traefik.yml, regenerated every run), same pattern as deploy/install.sh / install-console.sh:
#        textthreads        Host(johnny.amberxai.com), websecure + letsencrypt, behind axHub's sign-in wall
#                           (strip client X-Auth-* → forwardAuth to the hub, admins only) + a 16 MiB body buffer
#        textthreads-share  priority 1000, NO wall: the share API (/api/share/) and everything that is not /api, which
#                           is only the built web app (one page shell, its JS and CSS; no data). Signed out, that page
#                           draws the splash (the name, "private", Sign in) or a share link, and nothing else
#        textthreads-http   http → https redirect
#      Every other /api path (/api/threads, /api/uploads, /api/imports, /api/shares, /api/session, /api/health …)
#      stays behind the wall, and the app checks the wall's signature again itself. Sign in is a visit to
#      /api/session/signin: the wall sends a signed-out browser to the hub and the app sends it on to its page.
#   4. docker compose up -d --build (apps/text-threads/docker-compose.yml); unchanged services are left running
#   5. waits for the app's health check, logs the deploy (deploy-log@1), runs --check, prints DNS state
#
# No nginx and nothing on ports 80/443: without Coolify's proxy it stops. Options (environment):
#   DOMAIN (johnny.amberxai.com)  DIR (repo checkout; default: the one this script is in)
#   TT_DATA (~/hub/data/text-threads)  TT_DB_DIR (~/hub/data/text-threads-db)  TT_CONF (/etc/axf/text-threads)
#   AXF_WALL=off|on   off = no forwardAuth (saved). The app then lets nobody into the admin API (it trusts only signed
#                     wall headers), so only share links work. on = back to the wall (the default).
#   AXF_WALL_HUB (https://axhub.amberxai.com)  AXF_WALL_SECRET (replaces the saved wall secret)
set -euo pipefail

MODE=install
for a in "$@"; do
  case "$a" in
    --check) MODE=check ;;
    --dry-run) MODE=dry ;;
    -h|--help) sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $a (use --check, --dry-run or --help)" >&2; exit 2 ;;
  esac
done

SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIR="${DIR:-$(cd "$SELF_DIR/.." && pwd)}"
DOMAIN="${DOMAIN:-johnny.amberxai.com}"
HOME_DIR="${HOME:-/root}"
TT_DATA="${TT_DATA:-$HOME_DIR/hub/data/text-threads}"
TT_DB_DIR="${TT_DB_DIR:-$HOME_DIR/hub/data/text-threads-db}"
TT_CONF="${TT_CONF:-/etc/axf/text-threads}"
TT_IMAGE="${TT_IMAGE:-text-threads:latest}"
CONTAINER=text-threads
PORT=7095
APP_UID=10095                       # the image's user (apps/text-threads/Dockerfile)
R=textthreads                       # Traefik router / service / middleware prefix
WALL_HUB="${AXF_WALL_HUB:-https://axhub.amberxai.com}"
COMPOSE_FILE="$DIR/apps/text-threads/docker-compose.yml"
# Paths that answer without the wall: the share API (token-checked by the app) and everything outside /api (the built
# page shell, JS and CSS: the splash and the share page). Every other /api path is walled.
# shellcheck disable=SC2016  # backticks are Traefik's rule syntax, not command substitution
SHARE_PATHS='PathPrefix(`/api/share/`) || !(Path(`/api`) || PathPrefix(`/api/`))'
BODY_MAX=16777216                   # 16 MiB per request: a 5 MiB upload chunk plus room (Traefik buffering)
BODY_MEM=6291456                    # buffered in memory up to 6 MiB, on Traefik's disk above that
SHARE_BODY_MAX=1048576              # the public routes only take small bodies (passcode unlock)

say() { echo -e "\033[1;33m[text-threads]\033[0m $*"; }
warn() { echo -e "\033[1;31m[text-threads]\033[0m $*"; }

# shellcheck source=framework/deploy/axf-deploy.sh
. "$DIR/framework/deploy/axf-deploy.sh"

# The console's copy of the hub's wall secret, exactly as the console reads it ("$(cat FILE)"; only a line break at
# the end goes). Prints nothing when there is none.
CONSOLE_WSEC="$DIR/.axf-console/wall-secret"
console_wall_secret() { [ -s "$CONSOLE_WSEC" ] && { cat "$CONSOLE_WSEC"; echo; } | tr -d '\r' | head -n1 | tr -d '\n'; return 0; }

# Run inside the container by --check: signs a session the way the hub does, with the app's own wall secret, and asks
# the app who that is and where its sign-in route sends him. Prints "<state> <status> <location>".
SESSION_PROBE='
import json, os, time, http.client
from axf_server.wall import sign
host, port = os.environ["TT_CHECK_HOST"].split("/")[0], int(os.environ["TT_CHECK_PORT"])
secret = (os.environ.get("TT_WALL_SECRET") or "").strip()
def get(path):
    h = {"Host": host, "X-Auth-User": "check", "X-Auth-Role": "admin", "X-Auth-Perms": "*", "X-Auth-Via": "session",
         "X-Auth-Sig": sign(secret, "check", "admin", "*", host, int(time.time()))}
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=5); c.request("GET", path, headers=h); r = c.getresponse()
    return r.status, r.getheader("location") or "", r.read()
status, _, body = get("/api/session")
state = json.loads(body).get("state") if status == 200 else "http-%d" % status
status, location, _ = get("/api/session/signin?next=%2Fthreads")
print(state, status, location)
'

# ------------------------------------------------------------------------------------------------- --check
# 1. /api/health from inside the container (it is behind the wall from outside, like every non-share path)
# 2. signed out, the page is the app's own splash shell (noindex), the admin API must not answer, and the sign-in
#    address must go to the hub's sign-in and come back
# 3. signed out, /s/x must answer from the app itself (no redirect to the hub), marked noindex
# 4. the wall secret inside the container is the hub's (the console's copy), so a signed-in admin is recognised, and
#    the app accepts a session signed with it: /api/session says "admin", and the sign-in route sends him on
check() {
  local base="${TT_CHECK_URL:-https://$DOMAIN}" fails=0 out code loc hub_host
  hub_host="${WALL_HUB#*://}"; hub_host="${hub_host%%/*}"
  pass() { echo -e "  \033[1;32mPASS\033[0m $*"; }
  fail() { echo -e "  \033[1;31mFAIL\033[0m $*"; fails=$((fails + 1)); }
  say "Checking $base"

  if docker ps --format '{{.Names}}' 2>/dev/null | grep -qx "$CONTAINER"; then
    out="$(docker exec "$CONTAINER" python -c "import urllib.request as u; r = u.urlopen('http://127.0.0.1:$PORT/api/health', timeout=5); print(r.status, r.read().decode()[:200])" 2>&1 || true)"
    case "$out" in "200 "*'"ok":true'*|"200 "*'"ok": true'*) pass "/api/health (inside the container): $out" ;; *) fail "/api/health (inside the container): ${out:-no answer}" ;; esac
  else
    fail "/api/health: container $CONTAINER is not running"
  fi

  # Signed out, a page is the app's own shell (it draws the splash): no data in it, never indexed.
  local p
  for p in / /threads; do
    out="$(curl -sS -D - -o /dev/null --max-time 15 -H 'Accept: text/html' "$base$p" 2>/dev/null | tr -d '\r' || true)"
    code="$(printf '%s\n' "$out" | awk 'toupper($1) ~ /^HTTP/ {c=$2} END {print c+0}')"
    if [ "$code" = 200 ] && printf '%s\n' "$out" | grep -qi '^content-type: *text/html' && printf '%s\n' "$out" | grep -qi '^x-robots-tag:.*noindex'; then
      pass "signed-out $p → 200, the page shell (splash), noindex"
    else
      fail "signed-out $p answered ${code:-nothing} $(printf '%s\n' "$out" | sed -n 's/^[Ll]ocation: /→ /p' | head -n1) (expected the app's page shell, 200 text/html, noindex)"
    fi
  done
  # The admin API: anything but a 2xx from the app is fine (the hub answers with a redirect or 401).
  for p in /api/threads /api/threads/1/messages /api/uploads /api/imports /api/shares /api/session /api/health /api; do
    code="$(curl -sS -o /dev/null --max-time 15 -w '%{http_code}' "$base$p" 2>/dev/null || echo 000)"
    if [[ "$code" =~ ^(30[1278]|401|403)$ ]]; then pass "signed-out $p → $code (walled)"; else fail "signed-out $p answered $code (must be walled)"; fi
  done

  # Signed out, a share link answers from the app: no redirect, noindex.
  out="$(curl -sS -D - -o /dev/null --max-time 15 "$base/s/x" 2>/dev/null | tr -d '\r' || true)"
  code="$(printf '%s\n' "$out" | awk 'toupper($1) ~ /^HTTP/ {c=$2} END {print c+0}')"
  if [ "$code" = 200 ] && printf '%s\n' "$out" | grep -qi '^x-robots-tag:.*noindex'; then
    pass "signed-out /s/x → 200 without the wall, noindex"
  elif [ "$code" = 200 ]; then
    fail "signed-out /s/x → 200 but no X-Robots-Tag: noindex"
  else
    fail "signed-out /s/x answered ${code:-nothing} $(printf '%s\n' "$out" | sed -n 's/^[Ll]ocation: /→ /p' | head -n1) (must answer without the wall)"
  fi
  code="$(curl -sS -o /dev/null --max-time 15 -w '%{http_code} %{redirect_url}' "$base/api/share/x" 2>/dev/null || echo 000)"
  case "$code" in 30*) fail "signed-out /api/share/x redirected ($code): the share API is behind the wall" ;; 000*) fail "signed-out /api/share/x: no answer" ;; *) pass "signed-out /api/share/x → ${code% } from the app (not walled)" ;; esac

  # Signed out, the sign-in address the web app uses goes to the hub and is set to come back to it.
  read -r code loc < <(curl -sS -o /dev/null --max-time 15 -H 'Accept: text/html' -w '%{http_code} %{redirect_url}\n' "$base/api/session/signin?next=%2Fthreads" 2>/dev/null || echo "000 -")
  if [[ "$code" =~ ^30[1278]$ ]] && [[ "$loc" == *"session%2Fsignin"* ]] && { [[ "$loc" == *"$hub_host"* ]] || [[ "$loc" == *"/auth/login"* ]]; }; then
    pass "signed-out /api/session/signin → $code to sign-in, coming back to it"
  else
    fail "signed-out /api/session/signin answered $code ${loc:+→ $loc} (expected a redirect to $hub_host sign-in that comes back to it)"
  fi

  # The app must hold the hub's wall secret, or it tells every signed-in admin that he is signed out. The secret is
  # compared by digest inside the container, then a session signed with it is sent to the app itself (not through
  # the proxy, which strips such headers): the same check a real sign-in has to pass. Nothing secret is printed.
  local want have
  want="$(console_wall_secret)"
  if [ "$(cat "$TT_CONF/wall" 2>/dev/null)" = off ]; then
    pass "wall secret: not checked (the sign-in wall is switched off for this app)"
  elif [ -z "$want" ]; then
    fail "wall secret: $CONSOLE_WSEC is missing, so the app's copy cannot be compared with the hub's"
  elif ! docker ps --format '{{.Names}}' 2>/dev/null | grep -qx "$CONTAINER"; then
    fail "wall secret: container $CONTAINER is not running"
  else
    want="$(printf '%s' "$want" | sha256sum | cut -d' ' -f1)"
    have="$(docker exec "$CONTAINER" python -c "import hashlib, os; print(hashlib.sha256((os.environ.get('TT_WALL_SECRET') or '').strip().encode()).hexdigest())" 2>/dev/null || true)"
    if [ -n "$have" ] && [ "$have" = "$want" ]; then
      pass "wall secret: the app holds the hub's (the console's copy)"
    else
      fail "wall secret: the app's is not the hub's, so signed-in admins are told they are signed out. Fix: bash $0"
    fi
    out="$(docker exec -e TT_CHECK_HOST="${base#*://}" -e TT_CHECK_PORT="$PORT" "$CONTAINER" python -c "$SESSION_PROBE" 2>&1 || true)"
    case "$out" in "admin 303 /threads") pass "a signed hub admin session is accepted: /api/session says admin, sign-in → /threads" ;; *) fail "a signed hub admin session is not accepted by the app: ${out:-no answer}" ;; esac
  fi

  if [ "$fails" -eq 0 ]; then say "All checks passed."; return 0; fi
  warn "$fails check(s) failed."; return 1
}

if [ "$MODE" = check ]; then check; exit $?; fi

# ------------------------------------------------------------------------------------------------- install / dry run
if [ "$MODE" = install ]; then
  [ "$(id -u)" -eq 0 ] || { echo "Run this as root."; exit 1; }
  command -v docker >/dev/null || { warn "Docker is required (Coolify installs it)."; exit 1; }
  docker compose version >/dev/null 2>&1 || { warn "The docker compose plugin is required."; exit 1; }
  if ! axf_coolify_proxy_running; then
    warn "Coolify's Traefik proxy (coolify-proxy) is not running. This app is only published through it: no nginx, nothing on 80/443. Start Coolify's proxy and re-run."
    exit 1
  fi
fi
[ -f "$COMPOSE_FILE" ] || { warn "Missing $COMPOSE_FILE (is DIR=$DIR the repo checkout?)"; exit 1; }

# ---- 1. folders ----
mkdir -p "$TT_CONF"; chmod 700 "$TT_CONF"
for d in "$TT_DATA" "$TT_DB_DIR"; do
  if [ -d "$d" ]; then say "kept $d"; else mkdir -p "$d"; say "created $d"; fi
  chmod 700 "$d"
done
mkdir -p -m 700 "$TT_DATA/uploads" "$TT_DATA/media"
if [ "$MODE" = install ]; then
  chown -R "$APP_UID:$APP_UID" "$TT_DATA"   # the app's user (uid $APP_UID); the database folder belongs to Postgres
  say "data folder $TT_DATA: owner uid $APP_UID, mode 0700 (uploads/, media/)"
fi

# ---- 2. secrets (0600; kept when they exist, generated when they don't; values never printed) ----
APP_ENV="$TT_CONF/app.env"; DB_ENV="$TT_CONF/db.env"
rand_hex() { openssl rand -hex "$1" 2>/dev/null || head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }
SHARE_SECRET="$(axf_env_value "$APP_ENV" TT_SHARE_SECRET)"
if [ "${#SHARE_SECRET}" -ge 32 ]; then say "TT_SHARE_SECRET: kept ($APP_ENV)"; else SHARE_SECRET="$(rand_hex 32)"; say "TT_SHARE_SECRET: generated ($APP_ENV)"; fi
DB_PASSWORD="$(axf_env_value "$DB_ENV" POSTGRES_PASSWORD)"
if [ -n "$DB_PASSWORD" ]; then say "database password: kept ($DB_ENV)"
else
  # A new password only for a new database: Postgres keeps the first one in its data folder.
  if [ -n "$(ls -A "$TT_DB_DIR" 2>/dev/null)" ]; then
    warn "$TT_DB_DIR holds a database but $DB_ENV has no password. Put POSTGRES_PASSWORD=<the old one> in $DB_ENV and re-run."
    exit 1
  fi
  DB_PASSWORD="$(rand_hex 24)"; say "database password: generated ($DB_ENV)"
fi
# The wall secret is axHub's AXHUB_WALL_SECRET; the console keeps the same value, so it is taken from there, and the
# console's copy wins over the one kept in app.env (a kept copy that differs is a stale or damaged one). It is taken
# exactly as the console takes it: the secret may be words with spaces between them, and a copy without the spaces
# verifies nothing, so every signed-in admin would be told he is signed out.
WALL_SECRET="${AXF_WALL_SECRET:-}"; WSEC_FROM=arg
if [ -z "$WALL_SECRET" ]; then WALL_SECRET="$(console_wall_secret)"; WSEC_FROM="the console ($CONSOLE_WSEC)"; fi
[ -n "$WALL_SECRET" ] || { WALL_SECRET="$(axf_env_value "$APP_ENV" TT_WALL_SECRET)"; WSEC_FROM=kept; }
[ -n "$WALL_SECRET" ] || WSEC_FROM=none
case "$WALL_SECRET" in
  *$'\n'*|*$'\r'*|*\#*|*\'*|*\"*|*\\*|*\$*|" "*|*" ")
    warn "The wall secret holds a character an env file cannot carry unchanged (a quote, #, \$, backslash, line break, or a space at either end). Set a secret of letters, digits and single spaces on the hub and the console, then re-run."
    exit 1 ;;
esac

WALLF="$TT_CONF/wall"
axf_save_choice "$WALLF" "${AXF_WALL:-}"
WALL="$(cat "$WALLF" 2>/dev/null || echo on)"; [ "$WALL" = off ] || WALL=on
TRUST_WALL=0
if [ "$WALL" = on ] && [ "${#WALL_SECRET}" -ge 32 ]; then TRUST_WALL=1; fi

(umask 077
  { echo "# Text Threads app secrets: written by deploy/install-text-threads.sh. Root only (0600); never commit."
    echo "TT_DATABASE_URL=postgresql://text_threads:$DB_PASSWORD@db:5432/text_threads"
    echo "TT_SHARE_SECRET=$SHARE_SECRET"
    echo "TT_TRUST_WALL=$TRUST_WALL"
    echo "TT_WALL_SECRET=$WALL_SECRET"
  } > "$APP_ENV.tmp"
  { echo "# Text Threads database: written by deploy/install-text-threads.sh. Root only (0600); never commit."
    echo "POSTGRES_USER=text_threads"
    echo "POSTGRES_DB=text_threads"
    echo "POSTGRES_PASSWORD=$DB_PASSWORD"
  } > "$DB_ENV.tmp")
chmod 600 "$APP_ENV.tmp" "$DB_ENV.tmp"; mv -f "$APP_ENV.tmp" "$APP_ENV"; mv -f "$DB_ENV.tmp" "$DB_ENV"
say "wrote $APP_ENV and $DB_ENV (0600)"

# ---- 3. Traefik labels ----
if [ "$MODE" = install ]; then NET="$(axf_coolify_network)"; else NET="${TT_PROXY_NETWORK:-coolify}"; fi
[ -n "$NET" ] || { warn "Could not find the Docker network Coolify's proxy is on."; exit 1; }
# Coolify names its entry points http/https (Traefik's own defaults are web/websecure): use whatever the proxy has.
EP_HTTPS=https; EP_HTTP=http
if [ "$MODE" = install ]; then
  PROXY_CMD="$(docker inspect coolify-proxy --format '{{range .Config.Cmd}}{{println .}}{{end}}{{range .Args}}{{println .}}{{end}}' 2>/dev/null || true)"
  e="$(printf '%s\n' "$PROXY_CMD" | sed -nE 's/^--entry[pP]oints\.([A-Za-z0-9_-]+)\.address=:443$/\1/p' | head -n1)"; [ -z "$e" ] || EP_HTTPS="$e"
  e="$(printf '%s\n' "$PROXY_CMD" | sed -nE 's/^--entry[pP]oints\.([A-Za-z0-9_-]+)\.address=:80$/\1/p' | head -n1)"; [ -z "$e" ] || EP_HTTP="$e"
fi

LABELS=()
axf_router_labels LABELS "$R" "$DOMAIN" "$PORT" "$NET"
# The strip middleware is always there: no client can hand the app its own X-Auth-* headers on either router.
IFS=, read -ra _hdrs <<< "$AXF_WALL_HEADERS"
for h in "${_hdrs[@]}"; do LABELS+=(-l "traefik.http.middlewares.$R-strip.headers.customrequestheaders.$h="); done
LABELS+=(-l "traefik.http.middlewares.$R-body.buffering.maxRequestBodyBytes=$BODY_MAX"
  -l "traefik.http.middlewares.$R-body.buffering.memRequestBodyBytes=$BODY_MEM"
  -l "traefik.http.middlewares.$R-sharebody.buffering.maxRequestBodyBytes=$SHARE_BODY_MAX"
  -l "traefik.http.middlewares.$R-sharebody.buffering.memRequestBodyBytes=$SHARE_BODY_MAX")
if [ "$WALL" = on ]; then
  # Admins only (no user_paths): Brett signs in at the hub. Strip → wall → body buffer: nobody signed out can make
  # Traefik buffer a body.
  axf_wall_labels LABELS "$R" "$(axf_wall_verify_url "$WALL_HUB")"
  LABELS+=(-l "traefik.http.routers.$R.middlewares=$R-strip,$R-wall,$R-body")
else
  LABELS+=(-l "traefik.http.routers.$R.middlewares=$R-strip,$R-body")
fi
# The public router: higher priority, no wall, only the share API and the built web app (nothing else under /api).
RS="$R-share"
LABELS+=(-l "traefik.http.routers.$RS.rule=Host(\`$DOMAIN\`) && ($SHARE_PATHS)"
  -l "traefik.http.routers.$RS.priority=1000"
  -l "traefik.http.routers.$RS.entrypoints=https"
  -l "traefik.http.routers.$RS.tls=true"
  -l "traefik.http.routers.$RS.tls.certresolver=letsencrypt"
  -l "traefik.http.routers.$RS.service=$R"
  -l "traefik.http.routers.$RS.middlewares=$R-strip,$R-sharebody")

# -l key=value pairs → the compose override (last value of a key wins; $ escaped for compose; YAML single quotes).
LABELS_YML="$TT_CONF/traefik.yml"
{
  echo "# Generated by deploy/install-text-threads.sh on every run: Traefik labels for the app. Do not edit."
  echo "services:"
  echo "  app:"
  echo "    labels:"
  declare -A seen=(); declare -a order=()
  for ((i = 0; i < ${#LABELS[@]}; i++)); do
    [ "${LABELS[$i]}" = -l ] || continue
    kv="${LABELS[$((i + 1))]}"; k="${kv%%=*}"; v="${kv#*=}"
    case "$k" in *.entrypoints) case "$v" in https) v="$EP_HTTPS" ;; http) v="$EP_HTTP" ;; esac ;; esac
    [ -n "${seen[$k]+x}" ] || order+=("$k")
    seen[$k]="$v"
  done
  for k in "${order[@]}"; do
    v="${seen[$k]//\$/\$\$}"; v="${v//\'/\'\'}"
    printf "      '%s': '%s'\n" "$k" "$v"
  done
} > "$LABELS_YML.tmp"
chmod 600 "$LABELS_YML.tmp"; mv -f "$LABELS_YML.tmp" "$LABELS_YML"
say "wrote $LABELS_YML: $R (wall $WALL) + $RS (public: /api/share/ and the web app outside /api), entry points $EP_HTTP/$EP_HTTPS"

COMPOSE_ENV="$TT_CONF/compose.env"
(umask 077; cat > "$COMPOSE_ENV.tmp" <<ENV
# Generated by deploy/install-text-threads.sh: paths and names for apps/text-threads/docker-compose.yml (no secrets).
TT_IMAGE=$TT_IMAGE
TT_PUBLIC_URL=https://$DOMAIN
TT_WALL_HUB=$WALL_HUB
TT_PROXY_NETWORK=$NET
TT_HOST_DATA_DIR=$TT_DATA
TT_HOST_DB_DIR=$TT_DB_DIR
TT_APP_ENV_FILE=$APP_ENV
TT_DB_ENV_FILE=$DB_ENV
ENV
)
chmod 600 "$COMPOSE_ENV.tmp"; mv -f "$COMPOSE_ENV.tmp" "$COMPOSE_ENV"
say "wrote $COMPOSE_ENV"
COMPOSE=(docker compose -f "$COMPOSE_FILE" -f "$LABELS_YML" --env-file "$COMPOSE_ENV")

if [ "$MODE" = dry ]; then
  say "Dry run: nothing built or started. Traefik labels:"
  sed -n 's/^      //p' "$LABELS_YML"
  if command -v docker >/dev/null && docker compose version >/dev/null 2>&1; then
    "${COMPOSE[@]}" config --quiet && say "docker compose config: valid"
  fi
  exit 0
fi

# Entry point read timeout: Traefik v3 cuts a request body after 60 s by default, i.e. a 5 MiB chunk needs about
# 0.7 Mbit/s. Coolify owns the proxy's settings, so this only says what to change.
if ! printf '%s\n' "$PROXY_CMD" | grep -q "entrypoints\.$EP_HTTPS\.transport\.respondingTimeouts\.readTimeout"; then
  warn "Coolify's proxy keeps Traefik's 60 s read timeout: a 5 MiB chunk on a phone slower than ~0.7 Mbit/s fails (the uploader retries it)."
  warn "  To raise it: Coolify → Servers → localhost → Proxy, add to the command list"
  warn "    - '--entrypoints.$EP_HTTPS.transport.respondingTimeouts.readTimeout=600s'"
  warn "  then Save and Restart Proxy (every site on the proxy blinks for a few seconds)."
fi

# ---- 4. build + start ----
PREV="$(docker inspect "$CONTAINER" --format '{{.Image}}' 2>/dev/null || true)"
say "Building $TT_IMAGE (first build takes a few minutes: npm ci + vite + pip)"
nice -n 10 "${COMPOSE[@]}" build -q app
say "Starting (compose recreates only what changed)"
"${COMPOSE[@]}" up -d --remove-orphans 2>&1 | sed 's/^/[text-threads] /'
NOW="$(docker inspect "$CONTAINER" --format '{{.Image}}' 2>/dev/null || true)"
if [ "$PREV" = "$NOW" ]; then say "image unchanged; app left as it was"; else say "app runs the new image"; fi

# ---- 5. health, deploy log, checks ----
STATE=starting
for _ in $(seq 1 45); do
  STATE="$(docker inspect "$CONTAINER" --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' 2>/dev/null || echo missing)"
  [ "$STATE" = healthy ] && break
  sleep 2
done
SHA="$(git -C "$DIR" rev-parse HEAD 2>/dev/null || true)"
DEPLOY_LOG="${AXF_DEPLOY_LOG:-$DIR/.axf-console/deploys/log.jsonl}"
if [ "$STATE" = healthy ]; then
  say "$CONTAINER is healthy"
  [ -z "$SHA" ] || axf_deploy_log "$DEPLOY_LOG" text-threads "$SHA"
else
  warn "$CONTAINER is $STATE after 90 s. Last log lines:"
  docker logs --tail 30 "$CONTAINER" 2>&1 | sed 's/^/    /'
  [ -z "$SHA" ] || axf_deploy_log "$DEPLOY_LOG" text-threads "$SHA" "" failed
fi
docker ps --filter 'name=^text-threads' --format '{{.Names}} is {{.Status}}' | sed 's/^/[text-threads] /'

if [ "$WALL" = off ]; then
  warn "Sign-in wall OFF (AXF_WALL=on bash $0 turns it back on). The admin API lets nobody in; only share links work."
elif [ "$TRUST_WALL" = 0 ]; then
  warn "No wall secret: the admin is walled, but the app can't verify the hub's headers, so admins get 401."
  warn "  Fix: AXF_WALL_SECRET=<axHub's AXHUB_WALL_SECRET> bash $0   (the console keeps it in $CONSOLE_WSEC)"
else
  say "Sign-in wall ON: admin pages and API need a hub admin at $WALL_HUB; wall secret from $WSEC_FROM"
fi

SERVER_IP="$(curl -fsS -4 --max-time 10 https://ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')"
DNS_IP="$(getent hosts "$DOMAIN" | awk '{print $1}' | tail -n1 || true)"
if [ "$DNS_IP" = "$SERVER_IP" ]; then
  say "DNS: $DOMAIN → $SERVER_IP"
  check || warn "Checks failed (the first certificate can take a minute: re-run with --check)."
else
  warn "DNS: $DOMAIN points to '${DNS_IP:-nothing}', this server is $SERVER_IP. Add an A record 'johnny' → $SERVER_IP in the amberxai.com zone; HTTPS starts once it resolves. Then: bash $0 --check"
fi
say "Done. Admin: https://$DOMAIN  ·  share links: https://$DOMAIN/s/<token>  ·  data: $TT_DATA  ·  config: $TT_CONF"
