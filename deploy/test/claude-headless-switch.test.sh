#!/usr/bin/env bash
# Account switch on a limit (account-switch@1): bash deploy/test/claude-headless-switch.test.sh
#  1. a run whose first account (w1) prints a usage limit moves to the next subscription account (w2) with the SAME
#     --model, writes one switch record (w1 → w2, fable) and sends one FYI (account-switch-fyi), and the run finishes.
#  2. when the only other accounts are a different-model subscription (w2: Opus only) and an API account (key1) with
#     overflow off, the run does not switch: one waiting record, one wait alert (account-wait-alert), never another model.
# Real tmux, a fake claude in HOME/.local/bin that answers by the account it was given (its token), saved accounts in a
# temp folder, alerts to a file. Nothing reaches the real accounts, console or phone. Skips without tmux or node.
# The sessions run on the test's own tmux server (private-tmux.sh), never the VPS's shared one.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/../.." && pwd)"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/axf-switch-test.XXXXXX")"
pass=0 fail=0
ok() { if eval "$1"; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "✗ $2" >&2; fi; }
tags=()
. "$HERE/private-tmux.sh"; private_tmux "$tmp"
cleanup() { for t in "${tags[@]}"; do tmux kill-session -t "axf-$t" 2>/dev/null; done; private_tmux_end; rm -rf "$tmp"; }
trap cleanup EXIT
command -v tmux >/dev/null && command -v node >/dev/null || { echo "claude-headless-switch: skipped (no tmux or node)"; exit 0; }

home="$tmp/home"; mkdir -p "$home/.local/bin"
cat > "$home/.local/bin/claude" <<'EOF'
#!/usr/bin/env bash
# fake claude: which account am I? (the token of the login the launcher gave this run)
cat > /dev/null
who="$(grep -oh 'fake-[a-z0-9]*' "${CLAUDE_CONFIG_DIR:-/nonexistent}/.credentials.json" 2>/dev/null | head -1)"; who="${who#fake-}"
[[ -z "$who" && -n "${CLAUDE_CODE_OAUTH_TOKEN:-}" ]] && who="${CLAUDE_CODE_OAUTH_TOKEN#fake-}"
model=""; prev=""; for a in "$@"; do [[ "$prev" == --model ]] && model="$a"; prev="$a"; done
printf '%s %s\n' "${who:-unknown}" "$model" >> "$PWD/claude-calls.txt"
if [[ "$who" == w1 ]]; then
  echo '{"type":"assistant","message":{"content":[{"type":"text","text":"working"}]}}'
  echo '{"type":"result","subtype":"error","is_error":true,"result":"You'"'"'ve hit your weekly limit ∙ resets Dec 31, 3am (UTC)"}'
  echo "You've hit your weekly limit ∙ resets Dec 31, 3am (UTC)"
  exit 1
fi
echo '{"type":"result","subtype":"success","result":"done"}'
EOF
chmod +x "$home/.local/bin/claude"

# $1 = case name; $2 = workers.json body. Saved accounts: console (active), w1, w2 (subscriptions) and key1 (API key).
setup() {
  local d="$tmp/$1"; mkdir -p "$d/accounts" "$d/claude-home" "$d/workers" "$d/headless" "$d/run" "$d/switches"
  for n in console w1 w2; do mkdir -p "$d/accounts/$n"; printf '{"claudeAiOauth":{"accessToken":"fake-%s","refreshToken":"fake-%s-r"}}' "$n" "$n" > "$d/accounts/$n/.credentials.json"; done
  mkdir -p "$d/accounts/key1"; printf 'fake-key1' > "$d/accounts/key1/apikey"
  echo console > "$d/accounts/.active"; cp "$d/accounts/console/.credentials.json" "$d/claude-home/.credentials.json"
  printf '%s' "$2" > "$d/workers/workers.json"
  printf '# Switch test\n\n## Brett said (verbatim)\n> run it\n' > "$d/run/brief.md"
}
launch() {   # $1 = case name; runs on w1 with --model fable and waits for the run to end
  local d="$tmp/$1" tag="switchtest-$1-$$"; tags+=("$tag")
  (cd "$d/run" && env HOME="$home" AXF_HEADLESS_DIR="$d/headless" AXF_CLAUDE_ACCOUNTS="$d/accounts" AXF_CLAUDE_HOME="$d/claude-home" \
      AXF_CLAUDE_GLOBAL="$d/g.json" AXF_CLAUDE_SEEN="$d/workers/seen.json" AXF_CLAUDE_WORKERS="$d/workers" AXF_ACCOUNT_SWITCH_DIR="$d/switches" \
      AXF_ACCOUNT_NOTIFY=on AXF_ACCOUNT_NOTIFY_CMD="cat >> '$d/alerts.jsonl'; echo >> '$d/alerts.jsonl'" AXF_WORKERS_ALIVE= AXF_DATA_DIR=off \
      AXF_LOGIN_NOTIFY=off AXF_LOGIN_VERIFY=off AXF_LOGIN_NOTE=off AXF_CREW_SAY=off AXF_SLOTS=off AXF_WATCH_LIVE=off AXF_AGENT_BOOK=off \
      AXF_LOOK_GATE=off AXF_ORIGIN=off AXF_BUILD_SLICE=off AXF_BUILD_LIMIT=off AXF_BRIEF_ONLY=off AXF_HAND_BUILDS=off AXF_EXPECTED_STATE_GATE=off \
      AXF_BUILD_ID= AXF_BUILD_STEP= AXF_AGENT= AXF_AGENT_NAME= AXF_DISPATCH_TOKEN= AXF_SURFACE= AXF_MODEL=fable AXF_MODEL_TRIAGED=1 \
      AXF_ACCOUNT_SWITCHES= AXF_CLAUDE_ACCOUNT= AXF_JOB_KIND= AXF_SWITCH_BUILD= AXF_STEP_ID= AXF_SWITCH_BY= \
      AXF_MODEL_TRIAGE_DIR="$d/triage" AXF_CLAUDE_SETTINGS_FILE="$d/no-settings.json" AXF_FABLE_UPGRADE_APPROVAL= \
      bash "$ROOT/deploy/claude-headless.sh" --name "$tag" --account w1 --brief brief.md --log run.log -- --model claude-fable-5-2 > "$d/launch.out" 2>&1)
  for _ in $(seq 1 $(( ${AXF_SWITCH_TEST_WAIT:-180} * 5 ))); do tmux has-session -t "=axf-$tag" 2>/dev/null || break; sleep 0.2; done
}
recs() { cat "$tmp/$1"/switches/*.json 2>/dev/null | node -e 'let t="";process.stdin.on("data",(d)=>t+=d).on("end",()=>{const r=t.split(/(?<=\})\s*(?=\{)/).filter(Boolean).map((x)=>JSON.parse(x));console.log(r.map((x)=>`${x.outcome} ${x.from}>${x.to||"-"} ${x.model} ${x.why}`).join("\n"))})'; }
alerts() { grep -o '"key":"claude-accounts:[a-z]*' "$tmp/$1/alerts.jsonl" 2>/dev/null | sed 's/.*claude-accounts://'; }

echo "1. a usage limit on w1: the run moves to w2 on the same model"
setup one '{"$axf":"claude-workers@1","workers":["w1","w2"],"api":{"key1":{"label":"Key","enabled":true,"dailyCapUsd":5,"weeklyCapUsd":20}}}'
launch one
calls="$(cat "$tmp/one/run/claude-calls.txt" 2>/dev/null)"
ok '[[ "$(head -1 <<<"$calls")" == "w1 claude-fable-5-2" ]]' "the run started on w1 with Fable: $calls | $(tail -5 "$tmp/one/launch.out")"
ok '[[ "$(sed -n 2p <<<"$calls")" == "w2 claude-fable-5-2" ]]' "then ran again on w2 with the same --model: $calls"
ok '[[ "$(wc -l <<<"$calls")" -eq 2 ]]' "two runs, no more: $calls"
ok '[[ "$(recs one)" == "switched w1>w2 fable usage-limit" ]]' "one switch record w1 → w2, fable, usage-limit: $(recs one)"
ok '[[ "$(alerts one)" == "switch" ]]' "one FYI (account-switch-fyi): $(alerts one | tr '\n' ' ')"

echo "2. only a different-model subscription and an API account left, overflow off: it waits"
setup two '{"$axf":"claude-workers@1","workers":["w1","w2"],"perAccount":{"w2":{"models":["Opus"]},"console":{"models":["Opus"]}},"apiOverflow":false,"api":{"key1":{"label":"Key","enabled":true,"dailyCapUsd":5,"weeklyCapUsd":20}}}'
launch two
calls="$(cat "$tmp/two/run/claude-calls.txt" 2>/dev/null)"
ok '[[ "$calls" == "w1 claude-fable-5-2" ]]' "one run on w1, never another account or model: $calls | $(tail -5 "$tmp/two/launch.out")"
ok '[[ "$(recs two)" == "waiting w1>- fable usage-limit" ]]' "one waiting record for fable: $(recs two)"
ok '[[ "$(alerts two)" == "wait" ]]' "one wait alert (account-wait-alert), no FYI: $(alerts two | tr '\n' ' ')"

echo "claude-headless-switch: $pass passed, $fail failed"
(( fail == 0 ))
