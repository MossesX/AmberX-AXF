#!/usr/bin/env bash
# A finished session never outlives its build: bash deploy/test/claude-headless-close-wait.test.sh
# After claude exits, deploy/claude-headless.sh keeps the session open for a while (2 min; up to a day with someone
# attached) so its last lines can be read. A session runs only for an open build, so that wait ends when the build is
# closed. Before this the launcher told a hand build's record how the run ended (stopped, or nothing to land: the
# build is archived) and then sat out the whole wait, so the expected-state watchdog found a live session of an
# archived build, stopped it and blocked the launcher (Dec 7 2026: axf-tt-viewer-part3-land--rhonda, 52 s after its
# build was archived).
#  1. a hand build that ends with nothing to land (its exit call archives the build): the session closes at once
#  2. a hand build stopped by hand (exit 130): the session is gone before its build is archived
#  3. a build closed by someone else while its finished session waits: the session closes within a poll
#  4. a finished session of a build that stays open: it keeps its wait
# Real tmux on a stand-in for the watched server under a temp folder, a fake claude, a stand-in for hand-build.mjs, a
# builds store from a file. Nothing reaches the VPS's tmux server, builds store or watchdog. Skips without tmux or node.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/../.." && pwd)"
command -v tmux >/dev/null && command -v node >/dev/null || { echo "claude-headless-close-wait: skipped (no tmux or node)"; exit 0; }
tmp="$(mktemp -d "${TMPDIR:-/tmp}/axf-close-wait-test.XXXXXX")"
pass=0 fail=0
ok() { if eval "$1"; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "✗ $2" >&2; fi; }
unset TMUX TMUX_PANE
watched_dir="$tmp/watched"; mkdir -p "$watched_dir" "$tmp/es"; chmod 700 "$watched_dir"
watched_sock="$watched_dir/tmux-$(id -u)/default"
wt() { TMUX_TMPDIR="$watched_dir" tmux "$@"; }   # the stand-in for the VPS's shared server
cleanup() { wt kill-server >/dev/null 2>&1; rm -rf "$tmp"; }
trap cleanup EXIT

home="$tmp/home"; mkdir -p "$home/.local/bin"
# the fake claude: reads the brief, leaves a mark, exits with CLAUDE_EXIT_FILE's number (0 without one)
cat > "$home/.local/bin/claude" <<'SH'
#!/usr/bin/env bash
cat > /dev/null
echo ran > "$PWD/claude-ran.txt"
echo '{"type":"result","subtype":"success","result":"done"}'
exit "$(cat "$PWD/claude-exit.txt" 2>/dev/null || echo 0)"
SH
chmod +x "$home/.local/bin/claude"
# the stand-in for hand-build.mjs: `start` does nothing; `exit` archives the build in the store file a moment later,
# the way a hand build that was stopped, or ended with nothing to land, is archived
cat > "$tmp/hand.mjs" <<'JS'
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
const [cmd, ...rest] = process.argv.slice(2);
const flag = (n) => { const i = rest.indexOf(`--${n}`); return i < 0 ? '' : rest[i + 1]; };
if (cmd === 'exit') {
  await new Promise((r) => setTimeout(r, 700));
  const f = `${process.env.HOME}/../builds.json`;
  const doc = JSON.parse(readFileSync(f, 'utf8'));
  for (const b of doc.builds) if (b.id === flag('name')) b.status = 'archived';
  writeFileSync(f, JSON.stringify(doc));
  appendFileSync(`${process.env.HOME}/../hand-exits.txt`, `${flag('name')} ${flag('kind')}\n`);
}
JS
nothing="nothing-$$" stopped="stopped-$$" closed="closed-$$" stays="stays-$$"
printf '{"builds":[{"id":"%s","status":"building"},{"id":"%s","status":"building"},{"id":"%s","status":"building"},{"id":"%s","status":"building"}]}\n' "$nothing" "$stopped" "$closed" "$stays" > "$tmp/builds.json"
status_of() { node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(d.builds.find((b)=>b.id===process.argv[2])?.status??"")' "$tmp/builds.json" "$1" 2>/dev/null; }
set_status() { node -e 'const fs=require("fs");const d=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));for(const b of d.builds)if(b.id===process.argv[2])b.status=process.argv[3];fs.writeFileSync(process.argv[1],JSON.stringify(d))' "$tmp/builds.json" "$1" "$2"; }

launch() {   # $1 = case folder, $2 = --name, $3 = hand builds on|off, $4 = claude's exit code; → exit code in $st
  local d="$tmp/$1"; mkdir -p "$d/run" "$d/headless"
  printf '# Close wait test\n\n## Brett said (verbatim)\n> run it\n' > "$d/run/brief.md"
  printf '%s' "${4:-0}" > "$d/run/claude-exit.txt"
  (cd "$d/run" && env HOME="$home" TMUX_TMPDIR="$watched_dir" AXF_EXPECTED_STATE_SHARED_SOCKET="$watched_sock" AXF_EXPECTED_STATE_BUILDS="$tmp/builds.json" \
      AXF_EXPECTED_STATE_DIR="$tmp/es" AXF_EXPECTED_STATE_GATE=off AXF_EXPECTED_STATE_LAUNCH_PASS=off AXF_HAND_BUILDS="$3" AXF_HAND_JS="$tmp/hand.mjs" AXF_HEADLESS_DIR="$d/headless" \
      AXF_CLOSE_POLL=1 AXF_SLOTS=off AXF_WATCH_LIVE=off AXF_AGENT_BOOK=off AXF_OWN_LOGIN=off AXF_WORKERS=off AXF_LOOK_GATE=off AXF_ORIGIN=off AXF_BUILD_SLICE=off \
      AXF_LOGIN_NOTE=off AXF_LOGIN_NOTIFY=off AXF_LOGIN_VERIFY=off AXF_BUILD_LIMIT=off AXF_BRIEF_ONLY=off AXF_CREW_SAY=off AXF_ACCOUNT_SWITCH=off AXF_DATA_DIR=off \
      AXF_BUILD_ID= AXF_BUILD_STEP= AXF_AGENT= AXF_AGENT_NAME= AXF_DISPATCH_TOKEN= AXF_SURFACE= AXF_MODEL=fable AXF_MODEL_TRIAGED=1 AXF_FIX_BUILD= \
      AXF_MODEL_TRIAGE_DIR="$d/triage" AXF_CLAUDE_SETTINGS_FILE="$d/no-settings.json" AXF_FABLE_UPGRADE_APPROVAL= \
      bash "$ROOT/deploy/claude-headless.sh" --name "$2" --brief brief.md --log run.log -- --model claude-fable-5-2 > "$d/launch.out" 2>&1); st=$?
}
wait_s="${AXF_CLOSE_WAIT_TEST_WAIT:-180}"
ran() { for _ in $(seq 1 $(( wait_s * 5 ))); do [[ -s "$tmp/$1/run/claude-ran.txt" ]] && return 0; sleep 0.2; done; return 1; }
finished() { for _ in $(seq 1 $(( wait_s * 5 ))); do wt capture-pane -p -t "=axf-$2:" 2>/dev/null | grep -q 'finished (exit' && return 0; wt has-session -t "=axf-$2" 2>/dev/null || return 0; sleep 0.2; done; return 1; }
gone() { for _ in $(seq 1 $(( $2 * 5 ))); do wt has-session -t "=axf-$1" 2>/dev/null || return 0; sleep 0.2; done; return 1; }   # $1 = name, $2 = seconds
# what the watchdog would stop: a live session whose build is archived, sampled while the launches run
( while [[ -d "$tmp" ]]; do
    live="$(wt ls -F '#S' 2>/dev/null)"
    for n in "$nothing" "$stopped"; do
      # the build's status first: a session seen alive after the store said archived outlived its build
      if [[ "$(status_of "$n")" == archived ]] && wt has-session -t "=axf-$n" 2>/dev/null; then sleep 3; wt has-session -t "=axf-$n" 2>/dev/null && echo "$n" >> "$tmp/outlived.txt"; fi
    done
    sleep 0.2
  done ) 2>/dev/null &
sampler=$!
# the server starts with a bare environment: its sessions inherit it, and this test may itself run inside a build step
env -i PATH="$PATH" HOME="$home" TMUX_TMPDIR="$watched_dir" tmux new-session -d -s watched-keep 'sleep 3600' || { echo "claude-headless-close-wait: could not start the stand-in server" >&2; exit 1; }
ok '[[ "$(wt display-message -p -t watched-keep "#{socket_path}")" == "$watched_sock" ]]' "the stand-in watched server is on the socket the launcher is told: $watched_sock"

echo "1. a hand build that ends with nothing to land: its exit call archives it, the session closes at once"
launch one "$nothing" on 0
ok '(( st == 0 ))' "the launch starts (exit $st): $(tail -3 "$tmp/one/launch.out")"
ok 'ran one' "claude ran in it: $(tail -3 "$tmp/one/run/run.log" 2>/dev/null)"
ok 'gone "$nothing" 20' 'the session is gone within seconds of its build being archived (it used to sit out the 120 s wait)'
ok '[[ "$(status_of "$nothing")" == archived ]]' "its exit call ran and archived the build: $(status_of "$nothing")"
ok 'grep -q "^$nothing phase-done" "$tmp/hand-exits.txt"' "the exit call heard a clean end: $(cat "$tmp/hand-exits.txt" 2>/dev/null)"

echo "2. a hand build stopped by hand: the session is gone before its build is archived"
launch two "$stopped" on 130
ok '(( st == 0 ))' "the launch starts (exit $st): $(tail -3 "$tmp/two/launch.out")"
ok 'ran two' "claude ran in it: $(tail -3 "$tmp/two/run/run.log" 2>/dev/null)"
ok 'gone "$stopped" 20' 'the session is gone within seconds'
for _ in $(seq 1 50); do [[ "$(status_of "$stopped")" == archived ]] && break; sleep 0.2; done
ok '[[ "$(status_of "$stopped")" == archived ]]' "its exit call outlived the session and archived the build: $(status_of "$stopped")"
ok 'grep -q "^$stopped stopped" "$tmp/hand-exits.txt"' "the exit call heard it was stopped: $(cat "$tmp/hand-exits.txt" 2>/dev/null)"
sleep 4
ok '! grep -qx "$stopped" "$tmp/outlived.txt" 2>/dev/null' 'the stopped session never stood beside its archived build'
ok '! grep -qx "$nothing" "$tmp/outlived.txt" 2>/dev/null' 'neither did the one with nothing to land'

echo "3. a build closed by someone else while its finished session waits: the session closes within a poll"
launch three "$closed" off 0
ok '(( st == 0 ))' "the launch starts (exit $st): $(tail -3 "$tmp/three/launch.out")"
ok 'ran three && finished three "$closed"' "claude ran and finished: $(tail -3 "$tmp/three/run/run.log" 2>/dev/null)"
sleep 3
ok 'wt has-session -t "=axf-$closed" 2>/dev/null' 'while its build is open the finished session keeps its wait'
set_status "$closed" complete
ok 'gone "$closed" 20' 'once the build is complete the session closes within seconds'

echo "4. a finished session of a build that stays open keeps its wait"
launch four "$stays" off 0
ok '(( st == 0 ))' "the launch starts (exit $st): $(tail -3 "$tmp/four/launch.out")"
ok 'ran four && finished four "$stays"' "claude ran and finished: $(tail -3 "$tmp/four/run/run.log" 2>/dev/null)"
sleep 6
ok 'wt has-session -t "=axf-$stays" 2>/dev/null' 'six seconds on, the session of the open build is still there'
ok '! grep -q "$stays" "$tmp/hand-exits.txt" 2>/dev/null' 'with hand builds off no exit call is made for it'

kill "$sampler" 2>/dev/null; wait "$sampler" 2>/dev/null
echo "claude-headless-close-wait: $pass passed, $fail failed"
(( fail == 0 ))
