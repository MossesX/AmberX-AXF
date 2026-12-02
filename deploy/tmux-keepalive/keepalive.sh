#!/usr/bin/env bash
# keepalive.sh — the always-on tmux server, in its own systemd scope (tmux-keepalive.scope).
#
#   bash deploy/tmux-keepalive/keepalive.sh [--check]
#
# Every build, step and fix session on this host runs in tmux. The tmux server belongs to the cgroup of whoever
# started it first: when that was a oneshot service (the lander's tick), the service's cgroup kill at the end took the
# server and every session with it. This starts the server once, in a scope of its own that no service owns, with one
# idle session (`keepalive`) so the server never exits. Idempotent: an active scope with its session is left alone.
# Run by tmux-keepalive.service at boot and by tmux-keepalive.timer every 5 minutes (so a server that was killed by
# hand comes back). --check only reports (exit 0 = the scope is active and the session is there).
#   AXF_TMUX / AXF_SYSTEMCTL / AXF_SYSTEMD_RUN name other binaries (tests).
set -euo pipefail
TMUX_BIN="${AXF_TMUX:-tmux}" SC="${AXF_SYSTEMCTL:-systemctl}" SR="${AXF_SYSTEMD_RUN:-systemd-run}"
UNIT=tmux-keepalive SESSION=keepalive
scope_up() { "$SC" is-active --quiet "$UNIT.scope" 2>/dev/null; }
session_up() { "$TMUX_BIN" has-session -t "=$SESSION" 2>/dev/null; }

if scope_up && session_up; then echo "tmux-keepalive: active ($UNIT.scope, session $SESSION)"; exit 0; fi
if [[ "${1:-}" == "--check" ]]; then echo "tmux-keepalive: not active (scope $(scope_up && echo up || echo down), session $(session_up && echo up || echo down))"; exit 1; fi

if session_up; then
  # a tmux server is running outside the scope (started by a shell or a service) and already has the session: it is
  # alive, and moving a running server between cgroups is not this script's job. Said, not failed.
  echo "tmux-keepalive: session $SESSION is up on a tmux server outside $UNIT.scope (left as it is)"; exit 0
fi
# a leftover scope with no session (its tmux died): clear it so the name is free
"$SC" stop "$UNIT.scope" >/dev/null 2>&1 || true
"$SC" reset-failed "$UNIT.scope" >/dev/null 2>&1 || true
"$SR" --scope --unit="$UNIT" --quiet "$TMUX_BIN" new-session -d -s "$SESSION" "sleep infinity"
session_up || { echo "tmux-keepalive: the session did not start" >&2; exit 1; }
echo "tmux-keepalive: started ($UNIT.scope, session $SESSION)"
