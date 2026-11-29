#!/usr/bin/env bash
# install.sh: install the Pipeline Autofixer's launcher and watchdog as systemd units (autofix@1, Pipeline 2.0).
#
#   bash deploy/pipeline-autofixer/install.sh [--dry-run] [--no-start] [--uninstall]
#
# Installs (framework/deploy/axf-deploy.sh axf_systemd_unit, @DIR@ = this checkout):
#   axf-pipeline-autofixer.service           starts the headless session (run.sh); enabled, so it starts at boot
#   axf-pipeline-autofixer-watchdog.service  one watchdog tick (watchdog.mjs tick)
#   axf-pipeline-autofixer-watchdog.timer    that tick every 2 minutes; enabled and started
# then starts the session now (skip with --no-start: the watchdog's first tick starts it within 2 minutes instead).
# The runtime folder /var/lib/axf-pipeline-autofixer (0700) holds the lock, the launch record and brief, the transcript
# follower's pid and log and the watchdog's state; the launcher's logs in the checkout are kept out of git status
# through the repo's info/exclude.
#
# Idempotent: units are rewritten in place, enable/start of what already runs changes nothing, run.sh refuses a second
# session (exit 3, which the service counts as success). --dry-run (or AXF_DEPLOY_DRY=1) writes the units to
# $AXF_SYSTEMD_DIR, runs one `watchdog.mjs tick --dry-run` and prints the systemctl calls instead of running them.
# --uninstall stops and removes the units (the runtime folder and the run's data stay).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIR="$(cd "$HERE/../.." && pwd)"
# shellcheck source=../../framework/deploy/axf-deploy.sh
. "$DIR/framework/deploy/axf-deploy.sh"

dry="${AXF_DEPLOY_DRY:-}" start=1 uninstall=""
for a in "$@"; do
  case "$a" in
    --dry-run) dry=1 ;;
    --no-start) start="" ;;
    --uninstall) uninstall=1 ;;
    *) echo "install.sh: unknown option $a" >&2; exit 2 ;;
  esac
done
SD="${AXF_SYSTEMD_DIR:-/etc/systemd/system}"
RT="${AXF_AUTOFIX_HOME:-/var/lib/axf-pipeline-autofixer}"
UNITS=(axf-pipeline-autofixer.service axf-pipeline-autofixer-watchdog.service axf-pipeline-autofixer-watchdog.timer)
sc() { if [[ -n "$dry" ]]; then echo "systemctl $*"; else systemctl "$@"; fi; }

if [[ -n "$uninstall" ]]; then
  sc disable --now axf-pipeline-autofixer-watchdog.timer
  sc disable axf-pipeline-autofixer.service
  for u in "${UNITS[@]}"; do rm -f "$SD/$u"; done
  sc daemon-reload
  echo "pipeline-autofixer: units removed (the session, if running, keeps running: tmux kill-session -t axf-pipeline-autofixer-run…)"
  exit 0
fi

for u in "${UNITS[@]}"; do axf_systemd_unit "$HERE/systemd/$u" "$DIR" >/dev/null; done
mkdir -p "$RT" && chmod 700 "$RT"
chmod 755 "$HERE/run.sh" "$HERE/test.sh" 2>/dev/null || true

# the launcher's logs live in the checkout (claude-headless.sh takes a plain log name): keep them out of git status
excl="$(git -C "$DIR" rev-parse --git-common-dir 2>/dev/null || true)"
if [[ -n "$dry" ]]; then
  echo "git info/exclude: /.axf-pipeline-autofixer-run.*"
elif [[ -n "$excl" ]]; then
  [[ "$excl" = /* ]] || excl="$DIR/$excl"
  mkdir -p "$excl/info"; touch "$excl/info/exclude"
  grep -qxF '/.axf-pipeline-autofixer-run.*' "$excl/info/exclude" || printf '%s\n' '/.axf-pipeline-autofixer-run.*' >> "$excl/info/exclude"
fi

sc daemon-reload
sc enable --now axf-pipeline-autofixer-watchdog.timer
sc enable axf-pipeline-autofixer.service
if [[ -n "$dry" ]]; then
  (cd "$DIR" && AXF_AUTOFIX_HOME="$RT" node "$HERE/watchdog.mjs" tick --dry-run --json) || true
  [[ -n "$start" ]] && echo "systemctl start --no-block axf-pipeline-autofixer.service"
  exit 0
fi
[[ -n "$start" ]] && systemctl start --no-block axf-pipeline-autofixer.service
echo "pipeline-autofixer: installed (${UNITS[*]}); watchdog every 2 minutes${start:+; session starting}"
