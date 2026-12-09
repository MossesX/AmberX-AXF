#!/usr/bin/env bash
# Launcher rules (heavy-lock@1, github-key@1, headless-brief@1): bash deploy/test/claude-headless-launcher.test.sh
#  1. A launch takes an agent slot and its session gets the heavy-lock wrapper first on PATH: `npm run build` waits for
#     the lock without being asked to, `npm --version` and a dev server run straight, a command already under the lock
#     (`agent-slots.mjs heavy -- npm test`, `axf-heavy sh -c 'npm run build'`) is not locked twice (maxHeavy is 1 here:
#     a second lock would never return), and the wrapper folder goes with the run.
#  2. The session gets its own GitHub key from the broker (`installation --force`) as GH_TOKEN / GITHUB_TOKEN, never the
#     personal token of whoever launched it: the inherited token and the forwarded github.com Authorization header are
#     gone, git asks the broker through a credential helper, and `gh` gets the broker's current key on every call.
#  3. The brief of a build's launch is built by deploy/headless-brief.mjs (a stand-in here) and replaces the given one.
#  4. No slot, no session: a bare `--inner` (a session started outside the launcher) and a made-up `--slot` do not run
#     claude (exit 3), and a launch the slots engine gives no slot is refused (exit 3).
#  5. A broker that gives no token: the session starts without a key in its environment (no personal token in its
#     place), on the git auth the launch came with, with a warning; a builder that gives no brief leaves the given brief.
# Real tmux on the test's own server (private-tmux.sh), a temp slots folder, a fake claude / npm / gh in HOME/.local/bin
# and a fake broker. Nothing reaches the real slots, GitHub or the builds store. Skips without tmux or node.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/../.." && pwd)"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/axf-launcher-test.XXXXXX")"
pass=0 fail=0
ok() { if eval "$1"; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "✗ $2" >&2; fi; }
tags=()
. "$HERE/private-tmux.sh"; private_tmux "$tmp"
cleanup() { for t in "${tags[@]}"; do tmux kill-session -t "axf-$t" 2>/dev/null; done; private_tmux_end; rm -rf "$tmp"; }
trap cleanup EXIT
command -v tmux >/dev/null && command -v node >/dev/null || { echo "claude-headless-launcher: skipped (no tmux or node)"; exit 0; }
SLOTS_JS="$ROOT/framework/cli/agent-slots.mjs"
WAIT="${AXF_LAUNCHER_TEST_WAIT:-180}"

home="$tmp/home"; mkdir -p "$home/.local/bin" "$tmp/tmpdir" "$tmp/headless" "$tmp/slots"
cat > "$home/.local/bin/claude" <<'EOF'
#!/usr/bin/env bash
# fake claude: writes down what the launcher gave the session, then runs heavy and light commands the way a session would
cat > "$PWD/claude-prompt.txt"
{
  printf 'path0=%s\n' "${PATH%%:*}"
  printf 'wrapper=%s\n' "${AXF_HEAVY_WRAPPER:-}"
  printf 'npm=%s\n' "$(command -v npm)"
  printf 'gh_token=%s\n' "${GH_TOKEN:-}"
  printf 'github_token=%s\n' "${GITHUB_TOKEN:-}"
  printf 'pat=%s\n' "${GITHUB_TOKEN_PAT:-}"
  printf 'key_env=%s\n' "${AXF_GITHUB_KEY_ENV:-}"
  printf 'header=%s\n' "$(git config --get-all http.https://github.com/.extraheader 2>/dev/null | tr '\n' '|')"
  printf 'other=%s\n' "$(git config --get-all axftest.keep 2>/dev/null)"
  printf 'helpers=%s\n' "$(git config --get-all credential.https://github.com.helper 2>/dev/null | wc -l)"
  printf 'git_cred=%s\n' "$(printf 'protocol=https\nhost=github.com\n\n' | GIT_TERMINAL_PROMPT=0 git credential fill 2>/dev/null | tr '\n' ' ')"
} > "$PWD/claude-env.txt"
if [[ -n "${AXF_HEAVY_WRAPPER:-}" ]]; then
  npm run build; npm --version; npm run dev
  node "$AXF_HEAVY_SLOTS" heavy -- npm test
  "$AXF_HEAVY_WRAPPER" sh -c 'npm run build:inner'
  axf-heavy true && echo 1 > "$PWD/axf-heavy-on-path.txt"
  gh auth status
fi
echo done > "$PWD/claude-done.txt"
echo '{"type":"result","subtype":"success","result":"done"}'
EOF
cat > "$home/.local/bin/npm" <<'EOF'
#!/usr/bin/env bash
# fake npm: was this call under the heavy lock? (an `agent-slots.mjs heavy` run above it, and how many are held)
under=0; p=$PPID
while [[ "$p" =~ ^[0-9]+$ ]] && (( p > 1 )); do
  tr '\0' ' ' < "/proc/$p/cmdline" 2>/dev/null | grep -q 'agent-slots.mjs heavy ' && under=$((under + 1))
  p="$(sed -n 's/^PPid:[[:space:]]*//p' "/proc/$p/status" 2>/dev/null)"
done
held="$(node "$AXF_HEAVY_SLOTS" status --json 2>/dev/null | node -e 'let t="";process.stdin.on("data",(d)=>t+=d).on("end",()=>{try{const s=JSON.parse(t).heavy;console.log(s.used+" "+(s.items[0]?.label??""))}catch{console.log("?")}})')"
printf '%s | under=%s | held=%s\n' "$*" "$under" "$held" >> "$PWD/npm-calls.txt"
EOF
cat > "$home/.local/bin/gh" <<'EOF'
#!/usr/bin/env bash
printf '%s %s\n' "${GH_TOKEN:-}" "${GITHUB_TOKEN:-}" >> "$PWD/gh-calls.txt"
EOF
chmod +x "$home/.local/bin/claude" "$home/.local/bin/npm" "$home/.local/bin/gh"
# the fake broker: a new key for `installation --force` (the launch), the current one for `installation` (git, gh)
cat > "$tmp/broker.mjs" <<'EOF'
import { appendFileSync } from 'node:fs';
const a = process.argv.slice(2);
appendFileSync(process.env.BROKER_LOG, a.join(' ') + '\n');
if (process.env.BROKER_FAIL) { console.error('the GitHub App is not set up'); process.exit(1); }
if (a[0] === 'installation') console.log(a.includes('--force') ? 'ghs_launchKey0000000001' : 'ghs_currentKey000000002');
EOF
# the stand-in brief builder: <build> [--step sN] → the whole brief on stdout
cat > "$tmp/headless-brief.mjs" <<'EOF'
const a = process.argv.slice(2);
if (process.env.BRIEF_FAIL) process.exit(1);
console.log(`# Built brief for ${a[0]}${a[1] === '--step' ? ` step ${a[2]}` : ''}\n\n## Brett said (verbatim)\n> build it\n\nGitHub key: $${process.env.AXF_GITHUB_KEY_ENV}`);
EOF
AXF_SLOTS_DIR="$tmp/slots" node "$SLOTS_JS" set maxHeavy=1 >/dev/null 2>&1

pat_header="Authorization: Basic $(printf 'x-access-token:ghp_personalToken0000000000' | base64 -w0)"
# $1 = case, $2… = extra env (NAME=value) and, after `--`, extra launcher options
launch() {
  local c="$1"; shift
  local extra=() opts=()
  while (( $# )); do if [[ "$1" == -- ]]; then shift; opts=("$@"); break; fi; extra+=("$1"); shift; done
  local d="$tmp/$c" tag="launchtest-$c-$$"; tags+=("$tag"); mkdir -p "$d"
  printf '# Given brief\n\n## Brett said (verbatim)\n> the given one\n' > "$d/brief.md"
  (cd "$d" && env HOME="$home" TMPDIR="$tmp/tmpdir" AXF_HEADLESS_DIR="$tmp/headless" AXF_SLOTS_DIR="$tmp/slots" AXF_SLOTS= AXF_WATCH_LIVE=off AXF_AGENT_BOOK=off \
      AXF_OWN_LOGIN=off AXF_WORKERS=off AXF_LOOK_GATE=off AXF_ORIGIN=off AXF_BUILD_SLICE=off AXF_LOGIN_NOTE=off AXF_BUILD_LIMIT=off AXF_HAND_BUILDS=off \
      AXF_BRIEF_ONLY=off AXF_CREW_SAY=off AXF_RUN_END=off AXF_MAIN_REPULL=off AXF_BUILD_ID= AXF_BUILD_STEP= AXF_STEP_ID= AXF_AGENT= AXF_AGENT_NAME= AXF_DISPATCH_TOKEN= \
      AXF_MODEL=opus AXF_SURFACE= AXF_MODEL_TRIAGED=1 AXF_FIX_BUILD= AXF_CLAUDE_SETTINGS_FILE="$tmp/no-settings.json" AXF_FABLE_UPGRADE_APPROVAL= \
      AXF_GITHUB_KEY=on AXF_GITHUB_BROKER="$tmp/broker.mjs" BROKER_LOG="$d/broker.log" AXF_HEADLESS_BRIEF_JS="$tmp/headless-brief.mjs" AXF_CLOSE_POLL=1 \
      GH_TOKEN=ghp_personalToken0000000000 GITHUB_TOKEN=ghp_personalToken0000000000 GITHUB_TOKEN_PAT=ghp_personalToken0000000000 \
      GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=http.https://github.com/.extraheader GIT_CONFIG_VALUE_0="$pat_header" GIT_CONFIG_KEY_1=axftest.keep GIT_CONFIG_VALUE_1=kept \
      "${extra[@]}" bash "$ROOT/deploy/claude-headless.sh" --name "$tag" --brief brief.md --log run.log "${opts[@]}" -- --model opus > "$d/launch.out" 2>&1)
}
wait_file() { for _ in $(seq 1 $(( WAIT * 5 ))); do [[ -s "$1" ]] && return 0; sleep 0.2; done; return 1; }
val() { sed -n "s/^$2=//p" "$tmp/$1/claude-env.txt" 2>/dev/null | head -1; }

# 1–3. one launch of a build: slot, wrapper, key, built brief
bid="launchtest-build-$$"
launch one AXF_BUILD_ID="$bid"; st=$?
ok '(( st == 0 )) && grep -q "^started axf-launchtest-one-" "$tmp/one/launch.out"' "the launch starts (exit $st): $(tail -3 "$tmp/one/launch.out")"
wait_file "$tmp/one/claude-done.txt"
d="$tmp/one"
ok '[[ -s "$d/claude-done.txt" ]]' "claude ran to the end: $(tail -5 "$d/run.log" 2>/dev/null)"
ok 'AXF_SLOTS_DIR="$tmp/slots" node "$SLOTS_JS" status --json 2>/dev/null | grep -q "launchtest-one-"' 'the launch took an agent slot (it is on the books)'
wrapper="$(val one wrapper)"
ok '[[ -n "$wrapper" && "$(val one path0)" == "$(dirname "$wrapper")" && "$(val one npm)" == "$(dirname "$wrapper")/npm" ]]' "the heavy-lock wrapper folder is first on the session's PATH (path0=$(val one path0), npm=$(val one npm))"
calls="$(cat "$d/npm-calls.txt" 2>/dev/null)"
ok 'grep -qx "run build | under=1 | held=1 axf-launchtest-one-.*: npm run build" <<<"$calls"' "npm run build went under the heavy lock by itself, labelled with its session: $calls"
ok 'grep -qx -- "--version | under=0 | held=0 " <<<"$calls"' 'npm --version runs straight (a light call)'
ok 'grep -qx "run dev | under=0 | held=0 " <<<"$calls"' 'npm run dev runs straight (a server would hold the lock for hours)'
ok 'grep -q "^test | under=1 | held=1 " <<<"$calls"' 'under an explicit agent-slots.mjs heavy the call is not locked twice'
ok 'grep -q "^run build:inner | under=1 | held=1 " <<<"$calls"' 'axf-heavy <command> holds one lock for what it runs'
ok '[[ "$(cat "$d/axf-heavy-on-path.txt" 2>/dev/null)" == 1 ]]' 'axf-heavy is on the PATH'
ok 'grep -q "Agent cap: heavy steps" "$d/claude-prompt.txt" && grep -q "The lock is enforced" "$d/claude-prompt.txt"' 'the brief says the lock is enforced'
# 2. the key
ok '[[ "$(val one gh_token)" == ghs_launchKey0000000001 && "$(val one github_token)" == ghs_launchKey0000000001 && "$(val one key_env)" == GH_TOKEN ]]' "the session has its own installation token as GH_TOKEN and GITHUB_TOKEN ($(val one gh_token) / $(val one key_env))"
ok 'head -1 "$d/broker.log" | grep -qx "installation --force"' "the key was minted for this launch (installation --force): $(head -1 "$d/broker.log" 2>/dev/null)"
ok '[[ -z "$(val one pat)" ]] && ! grep -rq ghp_personal "$d/claude-env.txt"' 'no personal token reaches the session'
ok '[[ -z "$(val one header)" && "$(val one other)" == kept ]]' "the forwarded github.com Authorization header is dropped, other git config is kept (header='$(val one header)', other='$(val one other)')"
ok '[[ "$(val one git_cred)" == *"username=x-access-token"* && "$(val one git_cred)" == *"password=ghs_currentKey000000002"* ]]' "git asks the broker for the current key: $(val one git_cred)"
ok 'grep -qx "ghs_currentKey000000002 ghs_currentKey000000002" "$d/gh-calls.txt"' "gh runs with the broker's current key: $(cat "$d/gh-calls.txt" 2>/dev/null)"
ok '! grep -rqE "ghs_|ghp_" "$d/run.log" "$d/launch.out" "$tmp/headless" 2>/dev/null && grep -q "# github: this session has its own key" "$d/run.log"' 'the log names the variable, never the key'
ok '! ls "$tmp/tmpdir"/axf-headless-env-* >/dev/null 2>&1' 'the secrets file is gone once the session read it'
# 3. the brief
ok 'grep -q "^# Built brief for $bid\$" "$d/claude-prompt.txt" && ! grep -q "the given one" "$d/claude-prompt.txt"' "the brief is the one headless-brief.mjs built: $(head -1 "$d/claude-prompt.txt" 2>/dev/null)"
ok 'grep -qF "GitHub key: \$GH_TOKEN" "$d/claude-prompt.txt"' 'the builder is told the name of the key variable'
for _ in $(seq 1 $(( WAIT * 5 ))); do tmux has-session -t "=axf-launchtest-one-$$" 2>/dev/null || break; sleep 0.2; done
ok '[[ -n "$wrapper" && ! -e "$(dirname "$wrapper")" ]]' 'the wrapper folder goes with the run'

# 4. no slot, no session
mkdir -p "$tmp/bare"; printf '# Bare\n' > "$tmp/bare/brief.md"
bare() {   # $1 = folder, $2… = launcher options: an inner run started by hand, outside the launcher
  local d="$tmp/$1"; shift
  (cd "$d" && env HOME="$home" TMPDIR="$tmp/tmpdir" AXF_HEADLESS_DIR="$tmp/headless" AXF_SLOTS_DIR="$tmp/slots" AXF_SLOTS= AXF_WATCH_LIVE=off AXF_OWN_LOGIN=off AXF_WORKERS=off \
      AXF_LOOK_GATE=off AXF_BUILD_SLICE=off AXF_LOGIN_NOTE=off AXF_BUILD_LIMIT=off AXF_HAND_BUILDS=off AXF_BRIEF_ONLY=off AXF_RUN_END=off AXF_MAIN_REPULL=off AXF_GITHUB_KEY=off \
      AXF_BUILD_ID= AXF_BUILD_STEP= AXF_SURFACE= AXF_STILL_CHECK_OFF=1 AXF_CLAUDE_SETTINGS_FILE="$tmp/no-settings.json" \
      timeout 120 bash "$ROOT/deploy/claude-headless.sh" --inner --name "baretest-$$" --brief brief.md --log run.log "$@" -- --model opus > "$d/out.txt" 2>&1)
}
bare bare; st=$?
ok '(( st == 3 )) && grep -q "Not started: this session holds no agent slot" "$tmp/bare/out.txt"' "an inner run with no slot does not start (exit $st): $(tail -2 "$tmp/bare/out.txt")"
ok '[[ ! -e "$tmp/bare/claude-done.txt" && ! -e "$tmp/bare/claude-prompt.txt" ]]' 'claude never ran for it'
mkdir -p "$tmp/madeup"; printf '# Made up\n' > "$tmp/madeup/brief.md"
bare madeup --slot as-999999; st=$?
ok '(( st == 3 )) && grep -q "Not started: agent slot as-999999 is not on the books" "$tmp/madeup/out.txt" && [[ ! -e "$tmp/madeup/claude-done.txt" ]]' "a made-up slot does not start a session either (exit $st): $(tail -2 "$tmp/madeup/out.txt")"
printf 'not a folder\n' > "$tmp/slots-broken"
launch noslot AXF_SLOTS_DIR="$tmp/slots-broken"; st=$?
ok '(( st == 3 )) && grep -q "refused: no agent slot" "$tmp/noslot/launch.out"' "a launch the slots engine gives no slot is refused (exit $st): $(tail -2 "$tmp/noslot/launch.out")"
ok '! tmux has-session -t "=axf-launchtest-noslot-$$" 2>/dev/null && [[ ! -e "$tmp/noslot/claude-done.txt" ]]' 'no session was opened for it'

# 5. no key from the broker, no brief from the builder
launch nokey AXF_BUILD_ID="$bid" BROKER_FAIL=1 BRIEF_FAIL=1; st=$?
wait_file "$tmp/nokey/claude-done.txt"
d="$tmp/nokey"
ok '(( st == 0 )) && [[ -s "$d/claude-done.txt" ]]' "without a key the session still starts (exit $st): $(tail -3 "$d/launch.out")"
ok '[[ -z "$(val nokey gh_token)" && -z "$(val nokey github_token)" && -z "$(val nokey pat)" && -z "$(val nokey key_env)" ]]' "it has no key, and no personal token in its place (GH_TOKEN='$(val nokey gh_token)')"
ok '[[ -n "$(val nokey header)" && "$(val nokey other)" == kept ]]' 'the git auth the launch came with stays, so the session can still push'
ok 'grep -q "warning: no GitHub key of its own" "$d/run.log"' 'the log warns that there is no key'
ok 'grep -q "the given one" "$d/claude-prompt.txt" && grep -q "gave no brief" "$d/launch.out"' 'a builder that gives no brief leaves the given brief, and the launcher says so'

echo "claude-headless-launcher: $pass passed, $fail failed"
(( fail == 0 ))
