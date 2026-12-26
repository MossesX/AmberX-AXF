#!/usr/bin/env bash
# The sandbox at sandbox.amberxai.com: a second Dev Console (the AmberX shell, apps/devconsole) running off a test copy
# of the repo, so nothing done in it touches anything live. Run as root from the live checkout of AmberX-AXF; safe to
# re-run.
#
#   sudo bash deploy/install-sandbox.sh                  make the test copy (from main) if there is none, then install
#                                                        or update the sandbox container and its 5-minute tick
#   sudo bash deploy/install-sandbox.sh --check          only the checks; changes nothing
#   sudo bash deploy/install-sandbox.sh --reset [branch] a fresh test copy now (default main), then rebuild the sandbox
#   sudo bash deploy/install-sandbox.sh --tick           the 5-minute cron: runs the oldest reset asked from the Sandbox
#                                                        plugin (in either Dev Console), else keeps the container up
#
# What is the sandbox's own, and never the live one's:
#   the repo     $SANDBOX_HOME/repo: a clone of the live checkout (no hard links, so no shared objects) that can never
#                push: its push address is a dead one. It is made again from the live checkout's copy of a branch on a
#                reset (the remote-tracking ref first, then the local branch), and nothing ever goes the other way: the
#                live checkout is only read (git fetch from it), never written
#   the container devconsole-sandbox (router devconsole-sandbox), built from the test copy, read-only, no volume
#   the database amberx_sandbox with role amberx_sandbox, in the data container's Postgres; the live `amberx` database
#                is only read and updated for the Sandbox plugin's own reset rows (owner plugins/sandbox, table requests)
#   the state    $STATE_DIR (env file 0600, the wall choice), $SANDBOX_HOME/deploys.jsonl (its deploy-log@1 records),
#                /etc/cron.d/devconsole-sandbox, /var/log/devconsole-sandbox-update.log
# Shared on purpose: axHub's sign-in wall (hub admins only here: AXF_WALL_USERS=off, so a hub user never reaches
# anything unmerged), read from the live Dev Console's env file and never
# written there; Coolify's Traefik; the data container's Postgres server (a separate database in it).
#
# The installer that builds and runs the container is the LIVE checkout's deploy/install-devconsole.sh, pointed at the
# test copy (AXF_DIR) with the sandbox's own names. The copy's own installer never runs: a branch whose installer
# predates the sandbox names would otherwise reach for the live container and database.
#
# Environment (names only): AXF_DIR (the live checkout; this script's), SANDBOX_HOME (/srv/devconsole-sandbox),
#   SANDBOX_STATE_DIR (/etc/devconsole-sandbox), DEVCONSOLE_STATE_DIR (/etc/devconsole, read only), SANDBOX_CRON_DIR
#   (/etc/cron.d), AXF_DATA_DB (axf-data-db), AXF_DATA_PG_ADMIN (axf), AXF_WALL (on|off, the sandbox's own choice)
#
# DNS: an A record `sandbox` → the VPS (31.97.13.252) in the amberxai.com zone, made once like devconsole's (see the
# header of install-devconsole.sh); this script only reads DNS.
#
# Roll back: docker rm -f devconsole-sandbox; rm -f /etc/cron.d/devconsole-sandbox /etc/cron.d/devconsole-sandbox-build-studio-copy   (the copy, the state and the
# amberx_sandbox database are kept; rm -rf $SANDBOX_HOME and DROP DATABASE amberx_sandbox remove them by hand)
set -euo pipefail

LIVE="${AXF_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
# shellcheck source=framework/deploy/axf-deploy.sh
. "$LIVE/framework/deploy/axf-deploy.sh"

NAME=devconsole-sandbox
DOMAIN=sandbox.amberxai.com
SANDBOX_HOME="${SANDBOX_HOME:-/srv/devconsole-sandbox}"
COPY="$SANDBOX_HOME/repo"
STATE_DIR="${SANDBOX_STATE_DIR:-/etc/$NAME}"
LIVE_ENV="${DEVCONSOLE_STATE_DIR:-/etc/devconsole}/env"
CRON_DIR="${SANDBOX_CRON_DIR:-/etc/cron.d}"
LOG="${SANDBOX_LOG:-/var/log/$NAME-update.log}"
DB="${AXF_DATA_DB:-axf-data-db}"
PG_ADMIN="${AXF_DATA_PG_ADMIN:-axf}"
PG_NAME=amberx_sandbox
# where the Sandbox plugin's reset rows are: the live Dev Console's database and the sandbox's own
REQUEST_DBS="amberx $PG_NAME"
NO_PUSH="no-push://the-sandbox-never-pushes"

say() { echo -e "\033[1;35m[$NAME]\033[0m $*"; }
die() { say "$*"; exit 1; }

MODE=install; BRANCH=main
case "${1:-}" in
  --check) MODE=check ;;
  --tick) MODE=tick ;;
  --reset) MODE=reset; BRANCH="${2:-main}" ;;
  "") ;;
  *) echo "Unknown option: $1" >&2; exit 2 ;;
esac
[ "$(id -u)" -eq 0 ] || [ -n "${DEVCONSOLE_DRY:-}" ] || die "Run this as root."

# A branch is a plain name: what the Sandbox plugin lets through, checked again here before git or SQL sees it.
branch_ok() {
  case "$1" in ""|-*|*..*|*/|*.lock|*[!A-Za-z0-9._/-]*) return 1 ;; esac
  [ "${#1}" -le 100 ]
}

# ---------------------------------------------------------------------------------------------------- the test copy

copy_sha() { git -C "$COPY" rev-parse HEAD 2>/dev/null || true; }

# make_copy <branch>: the copy, made if missing, then moved to the live checkout's copy of <branch>. Reads the live
# checkout only; everything it writes is under $SANDBOX_HOME.
make_copy() {
  local b="$1" ref=""
  branch_ok "$b" || { say "\"$b\" is not a branch name the sandbox copies from."; return 1; }
  if git -C "$LIVE" rev-parse -q --verify "refs/remotes/origin/$b^{commit}" >/dev/null 2>&1; then ref="refs/remotes/origin/$b"
  elif git -C "$LIVE" rev-parse -q --verify "refs/heads/$b^{commit}" >/dev/null 2>&1; then ref="refs/heads/$b"
  else say "The live checkout has no branch \"$b\" (fetched or local)."; return 1; fi
  mkdir -p "$SANDBOX_HOME"; chmod 700 "$SANDBOX_HOME"
  if [ ! -d "$COPY/.git" ]; then
    rm -rf "$COPY"
    git clone --quiet --no-hardlinks --no-checkout "$LIVE" "$COPY" || { say "Could not clone the live checkout into $COPY."; return 1; }
  fi
  # never a way back: the copy's only remote can be fetched from and never pushed to, and it keeps no credentials
  git -C "$COPY" remote set-url --push origin "$NO_PUSH"
  git -C "$COPY" config --unset-all credential.helper >/dev/null 2>&1 || true
  git -C "$COPY" fetch --quiet --no-tags origin "+$ref:refs/sandbox/source" || { say "Could not fetch $ref from the live checkout."; return 1; }
  git -C "$COPY" checkout --quiet --force --detach refs/sandbox/source || { say "Could not check out the copy of $b."; return 1; }
  git -C "$COPY" clean -qfdx
  say "Test copy: $b at $(copy_sha | cut -c1-12) in $COPY."
}

# ---------------------------------------------------------------------------------------------------- the container

# run_installer [install-devconsole.sh args…]: the live installer, on the test copy, with every name the sandbox's own.
run_installer() {
  local secret; secret="$(axf_env_value "$LIVE_ENV" AMBERX_WALL_SECRET)"
  env -u AXF_WALL_SECRET -u DOMAIN -u NAME \
    AXF_DIR="$COPY" DOMAIN="$DOMAIN" NAME="$NAME" \
    DEVCONSOLE_TARGET="$NAME" DEVCONSOLE_ROUTER="$NAME" DEVCONSOLE_PG_ROLE="$PG_NAME" DEVCONSOLE_PG_DATABASE="$PG_NAME" \
    DEVCONSOLE_STATE_DIR="$STATE_DIR" DEVCONSOLE_CRON=off DEVCONSOLE_LOG="$LOG" AMBERX_SANDBOX=1 AXF_WALL_USERS=off \
    AXF_DEPLOY_LOG="$SANDBOX_HOME/deploys.jsonl" ${secret:+AXF_WALL_SECRET="$secret"} \
    bash "$LIVE/deploy/install-devconsole.sh" "$@"
}

install_cron() {
  [ -d "$CRON_DIR" ] || return 0
  printf '%s\n' "*/5 * * * * root bash $LIVE/deploy/install-sandbox.sh --tick >> $LOG 2>&1" > "$CRON_DIR/$NAME"
  chmod 644 "$CRON_DIR/$NAME"
  # Build Studio's store, kept fresh in the sandbox's own database from the old one until the switch: the same quick
  # reading as the live console's (deploy/build-studio-copy.mjs). It only reads the old rows.
  if COPY_NODE="$(command -v node 2>/dev/null)" && [ -f "$LIVE/deploy/build-studio-copy.mjs" ]; then
    BUILD_STUDIO_COPY_CRON_DIR="$CRON_DIR" BUILD_STUDIO_COPY_STATE_DIR="$STATE_DIR" "$COPY_NODE" "$LIVE/deploy/build-studio-copy.mjs" install --to sandbox >> "$LOG" 2>&1 || true
  fi
}

# ---------------------------------------------------------------------------------------------------- the resets asked

psql_in() { docker exec -i "$DB" psql -q -X -At --set ON_ERROR_STOP=1 -U "$PG_ADMIN" -d "$1"; }

# The oldest reset asked in any Dev Console: "<db> <id> <branch>", or nothing. A database that is not there yet (the
# sandbox's before its first install) answers nothing.
next_request() {
  local db
  for db in $REQUEST_DBS; do
    printf '%s\n' "SELECT coalesce(data->>'askedAt', '') || ' ' || '$db' || ' ' || id || ' ' || coalesce(data->>'branch', '') FROM amberx_rows WHERE owner = 'plugins/sandbox' AND tbl = 'requests' AND data->>'state' = 'asked';" \
      | psql_in "$db" 2>/dev/null || true
  done | awk 'NF == 4' | sort | head -n1 | cut -d' ' -f2-4
}

# mark <db> <id> <state> [sha] [note]: what happened, written back into the plugin's own row.
mark() {
  local db="$1" id="$2" state="$3" sha="${4:-}" note="${5:-}" at
  case "$id" in r[0-9][0-9][0-9][0-9][0-9][0-9]) ;; *) return 0 ;; esac
  case "$state" in running|done|failed) ;; *) return 0 ;; esac
  case "$sha" in *[!0-9a-f]*) sha="" ;; esac
  note="$(printf '%s' "$note" | tr -cd 'A-Za-z0-9 ._:/-' | cut -c1-200)"
  at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  psql_in "$db" >/dev/null <<SQL || say "Could not write back reset $id in $db."
UPDATE amberx_rows SET data = data || jsonb_build_object('state', '$state', 'at', '$at')
  || (CASE WHEN '$sha' = '' THEN '{}'::jsonb ELSE jsonb_build_object('sha', '$sha') END)
  || (CASE WHEN '$note' = '' THEN '{}'::jsonb ELSE jsonb_build_object('note', '$note') END)
  || (CASE WHEN '$state' = 'running' THEN '{}'::jsonb ELSE jsonb_build_object('doneAt', '$at') END),
  updated_at = now()
WHERE owner = 'plugins/sandbox' AND tbl = 'requests' AND id = '$id';
SQL
}

# ---------------------------------------------------------------------------------------------------- the modes

case "$MODE" in
  check)
    [ -d "$COPY/.git" ] || { say "No test copy yet ($COPY): run without --check to make it."; exit 0; }
    say "Test copy: $(git -C "$COPY" rev-parse --short=12 HEAD 2>/dev/null || echo '?') in $COPY; push address $(git -C "$COPY" remote get-url --push origin 2>/dev/null || echo '?')."
    run_installer --check
    ;;
  install)
    if [ ! -d "$COPY/.git" ]; then make_copy "$BRANCH" || die "No test copy, nothing installed."; fi
    run_installer
    install_cron
    say "The sandbox is at https://$DOMAIN, running the test copy at $(copy_sha | cut -c1-12). Nothing in it touches the live Dev Console."
    ;;
  reset)
    make_copy "$BRANCH" || die "The test copy was left as it was."
    run_installer
    install_cron
    ;;
  tick)
    mkdir -p "$STATE_DIR"; chmod 700 "$STATE_DIR"
    exec 9> "$STATE_DIR/tick.lock"
    flock -n 9 || exit 0
    req="$(next_request)"
    if [ -n "$req" ]; then
      set -- $req; rdb="$1"; rid="$2"; rbranch="${3:-main}"
      say "$(date -u +%Y-%m-%dT%H:%M:%SZ) reset $rid (from $rdb): a fresh test copy of $rbranch"
      if ! branch_ok "$rbranch"; then mark "$rdb" "$rid" failed "" "not a branch name"; exit 0; fi
      mark "$rdb" "$rid" running
      if make_copy "$rbranch" && run_installer; then mark "$rdb" "$rid" done "$(copy_sha)"
      else mark "$rdb" "$rid" failed "$(copy_sha)" "the copy or the rebuild failed; see $LOG"; fi
    elif [ -d "$COPY/.git" ]; then
      AXF_DEPLOY_WHO=update run_installer --if-changed
    fi
    ;;
esac
