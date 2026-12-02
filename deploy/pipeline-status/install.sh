#!/usr/bin/env bash
# install.sh: install the pipeline status writer (pipeline-snapshot@1, deploy/pipeline-status/status.mjs).
#
#   bash deploy/pipeline-status/install.sh [--dir /opt/axf] [--dry-run] [--uninstall]
#
# Installs (framework/deploy/axf-deploy.sh axf_systemd_unit, @DIR@ = the checkout, default /opt/axf):
#   axf-pipeline-status.service   one write of the snapshot into the hub data folder the console reads
#   axf-pipeline-status.timer     every minute
#   axf-pipeline-service-request.{service,path}   a service switch asked for from the console (Pipeline > Services,
#                                 REST, MCP, CLI, voice) is done on the host within seconds
# Idempotent. --dry-run (or AXF_DEPLOY_DRY=1) writes the units to $AXF_SYSTEMD_DIR and prints the systemctl calls.
# --uninstall stops and removes the units (the last snapshot stays).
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
UNITS=(axf-pipeline-status.service axf-pipeline-status.timer axf-pipeline-service-request.service axf-pipeline-service-request.path)
sc() { if [[ -n "$dry" ]]; then echo "systemctl $*"; else systemctl "$@"; fi; }

if [[ -n "$uninstall" ]]; then
  sc disable --now axf-pipeline-status.timer axf-pipeline-service-request.path
  for u in "${UNITS[@]}"; do
    [[ -f "$SD/$u" ]] && unlink "$SD/$u"
  done
  sc daemon-reload
  echo "pipeline status: units removed (the last snapshot stays)"
  exit 0
fi

for u in "${UNITS[@]}"; do axf_systemd_unit "$HERE/systemd/$u" "$DIR" >/dev/null; done
sc daemon-reload
sc enable --now axf-pipeline-status.timer axf-pipeline-service-request.path
if [[ -n "$dry" ]]; then exit 0; fi
# the first snapshot now, so the console has one before the timer's first minute is up
node "$DIR/deploy/pipeline-status/status.mjs" write --json >/dev/null 2>&1 || true
echo "pipeline status: installed (${UNITS[*]}) from $DIR"
