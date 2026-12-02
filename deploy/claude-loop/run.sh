#!/usr/bin/env bash
# run.sh — one overnight check-in (deploy/claude-loop; Brett's "overnight check-in", in the repo since Dec 1 2026).
#
#   bash deploy/claude-loop/run.sh [--force] [--dry-run]
#
# Started by claude-loop.timer (every 30 minutes; the interval is a setting, deploy/claude-loop/loop.mjs). One run:
#   1. One at a time: a lock file (flock) for the launch, and a check-in session still alive in tmux means this run
#      does nothing. A session older than the time limit (25 minutes) is ended first: it never piles up.
#   2. Off = nothing runs (the `checkinOn` setting; --force runs once anyway: `loop.mjs run`).
#   3. The prompt is brief.md (this folder) with the memory file appended. The memory file and the log live OUTSIDE
#      the checkout (~/hub/data/amberx-axf/claude-loop/), so a pull, a reset or a new worktree never loses them.
#   4. The session starts headless through deploy/claude-headless.sh (tmux session axf-claude-loop--<agent>, its own
#      login copy, an agent slot at low priority, the console's Terminal can watch it). Never `claude -p` by hand.
# It checks and repairs. It never puts a build in the Queue and never starts one: test.sh holds brief.md and this
# script to that.
#
# Environment (all optional; the settings come from loop.mjs when it is there):
#   AXF_LOOP_REPO      the checkout the session runs in (default /opt/axf, else the one this script is in)
#   AXF_LOOP_DATA      memory.md, loop.log, the lock and the built prompt (default ~/hub/data/amberx-axf/claude-loop)
#   AXF_LOOP_MODEL     opus | fable (default opus; never Sonnet or Haiku)
#   AXF_LOOP_ACCOUNT   a saved Claude account for the launcher's --account (default: its worker routing)
#   AXF_LOOP_TIMEOUT_MIN  minutes a check-in may run before the next run ends it (default 25)
#   AXF_LOOP_LAUNCHER  the launcher (default <repo>/deploy/claude-headless.sh)
#   AXF_TMUX           another tmux binary (tests)
# Exit codes: 0 started, or nothing to do (off, already running, locked); 1 failed; 2 usage.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ -z "${HOME:-}" ]]; then HOME="$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f6)"; HOME="${HOME:-/root}"; fi
export HOME
export PATH="$HOME/.local/bin:$PATH"

force="" dry=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --force) force=1; shift ;;
    --dry-run) dry=1; shift ;;
    -h|--help) sed -n '2,25p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "run.sh: unknown option $1" >&2; exit 2 ;;
  esac
done

if [[ -n "${AXF_LOOP_REPO:-}" ]]; then REPO="$AXF_LOOP_REPO"; elif [[ -d /opt/axf/deploy/claude-loop ]]; then REPO=/opt/axf; else REPO="$(cd "$HERE/../.." && pwd)"; fi
[[ -d "$REPO" ]] || { echo "run.sh: no checkout at $REPO" >&2; exit 1; }
DATA="${AXF_LOOP_DATA:-$HOME/hub/data/amberx-axf/claude-loop}"
NAME=claude-loop
TMUX_BIN="${AXF_TMUX:-tmux}"
LAUNCHER="${AXF_LOOP_LAUNCHER:-$REPO/deploy/claude-headless.sh}"
MEMORY="$DATA/memory.md"
LOG="$DATA/loop.log"
SESSION_RE="^axf-$NAME(--[A-Za-z0-9._-]+|-[0-9]{6})* [0-9]+\$"
mkdir -p "$DATA" && chmod 700 "$DATA" 2>/dev/null
note() { printf '=== %s %s\n' "$(date -u +%FT%TZ)" "$*" >> "$LOG"; }

# settings: on/off, model, account, time limit. Their one true source is loop.mjs (settings-sources@1); the
# environment wins for one run, the defaults hold when loop.mjs is not there.
enabled=on model="${AXF_LOOP_MODEL:-}" account="${AXF_LOOP_ACCOUNT:-}" timeout_min="${AXF_LOOP_TIMEOUT_MIN:-}"
if [[ -f "$HERE/loop.mjs" ]] && command -v node >/dev/null; then
  while IFS='=' read -r k v; do
    case "$k" in
      checkinOn) enabled="$v" ;;
      claudeModel) [[ -z "$model" ]] && model="$v" ;;
      claudeAccount) [[ -z "$account" ]] && account="$v" ;;
      timeLimitMin) [[ -z "$timeout_min" ]] && timeout_min="$v" ;;
    esac
  done < <(AXF_LOOP_DATA="$DATA" node "$HERE/loop.mjs" get --sh 2>/dev/null)
fi
model="${model:-opus}"; timeout_min="${timeout_min:-25}"
case "$model" in opus|fable) ;; *) echo "run.sh: the model is opus or fable (got '$model')" >&2; exit 2 ;; esac
[[ "$timeout_min" =~ ^[0-9]+$ ]] || timeout_min=25
if [[ "$enabled" != on && -z "$force" ]]; then note "off: nothing started (loop.mjs on turns it back on)"; exit 0; fi

# one launch at a time: the lock is held until this script exits
exec 9>"$DATA/lock"
flock -n 9 || { note "another check-in launch holds the lock: nothing started"; exit 0; }

# a check-in still running: leave it, unless it is past its time limit
live="$("$TMUX_BIN" ls -F '#{session_name} #{session_created}' 2>/dev/null | grep -E "$SESSION_RE" | head -1)"
if [[ -n "$live" ]]; then
  ses="${live% *}"; born="${live##* }"; age=$(( ($(date +%s) - born) / 60 ))
  if (( age < timeout_min )); then note "still running ($ses, ${age} min): nothing started"; exit 0; fi
  note "ending $ses: ${age} min, past the ${timeout_min} min limit"
  [[ -z "$dry" ]] && "$TMUX_BIN" kill-session -t "=$ses" 2>/dev/null
fi

[[ -f "$HERE/brief.md" ]] || { echo "run.sh: missing $HERE/brief.md" >&2; exit 1; }
[[ -f "$LAUNCHER" ]] || { echo "run.sh: missing launcher $LAUNCHER" >&2; exit 1; }
[[ -f "$MEMORY" ]] || printf '# Overnight check-in memory\n\n## Now\n(nothing yet)\n\n## Tasks\n\n## Log\n' > "$MEMORY"

# the prompt: the standing brief, then the memory file
PROMPT="$DATA/prompt.md"
{
  sed -e "s|@REPO@|$REPO|g" -e "s|@MEMORY@|$MEMORY|g" "$HERE/brief.md"
  printf '\n---- MEMORY FILE (%s) ----\n' "$MEMORY"
  cat "$MEMORY"
} > "$PROMPT"
chmod 600 "$PROMPT" 2>/dev/null

model_id="$(cd "$REPO" && node -e 'import("./framework/core/model-policy.mjs").then((m)=>process.stdout.write(m.modelId(process.argv[1])))' "$model" 2>/dev/null)"
[[ -n "$model_id" ]] || { echo "run.sh: no model id for $model (framework/core/model-policy.mjs)" >&2; note "failed: no model id for $model"; exit 1; }
args=(--name "$NAME" --brief "$PROMPT" --log ".axf-$NAME.log" --priority low)
[[ -n "$account" ]] && args+=(--account "$account")
args+=(-- --model "$model_id" --allowedTools Bash Read Edit Write Glob Grep)
if [[ -n "$dry" ]]; then printf 'would start: bash %s %s\n' "$LAUNCHER" "${args[*]}"; exit 0; fi

note "start ($model${account:+, $account})"
out="$(cd "$REPO" && env -u CLAUDE_CODE_OAUTH_TOKEN -u ANTHROPIC_API_KEY AXF_SURFACE=claude-loop AXF_MODEL="$model" AXF_ACTOR=claude-loop bash "$LAUNCHER" "${args[@]}" 2>&1 9>&-)"; code=$?
note "launcher exit $code: ${out##*$'\n'}"
[[ $code -eq 0 ]] || { echo "run.sh: the launcher exited $code: ${out##*$'\n'}" >&2; exit 1; }
printf '%s\n' "${out##*$'\n'}"
