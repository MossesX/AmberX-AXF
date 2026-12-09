#!/usr/bin/env bash
# A tmux server of the test's own. Source it, then call `private_tmux <dir>` before the first tmux command:
#   . "$HERE/private-tmux.sh"; private_tmux "$tmp"
# A test that starts deploy/claude-headless.sh opens a real `axf-<name>` tmux session. On the VPS's shared tmux server
# that session belongs to no open build, so the expected-state watchdog stops it and blocks its launcher (Dec 4 2026:
# axf-switchtest-one-<pid>). After this call every tmux command of the test, the launcher it starts and its cleanup
# talk to a server under <dir>/tmux only: TMUX_TMPDIR names its socket folder, and TMUX is dropped because a test run
# from inside a session (a build step) would otherwise reach that session's server whatever TMUX_TMPDIR says.
# `private_tmux_end` stops that server (call it from the test's cleanup, before the folder is removed).
private_tmux() {
  unset TMUX TMUX_PANE
  export TMUX_TMPDIR="$1/tmux"
  mkdir -p "$TMUX_TMPDIR" && chmod 700 "$TMUX_TMPDIR"
  # the launch must never ask the real watchdog for a pass or a verdict either: nothing of the test is on the VPS's lists
  export AXF_EXPECTED_STATE_LAUNCH_PASS=off AXF_EXPECTED_STATE_GATE=off
  # nor the GitHub App broker for a key: a test session gets none unless the test names a stand-in broker itself
  export AXF_GITHUB_KEY=off
}
private_tmux_end() { [[ -n "${TMUX_TMPDIR:-}" ]] && tmux kill-server >/dev/null 2>&1; return 0; }
