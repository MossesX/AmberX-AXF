#!/usr/bin/env bash
# claude-headless.sh — start a headless Claude Code session the console's Terminal can watch.
#
#   bash deploy/claude-headless.sh --name <slug> --brief <file> [--log <file>] [--agent <name>] [--account <name>] -- <claude args…>
#
# Runs `claude -p <args> --output-format stream-json --verbose < <brief file>` (the prompt on stdin, never argv: E2BIG over
# 128 KB) inside a detached tmux session named `axf-<slug>` in the current folder. The console's Terminal lists `axf-*`
# tmux sessions and opens each one in a tab. The stream is printed as readable lines (deploy/claude-stream.mjs) and kept:
# <log> = what you see, <log minus .log>.jsonl = the raw stream. The tmux session is tagged (@axf_kind, @axf_agent,
# @axf_model, @axf_cwd, @axf_meter, @axf_chain) and session-start / session-end lines go to $AXF_HEADLESS_DIR/events.jsonl
# (default /var/tmp/axf-headless), where the stream printer also keeps <session>.meter.json and <session>.chain.json.
#
# Login: the inner run snapshots a Claude login into a private copy (deploy/claude-login.mjs) and runs claude with
# CLAUDE_CONFIG_DIR pointed at it; a token refresh is saved back (deploy/claude-token-save.mjs). With no --account the
# least busy worker account is claimed (deploy/claude-workers.mjs claim) and released at the end. AXF_OWN_LOGIN=off runs
# on the shared login, AXF_WORKERS=off skips the routing.
# GitHub: every session gets a GitHub App installation token of its own from the broker (framework/cli/github-token.mjs)
# as GH_TOKEN / GITHUB_TOKEN and a git credential helper that asks the broker; secrets reach the tmux session through a
# 0600 file the inner run reads and deletes. AXF_GITHUB_KEY=off skips it.
# axHub: with AXHUB_TOKEN at hand (env, else the console's env file) Claude gets an `axhub` MCP server whose requests
# carry X-Axhub-Session: $AXF_SESSION.
# Watch live: framework/cli/watch-live.mjs runs beside the session (AXF_WATCH_LIVE=off turns it off).
# Rules: the launcher holds no rules of its own. It asks the one door of the rules store (rules-store@1, served through
# axHub; framework/core/framework-rules.mjs rulesThroughDoor) for the pipeline's slice, says in the log which version
# this run is under, and hands the session AXF_RULES_VERSION / AXF_RULES_SOURCE (store, or defaults = the framework's
# shipped defaults, in force when axHub or the database cannot be reached). It never reads the table and holds no
# database password. AXF_RULES=off skips it; AXF_RULES_URL names another door.
# Rules in the brief (deploy/rules-brief.mjs, until Build Studio moves to the new console): the old console still writes
# its own rules table into every brief. Just before the run starts, that part is taken out and the list the Rules plugin's
# store holds now is put in, for what the step touches, with its version (one list, never two). Every start comes
# through here: a step, a retry, a fix run, a CI fix and a conflict fix are all pipeline-v1 launcher.start_step → this
# script with --brief. A brief with no rules part gets one when it is a pipeline run (pv1-…); other sessions are left
# alone. The store cannot be reached: the run waits and Brett is told (AXF_RULES_WAIT_S caps it, then exit 75). The
# swap itself fails: the run does not start (exit 70). The run's session-end line carries `rules` (the version) and
# the log says it. AXF_RULES_BRIEF=off switches it off, =always puts the list in any brief.
# When it finishes and nobody is attached, the tmux session ends after 2 minutes (logs kept); an attached client keeps it
# open until Enter (up to a day). Without tmux it falls back to `nohup … &`.
# Prints one line: "started <tmux session> in <folder>" (or "started pid …").
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# a launch from a stripped environment (a systemd unit) may come without HOME
if [[ -z "${HOME:-}" ]]; then HOME="$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f6)"; HOME="${HOME:-/root}"; fi
export HOME
export PATH="$HOME/.local/bin:$PATH"   # cron shells don't load the profile; Claude Code installs here

name="" brief="" log=".axf-headless.log" inner="" envfile="" mcp="" agent="${AXF_AGENT_NAME:-${AXF_AGENT:-}}" account="${AXF_CLAUDE_ACCOUNT:-}" login_line=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --name) name="$2"; shift 2 ;;
    --brief) brief="$2"; shift 2 ;;
    --log) log="$2"; shift 2 ;;
    --inner) inner=1; shift ;;
    --envfile) envfile="$2"; shift 2 ;;
    --agent) agent="$2"; shift 2 ;;
    --account) account="$2"; shift 2 ;;
    --) shift; break ;;
    *) echo "claude-headless: unknown option $1" >&2; exit 2 ;;
  esac
done
[[ -n "$brief" && -f "$brief" ]] || { echo "claude-headless: --brief <file> is required" >&2; exit 2; }
[[ "$log" =~ ^[A-Za-z0-9._-]{1,200}$ ]] || { echo "claude-headless: --log is a plain file name" >&2; exit 2; }
[[ -z "$account" || "$account" =~ ^[a-z0-9][a-z0-9-]{0,31}$ ]] || { echo "claude-headless: --account is a saved account name (or active / live)" >&2; exit 2; }
raw="${log%.log}.jsonl"
HDIR="${AXF_HEADLESS_DIR:-/var/tmp/axf-headless}"
model="${AXF_MODEL:-}"
if [[ -z "$model" ]]; then prev=""; for a in "$@"; do [[ "$prev" == --model ]] && model="$a"; [[ "$a" == --model=* ]] && model="${a#--model=}"; prev="$a"; done; fi
agent="${agent:-$name}"
hdir_ready() { mkdir -p "$HDIR" 2>/dev/null && { [[ -O "$HDIR" ]] && chmod 1777 "$HDIR" 2>/dev/null; true; } && [[ -w "$HDIR" ]]; }
event() {   # $1 = session-start | session-login | session-end, $2 = tmux session, $3 = exit, $4 = exit kind; one JSON line, never fails the run
  hdir_ready || return 0
  command -v node >/dev/null || return 0
  EV="$1" SES="$2" EXITC="${3:-}" KIND="${4:-}" AGENT="$agent" MODEL="$model" NAME="$name" LOGF="$(pwd)/$log" ACCT="${login_account:-}" ACCT_EMAIL="${login_email:-}" node -e '
    const e = process.env; const fs = require("fs"); const path = require("path");
    let cost = 0; try { cost = Number(JSON.parse(fs.readFileSync(path.join(e.HDIR, `${e.SES}.meter.json`), "utf8")).costUsd) || 0; } catch {}
    const line = { event: e.EV, session: e.SES, name: e.NAME, agent: e.AGENT, model: e.MODEL, cwd: process.cwd(), log: e.LOGF,
      surface: e.AXF_SURFACE || "", at: new Date().toISOString(), ...(e.EXITC !== "" ? { exit: Number(e.EXITC) } : {}),
      ...(e.KIND ? { kind: e.KIND } : {}), ...(e.ACCT ? { account: e.ACCT, email: e.ACCT_EMAIL } : {}),
      ...(e.EV === "session-end" && cost ? { costUsd: cost } : {}),
      ...(e.AXF_RULES_BRIEF_VERSION ? { rules: e.AXF_RULES_BRIEF_VERSION, rulesSource: e.AXF_RULES_BRIEF_SOURCE || "" } : {}) };
    fs.appendFileSync(path.join(e.HDIR, "events.jsonl"), JSON.stringify(line) + "\n");' 2>/dev/null || true
}
export HDIR

WATCH_LIVE="$HERE/../framework/cli/watch-live.mjs"
WATCH_NOTE='Watch live: Brett can watch the screen you are changing hot-render in the console. Whenever you start work on a screen or element, run `node framework/cli/axf.mjs focus <app> [route] [css-selector] --note "<what you are changing>"`.'
start_watch_live() {   # $1 = session name; prints the watcher pid (empty when off or unavailable)
  [[ "${AXF_WATCH_LIVE:-on}" == off ]] && return 0
  command -v node >/dev/null && [[ -f "$WATCH_LIVE" ]] || return 0
  node "$WATCH_LIVE" watch --session "$1" --worktree "$(pwd)" --parent "$$" > .axf-watch-live.log 2>&1 &
  echo $!
}

BROKER="${AXF_GITHUB_BROKER:-$HERE/../framework/cli/github-token.mjs}"
KEY_RE='^ghs_[A-Za-z0-9_]{8,}$'
github_key_on() { [[ "${AXF_GITHUB_KEY:-on}" != off ]]; }
github_key_lines() {   # prints the `export …` lines of the session's key and git auth (a secrets file sources them)
  github_key_on || return 0
  local t="" i n=0 k v count="${GIT_CONFIG_COUNT:-0}" helper
  if command -v node >/dev/null && [[ -f "$BROKER" ]]; then
    t="$(timeout 60 node "$BROKER" installation --force 2>/dev/null | tail -1)"
    [[ "$t" =~ $KEY_RE ]] || t="$(timeout 60 node "$BROKER" installation 2>/dev/null | tail -1)"
  fi
  # no key (the GitHub App is not set up): the git auth the launch came with stays as it was
  [[ "$t" =~ $KEY_RE ]] || { printf 'export AXF_GITHUB_KEY_ENV=\n'; return 0; }
  printf 'export GH_TOKEN=%q GITHUB_TOKEN=%q AXF_GITHUB_KEY_ENV=GH_TOKEN AXF_GITHUB_BROKER=%q\n' "$t" "$t" "$BROKER"
  # git: the forwarded config without its github.com Authorization header, then a credential helper that asks the broker
  [[ "$count" =~ ^[0-9]+$ ]] || count=0
  for (( i = 0; i < count; i++ )); do
    k="GIT_CONFIG_KEY_$i" v="GIT_CONFIG_VALUE_$i"
    [[ "${!k:-}" =~ ^http\..*github\.com.*\.extraheader$ ]] && continue
    printf 'export GIT_CONFIG_KEY_%s=%q GIT_CONFIG_VALUE_%s=%q\n' "$n" "${!k:-}" "$n" "${!v:-}"; n=$((n + 1))
  done
  for (( i = n; i < count; i++ )); do printf 'unset GIT_CONFIG_KEY_%s GIT_CONFIG_VALUE_%s\n' "$i" "$i"; done
  helper="!f() { [ \"\$1\" = get ] || exit 0; cat >/dev/null; t=\$(timeout 40 node '$BROKER' installation 2>/dev/null | tail -1); case \"\$t\" in ghs_*) echo username=x-access-token; echo \"password=\$t\";; esac; }; f"
  printf 'export GIT_CONFIG_KEY_%s=%q GIT_CONFIG_VALUE_%s=%q\n' "$n" 'credential.https://github.com.helper' "$n" ''
  printf 'export GIT_CONFIG_KEY_%s=%q GIT_CONFIG_VALUE_%s=%q\n' "$((n + 1))" 'credential.https://github.com.helper' "$((n + 1))" "$helper"
  printf 'export GIT_CONFIG_COUNT=%s\n' "$((n + 2))"
  return 0
}
github_key_drop() { github_key_on && unset GH_TOKEN GITHUB_TOKEN GITHUB_TOKEN_PAT GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN; return 0; }

RULES_JS="$HERE/../framework/core/framework-rules.mjs"
rules_line=""
launch_rules() {   # the pipeline's slice through the door: sets rules_line, exports AXF_RULES_VERSION / AXF_RULES_SOURCE; never stops the run
  [[ "${AXF_RULES:-on}" == off ]] && return 0
  command -v node >/dev/null && [[ -f "$RULES_JS" ]] || return 0
  local out ver src n why
  out="$(RULES_JS="$RULES_JS" timeout 12 node --input-type=module -e '
    const { pathToFileURL } = await import("node:url"); const { resolve } = await import("node:path");
    const m = await import(pathToFileURL(resolve(process.env.RULES_JS)).href);
    const s = await m.rulesThroughDoor({ owner: "pipeline" }, { timeoutMs: 6000 });
    const clean = (t) => String(t || "").replace(/[^\x20-\x7e]/g, " ").replace(/\t/g, " ").slice(0, 160);
    console.log([clean(s.version), s.source === "store" ? "store" : "defaults", s.rules.length, clean(s.reason)].join("\t"));' 2>/dev/null | tail -1)" || out=""
  IFS=$'\t' read -r ver src n why <<<"$out"
  [[ "$ver" =~ ^[A-Za-z0-9._-]{1,80}$ && "$src" =~ ^(store|defaults)$ && "$n" =~ ^[0-9]+$ ]] || return 0
  export AXF_RULES_VERSION="$ver" AXF_RULES_SOURCE="$src"
  if [[ "$src" == store ]]; then rules_line="# rules: the pipeline's $n rules and gates from the rules store, version $ver"
  else rules_line="# rules: the framework's shipped defaults are in force ($n for the pipeline, version $ver)${why:+: $why}"; fi
  return 0
}

RULES_BRIEF_JS="$HERE/rules-brief.mjs"
brief_in="" rules_brief_lines=""
swap_rules() {   # the brief with the Rules plugin's list in it → $brief_in (a private copy; the pipeline's file is not written). Returns 75 = gave up waiting, 70 = the swap failed
  brief_in="$brief"
  [[ "${AXF_RULES_BRIEF:-on}" == off ]] && return 0
  [[ -f "$RULES_BRIEF_JS" ]] || return 0
  command -v node >/dev/null || { grep -q '^Rules every build follows (' "$brief" || return 0; rules_brief_lines="# rules: node is missing, so the rules in the brief cannot be checked against the Rules plugin"; return 70; }
  local tmp out rc
  tmp="$(mktemp "${TMPDIR:-/tmp}/axf-brief-rules.XXXXXX")"
  # what it says while it waits goes to the screen and the log; its last lines are the result
  out="$(node "$RULES_BRIEF_JS" swap --brief "$brief" --out "$tmp" --name "$name" 2> >(tee -a "$log" >&2))"; rc=$?
  rules_brief_lines="$(grep -E '^# rules: ' <<<"$out")"
  if (( rc == 75 )); then rm -f "$tmp"; return 75; fi
  if (( rc != 0 )) || [[ ! -s "$tmp" ]]; then rm -f "$tmp"; rules_brief_lines="${rules_brief_lines:+$rules_brief_lines$'\n'}# rules: the swap of the brief's rules failed (exit $rc)"; return 70; fi
  brief_in="$tmp"
  if [[ "$out" =~ version\ ([A-Za-z0-9._-]{1,80}) ]]; then
    export AXF_RULES_BRIEF_VERSION="${BASH_REMATCH[1]}"
    if [[ "$out" == *"from the Rules plugin, version"* ]]; then export AXF_RULES_BRIEF_SOURCE=store; else export AXF_RULES_BRIEF_SOURCE=defaults; fi
  fi
  return 0
}

LOGIN_JS="$HERE/claude-login.mjs"
TOKEN_JS="$HERE/claude-token-save.mjs"
login_session="" login_dir="" login_account="" login_email="" login_source="" login_token="" login_kind="" login_config=""
own_login() {   # $1 = account (active | live | <saved name>): snapshot it for this run; never stops the run
  [[ "${AXF_OWN_LOGIN:-on}" == off ]] && return 0
  command -v node >/dev/null && [[ -f "$LOGIN_JS" ]] || { printf 'claude-login: not available; this run uses the shared login\n' >&2; return 0; }
  local out sh
  out="$(node "$LOGIN_JS" snapshot --dir "$(pwd)" --session "$login_session" --account "${1:-active}" --sh 2>&1)"
  sh="$(grep -E "^login_dir='[^']+' login_account='[a-z0-9-]+' login_email='[^']*' login_source=(saved|live) login_token=[01]( login_kind=(api|subscription))?( login_config='[^']+')?\$" <<<"$out" | tail -1)"
  if [[ -z "$sh" ]]; then printf '\033[33mclaude-login: %s · this run uses the shared login\033[0m\n' "${out##*$'\n'}" >&2; return 0; fi
  eval "$sh"
  [[ -d "$login_dir" && -O "$login_dir" ]] || return 0
  [[ -n "$login_config" && -d "$login_config" && -O "$login_config" ]] || login_config="$login_dir"
  export CLAUDE_CONFIG_DIR="$login_config"
  # shellcheck disable=SC1091
  source "$login_dir/token.env"   # the account's saved token, else `unset CLAUDE_CODE_OAUTH_TOKEN`: the copy wins
  [[ -f "$TOKEN_JS" ]] && { nohup node "$TOKEN_JS" watch --copy "$login_dir" ${inner:+--parent "$$"} >/dev/null 2>&1 & disown; }
  local how='own copy'; [[ "$login_config" != "$login_dir" ]] && how='shared account login'
  login_line="# login ${login_account}${login_email:+ (${login_email})} · ${how} (${login_source})${login_kind:+$([[ "$login_kind" == api ]] && echo ' · API key, billed per token')}"
  tmux set-option -t "=$(tmux display-message -p '#S' 2>/dev/null)" @axf_login "${login_account}${login_email:+ (${login_email})}" >/dev/null 2>&1 || true
  event session-login "$login_session"
  [[ -f "$HERE/claude-login-notify.mjs" ]] && { nohup node "$HERE/claude-login-notify.mjs" verify --dir "$(pwd)" --session "$login_session" --build "${name:-$login_session}" >/dev/null 2>&1 & disown; }
  return 0
}
release_login() {
  [[ -n "$login_dir" && -f "$LOGIN_JS" ]] && node "$LOGIN_JS" release --dir "$(pwd)" --session "$login_session" >/dev/null 2>&1
  [[ -n "$login_dir" && ( "${CLAUDE_CONFIG_DIR:-}" == "$login_dir" || "${CLAUDE_CONFIG_DIR:-}" == "$login_config" ) ]] && unset CLAUDE_CONFIG_DIR
  login_dir="" login_config="" login_line=""; return 0
}
WORKERS_JS="$HERE/claude-workers.mjs"
on_worker=""
claim_worker() {   # with no --account: the least busy worker account (deploy/claude-workers.mjs claim); '' = the console's account
  [[ "${AXF_WORKERS:-on}" != off && "${AXF_OWN_LOGIN:-on}" != off ]] && command -v node >/dev/null && [[ -f "$WORKERS_JS" ]] || return 0
  local line state acc
  line="$(node "$WORKERS_JS" claim --session "$login_session" --name "$name" --brief "$brief" ${model:+--model "$model"} 2>/dev/null \
    | grep -E '^(run [a-z0-9][a-z0-9-]{0,31} (subscription|api)|queue [a-z0-9][a-z0-9-]{0,31} [0-9]+|none .*)$' | head -1)"
  read -r state acc _ <<<"$line"
  [[ "$state" == run ]] && { account="$acc"; on_worker=1; }
  return 0
}
release_worker() { [[ -n "$on_worker" && -n "$login_session" && -f "$WORKERS_JS" ]] && command -v node >/dev/null && node "$WORKERS_JS" release --session "$login_session" >/dev/null 2>&1; return 0; }

if [[ -n "$inner" ]]; then   # inside tmux: run, show, keep the result on screen
  export AXF_SESSION_CHECKIN="${AXF_SESSION_CHECKIN:-launcher}"   # the launcher started it: the session-checkin hook lets it write
  github_key_drop   # the session's GitHub key is the one in the secrets file, or none
  if [[ -n "$envfile" && -f "$envfile" && -O "$envfile" ]]; then
    # shellcheck disable=SC1090
    source "$envfile"
    rm -f "$envfile"
  fi
  if [[ -n "${AXHUB_TOKEN:-}" && -n "${AXF_SESSION:-}" ]]; then
    mcp="$(mktemp "${TMPDIR:-/tmp}/axf-mcp-XXXXXX.json")"
    hub="${AXHUB_URL:-https://axhub.amberxai.com}"; hub="${hub%/}"; hub="${hub%/mcp}"
    printf '{"mcpServers":{"axhub":{"type":"http","url":"%s/mcp","headers":{"Authorization":"Bearer ${AXHUB_TOKEN}","X-Axhub-Session":"${AXF_SESSION}"}}}}\n' "$hub" > "$mcp"
    set -- --mcp-config "$mcp" "$@"
  fi
  ses="$(tmux display-message -p '#S' 2>/dev/null || echo "axf-${name:-run}")"
  printf '\033[2m# headless Claude Code · %s · %s%s\033[0m\n\n' "$(pwd)" "$(date '+%Y-%m-%d %H:%M')" "${agent:+ · agent $agent}"
  # Activity banner hooks: add whatever event is missing from this user's ~/.claude/settings.json. Never blocks the run.
  act="$HERE/../apps/console-web/plugins/activity/activity.mjs"  # axf-plugin:activity
  command -v node >/dev/null && [[ -f "${act:-}" ]] && node "$act" hooks ensure >/dev/null 2>&1 || true  # axf-plugin:activity
  login_session="$ses"
  # The rules this run reads, before a login or a worker is taken: a run that has to wait for them holds nothing.
  swap_rules; rules_rc=$?
  [[ -n "$rules_brief_lines" ]] && printf '\033[2m%s\033[0m\n' "$rules_brief_lines"
  if (( rules_rc != 0 )); then
    printf '%s\n' "$rules_brief_lines" >> "$log"
    printf '\n\033[1m── not started (exit %s): this run has no rules to read · log: %s/%s ──\033[0m\n' "$rules_rc" "$(pwd)" "$log"
    event session-end "$ses" "$rules_rc" crash
    [[ -n "${mcp:-}" ]] && rm -f "$mcp"
    sleep "${AXF_CLOSE_AFTER:-120}"
    exit "$rules_rc"
  fi
  # One build account (claude-workers build-account): every headless run uses it, an explicit --account included;
  # every other account is off for these runs. Read once here, so a change takes effect for the next run.
  build_pick="" pick_line=""
  if [[ "${AXF_WORKERS:-on}" != off && "${AXF_OWN_LOGIN:-on}" != off && -f "$WORKERS_JS" ]] && command -v node >/dev/null; then
    build_pick="$(node "$WORKERS_JS" build-account 2>/dev/null | grep -E '^[a-z0-9][a-z0-9-]{0,31}$' | grep -vx off | head -1)" || build_pick=""
  fi
  if [[ -n "$build_pick" && "$account" != active && "$account" != live ]]; then
    [[ -n "$account" && "$account" != "$build_pick" ]] && pick_line="# $account is off for builds: this run uses the one build account, $build_pick"
    account="$build_pick"
  fi
  [[ -z "$account" ]] && claim_worker
  own_login "${account:-active}"
  [[ -n "$pick_line" ]] && login_line="$pick_line${login_line:+$'\n'$login_line}"   # the log says why it isn't the asked account
  [[ -n "$login_line" ]] && printf '\033[2m%s\033[0m\n' "$login_line"
  key_line=""
  if github_key_on; then
    if [[ -n "${AXF_GITHUB_KEY_ENV:-}" && "${GH_TOKEN:-}" =~ $KEY_RE ]]; then key_line="# github: this session has its own key (GitHub App installation token) in \$$AXF_GITHUB_KEY_ENV"; printf '\033[2m%s\033[0m\n' "$key_line"
    else
      unset GH_TOKEN GITHUB_TOKEN; export AXF_GITHUB_KEY_ENV=""
      key_line="# warning: no GitHub key of its own: the GitHub App broker gave no installation token (node framework/cli/github-token.mjs status); git runs on the host's auth"; printf '\033[33m%s\033[0m\n' "$key_line"
    fi
  fi
  launch_rules
  [[ -n "$rules_line" ]] && printf '\033[2m%s\033[0m\n' "$rules_line"
  wl="$(start_watch_live "$ses")"
  prompt="$(cat "$brief_in")"
  [[ "$brief_in" != "$brief" ]] && rm -f "$brief_in"
  [[ -n "$wl" ]] && prompt="$prompt"$'\n\n'"$WATCH_NOTE"
  # The prompt reaches claude on stdin from a file, never as one argv string (an argument over 128 KB is E2BIG).
  prompt_file="$(mktemp "${TMPDIR:-/tmp}/axf-brief.XXXXXX")"
  trap 'rm -f "$prompt_file"' EXIT
  run_pid=""
  on_kill() { trap '' HUP TERM; if [[ -n "$run_pid" ]]; then pkill -"$2" -P "$run_pid" 2>/dev/null; kill -"$2" "$run_pid" 2>/dev/null; fi; exit "$1"; }
  trap 'on_kill 129 HUP' HUP; trap 'on_kill 143 TERM' TERM
  switches=0 sw_cap="" tried_workers=""
  while :; do
    printf '%s' "$prompt" > "$prompt_file"
    if command -v node >/dev/null; then
      meter=()
      hdir_ready && meter=(--meter "$HDIR/$ses.meter.json" --chain "$HDIR/$ses.chain.json" --session "$ses" --name "$name" --agent "$agent" --model "$model")
      ( claude -p "$@" --output-format stream-json --verbose < "$prompt_file" 2>&1 | tee "$raw" | { [[ -n "$login_line" ]] && printf '%s\n' "$login_line"; [[ -n "$key_line" ]] && printf '%s\n' "$key_line"; [[ -n "$rules_brief_lines" ]] && printf '%s\n' "$rules_brief_lines"; node "$HERE/claude-stream.mjs" "${meter[@]}"; } | tee "$log"; exit "${PIPESTATUS[0]}" ) &
    else
      ( claude -p "$@" < "$prompt_file" 2>&1 | tee "$log"; exit "${PIPESTATUS[0]}" ) &
    fi
    run_pid=$!
    wait "$run_pid"; st=$?
    run_pid=""
    # usage left on this account (the run's last rate_limit_event); a dead login marks the account out
    lim_kind=""
    if [[ -f "$WORKERS_JS" && -n "${login_account:-}" ]] && command -v node >/dev/null; then
      [[ -f "$raw" ]] && node "$WORKERS_JS" usage "$login_account" --raw "$raw" >/dev/null 2>&1
      hit="$(node "$WORKERS_JS" hit --log "$log" --exit "$st" 2>/dev/null)"
      # account-switch@1: out of credit or a usage limit (framework/core/claude-limit-detect.mjs reads the run's own lines)
      [[ "${AXF_ACCOUNT_SWITCH:-on}" != off ]] && lim_kind="$(node "$WORKERS_JS" classify --exit "$st" --log "$log" ${raw:+--raw "$raw"} 2>/dev/null | grep -xE 'credits|usage-limit' | head -1)"
      [[ "$hit" == auth && -z "$lim_kind" ]] && node "$WORKERS_JS" limit "$login_account" --kind auth --log "$log" ${raw:+--raw "$raw"} >/dev/null 2>&1
    fi
    [[ -n "$lim_kind" ]] || break
    if [[ -n "$build_pick" ]]; then   # one build account: no other account takes over
      printf '\n\033[1m── %s hit its limit; it is the one build account, so no other account takes over ──\033[0m\n' "$build_pick"; break
    fi
    # Account switch on a limit (framework/spec/ACCOUNT-SWITCH.md): the run moves to the next account that has the SAME
    # model and carries on in this session; "$@" is never touched, so the relaunch has the same --model. No account
    # with the model left: the run stops and waits (exit 75).
    gone="$login_account"
    sw_model="${model:-${AXF_MODEL:-opus}}"
    if [[ -z "$sw_cap" ]]; then   # capped at the number of saved accounts (AXF_ACCOUNT_SWITCHES overrides; 0 = off)
      sw_cap="${AXF_ACCOUNT_SWITCHES:-$(node "$WORKERS_JS" status --json 2>/dev/null | node -e 'let t="";process.stdin.on("data",(d)=>t+=d).on("end",()=>{try{console.log(JSON.parse(t).accounts.length)}catch{console.log(3)}})' 2>/dev/null)}"
      [[ "$sw_cap" =~ ^[0-9]+$ ]] || sw_cap=3
    fi
    if (( switches >= sw_cap )); then
      printf '\n\033[1m── %s hit its limit; every account was tried (%s switches) ──\033[0m\n' "$gone" "$switches"; break
    fi
    sw_out="$(node "$WORKERS_JS" switch "$ses" --kind "${AXF_JOB_KIND:-headless}" --from "$gone" --model "$sw_model" --why "$lim_kind" --log "$log" ${raw:+--raw "$raw"} \
      ${tried_workers:+--exclude "$tried_workers"} --session "$ses" --by "${AXF_SWITCH_BY:-launcher}" 2>&1)"; sw_st=$?
    sw_to="$(grep -xE '[a-z0-9][a-z0-9-]{0,31}' <<<"$sw_out" | tail -1)"
    if (( sw_st == 0 )) && [[ -n "$sw_to" ]]; then
      printf '\n\033[1m── %s hit its limit (%s): moving to %s on the same model (%s) ──\033[0m\n' "$gone" "$lim_kind" "$sw_to" "$sw_model"
      event session-part "$ses"
      tried_workers="${tried_workers:+$tried_workers,}$gone,$sw_to"
      release_login; own_login "$sw_to"; on_worker=1
      [[ "$prompt" == *"An account limit cut off an earlier run of this brief."* ]] || prompt="$prompt"$'\n\n'"An account limit cut off an earlier run of this brief. Read the worktree first and carry on from there instead of starting over."
      switches=$((switches + 1))
      continue
    fi
    if (( sw_st == 6 )); then
      printf '\n\033[1m── %s hit its limit (%s) and no account has %s left: waiting for an account ──\033[0m\n%s\n' "$gone" "$lim_kind" "$sw_model" "${sw_out#wait }"
      (( st == 0 )) && st=75   # a limit is never a clean finish
      break
    fi
    printf '\033[33m# account switch did not run (exit %s): %s\033[0m\n' "$sw_st" "${sw_out##*$'\n'}"
    break
  done
  [[ -n "${mcp:-}" ]] && rm -f "$mcp"
  release_login
  release_worker
  [[ -n "$wl" ]] && kill "$wl" 2>/dev/null
  printf '\n\033[1m── finished (exit %s) · log: %s/%s ──\033[0m\n' "$st" "$(pwd)" "$log"
  case "$st" in 0) exit_kind=done ;; 130|143) exit_kind=stopped ;; *) exit_kind=crash ;; esac
  event session-end "$ses" "$st" "$exit_kind"
  # Nobody attached: close 2 min after claude exits, logs stay. Someone watching: wait for Enter (up to a day).
  clients="$(tmux list-clients -t "=$ses" 2>/dev/null | wc -l)"
  if (( clients > 0 )); then printf 'Enter closes it (waits up to a day). '; read -r -t 86400 _ || true
  else printf 'Closes by itself in 120s.\n'; sleep "${AXF_CLOSE_AFTER:-120}"; fi
  exit "$st"
fi

slug="$(printf '%s' "${name:-run}" | tr -c 'A-Za-z0-9._-' '-' | sed 's/^-*//; s/-*$//' | cut -c1-48)"
session="axf-${slug:-run}"
# axHub: the run's name, sent as X-Axhub-Session (letters, digits, . _ - only)
export AXF_SESSION="${AXF_SESSION:-${slug:-run}}"
[[ "$AXF_SESSION" =~ ^[A-Za-z0-9][A-Za-z0-9._:-]{0,59}$ ]] || AXF_SESSION="${slug:-run}"
if ! command -v tmux >/dev/null; then
  login_session="$session"; [[ -z "$account" ]] && claim_worker; own_login "${account:-active}"
  github_key_drop; eval "$(github_key_lines)"   # sourced in this shell: nothing shows on a command line
  swap_rules || { printf '%s\n' "$rules_brief_lines" | tee -a "$log" >&2; echo "claude-headless: not started, this run has no rules to read" >&2; exit 70; }
  fb_file="$(mktemp "${TMPDIR:-/tmp}/axf-brief.XXXXXX")"; cat "$brief_in" > "$fb_file"
  [[ "$brief_in" != "$brief" ]] && rm -f "$brief_in"
  nohup bash -c 'claude -p "${@:4}" < "$3" > "$2" 2>&1; st=$?; rm -f "$3"; [ -n "$1" ] && node "'"$LOGIN_JS"'" release --dir "$PWD" --session "'"$login_session"'" >/dev/null 2>&1; exit $st' _ "$login_dir" "$log" "$fb_file" "$@" &
  echo "started pid $! in $(pwd) (tmux missing: the console can't show it)"
  exit 0
fi
tmux has-session -t "=$session" 2>/dev/null && session="$session-$(date +%H%M%S)"
envs=()   # tmux starts the command in its server's environment: pass what the run needs explicitly
for v in PATH HOME AXF_SURFACE AXF_MODEL AXF_AGENT AXF_AGENT_NAME AXF_HEADLESS_DIR AXF_SESSION AXHUB_URL AXF_WATCH_LIVE AXF_CLAUDE_ACCOUNT AXF_OWN_LOGIN AXF_CLAUDE_ACCOUNTS AXF_CLAUDE_HOME AXF_CLAUDE_GLOBAL AXF_CLAUDE_SEEN AXF_WORKERS AXF_CLAUDE_WORKERS AXF_CLOSE_AFTER AXF_GITHUB_KEY AXF_GITHUB_BROKER AXF_GITHUB_APP_DIR AXF_ROOT AXF_RULES AXF_RULES_URL AXF_RULES_BRIEF AXF_RULES_RETRY_S AXF_RULES_WAIT_S AXF_RULES_NOTIFY AXF_RULES_NOTIFY_CMD AXF_PIPELINE_CONSOLE; do
  [[ -n "${!v:-}" ]] && envs+=(-e "$v=${!v}")
done
# Secrets go through a private file, not tmux's command line: git auth and the axHub token (env, else the console's env file)
secret="$(umask 077; mktemp "${TMPDIR:-/tmp}/axf-headless-env-XXXXXX")"
{
  for v in $(compgen -e | grep -E '^GIT_CONFIG_(COUNT|KEY_[0-9]+|VALUE_[0-9]+|PARAMETERS)$'); do printf 'export %s=%q\n' "$v" "${!v}"; done
  tok="${AXHUB_TOKEN:-}"
  if [[ -z "$tok" && -r /opt/axf/.axf-console/env ]]; then tok="$(sed -n 's/^AXHUB_TOKEN=//p' /opt/axf/.axf-console/env | head -1 | tr -d '"'"'"'\r')"; fi
  [[ -n "$tok" ]] && printf 'export AXHUB_TOKEN=%q\n' "$tok"
  github_key_lines
} > "$secret"
tmux new-session -d -s "$session" -x 200 -y 50 -c "$(pwd)" "${envs[@]}" \
  bash "$HERE/claude-headless.sh" --inner --name "$slug" --agent "$agent" ${account:+--account "$account"} --envfile "$secret" --brief "$brief" --log "$log" -- "$@"
tmux set-option -t "$session" history-limit 50000 >/dev/null 2>&1 || true
# Headless tabs: what the console's Terminal shows on the tab (one `tmux ls` reads them all)
for kv in "@axf_kind=headless" "@axf_agent=$agent" "@axf_model=$model" "@axf_cwd=$(pwd)" "@axf_meter=$HDIR/$session.meter.json" "@axf_chain=$HDIR/$session.chain.json"; do
  tmux set-option -t "$session" "${kv%%=*}" "${kv#*=}" >/dev/null 2>&1 || true
done
event session-start "$session"
echo "started $session in $(pwd)"
