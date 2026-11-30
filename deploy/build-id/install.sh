#!/usr/bin/env bash
# install.sh: put "one build ID, made on the VPS" (build-id@1, framework/spec/BUILD-ID.md) in force on this host.
#
#   bash deploy/build-id/install.sh [--dir /opt/axf] [--dry-run] [--restart-console [name]]
#
# Run on landing (deploy/install-console.sh calls it on every deploy; idempotent):
#   1. the expected-state watchdog's units from this checkout: the timer is every 20 minutes now and a running timer
#      is restarted so it takes the new period; the interval setting moves to 20 (deploy/expected-state/install.sh)
#   2. the one-id migration: the builds store is stamped once (journalled as migrate-build-id) and every build that
#      exists gets its legacy provenance record, so the intake gate lets builds from before the rule carry on. A second
#      run stamps nothing and writes only records that are missing
#   3. --restart-console: restart the console container so its server runs the new routes (/api/build-id, the rejected
#      builds, the watchdog's health item). deploy/install-console.sh has just started it, so it does not pass this
# The dispatcher's next tick, the watchdog's next pass and the lander are new processes: they pick the code up by
# themselves. Never fails its caller: every problem is a line, exit 0 (a deploy must not stop on it); --strict exits 1.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$(cd "$HERE/../.." && pwd)"
dry="${AXF_DEPLOY_DRY:-}" DIR="" restart="" strict="" NAME="${NAME:-axf-console}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) dry=1 ;;
    --strict) strict=1 ;;
    --dir) DIR="$2"; shift ;;
    --restart-console) restart=1; if [[ $# -gt 1 && "$2" != --* ]]; then NAME="$2"; shift; fi ;;
    *) echo "build-id install: unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
if [[ -z "$DIR" ]]; then DIR=/opt/axf; [[ -d "$DIR" ]] || DIR="$SRC"; fi
bad=0
say() { echo "build-id: $*"; }

# 1. the watchdog: units, 20-minute timer restarted, interval setting
if [[ -f "$DIR/deploy/expected-state/install.sh" ]]; then
  if out="$(bash "$DIR/deploy/expected-state/install.sh" --dir "$DIR" ${dry:+--dry-run} 2>&1)"; then say "watchdog units installed (every 20 minutes)"; [[ -n "$dry" ]] && echo "$out"
  else say "watchdog units NOT installed: ${out##*$'\n'}"; bad=1; fi
else say "no deploy/expected-state in $DIR: watchdog units left as they are"; bad=1; fi

# 2. the migration: stamp + legacy records
if [[ -n "$dry" ]]; then
  echo "cd $DIR && node framework/cli/builds-store.mjs migrate-build-id"
elif out="$(cd "$DIR" && AXF_ACTOR=build-id-install node framework/cli/builds-store.mjs migrate-build-id 2>&1)"; then say "${out##*$'\n'}"
else say "the one-id migration did not run (the dispatcher's next tick runs it): ${out##*$'\n'}"; bad=1; fi

# 3. the console
if [[ -n "$restart" ]]; then
  if [[ -n "$dry" ]]; then echo "docker restart $NAME"
  elif docker restart "$NAME" >/dev/null 2>&1; then say "console $NAME restarted"
  else say "console $NAME not restarted (docker restart failed): the next deploy starts it on the new code"; bad=1; fi
fi

[[ -n "$strict" && "$bad" != 0 ]] && exit 1
exit 0
