#!/usr/bin/env bash
# Text Threads: every test of the app and its console plugin, in one go.
#
#   bash apps/text-threads/test.sh                 server tests, web typecheck + unit tests + build, plugin tests
#   bash apps/text-threads/test.sh server|web|plugin   one part only
#
# The console plugin is found by its manifest (the one about johnny.amberxai.com); when it is not installed that part
# is skipped.
#
# On the VPS this is a heavy step (npm ci, vite build): run it under the shared lock,
#   node framework/cli/agent-slots.mjs heavy -- bash apps/text-threads/test.sh
#
# Env:
#   TT_TEST_DATABASE_URL   Postgres for the store tests and the end-to-end test (each run uses its own schema and
#                          drops it). Without it those tests are skipped and say so.
#   PYTHON                 interpreter with server/requirements.txt installed (default python3)
#   TT_SKIP_NPM_CI=1       use the existing web/node_modules as is
#
# Exits non-zero when any part fails; a summary line per part is printed at the end.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
PY="${PYTHON:-python3}"
ONLY="${1:-all}"
SITE_HOST="johnny.amberxai.com"
results=()
failed=0

part() {  # part <name> <command…>: run, record pass/fail, keep going
  local name="$1"; shift
  echo
  echo "=== $name"
  if "$@"; then results+=("PASS  $name"); else results+=("FAIL  $name"); failed=1; fi
}

server_tests() {
  if [ -z "${TT_TEST_DATABASE_URL:-}" ]; then
    echo "note: TT_TEST_DATABASE_URL is not set: the store and end-to-end tests are skipped"
  fi
  (cd "$HERE" && "$PY" -m pytest server/tests -q -rs)
}

web_install() {
  cd "$HERE/web" || return 1
  if [ "${TT_SKIP_NPM_CI:-}" = 1 ] && [ -d node_modules ]; then return 0; fi
  npm ci --no-audit --no-fund --loglevel=error
}

web_typecheck() { (cd "$HERE/web" && npm run --silent typecheck); }

web_unit() {
  # The unit tests import .ts files; esbuild (installed with vite) bundles each one so any Node 18+ runs it.
  local dir out f rc=0
  cd "$HERE/web" || return 1
  local esbuild="node_modules/.bin/esbuild"
  [ -x "$esbuild" ] || { echo "esbuild missing: run npm ci first"; return 1; }
  dir="$(mktemp -d)"
  while IFS= read -r f; do
    out="$dir/$(echo "$f" | tr '/' '_').mjs"
    if ! "$esbuild" "$f" --bundle --platform=node --format=esm --log-level=warning --outfile="$out"; then
      echo "FAIL (bundle) $f"; rc=1; continue
    fi
    if node --test "$out" >"$out.log" 2>&1; then
      echo "ok    $f"
    else
      echo "FAIL  $f"; cat "$out.log"; rc=1
    fi
  done < <(find src -name '*.test.ts' -o -name '*.test.mjs' | sort)
  rm -rf "$dir"
  return $rc
}

web_build() { (cd "$HERE/web" && npm run --silent build); }

find_plugin() {
  # The console plugin is removable and never named from here: it is the one whose manifest is about this site.
  local pj
  for pj in "$ROOT"/apps/console-web/plugins/*/plugin.json; do
    [ -f "$pj" ] || continue
    if grep -q "$SITE_HOST" "$pj"; then dirname "$pj"; return 0; fi
  done
  return 1
}

plugin_tests() {
  local dir rc=0
  if ! dir="$(find_plugin)"; then
    echo "no console plugin for $SITE_HOST is installed: skipped"
    return 0
  fi
  echo "plugin: ${dir#"$ROOT"/}"
  if [ -f "$dir/server/test.py" ]; then (cd "$ROOT" && "$PY" "$dir/server/test.py") || rc=1; fi
  if [ -f "$ROOT/framework/cli/plugin-lifecycle.mjs" ]; then
    (cd "$ROOT" && node framework/cli/plugin-lifecycle.mjs check "$(basename "$dir")") || rc=1
  fi
  return $rc
}

case "$ONLY" in
  all|server) part "server tests (pytest)" server_tests ;;&
  all|web)
    part "web: npm ci" web_install
    part "web: typecheck" web_typecheck
    part "web: unit tests" web_unit
    part "web: build" web_build
    ;;&
  all|plugin) part "console plugin tests" plugin_tests ;;
  server) ;;
  web) ;;
  *) echo "usage: $0 [all|server|web|plugin]" >&2; exit 2 ;;
esac

echo
echo "=== summary"
printf '%s\n' "${results[@]}"
exit $failed
