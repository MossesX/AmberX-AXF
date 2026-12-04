#!/usr/bin/env bash
# Dry-run test of the Pipeline Autofixer launcher and watchdog: bash deploy/pipeline-autofixer/test.sh
#
# Real tmux, the real deploy/claude-headless.sh, the real agent-slots.mjs and build-limit.mjs on a scratch store with
# every slot taken and the hard build limit full, the real autofixer.mjs / transcript.mjs on a
# scratch data folder (AXF_DATA_URL=off: nothing reaches axf-data), and a fake claude in HOME/.local/bin (the launcher
# puts ~/.local/bin first on PATH) that records its arguments and the brief it got on stdin, prints a little
# stream-json and stays alive until the test lets it go. No Claude, no systemd, no notification.
#   0. every slot full: the one agent slot is taken, the next build would wait in the queue, the hard limit refuses
#   1. run.sh starts the session all the same (brief on stdin: standing brief + watchdog line; Opus), the follower, the
#      run; it holds no slot, is not counted at the build limit and no sweep adopts or closes it
#  1b. --no-slot is the Autofixer's launch only: the launcher refuses it for anything else (exit 2)
#   2. a second run.sh is refused (exit 3)
#   3. the follower turns the session's stream-json into terminal rows
#   4. watchdog tick: the re-read is due → one nudge (a check row); `beat` delivers it (exit 4) until `task reread`
#   5. no heartbeat for 15 minutes → restart with the task memory first in the new brief, a restart row (pass)
#   6. the session dies → restart ("the session is gone")
#   7. the follower dies → it is started again
#  7b. the pipeline is stopped (scratch stop state): the tick holds, nothing is started; the stop ends, it restarts
#   8. the run passed → no relaunch, run.sh refuses (exit 3)
#   9. decide(): the restart cap, never a wait for a slot, a stopped run
#  10. install.sh --dry-run: units written with the checkout, systemctl calls printed, idempotent
# Skips (exit 0) without tmux or without the plugin's CLIs in this checkout.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/../.." && pwd)"
PLUGIN="$ROOT/apps/console-web/plugins/pipeline-autofixer"  # axf-plugin:pipeline-autofixer
if ! command -v tmux >/dev/null || ! command -v node >/dev/null; then echo "skip: needs tmux and node"; exit 0; fi
for f in autofixer.mjs transcript.mjs brief.md; do [[ -f "$PLUGIN/$f" ]] || { echo "skip: $PLUGIN/$f is not in this checkout"; exit 0; }; done

tmp="$(mktemp -d "${TMPDIR:-/tmp}/axf-autofix-test.XXXXXX")"
NAME="afxtest-$$"
pass=0 fail=0
ok() { if eval "$1"; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "✗ $2" >&2; fi; }
sessions() { tmux ls -F '#{session_name}' 2>/dev/null | grep -E "^axf-$NAME(--|-[0-9]{6}|\$)" || true; }
cleanup() {
  for s in $(sessions); do tmux kill-session -t "=$s" 2>/dev/null; done
  [[ -f "$tmp/home/rt/transcript.pid" ]] && kill "$(cut -d' ' -f1 "$tmp/home/rt/transcript.pid")" 2>/dev/null
  rm -rf "$tmp"
}
trap cleanup EXIT

# a scratch checkout: the real code through symlinks, its own root for the launcher's logs
mkdir -p "$tmp/repo" "$tmp/home/.local/bin" "$tmp/data" "$tmp/ds" "$tmp/headless" "$tmp/sd"
for d in apps deploy framework services; do [[ -e "$ROOT/$d" ]] && ln -s "$ROOT/$d" "$tmp/repo/$d"; done
cat > "$tmp/home/.local/bin/claude" <<'EOF'
#!/usr/bin/env bash
# fake claude: keeps its args and stdin, prints stream-json, stays alive until .fake-stop appears (at most 10 min)
n=$(( $(cat "$PWD/.fake-launches" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$PWD/.fake-launches"
printf '%s\n' "$*" > "$PWD/.fake-args-$n"; echo $$ > "$PWD/.fake-pid-$n"
cat > "$PWD/.fake-brief-$n"
echo '{"type":"system","subtype":"init","session_id":"fake-'"$n"'","model":"claude-opus-5-5","tools":[]}'
echo '{"type":"assistant","message":{"id":"msg-'"$n"'","model":"claude-opus-5-5","role":"assistant","content":[{"type":"text","text":"Reading the task memory first."}],"usage":{"input_tokens":1200,"output_tokens":40}}}'
for _ in $(seq 1 600); do [[ -f "$PWD/.fake-stop" ]] && break; sleep 1; done
echo '{"type":"result","subtype":"success","result":"done","total_cost_usd":0.01}'
EOF
chmod +x "$tmp/home/.local/bin/claude"

# a clean environment: nothing of the session running this test (its build, account, agent, dispatch token) leaks in
for v in $(compgen -e | grep -E '^(AXF_|AXHUB_|CLAUDE)'); do unset "$v"; done
export HOME="$tmp/home" AXF_AUTOFIX_REPO="$tmp/repo" AXF_AUTOFIX_HOME="$tmp/home/rt" AXF_AUTOFIX_NAME="$NAME" AXF_AUTOFIX_RUN_SH="$HERE/run.sh"
export AXF_DATA_URL=off AXF_PLUGINS_DATA_DIR="$tmp/data" AXF_DATA_STORE_DIR="$tmp/ds" AXF_AUTOFIX_NOTIFY=off
# the pipeline's stop state is a scratch answer (the host's switches are never read); the standing checks are covered by
# checks.test.mjs (mocked GitHub and sites), so the tick here runs none
echo '{"stopped":false}' > "$tmp/stop.json"
export AXF_AUTOFIX_STOP_FILE="$tmp/stop.json" AXF_AUTOFIX_CHECKS=off
# the real slot book and the real hard limit, on a scratch store that sees this test's sessions only
export AXF_SLOTS_DIR="$tmp/slots" AXF_SLOTS_PREFIX="axf-$NAME" AXF_BUILD_LIMIT_ONLY="^axf-$NAME" AXF_BUILD_LIMIT_HOST=on AXF_SLOTS_MEM_GB=64 AXF_SLOTS_SWAP_MB=0
export AXF_HEADLESS_DIR="$tmp/headless" AXF_WATCH_LIVE=off AXF_AGENT_BOOK=off AXF_OWN_LOGIN=off AXF_WORKERS=off \
  AXF_LOOK_GATE=off AXF_ORIGIN=off AXF_BUILD_SLICE=off AXF_LOGIN_NOTE=off AXF_BRIEF_ONLY=off AXF_CREW_SAY=off \
  AXF_PIPELINE_EXIT=off AXF_MODEL_TRIAGE=off AXF_CLAUDE_SETTINGS_FILE="$tmp/no-settings.json"
# the shared tmux server's global environment is whatever the launch that started it had: values the inner run reads
# from it are pinned here (the launcher passes non-empty ones with tmux -e)
export AXF_CLAUDE_ACCOUNT=active
unset TMUX INVOCATION_ID
af() { (cd "$tmp/repo" && node "$PLUGIN/autofixer.mjs" "$@"); }
wd() { (cd "$tmp/repo" && node "$HERE/watchdog.mjs" "$@"); }
jq_() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{let v=JSON.parse(s);for(const k of process.argv[1].split("."))v=v?.[k];process.stdout.write(v==null?"":typeof v=="object"?JSON.stringify(v):String(v))})' "$1"; }
wait_for() { for _ in $(seq 1 $(( ${2:-120} * 5 ))); do eval "$1" && return 0; sleep 0.2; done; return 1; }
launches() { cat "$tmp/repo/.fake-launches" 2>/dev/null || echo 0; }
acts() { af activity list --json 2>/dev/null; }

# ---------------------------------------------------------------- 0. every slot full
SLOTS="$ROOT/framework/cli/agent-slots.mjs"; LIMIT="$ROOT/framework/cli/build-limit.mjs"
slots() { (cd "$tmp/repo" && node "$SLOTS" "$@"); }
limit() { (cd "$tmp/repo" && node "$LIMIT" "$@"); }
mkdir -p "$tmp/slots"
printf '{"maxBuilds":1,"emergencySlots":0,"reserveSec":3600}\n' > "$tmp/slots/build-limit.json"
slots set maxAgents=1 >/dev/null
fill="$(slots enqueue --name "$NAME-filler" --kind headless --pid $$ --sh 2>&1)"
ok 'grep -q "slot_started=1" <<<"$fill"' "a stand-in build takes the one agent slot: $fill"
limit admit --mode launch --session "axf-$NAME-filler" --name "$NAME-filler" --pid $$ >/dev/null 2>&1
wait2="$(slots enqueue --name "$NAME-next" --kind headless --pid $$ --sh 2>&1)"
ok 'grep -q "slot_started=0" <<<"$wait2"' "every slot is full: the next build waits in the queue: $wait2"
slots cancel "$(sed -nE 's/^slot_id=([A-Za-z0-9-]+) .*/\1/p' <<<"$wait2")" >/dev/null 2>&1
ok '[[ "$(slots status --json --no-sweep | jq_ free)" == 0 ]]' "no agent slot is free: $(slots status --json --no-sweep | jq_ free)"
refused="$(limit admit --mode launch --session "axf-$NAME-next" --name "$NAME-next" --pid $$ 2>&1)"; rst=$?
ok '(( rst == 3 ))' "the hard build limit is full: one more build is refused (exit $rst): $refused"

# ---------------------------------------------------------------- 1. start (every slot full, it still starts)
out="$(bash "$HERE/run.sh" 2>&1)"; st=$?
ok '(( st == 0 ))' "run.sh starts with every slot full (exit $st): $out"
ok 'grep -q "started axf-$NAME" <<<"$out" && ! grep -q queued <<<"$out"' "it started at once, not queued: $out"
ok '[[ -n "$(sessions)" ]]' 'the tmux session is alive'
ses1="$(sessions | head -1)"
ok '[[ "$(tmux list-panes -a -F "#{session_name}|#{@axf_slots}" 2>/dev/null | grep -F "$ses1|")" == "$ses1|off" ]]' 'its session is marked outside the slots (@axf_slots=off)'
wait_for '[[ -s "$tmp/repo/.fake-brief-1" ]]' 180
ok 'grep -q "Pipeline Autofixer" "$tmp/repo/.fake-brief-1" 2>/dev/null' 'claude got the standing brief on stdin'
ok 'grep -q "watchdog.mjs beat" "$tmp/repo/.fake-brief-1" 2>/dev/null' 'the brief tells it how the watchdog nudges'
ok '! grep -q "Your task memory" "$tmp/repo/.fake-brief-1" 2>/dev/null' 'a first launch with an empty task memory has no memory block'
ok 'grep -q -- "--model claude-opus-5-5" "$tmp/repo/.fake-args-1" 2>/dev/null' "it runs on Opus: $(cat "$tmp/repo/.fake-args-1" 2>/dev/null | cut -c1-120)"
run="$(jq_ run <"$AXF_AUTOFIX_HOME/launch.json")"
ok '[[ -n "$run" && "$(af status --json | jq_ run.id)" == "$run" ]]' "launch.json names the current run ($run)"
fpid="$(cut -d' ' -f1 "$AXF_AUTOFIX_HOME/transcript.pid" 2>/dev/null)"
ok 'kill -0 "$fpid" 2>/dev/null' 'the transcript follower runs beside it'

# it holds no slot, counts nowhere and nothing adopts or closes it (its claude is live by now)
sw="$(slots sweep 2>&1)"
ok '[[ "$(jq_ adopted <<<"$sw")" == "[]" && "$(jq_ closed <<<"$sw")" == "[]" ]]' "the slot sweep neither adopts nor closes it: $sw"
sj="$(slots status --json)"
ok '[[ "$(jq_ used <<<"$sj")" == 1 ]] && ! grep -q "\"session\": *\"$ses1\"" <<<"$sj" && ! grep -q "\"name\": *\"$NAME\"" <<<"$sj"' "the slot view shows the stand-in only, never the Autofixer: used $(jq_ used <<<"$sj")"
lj="$(limit status --json)"
ok '[[ "$(jq_ live <<<"$lj")" == 1 ]] && ! jq_ items <<<"$lj" | grep -q "\"name\":\"$ses1\""' "the hard limit does not count it (live $(jq_ live <<<"$lj")): $(jq_ items <<<"$lj")"
ok 'jq_ ignored <<<"$lj" | grep -q "\"name\":\"$ses1\".*outside the build slots"' "the limit view lists it as not counted: $(jq_ ignored <<<"$lj")"
ok '[[ -n "$(sessions)" ]] && kill -0 "$(cat "$tmp/repo/.fake-pid-1")" 2>/dev/null' 'it is still running after the sweep and the count'

# ---------------------------------------------------------------- 1b. --no-slot is the Autofixer's launch only
echo hi > "$tmp/repo/.probe-brief"
pout="$(cd "$tmp/repo" && env -u AXF_SURFACE bash "$ROOT/deploy/claude-headless.sh" --no-slot --name "$NAME-probe" --brief .probe-brief --log .probe.log -- 2>&1)"; pst=$?
ok '(( pst == 2 )) && grep -q "Autofixer" <<<"$pout" && (( $(sessions | wc -l) == 1 ))' "the launcher refuses --no-slot for any other launch (exit $pst): $pout"

# ---------------------------------------------------------------- 2. one instance
out="$(bash "$HERE/run.sh" 2>&1)"; st=$?
ok '(( st == 3 )) && grep -q "already running" <<<"$out"' "a second run.sh is refused (exit $st): $out"
ok '(( $(sessions | wc -l) == 1 ))' 'still one session'

# ---------------------------------------------------------------- 3. transcript
ok 'wait_for "ls \"$tmp/data/pipeline-autofixer/terminal/$run\" 2>/dev/null | grep -q json" 30' 'the follower writes terminal rows from the stream-json log'

# ---------------------------------------------------------------- 4. nudge
res="$(wd tick --json)"
ok '[[ "$(jq_ action <<<"$res")" == nudge ]]' "a due re-read is nudged: $res"
ok '[[ -f "$AXF_AUTOFIX_HOME/nudge.json" ]]' 'the nudge waits in nudge.json'
ok 'acts | grep -q "nudged the session"' 'the nudge is a row on the screen'
res="$(wd tick --json)"
ok '[[ "$(jq_ action <<<"$res")" == none ]]' "one nudge per re-read, not one per tick: $(jq_ action <<<"$res")"
bout="$(wd beat)"; bst=$?
ok '(( bst == 4 )) && grep -q "^NUDGE" <<<"$bout"' "beat delivers the nudge (exit $bst): $bout"
af task reread >/dev/null
bout="$(wd beat)"; bst=$?
ok '(( bst == 0 )) && ! grep -q NUDGE <<<"$bout" && [[ ! -f "$AXF_AUTOFIX_HOME/nudge.json" ]]' "after task reread the nudge is gone (exit $bst): $bout"

# ---------------------------------------------------------------- 5. no heartbeat → restart with the task memory
af task set --doing "probe slots-free: fix the slot leak" --next "probe ci-green: CI on main" --done "probe lander-tick: lander ticks" >/dev/null
res="$(AXF_AUTOFIX_NOW="$(date -u -d '+15 min' +%FT%TZ)" wd tick --json)"
ok '[[ "$(jq_ action <<<"$res")" == restart ]] && grep -q "no heartbeat" <<<"$res"' "no heartbeat for 15 minutes restarts it: $res"
ok '[[ "$(jq_ ok <<<"$res")" == true ]]' "the relaunch worked: $(jq_ launcher <<<"$res")"
wait_for '[[ -s "$tmp/repo/.fake-brief-2" ]]' 180
ok '! kill -0 "$(cat "$tmp/repo/.fake-pid-1")" 2>/dev/null' 'the old session was killed (its claude is gone)'
ok 'grep -q "Your task memory" "$tmp/repo/.fake-brief-2" && grep -q "restarted" "$tmp/repo/.fake-brief-2"' 'the new brief starts with the task memory and says it was restarted'
ok 'grep -q "ci-green" "$tmp/repo/.fake-brief-2" && grep -q "slots-free" "$tmp/repo/.fake-brief-2"' 'nothing is forgotten: doing and next are in the new brief'
ok '[[ "$(af status --json | jq_ run.id)" == "$run" ]]' 'the restarted session continues the same run'
ok 'acts | node -e "const a=JSON.parse(require(\"fs\").readFileSync(0,\"utf8\"));const r=(Array.isArray(a)?a:a.activities||[]).filter(x=>x.kind===\"restart\");process.exit(r.length===1&&r[0].state===\"pass\"?0:1)"' "one restart row, passed: $(acts | head -c 400)"

# ---------------------------------------------------------------- 6. the session dies
for s in $(sessions); do tmux kill-session -t "=$s"; done
res="$(wd tick --json)"
ok '[[ "$(jq_ action <<<"$res")" == restart ]] && grep -q "session is gone" <<<"$res"' "a dead session is restarted: $res"
ok 'wait_for "[[ -s \"$tmp/repo/.fake-brief-3\" ]]" 180' 'the third launch reached claude'
ok '[[ -n "$(sessions)" ]]' 'a session is alive again'

# ---------------------------------------------------------------- 7. the follower dies
fpid="$(cut -d' ' -f1 "$AXF_AUTOFIX_HOME/transcript.pid")"; kill "$fpid" 2>/dev/null; wait_for '! kill -0 "$fpid" 2>/dev/null' 10
res="$(wd tick --json)"
ok '[[ "$(jq_ action <<<"$res")" == follower ]]' "a dead follower is noticed: $res"
npid="$(cut -d' ' -f1 "$AXF_AUTOFIX_HOME/transcript.pid")"
ok '[[ "$npid" != "$fpid" ]] && kill -0 "$npid" 2>/dev/null' 'and started again'

# ---------------------------------------------------------------- 7b. the pipeline is stopped: nothing is started
for s in $(sessions); do tmux kill-session -t "=$s"; done
n="$(launches)"
echo '{"stopped":true,"why":"Dispatcher is off (switched off by test)"}' > "$tmp/stop.json"
res="$(wd tick --json)"
ok '[[ "$(jq_ action <<<"$res")" == held ]] && grep -q "switched off by test" <<<"$res"' "a stopped pipeline holds the tick: $res"
sleep 2
ok '[[ "$(launches)" == "$n" && -z "$(sessions)" ]]' 'nothing started while stopped'
echo '{"stopped":false}' > "$tmp/stop.json"
res="$(wd tick --json)"
ok '[[ "$(jq_ action <<<"$res")" == restart ]]' "the stop ends: the session is started again: $res"
wait_for '[[ -n "$(sessions)" ]]' 60

# ---------------------------------------------------------------- 8. passed: stop relaunching
af run state running >/dev/null; af run state passed >/dev/null
ok '[[ "$(af status --json | jq_ run.state)" == passed ]]' 'the run passed'
for s in $(sessions); do tmux kill-session -t "=$s"; done
n="$(launches)"
res="$(wd tick --json)"
ok '[[ "$(jq_ action <<<"$res")" == passed ]]' "a passed run is not relaunched: $res"
sleep 2
ok '[[ "$(launches)" == "$n" && -z "$(sessions)" ]]' 'nothing started'
ok '! kill -0 "$npid" 2>/dev/null' 'the leftover follower is stopped'
out="$(bash "$HERE/run.sh" 2>&1)"; st=$?
ok '(( st == 3 )) && grep -q passed <<<"$out"' "run.sh refuses a passed run (exit $st): $out"

# ---------------------------------------------------------------- 9. decide()
dec() { node --input-type=module -e "import { decide } from '$HERE/watchdog.mjs'; const now = Date.parse('2026-11-28T12:00:00Z'); process.stdout.write(decide({ now, ...$1 }).action)"; }
ok '[[ "$(dec "{ status: { run: { id: \"r\", state: \"running\" } }, restarts: Array(6).fill(\"2026-11-28T11:30:00Z\") }")" == backoff ]]' 'six restarts in an hour: it waits'
ok '[[ "$(dec "{ status: { run: { id: \"r\", state: \"running\" } }, restarts: Array(6).fill(\"2026-11-28T10:00:00Z\") }")" == restart ]]' 'older restarts do not count'
ok '[[ "$(dec "{ status: { run: { id: \"r\", state: \"starting\" } }, queued: \"hl-1\" }")" == restart ]]' 'it never waits for a slot: no session is a dead session'
ok '[[ "$(dec "{ status: { run: { id: \"r\", state: \"stopped\" } } }")" == stopped ]]' 'a stopped run is not relaunched'
ok '[[ "$(dec "{ status: { run: {} } }")" == launch ]]' 'no run yet: launch one'
ok '[[ "$(dec "{ status: { error: \"x\" } }")" == error ]]' 'an unreadable state is an error, never a relaunch'
ok '[[ "$(dec "{ stop: { stopped: true, why: \"x\" }, status: { run: {} } }")" == held ]]' 'the pipeline is stopped: nothing is launched'
ok '[[ "$(dec "{ stop: { stopped: true, why: \"x\" }, status: { run: { id: \"r\", state: \"running\" } } }")" == held ]]' 'the pipeline is stopped: a dead session is not restarted'
ok '[[ "$(dec "{ status: { run: { id: \"r\", state: \"running\", lastSeenAt: \"2026-11-28T11:55:00Z\" } }, sessions: [{ name: \"axf-x\", createdAt: 0 }] }")" == none ]]' 'heard from 5 minutes ago: alive'

# ---------------------------------------------------------------- 10. install.sh --dry-run
i1="$(AXF_SYSTEMD_DIR="$tmp/sd" AXF_AUTOFIX_HOME="$tmp/home/rt" bash "$HERE/install.sh" --dry-run 2>&1)"; ist=$?
ok '(( ist == 0 ))' "install.sh --dry-run (exit $ist): $(tail -3 <<<"$i1")"
ok '[[ -f "$tmp/sd/axf-pipeline-autofixer.service" && -f "$tmp/sd/axf-pipeline-autofixer-watchdog.service" && -f "$tmp/sd/axf-pipeline-autofixer-watchdog.timer" ]]' 'the three units are written'
ok 'grep -q "ExecStart=/usr/bin/env bash $ROOT/deploy/pipeline-autofixer/run.sh" "$tmp/sd/axf-pipeline-autofixer.service" && ! grep -q @DIR@ "$tmp/sd/"*' 'the units point at this checkout'
ok 'grep -q "OnUnitActiveSec=2min" "$tmp/sd/axf-pipeline-autofixer-watchdog.timer"' 'the watchdog runs every 2 minutes'
ok 'grep -q "systemctl enable --now axf-pipeline-autofixer-watchdog.timer" <<<"$i1"' 'it enables the timer'
i2="$(AXF_SYSTEMD_DIR="$tmp/sd" AXF_AUTOFIX_HOME="$tmp/home/rt" bash "$HERE/install.sh" --dry-run 2>&1)"
ok '[[ "$(grep ^systemctl <<<"$i1")" == "$(grep ^systemctl <<<"$i2")" ]]' 'a second install does the same again (idempotent)'
ok 'bash -n "$HERE/run.sh" && bash -n "$HERE/install.sh"' 'the scripts parse'

echo "pipeline-autofixer launcher: $pass passed, $fail failed"
(( fail == 0 ))
