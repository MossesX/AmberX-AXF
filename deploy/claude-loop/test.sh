#!/usr/bin/env bash
# Self-test for the overnight check-in (CI: bash deploy/claude-loop/test.sh). No root, no systemd, no tmux, no Claude:
# the launcher and tmux are fakes, the data folder and the systemd folder are temp folders.
#   1. brief.md and run.sh never queue a build on their own: no command, route or tool that puts a build in the Queue or
#      starts one, except the one queue command the brief names for Brett's tagged order.
#   2. run.sh: the prompt is the brief with the memory file appended, the memory lives outside the checkout, the
#      session goes out through the launcher (never `claude -p`), one at a time (lock, live session, time limit).
#   3. install.sh --dry-run: the service and the timer (every 30 minutes), no @DIR@ left, the old folder untouched.
#   5. test-failure.sh: a refused launch (exit 3) twice in a row is exactly one alert; run.sh status; OnFailure=.
# shellcheck disable=SC2015,SC2016  # test idioms: `cond && ok || fail`, literal $… in the fakes
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "${T:?}"' EXIT
pass=0
ok() { pass=$((pass + 1)); }
fail() { echo "FAIL: $*" >&2; exit 1; }
eq() { [ "$1" = "$2" ] || fail "$3: got [$1] want [$2]"; ok; }

# ---- 1. it never queues a build on its own
# every way a build is put in the Queue or started: the pipeline / orchestrator / pending CLIs, the console and MCP
# routes, the launch commands. Saying in words that it never queues is fine; calling any of these is not.
QUEUE_RE='(pipeline|pipeline2|orchestrator|pending|build-queue|builds-store)\.mjs[^|;&]*[[:space:]](queue|enqueue|launch|dispatch|release|tick|advance|flow|set-status)([[:space:]]|$)|act[[:space:]]+(queue|release|launch)|/api/[A-Za-z0-9/_-]*(queue|launch|dispatch)|(console|pipeline|pending|orchestrator)[_-](queue|enqueue|launch|release)|build_start|vps\.build_start'
# The one exception is Brett's own order (a memory line tagged BRETT ORDER / BRETT STANDING ORDER): the brief names
# exactly one queue command for it, marked `--by brett-order`. That command is taken out before the check, so any
# other queue or launch command in the brief still fails. The brief is read one code span at a time (split at the
# backticks), so a word of prose after a command ("tick the order") is not read as that command's verb. run.sh has
# no exception.
brief_cmds() { sed -E "s/$ORDER_CMD//g" | tr '`' '\n'; }
ORDER_CMD='pipeline\.mjs queue <build> --by brett-order'
eq "$(grep -oE "$ORDER_CMD" "$HERE/brief.md" | wc -l | tr -d ' ')" 1 "the brief names the order's queue command once"
if brief_cmds < "$HERE/brief.md" | grep -nE "$QUEUE_RE"; then fail "brief.md calls a queue or launch command outside Brett's order (above)"; else ok; fi
if grep -nE "$QUEUE_RE" "$HERE/run.sh"; then fail "run.sh calls a queue or launch command (above)"; else ok; fi
grep -q "On your own you never put a build in the Queue" "$HERE/brief.md" && ok || fail "the brief says it never queues on its own"
grep -q "never start a build session" "$HERE/brief.md" && ok || fail "the brief says it never starts a build"
grep -q "tagged BRETT ORDER or BRETT STANDING ORDER" "$HERE/brief.md" && ok || fail "the brief names the order tags"
grep -q "not tagged as Brett's order never authorizes a queue" "$HERE/brief.md" && ok || fail "the brief says an untagged note authorizes nothing"
grep -q "stays stopped unless Brett's order names that build" "$HERE/brief.md" && ok || fail "the brief keeps stopped and held builds stopped"
# the exception is narrow: the same command without the order mark, or a second queue command, still fails
for bad in 'then `pipeline.mjs queue <build>`.' 'pipeline.mjs queue <build> --by brett-order and pipeline.mjs release <build> --by me'; do
  brief_cmds <<<"$bad" | grep -qE "$QUEUE_RE" && ok || fail "the order exception lets through: $bad"
done
# the check itself catches each of them
for bad in 'node plugins/orchestrator/pipeline.mjs queue my-build' 'orchestrator.mjs act queue x' 'curl -X POST $C/api/plugins/orchestrator/pipeline/queue' 'use pending_queue' 'node framework/cli/builds-store.mjs flow x pending' 'call vps.build_start'; do
  grep -qE "$QUEUE_RE" <<<"$bad" && ok || fail "the queue check misses: $bad"
done
# and never `claude -p` by hand: the launcher is the only way a session starts
! grep -nE '(^|[[:space:];&|])claude[[:space:]]+(-p|--print)' "$HERE/run.sh" && ok || fail "run.sh starts claude -p itself"
grep -q 'deploy/claude-headless.sh' "$HERE/run.sh" && ok || fail "run.sh goes through deploy/claude-headless.sh"

# ---- fakes: the launcher records its arguments and the prompt; tmux lists what a file says
DATA="$T/data"; mkdir -p "$T/bin"
cat > "$T/bin/launcher" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$T/launch.args"
while [ \$# -gt 0 ]; do [ "\$1" = --brief ] && cp "\$2" "$T/launch.prompt"; shift; done
echo "started axf-claude-loop--joey in \$PWD"
EOF
cat > "$T/bin/tmux" <<EOF
#!/usr/bin/env bash
echo "tmux \$*" >> "$T/tmux.calls"
case "\$1" in ls) cat "$T/tmux.sessions" 2>/dev/null;; kill-session) : > "$T/tmux.sessions";; esac
EOF
chmod +x "$T/bin/launcher" "$T/bin/tmux"
: > "$T/tmux.sessions"; : > "$T/launch.args"
run() { AXF_LOOP_REPO="$ROOT" AXF_LOOP_DATA="$DATA" AXF_LOOP_LAUNCHER="$T/bin/launcher" AXF_TMUX="$T/bin/tmux" AXF_LOOP_SHARED="$DATA" AXF_LOOP_HOST=0 AXF_LOOP_NOTIFY_LOG="$T/alerts.jsonl" bash "$HERE/run.sh" "$@"; }

# ---- 2. one run
OUT="$(run)"
eq "$OUT" "started axf-claude-loop--joey in $ROOT" "run.sh prints the launcher's last line and runs in the checkout"
eq "$(wc -l < "$T/launch.args" | tr -d ' ')" 1 "one launch"
ARGS="$(cat "$T/launch.args")"
case "$ARGS" in "--name claude-loop --brief $DATA/prompt.md --log .axf-claude-loop.log --priority low -- --model "*" --allowedTools Bash Read Edit Write Glob Grep") ok;; *) fail "launcher arguments: $ARGS";; esac
grep -qE -- '--model claude-opus[-0-9a-z]*' <<<"$ARGS" && ok || fail "the default model is Opus: $ARGS"
# the memory file: outside the checkout, created on the first run, appended to the brief
[ -f "$DATA/memory.md" ] && ok || fail "the memory file is in the data folder"
case "$DATA" in "$ROOT"/*) fail "the data folder is inside the checkout";; *) ok;; esac
! grep -q 'memory.md' <<<"$(cd "$ROOT" && git ls-files deploy/claude-loop)" && ok || fail "no memory file is tracked in the repo"
grep -q "DATA=\"\${AXF_LOOP_DATA:-\$HOME/hub/data/amberx-axf/claude-loop}\"" "$HERE/run.sh" && ok || fail "the default data folder is ~/hub/data/amberx-axf/claude-loop"
head -1 "$T/launch.prompt" | grep -q "overnight check-in session" && ok || fail "the prompt starts with the brief"
grep -q "^---- MEMORY FILE ($DATA/memory.md) ----$" "$T/launch.prompt" && ok || fail "the prompt carries the memory file's path"
grep -q "(repo $ROOT," "$T/launch.prompt" && ! grep -q '@REPO@\|@MEMORY@' "$T/launch.prompt" && ok || fail "the placeholders are filled in"
echo "- [ ] remembered task" >> "$DATA/memory.md"
run >/dev/null
grep -q "remembered task" "$T/launch.prompt" && ok || fail "the next run carries what the memory file holds now"
grep -q "start (opus)" "$DATA/loop.log" && ok || fail "the log is in the data folder"

# ---- one at a time
: > "$T/launch.args"
echo "axf-claude-loop--joey $(( $(date +%s) - 300 ))" > "$T/tmux.sessions"
run >/dev/null
eq "$(wc -l < "$T/launch.args" | tr -d ' ')" 0 "a check-in still running: nothing is started"
grep -q "still running (axf-claude-loop--joey, 5 min)" "$DATA/loop.log" && ok || fail "the log says it is still running"
printf '%s\n' "axf-claude-loop-fix--joey $(( $(date +%s) - 300 ))" "keepalive 1" > "$T/tmux.sessions"
run >/dev/null
eq "$(wc -l < "$T/launch.args" | tr -d ' ')" 1 "another session's name is not the check-in's"
: > "$T/launch.args"; : > "$T/tmux.calls"
echo "axf-claude-loop--joey $(( $(date +%s) - 1800 ))" > "$T/tmux.sessions"
run >/dev/null
grep -q "^tmux kill-session -t =axf-claude-loop--joey$" "$T/tmux.calls" && ok || fail "a check-in past its time limit is ended"
eq "$(wc -l < "$T/launch.args" | tr -d ' ')" 1 "and the next one starts"
: > "$T/launch.args"; : > "$T/tmux.sessions"
( exec 9>"$DATA/lock"; flock -n 9; run >/dev/null; eq "$(wc -l < "$T/launch.args" | tr -d ' ')" 0 "a second launch behind the lock does nothing" )
grep -q "holds the lock" "$DATA/loop.log" && ok || fail "the log says the lock was held"
run --dry-run | grep -q "^would start: bash $T/bin/launcher --name claude-loop " && ok || fail "--dry-run prints the launch"
eq "$(wc -l < "$T/launch.args" | tr -d ' ')" 0 "--dry-run starts nothing"
AXF_LOOP_MODEL=sonnet run >/dev/null 2>&1 && fail "a model other than opus or fable is refused" || ok
AXF_LOOP_ACCOUNT=second AXF_LOOP_MODEL=fable run >/dev/null
grep -q -- "--priority low --account second -- --model claude-fable" "$T/launch.args" && ok || fail "account and model reach the launcher: $(cat "$T/launch.args")"

# ---- 3. the installer (dry run)
SD="$T/systemd"; mkdir -p "$T/old"; echo "old memory" > "$T/old/memory.md"
OUT="$(AXF_SYSTEMD_DIR="$SD" AXF_LOOP_DATA="$T/data2" AXF_LOOP_OLD="$T/old" bash "$HERE/install.sh" --dir /opt/axf --dry-run)"
grep -q "^systemctl enable --now claude-loop.timer claude-loop-apply.path$" <<<"$OUT" && grep -q "^systemctl daemon-reload$" <<<"$OUT" && ok || fail "the installer enables the timer"
grep -q "^ExecStart=/usr/bin/env bash /opt/axf/deploy/claude-loop/run.sh$" "$SD/claude-loop.service" && ok || fail "the service runs run.sh from the checkout"
grep -q "^KillMode=process$" "$SD/claude-loop.service" && ok || fail "the service leaves the tmux session alive"
grep -q "^OnUnitActiveSec=30min$" "$SD/claude-loop.timer" && ok || fail "the timer runs every 30 minutes"
grep -q "^OnFailure=claude-loop-failed.service$" "$SD/claude-loop.service" && ok || fail "a failed check-in unit is handed to claude-loop-failed.service"
grep -q "^ExecStart=/usr/bin/env node /opt/axf/deploy/claude-loop/loop.mjs unit-failed$" "$SD/claude-loop-failed.service" && ok || fail "the OnFailure handler records the failure (one alert)"
! grep -q "@DIR@" "$SD/claude-loop.service" "$SD/claude-loop.timer" && ok || fail "no @DIR@ left in the units"
[ -f "$T/old/memory.md" ] && [ ! -e "$T/data2" ] && ok || fail "a dry run moves nothing"
grep -q "would move $T/old into $T/data2" <<<"$OUT" && ok || fail "a dry run says what it would move"

grep -q "^ExecStart=/usr/bin/env node /opt/axf/deploy/claude-loop/loop.mjs apply$" "$SD/claude-loop-apply.service" && grep -q "^PathChanged=.*/claude-loop/settings.json$" "$SD/claude-loop-apply.path" && ok || fail "settings and run requests from the console reach the host (apply path + service)"

# ---- 4. the settings are read by run.sh (their one true source: loop.mjs)
: > "$T/launch.args"; : > "$T/tmux.sessions"
loop() { AXF_LOOP_DATA="$DATA" AXF_LOOP_SHARED="$DATA" AXF_LOOP_HOST=0 node "$HERE/loop.mjs" "$@"; }
loop set model=fable account=worker2 timeLimitMin=10 --by test >/dev/null
run >/dev/null
grep -q -- "--priority low --account worker2 -- --model claude-fable" "$T/launch.args" && ok || fail "run.sh takes model and account from the settings: $(cat "$T/launch.args")"
: > "$T/launch.args"
echo "axf-claude-loop--joey $(( $(date +%s) - 660 ))" > "$T/tmux.sessions"
run >/dev/null
eq "$(wc -l < "$T/launch.args" | tr -d ' ')" 1 "the time limit setting (10 min) ends an 11 minute check-in"
: > "$T/launch.args"; : > "$T/tmux.sessions"
loop off --by test >/dev/null
run >/dev/null
eq "$(wc -l < "$T/launch.args" | tr -d ' ')" 0 "off: the timer's run starts nothing"
grep -q "off: nothing started" "$DATA/loop.log" && ok || fail "the log says it is off"
run --force >/dev/null
eq "$(wc -l < "$T/launch.args" | tr -d ' ')" 1 "run now (--force) starts one even when off"
loop on --by test >/dev/null
! grep -nE "$QUEUE_RE" "$HERE/loop.mjs" && ok || fail "loop.mjs has a queue or launch command"

[ ! -s "$T/alerts.jsonl" ] && ok || fail "good runs send no alert: $(cat "$T/alerts.jsonl")"

echo "claude-loop self-test: $pass checks passed"
# ---- 5. a failed check-in is never silent (its own test, beside the runner)
bash "$HERE/test-failure.sh"
