#!/usr/bin/env bash
# Takes the axHub web UI off the VPS and sends its web addresses to the console (Brett, Dec 20 2026).
#
#   bash /opt/axf/deploy/axhub-web-retire.sh            retire it (safe to re-run; the console installer runs this)
#   bash /opt/axf/deploy/axhub-web-retire.sh --check    say what is left; exit 0 only when it is fully retired
#   bash /opt/axf/deploy/axhub-web-retire.sh --undo     take the redirect away again (the hub answers / itself)
#
# What the web UI was: the `axhub-web` container, which took only the page paths of the hub's host (/, /index.html,
# /assets/…) above the hub's own router. Every hub page address ends there: the hub itself answers its page paths
# (/apps, /auth/admin/approvals/<id>, /auth/account, /handoff/<run> …) with a redirect to /#/<route>.
#
# What this does, in this order:
#   1. writes one Traefik file (Coolify's dynamic folder): GET / and /index.html on the hub's host answer with a
#      redirect to the console. A browser keeps the #/<route> part across a redirect, and the console opens the same
#      page from it (apps/console-web/src/hubPages/route.ts → followHubHash), so /#/approvals/<id> lands on that
#      request in the console, /#/apps on the console's Apps page, and so on;
#   2. checks that the redirect really answers; if it doesn't, the file is taken away again and nothing else changes;
#   3. removes the axhub-web container, its image, its 5-minute update script and its cron.
#
# What it never touches: the hub's own container and every other path of its host (/mcp, /healthz, /auth/* sign-in
# and API, /oauth*, /.well-known/*, /data*, /apps.json, /apps/download/…, approvals, jobs): the router matches two
# exact page paths, GET and HEAD only.
# Rollback: --undo, then `bash /opt/axf/apps/axhub-web/deploy/install.sh` (the archived source) brings the app back.
set -euo pipefail

HUB_DOMAIN="${HUB_DOMAIN:-axhub.amberxai.com}"
CONSOLE_DOMAIN="${CONSOLE_DOMAIN:-console.amberxai.com}"
NAME="${AXHUB_WEB_NAME:-axhub-web}"
DYNAMIC_DIR="${AXF_TRAEFIK_DYNAMIC:-/data/coolify/proxy/dynamic}"
CRON_DIR="${AXF_CRON_DIR:-/etc/cron.d}"
BIN_DIR="${AXF_BIN_DIR:-/usr/local/bin}"
VERIFY_TRIES="${AXF_RETIRE_VERIFY_TRIES:-15}"   # one a second: Traefik picks a new file up within a few
FILE="$DYNAMIC_DIR/$NAME-retired.yaml"
TARGET="https://$CONSOLE_DOMAIN/"

say() { echo "[axhub-web-retire] $*"; }
ok_name() { printf '%s' "$1" | grep -Eq '^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$'; }
if ! ok_name "$HUB_DOMAIN" || ! ok_name "$CONSOLE_DOMAIN" || ! ok_name "$NAME"; then say "HUB_DOMAIN, CONSOLE_DOMAIN and the app name must be plain host names"; exit 2; fi
[ "$HUB_DOMAIN" != "$CONSOLE_DOMAIN" ] || { say "the console can't be on the hub's own host"; exit 2; }

app_left() {  # what of the old app is still here, one item per line
  [ ! -f "$CRON_DIR/$NAME" ] || echo "its cron ($CRON_DIR/$NAME)"
  [ ! -e "$BIN_DIR/$NAME-update" ] || echo "its update script ($BIN_DIR/$NAME-update)"
  ! docker ps -a --format '{{.Names}}' 2>/dev/null | grep -qx "$NAME" || echo "its container ($NAME)"
}

redirect_yaml() {
  cat <<EOF
# Written by deploy/axhub-web-retire.sh: the axHub web UI is retired. The hub's page addresses open the console.
# Only GET / and /index.html on the hub's host; every other path stays with the hub's own container.
http:
  routers:
    $NAME-retired:
      rule: Host(\`$HUB_DOMAIN\`) && (Path(\`/\`) || Path(\`/index.html\`)) && (Method(\`GET\`) || Method(\`HEAD\`))
      entryPoints:
        - https
      priority: 2000
      middlewares:
        - $NAME-retired-to-console
      service: noop@internal
      tls:
        certResolver: letsencrypt
  middlewares:
    $NAME-retired-to-console:
      redirectRegex:
        regex: "^.*\$"
        replacement: "$TARGET"
        permanent: false
EOF
}

redirect_current() { [ -f "$FILE" ] && [ "$(cat "$FILE")" = "$(redirect_yaml)" ]; }

# Does the hub's host answer / with a redirect to the console? Asked of this machine's own proxy.
redirect_answers() {
  local out
  out="$(curl -s -o /dev/null -m 10 --resolve "$HUB_DOMAIN:443:127.0.0.1" -w '%{http_code} %{redirect_url}' "https://$HUB_DOMAIN/" 2>/dev/null || true)"
  case "$out" in "302 $TARGET"|"307 $TARGET") return 0 ;; *) return 1 ;; esac
}

case "${1:-}" in
  --check)
    left="$(app_left)"
    [ -z "$left" ] || { say "the old app is still here:"; printf '%s\n' "$left" | sed 's/^/  /'; }
    redirect_current || say "no redirect to the console ($FILE is missing or out of date)"
    if [ -z "$left" ] && redirect_current; then say "retired: https://$HUB_DOMAIN/ opens $TARGET"; exit 0; fi
    exit 1 ;;
  --undo)
    rm -f "$FILE"
    say "Redirect removed: the hub answers https://$HUB_DOMAIN/ itself. The old app: bash apps/axhub-web/deploy/install.sh"
    exit 0 ;;
  "") ;;
  -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
  *) say "unknown option $1 (--check, --undo)"; exit 2 ;;
esac

[ -d "$DYNAMIC_DIR" ] || { say "No Coolify proxy folder at $DYNAMIC_DIR: nothing changed (the redirect needs Coolify's Traefik)."; exit 1; }

# ---- 1 + 2. the redirect, proven before anything is removed ----
if redirect_current; then
  say "Redirect already in place ($FILE)"
else
  redirect_yaml > "$FILE.tmp" && chmod 644 "$FILE.tmp" && mv "$FILE.tmp" "$FILE"
  say "Wrote $FILE"
fi
answered=0
for _ in $(seq 1 "$VERIFY_TRIES"); do
  if redirect_answers; then answered=1; break; fi
  sleep 1
done
if [ "$answered" != 1 ]; then
  rm -f "$FILE"
  say "https://$HUB_DOMAIN/ did not answer with a redirect to $TARGET: the redirect was taken away again and the old app was left as it was."
  exit 1
fi
say "https://$HUB_DOMAIN/ now opens $TARGET (a #/<route> address opens the same page there)"

# ---- 3. the old app ----
rm -f "$CRON_DIR/$NAME" "$BIN_DIR/$NAME-update"   # the cron first, so nothing starts the container again
docker rm -f "$NAME" >/dev/null 2>&1 || true
docker image rm "$NAME:latest" >/dev/null 2>&1 || true
left="$(app_left)"
[ -z "$left" ] || { say "Could not remove:"; printf '%s\n' "$left" | sed 's/^/  /'; exit 1; }
say "Removed the $NAME container, its image, update script and cron. The hub itself was not touched."
