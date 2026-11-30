#!/usr/bin/env bash
# run.sh: start the Pipeline Autofixer's headless session (autofix@1, Pipeline 2.0).
#
# Brett, Nov 28 2026: "a headless session on the VPS that does everything needed to fix the pipeline with zero human
# intervention". This is the launcher; watchdog.mjs next to it restarts whatever dies.
#
#   bash deploy/pipeline-autofixer/run.sh [--resume] [--reason "<why>"] [--follow-only] [--json]
#
# What one launch does, in order:
#   1. Refuses a second instance (exit 3): another run.sh holds the launch lock, or a tmux session of this launcher is
#      alive (axf-pipeline-autofixer-run, or that name with the launcher's --<agent> / -HHMMSS suffix). A run that
#      already passed is not started again either (exit 3).
#   2. `autofixer.mjs run start`: the current run, or a new one once the last one ended. A run the watchdog put in
#      `restarting` keeps its id and its history.
#   3. Writes the launch brief: the task memory (`autofixer.mjs task get`) first whenever it holds anything, so a
#      restarted session carries on instead of starting over, then the standing brief
#      (the plugin's brief.md), then the watchdog's nudge line.
#   4. Starts the session through deploy/claude-headless.sh --no-slot (tmux, stream-json output), outside the build
#      slots (Brett, Nov 29 2026: "The auto fixer shouldn't even be using a slot. It runs right off the VPS"): it takes
#      no agent slot, never waits in the queue, is not asked at the VPS hard build limit and stays out of the builds'
#      CPU/memory slice, so it starts with every slot full: the jam it exists to fix. Its allowance is its own and
#      fixed: one session (this script's lock and the session check above), kept honest by the watchdog's restart cap
#      and the run's cost meter. The slot views and the build limit never count, adopt or close it (its tmux session
#      carries @axf_slots=off).
#   5. Starts `transcript.mjs follow` beside it on the session's raw stream-json log, so the live terminal pane and the
#      run's cost follow the session. A follower already following this run is left alone.
#   6. Records the launch in <home>/launch.json for the watchdog.
#
# --resume       the watchdog's relaunch: the brief says the session was restarted (and --reason why).
# --follow-only  (re)start the transcript follower for the current run and nothing else.
#
# Session name. The launch is named pipeline-autofixer-run, not pipeline-autofixer: that is the id of the orchestrator
# build that made this, and the dispatch gate (framework/cli/dispatch-gate.mjs) refuses any launch named after a build
# without the dispatcher's token. The tmux session is therefore axf-pipeline-autofixer-run (plus the launcher's agent
# suffix); the build's own step sessions (axf-pipeline-autofixer--sN…) never match it.
#
# Environment (all optional):
#   AXF_AUTOFIX_REPO        the checkout the session runs in (default: the one this script is in; /opt/axf on the VPS)
#   AXF_AUTOFIX_HOME        host-local runtime folder: lock, launch.json, launch brief, follower pid and log, watchdog
#                           state (default /var/lib/axf-pipeline-autofixer as root, else ~/.axf/pipeline-autofixer)
#   AXF_AUTOFIX_NAME        launch name (default pipeline-autofixer-run)
#   AXF_AUTOFIX_MODEL       opus | fable (default opus; never Sonnet or Haiku)
#   AXF_AUTOFIX_LAUNCHER    the launcher (default <repo>/deploy/claude-headless.sh)
#   AXF_AUTOFIX_PLUGIN      the plugin folder (default <repo>/apps/console-web/plugins/pipeline-autofixer)
#   AXF_AUTOFIX_ACCOUNT     a saved Claude account (or active) for the launcher's --account; default: its worker routing
#   AXF_AUTOFIX_CLAUDE_ARGS extra claude arguments, space separated
#   (an account limit: the launcher moves the run to another account with the same model, job kind autofixer;
#    account-switch@1, framework/spec/ACCOUNT-SWITCH.md. No account with the model: it waits, its task memory says so)
# Exit codes: 0 started, 1 failed, 2 usage, 3 refused (already running, or the run passed).
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ORIG_ARGS=("$@")
if [[ -z "${HOME:-}" ]]; then HOME="$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f6)"; HOME="${HOME:-/root}"; fi
export HOME
export PATH="$HOME/.local/bin:$PATH"

resume="" reason="" follow_only="" json=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --resume) resume=1; shift ;;
    --reason) reason="${2:-}"; shift 2 ;;
    --follow-only) follow_only=1; shift ;;
    --json) json=1; shift ;;
    -h|--help) sed -n '2,40p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "run.sh: unknown option $1" >&2; exit 2 ;;
  esac
done

# Started by systemd (the service, or the watchdog's timer): move into a scope of our own first, so the tmux server
# this may start and the transcript follower outlive the oneshot unit that started them.
if [[ -n "${INVOCATION_ID:-}" && -z "${AXF_AUTOFIX_SCOPED:-}" ]] && command -v systemd-run >/dev/null; then
  export AXF_AUTOFIX_SCOPED=1
  exec systemd-run --scope --quiet --collect --unit="axf-pipeline-autofixer-launch-$$" -- bash "${BASH_SOURCE[0]}" "${ORIG_ARGS[@]}"
fi

REPO="$(cd "${AXF_AUTOFIX_REPO:-$HERE/../..}" && pwd)" || { echo "run.sh: no checkout at ${AXF_AUTOFIX_REPO:-$HERE/../..}" >&2; exit 1; }
if [[ -n "${AXF_AUTOFIX_HOME:-}" ]]; then RT="$AXF_AUTOFIX_HOME"
elif [[ "$(id -u)" == 0 ]]; then RT=/var/lib/axf-pipeline-autofixer
else RT="$HOME/.axf/pipeline-autofixer"; fi
NAME="${AXF_AUTOFIX_NAME:-pipeline-autofixer-run}"
[[ "$NAME" =~ ^[a-z0-9][a-z0-9-]{0,40}$ ]] || { echo "run.sh: AXF_AUTOFIX_NAME must be a slug" >&2; exit 2; }
MODEL="${AXF_AUTOFIX_MODEL:-opus}"
case "$MODEL" in opus|fable) ;; *) echo "run.sh: AXF_AUTOFIX_MODEL is opus or fable (got '$MODEL')" >&2; exit 2 ;; esac
LAUNCHER="${AXF_AUTOFIX_LAUNCHER:-$REPO/deploy/claude-headless.sh}"
PLUGIN="${AXF_AUTOFIX_PLUGIN:-$REPO/apps/console-web/plugins/pipeline-autofixer}"  # axf-plugin:pipeline-autofixer
# the real path: a node CLI started through a symlinked path does not see itself as the main module and does nothing
PLUGIN="$(cd "$PLUGIN" 2>/dev/null && pwd -P || printf '%s' "$PLUGIN")"
CLI="$PLUGIN/autofixer.mjs"
TRANSCRIPT="$PLUGIN/transcript.mjs"
STANDING="$PLUGIN/brief.md"
LOG=".axf-$NAME.log"               # what the launcher prints, in the checkout (a plain name: the launcher's rule)
RAW="$REPO/.axf-$NAME.jsonl"       # the raw stream-json the launcher tees beside it: what the follower reads
SESSION_RE="^axf-$NAME(--[A-Za-z0-9._-]+|-[0-9]{6})*\$"

mkdir -p "$RT" && chmod 700 "$RT" 2>/dev/null
say() { [[ -z "$json" ]] && printf '%s\n' "$*"; return 0; }
die() { local code="$1"; shift; if [[ -n "$json" ]]; then node -e 'console.log(JSON.stringify({ok:false,code:Number(process.argv[1]),why:process.argv[2]}))' "$code" "$*"; else echo "run.sh: $*" >&2; fi; exit "$code"; }
for f in "$CLI" "$TRANSCRIPT" "$STANDING"; do [[ -f "$f" ]] || die 1 "missing $f"; done
[[ -f "$LAUNCHER" ]] || die 1 "missing launcher $LAUNCHER"
command -v node >/dev/null || die 1 "node is not installed"

# one launch at a time: the lock is held until this script exits
exec 9>"$RT/run.lock"
flock -n 9 || die 3 "another launch is in progress (lock $RT/run.lock)"

af() { (cd "$REPO" && node "$CLI" "$@"); }
jget() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{let v=JSON.parse(s);for(const k of process.argv[1].split("."))v=v?.[k];process.stdout.write(v==null?"":String(v))}catch{}})' "$1"; }
live_session() { tmux ls -F '#{session_name}' 2>/dev/null | grep -E "$SESSION_RE" | head -1; }
pid_alive() { [[ -n "${1:-}" && "$1" =~ ^[0-9]+$ ]] && kill -0 "$1" 2>/dev/null; }

# ---------------------------------------------------------------- the transcript follower
start_follower() {   # $1 = run id; leaves a live follower of the same run alone
  local run="$1" pid="" frun=""
  [[ -f "$RT/transcript.pid" ]] && read -r pid frun < "$RT/transcript.pid"
  if pid_alive "$pid"; then
    [[ "$frun" == "$run" ]] && { say "transcript follower already running (pid $pid, run $run)"; return 0; }
    kill "$pid" 2>/dev/null; sleep 1
  fi
  # only the follower goes to the background (a backgrounded `cd && …` list would keep this script's stdout open)
  (cd "$REPO" || exit 1
   setsid nohup node "$TRANSCRIPT" follow --run "$run" --file "$RAW" --model "$MODEL" >> "$RT/transcript.log" 2>&1 < /dev/null 9>&- &
   echo "$! $run" > "$RT/transcript.pid")
  read -r pid _ < "$RT/transcript.pid"
  say "transcript follower started (pid $pid) on $RAW"
}

status_json="$(af status --json 2>/dev/null)"
run_id="$(jget run.id <<<"$status_json")"; run_state="$(jget run.state <<<"$status_json")"

if [[ -n "$follow_only" ]]; then
  [[ -n "$run_id" ]] || die 1 "no run to follow (start one with run.sh)"
  start_follower "$run_id"; exit 0
fi

# ---------------------------------------------------------------- one instance
ses="$(live_session)"
[[ -n "$ses" ]] && die 3 "already running: tmux session $ses (stop it first, or let the watchdog restart it)"
[[ "$run_state" == passed ]] && die 3 "run $run_id passed: the pipeline works, nothing to start (a new run: autofixer.mjs run start --id <new id>, then run.sh)"

# ---------------------------------------------------------------- the run
out="$(af run start --json 2>&1)" || die 1 "autofixer.mjs run start refused: ${out##*$'\n'}"
run_id="$(jget id <<<"$out")"; [[ -n "$run_id" ]] || run_id="$(af status --json 2>/dev/null | jget run.id)"
[[ -n "$run_id" ]] || die 1 "autofixer.mjs run start gave no run id"

# ---------------------------------------------------------------- the launch brief
brief="$RT/brief.md"
memory="$(af task get 2>/dev/null)"
has_memory="$(af task get --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const t=JSON.parse(s).task||{};const n=(x)=>Array.isArray(x)?x.length:(x?1:0);process.stdout.write(n(t.doing)+n(t.done)+n(t.next)+(t.notes?1:0)>0?"1":"")}catch{}})')"
{
  if [[ -n "$resume" || -n "$has_memory" ]]; then
    printf '# Your task memory (read this first)\n\n'
    if [[ -n "$resume" ]]; then
      printf 'You are a restarted Pipeline Autofixer session, run %s. The watchdog restarted you%s. Your last session is gone; this task memory is what it had done and planned. Carry on from it: do not start over, do not redo what is done.\n\n' "$run_id" "${reason:+ because: $reason}"
    else
      printf 'Run %s already has a task memory. Carry on from it: do not start over.\n\n' "$run_id"
    fi
    printf '```\n%s\n```\n\n' "$memory"
    printf 'Then run `autofixer.mjs task reread` as the standing brief says.\n\n---\n\n'
  fi
  cat "$STANDING"
  printf '\n\n## Watchdog\n'
  printf 'A watchdog checks on you every 2 minutes. With no heartbeat for 10 minutes, or with this session gone, it restarts you with this task memory. When a re-read of the task memory is due it leaves a nudge. Send heartbeats with `node deploy/pipeline-autofixer/watchdog.mjs beat [--cost <usd>]`: it is `autofixer.mjs run heartbeat` and also prints the nudge. When it prints `NUDGE`, run `autofixer.mjs task reread` at once, before anything else.\n'
} > "$brief.tmp" && mv -f "$brief.tmp" "$brief"

# ---------------------------------------------------------------- the session
model_id="$(cd "$REPO" && node -e 'import("./framework/core/model-policy.mjs").then(m=>process.stdout.write(m.MODEL_IDS[process.argv[1]]||""))' "$MODEL" 2>/dev/null)"
[[ "$model_id" =~ ^claude-[a-z0-9-]+$ ]] || die 1 "no Claude model id for '$MODEL' (framework/core/model-policy.mjs)"
claude_args=(--model "$model_id" --permission-mode acceptEdits --allowedTools Bash Edit Write MultiEdit Read Grep Glob)
# shellcheck disable=SC2206  # extra args are space separated on purpose
[[ -n "${AXF_AUTOFIX_CLAUDE_ARGS:-}" ]] && claude_args+=(${AXF_AUTOFIX_CLAUDE_ARGS})

# outside the build slots (--no-slot): no agent slot, no queue, no hard-limit gate, so a jammed pipeline cannot keep it out.
# a clean launch: not a build step (AXF_SURFACE is set, not only unset: tmux starts the inner run in its server's
# environment, which may carry another launch's AXF_SURFACE=pipeline; the launcher passes non-empty values with -e), not a dispatcher launch, not a hand build; the model is decided here (Opus/Fable)
launch_out="$(cd "$REPO" && env -u AXF_BUILD_ID -u AXF_BUILD_STEP -u AXF_STEP_ID -u AXF_DISPATCH_TOKEN -u AXF_AGENT_BOOKED -u TMUX \
  AXF_SURFACE=autofixer AXF_MODEL="$MODEL" AXF_MODEL_TRIAGED=1 AXF_HAND_BUILDS=off AXF_WATCH_LIVE=off \
  AXF_AUTOFIX_RUN="$run_id" AXF_AUTOFIX_MODEL="$MODEL" AXF_JOB_KIND=autofixer AXF_SWITCH_BY=autofixer \
  bash "$LAUNCHER" --no-slot --name "$NAME" ${AXF_AUTOFIX_ACCOUNT:+--account "$AXF_AUTOFIX_ACCOUNT"} --brief "$brief" --log "$LOG" -- "${claude_args[@]}" 2>&1 9>&-)"; st=$?   # 9>&-: what it leaves running must not hold the launch lock
printf '%s %s\n' "$(date -u +%FT%TZ)" "$(tr '\n' ' ' <<<"$launch_out" | cut -c1-600)" >> "$RT/launch.log"
session="$(sed -nE 's/.*started (axf-[^ ]+) in.*/\1/p' <<<"$launch_out" | tail -1)"
if (( st != 0 )) || [[ -z "$session" ]]; then
  die 1 "the launcher did not start it (exit $st): $(grep -v '^$' <<<"$launch_out" | tail -1)"
fi

start_follower "$run_id"

AT="$(date -u +%FT%TZ)" RUN="$run_id" SES="$session" RES="$resume" WHY="$reason" MODEL_ID="$model_id" RAWF="$RAW" \
  node -e 'const e=process.env;const doc={$axf:"autofix-launch@1",at:e.AT,run:e.RUN,session:e.SES,slot:"none",resume:!!e.RES,reason:e.WHY,model:e.MODEL_ID,raw:e.RAWF};
  require("fs").writeFileSync(process.argv[1]+".tmp",JSON.stringify(doc,null,1)+"\n");require("fs").renameSync(process.argv[1]+".tmp",process.argv[1]);
  if(process.argv[2])console.log(JSON.stringify({ok:true,...doc}))' "$RT/launch.json" "$json"   # axf-data: not data (host-local launch record for the watchdog)
say "started $session for run $run_id ($MODEL) in $REPO (outside the build slots)"
exit 0
