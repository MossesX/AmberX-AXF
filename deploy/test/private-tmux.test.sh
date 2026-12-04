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

echo "private-tmux: $pass passed, $fail failed"
(( fail == 0 ))
