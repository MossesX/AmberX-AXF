#!/usr/bin/env bash
# The launcher tests never open a session on a shared tmux server: bash deploy/test/private-tmux.test.sh
# claude-headless-brief.test.sh and claude-headless-switch.test.sh start deploy/claude-headless.sh, which opens real
# `axf-*` tmux sessions. Run on the VPS they used its shared server, where the expected-state watchdog stopped
# axf-switchtest-one-<pid> as a session of no open build and blocked the launcher (Dec 4 2026).
# Here each test runs the way a build step runs it: inside a session of a stand-in shared server (TMUX set, its
# TMUX_TMPDIR exported), with a tmux on PATH that records the socket of every new session. Every session must be on
# another socket, and the stand-in server must never hold an axf-* session. Skips without tmux or node.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
command -v tmux >/dev/null && command -v node >/dev/null || { echo "private-tmux: skipped (no tmux or node)"; exit 0; }
real="$(command -v tmux)"
T="$(mktemp -d "${TMPDIR:-/tmp}/axf-ptmux-test.XXXXXX")"
unset TMUX TMUX_PANE; export TMUX_TMPDIR="$T/shared"; mkdir -p "$TMUX_TMPDIR" "$T/bin"
cleanup() { TMUX_TMPDIR="$T/shared" "$real" kill-server >/dev/null 2>&1; rm -rf "$T"; }
trap cleanup EXIT
pass=0 fail=0
ok() { if eval "$1"; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "✗ $2" >&2; fi; }

"$real" new-session -d -s shared-keep 'sleep 3600' || { echo "private-tmux: could not start the stand-in server" >&2; exit 1; }
shared_sock="$("$real" display-message -p -t shared-keep '#{socket_path}')"
cat > "$T/bin/tmux" <<EOF2
#!/usr/bin/env bash
# records "<session> <socket>" for every new session, and every axf-* session seen on the stand-in shared server
"$real" "\$@"; st=\$?
name=""; prev=""; new=0
for a in "\$@"; do [[ "\$a" == new-session ]] && new=1; [[ "\$prev" == -s ]] && name="\$a"; prev="\$a"; done
if (( new )) && [[ -n "\$name" ]]; then
  printf '%s %s\n' "\$name" "\$("$real" display-message -p -t "=\$name" '#{socket_path}' 2>/dev/null)" >> "$T/new-sessions.txt"
  env -u TMUX TMUX_TMPDIR="$T/shared" "$real" ls -F '#S' 2>/dev/null | grep '^axf-' >> "$T/on-shared.txt"
fi
exit \$st
EOF2
chmod +x "$T/bin/tmux"

for t in claude-headless-brief claude-headless-switch; do
  : > "$T/new-sessions.txt"; : > "$T/on-shared.txt"
  env PATH="$T/bin:$PATH" TMUX="$shared_sock,$$,0" TMUX_TMPDIR="$T/shared" bash "$HERE/$t.test.sh" > "$T/$t.out" 2>&1; st=$?
  ok '(( st == 0 ))' "$t passes on its own tmux server (exit $st): $(tail -5 "$T/$t.out")"
  ok '[[ -s "$T/new-sessions.txt" ]]' "$t opened a session through the recorded tmux"
  ok '! grep -q " $shared_sock\$" "$T/new-sessions.txt" && ! grep -q " \$" "$T/new-sessions.txt"' "$t opens no session on the shared server: $(tr '\n' ';' < "$T/new-sessions.txt")"
  ok '[[ ! -s "$T/on-shared.txt" ]]' "the shared server never holds an axf-* session of $t: $(sort -u "$T/on-shared.txt" | tr '\n' ' ')"
done
ok '[[ "$("$real" ls -F "#S" | tr "\n" " ")" == "shared-keep " ]]' "the shared server holds only its own session at the end: $("$real" ls -F '#S' | tr '\n' ' ')"

# Every test that runs the real launcher is on a tmux server of its own. A new launcher test that forgets it would open
# its sessions on the server it is run from (the VPS's shared one for a build step). Read from the files: a test that
# runs deploy/claude-headless.sh must call private_tmux, or set TMUX_TMPDIR and drop TMUX itself.
ROOT="$(cd "$HERE/../.." && pwd)"
# prints 0 when the file ($1) keeps tmux on a server of its own
isolated() {
  grep -qE '(^|[;&[:space:]])private_tmux "' "$1" && return 0
  grep -q 'TMUX_TMPDIR' "$1" && grep -qE "unset TMUX|delete (process\.env|[A-Za-z]*[Ee]nv)\.TMUX\b|\['TMUX'" "$1"
}
# a run of the launcher: `bash "$ROOT/deploy/claude-headless.sh" ...` or spawnSync('bash', [join(ROOT, '...claude-headless.sh'), ...])
# (not a `bash -n` syntax check, a read of its text or a command line quoted as data)
runs_launcher='bash "?\$[A-Za-z_{}]+/[^ ]*claude-headless\.sh|spawn(Sync)?\(.bash., \[join\([^)]*claude-headless\.sh'
mapfile -t launcher_tests < <(cd "$ROOT" && grep -rlE --include='*.test.sh' --include='*.test.mjs' --include='test.sh' --include='test.mjs' --include='test-*.sh' --include='check-*.mjs' \
  --exclude-dir=node_modules --exclude-dir=.git "$runs_launcher" deploy framework apps 2>/dev/null | sort)
ok '(( ${#launcher_tests[@]} >= 6 ))' "the tests that run the launcher are found (${#launcher_tests[@]}): ${launcher_tests[*]}"
for f in "${launcher_tests[@]}"; do
  ok 'isolated "$ROOT/$f"' "$f runs deploy/claude-headless.sh without a tmux server of its own (private_tmux, or TMUX_TMPDIR with TMUX dropped)"
done
# the check itself tells the two apart: the launcher test as it was before it had its own server, and as it is now
printf '%s\n' 'bash "$ROOT/deploy/claude-headless.sh" --name "$tag" --brief brief.md --log run.log -- --model opus' > "$T/old.test.sh"
{ printf '%s\n' '. "$HERE/private-tmux.sh"; private_tmux "$tmp"'; cat "$T/old.test.sh"; } > "$T/new.test.sh"
printf '%s\n' 'export TMUX_TMPDIR="$T/tmux"' >> "$T/half.test.sh"; cat "$T/old.test.sh" >> "$T/half.test.sh"
ok 'grep -qE "$runs_launcher" "$T/old.test.sh" && ! isolated "$T/old.test.sh"' "a launcher test on the shared server is caught"
ok '! isolated "$T/half.test.sh"' "TMUX_TMPDIR alone is not enough: a run from inside a session still reaches that session's server"
ok 'isolated "$T/new.test.sh"' "a launcher test that calls private_tmux passes"

echo "private-tmux: $pass passed, $fail failed"
(( fail == 0 ))
