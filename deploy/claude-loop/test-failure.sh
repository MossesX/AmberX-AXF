#!/usr/bin/env bash
# A failed check-in is never silent (bash deploy/claude-loop/test-failure.sh; test.sh runs it too). No root, no systemd,
# no tmux, no Claude: a fake launcher that refuses like the build ID gate does (exit 3), temp data folders, and the
# phone alert recorded to a file instead of sent (AXF_LOOP_NOTIFY_LOG).
#   - two failed runs in a row: exactly ONE alert (key claude-loop-failed, the launcher's last line as the reason),
#     a FAILED line in the log for each, exit 1 each (the unit shows failed)
#   - run.sh status: the last run as JSON on stdout (time, exit code, last reason), read-only
#   - the unit's OnFailure= handler after a run's own failure: still one alert
#   - a good run clears it: the next failure alerts again
# shellcheck disable=SC2015,SC2016  # test idioms: `cond && ok || fail`, literal $… in the fakes
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "${T:?}"' EXIT
pass=0
ok() { pass=$((pass + 1)); }
fail() { echo "FAIL: $*" >&2; exit 1; }
eq() { [ "$1" = "$2" ] || fail "$3: got [$1] want [$2]"; ok; }

DATA="$T/data" ALERTS="$T/alerts.jsonl"; mkdir -p "$T/bin"; : > "$ALERTS"
REFUSAL='session axf-claude-loop--joey: may NOT run (no build has the ID claude-loop)'
cat > "$T/bin/refuse" <<EOF
#!/usr/bin/env bash
echo "checking the build ID gate"
echo "$REFUSAL"
exit 3
EOF
cat > "$T/bin/good" <<'EOF'
#!/usr/bin/env bash
echo "started axf-claude-loop--joey"
EOF
cat > "$T/bin/tmux" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
cat > "$T/bin/systemctl" <<'EOF'
#!/usr/bin/env bash
[ "$1" = show ] && printf 'Result=exit-code\nExecMainStatus=1\n'
exit 0
EOF
chmod +x "$T/bin/"*
envs=(AXF_LOOP_REPO="$ROOT" AXF_LOOP_DATA="$DATA" AXF_LOOP_SHARED="$DATA" AXF_LOOP_HOST=0 AXF_TMUX="$T/bin/tmux" AXF_SYSTEMCTL="$T/bin/systemctl" AXF_LOOP_NOTIFY_LOG="$ALERTS")
run() { env "${envs[@]}" AXF_LOOP_LAUNCHER="$T/bin/$1" bash "$HERE/run.sh" --force; }
alerts() { wc -l < "$ALERTS" | tr -d ' '; }
field() { node -e 'const o=JSON.parse(require("fs").readFileSync(0,"utf8"));const v=process.argv[1].split(".").reduce((a,k)=>a?.[k],o);process.stdout.write(String(v))' "$1"; }

# ---- status before any run: JSON, nothing created
OUT="$(env "${envs[@]}" bash "$HERE/run.sh" status)"
eq "$(field exit <<<"$OUT")" null "status before any run: no exit code"
[ ! -e "$DATA" ] && ok || fail "status is read-only: it created $DATA"

# ---- two failed runs in a row: exactly one alert
set +e; run refuse >/dev/null 2>"$T/err1"; c1=$?; run refuse >/dev/null 2>"$T/err2"; c2=$?; set -e
eq "$c1/$c2" "1/1" "a refused launch exits 1 (the unit shows failed)"
eq "$(alerts)" 1 "two failed runs in a row: exactly one alert"
A="$(head -1 "$ALERTS")"
eq "$(field key <<<"$A")" claude-loop-failed "the alert's key"
eq "$(field severity <<<"$A")" error "the alert's severity"
grep -qF "$REFUSAL" <<<"$(field body <<<"$A")" && ok || fail "the alert carries the launcher's last line: $A"
grep -q "launcher exit 3" <<<"$(field title <<<"$A")" && ok || fail "the alert's title names exit 3: $A"
eq "$(grep -c "FAILED: exit 3: the launcher refused the session: $REFUSAL" "$DATA/loop.log")" 2 "a FAILED line in the log for each run"
grep -q "Brett alerted (claude-loop-failed)" "$DATA/loop.log" && grep -q "already alerted (claude-loop-failed)" "$DATA/loop.log" && ok || fail "the log says alerted, then already alerted"
grep -qF "FAILED (exit 3)" "$T/err1" && ok || fail "stderr says it failed"

# ---- status: the last run
before="$(ls -la --time-style=full-iso "$DATA")"
OUT="$(env "${envs[@]}" bash "$HERE/run.sh" status)"
eq "$(field exit <<<"$OUT")" 3 "status: the exit code"
eq "$(field ok <<<"$OUT")" false "status: failed"
eq "$(field failures <<<"$OUT")" 2 "status: two failures in a row"
grep -qF "$REFUSAL" <<<"$(field reason <<<"$OUT")" && ok || fail "status: the last reason"
[[ "$(field at <<<"$OUT")" =~ ^20[0-9]{2}-[0-9]{2}-[0-9]{2}T ]] && ok || fail "status: the last run time"
[[ "$(field alerted <<<"$OUT")" =~ ^20 ]] && ok || fail "status: when Brett was alerted"
eq "$(ls -la --time-style=full-iso "$DATA")" "$before" "status writes nothing"

# ---- the unit's OnFailure= handler right after: the same failure, still one alert
env "${envs[@]}" node "$HERE/loop.mjs" unit-failed >/dev/null
eq "$(alerts)" 1 "OnFailure after a recorded failure: no second alert"
eq "$(env "${envs[@]}" bash "$HERE/run.sh" status | field exit)" 3 "OnFailure keeps the run's own exit code"

# ---- a good run clears it; the next failure alerts again
run good >/dev/null
OUT="$(env "${envs[@]}" bash "$HERE/run.sh" status)"
eq "$(field ok <<<"$OUT")/$(field exit <<<"$OUT")/$(field alerted <<<"$OUT")" "true/0/null" "a good run clears the failure"
grep -q "the claude-loop-failed alert is cleared" "$DATA/loop.log" && ok || fail "the log says the alert is cleared"
set +e; run refuse >/dev/null 2>&1; set -e
eq "$(alerts)" 2 "after a good run, a new failure alerts again"

# ---- any non-zero launch counts, not only the refusal
printf '#!/usr/bin/env bash\necho "tmux: no server"\nexit 1\n' > "$T/bin/broken"; chmod +x "$T/bin/broken"
run good >/dev/null
set +e; run broken >/dev/null 2>&1; c=$?; set -e
eq "$c" 1 "a launcher exit 1 is a failed run"
eq "$(alerts)" 3 "and alerts"
grep -q "FAILED: exit 1: the launcher exited 1: tmux: no server" "$DATA/loop.log" && ok || fail "the log names a non-refusal failure"

# ---- a failed unit with no run record of its own (a crash, a timeout) alerts too
rm -f "$DATA/last-run.json"
env "${envs[@]}" node "$HERE/loop.mjs" unit-failed >/dev/null
eq "$(alerts)" 4 "OnFailure on its own alerts"
grep -q "claude-loop.service failed" <<<"$(tail -1 "$ALERTS")" && ok || fail "the unit alert says the service failed"

echo "claude-loop failure test: $pass checks passed"
