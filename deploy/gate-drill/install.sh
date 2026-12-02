#!/usr/bin/env bash
# install.sh: install the gate drill (gate-drill@1, deploy/gate-drill/drill.mjs) as a nightly systemd timer.
#
#   bash deploy/gate-drill/install.sh [--dir /opt/axf] [--dry-run] [--uninstall]
#
# Installs (framework/deploy/axf-deploy.sh axf_systemd_unit, @DIR@ = the checkout, default /opt/axf):
#   axf-gate-drill.service         one drill: every gate against a sandbox; one phone alert only when a gate is missed
#   axf-gate-drill.timer           every night (08:30 UTC)
#   axf-gate-drill-request.{service,path}   a run asked for from the console starts on the host within a minute
# It also removes the hand-made /root/gate-drill.mjs this replaces (a copy is kept beside the drill's reports first).
# Idempotent. --dry-run (or AXF_DEPLOY_DRY=1) writes the units to $AXF_SYSTEMD_DIR, prints the systemctl calls and
# removes nothing. --uninstall stops and removes the units (the reports stay).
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
OLD="${AXF_GATE_DRILL_OLD:-/root/gate-drill.mjs}"
if [[ -n "${AXF_GATE_DRILL_DIR:-}" ]]; then DATA="$AXF_GATE_DRILL_DIR"
elif [[ -d /projects/amberx-axf/_data ]]; then DATA=/projects/amberx-axf/_data/gate-drill
else DATA="${HOME:-/root}/.axf/gate-drill"; fi
UNITS=(axf-gate-drill.service axf-gate-drill.timer axf-gate-drill-request.service axf-gate-drill-request.path)
sc() { if [[ -n "$dry" ]]; then echo "systemctl $*"; else systemctl "$@"; fi; }

if [[ -n "$uninstall" ]]; then
  sc disable --now axf-gate-drill.timer axf-gate-drill-request.path
  for u in "${UNITS[@]}"; do
    [[ -f "$SD/$u" ]] && unlink "$SD/$u"
  done
  sc daemon-reload
  echo "gate drill: units removed (the reports stay in $DATA)"
  exit 0
fi

for u in "${UNITS[@]}"; do axf_systemd_unit "$HERE/systemd/$u" "$DIR" >/dev/null; done

# the hand-made script this replaces: gone from /root (it read the live expected-state file; the drill never does)
if [[ -f "$OLD" ]]; then
  if [[ -n "$dry" ]]; then echo "would remove $OLD (a copy kept in $DATA/legacy)"
  else
    mkdir -p "$DATA/legacy"
    cp -p "$OLD" "$DATA/legacy/$(basename "$OLD")" && unlink "$OLD"
    echo "gate drill: $OLD removed (a copy is in $DATA/legacy)"
  fi
fi

sc daemon-reload
sc enable --now axf-gate-drill.timer axf-gate-drill-request.path
if [[ -n "$dry" ]]; then exit 0; fi
mkdir -p "$DATA"
echo "gate drill: installed (${UNITS[*]}) from $DIR; reports in $DATA"
