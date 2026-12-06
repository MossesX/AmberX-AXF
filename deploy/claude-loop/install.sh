#!/usr/bin/env bash
# install.sh: install the overnight check-in (deploy/claude-loop) as a systemd service + timer.
#
#   bash deploy/claude-loop/install.sh [--dir /opt/axf] [--dry-run] [--uninstall]
#
# Installs (framework/deploy/axf-deploy.sh axf_systemd_unit, @DIR@ = the checkout, default /opt/axf):
#   claude-loop.service   one check-in: deploy/claude-loop/run.sh (headless, through deploy/claude-headless.sh)
#   claude-loop.timer     every 30 minutes (the interval setting is applied by loop.mjs apply: a drop-in)
#   claude-loop-apply.{service,path}  settings and "run now" requests written from the console reach the host at once
#   claude-loop-failed.service  OnFailure= of the check-in: a failed unit alerts Brett once (key claude-loop-failed)
# The memory file and the log live outside the checkout, in ~/hub/data/amberx-axf/claude-loop/ ($AXF_LOOP_DATA).
# A first install takes over the hand-made /root/claude-loop: its memory.md becomes this one's (never overwritten),
# everything in it is copied to <data>/legacy, and the old folder is renamed /root/claude-loop.moved-<date> so its
# run.sh can never run again beside this one (nothing is deleted). Idempotent. --dry-run (or AXF_DEPLOY_DRY=1) writes
# the units to $AXF_SYSTEMD_DIR, prints the systemctl calls and moves nothing. --uninstall stops and removes the
# units (the memory file, the log and the settings stay).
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
if [[ -z "$DIR" ]]; then DIR=/opt/axf; [[ -d "$DIR" ]] || DIR="$SRC"; fi
SD="${AXF_SYSTEMD_DIR:-/etc/systemd/system}"
DATA="${AXF_LOOP_DATA:-${HOME:-/root}/hub/data/amberx-axf/claude-loop}"
OLD="${AXF_LOOP_OLD:-/root/claude-loop}"
sc() { if [[ -n "$dry" ]]; then echo "systemctl $*"; else systemctl "$@"; fi; }

if [[ -n "$uninstall" ]]; then
  sc disable --now claude-loop.timer claude-loop-apply.path
  for u in claude-loop.service claude-loop.timer claude-loop-apply.service claude-loop-apply.path claude-loop-failed.service; do
    [[ -f "$SD/$u" ]] && unlink "$SD/$u"
  done
  sc daemon-reload
  echo "overnight check-in: units removed (memory and log stay in $DATA)"
  exit 0
fi

axf_systemd_unit "$HERE/systemd/claude-loop.service" "$DIR" >/dev/null
axf_systemd_unit "$HERE/systemd/claude-loop.timer" "$DIR" >/dev/null
axf_systemd_unit "$HERE/systemd/claude-loop-apply.service" "$DIR" >/dev/null
axf_systemd_unit "$HERE/systemd/claude-loop-apply.path" "$DIR" >/dev/null
axf_systemd_unit "$HERE/systemd/claude-loop-failed.service" "$DIR" >/dev/null

# the hand-made folder moves out of the way: its memory becomes this one's, the rest is kept as legacy
if [[ -d "$OLD" && "$OLD" != "$DATA" ]]; then
  if [[ -n "$dry" ]]; then echo "would move $OLD into $DATA (memory.md kept when $DATA already has one)"
  else
    mkdir -p "$DATA/legacy" && chmod 700 "$DATA"
    [[ -f "$OLD/memory.md" && ! -f "$DATA/memory.md" ]] && cp -p "$OLD/memory.md" "$DATA/memory.md"
    cp -rp "$OLD/." "$DATA/legacy/"
    mv "$OLD" "$OLD.moved-$(date -u +%Y%m%d-%H%M%S)"
    echo "overnight check-in: $OLD taken over (memory in $DATA, the old copies in $DATA/legacy)"
  fi
fi

sc daemon-reload
sc enable --now claude-loop.timer claude-loop-apply.path
# a timer already running keeps its old unit until it is restarted
sc restart claude-loop.timer
if [[ -n "$dry" ]]; then exit 0; fi
# the settings (on/off, interval) are applied to the timer by loop.mjs, when this checkout has it
[[ -f "$DIR/deploy/claude-loop/loop.mjs" ]] && { AXF_LOOP_DATA="$DATA" node "$DIR/deploy/claude-loop/loop.mjs" apply >/dev/null 2>&1 || true; }
echo "overnight check-in: installed (claude-loop.service, claude-loop.timer, claude-loop-apply.path, claude-loop-failed.service) from $DIR; memory in $DATA"
