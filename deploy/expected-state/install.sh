#!/usr/bin/env bash
# install.sh: install the expected-state watchdog's systemd units (expected-state-watchdog@1).
#
#   bash deploy/expected-state/install.sh [--dir /opt/axf] [--dry-run] [--uninstall]
#
# Installs (framework/deploy/axf-deploy.sh axf_systemd_unit, @DIR@ = the checkout, default /opt/axf):
#   axf-expected-state-watchdog@.service   one pass; %i = the trigger (timer, path, launch)
#   axf-expected-state-watchdog.timer      a pass every 20 minutes (the setting intervalMin 5-20 is applied by the pass)
#   axf-expected-state-watchdog.path       a pass on every change to the checkout's git refs (pulls, merges)
#   axf-expected-state-store-watch.{service,timer} every minute: the store watch (expected-state.mjs watch run): a
#                                          build row nobody asked for is quarantined, its writer stopped, Brett told
#   axf-expected-state-guard.{service,timer} every 2 min: keeps the watchdog up, watches disk, load and the console (guard.mjs)
# deploy/claude-headless.sh starts a `launch` pass after every session it starts. Settings live beside the
# expected-state file (watchdog.mjs settings); a first install writes none, so the defaults hold: on, dry run.
# Idempotent. --dry-run (or AXF_DEPLOY_DRY=1) writes the units to $AXF_SYSTEMD_DIR and prints the systemctl calls.
# --uninstall stops and removes the units (settings, log and the parked list stay).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$(cd "$HERE/../.." && pwd)"
# shellcheck source=../../framework/deploy/axf-deploy.sh
. "$SRC/framework/deploy/axf-deploy.sh"

dry="${AXF_DEPLOY_DRY:-}" uninstall="" DIR=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) dry=1 ;;
    --uninstall) uninstall=1 ;;
    --dir) DIR="$2"; shift ;;
    *) echo "install.sh: unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
# A --dir is used as given (it may not exist on this machine: a dry run elsewhere). Without one: /opt/axf, or this
# checkout when there is no /opt/axf.
if [[ -z "$DIR" ]]; then DIR=/opt/axf; [[ -d "$DIR" ]] || DIR="$SRC"; fi
SD="${AXF_SYSTEMD_DIR:-/etc/systemd/system}"
UNITS=(axf-expected-state-watchdog@.service axf-expected-state-watchdog.timer axf-expected-state-watchdog.path axf-expected-state-guard.service axf-expected-state-guard.timer axf-expected-state-store-watch.service axf-expected-state-store-watch.timer)
sc() { if [[ -n "$dry" ]]; then echo "systemctl $*"; else systemctl "$@"; fi; }

if [[ -n "$uninstall" ]]; then
  sc disable --now axf-expected-state-guard.timer axf-expected-state-store-watch.timer axf-expected-state-watchdog.timer axf-expected-state-watchdog.path
  for u in "${UNITS[@]}"; do rm -f "$SD/$u"; done
  sc daemon-reload
  echo "expected-state watchdog: units removed (settings, log and parked list stay)"
  exit 0
fi

for u in "${UNITS[@]}"; do axf_systemd_unit "$HERE/systemd/$u" "$DIR" >/dev/null; done
sc daemon-reload
sc reset-failed axf-expected-state-watchdog.path 'axf-expected-state-watchdog@path.service' 2>/dev/null || true
sc enable --now axf-expected-state-watchdog.timer axf-expected-state-watchdog.path axf-expected-state-guard.timer axf-expected-state-store-watch.timer
# a timer already running keeps its old period until it is restarted (20 minutes since Nov 30 2026)
sc restart axf-expected-state-watchdog.timer
if [[ -n "$dry" ]]; then echo "systemctl start --no-block axf-expected-state-watchdog@install.service"; exit 0; fi
# the interval setting follows the timer: a host still on the old 5 minutes moves to 20 (one history line says why)
cur="$(node "$DIR/deploy/expected-state/watchdog.mjs" status --json 2>/dev/null | node -e 'let d="";process.stdin.on("data",(c)=>d+=c).on("end",()=>{try{console.log(JSON.parse(d).settings.intervalMin)}catch{console.log("")}})' 2>/dev/null || true)"
if [[ -n "$cur" && "$cur" != "20" ]]; then node "$DIR/deploy/expected-state/watchdog.mjs" settings --interval 20 --why "One build ID (Nov 30 2026): the watchdog runs every 20 minutes" >/dev/null 2>&1 || true; fi
systemctl start --no-block axf-expected-state-watchdog@install.service
echo "expected-state watchdog: installed (${UNITS[*]}) from $DIR; $(node "$DIR/deploy/expected-state/watchdog.mjs" status 2>/dev/null | head -1 || echo 'status unavailable')"
