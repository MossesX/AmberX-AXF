#!/usr/bin/env bash
# claude-headless.sh — start a headless Claude Code session the console's Terminal can watch (Oct 26 2026, Brett:
# "whenever the console or axHub runs a headless session on the VPS, use the built-in terminal in the console and
# bring the floating window to focus and front").
#
#   bash deploy/claude-headless.sh --name <slug> --brief <file> --log <file> -- <claude args…>
#
# Runs `claude -p <args> --output-format stream-json --verbose < <brief file>` (the prompt on stdin, never argv: E2BIG over 128 KB) inside a detached tmux session named
# `axf-<slug>` in the current folder. The console's Terminal plugin lists `axf-*` tmux sessions on the VPS and opens
# each new one in a VPS tab attached to it, in the terminal window brought to the front. The stream is printed as
# readable lines (deploy/claude-stream.mjs) and kept: <log> = what you see, <log minus .log>.jsonl = the raw stream.
# When it finishes and nobody is attached, the tmux session ends after closeFinishedAfterSec (agent cap settings, default
# 2 min; 120 s without the cap), logs kept. If a client is attached it waits for Enter up to a day.
# Headless tabs (Nov 3 2026, Brett): the console opens a tab for every running session with the agent, the model and a
# live cost. The run tags its tmux session (@axf_agent, @axf_model, @axf_meter, @axf_chain, @axf_cwd, @axf_kind) and
# appends session-start / session-end lines to $AXF_HEADLESS_DIR/events.jsonl (default /var/tmp/axf-headless); session-end
# carries the exit kind (phase-done | crash | stopped) and the phase (AXF_BUILD_PHASE). A dispatcher build (AXF_SURFACE=pipeline)
# then calls pipeline-step-exit.sh (pipeline.mjs exit-record under the lock, exit-post after it), which ends the run and starts the next phase at once (AXF_PIPELINE_EXIT=off skips it). The stream
# printer keeps <session>.meter.json (headless-meter@1: status, cost from usage × framework/schemas/model-pricing.json,
# reconciled to the result's total_cost_usd) and <session>.chain.json (context-chain@1: the files the session takes in,
# with their rules) there, which the Terminal reads. Agent = --agent, else AXF_AGENT, else --name; model = AXF_MODEL,
# else the --model in the claude args.
# Without tmux it falls back to the old `nohup … &` (nothing to attach to; the systems check offers to install tmux).
# Activity banner: before Claude starts, `activity.mjs hooks ensure` adds any Claude Code hook event missing from the
# running user's ~/.claude/settings.json (root or axfbuild alike), so headless sessions report and close their lines.
# Watch live (watch-live@1): next to the session runs framework/cli/watch-live.mjs, which starts a hot-reloading preview
# for every app the session touches, registers it for the console (proxied at /preview/<session>/<app>/) and stops it
# when the session ends; the brief gets a line asking the session to `axf focus` the screen it works on.
# AXF_WATCH_LIVE=off turns it off. Its log: .axf-watch-live.log.
# Prints one line: "started <tmux session> in <folder>" (or "started pid …").
# Step-scoped launches (fill every slot, BUILD-PARALLEL, Nov 13 2026): `--step <id>` starts a session for ONE step of
# the build named by --name (a parallel step, in its own step worktree). The brief is rewritten to carry only that step,
# what its dependsOn steps produced and the files it touches (pipeline.mjs step-brief; AXF_STEP_BRIEF=off keeps the
# given brief); the session is axf-<build>--<step>, books its own agent slot (agent-slots enqueue --step) and the model
# gate checks the step's own pin (model-gate launch --step). Events carry "step".
# Model upgrades (Brett, Nov 3 2026): before anything starts, framework/cli/model-gate.mjs checks the model against the
# orchestrator build the run belongs to (--name, AXF_BUILD_ID or the brief's "Continue build … (<id>)"): a higher model
# than its step, or an upgrade phase Brett hasn't approved, is refused with exit 3 and one line saying why. Every brief
# gets a line saying upgrades need Brett and downgrades are fine.
# One way to start builds (Brett, Nov 9 2026: "It has to be the orchestrator"): framework/cli/dispatch-gate.mjs refuses a
# launch that belongs to a build (an orchestrator build, or a session named build-*) unless it carries the orchestrator
# dispatcher's one-build token (AXF_DISPATCH_TOKEN, from pipeline.mjs tick); the token is spent when the session starts.
#
# Who asked (axHub decision 109, Nov 1 2026): the run exports AXF_SESSION=<slug of --name>. When an axHub token is at
# hand (AXHUB_TOKEN, else the console's env file), Claude gets an `axhub` MCP server whose requests carry
# `X-Axhub-Session: $AXF_SESSION`, so every approval it asks for shows "Headless · <name>". The token stays a
# ${AXHUB_TOKEN} placeholder in the config; Claude Code fills it from the environment.
# Secrets the run needs (GIT_CONFIG_* git auth, AXHUB_TOKEN) reach the tmux session through a 0600 file the inner run
# reads and deletes at once, never on a command line (tmux -e would show them in `ps`).
# Agent cap (agent-slots@1, Brett, Nov 1 2026): before starting, the run asks framework/cli/agent-slots.mjs for a slot
# (max running agents, memory guard; settings hot-reloaded from the console). No slot = it joins the queue (FIFO within
# --priority boss|urgent|high|normal|low, the build's own priority tag, or the priority rules), prints "queued at position N (<id>) …" and a background
# waiter starts it by itself when a slot frees (cancelled from the console = it never starts). Inside tmux the run binds
# its slot, marks it finished when Claude exits (finished sessions don't count) and closes after closeFinishedAfterSec
# (the log stays). Heavy steps go through `agent-slots.mjs heavy -- <cmd>` (the brief says so). AXF_SLOTS=off skips it.
# Every session has a named agent (Brett, Nov 3 2026: "no anonymous sessions"; the job crew are all-rounders): before
# anything starts, the run is booked on AXF_AGENT (refused when that agent can't take it), else on the agent the job
# router picks (framework/cli/agent-job.mjs book: home job first, then least busy; never nobody), as job type
# AXF_AGENT_JOB (default feature-build). The tmux session is axf-<slug>--<agent> (a prefix lookup of axf-<slug> still
# finds it), the log's first line is `# agent <id> · <name>`, and the run's usage, cost and report are booked on the
# agent's card when the sweep closes it. A run the job router launched itself (AXF_AGENT_BOOKED) is not booked twice.
# Without the agent swarm plugin the run starts unbooked with a warning. AXF_AGENT_BOOK=off skips it (tests).
# Own login (build-own-login, Nov 5 2026, Brett: "Yeah, it should be like that already."): the inner run snapshots a
# Claude login into a private per-build config dir (deploy/claude-login.mjs: <folder>/.axf-claude/<session>, 0700,
# git-ignored) and runs claude with CLAUDE_CONFIG_DIR pointed at it, an inherited CLAUDE_CODE_OAUTH_TOKEN dropped unless
# the account has a saved token. Logging the VPS out, switching or adding accounts never touches a running build; a
# token refresh lands in the build's copy, a watcher saves it back to the login's stores at once
# (deploy/claude-token-save.mjs), and the copy is deleted when the session ends. Account: --account <name>
# (or AXF_CLAUDE_ACCOUNT; default the active saved account). It is recorded in the log's `# login …` line, the tmux tag
# @axf_login, a session-login event and a note on the orchestrator build. AXF_OWN_LOGIN=off runs on the shared login.
# Worker accounts (build multi-account-headless-workers, Nov 7 2026, Brett: "The console itself uses one account. The other
# accounts exist only as headless worker sessions"): with no --account, a job claims the least busy worker
# (deploy/claude-workers.mjs claim; since workers-api-routing, Nov 8 2026: every subscription login is a worker, the
# console's account takes jobs too after them, at most 3 run per account and 5 wait for one, and API-key accounts take
# only the jobs a routing rule sends them, under their spend caps). Every account full = the run waits in that account's
# queue; none can take it = the console's account, with a note. A worker that hits its limit or
# loses its login is taken out, and the run moves to the next worker. The console's active account never changes for it.
# Each move and the end of the run write the cost to events.jsonl per account. AXF_WORKERS=off skips the routing.
# Brief only (headless-context@1, build brief-only-headless, Nov 8 2026, Brett: "The ONLY input is the brief the
# orchestrator writes"): the inner run asks framework/cli/headless-context.mjs for its launch plan and runs claude with
# it: no CLAUDE.md chain, auto-memory, settings files (user / project / local) or claude.ai connectors; the reporting
# hooks keep running from a lean settings file with the context-printing events (SessionStart, UserPromptSubmit) muted;
# MCP servers only when the brief says `Needs MCP: axhub` (or Claude settings → Headless sessions names them; default
# none). The log's `# context: …` line says what loaded; the meter keeps the init summary and the start tokens. Off in
# Claude settings (headless.briefOnly) or AXF_BRIEF_ONLY=off for one launch = the full chain as before. A brief without
# a "## Rules for this job" block gets one appended (rules-briefs@1 + every rule bullet whose tag it names); a brief over
# the budget (headless.briefBudgetChars) is sent anyway, with a warning in the log and a note on the build.
# Hard build limit (build-limit@1, Brett, Nov 12 2026: "a HARD limit enforced by the VPS itself"): before it books a slot,
# a new launch asks framework/cli/build-limit.mjs `admit --mode launch`, which counts what really runs on the host (live
# `claude -p` trees, sessions still setting up, launches admitted a moment ago) under a lock: at the limit (one config
# file, default 8) it is refused with exit 3, whoever asked. Inside tmux, right before `claude -p`, `admit --mode run
# --wait` holds the start until a place is free, so N+1 never run even when the soft queue is wrong. The inner run
# re-execs itself into axf-builds.slice (CPUQuota, MemoryMax: systemd-run --scope) and puts a docker shim first on PATH
# (deploy/build-limit/docker: --cpus / --memory / --cgroup-parent on node:* and Playwright test containers).
# AXF_BUILD_LIMIT=off skips the gates (tests only); AXF_BUILD_SLICE=off skips the slice.
# Outside the slots (off-slots@1, Brett, Nov 29 2026: "The auto fixer shouldn't even be using a slot. It runs right off
# the VPS"): `--no-slot` is the Pipeline Autofixer's launch (deploy/pipeline-autofixer/run.sh, AXF_SURFACE=autofixer;
# refused for anything else). It takes no agent slot and never waits in the queue, asks neither hard-limit gate, stays
# out of axf-builds.slice, does not wait in a Claude account's queue and starts unbooked when the agent swarm cannot book
# it, so it starts with every slot full: the moment it is needed. Its tmux session carries @axf_slots=off (set in the
# same tmux command that creates it), which is how agent-slots.mjs (never adopted, closed or shown) and build-limit.mjs
# (never counted, never moved into the slice: OFF_SLOTS_ALLOWANCE = one such session, a second one counts as a build)
# tell it from a stray build. One at a time is run.sh's own lock and session check.
# Re-pull main (main-hold@1, build ci-skip-gate, Brett, Nov 28 2026: "once main is patched, every open build and branch
# re-pulls (merges) main before it continues building or lands"): before a session is started or resumed on an existing
# build branch, framework/cli/main-repull.mjs `apply <build> --worktree <folder>` merges origin/main into it when the
# hold says the build owes that merge. A merge that stops on conflicts (exit 5) is left in the worktree and the brief
# starts with "Resolve the merge of main first. …"; any other failure never stops the launch (the lander holds a build
# that still owes the merge). AXF_MAIN_REPULL=off skips it.
# Heavy lock for every session (heavy-lock@1, Brett, Dec 7 2026, the Tighten Up Watchdog review, rule 32): the launcher
# is the one place a session gets its agent slot, and no session can skip the heavy line.
#   - No slot, no session: a launch the slots engine gives no slot is refused (exit 3), and an inner run that carries no
#     slot, or one the books no longer know, does not start claude ("Not started: …", exit 3). So a session started
#     outside the launcher (a bare `--inner`, a made-up `--slot`) gets no slot and never runs. `--no-slot` (the Pipeline
#     Autofixer) and AXF_SLOTS=off (tests) are the only launches without one.
#   - The wrapper: every session (the autofixer and the no-tmux fallback included) gets a private folder first on its
#     PATH with `axf-heavy` and a shim for each of npm, pnpm, yarn, npx, pnpx, vite, vitest, playwright and docker that
#     is installed. A heavy call (an install, a build, a test run, `docker run` of a node:* or Playwright image) goes
#     through `agent-slots.mjs heavy -- <the real command>` whatever the session typed; a light one (--version, config,
#     ls, a dev server that would hold the lock for hours) runs straight. A command already under the lock (the
#     wrapper's own mark, or an `agent-slots.mjs heavy` ancestor) is never locked twice. Exported for the session:
#     AXF_HEAVY_WRAPPER (the `axf-heavy <command…>` script), AXF_HEAVY_SLOTS, AXF_HEAVY_SESSION (the lock's label).
#     The folder goes with the run.
# Own GitHub key (github-key@1, same review, rule 35): every session gets a GitHub App installation token of its own
# from the broker (framework/cli/github-token.mjs installation --force: minted for this launch, never a PAT) as
# GH_TOKEN and GITHUB_TOKEN (AXF_GITHUB_KEY_ENV names the variable), through the 0600 secrets file. Git over https to
# github.com asks the broker again each time (the token lasts an hour), and so does `gh` through a shim in the wrapper
# folder. The launcher never hands over a personal token: an inherited GH_TOKEN / GITHUB_TOKEN / GITHUB_TOKEN_PAT is
# dropped, and with a key so are the forwarded github.com Authorization header in GIT_CONFIG_* and the host's own
# credential helpers. A broker that gives no token (the GitHub App is not set up): the session starts without a key,
# on the git auth the launch came with, with a warning in the log. AXF_GITHUB_KEY=off skips all of it (tests);
# AXF_GITHUB_BROKER names a stand-in broker.
# One brief (headless-brief@1, same review, rules 61 and 62): when deploy/headless-brief.mjs exists, the brief of a
# launch that belongs to a build (AXF_BUILD_ID, or --name with --step) is built by it,
# `node deploy/headless-brief.mjs <build> [--step sN]` (stdout = the whole brief, AXF_GITHUB_KEY_ENV in its
# environment), and replaces the given brief file. No file, a failed run or an empty answer: the brief stays as it was
# (a step still gets pipeline.mjs step-brief). A fix build keeps the lander's fix brief. AXF_HEADLESS_BRIEF=off keeps
# the given brief; AXF_HEADLESS_BRIEF_JS names a stand-in (tests).
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ORIG_ARGS=("$@")
# a launch from a stripped environment (a detached store hook, a systemd unit) may come without HOME: under `set -u` the
# next line then died with "HOME: unbound variable" and the launch counted as a failed attempt (Nov 20 2026)
if [[ -z "${HOME:-}" ]]; then HOME="$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f6)"; HOME="${HOME:-/root}"; fi
export HOME
export PATH="$HOME/.local/bin:$PATH"   # vps.run / cron shells don't load the profile; Claude Code installs here

inner_skip_still="${AXF_STILL_CHECK_OFF:-}"
step="" name="" brief="" log=".axf-headless.log" inner="" envfile="" mcp="" slot="" no_slot="" queued="" priority="${AXF_PRIORITY:-}" agent="${AXF_AGENT_NAME:-${AXF_AGENT:-}}" agent_line="" account="${AXF_CLAUDE_ACCOUNT:-}" login_line=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --name) name="$2"; shift 2 ;;
    --brief) brief="$2"; shift 2 ;;
    --log) log="$2"; shift 2 ;;
    --inner) inner=1; shift ;;
    --envfile) envfile="$2"; shift 2 ;;
    --slot) slot="$2"; shift 2 ;;
    --no-slot) no_slot=1; shift ;;
    --queued) queued="$2"; shift 2 ;;
    --priority) priority="$2"; shift 2 ;;
    --agent) agent="$2"; shift 2 ;;
    --account) account="$2"; shift 2 ;;
    --step) step="$2"; shift 2 ;;
    --) shift; break ;;
    *) echo "claude-headless: unknown option $1" >&2; exit 2 ;;
  esac
done
[[ -n "$brief" && -f "$brief" ]] || { echo "claude-headless: --brief <file> is required" >&2; exit 2; }
[[ "$log" =~ ^[A-Za-z0-9._-]{1,200}$ ]] || { echo "claude-headless: --log is a plain file name" >&2; exit 2; }
[[ -z "$account" || "$account" =~ ^[a-z0-9][a-z0-9-]{0,31}$ ]] || { echo "claude-headless: --account is a saved account name (or active / live)" >&2; exit 2; }
[[ -z "$step" || "$step" =~ ^[a-z0-9][a-z0-9-]{0,39}$ ]] || { echo "claude-headless: --step is a step id (s3)" >&2; exit 2; }
[[ -z "$no_slot" || ( "${AXF_SURFACE:-}" == autofixer && -z "$step" && -z "$queued" && -z "$slot" ) ]] || { echo "claude-headless: --no-slot is the Pipeline Autofixer's launch only (deploy/pipeline-autofixer/run.sh)" >&2; exit 2; }
[[ -n "$step" ]] && export AXF_STEP_ID="$step"
# Fix builds (fix-branch@1, Dec 2 2026): a fix build's session works and pushes on ONE branch, the one on the fix build's
# record (`node deploy/lander/fix-pr.mjs branch <fix build>`: fixBranchName made it when the lander opened the build, and
# the lander opens the PR on that same branch). No name is made here. A worktree on any other branch is not started:
# what it pushed would never reach the fix PR. AXF_FIX_BRANCH (the lander's own word for it) answers when the store can't.
FIX_PR_JS="$HERE/lander/fix-pr.mjs"
if [[ -n "${AXF_FIX_BUILD:-}" && -z "$inner" ]]; then
  fix_want=""
  command -v node >/dev/null && [[ -f "$FIX_PR_JS" ]] && fix_want="$(timeout 60 node "$FIX_PR_JS" branch "$AXF_FIX_BUILD" 2>/dev/null | tail -1)"
  [[ "$fix_want" =~ ^[A-Za-z0-9._/-]{1,200}$ ]] || fix_want="${AXF_FIX_BRANCH:-}"
  fix_have="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
  if [[ -n "$fix_want" && "$fix_have" != "$fix_want" ]]; then
    echo "claude-headless: fix build $AXF_FIX_BUILD works on $fix_want (its PR's branch); this worktree is on ${fix_have:-no branch}: not started" >&2; exit 2
  fi
  [[ -n "$fix_want" ]] && export AXF_FIX_BRANCH="$fix_want"
fi
# the build lock asks about this step only (AXF_BUILD_STEP): sibling step sessions of the build run beside it on purpose
[[ -n "$step" ]] && export AXF_BUILD_STEP="${AXF_BUILD_STEP:-$step}"
raw="${log%.log}.jsonl"
HDIR="${AXF_HEADLESS_DIR:-/var/tmp/axf-headless}"
model="${AXF_MODEL:-}"
if [[ -z "$model" ]]; then prev=""; for a in "$@"; do [[ "$prev" == --model ]] && model="$a"; [[ "$a" == --model=* ]] && model="${a#--model=}"; prev="$a"; done; fi
agent="${agent:-$name}"
hdir_ready() { mkdir -p "$HDIR" 2>/dev/null && { [[ -O "$HDIR" ]] && chmod 1777 "$HDIR" 2>/dev/null; true; } && [[ -w "$HDIR" ]]; }
event() {   # $1 = session-start | session-end, $2 = tmux session, $3 = exit, $4 = exit kind (end only); one JSON line, never fails the run
  hdir_ready || return 0
  command -v node >/dev/null || return 0
  EV="$1" SES="$2" EXITC="${3:-}" KIND="${4:-}" PHASE="${AXF_BUILD_PHASE:-}" AGENT="$agent" MODEL="$model" NAME="$name" LOGF="$(pwd)/$log" ACCT="${login_account:-}" ACCT_EMAIL="${login_email:-}" node -e '
    const e = process.env; const fs = require("fs"); const path = require("path");
    let cost = 0; try { cost = Number(JSON.parse(fs.readFileSync(path.join(e.HDIR, `${e.SES}.meter.json`), "utf8")).costUsd) || 0; } catch {}
    const line = { event: e.EV, session: e.SES, name: e.NAME, ...(e.AXF_STEP_ID ? { step: e.AXF_STEP_ID } : {}), agent: e.AGENT, model: e.MODEL, cwd: process.cwd(), log: e.LOGF,
      surface: e.AXF_SURFACE || "", at: new Date().toISOString(), ...(e.EXITC !== "" ? { exit: Number(e.EXITC) } : {}),
      ...(e.KIND ? { kind: e.KIND } : {}), ...(e.KIND && e.PHASE ? { phase: e.PHASE } : {}),
      ...(e.ACCT ? { account: e.ACCT, email: e.ACCT_EMAIL } : {}), ...(/^session-(part|end)$/.test(e.EV) && cost ? { costUsd: cost } : {}) };
    fs.appendFileSync(path.join(e.HDIR, "events.jsonl"), JSON.stringify(line) + "\n");' 2>/dev/null || true
}
export HDIR

WATCH_LIVE="$HERE/../framework/cli/watch-live.mjs"
WATCH_NOTE='Watch live: Brett can watch the screen you are changing hot-render in the console. Whenever you start work on a screen or element, run `node framework/cli/axf.mjs focus <app> [route] [css-selector] --note "<what you are changing>"` (apps: console-web, axhub-web, walkthrough-studio, demo, framework, console, axhub-android, voicevault).'
SLOTS="$HERE/../framework/cli/agent-slots.mjs"
slots_on() { [[ -z "$no_slot" && "${AXF_SLOTS:-on}" != off ]] && command -v node >/dev/null && [[ -f "$SLOTS" ]]; }
HEAVY_NOTE="Agent cap: heavy steps (pnpm/npm/vite builds, docker node:22 test runs, Playwright) share a VPS-wide lock. Run each one as \`node $SLOTS heavy -- <command>\` so only a few run at once."
HEAVY_FORCED_NOTE='The lock is enforced: npm, pnpm, yarn, npx, vite, vitest, playwright and docker test runs on your PATH already wait for it, and `axf-heavy <command>` puts anything else heavy under it.'
# Heavy lock for every session (heavy-lock@1): the session's own wrapper folder, first on its PATH. Never stops the run.
heavy_dir=""
heavy_wrapper() {   # $1 = session name (the lock's label)
  command -v node >/dev/null && [[ -f "$SLOTS" ]] || return 0
  heavy_dir="$(mktemp -d "${TMPDIR:-/tmp}/axf-heavy-XXXXXX" 2>/dev/null)" || { heavy_dir=""; return 0; }
  cat > "$heavy_dir/axf-heavy" <<'HEAVY_EOF'
#!/usr/bin/env bash
# axf heavy-lock wrapper (heavy-lock@1): written by deploy/claude-headless.sh for one session, first on its PATH.
#   axf-heavy <command…>     run a command under the VPS-wide heavy lock (agent-slots.mjs heavy)
#   npm | pnpm | yarn | npx | pnpx | vite | vitest | playwright | docker (links to this file): the real command, under
#   the lock when the call is a heavy one; gh: the real gh with the session's GitHub key refreshed from the broker.
# The next line makes deploy/build-limit/docker skip this file when it looks for the real docker (it skips its own copies):
# docker shim for headless builds (build-limit@1) is the next docker on PATH; this wrapper only adds the lock.
set -uo pipefail
me="$(basename "$0")"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SLOTS="${AXF_HEAVY_SLOTS:-}"
is_wrapper() { head -c 600 "$1" 2>/dev/null | grep -qa '^# axf heavy-lock wrapper (heavy-lock@1)'; }
next_on_path() {   # the next <name> on PATH that is not this wrapper, nor another session's copy of it
  local d dirs
  IFS=: read -r -a dirs <<<"$PATH"
  for d in "${dirs[@]}"; do
    [[ -z "$d" || "$d" == "$HERE" ]] && continue
    [[ -f "$d/$1" && -x "$d/$1" ]] && ! is_wrapper "$d/$1" && { printf '%s' "$d/$1"; return 0; }
  done
  return 1
}
held() {   # already under the lock: this wrapper's own mark, or an `agent-slots.mjs heavy` run above this process
  [[ -n "${AXF_HEAVY_HELD:-}" ]] && return 0
  local p="$PPID" n=0 line
  while [[ "$p" =~ ^[0-9]+$ ]] && (( p > 1 && n < 64 )); do
    line="$(tr '\0' ' ' < "/proc/$p/cmdline" 2>/dev/null)" || return 1
    [[ "$line" == *"agent-slots.mjs heavy "* ]] && return 0
    p="$(sed -n 's/^PPid:[[:space:]]*//p' "/proc/$p/status" 2>/dev/null)"
    n=$((n + 1))
  done
  return 1
}
lock_ready() { [[ -n "$SLOTS" && -f "$SLOTS" ]] && command -v node >/dev/null; }
heavy_call() {   # is this call a heavy step? (anything not known to be light is)
  local a first="" second="" help=""
  for a in "$@"; do
    case "$a" in --version|-v|-V|--help|-h) help=1 ;; esac
    [[ "$a" == -* ]] && continue
    if [[ -z "$first" ]]; then first="$a"; elif [[ -z "$second" ]]; then second="$a"; break; fi
  done
  case "$me" in
    npm|pnpm|yarn)
      case "$first" in
        '') [[ "$me" == yarn && $# -eq 0 ]]; return ;;   # a bare `yarn` is an install
        help|version|config|c|get|set|view|info|show|v|ls|list|ll|la|why|explain|root|bin|prefix|whoami|ping|search|outdated|pkg|owner|token|login|logout|cache|doctor|completion|store|init|link|unlink|pack|publish) return 1 ;;
        start|dev|serve|preview|watch) return 1 ;;   # a server that stays up would hold the lock for hours
        run|run-script) [[ "$second" =~ ^(dev|start|serve|preview|watch)(:|$) ]] && return 1; return 0 ;;
      esac
      return 0 ;;
    npx|pnpx) [[ -n "$first" ]]; return ;;
    vite) [[ "$first" == build ]]; return ;;
    vitest) [[ -z "$help" && "$first" != watch && "$first" != dev ]]; return ;;
    playwright) [[ "$first" == test ]]; return ;;
    docker)
      local run="" image=""
      for a in "$@"; do
        [[ "$a" == run || "$a" == create ]] && run=1
        [[ "$a" =~ (^|/)node:|playwright ]] && image=1
      done
      [[ -n "$run" && -n "$image" ]]; return ;;
  esac
  return 1
}
label() { printf '%s' "${AXF_HEAVY_SESSION:+$AXF_HEAVY_SESSION: }$*" | tr -s '[:space:]' ' ' | cut -c1-80; }

if [[ "$me" == axf-heavy ]]; then
  (( $# > 0 )) || { echo 'usage: axf-heavy <command…>' >&2; exit 2; }
  if held || ! lock_ready; then exec "$@"; fi
  AXF_HEAVY_HELD=1 exec node "$SLOTS" heavy --label "$(label "$@")" -- "$@"
fi
real="$(next_on_path "$me")" || { echo "$me: command not found" >&2; exit 127; }
if [[ "$me" == gh ]]; then   # the key lasts an hour: ask the broker for the current one (cached there) before every call
  if [[ -n "${AXF_GITHUB_KEY_ENV:-}" && -f "${AXF_GITHUB_BROKER:-}" ]] && command -v node >/dev/null; then
    t="$(timeout 40 node "$AXF_GITHUB_BROKER" installation 2>/dev/null | tail -1)"
    [[ "$t" =~ ^ghs_[A-Za-z0-9_]{8,}$ ]] && export GH_TOKEN="$t" GITHUB_TOKEN="$t"
  fi
  exec "$real" "$@"
fi
if heavy_call "$@" && ! held && lock_ready; then
  AXF_HEAVY_HELD=1 exec node "$SLOTS" heavy --label "$(label "$me" "$@")" -- "$real" "$@"
fi
exec "$real" "$@"
HEAVY_EOF
  chmod 755 "$heavy_dir/axf-heavy" 2>/dev/null || { rm -rf "$heavy_dir"; heavy_dir=""; return 0; }
  local c
  for c in npm pnpm yarn npx pnpx vite vitest playwright docker gh; do   # only what is installed: nothing new appears on PATH
    command -v "$c" >/dev/null 2>&1 && ln -s axf-heavy "$heavy_dir/$c" 2>/dev/null
  done
  unset AXF_HEAVY_HELD   # this session starts outside the lock, whatever launched it
  export AXF_HEAVY_SLOTS="$SLOTS" AXF_HEAVY_WRAPPER="$heavy_dir/axf-heavy" AXF_HEAVY_SESSION="${1:-}" AXF_HEAVY_DIR="$heavy_dir" PATH="$heavy_dir:$PATH"
  return 0
}
# Own GitHub key (github-key@1): a GitHub App installation token for this launch, from the broker. Never a PAT.
BROKER="${AXF_GITHUB_BROKER:-$HERE/../framework/cli/github-token.mjs}"
KEY_RE='^ghs_[A-Za-z0-9_]{8,}$'
github_key_on() { [[ "${AXF_GITHUB_KEY:-on}" != off ]]; }
github_key_lines() {   # prints the `export …` lines of the session's key and git auth (a secrets file sources them)
  github_key_on || return 0
  local t="" i n=0 k v count="${GIT_CONFIG_COUNT:-0}" helper
  if command -v node >/dev/null && [[ -f "$BROKER" ]]; then
    t="$(timeout 60 node "$BROKER" installation --force 2>/dev/null | tail -1)"
    [[ "$t" =~ $KEY_RE ]] || t="$(timeout 60 node "$BROKER" installation 2>/dev/null | tail -1)"   # no new one: the broker's current one
  fi
  # no key (the GitHub App is not set up, or GitHub did not answer): nothing is handed over, and the git auth the
  # launch came with stays as it was, so the session can still push; the log says there is no key
  [[ "$t" =~ $KEY_RE ]] || { printf 'export AXF_GITHUB_KEY_ENV=\n'; return 0; }
  printf 'export GH_TOKEN=%q GITHUB_TOKEN=%q AXF_GITHUB_KEY_ENV=GH_TOKEN AXF_GITHUB_BROKER=%q\n' "$t" "$t" "$BROKER"
  # git: the forwarded config without its github.com Authorization header (it may carry a personal token, and it would
  # outlive the hour and win over the helper), then a credential helper that asks the broker each time (an empty
  # helper first: the host's own helpers, which fall back to the old personal token, are not asked)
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
github_key_drop() { github_key_on && unset GH_TOKEN GITHUB_TOKEN GITHUB_TOKEN_PAT GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN; return 0; }   # nothing inherited is this build's key
start_watch_live() {   # $1 = session name; prints the watcher pid (empty when off or unavailable)
  [[ "${AXF_WATCH_LIVE:-on}" == off ]] && return 0
  command -v node >/dev/null && [[ -f "$WATCH_LIVE" ]] || return 0
  node "$WATCH_LIVE" watch --session "$1" --worktree "$(pwd)" --parent "$$" > .axf-watch-live.log 2>&1 &
  echo $!
}

HAND_JS="${AXF_HAND_JS:-$HERE/../framework/cli/hand-build.mjs}"   # AXF_HAND_JS: a stand-in for tests
# A hand launch: not a step, and not a session the orchestrator, the lander, the swarm or an agent job started.
# A fix build's session (fix-pr@1: AXF_FIX_BUILD, set by deploy/lander/fix-session.mjs) IS a hand build, though the lander
# started it: its record hears the start and the end, and a clean end pushes the fix branch and hands it to the lander.
# (Dec 2 2026: the lander surface was shut out here, so a fix session that had pushed its fix left its build at
# `building` until someone ticked it by hand.)
hand_on() { [[ "${AXF_HAND_BUILDS:-on}" != off && -z "${step:-}" && ( -n "${AXF_FIX_BUILD:-}" || ! "${AXF_SURFACE:-}" =~ ^(pipeline|lander|agent-job|swarm|agent)$ ) && -f "$HAND_JS" ]] && command -v node >/dev/null; }
ES_JS="$HERE/expected-state/expected-state.mjs"
tmux_socket() { if [[ -n "${TMUX:-}" ]]; then printf '%s' "${TMUX%%,*}"; else printf '%s' "${TMUX_TMPDIR:-/tmp}/tmux-$(id -u)/default"; fi; }
on_watched_tmux() {
  local mine watched="${AXF_EXPECTED_STATE_SHARED_SOCKET:-/tmp/tmux-$(id -u)/default}"
  mine="$(tmux_socket)"
  [[ "$(readlink -m -- "$mine" 2>/dev/null || printf '%s' "$mine")" == "$(readlink -m -- "$watched" 2>/dev/null || printf '%s' "$watched")" ]]
}
open_build_check() {   # $1 = session; 0 = may run (or no answer), 3 = belongs to no open build (the verdict is in $ob_verdict)
  ob_verdict=""
  on_watched_tmux && command -v node >/dev/null && [[ -f "$ES_JS" ]] || return 0
  ob_verdict="$(timeout 30 node "$ES_JS" check session "$1" 2>/dev/null)"; local st=$?
  (( st == 3 )) && [[ "$ob_verdict" == *"may NOT run"* ]] && return 3
  return 0
}
# The finished wait (Dec 7 2026): a session stays open a while after claude exits so its last lines can be read. A session
# runs only for an open build, and that holds for the wait too: the wait ends the moment the session's build is no
# longer open (archived, complete, deleted). Before this the launcher closed a hand build's record (stopped or nothing
# to land = archived) and then kept the session open for the rest of the wait, so the expected-state watchdog found a
# live session of an archived build, stopped it and blocked the launcher (axf-tt-viewer-part3-land--rhonda).
# AXF_CLOSE_POLL = seconds between two looks (default 5).
close_wait() {   # $1 = session, $2 = seconds, $3 = clients attached (> 0: Enter closes it too)
  local ses="$1" left="$2" watching="$3" poll="${AXF_CLOSE_POLL:-5}" n
  [[ "$poll" =~ ^[1-9][0-9]*$ ]] || poll=5
  if (( watching > 0 )); then printf 'Enter closes it (waits up to %ss). ' "$left"; else printf 'Closes by itself in %ss.\n' "$left"; fi
  while (( left > 0 )); do
    if [[ -n "$ses" ]] && ! open_build_check "$ses"; then printf '\nClosing now: %s. A session runs only for an open build.\n' "$ob_verdict"; return 0; fi
    n=$(( left < poll ? left : poll ))
    if (( watching > 0 )); then read -r -t "$n" _ && return 0; else sleep "$n"; fi
    left=$(( left - n ))
  done
}
LOGIN_JS="$HERE/claude-login.mjs"
TOKEN_JS="$HERE/claude-token-save.mjs"
ORCH_JS="$HERE/../apps/console-web/plugins/build-orchestrator/orchestrator.mjs"  # axf-plugin:build-orchestrator
PIPE_JS="$HERE/../apps/console-web/plugins/build-orchestrator/pipeline.mjs"  # axf-plugin:build-orchestrator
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
  # a saved subscription runs in its account's one shared config dir (every build on it shares one credentials file)
  [[ -n "$login_config" && -d "$login_config" && -O "$login_config" ]] || login_config="$login_dir"
  export CLAUDE_CONFIG_DIR="$login_config"
  # shellcheck disable=SC1091
  source "$login_dir/token.env"   # the account's saved token, else `unset CLAUDE_CODE_OAUTH_TOKEN`: the copy wins
  # a rotated token goes back to the saved login straight away; the watcher ends with the copy or this run
  [[ -f "$TOKEN_JS" ]] && { nohup node "$TOKEN_JS" watch --copy "$login_dir" ${inner:+--parent "$$"} >/dev/null 2>&1 & disown; }
  local how='own copy'; [[ "$login_config" != "$login_dir" ]] && how='shared account login'
  login_line="# login ${login_account}${login_email:+ (${login_email})} · ${how} (${login_source})${login_kind:+$([[ "$login_kind" == api ]] && echo ' · API key, billed per token')}"
  tmux set-option -t "=$(tmux display-message -p '#S' 2>/dev/null)" @axf_login "${login_account}${login_email:+ (${login_email})}" >/dev/null 2>&1 || true
  event session-login "$login_session"
  # every sign-in is verified with Anthropic and reported to the phone (claude-login-notify.mjs); never delays the run
  [[ -f "$HERE/claude-login-notify.mjs" ]] && { nohup node "$HERE/claude-login-notify.mjs" verify --dir "$(pwd)" --session "$login_session" --build "${name:-$login_session}" >/dev/null 2>&1 & disown; }
  local bid=""   # the orchestrator build this run belongs to: a note says which account it runs on
  read -r _ bid < <(node "$HERE/../framework/cli/build-priority.mjs" slot --name "$name" --brief "$brief" 2>/dev/null) || true
  [[ -n "$bid" && -f "$ORCH_JS" && "${AXF_LOGIN_NOTE:-on}" != off ]] && \
    (node "$ORCH_JS" act note "$bid" "Claude account: ${login_account}${login_email:+ (${login_email})} (${login_session}, ${how/own copy/own login copy})" >/dev/null 2>&1 &)  # axf-plugin:build-orchestrator
  return 0
}
WORKERS_JS="$HERE/claude-workers.mjs"
on_worker="" tried_workers=""
next_worker() {   # claim an account for this run (deploy/claude-workers.mjs claim): prints "run|queue|none <account> …"; $1 = names to skip
  [[ "${AXF_WORKERS:-on}" != off && "${AXF_OWN_LOGIN:-on}" != off ]] && command -v node >/dev/null && [[ -f "$WORKERS_JS" ]] || return 0
  node "$WORKERS_JS" claim --session "$login_session" --name "$name" --brief "$brief" ${model:+--model "$model"} ${priority:+--priority "$priority"} ${1:+--exclude "$1"} 2>/dev/null \
    | grep -E '^(run [a-z0-9][a-z0-9-]{0,31} (subscription|api)|queue [a-z0-9][a-z0-9-]{0,31} [0-9]+|none .*)$' | head -1
}
wait_for_worker() {   # sets worker= and worker_kind= ('' = none free); waits in the account's queue while every account is full
  local skip="$1" line state acc extra said=""
  worker="" worker_kind=""
  while :; do
    line="$(next_worker "$skip")"; read -r state acc extra <<<"$line"
    case "$state" in
      run) worker="$acc" worker_kind="$extra"; return 0 ;;
      queue)
        # outside the slots: never wait in an account's queue (the caller runs on the build account or the console's)
        if [[ -n "$no_slot" ]]; then release_worker; return 0; fi
        if [[ "$said" != "$acc $extra" ]]; then printf '\033[2m# every Claude account is full: waiting for %s (position %s in its queue)\033[0m\n' "$acc" "$extra"; said="$acc $extra"; fi
        sleep "${AXF_WORKER_POLL:-20}" ;;
      *) return 0 ;;
    esac
  done
}
release_worker() { [[ -n "$login_session" && -f "$WORKERS_JS" ]] && command -v node >/dev/null && node "$WORKERS_JS" release --session "$login_session" >/dev/null 2>&1; return 0; }
REPULL_JS="$HERE/../framework/cli/main-repull.mjs"
repull_first=""
repull_main() {   # merge the patched main into this build's branch first; sets repull_first (the brief's new opening) on a conflict
  repull_first=""
  [[ "${AXF_MAIN_REPULL:-on}" != off && -f "$REPULL_JS" ]] && command -v node >/dev/null && command -v git >/dev/null || return 0
  local bid="${AXF_BUILD_ID:-}" br="" out="" rst=0
  br="$(git symbolic-ref --quiet --short HEAD 2>/dev/null)" || return 0
  [[ -n "$br" && "$br" != main && "$br" != master ]] || return 0   # a build branch only, never main itself
  [[ -z "$bid" ]] && { read -r _ bid < <(node "$HERE/../framework/cli/build-priority.mjs" slot --name "$name" --brief "$brief" 2>/dev/null) || true; }
  [[ -n "$bid" ]] || return 0
  out="$(timeout 900 node "$REPULL_JS" apply "$bid" --worktree "$(pwd)" ${AXF_BUILD_STEP:+--step "$AXF_BUILD_STEP"} 2>/dev/null)"; rst=$?
  if (( rst == 5 )) && [[ -n "$out" ]]; then repull_first="$out"; printf '\033[33m# re-pull: the merge of main stopped on conflicts; the session resolves it first\033[0m\n'
  elif (( rst != 0 )); then printf '\033[33m# re-pull: %s\033[0m\n' "${out:-main-repull exit $rst}"
  elif [[ -n "$out" && "$out" != "no re-pull owed"* ]]; then printf '\033[2m# re-pull: %s\033[0m\n' "$out"; fi
  return 0
}
build_note() {   # one line on the orchestrator build this run belongs to
  local bid=""
  read -r _ bid < <(node "$HERE/../framework/cli/build-priority.mjs" slot --name "$name" --brief "$brief" 2>/dev/null) || true
  [[ -n "$bid" && -f "$ORCH_JS" && "${AXF_LOGIN_NOTE:-on}" != off ]] && (node "$ORCH_JS" act note "$bid" "$1" >/dev/null 2>&1 &)  # axf-plugin:build-orchestrator
  return 0
}
release_login() {
  [[ -n "$login_dir" && -f "$LOGIN_JS" ]] && node "$LOGIN_JS" release --dir "$(pwd)" --session "$login_session" >/dev/null 2>&1
  [[ -n "$login_dir" && ( "${CLAUDE_CONFIG_DIR:-}" == "$login_dir" || "${CLAUDE_CONFIG_DIR:-}" == "$login_config" ) ]] && unset CLAUDE_CONFIG_DIR
  login_dir="" login_config="" login_line=""; return 0
}

GATE="$HERE/../framework/cli/model-gate.mjs"
UPGRADE_NOTE="Model switches (Brett, Nov 3 2026): a downgrade (e.g. Fable → Opus) is fine. An UPGRADE (e.g. Opus → Fable) needs Brett's approval: when you reach one, run \`node apps/console-web/plugins/build-orchestrator/orchestrator.mjs request-upgrade <id> <phase>\`, ask once, and stop. Never approve a model switch upgrade yourself (no \`act approve\` on an upgrade), never relaunch on a higher model."  # axf-plugin:build-orchestrator
# The line for the policy in force (owner-only Claude setting "Fable upgrades need my approval", Brett, Nov 4 2026)
if command -v node >/dev/null && [[ -f "$HERE/../framework/cli/upgrade-policy.mjs" ]]; then
  rule="$(node "$HERE/../framework/cli/upgrade-policy.mjs" --rule 2>/dev/null)" && [[ -n "$rule" ]] && UPGRADE_NOTE="$rule"
fi
# Model triage (model-triage@1, Brett, Nov 21 2026: "a VPS-level gate decides which model each build/step runs on"): a
# launch outside the orchestrator (a hand build: axHub vps.build_start, a console launch) asks the gate for its model
# before anything else looks at it. The gate reads the brief and the model the launch named (a floor by default: the
# gate may raise it, never lower it; a brief that names its model wins), answers with the Claude Code id and logs the
# decision (VPS Configuration → Model triage). The `--model` in the claude args is replaced with the answer. Orchestrator
# steps (AXF_SURFACE=pipeline), lander fix sessions and agent jobs were assigned before they got here and are not asked
# again (AXF_MODEL_TRIAGED). A gate that cannot answer changes nothing: the launch keeps the model it named.
# AXF_MODEL_TRIAGE=off skips it (tests).
TRIAGE="$HERE/../framework/cli/model-triage.mjs"
if [[ -z "$inner" && -z "$queued" && "${AXF_MODEL_TRIAGE:-on}" != off && -z "${AXF_MODEL_TRIAGED:-}" && ! "${AXF_SURFACE:-}" =~ ^(pipeline|lander|agent-job|swarm|agent)$ ]] && command -v node >/dev/null && [[ -f "$TRIAGE" ]]; then
  asked="${AXF_MODEL:-}"; prev=""
  if [[ -z "$asked" ]]; then for a in "$@"; do [[ "$prev" == --model ]] && asked="$a"; [[ "$a" == --model=* ]] && asked="${a#--model=}"; prev="$a"; done; fi
  triaged="$(node "$TRIAGE" launch --name "$name" --brief "$brief" ${asked:+--model "$asked"} --lane hand 2>/dev/null)"; triage_st=$?
  triaged_id="${triaged%%$'\t'*}"
  if (( triage_st == 0 )) && [[ "$triaged_id" =~ ^claude-[a-z0-9-]+$ ]]; then
    triaged_args=(); prev=""; had_model=""
    for a in "$@"; do
      if [[ "$prev" == --model ]]; then triaged_args+=("$triaged_id"); had_model=1
      elif [[ "$a" == --model=* ]]; then triaged_args+=("--model=$triaged_id"); had_model=1
      else triaged_args+=("$a"); fi
      prev="$a"
    done
    [[ -z "$had_model" ]] && triaged_args+=(--model "$triaged_id")
    set -- "${triaged_args[@]}"
    [[ -n "${AXF_MODEL:-}" ]] && export AXF_MODEL="$triaged_id"
    model="$triaged_id"
    export AXF_MODEL_TRIAGED=1
    echo "claude-headless: model triage: ${triaged#*$'\t'}" >&2
  fi
fi
# Upgrades need Brett (framework/cli/model-gate.mjs): a build may not start on a higher model than its orchestrator step,
# nor start a phase that upgrades the model before Brett approved it. Checked once, before the slot (the queue waiter
# and the tmux inner run were checked when they were asked for). AXF_BUILD_ID names the build when the name doesn't.
if [[ -z "$inner" && -z "$queued" ]] && command -v node >/dev/null && [[ -f "$GATE" ]]; then
  model="${AXF_MODEL:-}"; prev=""
  for a in "$@"; do [[ "$prev" == --model ]] && model="$a"; prev="$a"; done
  if [[ -n "$model" ]]; then
    verdict="$(node "$GATE" launch --model "$model" --name "$name" --brief "$brief" ${step:+--step "$step"} 2>&1)"; gate_st=$?
    if (( gate_st == 3 )); then echo "claude-headless: $verdict" >&2; echo "$verdict"; exit 3; fi
  fi
fi
# A step launch carries only its step: the brief is rewritten from the store (the step, its dependsOn results, its files).
PIPE_JS="$HERE/../apps/console-web/plugins/build-orchestrator/pipeline.mjs"  # axf-plugin:build-orchestrator
# One brief (headless-brief@1): deploy/headless-brief.mjs, when it is there, writes the whole brief of a build's session.
BRIEF_JS="${AXF_HEADLESS_BRIEF_JS:-$HERE/headless-brief.mjs}"
brief_build="${AXF_BUILD_ID:-}"; [[ -z "$brief_build" && -n "$step" ]] && brief_build="$name"
brief_made=""
if [[ -z "$inner" && -z "$queued" && -n "$brief_build" && -z "${AXF_FIX_BUILD:-}" && "${AXF_HEADLESS_BRIEF:-on}" != off && ( -z "$step" || "${AXF_STEP_BRIEF:-on}" != off ) ]] && command -v node >/dev/null && [[ -f "$BRIEF_JS" ]]; then
  hb_key=GH_TOKEN; github_key_on || hb_key=""
  if hbrief="$(AXF_GITHUB_KEY_ENV="$hb_key" timeout 120 node "$BRIEF_JS" "$brief_build" ${step:+--step "$step"} 2>/dev/null)" && [[ -n "${hbrief//[[:space:]]/}" ]]; then
    printf '%s\n' "$hbrief" > "$brief"; brief_made=1
  else echo "claude-headless: headless-brief.mjs gave no brief for $brief_build${step:+ $step}; the given brief stays" >&2; fi
fi
if [[ -z "$brief_made" && -n "$step" && -z "$inner" && -z "$queued" && "${AXF_STEP_BRIEF:-on}" != off ]] && command -v node >/dev/null && [[ -f "$PIPE_JS" ]]; then
  sbrief="$(node "$PIPE_JS" step-brief "${AXF_BUILD_ID:-$name}" "$step" 2>/dev/null)" && [[ -n "$sbrief" ]] && printf '%s\n' "$sbrief" > "$brief"  # axf-plugin:build-orchestrator
fi
# One way to start builds (framework/cli/dispatch-gate.mjs, Brett, Nov 9 2026: "It has to be the orchestrator"): a launch
# that belongs to a build starts only with the orchestrator dispatcher's token for that build (AXF_DISPATCH_TOKEN, set by
# pipeline.mjs tick). Anything else (Build manager, a session, axHub vps.build_start, a fix button) is refused here with
# the way to queue it. Non-build sessions pass. The token is spent below, once the session really starts.
DISPATCH="$HERE/../framework/cli/dispatch-gate.mjs"
if [[ -z "$inner" && -z "$queued" ]] && command -v node >/dev/null && [[ -f "$DISPATCH" ]]; then
  dverdict="$(node "$DISPATCH" check --name "$name" --brief "$brief" 2>&1)"; d_st=$?
  if (( d_st == 3 )); then echo "claude-headless: $dverdict" >&2; echo "$dverdict"; exit 3; fi
fi

# What Brett said (build-origin@1, Nov 3 2026): the brief's "## Brett said (verbatim)" block (and any "## Addendum N"
# blocks) go onto the build's record in the builds store as origin.said / addenda, with the brief and who launched it,
# so every view of the build shows his exact words. Once, before the slot (like the gate). Never stops the run.
ORIGIN_CLI="$HERE/../framework/cli/build-origin.mjs"
if [[ -z "$inner" && -z "$queued" ]] && command -v node >/dev/null && [[ -f "$ORIGIN_CLI" ]] && [[ "${AXF_ORIGIN:-on}" != off ]]; then
  origin_line="$(node "$ORIGIN_CLI" capture --brief "$brief" --name "$name" --by "${agent:-$name}" 2>&1 | tail -2)" || true
  [[ -n "$origin_line" ]] && echo "claude-headless: $origin_line" >&2
fi
LOOK="$HERE/../framework/cli/ui-predict.mjs"
look_on() { [[ "${AXF_LOOK_GATE:-on}" != off ]] && command -v node >/dev/null && [[ -f "$LOOK" ]]; }
# Predicted looks (ui-prediction@1, Brett Nov 3 2026): a build that changes UI gets its predicted look in UI Review at
# launch (framework/cli/ui-predict.mjs gate starts it in the background). With "Wait for my look approval before UI
# builds start" on (UI Review settings), it queues here until Brett approves the look: a waiter relaunches it by
# itself once he does. A rejected look holds it (exit 3, never started). AXF_LOOK_GATE=off skips it.
if [[ -z "$inner" && -z "$queued" ]] && look_on; then
  look_line="$(node "$LOOK" gate --name "$name" --brief "$brief" 2>&1)"; look_st=$?
  if (( look_st == 5 )); then echo "claude-headless: $look_line" >&2; echo "$look_line"; exit 3; fi
  if (( look_st == 4 )); then
    ${SETSID:-$(command -v setsid)} nohup bash -c 'node "$1" wait --name "$2" --brief "$3" && exec bash "${@:4}"' _ "$LOOK" "$name" "$brief" \
      "$HERE/claude-headless.sh" --name "$name" --agent "$agent" ${account:+--account "$account"} ${step:+--step "$step"} --brief "$brief" --log "$log" ${priority:+--priority "$priority"} -- "$@" > .axf-look-wait.log 2>&1 &
    echo "queued for look approval in $(pwd): $look_line (starts by itself once Brett approves the look in UI Review)"
    exit 0
  fi
fi
if [[ -z "$inner" && -z "$queued" ]] && command -v node >/dev/null && [[ -f "$DISPATCH" ]]; then
  node "$DISPATCH" consume --name "$name" --brief "$brief" >/dev/null 2>&1 || { echo "claude-headless: dispatch token no longer valid; not starting" >&2; exit 3; }
fi

# Brief only: the launch plan (env, claude args, lean settings + MCP files in a private folder that goes with the run).
# Sets ctx_args / ctx_line / ctx_warn / ctx_dir and exports the plan's env; brief_only=1 once a plan is in force.
ctx_args=() ctx_line="" ctx_warn=() ctx_dir="" ctx_rules="" brief_only=""
CTX_JS="$HERE/../framework/cli/headless-context.mjs"
ctx_plan() {   # $1 = session name
  command -v node >/dev/null && [[ -f "$CTX_JS" ]] || return 0
  ctx_dir="$(mktemp -d "${TMPDIR:-/tmp}/axf-ctx-XXXXXX")"
  local l kv
  while IFS= read -r l; do
    case "$l" in
      "env "*) kv="${l#env }"; export "${kv%%=*}=${kv#*=}"; brief_only=1 ;;
      "arg "*) ctx_args+=("${l#arg }") ;;
      "line "*) ctx_line="${l#line }" ;;
      "warn "*) ctx_warn+=("${l#warn }") ;;
      "rules "*) ctx_rules="${l#rules }" ;;
    esac
  done < <(node "$CTX_JS" plan --brief "$brief" --out "$ctx_dir" --session "$1" 2>/dev/null)
  [[ -n "$brief_only" ]] && export AXF_BRIEF_ONLY_RUN=1   # the stream printer reads it: no CLAUDE.md chain on the meter
  return 0
}

# Run end (build-watchdog@1, Nov 13 2026, Brett: "Detect builds marked running with no live session (e.g. killed exit
# 143, failed exit 1)"): the moment claude exits (or the wrapper is killed: HUP / TERM), the exit code, signal, exit kind,
# account stop (usage | auth), account and time go onto the build's run record (builds-live.mjs run-end → pipeline.runEnd,
# live on main) and into <slots dir>/runs/<build>.json (agent-slots.mjs run-end), so the watchdog has evidence even when
# nothing after this line runs. Once per run; never fails the run. AXF_RUN_END=off skips it (tests).
LIVE_JS="$HERE/../framework/cli/builds-live.mjs"
run_end_done=""
record_run_end() {   # $1 = exit code, $2 = signal name ('' = from the code)
  [[ -n "$run_end_done" || "${AXF_RUN_END:-on}" == off ]] && return 0
  run_end_done=1
  command -v node >/dev/null || return 0
  local code="$1" sig="${2:-}" kind lim="" bid="${AXF_BUILD_ID:-${run_build:-}}" ses
  case "$code" in 0) kind=phase-done ;; 130|143) kind=stopped ;; *) kind=crash ;; esac
  [[ -z "$sig" ]] && (( code > 128 && code < 160 )) && sig="$(kill -l $((code - 128)) 2>/dev/null)"
  [[ -f "$WORKERS_JS" && -f "$log" ]] && lim="$(node "$WORKERS_JS" hit --log "$log" --exit "$code" 2>/dev/null | grep -xE 'usage|auth' | head -1)"
  ses="$(tmux display-message -p '#S' 2>/dev/null || echo "axf-${name:-run}")"
  if [[ -z "$bid" ]]; then read -r _ bid < <(node "$HERE/../framework/cli/build-priority.mjs" slot --name "$name" --brief "$brief" 2>/dev/null) || true; fi
  [[ -n "$bid" ]] || return 0
  slots_on && node "$SLOTS" run-end ${slot:+"$slot"} --build "$bid" --exit "$code" ${sig:+--signal "$sig"} --kind "$kind" ${lim:+--limit "$lim"} ${login_account:+--account "$login_account"} --session "$ses" --pid "$$" >/dev/null 2>&1
  [[ -f "$LIVE_JS" ]] && node "$LIVE_JS" run-end "$bid" --exit "$code" ${sig:+--signal "$sig"} --kind "$kind" ${lim:+--limit "$lim"} ${login_account:+--account "$login_account"} --session "$ses" ${AXF_BUILD_PHASE:+--phase "$AXF_BUILD_PHASE"} --quiet >/dev/null 2>&1
  return 0
}

LIMIT_JS="$HERE/../framework/cli/build-limit.mjs"
limit_on() { [[ -z "$no_slot" && "${AXF_BUILD_LIMIT:-on}" != off ]] && command -v node >/dev/null && [[ -f "$LIMIT_JS" ]]; }

if [[ -n "$inner" ]]; then   # inside tmux: run, show, keep the result on screen
  # every build process (claude, tsc, test runs) lives in axf-builds.slice: CPU and memory caps for all builds together
  if [[ -z "$no_slot" && "${AXF_BUILD_SLICE:-on}" != off ]] && ! grep -q '/axf-builds.slice/' /proc/self/cgroup 2>/dev/null && [[ -f /etc/systemd/system/axf-builds.slice ]] \
     && command -v systemd-run >/dev/null && systemd-run --scope --quiet --collect --slice=axf-builds.slice -- true >/dev/null 2>&1; then
    exec systemd-run --scope --quiet --collect --slice=axf-builds.slice --unit="axf-run-${name//[^A-Za-z0-9_.-]/-}-$$" -- bash "$HERE/claude-headless.sh" "${ORIG_ARGS[@]}"
  fi
  [[ -z "$no_slot" && -x "$HERE/build-limit/docker" && "${AXF_BUILD_SLICE:-on}" != off ]] && export PATH="$HERE/build-limit:$PATH"   # docker test runs get --cpus / --memory
  github_key_drop   # the session's GitHub key is the one in the secrets file, or none
  if [[ -n "$envfile" && -f "$envfile" && -O "$envfile" ]]; then
    # shellcheck disable=SC1090
    source "$envfile"
    rm -f "$envfile"
  fi
  # the heavy lock no session can skip: its wrapper folder goes first on PATH (after the docker limits shim above)
  heavy_wrapper "$(tmux display-message -p '#S' 2>/dev/null || echo "axf-${name:-run}")"
  trap '[[ -n "$heavy_dir" ]] && rm -rf "$heavy_dir"' EXIT
  ctx_plan "axf-${name:-run}"
  if [[ -n "$brief_only" ]]; then
    set -- "$@" "${ctx_args[@]}"
    for w in "${ctx_warn[@]}"; do build_note "Brief only: $w"; done
  elif [[ -n "${AXHUB_TOKEN:-}" && -n "${AXF_SESSION:-}" ]]; then   # full chain (brief only switched off): axHub as before
    mcp="$(mktemp "${TMPDIR:-/tmp}/axf-mcp-XXXXXX.json")"
    hub="${AXHUB_URL:-https://axhub.amberxai.com}"; hub="${hub%/}"; hub="${hub%/mcp}"
    printf '{"mcpServers":{"axhub":{"type":"http","url":"%s/mcp","headers":{"Authorization":"Bearer ${AXHUB_TOKEN}","X-Axhub-Session":"${AXF_SESSION}"}}}}\n' "$hub" > "$mcp"
    set -- --mcp-config "$mcp" "$@"
  fi
  # no slot, no session: the launcher hands out the slot, so an inner run without one (or with one the books do not
  # know: bind exit 4) was started outside it and does not run claude
  slot_missing="" key_line=""
  if slots_on; then
    if [[ -z "$slot" ]]; then slot_missing="this session holds no agent slot: it was started outside the launcher (bash deploy/claude-headless.sh --name … --brief … hands out the slot)"
    else
      node "$SLOTS" bind "$slot" --pid "$$" --session "$(tmux display-message -p '#S' 2>/dev/null || echo "axf-${name:-run}")" >/dev/null 2>&1
      (( $? == 4 )) && slot_missing="agent slot $slot is not on the books: a session runs only on a slot the launcher took"
    fi
  fi
  [[ -n "${AXF_AGENT:-}" ]] && agent_line="# agent ${AXF_AGENT} · ${AXF_AGENT_NAME:-${AXF_AGENT}}"  # axf-plugin:agent-swarm
  printf '\033[2m# headless Claude Code · %s · %s%s\033[0m\n\n' "$(pwd)" "$(date '+%Y-%m-%d %H:%M')" "${AXF_AGENT:+ · agent ${AXF_AGENT_NAME:-$AXF_AGENT}}"
  # Activity banner hooks (Oct 31 2026): add whatever event is missing from this user's ~/.claude/settings.json (an old
  # install without PostToolUse left every push/pull/merge/delete/build line open as a ghost). Never blocks the run.
  act="$HERE/../apps/console-web/plugins/activity/activity.mjs"  # axf-plugin:activity
  command -v node >/dev/null && [[ -f "${act:-}" ]] && node "$act" hooks ensure >/dev/null 2>&1 || true  # axf-plugin:activity
  login_session="$(tmux display-message -p '#S' 2>/dev/null || echo "axf-${name:-run}")"
  # One build account (claude-workers build-account; build one-account-picker): every build runs on it, an explicit
  # --account included; every other account is off for builds. Read once here, so a switch takes effect for the next run.
  build_pick="" pick_line=""
  if [[ "${AXF_WORKERS:-on}" != off && "${AXF_OWN_LOGIN:-on}" != off && -f "$WORKERS_JS" ]] && command -v node >/dev/null; then
    build_pick="$(node "$WORKERS_JS" build-account 2>/dev/null | grep -E '^[a-z0-9][a-z0-9-]{0,31}$' | grep -vx off | head -1)" || build_pick=""
  fi
  if [[ -n "$build_pick" && -n "$account" && "$account" != "$build_pick" && "$account" != active && "$account" != live ]]; then
    pick_line="# $account is off for builds: this run uses the one build account, $build_pick"
    build_note "Asked for $account, ran on $build_pick (the one build account)"
    account=""
  fi
  # Never an account marked out (pipeline-2@1, Nov 19 2026: the router kept sending builds to an account at its weekly
  # limit and they died in seconds): an asked-for account that is out (limit, or no usage left) is skipped for the next
  # one with usage, and the one build account that is out starts nothing (the dispatcher retries on another account).
  no_account=""
  if [[ -n "$account" && "$account" != active && "$account" != live && -f "$WORKERS_JS" ]] && command -v node >/dev/null; then
    # model-scoped: out for THIS run's model? A limit for another model only (a Fable limit, an Opus run) is not out
    if out_line="$(node "$WORKERS_JS" out "$account" ${model:+--model "$model"} 2>/dev/null)"; then
      if [[ -n "$build_pick" && "$account" == "$build_pick" ]]; then no_account="the one build account $account is $out_line"
      else build_note "Asked for $account, but it is $out_line: picking another account with usage left"; tried_workers="$account"; account=""; fi
    else on_worker=1 tried_workers="$account"   # an asked-for worker that hits a limit moves to the next worker too
    fi
  fi
  if [[ -z "$account" && -z "$no_account" ]]; then
    wait_for_worker "$tried_workers"
    if [[ -n "$worker" ]]; then on_worker=1 account="$worker" tried_workers="${tried_workers:+$tried_workers,}$worker"
      [[ "$worker_kind" == api ]] && build_note "Routed to API account $worker (billed per token) by a routing rule"
    elif [[ -n "$build_pick" ]] && ! node "$WORKERS_JS" out "$build_pick" ${model:+--model "$model"} >/dev/null 2>&1; then account="$build_pick"
      build_note "The one build account $build_pick can't take more now (its queue is full): this run uses it anyway"
    elif [[ -n "$build_pick" ]]; then no_account="the one build account $build_pick is out"
    elif [[ -n "$tried_workers" ]]; then no_account="every Claude account is out or full (asked for ${tried_workers%%,*})"
    elif [[ "${AXF_WORKERS:-on}" != off && "${AXF_OWN_LOGIN:-on}" != off && -f "$WORKERS_JS" ]] && command -v node >/dev/null; then
      build_note "No Claude account free (every one out or its queue full): this run uses the console's account"
    fi
  fi
  own_login "${account:-active}"
  [[ -n "$pick_line" ]] && login_line="$pick_line${login_line:+$'\n'$login_line}"   # the log says why it isn't the asked account
  [[ -n "$login_line" ]] && printf '\033[2m%s\033[0m\n' "$login_line"
  [[ -n "$ctx_line" ]] && printf '\033[2m%s\033[0m\n' "$ctx_line"
  for w in "${ctx_warn[@]}"; do printf '\033[33m# warning: %s\033[0m\n' "$w"; done
  if github_key_on; then
    if [[ -n "${AXF_GITHUB_KEY_ENV:-}" && "${GH_TOKEN:-}" =~ $KEY_RE ]]; then key_line="# github: this session has its own key (GitHub App installation token) in \$$AXF_GITHUB_KEY_ENV"; printf '\033[2m%s\033[0m\n' "$key_line"
    else
      unset GH_TOKEN GITHUB_TOKEN; export AXF_GITHUB_KEY_ENV=""
      key_line="# warning: no GitHub key of its own: the GitHub App broker gave no installation token (node framework/cli/github-token.mjs status); git runs on the host's auth"; printf '\033[33m%s\033[0m\n' "$key_line"
    fi
  fi
  [[ -n "$heavy_dir" ]] && printf '\033[2m# heavy lock: enforced on PATH (%s)\033[0m\n' "$(cd "$heavy_dir" && ls | grep -vx axf-heavy | grep -vx gh | tr '\n' ' ' | sed 's/ $//')"
  wl="$(start_watch_live "$(tmux display-message -p '#S' 2>/dev/null || echo "axf-${name:-run}")")"
  # worktree guard (tracking-paths@1): a build worktree never commits store/orchestrator/origins/journal/pending/queue files
  [[ -f "$HERE/../framework/cli/worktree-setup.mjs" ]] && command -v node >/dev/null && node "$HERE/../framework/cli/worktree-setup.mjs" guard --dir "$(pwd)" 2>&1 | sed 's/^/# /' || true
  repull_main   # main was patched after a CI skip: this branch merges it before the session goes on
  prompt="$(cat "$brief")"
  [[ -n "$repull_first" ]] && prompt="$repull_first"$'\n\n'"$prompt"
  # brief only: the rules this job needs ride in the brief (rules brief + rule snippets by tag) when it has none yet
  [[ -n "$brief_only" && -n "$ctx_rules" && -f "$ctx_rules" ]] && prompt="$prompt"$'\n\n'"$(cat "$ctx_rules")"
  [[ -n "$wl" ]] && prompt="$prompt"$'\n\n'"$WATCH_NOTE"
  if [[ -n "$heavy_dir" ]]; then prompt="$prompt"$'\n\n'"$HEAVY_NOTE $HEAVY_FORCED_NOTE"
  elif [[ -n "$slot" ]] && slots_on; then prompt="$prompt"$'\n\n'"$HEAVY_NOTE"; fi
  prompt="$prompt"$'\n\n'"${UPGRADE_NOTE:-}"
  if look_on; then   # look changes Brett asked for on the predicted look ride along; the look refreshes as the diff grows
    look_add="$(node "$LOOK" addenda --name "$name" --brief "$brief" 2>/dev/null)"
    [[ -n "$look_add" ]] && prompt="$prompt"$'\n\n'"$look_add"
    look_build="$(node "$LOOK" which --name "$name" --brief "$brief" 2>/dev/null)"
    [[ -n "$look_build" ]] && nohup node "$LOOK" follow "$look_build" --worktree "$(pwd)" --parent "$$" > .axf-look-follow.log 2>&1 &
  fi
  # Several Claude accounts: when the run stops because its account ran out of credit or hit a usage limit, it moves to
  # the next saved account that has the SAME model and carries on (account-switch@1, framework/spec/ACCOUNT-SWITCH.md;
  # `claude-workers.mjs switch`), at most once per saved account. No account with the model left: the run parks as
  # waiting-for-account and the watchdog's retry pass resumes it. AXF_ACCOUNT_SWITCH=off = no switching at all: the
  # older "next worker on a usage limit" path is gone (one credit checker, Dec 1 2026). Only a dead login still moves a
  # worker's run to the next worker, or AI keys switches the shared login (AXF_ACCOUNT_SWITCHES, 3).
  # the hard limit, right before claude starts: wait for a place whatever the queue says (never N+1 at once)
  # (exit 3 = still full after a day: not started; any other failure is a broken gate: say so and start, the enforcer still counts)
  gate_ok=1 st=0
  if [[ -n "$no_account" ]]; then gate_ok="" st=75; printf 'Not started: %s.\n' "$no_account" | tee "$log"; build_note "Not started: $no_account"; fi
  if [[ -n "$slot_missing" ]]; then gate_ok="" st=3; printf 'Not started: %s.\n' "$slot_missing" | tee "$log"; build_note "Not started: $slot_missing"; fi
  if [[ -z "$inner_skip_still" ]] && command -v node >/dev/null && [[ -f "$DISPATCH" ]]; then   # waited in a queue: is its build still Queued?
    # by name / brief only: a tmux server keeps the AXF_BUILD_ID of whichever launch started it in its global env
    still_line="$(env -u AXF_BUILD_ID node "$DISPATCH" still --name "$name" --brief "$brief" 2>&1)"
    if (( $? == 3 )); then gate_ok="" st=3; printf 'Not started: %s\n' "${still_line#refused: }" | tee "$log"; fi
  fi
  if [[ -n "$gate_ok" ]] && limit_on; then
    node "$LIMIT_JS" admit --mode run --session "$(tmux display-message -p '#S' 2>/dev/null || echo "axf-${name:-run}")" --pid "$$" --wait >/dev/null; g_st=$?
    if (( g_st == 3 )); then gate_ok="" st=3; printf 'Not started: the VPS hard build limit stayed full for a day.\n' | tee "$log"
    elif (( g_st != 0 )); then printf '\033[33m# build-limit: the hard-limit gate failed (exit %s); starting\033[0m\n' "$g_st"; fi
  fi
  switches=0 max_switches="${AXF_ACCOUNT_SWITCHES:-3}" sw_cap="" waiting_for_account=""
  run_build=""   # the orchestrator build of this run: its meter (start tokens, cost) is grouped under it
  read -r _ run_build < <(node "$HERE/../framework/cli/build-priority.mjs" slot --name "$name" --brief "$brief" 2>/dev/null) || true
  # killed from outside (tmux kill-session = HUP, kill = TERM): end the run's pipeline, leave the evidence, then go.
  # The pipeline runs in the background and is waited for: bash runs a trap only after a foreground command returns, and
  # nothing in the pipeline gets the pane's HUP, so a quiet claude kept running after its session was killed, held a
  # hard build-limit place and kept this pane alive (Nov 20 2026: test stand-ins from deleted /tmp/axf-limit-* folders).
  run_pid=""
  on_kill() {   # $1 = exit code, $2 = signal name
    trap '' HUP TERM
    if [[ -n "$run_pid" ]]; then pkill -"$2" -P "$run_pid" 2>/dev/null; kill -"$2" "$run_pid" 2>/dev/null; fi
    record_run_end "$1" "$2"; exit "$1"
  }
  [[ -n "$gate_ok" ]] && trap 'on_kill 129 HUP' HUP && trap 'on_kill 143 TERM' TERM
  # The prompt reaches claude on stdin from a file, never as one argv string: Linux refuses a single argument over
  # 128 KB (MAX_ARG_STRLEN) with E2BIG, and a big brief crashed the launch before claude started (Nov 17 2026).
  prompt_file="$(mktemp "${TMPDIR:-/tmp}/axf-brief.XXXXXX")"
  trap 'rm -f "$prompt_file"; [[ -n "$heavy_dir" ]] && rm -rf "$heavy_dir"' EXIT
  while [[ -n "$gate_ok" ]]; do
    printf '%s' "$prompt" > "$prompt_file"   # again each round: an account switch adds a line
    if command -v node >/dev/null; then
      ses="$(tmux display-message -p '#S' 2>/dev/null || echo "axf-${name:-run}")"; meter=()
      hdir_ready && meter=(--meter "$HDIR/$ses.meter.json" --chain "$HDIR/$ses.chain.json" --session "$ses" --name "$name" --agent "$agent" --model "$model" --build "${run_build:-}")
      ( claude -p "$@" --output-format stream-json --verbose < "$prompt_file" 2>&1 | tee "$raw" | { [[ -n "$agent_line" ]] && printf '%s\n' "$agent_line"; [[ -n "$login_line" ]] && printf '%s\n' "$login_line"; [[ -n "$key_line" ]] && printf '%s\n' "$key_line"; [[ -n "$ctx_line" ]] && printf '%s\n' "$ctx_line"; node "$HERE/claude-stream.mjs" "${meter[@]}"; } | tee "$log"; exit "${PIPESTATUS[0]}" ) &
    else
      ( claude -p "$@" < "$prompt_file" 2>&1 | { [[ -n "$agent_line" ]] && printf '%s\n' "$agent_line"; [[ -n "$login_line" ]] && printf '%s\n' "$login_line"; [[ -n "$key_line" ]] && printf '%s\n' "$key_line"; cat; } | tee "$log"; exit "${PIPESTATUS[0]}" ) &
    fi
    run_pid=$!
    wait "$run_pid"; st=$?   # claude's exit code (the subshell exits with it); a trapped HUP / TERM interrupts the wait
    run_pid=""
    # vps-reaper@1: the reaper closed a run whose result was already in (its log ended "■ done", nothing left running):
    # that is a clean finish, not a crash. The marker is written just before the kill; an old one never counts.
    if (( st != 0 )) && [[ -n "$(find .axf-reaped.json -mmin -5 2>/dev/null)" ]] && grep -q '"kind":"phase-done"' .axf-reaped.json 2>/dev/null; then st=0; fi
    rm -f .axf-reaped.json 2>/dev/null
    # usage left on this account (the run's last rate_limit_event) and, on a limit or a dead login, the account is
    # marked out until its real reset, whichever path launched it (an asked-for account included)
    hit="" limit_line="" lim_kind=""
    if [[ -f "$WORKERS_JS" && -n "${login_account:-}" ]] && command -v node >/dev/null; then
      [[ -f "$raw" ]] && node "$WORKERS_JS" usage "$login_account" --raw "$raw" >/dev/null 2>&1
      hit="$(node "$WORKERS_JS" hit --log "$log" --exit "$st" 2>/dev/null)"
      # account-switch@1: out of credit or a usage limit (framework/core/claude-limit-detect.mjs reads the run's own lines)
      if [[ "${AXF_ACCOUNT_SWITCH:-on}" != off ]]; then
        lim_kind="$(node "$WORKERS_JS" classify --exit "$st" --log "$log" ${raw:+--raw "$raw"} 2>/dev/null | grep -xE 'credits|usage-limit' | head -1)"
      fi
      # one credit checker (Dec 1 2026): a credit or usage limit is read by the classifier above and marked by `switch`
      # only. Words in the log that the classifier does not call a limit bench nobody, and with the switch path off no
      # usage limit is marked here either. A dead login is not a credit matter: it is marked out the workers' way.
      [[ "$hit" == usage && -z "$lim_kind" ]] && hit=""
      [[ "$hit" == auth && -z "$lim_kind" ]] && limit_line="$(node "$WORKERS_JS" limit "$login_account" --kind auth --log "$log" ${raw:+--raw "$raw"} 2>&1)"
    fi
    if [[ -n "$lim_kind" ]]; then
      # Account switch on a limit (framework/spec/ACCOUNT-SWITCH.md): the run moves to the next account that has the
      # SAME model (subscriptions first; an API account only with overflow on) and carries on in this session. "$@" is
      # never touched, so the relaunch has the same --model. No account with the model: the job waits (exit 6).
      ses="$(tmux display-message -p '#S' 2>/dev/null || echo "axf-${name:-run}")"
      gone="$login_account"
      # a run launched without --model runs the account's default: the router's word for that is opus (normJob)
      sw_model="${model:-${AXF_MODEL:-opus}}"
      if [[ -z "$sw_cap" ]]; then   # the loop is capped at the number of saved accounts (AXF_ACCOUNT_SWITCHES overrides; 0 = off)
        sw_cap="${AXF_ACCOUNT_SWITCHES:-$(node "$WORKERS_JS" status --json 2>/dev/null | node -e 'let t="";process.stdin.on("data",(d)=>t+=d).on("end",()=>{try{console.log(JSON.parse(t).accounts.length)}catch{console.log(3)}})' 2>/dev/null)}"
        [[ "$sw_cap" =~ ^[0-9]+$ ]] || sw_cap=3
      fi
      if (( switches >= sw_cap )); then
        build_note "Account $gone hit its limit ($lim_kind) and this run already switched $switches time(s), once per account: it stopped here"
        printf '\n\033[1m── %s hit its limit; every account was tried (%s switches) ──\033[0m\n' "$gone" "$switches"; break
      fi
      sw_out="$(node "$WORKERS_JS" switch "$ses" --kind "${AXF_JOB_KIND:-build-step}" --from "$gone" --model "$sw_model" --why "$lim_kind" --log "$log" ${raw:+--raw "$raw"} \
        --build "${run_build:-${AXF_SWITCH_BUILD:-}}" ${AXF_STEP_ID:+--step "$AXF_STEP_ID"} ${tried_workers:+--exclude "$tried_workers"} --session "$ses" --by "${AXF_SWITCH_BY:-launcher}" 2>&1)"; sw_st=$?
      sw_to="$(grep -xE '[a-z0-9][a-z0-9-]{0,31}' <<<"$sw_out" | tail -1)"
      if (( sw_st == 0 )) && [[ -n "$sw_to" ]]; then
        printf '\n\033[1m── %s hit its limit (%s): moving to %s on the same model (%s) ──\033[0m\n' "$gone" "$lim_kind" "$sw_to" "$sw_model"
        event session-part "$ses"
        # the relaunch is wanted: say so before it starts (expected-state@1), so the watchdog leaves it alone
        if [[ -n "$run_build" && -f "$HERE/expected-state/expected-state.mjs" && "${AXF_EXPECTED_STATE_GATE:-on}" != off ]]; then
          node "$HERE/expected-state/expected-state.mjs" launch "$run_build" --why "account switch: $gone hit its limit ($lim_kind); $ses resumes on $sw_to with the same model ($sw_model)" --source dispatcher >/dev/null 2>&1 || true
        fi
        tried_workers="${tried_workers:+$tried_workers,}$gone,$sw_to"
        release_login; own_login "$sw_to"; on_worker=1
        build_note "Account $gone hit its limit ($lim_kind): the run moved to $sw_to, same model ($sw_model)"
        node "$HERE/../framework/cli/crew-say.mjs" accounts blocked "Account $gone hit its limit ($lim_kind). Moved ${name:-the run} to $sw_to, same model ($sw_model)." --ref "${name:-run}" >/dev/null 2>&1 || true
        [[ "$prompt" == *"An account limit cut off an earlier run of this brief."* ]] || prompt="$prompt"$'\n\n'"An account limit cut off an earlier run of this brief. Read the worktree and the build's ticked steps first, and carry on from there instead of starting over."
        switches=$((switches + 1))
        continue
      fi
      if (( sw_st == 6 )); then   # no account has the model left: parked, resumed by the watchdog's retry pass
        waiting_for_account="${sw_out#wait }"
        printf '\n\033[1m── %s hit its limit (%s) and no account has %s left: waiting for an account ──\033[0m\n%s\n' "$gone" "$lim_kind" "$sw_model" "$waiting_for_account"
        build_note "Waiting for an account: $gone hit its limit ($lim_kind) and no account has $sw_model left (${waiting_for_account}). It resumes by itself when one frees up; the model stays $sw_model."
        node "$HERE/../framework/cli/crew-say.mjs" accounts blocked "Account $gone hit its limit ($lim_kind) and no account has $sw_model left: ${name:-the run} waits for an account." --ref "${name:-run}" >/dev/null 2>&1 || true
        if [[ "${AXF_SURFACE:-}" == autofixer && -n "${AXF_AUTOFIX_RUN:-}" ]]; then   # the Autofixer's own record says why it stopped
          node "$HERE/../apps/console-web/plugins/pipeline-autofixer/autofixer.mjs" task note "Waiting for an account: $gone hit its limit ($lim_kind) and no account has $sw_model left (${waiting_for_account}). The run resumes on $sw_model when one frees up." --append >/dev/null 2>&1 || true  # axf-plugin:pipeline-autofixer
        fi
        (( st == 0 )) && st=75   # a limit is never a clean finish
        break
      fi
      printf '\033[33m# account switch did not run (exit %s): %s\033[0m\n' "$sw_st" "${sw_out##*$'\n'}"
      break
    fi
    (( switches < max_switches )) || break
    if [[ -n "$on_worker" ]]; then   # a worker's run moves to the next worker; the console's account stays where it is
      [[ -n "$hit" ]] || break
      ses="$(tmux display-message -p '#S' 2>/dev/null || echo "axf-${name:-run}")"
      gone="$login_account"
      printf '\n\033[1m── worker %s: %s ──\033[0m\n' "$gone" "$limit_line"
      event session-part "$ses"
      wait_for_worker "$tried_workers"
      if [[ -z "$worker" ]]; then
        build_note "Worker $gone stopped ($hit) and no worker is left: the run stopped here"
        node "$HERE/../framework/cli/crew-say.mjs" accounts failed "Account $gone stopped ($hit) and no account is left to take over: ${name:-the run} stopped." --ref "${name:-run}" >/dev/null 2>&1 || true  # group chat, as the accounts section's owner
        printf 'No worker account left to take over.\n'; break
      fi
      tried_workers="$tried_workers,$worker"
      release_login; own_login "$worker"
      build_note "Worker $gone stopped ($hit): the run moved to $worker"
      node "$HERE/../framework/cli/crew-say.mjs" accounts blocked "Account $gone stopped ($hit). Moved ${name:-the run} to $worker." --ref "${name:-run}" >/dev/null 2>&1 || true
      prompt="$prompt"$'\n\n'"An account limit cut off an earlier run of this brief. Read the worktree and the build's ticked steps first, and carry on from there instead of starting over."
      switches=$((switches + 1))
      continue
    fi
    tail -n 40 "$log" 2>/dev/null | grep -qiE "hit your (weekly |daily |session |5-hour )?limit|usage limit reached|out of credits|credit balance is too low" || break
    if [[ -n "$build_pick" ]]; then   # one build account: no other account takes over, and the console stays on it
      build_note "The one build account $build_pick hit its limit: the run stopped here (every other account is off for builds)"
      printf '\n\033[1m── %s hit its limit; it is the one build account, so no other account takes over ──\033[0m\n' "$build_pick"; break
    fi
    sw_js="$HERE/../apps/console-web/plugins/ai-keys/switch.mjs"  # axf-plugin:ai-keys
    command -v node >/dev/null && [[ -f "$sw_js" ]] || break
    printf '\n\033[1m── this Claude account hit its limit: switching accounts ──\033[0m\n'
    sw="$(node "$sw_js" --reason "headless build ${name:-run} hit its limit" 2>&1)" || { printf '%s\n' "$sw"; break; }
    printf '%s · starting again\n\n' "$sw"
    node "$HERE/../framework/cli/crew-say.mjs" accounts done "The Claude account hit its limit during ${name:-a run}: switched accounts and started it again." --ref "${name:-run}" >/dev/null 2>&1 || true
    [[ -n "$login_dir" ]] && { release_login; own_login live; }   # the run's copy follows the switch AI keys wrote
    switches=$((switches + 1))
  done
  [[ -n "$gate_ok" ]] && record_run_end "$st"   # first, before anything that could be cut short
  [[ -n "${mcp:-}" ]] && rm -f "$mcp"
  [[ -n "${ctx_dir:-}" && -d "$ctx_dir" ]] && rm -rf "$ctx_dir"
  # per-build start tokens and cost: one note on the build (every build view shows its notes)
  if command -v node >/dev/null && [[ -f "$CTX_JS" ]] && hdir_ready; then
    run_sum="$(node "$CTX_JS" summary --meter "$HDIR/$(tmux display-message -p '#S' 2>/dev/null || echo "axf-${name:-run}").meter.json" 2>/dev/null)"
    [[ -n "$run_sum" ]] && build_note "$run_sum"
  fi
  release_login   # the build's own login copy goes with the session
  [[ -n "$on_worker" ]] && release_worker   # its slot on that account frees for the next job
  [[ -n "$wl" ]] && kill "$wl" 2>/dev/null   # the session ended: its previews stop and leave the registry
  printf '\n\033[1m── finished (exit %s) · log: %s/%s ──\033[0m\n' "$st" "$(pwd)" "$log"
  # how the run ended, for the dispatcher: a clean exit = its phase is done (the store confirms it: a phase with steps
  # still open lands in Pending as stopped), SIGINT / SIGTERM = stopped on purpose, anything else = a crash
  case "$st" in 0) exit_kind=phase-done ;; 130|143) exit_kind=stopped ;; *) exit_kind=crash ;; esac
  end_session="$(tmux display-message -p '#S' 2>/dev/null || echo "axf-${name:-run}")"
  event session-end "$end_session" "$st" "$exit_kind"
  if [[ -n "$on_worker" ]]; then
    worker_note="$(node "$WORKERS_JS" note "$(tmux display-message -p '#S' 2>/dev/null || echo "axf-${name:-run}")" 2>/dev/null)"
    [[ -n "$worker_note" ]] && build_note "$worker_note"
  fi
  # Nobody attached (the usual headless run): close ~2 min after claude exits, logs stay. Someone watching keeps the
  # old wait for Enter (up to a day). Finished sessions piling up used to block the cap and the queue (Nov 1 2026).
  session_now="$(tmux display-message -p '#S' 2>/dev/null || true)"
  clients=0; [[ -n "$session_now" ]] && clients="$(tmux list-clients -t "=$session_now" 2>/dev/null | wc -l)"
  close=120; (( clients > 0 )) && close=86400
  if [[ -n "$slot" ]] && slots_on; then   # finished = the slot is free now
    node "$SLOTS" finish "$slot" --exit "$st" >/dev/null 2>&1 || true
    if (( clients == 0 )); then close="$(node "$SLOTS" get closeFinishedAfterSec 2>/dev/null || echo 120)"; [[ "$close" =~ ^[0-9]+$ ]] || close=120; fi
  fi
  # a dispatcher build: tell the pipeline now that the slot is free (pipeline-step-exit.sh: the record under the dispatcher's lock): the
  # run ends at once and a requeued build's next phase starts without waiting for the cron tick. Detached and in a clean
  # environment (this session's AXF_BUILD_ID / AXF_SESSION / TMUX must not leak into the next launch); the cron tick's
  # checkEnds() reads the same session-end event when this call can't run.
  if [[ "${AXF_SURFACE:-}" == pipeline && -n "${AXF_BUILD_ID:-}" && "${AXF_PIPELINE_EXIT:-on}" != off && -f "$PIPE_JS" ]] && command -v node >/dev/null; then
    pexit_env=(PATH="$PATH" HOME="$HOME")
    for v in AXF_PIPELINE_LOCK AXF_PIPELINE_TICK_WAITING AXF_PIPELINE_EXIT_SPOOL AXF_HEADLESS_DIR AXF_CLAUDE_ACCOUNTS AXF_CLAUDE_WORKERS AXF_ACCOUNT_SWITCH_DIR AXF_ACCOUNT_SWITCH AXF_ACCOUNT_NOTIFY AXF_SLOTS_DIR AXF_BUILD_PROFILE; do [[ -n "${!v:-}" ]] && pexit_env+=("$v=${!v}"); done
    pexit_log="${AXF_PIPELINE_EXIT_LOG:-/var/log/axf-pipeline.log}"; [[ -w "$(dirname "$pexit_log")" ]] || pexit_log="$HDIR/pipeline-exit.log"
    step_log="$log"; [[ "$step_log" == /* ]] || step_log="$(pwd)/$log"
    pexit_env+=("AXF_PIPELINE_EXIT_LOG=$pexit_log" "AXF_STEP_LOG=$step_log")
    # pipeline-step-exit.sh: the record under the lock (short waits, retries, a spool file when the lock stays busy: never
    # a failed step), then the slow part (exit-post) detached with the lock released, logged to this step's log
    ( cd "$HERE/.." && setsid env -i "${pexit_env[@]}" bash "$HERE/pipeline-step-exit.sh" "$AXF_BUILD_ID" --session "$end_session" --exit "$st" --kind "$exit_kind" ${AXF_BUILD_PHASE:+--phase "$AXF_BUILD_PHASE"} ${AXF_BUILD_STEP:+--step "$AXF_BUILD_STEP"} ${hit:+--hit "$hit"} ${login_account:+--account "$login_account"} --by headless >> "$pexit_log" 2>&1 < /dev/null & )
  fi
  # a hand build: its record hears how the session ended (clean = over to the lander, stopped = archived, else failed).
  # Detached and in a clean environment, like the dispatcher's exit call; the dispatcher's tick sweeps it when this
  # call can't run.
  if hand_on; then
    hexit_env=(PATH="$PATH" HOME="$HOME")
    for v in AXF_HEADLESS_DIR AXF_BUILD_PROFILE AXF_BUILDS_STORE AXF_BUILDS_LIVE AXF_BUILDS_EXPORT AXF_BUILD_HOOKS AXF_DATA_DIR AXF_SHIPPED AXF_CREW_SAY AXF_HAND_GIT AXF_HAND_AHEAD AXF_FIX_BUILD AXF_FIX_BRANCH; do [[ -n "${!v:-}" ]] && hexit_env+=("$v=${!v}"); done
    # its own session (setsid: it outlives this one), and known by pid so the wait below starts from its verdict
    ( cd "$HERE/.." && exec setsid env -i "${hexit_env[@]}" node "$HAND_JS" exit --name "$name" --session "$end_session" --exit "$st" --kind "$exit_kind" --by headless >> "$HDIR/hand-build.log" 2>&1 < /dev/null ) &
    hexit_pid=$!
    # stopped by hand: that exit call archives the build, so this session closes now, before the record says so
    [[ "$exit_kind" == stopped ]] && { close=0; printf 'Stopped by hand: its build is archived, so this session closes now.\n'; }
  fi
  [[ -n "$slot_missing" ]] && close=0   # never started, and on no slot: nothing to keep open
  if (( close > 0 )); then
    # the hand build's record first hears how the run ended (it may close the build: nothing to land = archived)
    if [[ -n "${hexit_pid:-}" ]]; then for _ in $(seq 1 $(( ${AXF_HAND_EXIT_WAIT:-60} * 5 ))); do kill -0 "$hexit_pid" 2>/dev/null || break; sleep 0.2; done; fi
    close_wait "$end_session" "$close" "$clients"
  fi
  [[ -n "$slot" ]] && slots_on && node "$SLOTS" release "$slot" --exit "$st" >/dev/null 2>&1
  exit "$st"
fi

slug="$(printf '%s' "${name:-run}" | tr -c 'A-Za-z0-9._-' '-' | sed 's/^-*//; s/-*$//' | cut -c1-48)"
# a step session: axf-<build>--<step> (the build part shortened so the step always fits); the inner run gets it as is
if [[ -n "$step" && "$slug" != *"--$step" ]]; then slug="$(printf '%s' "$slug" | cut -c1-$(( 46 - ${#step} )))--$step"; fi
session="axf-${slug:-run}"
# axHub 109: the build's name, sent as X-Axhub-Session (letters, digits, . _ - only; at most 48 here, 60 on the hub).
export AXF_SESSION="${AXF_SESSION:-${slug:-run}}"
[[ "$AXF_SESSION" =~ ^[A-Za-z0-9][A-Za-z0-9._:-]{0,59}$ ]] || AXF_SESSION="${slug:-run}"
AGENT_JOB="$HERE/../framework/cli/agent-job.mjs"  # axf-plugin:agent-swarm
if [[ -z "$queued" && -z "${AXF_AGENT_BOOKED:-}" && "${AXF_AGENT_BOOK:-on}" != off ]] && command -v node >/dev/null && [[ -f "$AGENT_JOB" ]]; then  # axf-plugin:agent-swarm
  agent_id="" agent_name="" agent_run=""  # axf-plugin:agent-swarm
  booked="$(node "$AGENT_JOB" book --name "$slug" ${AXF_AGENT:+--agent "$AXF_AGENT"} --job "${AXF_AGENT_JOB:-feature-build}" --cwd "$(pwd)" --log "$log" ${AXF_MODEL:+--model "$AXF_MODEL"} --sh 2>&1)"  # axf-plugin:agent-swarm
  line="$(grep -E '^agent_id=[a-z0-9-]+ agent_name="[A-Za-z0-9 '"'"'._-]*" agent_run=[A-Za-z0-9._-]+$' <<<"$booked" | tail -1)"  # axf-plugin:agent-swarm
  if [[ -n "$line" ]]; then eval "$line"  # axf-plugin:agent-swarm
  elif grep -q 'no console plugin provides agent-jobs@1' <<<"$booked"; then echo "claude-headless: agent swarm not installed; starting unbooked" >&2  # axf-plugin:agent-swarm
  elif [[ -n "$no_slot" ]]; then echo "claude-headless: no agent booked (${booked##*$'\n'}); starting unbooked (outside the slots)" >&2  # axf-plugin:agent-swarm
  else echo "claude-headless: not started, no agent booked: ${booked##*$'\n'}" >&2; exit 3; fi  # axf-plugin:agent-swarm
  if [[ -n "$agent_id" ]]; then  # axf-plugin:agent-swarm
    export AXF_AGENT="$agent_id" AXF_AGENT_NAME="$agent_name" AXF_AGENT_BOOKED="$agent_run"  # axf-plugin:agent-swarm
    agent="$agent_name"  # axf-plugin:agent-swarm
    echo "booked on $agent_name ($agent_id)"  # axf-plugin:agent-swarm
  fi  # axf-plugin:agent-swarm
fi  # axf-plugin:agent-swarm
[[ -n "${AXF_AGENT:-}" && "$slug" != "${AXF_AGENT}-"* ]] && session="axf-${slug}--${AXF_AGENT}"  # axf-plugin:agent-swarm
limit_res=""
if [[ -z "$queued" ]] && limit_on; then   # the hard limit: refuse a new launch once N builds run on the VPS
  lverdict="$(node "$LIMIT_JS" admit --mode launch --session "$session" --name "$slug" --pid "$$" 2>&1)"; l_st=$?
  if (( l_st == 3 )); then echo "claude-headless: $lverdict" >&2; echo "$lverdict"; exit 3; fi
  [[ "$lverdict" =~ ^res=(bl-[a-z0-9-]+) ]] && limit_res="${BASH_REMATCH[1]}"
fi
if [[ -n "$queued" ]]; then   # the background waiter: hold until the queue hands this run a slot
  slots_on || exit 0
  node "$SLOTS" wait "$queued" --pid "$$" || { echo "claude-headless: $queued left the queue (cancelled); not starting"; exit 0; }
  slot="$queued"
elif slots_on; then
  node "$SLOTS" sweep >/dev/null 2>&1 || true   # close finished sessions first: they don't hold a slot
  slot_id="" slot_started=1 slot_pos=0 slot_reason=none
  # the build's priority tag (framework/cli/build-priority.mjs) sets its place in line; an explicit --priority beats it
  slot_build=""
  read -r tag_level slot_build < <(node "$HERE/../framework/cli/build-priority.mjs" slot --name "$slug" --brief "$brief" 2>/dev/null) || true
  [[ -z "$priority" && -n "${tag_level:-}" ]] && priority="$tag_level"
  eval "$(node "$SLOTS" enqueue --name "$slug" --kind headless ${priority:+--priority "$priority"} ${slot_build:+--build "$slot_build"} ${step:+--step "$step"} --pid "$$" --cwd "$(pwd)" --sh 2>/dev/null | grep -E '^slot_id=[A-Za-z0-9-]+ slot_started=[01] slot_pos=[0-9]+ slot_reason=[a-z]+$')"
  if [[ "$slot_reason" == notqueued ]]; then   # only Queued builds take slots
    [[ -n "$limit_res" ]] && node "$LIMIT_JS" release "$limit_res" >/dev/null 2>&1
    echo "claude-headless: refused: this build is not Queued (only a Queued build takes a slot)" >&2; echo "refused: this build is not Queued (only a Queued build takes a slot)"; exit 3
  fi
  if [[ -z "$slot_id" ]]; then   # no slot, no session: the slots engine gave no answer
    [[ -n "$limit_res" ]] && node "$LIMIT_JS" release "$limit_res" >/dev/null 2>&1
    echo "claude-headless: refused: no agent slot (agent-slots.mjs enqueue gave none); a session runs only on a slot" >&2; echo "refused: no agent slot (agent-slots.mjs enqueue gave none); a session runs only on a slot"; exit 3
  fi
  if [[ -n "$slot_id" && "$slot_started" == 0 ]]; then
    ${SETSID:-$(command -v setsid)} nohup bash "$HERE/claude-headless.sh" --queued "$slot_id" --name "$name" --agent "$agent" ${account:+--account "$account"} ${step:+--step "$step"} --brief "$brief" --log "$log" -- "$@" > .axf-queue.log 2>&1 &
    why=""; [[ "$slot_reason" == memory ]] && why=", waiting for free memory"
    [[ -n "$limit_res" ]] && node "$LIMIT_JS" release "$limit_res" >/dev/null 2>&1
    echo "queued at position $slot_pos ($slot_id$why) in $(pwd): starts by itself when a slot frees"
    exit 0
  fi
  slot="$slot_id"
fi
if ! command -v tmux >/dev/null; then
  login_session="$session"; own_login "${account:-active}"
  github_key_drop; eval "$(github_key_lines)"   # nothing here shows on a command line: the lines are sourced in this shell
  heavy_wrapper "$session"
  ctx_plan "$session"; [[ -n "$brief_only" ]] && set -- "$@" "${ctx_args[@]}"
  repull_main
  fb_prompt="$(cat "$brief")"; [[ -n "$brief_only" && -n "$ctx_rules" && -f "$ctx_rules" ]] && fb_prompt="$fb_prompt"$'\n\n'"$(cat "$ctx_rules")"
  # the copy is released when that claude exits (a small watcher, since nothing else stays behind to do it); the prompt
  # goes on stdin from a file (an argv string over 128 KB is E2BIG), removed when claude exits
  [[ -n "$repull_first" ]] && fb_prompt="$repull_first"$'\n\n'"$fb_prompt"
  fb_file="$(mktemp "${TMPDIR:-/tmp}/axf-brief.XXXXXX")"; printf '%s' "$fb_prompt" > "$fb_file"
  nohup bash -c 'claude -p "${@:4}" < "$3" > "$2" 2>&1; st=$?; rm -f "$3"; [ -n "${AXF_HEAVY_DIR:-}" ] && rm -rf "$AXF_HEAVY_DIR"; [ -n "$1" ] && node "'"$LOGIN_JS"'" release --dir "$PWD" --session "'"$login_session"'" >/dev/null 2>&1; exit $st' _ "$login_dir" "$log" "$fb_file" "$@" &
  [[ -n "$slot" ]] && slots_on && node "$SLOTS" bind "$slot" --pid "$!" >/dev/null 2>&1
  echo "started pid $! in $(pwd) (tmux missing: the console can't show it)"
  exit 0
fi
# One live session per build (framework/cli/build-lock.mjs, Nov 13 2026): a build launch never opens a second tmux
# session beside a live one (axf-<build>*, or a claude pid in this worktree); other runs keep the -HHMMSS rename.
# A Pipeline 2.0 step (AXF_BUILD_STEP) asks about its own step only: the build's other steps run beside it on purpose.
LOCK_CLI="$HERE/../framework/cli/build-lock.mjs"
if [[ -n "${AXF_BUILD_ID:-}" ]] && command -v node >/dev/null && [[ -f "$LOCK_CLI" ]]; then
  lverdict="$(node "$LOCK_CLI" check "$AXF_BUILD_ID" ${AXF_BUILD_STEP:+--step "$AXF_BUILD_STEP"} --dir "$(pwd)" --no-lock 2>&1)"; l_st=$?
  # refused: give back the agent slot AND the hard-limit place this launch reserved (a leaked reservation held a build
  # place for reserveSec after every refusal: Nov 20 2026, two refused retries a minute kept a step out of a free place)
  if (( l_st == 3 )); then echo "claude-headless: $lverdict" >&2; echo "$lverdict"; [[ -n "$slot" ]] && slots_on && node "$SLOTS" release "$slot" --exit 3 >/dev/null 2>&1; [[ -n "$limit_res" ]] && node "$LIMIT_JS" release "$limit_res" >/dev/null 2>&1; exit 3; fi
fi
# Root cause gate (expected-state-cause@1): a launcher the expected-state watchdog stopped for starting this same build or
# session is refused until its block is cleared (deploy/expected-state/watchdog.mjs clear) or the thing is put on the
# expected-state list. Prints the launcher, stamped on the session below so the watchdog knows who started it.
# AXF_EXPECTED_STATE_GATE=off skips it; a gate that cannot answer never stops the launch.
WD_JS="$HERE/expected-state/watchdog.mjs"; launcher_key=""
if [[ "${AXF_EXPECTED_STATE_GATE:-on}" != off ]] && command -v node >/dev/null && [[ -f "$WD_JS" ]]; then
  gverdict="$(timeout 30 node "$WD_JS" gate --pid "$$" --session "$session" ${AXF_BUILD_ID:+--build "$AXF_BUILD_ID"} 2>/dev/null)"; g_st=$?
  if (( g_st == 3 )); then echo "claude-headless: $gverdict" >&2; echo "$gverdict"; [[ -n "$slot" ]] && slots_on && node "$SLOTS" release "$slot" --exit 3 >/dev/null 2>&1; [[ -n "$limit_res" ]] && node "$LIMIT_JS" release "$limit_res" >/dev/null 2>&1; exit 3; fi
  (( g_st == 0 )) && launcher_key="$(printf '%s' "$gverdict" | tail -1)"
fi
# Open-build check (build-id@1): on the tmux server the expected-state watchdog watches, a session runs only for a build
# with a build ID that is not complete. Asked here, before the session exists, so a launch for anything else is refused
# with exit 3 instead of started, stopped by the watchdog a pass later and its launcher blocked (Dec 4 2026: a launcher
# test opened axf-switchtest-two-<pid> on the VPS's server). No environment switch turns it off on that server,
# AXF_EXPECTED_STATE_GATE=off included: a run that must not be judged (a test) uses a tmux server of its own
# (TMUX_TMPDIR, deploy/test/private-tmux.sh), which the watchdog never sees. A hand build gets its record right after
# the session starts, so it is asked after that. A check that cannot answer (no node, no builds store) never stops
# the launch. AXF_EXPECTED_STATE_SHARED_SOCKET names the watched socket (default /tmp/tmux-<uid>/default).
# (open_build_check itself is defined beside hand_on above: the finished wait of the inner run asks it too.)
refuse_no_build() {   # $1 = session
  local msg="refused: $ob_verdict. A session runs only for a build with a build ID that is not complete (node deploy/expected-state/expected-state.mjs check session $1)"
  echo "claude-headless: $msg" >&2; echo "$msg"
  [[ -n "$slot" ]] && slots_on && node "$SLOTS" release "$slot" --exit 3 >/dev/null 2>&1
  [[ -n "$limit_res" ]] && node "$LIMIT_JS" release "$limit_res" >/dev/null 2>&1
  exit 3
}
if ! hand_on; then open_build_check "$session" || refuse_no_build "$session"; fi
tmux has-session -t "=$session" 2>/dev/null && session="$session-$(date +%H%M%S)"
envs=()   # tmux starts the command in its server's environment: pass what the run needs explicitly
for v in PATH HOME AXF_BUILD_LIMIT AXF_BUILD_SLICE AXF_BUILD_LIMIT_ONLY AXF_BUILD_LIMIT_POLL AXF_SURFACE AXF_MODEL AXF_AGENT AXF_AGENT_NAME AXF_AGENT_BOOKED AXF_HEADLESS_DIR AXF_ADOPT_CHANGE AXF_CLAUDE_AUTH AXF_SESSION AXHUB_URL AXF_SLOTS AXF_SLOTS_DIR AXF_SLOTS_PREFIX AXF_SLOTS_HOST AXF_WATCH_LIVE AXF_CLAUDE_ACCOUNT AXF_OWN_LOGIN AXF_CLAUDE_ACCOUNTS AXF_CLAUDE_HOME AXF_CLAUDE_GLOBAL AXF_CLAUDE_SEEN AXF_LOGIN_NOTE AXF_WORKERS AXF_CLAUDE_WORKERS AXF_ACCOUNT_SWITCH_DIR AXF_ACCOUNT_SWITCH AXF_ACCOUNT_SWITCHES AXF_ACCOUNT_NOTIFY AXF_ACCOUNT_NOTIFY_CMD AXF_JOB_KIND AXF_SWITCH_BY AXF_SWITCH_BUILD AXF_AUTOFIX_RUN AXF_WORKER_POLL AXF_WORKERS_ALIVE AXF_BUILD_PROFILE AXF_JOB_TYPE AXF_BUILD_PHASE AXF_PIPELINE_EXIT AXF_PIPELINE_LOCK AXF_STEP_ID AXF_MAIN_REPULL AXF_FIX_BUILD AXF_FIX_BRANCH AXF_HAND_BUILDS AXF_HAND_JS AXF_HAND_EXIT_WAIT AXF_CLOSE_POLL AXF_EXPECTED_STATE_SHARED_SOCKET AXF_EXPECTED_STATE_BUILDS AXF_EXPECTED_STATE_DIR AXF_GITHUB_KEY AXF_GITHUB_BROKER AXF_GITHUB_APP_DIR AXF_ROOT; do
  [[ -n "${!v:-}" ]] && envs+=(-e "$v=${!v}")
done
envs+=(-e "AXF_BUILD_ID=${AXF_BUILD_ID:-}")   # always set: never the tmux server's stale value from an older launch
# the Pipeline 2.0 step: the exit call (pipeline.mjs exit --step) needs it, or the step's clean end is never recorded and
# the watchdog fails a finished step as "session gone" (Nov 20 2026: s1 relaunched 18 times). Always set, like the id.
envs+=(-e "AXF_BUILD_STEP=${AXF_BUILD_STEP:-}")
# Secrets go through a private file, not tmux's command line: git auth (GIT_CONFIG_COUNT/KEY_n/VALUE_n, which tmux
# never passed before, so pushes from a headless build failed) and the axHub token (env, else the console's env file).
secret="$(umask 077; mktemp "${TMPDIR:-/tmp}/axf-headless-env-XXXXXX")"
{
  for v in $(compgen -e | grep -E '^GIT_CONFIG_(COUNT|KEY_[0-9]+|VALUE_[0-9]+|PARAMETERS)$'); do printf 'export %s=%q\n' "$v" "${!v}"; done
  tok="${AXHUB_TOKEN:-}"
  if [[ -z "$tok" && -r /opt/axf/.axf-console/env ]]; then tok="$(sed -n 's/^AXHUB_TOKEN=//p' /opt/axf/.axf-console/env | head -1 | tr -d '"'"'"'\r')"; fi
  [[ -n "$tok" ]] && printf 'export AXHUB_TOKEN=%q\n' "$tok"
  github_key_lines   # after the forwarded git config: the session's own key, and git auth that asks the broker
} > "$secret"
tmux new-session -d -s "$session" -x 200 -y 50 -c "$(pwd)" "${envs[@]}" \
  bash "$HERE/claude-headless.sh" --inner --name "$slug" --agent "$agent" ${account:+--account "$account"} ${step:+--step "$step"} --envfile "$secret" --brief "$brief" --log "$log" ${slot:+--slot "$slot"} ${no_slot:+--no-slot} ${priority:+--priority "$priority"} -- "$@" \
  ${no_slot:+";" set-option -t "$session" @axf_slots off}   # the same tmux command: no sweep or enforcer pass ever sees it unmarked
tmux set-option -t "$session" history-limit 50000 >/dev/null 2>&1 || true
# Headless tabs: what the console's Terminal shows on the tab (one `tmux ls` reads them all)
for kv in "@axf_kind=headless" "@axf_launcher=$launcher_key" "@axf_agent=$agent" "@axf_model=$model" "@axf_cwd=$(pwd)" "@axf_meter=$HDIR/$session.meter.json" "@axf_chain=$HDIR/$session.chain.json"; do
  tmux set-option -t "$session" "${kv%%=*}" "${kv#*=}" >/dev/null 2>&1 || true
done
event session-start "$session"
# Hand builds (hand-build@1, Brett, Nov 23 2026): a session started outside the orchestrator in a build worktree (its own
# claude/* branch) gets a record in the builds store now that it really runs, so it shows on the board, can be linked
# to its PR and is landed by the lander when it ends cleanly. Never stops the run. AXF_HAND_BUILDS=off skips it.
if hand_on; then
  hand_line="$(timeout 120 node "$HAND_JS" start --name "$name" --session "$session" --dir "$(pwd)" --brief "$brief" ${model:+--model "$model"} ${login_account:+--account "$login_account"} --by "${agent:-hand}" 2>&1 | tail -1)" || true
  [[ -n "$hand_line" ]] && echo "claude-headless: $hand_line" >&2
  # the hand build's record exists now if it was going to: a session that still belongs to no open build is ended here
  if ! open_build_check "$session"; then tmux kill-session -t "=$session" >/dev/null 2>&1 || true; slot=""; limit_res=""; refuse_no_build "$session"; fi
fi
# expected-state watchdog (expected-state-watchdog@1): a pass after every launch. The pass gives a session started in
# the last graceSec one pass of grace, so a launcher that writes the expected-state file right after it starts is not
# stopped. Never waits, never stops the run. AXF_EXPECTED_STATE_LAUNCH_PASS=off skips it.
if [[ "${AXF_EXPECTED_STATE_LAUNCH_PASS:-on}" != off ]] && command -v systemctl >/dev/null 2>&1 && [[ -f /etc/systemd/system/axf-expected-state-watchdog@.service ]]; then
  systemctl start --no-block axf-expected-state-watchdog@launch.service >/dev/null 2>&1 || true
fi
echo "started $session in $(pwd)"
