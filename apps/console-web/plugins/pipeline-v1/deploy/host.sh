#!/usr/bin/env bash
# Pipeline v1 — host part (plugin-lifecycle@1). Run by deploy/install-console.sh on the VPS as root:
#   host.sh up     installs /etc/cron.d/axf-pipeline-v1: every 2 minutes one pass of the driver (drive.py pass), under
#                  flock so two passes never overlap, logging to /var/log/axf-pipeline-v1.log
#   host.sh down   removes the cron file
# The cron line removes its own file when the plugin folder is gone, so uninstalling the plugin leaves nothing behind.
# The driver does nothing while the plugin is off in the console (its routes answer 404), and Build Studio's brake
# (pause, cap 1, fix cap 3) decides everything it may start.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DRIVE="$(cd "$HERE/.." && pwd)/drive.py"
CRON=/etc/cron.d/axf-pipeline-v1
LOG=/var/log/axf-pipeline-v1.log
case "${1:-}" in
  up)
    if ! command -v python3 >/dev/null 2>&1 || ! command -v flock >/dev/null 2>&1; then echo "[axf] pipeline-v1: python3 or flock missing, driver not installed" >&2; exit 0; fi
    tmp="$(mktemp)"
    cat >"$tmp" <<CRONEOF
# AXF Pipeline v1 driver (apps/console-web/plugins/pipeline-v1). Removes itself when the plugin is gone.
SHELL=/bin/sh
PATH=/root/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
HOME=/root
*/2 * * * * root if [ -f "$DRIVE" ]; then flock -n /run/axf-pipeline-v1.lock timeout 900 python3 "$DRIVE" pass >>$LOG 2>&1; else rm -f $CRON; fi
CRONEOF
    install -m 0644 "$tmp" "$CRON"
    rm -f "$tmp"
    ;;
  down) rm -f "$CRON" ;;
  *) echo "usage: host.sh up|down" >&2; exit 2 ;;
esac
