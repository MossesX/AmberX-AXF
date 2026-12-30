#!/usr/bin/env bash
# Undo of the console split: points everything back at the console. No data moves in the split (every row stays in
# Postgres), so nothing here moves or deletes data; it only changes where calls go.
#
#   deploy/backend/undo.sh [--sandbox] [--dry-run]        the sandbox (default)
#   deploy/backend/undo.sh --live [--dry-run]              the live console; refused without --live
#
#   1. axHub: when deploy/axhub/axf-backend.downstream.json is there, runs
#      node deploy/axhub/connect.mjs axf-backend.downstream.json [live --live] --remove, which points axHub's
#      `devconsole` service back at the console (devconsole.downstream.json). The token it needs comes from the
#      environment (AMBERX_MCP_TOKEN), or from the connection file's own env file when that is readable.
#   2. the console: takes its back end address ($AXF_BACKEND_ADDRESS_KEY, AMBERX_BACKEND_URL) out of its env file
#      (live /etc/devconsole/env, sandbox /etc/devconsole-sandbox/env). A running console keeps the address it
#      started with until it is made again (its installer); the script says so when that is the case.
#   3. the back end: stops its container (live axf-backend, sandbox axf-backend-sandbox). It is stopped, not
#      removed: `docker start <name>` brings it back.
# Each part says done, nothing to do, or failed; the script exits non-zero when any part failed.
#
# Environment (names only): AXF_BACKEND_CONTAINER, DEVCONSOLE_ENV_FILE, AXF_BACKEND_ADDRESS_KEY (override the
# defaults above), AMBERX_MCP_TOKEN, and connect.mjs's own AXHUB_SANDBOX_CONTAINER / AXHUB_LIVE_CONTAINER.
set -uo pipefail

TARGET=sandbox
DRY=0
for a in "$@"; do
  case "$a" in
    --live) TARGET=live ;;
    --sandbox) TARGET=sandbox ;;
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    live) printf 'undo: the live console needs --live\n' >&2; exit 2 ;;
    *) printf 'undo: unknown argument %s\n' "$a" >&2; exit 2 ;;
  esac
done

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
CONNECTION="$REPO/deploy/axhub/axf-backend.downstream.json"
KEY="${AXF_BACKEND_ADDRESS_KEY:-AMBERX_BACKEND_URL}"
if [ "$TARGET" = live ]; then
  CONTAINER="${AXF_BACKEND_CONTAINER:-axf-backend}"
  ENV_FILE="${DEVCONSOLE_ENV_FILE:-/etc/devconsole/env}"
  CONSOLE=devconsole
  HUB_ARGS=(live --live)
else
  CONTAINER="${AXF_BACKEND_CONTAINER:-axf-backend-sandbox}"
  ENV_FILE="${DEVCONSOLE_ENV_FILE:-/etc/devconsole-sandbox/env}"
  CONSOLE=devconsole-sandbox
  HUB_ARGS=()
fi
case "$KEY" in ''|*[!A-Z0-9_]*) printf 'undo: AXF_BACKEND_ADDRESS_KEY is upper case letters, digits and _\n' >&2; exit 2 ;; esac

failed=0
say() { printf '%s\n' "$*"; }
run() { if [ "$DRY" = 1 ]; then say "  would run: $*"; else "$@"; fi; }
say "Undo of the console split on the $TARGET$([ "$DRY" = 1 ] && echo ' (dry run: nothing is changed)'). No data is moved or deleted."

# 1. axHub
say "1. axHub: point the devconsole service back at the console"
if [ ! -f "$CONNECTION" ]; then
  say "   nothing to do: there is no deploy/axhub/axf-backend.downstream.json"
else
  if [ -z "${AMBERX_MCP_TOKEN:-}" ]; then
    # the connection file names where its token is kept; read only that one variable from it, never print it
    TOKEN_FILE="$(node -e 'try{process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).auth?.file||"")}catch{}' "$REPO/deploy/axhub/devconsole.downstream.json")"
    if [ -n "$TOKEN_FILE" ] && [ -r "$TOKEN_FILE" ]; then
      AMBERX_MCP_TOKEN="$(sed -n 's/^AMBERX_MCP_TOKEN=//p' "$TOKEN_FILE" | tail -n 1)"
      export AMBERX_MCP_TOKEN
    fi
  fi
  dry_flag=(); [ "$DRY" = 1 ] && dry_flag=(--dry-run)
  node "$REPO/deploy/axhub/connect.mjs" axf-backend.downstream.json "${HUB_ARGS[@]}" --remove "${dry_flag[@]}"; rc=$?
  if [ "$rc" = 0 ]; then
    say "   done"
  elif [ "$rc" = 3 ]; then
    say "   nothing to do: there is no $TARGET axHub on this host, so nothing is connected to the back end"
  else
    say "   FAILED: connect.mjs --remove did not finish (see above); axHub may still call the back end"
    failed=1
  fi
fi

# 2. the console's back end address
say "2. console: take $KEY out of $ENV_FILE"
if [ ! -f "$ENV_FILE" ]; then
  say "   nothing to do: there is no $ENV_FILE"
elif ! grep -q "^$KEY=" "$ENV_FILE" 2>/dev/null; then
  say "   nothing to do: $ENV_FILE has no $KEY"
elif [ "$DRY" = 1 ]; then
  say "  would remove the $KEY line from $ENV_FILE"
else
  tmp="$(mktemp "$ENV_FILE.XXXXXX")" \
    && grep -v "^$KEY=" "$ENV_FILE" > "$tmp"; rc=$?
  # grep exits 1 when every line was removed; that is still a good file
  if [ -n "${tmp:-}" ] && [ "$rc" -le 1 ] && chmod --reference="$ENV_FILE" "$tmp" && mv "$tmp" "$ENV_FILE"; then
    say "   done"
  else
    rm -f "${tmp:-}"
    say "   FAILED: could not rewrite $ENV_FILE"
    failed=1
  fi
fi
if docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$CONSOLE" 2>/dev/null | grep -q "^$KEY="; then
  say "   the running $CONSOLE still has $KEY from its start: make it again with its installer to drop it"
fi

# 3. the back end's container
say "3. back end: stop the container $CONTAINER"
state="$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || true)"
if [ -z "$state" ]; then
  say "   nothing to do: there is no container $CONTAINER"
elif [ "$state" != true ]; then
  say "   nothing to do: $CONTAINER is already stopped"
elif run docker stop "$CONTAINER"; then
  say "   done (docker start $CONTAINER brings it back)"
else
  say "   FAILED: docker stop $CONTAINER"
  failed=1
fi

if [ "$failed" = 1 ]; then say "Undo did not finish: fix the FAILED part above and run it again (it is safe to repeat)."; exit 1; fi
say "Undo finished: everything points at the console again."
