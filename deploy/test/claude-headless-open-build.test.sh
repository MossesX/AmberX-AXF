#!/usr/bin/env bash
# The launcher opens a session only for an open build: bash deploy/test/claude-headless-open-build.test.sh
# On the tmux server the expected-state watchdog watches, deploy/claude-headless.sh asks
# `expected-state.mjs check session <name>` before it opens the session and refuses with exit 3 when the name belongs to
# no open build (a build with a build ID that is not complete). Before this it started any name, the watchdog stopped
# the session a pass later and blocked the launcher (Dec 4 2026: axf-switchtest-two-<pid>, started by a launcher test).
#  1. a name of no build, on the watched server, with AXF_EXPECTED_STATE_GATE=off: refused, no session
#  2. a session of an open build: started
#  3. a session of a complete build: refused, no session
#  4. the name of no build on a tmux server of the run's own (TMUX_TMPDIR): started, the watched server never sees it
#  5. a name of no build, launched from inside a session of the watched server (TMUX names it) while TMUX_TMPDIR names
#     another folder: refused. tmux follows TMUX, so the session would open on the watched server. This is the launch
#     that was stopped on Dec 4 2026: a launcher test run by a build step, inside that step's session.
#  6. a name of no build, with the watched server's socket folder reached through a symlink: refused
# Real tmux on two stand-in servers under a temp folder (one named as the watched socket), a fake claude, a builds
# store from a file. Nothing reaches the VPS's tmux server, builds store or watchdog. Skips without tmux or node.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/../.." && pwd)"
command -v tmux >/dev/null && command -v node >/dev/null || { echo "claude-headless-open-build: skipped (no tmux or node)"; exit 0; }
tmp="$(mktemp -d "${TMPDIR:-/tmp}/axf-open-build-test.XXXXXX")"
pass=0 fail=0
ok() { if eval "$1"; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "✗ $2" >&2; fi; }
unset TMUX TMUX_PANE
watched_dir="$tmp/watched" own_dir="$tmp/own"; mkdir -p "$watched_dir" "$own_dir" "$tmp/es"; chmod 700 "$watched_dir" "$own_dir"
watched_sock="$watched_dir/tmux-$(id -u)/default"
wt() { TMUX_TMPDIR="$watched_dir" tmux "$@"; }   # the stand-in for the VPS's shared server
ot() { TMUX_TMPDIR="$own_dir" tmux "$@"; }       # a server of the run's own
cleanup() { wt kill-server >/dev/null 2>&1; ot kill-server >/dev/null 2>&1; rm -rf "$tmp"; }
trap cleanup EXIT

home="$tmp/home"; mkdir -p "$home/.local/bin"
printf '#!/usr/bin/env bash\ncat > /dev/null\necho ran > "$PWD/claude-ran.txt"\necho '"'"'{"type":"result","subtype":"success","result":"done"}'"'"'\n' > "$home/.local/bin/claude"
chmod +x "$home/.local/bin/claude"
open="openbuild-$$" done_="donebuild-$$" none="nobuild-$$"
printf '{"builds":[{"id":"%s","status":"building"},{"id":"%s","status":"complete"}]}\n' "$open" "$done_" > "$tmp/builds.json"

launch() {   # $1 = case folder, $2 = TMUX_TMPDIR, $3 = --name, $4 = TMUX (a launch from inside a session; optional); → exit code in $st
  local d="$tmp/$1"; mkdir -p "$d/run" "$d/headless"
  printf '# Open build test\n\n## Brett said (verbatim)\n> run it\n' > "$d/run/brief.md"
  (cd "$d/run" && env HOME="$home" TMUX_TMPDIR="$2" ${4:+TMUX="$4"} AXF_EXPECTED_STATE_SHARED_SOCKET="$watched_sock" AXF_EXPECTED_STATE_BUILDS="$tmp/builds.json" \
      AXF_EXPECTED_STATE_DIR="$tmp/es" AXF_EXPECTED_STATE_GATE=off AXF_EXPECTED_STATE_LAUNCH_PASS=off AXF_HAND_BUILDS=off AXF_HEADLESS_DIR="$d/headless" \
      AXF_SLOTS=off AXF_WATCH_LIVE=off AXF_AGENT_BOOK=off AXF_OWN_LOGIN=off AXF_WORKERS=off AXF_LOOK_GATE=off AXF_ORIGIN=off AXF_BUILD_SLICE=off \
      AXF_LOGIN_NOTE=off AXF_LOGIN_NOTIFY=off AXF_LOGIN_VERIFY=off AXF_BUILD_LIMIT=off AXF_BRIEF_ONLY=off AXF_CREW_SAY=off AXF_ACCOUNT_SWITCH=off AXF_DATA_DIR=off \
      AXF_BUILD_ID= AXF_BUILD_STEP= AXF_AGENT= AXF_AGENT_NAME= AXF_DISPATCH_TOKEN= AXF_SURFACE= AXF_MODEL=fable AXF_MODEL_TRIAGED=1 AXF_FIX_BUILD= \
      AXF_MODEL_TRIAGE_DIR="$d/triage" AXF_CLAUDE_SETTINGS_FILE="$d/no-settings.json" AXF_FABLE_UPGRADE_APPROVAL= \
      bash "$ROOT/deploy/claude-headless.sh" --name "$3" --brief brief.md --log run.log -- --model claude-fable-5-2 > "$d/launch.out" 2>&1); st=$?
}
ran() { for _ in $(seq 1 $(( ${AXF_OPEN_BUILD_TEST_WAIT:-180} * 5 ))); do [[ -s "$tmp/$1/run/claude-ran.txt" ]] && return 0; sleep 0.2; done; return 1; }
seen() { tr '\n' ' ' < "$tmp/watched-seen.txt" 2>/dev/null; }
# every axf-* session the watched server ever holds, sampled while the launches run
( while [[ -d "$tmp" ]]; do wt ls -F '#S' 2>/dev/null | grep '^axf-' >> "$tmp/watched-seen.txt"; sleep 0.1; done ) 2>/dev/null &
sampler=$!
wt new-session -d -s watched-keep 'sleep 3600' || { echo "claude-headless-open-build: could not start the stand-in server" >&2; exit 1; }
ok '[[ "$(wt display-message -p -t watched-keep "#{socket_path}")" == "$watched_sock" ]]' "the stand-in watched server is on the socket the launcher is told: $watched_sock"

echo "1. a name of no build on the watched server: refused"
launch one "$watched_dir" "$none"
ok '(( st == 3 ))' "the launch is refused with exit 3 (exit $st): $(tail -3 "$tmp/one/launch.out")"
ok 'grep -q "may NOT run" "$tmp/one/launch.out" && grep -q "check session axf-$none" "$tmp/one/launch.out"' "it says why and how to ask: $(tail -2 "$tmp/one/launch.out")"
sleep 1
ok '! grep -q "^axf-$none" "$tmp/watched-seen.txt" 2>/dev/null' "no session was ever opened on the watched server: $(seen)"
ok '[[ ! -e "$tmp/one/run/claude-ran.txt" ]]' 'claude never ran'

echo "2. a session of an open build: started"
launch two "$watched_dir" "$open"
ok '(( st == 0 ))' "the launch starts (exit $st): $(tail -3 "$tmp/two/launch.out")"
ok 'grep -q "^started axf-$open" "$tmp/two/launch.out"' "it reports the session: $(tail -1 "$tmp/two/launch.out")"
ok 'ran two' "claude ran in it: $(tail -3 "$tmp/two/run/run.log" 2>/dev/null)"

echo "3. a session of a complete build: refused"
launch three "$watched_dir" "$done_"
ok '(( st == 3 ))' "the launch is refused with exit 3 (exit $st): $(tail -3 "$tmp/three/launch.out")"
sleep 1
ok '! grep -q "^axf-$done_" "$tmp/watched-seen.txt" 2>/dev/null' "no session was opened for it: $(seen)"

echo "4. the name of no build on a tmux server of its own: started, off the watched server"
launch four "$own_dir" "$none"
ok '(( st == 0 ))' "the launch starts (exit $st): $(tail -3 "$tmp/four/launch.out")"
ok 'ran four' "claude ran in it: $(tail -3 "$tmp/four/run/run.log" 2>/dev/null)"
ok '! grep -q "^axf-$none" "$tmp/watched-seen.txt" 2>/dev/null' "the watched server never held it: $(seen)"

echo "5. a name of no build from inside a session of the watched server, TMUX_TMPDIR elsewhere: refused"
inside="inside-$$"; mkdir -p "$tmp/elsewhere"; chmod 700 "$tmp/elsewhere"
launch five "$tmp/elsewhere" "$inside" "$watched_sock,$$,0"
ok '(( st == 3 ))' "the launch is refused with exit 3 (exit $st): $(tail -3 "$tmp/five/launch.out")"
ok 'grep -q "may NOT run" "$tmp/five/launch.out"' "it says why: $(tail -2 "$tmp/five/launch.out")"
sleep 1
ok '! grep -q "^axf-$inside" "$tmp/watched-seen.txt" 2>/dev/null' "no session was ever opened on the watched server: $(seen)"
ok '[[ ! -e "$tmp/five/run/claude-ran.txt" ]]' 'claude never ran'
ok '! TMUX_TMPDIR="$tmp/elsewhere" tmux has-session -t "=axf-$inside" 2>/dev/null' 'no session was opened on any other server either'
TMUX_TMPDIR="$tmp/elsewhere" tmux kill-server >/dev/null 2>&1

echo "6. a name of no build, the watched socket folder reached through a symlink: refused"
linked="linked-$$"; ln -s "$watched_dir" "$tmp/watched-link"
launch six "$tmp/watched-link" "$linked"
ok '(( st == 3 ))' "the launch is refused with exit 3 (exit $st): $(tail -3 "$tmp/six/launch.out")"
sleep 1
ok '! grep -q "^axf-$linked" "$tmp/watched-seen.txt" 2>/dev/null' "no session was ever opened on the watched server: $(seen)"
ok '[[ ! -e "$tmp/six/run/claude-ran.txt" ]]' 'claude never ran'

kill "$sampler" 2>/dev/null; wait "$sampler" 2>/dev/null
echo "claude-headless-open-build: $pass passed, $fail failed"
(( fail == 0 ))
