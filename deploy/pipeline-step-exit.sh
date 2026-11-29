#!/usr/bin/env bash
# pipeline-step-exit.sh: tell the dispatcher that a pipeline session ended, without jamming its lock.
#
#   pipeline-step-exit.sh <build> --session <s> --exit <n> --kind <kind> [--phase <p>] [--step <id>] [--hit <h>]
#                                 [--account <a>] [--by <who>]
#
# deploy/claude-headless.sh calls it (detached, clean environment) when a pipeline session ends. The arguments go to
# pipeline.mjs unchanged, in two parts:
#
#   1. `pipeline.mjs exit-record <args>` under the dispatcher's lock (AXF_PIPELINE_LOCK, default /run/axf-pipeline.lock):
#      one small store write. The lock is taken with a short wait (20 s) and up to 6 tries with a jittered backoff. Before
#      each try, a fresh tick-waiting marker (<lock>.tick-waiting, under 180 s old) means the main tick is in line for
#      the lock: this call sleeps 1-3 s first so the tick goes ahead and exits never starve it.
#   2. `pipeline.mjs exit-post <args>` with the lock released, detached, logged to the step's log: everything slow
#      (alerts, crew messages, console calls, PR and link updates). Its exit code is ignored.
#
# When every try times out on the lock, or the record itself fails, the exit is written as JSON to the spool
# (/run/axf-pipeline-exits/<build>-<step>-<ts>.json, atomic rename) and the tick ingests it. A lock timeout is never a
# failure: this script always exits 0, so a finished step is never marked failed because the lock was busy (Nov 28 2026:
# exits held the lock 2+ minutes each, queued 6-10 deep behind `flock -w 900`, and the ones that timed out failed steps
# that had finished and pushed).
#
# Environment: AXF_PIPELINE_LOCK, AXF_PIPELINE_TICK_WAITING, AXF_PIPELINE_EXIT_SPOOL (paths), AXF_PIPELINE_JS (the
# dispatcher), AXF_PIPELINE_EXIT_LOG (this script's lines), AXF_STEP_LOG (exit-post's output; default: the exit log),
# AXF_EXIT_LOCK_WAIT (20), AXF_EXIT_LOCK_TRIES (6), AXF_EXIT_TICK_FRESH (180), AXF_EXIT_BACKOFF_MS (1000: the backoff's
# unit, try n sleeps n × unit ± jitter).
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PIPE_JS="${AXF_PIPELINE_JS:-$HERE/../apps/console-web/plugins/build-orchestrator/pipeline.mjs}"  # axf-plugin:build-orchestrator
lock="${AXF_PIPELINE_LOCK:-/run/axf-pipeline.lock}"
waiting="${AXF_PIPELINE_TICK_WAITING:-${lock%.lock}.tick-waiting}"
spool="${AXF_PIPELINE_EXIT_SPOOL:-${lock%.lock}-exits}"
wait_s="${AXF_EXIT_LOCK_WAIT:-20}";      [[ "$wait_s" =~ ^[0-9]+$ ]] || wait_s=20
tries="${AXF_EXIT_LOCK_TRIES:-6}";       [[ "$tries" =~ ^[1-9][0-9]*$ ]] || tries=6
fresh_s="${AXF_EXIT_TICK_FRESH:-180}";   [[ "$fresh_s" =~ ^[0-9]+$ ]] || fresh_s=180
backoff_ms="${AXF_EXIT_BACKOFF_MS:-1000}"; [[ "$backoff_ms" =~ ^[0-9]+$ ]] || backoff_ms=1000
BUSY=222   # flock's exit code for "lock not acquired in time" (-E), apart from anything exit-record returns

build="${1:-}"
step=""
for (( i = 1; i <= $#; i++ )); do [[ "${!i}" == --step ]] && { j=$(( i + 1 )); step="${!j:-}"; }; done
if [[ -z "$build" || "$build" == --* ]]; then echo "pipeline-step-exit: usage: pipeline-step-exit.sh <build> --session <s> --exit <n> --kind <kind> [...]" >&2; exit 0; fi

exit_log="${AXF_PIPELINE_EXIT_LOG:-}"
say() { local line; line="$(date -u +%Y-%m-%dT%H:%M:%SZ) step-exit ${build}${step:+ $step}: $*"; if [[ -n "$exit_log" ]]; then echo "$line" >> "$exit_log" 2>/dev/null || echo "$line"; else echo "$line"; fi; }
ms_sleep() { local ms="$1"; (( ms > 0 )) && sleep "$(printf '%d.%03d' $(( ms / 1000 )) $(( ms % 1000 )))"; return 0; }

tick_waiting() {   # the main tick is in line for the lock: its marker exists and is fresh
  [[ -e "$waiting" ]] || return 1
  local m now; m="$(stat -c %Y "$waiting" 2>/dev/null)" || return 1; now="$(date +%s)"
  (( now - m < fresh_s ))
}

spool_write() {   # the exit, for the tick to ingest: <spool>/<build>-<step>-<ts>.json, written whole then renamed
  local ts name; ts="$(date +%s%3N)"
  name="$(printf '%s-%s-%s' "$build" "${step:-phase}" "$ts" | tr -c 'A-Za-z0-9._-' '-').json"
  mkdir -p "$spool" 2>/dev/null
  node -e '
    const fs = require("fs"), path = require("path");
    const [dir, name, why, ...args] = process.argv.slice(1);
    const rec = { build: args[0], args, why, at: new Date().toISOString() };
    for (let i = 1; i < args.length; i++) if (args[i].startsWith("--")) { const v = args[i + 1]; rec[args[i].slice(2)] = v === undefined || v.startsWith("--") ? true : v; }
    if (rec.exit !== undefined && /^-?\d+$/.test(String(rec.exit))) rec.exit = Number(rec.exit);
    const tmp = path.join(dir, `.${name}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(rec) + "\n");
    fs.renameSync(tmp, path.join(dir, name));
  ' "$spool" "$name" "$1" "${@:2}" && { say "spooled for the tick: $spool/$name ($1)"; return 0; }
  say "could not write the spool file $spool/$name ($1); the tick reads the session-end event instead"; return 1
}

recorded=""
if ! command -v flock >/dev/null; then   # no flock here (a dev machine): nothing else holds the lock either
  if AXF_PIPELINE_LOCKED=1 node "$PIPE_JS" exit-record "$@"; then recorded=1; say "recorded (no flock on this host)"; else say "exit-record failed (exit $?)"; fi
else
  mkdir -p "$(dirname "$lock")" 2>/dev/null
  why="lock busy"
  for (( n = 1; n <= tries; n++ )); do
    if tick_waiting; then ms_sleep $(( 1000 + RANDOM % 2001 )); fi   # 1-3 s: the main tick goes first
    # -o: exit-record and anything it starts never inherit the lock; AXF_PIPELINE_LOCKED: it is already inside the lock
    AXF_PIPELINE_LOCKED=1 flock -o -w "$wait_s" -E "$BUSY" "$lock" node "$PIPE_JS" exit-record "$@"; st=$?
    if (( st == 0 )); then recorded=1; say "recorded (try $n)"; break; fi
    if (( st != BUSY )); then why="exit-record failed (exit $st)"; say "$why on try $n"; break; fi
    say "lock busy after ${wait_s}s (try $n of $tries)"
    (( n < tries )) && ms_sleep $(( n * backoff_ms / 2 + RANDOM % (n * backoff_ms + 1) ))   # n × unit ± half, jittered
  done
fi
[[ -n "$recorded" ]] || spool_write "${why:-exit-record failed}" "$@" || true

# the slow part, outside the lock and detached: its result changes nothing here
post_log="${AXF_STEP_LOG:-}"
if [[ -z "$post_log" ]] || ! { : >> "$post_log"; } 2>/dev/null; then post_log="${exit_log:-/dev/null}"; fi
detach=(nohup); command -v setsid >/dev/null && detach=(setsid nohup)
"${detach[@]}" node "$PIPE_JS" exit-post "$@" >> "$post_log" 2>&1 < /dev/null &
exit 0
