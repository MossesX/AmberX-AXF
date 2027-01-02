"""When a step ends on the VPS, every process it started is ended too (Jan 2 2027).

    python3 apps/devconsole/plugins/pipeline/host/test_step_cleanup.py

Real processes, a private tmux server (its own socket folder, never the host's) and a stand-in for
deploy/claude-headless.sh that does what it does: a detached tmux session `axf-<name>` with the run's mark
(AXF_SESSION), the run in a subshell, a `session-end` line in $AXF_HEADLESS_DIR/events.jsonl when it finishes, then the
pane's close-wait. The run starts a child, a grandchild, a child that left the session (setsid), a daemon handed to
init (double fork) and a child with its environment cleared. Each step is started with launcher.start_step (the keeper,
host/runner.py) and ended each way a step ends: done, failed, stopped by hand, the time cap's Stop, the loop check (all
three end the run's session, host/__init__.py kill_steps → jam.stop_runs) and recalled (stop: jam.stop_runs, then
launcher.cleanup and launcher.leftovers). Fails when any process of the run is still running afterwards, when the
keeper is, when the tmux server or another run was ended, or when a done run's pane did not stay to close by itself.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from host import jam, launcher, runner  # noqa: E402

fails = passed = 0


def check(ok, name: str, detail="") -> None:
    global fails, passed
    if ok:
        passed += 1
        print(f"  ok   {name}")
    else:
        fails += 1
        print(f"  FAIL {name}" + (f"\n       {detail}" if detail != "" else ""))


if not shutil.which("tmux"):
    print("tmux is not installed: nothing to test here (the keeper's no-tmux path is the launcher's pid)")
    sys.exit(0)

TMP = Path(tempfile.mkdtemp(prefix="pv1-cleanup-"))
for k in ("TMUX", "TMUX_PANE", "AXF_SESSION"):   # never the host's tmux server or this session's own mark
    os.environ.pop(k, None)
(TMP / "tmux").mkdir()
os.environ.update(TMUX_TMPDIR=str(TMP / "tmux"), AXF_HEADLESS_DIR=str(TMP / "headless"), AXF_PV1_KEEP_POLL="0.2",
                  AXF_PV1_KEEP_GRACE="2", AXF_PIPELINE_REPO=str(TMP / "repo"), AXF_PIPELINE_V1_DIR=str(TMP / "data"))
(TMP / "headless").mkdir()
EVENTS = TMP / "headless" / "events.jsonl"

STUB = TMP / "headless.sh"
STUB.write_text(r'''#!/bin/bash
# stand-in for deploy/claude-headless.sh: --name N --brief B --log L -- …
while [[ $# -gt 0 ]]; do case "$1" in --name) name="$2"; shift 2 ;; --brief) brief="$2"; shift 2 ;; --) break ;; *) shift ;; esac; done
export AXF_SESSION="${AXF_SESSION:-$name}"
tmux new-session -d -s "axf-$name" -e "AXF_SESSION=$AXF_SESSION" bash "$(dirname "$0")/inner.sh" "$name" "$brief"
echo "started axf-$name in $(pwd)"
''')
(TMP / "inner.sh").write_text(r'''#!/bin/bash
name="$1"; mode="$(cat "$2")"; pids="$2.pids"; ready="$2.ready"
(
  sleep 300 & echo "child $!" >> "$pids"
  bash -c 'sleep 300 & echo "grandchild $!" >> "$0"; wait' "$pids" & echo "child $!" >> "$pids"
  setsid bash -c 'sleep 300 & echo "setsid-grandchild $!" >> "$0"; wait' "$pids" &
  (setsid bash -c 'echo "daemon $$" >> "$0"; exec sleep 300' "$pids" &)
  env -i sleep 300 & echo "bare $!" >> "$pids"
  sleep 1
  touch "$ready"
  if [[ "$mode" == hang ]]; then sleep 600; fi
)
st=0; [[ "$mode" == failed ]] && st=1
kind=done; [[ "$mode" == failed ]] && kind=crash
printf '{"event":"session-end","name":"%s","at":"%s","exit":%s,"kind":"%s"}\n' "$name" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$st" "$kind" >> "$AXF_HEADLESS_DIR/events.jsonl"
sleep 3   # the pane's close-wait: it shows the result, then closes by itself
exit "$st"
''')
os.environ["AXF_PIPELINE_HEADLESS"] = str(STUB)

# a private tmux server that was there before any run (the runs' own sessions live on it; it must never be ended)
subprocess.run(["tmux", "new-session", "-d", "-s", "other", "sleep 600"], check=True)
SERVER = runner.tmux_server()
OTHER = subprocess.run(["tmux", "list-panes", "-t", "=other", "-F", "#{pane_pid}"], capture_output=True, text=True).stdout.split()

BID = "t-cleanup"
repo = TMP / "repo"
subprocess.run(["git", "init", "-q", "-b", "main", str(repo)], check=True)
(repo / "a.txt").write_text("a\n")
git = ["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@t"]
subprocess.run([*git, "add", "a.txt"], check=True)
subprocess.run([*git, "commit", "-q", "-m", "a"], check=True)
WT = TMP / "data" / "worktrees" / BID
subprocess.run([*git, "worktree", "add", "-q", "-b", f"claude/pv1-{BID}", str(WT)], check=True)


def plan(step: str, mode: str) -> dict:
    name = f"pv1-{BID}-{step}"
    brief = TMP / "data" / "briefs" / f"{BID}-{step}.md"
    return {"build": BID, "step": step, "name": name, "prepare": [], "worktree": str(WT), "briefFile": str(brief),
            "brief": mode, "argv": ["bash", str(STUB), "--name", name, "--brief", str(brief), "--log", f"{name}.log", "--"]}


def pids_of(p: dict) -> dict[int, str]:
    f = Path(p["briefFile"] + ".pids")
    out = {}
    for line in f.read_text().splitlines() if f.is_file() else []:
        what, _, pid = line.partition(" ")
        if pid.strip().isdigit():
            out[int(pid)] = what
    return out


def alive(pid: int) -> bool:
    return runner._alive(pid)


def wait_for(fn, s: float = 20.0) -> bool:
    until = time.time() + s
    while time.time() < until:
        if fn():
            return True
        time.sleep(0.1)
    return bool(fn())


def session_up(name: str) -> bool:
    return subprocess.run(["tmux", "has-session", "-t", f"=axf-{name}"], capture_output=True).returncode == 0


def start(step: str, mode: str) -> tuple[dict, dict]:
    p = plan(step, mode)
    r = launcher.start_step(p)
    ready = wait_for(lambda: Path(p["briefFile"] + ".ready").exists() and len(pids_of(p)) >= 6)
    check(ready, f"{mode} {step}: the run started a child, a grandchild, one that left the session, a daemon and a bare child",
          pids_of(p))
    return p, r


def nothing_left(label: str, p: dict, r: dict, spare_pane: bool = False, mark: bool = True) -> None:
    kids = pids_of(p)
    gone = wait_for(lambda: not any(alive(x) for x in kids), 20)
    check(gone, f"{label}: every process it started is ended ({', '.join(sorted(set(kids.values())))})",
          {x: w for x, w in kids.items() if alive(x)})
    check(wait_for(lambda: not alive(r["keeper"]), 20), f"{label}: the keeper is gone too")
    if spare_pane:
        check(wait_for(lambda: not session_up(p["name"]), 20), f"{label}: the pane stayed to show the result and closed by itself")
    left = runner.marked(lambda v: v == p["name"]) if mark else set()   # off while a newer run of the name runs
    check(not left, f"{label}: no process with the run's mark is left", left)
    check(SERVER and all(alive(x) for x in SERVER), f"{label}: the tmux server was never ended")
    check(all(alive(int(x)) for x in OTHER), f"{label}: another session's process was never touched")


print("done and failed: the launcher's end line ends the run's leftovers, the pane closes by itself")
for mode, step in (("done", "s-done"), ("failed", "s-failed")):
    p, r = start(step, mode)
    check(wait_for(lambda: launcher.run_end(p["name"], 0) is not None), f"{mode}: the run wrote its end line")
    check(wait_for(lambda: not any(alive(x) for x in pids_of(p)), 10) and session_up(p["name"]),
          f"{mode}: its processes are ended while its pane still shows the result")
    nothing_left(mode, p, r, spare_pane=True)

print("stopped by hand, the time cap's Stop, the loop check: the run's session is ended (kill_steps → jam.stop_runs)")
for why, step in (("stopped by hand", "s-stop"), ("time cap", "s-cap"), ("loop check", "s-loop")):
    p, r = start(step, "hang")
    check(launcher.run_end(p["name"], 0) is None and session_up(p["name"]), f"{why}: the run is still running")
    check(jam.stop_runs([p["name"]]) == [f"axf-{p['name']}"], f"{why}: its session is stopped")
    nothing_left(why, p, r)

print("a newer run of the same name is never ended with an older one")
p1, r1 = start("s-twice", "hang")
jam.stop_runs([p1["name"]])
p2 = plan("s-twice", "hang")
b2 = str(TMP / "data" / "briefs" / f"{BID}-s-twice-2.md")   # the same run name, its own brief (and stand-in pid list)
p2 = {**p2, "briefFile": b2, "argv": [b2 if x == p2["briefFile"] else x for x in p2["argv"]]}
r2 = launcher.start_step(p2)
wait_for(lambda: Path(p2["briefFile"] + ".ready").exists() and len(pids_of(p2)) >= 6)
nothing_left("the older run", p1, r1, mark=False)
check(all(alive(x) for x in pids_of(p2)) and alive(r2["keeper"]), "the newer run of the same name still runs")
jam.stop_runs([p2["name"]])
nothing_left("the newer run", p2, r2)

print("recalled: stop() ends its runs, then launcher.cleanup ends whatever is left at once, and leftovers says so")
p, r = start("s-recall", "hang")
p3, r3 = start("s-recall2", "hang")
os.kill(r3["keeper"], 9)   # a keeper that is not there any more (killed, the host restarted it): cleanup still ends it all
check(len(launcher.leftovers(BID)) and any(x.startswith("process ") for x in launcher.leftovers(BID)),
      "leftovers names the build's running processes", launcher.leftovers(BID))
jam.stop_runs([p["name"], p3["name"]])
launcher.cleanup(BID)
left = launcher.leftovers(BID)
check(not [x for x in left if x.startswith("process ")], "right after cleanup no process of the build is left", left)
check(not any(alive(x) for x in [*pids_of(p), *pids_of(p3)]), "every process of both runs is ended")
nothing_left("recalled", p, r)

print("start_step: the keeper gives each run its mark and the launcher's run_end reads the keeper's own end line")
end = runner.last_end(str(EVENTS), f"pv1-{BID}-s-done", 0)
check(end is not None and end == launcher.run_end(f"pv1-{BID}-s-done", 0), "one reader of the end line for both")

subprocess.run(["tmux", "kill-server"], capture_output=True)
shutil.rmtree(TMP, ignore_errors=True)
print(f"\n{passed} passed, {fails} failed")
sys.exit(1 if fails else 0)
