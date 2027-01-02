"""The pipeline's runner plan (brought over from Pipeline v1): which steps of a building build run now. Pure (no store, no I/O, nothing started).

Two rules, picked per build by `no_rounds(build)`:

**No rounds** (Dec 30 2026; a build whose record carries `noRounds: true`). Only `after` holds a step:

- a `todo` step is **due** when every step in its `after` list is finished (`done` or `skipped`); the due steps
  **run now**, in the plan's order, as far as the step slots go (the caller's slot check);
- a file two steps both list holds neither back, and a step that lists no files does not run alone: steps that run
  side by side each get a worktree of their own and are merged when they end (host/together.py);
- a "Prove it …" step waits for every step before it, whatever its `after` list says;
- a `failed` step anywhere **blocks** the build: no new step starts, the running ones finish (the build goes to
  `fix-pr` or `failed`);
- when every step is finished the build is **all done** and goes to `testing` (CI on its PR).

**Rounds** (a build without `noRounds: true`: one that was already running when the rule above landed finishes this
way). The groups come from Build Studio's splitter (`build-studio@1.parallel_groups`: steps that share a file never
share a group, order kept, a step with no files runs alone). Groups run one after another; inside the current group
every step may run side by side. So:

- the **current group** is the first group with a step that is not finished (`done` or `skipped`);
- a `failed` step in it **blocks** the build: nothing more runs until a fix (the build goes to `fix-pr` or `failed`);
- otherwise its `todo` steps **run now** and its `running` steps are left alone (never started twice);
- when every group is finished the build is **all done** and goes to `testing` (CI on its PR).

Under both rules a step the groups don't name (added after the split) is reported as `unplanned` and never run: the
build must be split again first.

**A run's end ends everything it started (Jan 2 2027).** The plan above is pure; the second half of this file is the
step **keeper**, the one process that starts a step's headless run (`launcher.start_step` starts the keeper, the keeper
starts `deploy/claude-headless.sh`) and stays until the run is over. It knows the run's processes three ways:

- the **mark**: every process of the run carries `AXF_SESSION=<run name>` (the launcher exports it into the tmux
  session; the keeper sets it, so a driver's own `AXF_SESSION` never leaks in), and in tmux the run's own
  `TMUX_PANE`; the mark goes wherever the process goes, so a grandchild that called `setsid`, left the process group
  or was handed to init is still found;
- the **tree**: each look, every process under the run's pane (or, without tmux, under the launcher's own pid) is
  noted with its start time, so a child that cleared its environment is ended too while the keeper could see it;
- only processes that started after the keeper did: an older run of the same name is never taken for this one.

The run is over when the launcher's `session-end` line for it is written (done, failed, crashed: the pane and its own
close-wait are left to close by themselves) or when its tmux session is gone (stopped, recalled, the time cap's Stop,
the loop check: every one of those ends the session, `jam.stop_runs`); either way every other process of the run is
sent SIGTERM, and SIGKILL after a grace. Never ended: the keeper, its ancestors, pid 1 and the tmux server (a run whose
launcher started the server leaves the mark on it). `end_build(prefix)` does the same at once for every run of a build
(`launcher.cleanup`, used by a recall and after a land), and `build_procs(prefix)` lists what is still running
(`launcher.leftovers`). Stdlib only: the keeper runs this file as a script (`python3 -I runner.py keep …`).

**What a run used (Jan 2 2027).** While it watches, the keeper adds up the CPU and the memory of the run's processes
(`Meter`) and keeps the result under the run's name as a git ref (`refs/pv1-use/<run name>`, `keep_use`): the cores
used on average and at most, the most memory, the seconds and this machine's size, the shape a build pod's runner
reports. `launcher.settle` hands it to Build Studio with the step's end, so a step on the VPS is measured the same way
as one on a pod. A step on a build pod has no keeper here: the pod's runner starts it, ends its processes and measures
it, and Build Studio follows it (`launcher.start_step`, where a step is sent where the switch says).
"""
from __future__ import annotations

import json
import os
import re
import signal
import subprocess
import sys
import time
from typing import Any, Iterable

FINISHED = {"done", "skipped"}


PROVES_RE = re.compile(r"^prove\b", re.I)   # "Prove it …": the step that tries out what the others built (the splitter's PROVES_RE)


def no_rounds(build: dict[str, Any] | None) -> bool:
    """Whether a build runs by the no-rounds rule: its stored record carries `noRounds: true`. Any other build (one
    already running when the rule landed) finishes in rounds."""
    return isinstance(build, dict) and build.get("noRounds") is True


def plan_steps(groups: list[list[str]], steps: list[dict[str, Any]], build: dict[str, Any] | None = None) -> dict[str, Any]:
    """{state: run | wait | blocked | all-done | unsplit, group (1-based or None), run, running, failed, unplanned,
    note}. `run` = step ids to start now, in the plan's order. `build` = the build's stored record: with
    `noRounds: true` only `after` holds a step (`group` is then the first group with an unfinished step, kept for the
    callers that read it; it holds nothing back); without it, or left out, the build runs in rounds."""
    by_id = {s["id"]: s for s in steps}
    named = {x for g in groups for x in g}
    unplanned = [s["id"] for s in steps if s["id"] not in named]
    order = {s["id"]: i for i, s in enumerate(steps)}
    num = {s["id"]: i for i, s in enumerate(steps, 1)}
    out: dict[str, Any] = {"group": None, "run": [], "running": [], "failed": [], "unplanned": unplanned}
    if unplanned:
        return {**out, "state": "unsplit", "note": f"step {', '.join(str(num[x]) for x in unplanned)} is not in any group: split the build again first"}
    if not steps:
        return {**out, "state": "unsplit", "note": "the build has no steps"}
    if no_rounds(build):
        return {**out, **_plan_no_rounds(groups, steps)}
    for n, g in enumerate(groups, 1):
        ids = sorted([x for x in g if x in by_id], key=order.get)
        status = {x: by_id[x].get("status") or "todo" for x in ids}
        if all(v in FINISHED for v in status.values()):
            continue
        failed = [x for x in ids if status[x] == "failed"]
        running = [x for x in ids if status[x] == "running"]
        run = [] if failed else [x for x in ids if status[x] == "todo"]
        nums = lambda xs: ", ".join(str(num[x]) for x in xs)  # noqa: E731
        if failed:
            state, note = "blocked", f"group {n}: step {nums(failed)} failed; nothing more runs until it is fixed"
        elif run:
            state, note = "run", f"group {n}: run step {nums(run)}" + (f" (step {nums(running)} still running)" if running else "")
        else:
            state, note = "wait", f"group {n}: waiting for step {nums(running)}"
        return {**out, "state": state, "group": n, "run": run, "running": running, "failed": failed, "note": note}
    return {**out, "state": "all-done", "note": f"every step of {len(groups)} group{'' if len(groups) == 1 else 's'} is done: ready for testing"}


def _plan_no_rounds(groups: list[list[str]], steps: list[dict[str, Any]]) -> dict[str, Any]:
    """The no-rounds plan: {state, group, run, running, failed, note}. A todo step is due when every step in its
    `after` list is done or skipped (an id that names no step of the build holds nothing), and, for a "Prove it" step,
    every step before it too. Files are never looked at."""
    status = {s["id"]: s.get("status") or "todo" for s in steps}
    num = {s["id"]: i for i, s in enumerate(steps, 1)}
    nums = lambda xs: ", ".join(str(num[x]) for x in xs)  # noqa: E731
    if all(v in FINISHED for v in status.values()):
        return {"state": "all-done", "note": "every step is done: ready for testing"}
    group = next((n for n, g in enumerate(groups, 1) if any(status.get(x, "done") not in FINISHED for x in g)), None)
    failed = [s["id"] for s in steps if status[s["id"]] == "failed"]
    running = [s["id"] for s in steps if status[s["id"]] == "running"]
    still = f" (step {nums(running)} still running)" if running else ""
    if failed:
        return {"state": "blocked", "group": group, "running": running, "failed": failed,
                "note": f"step {nums(failed)} failed; no new step starts until it is fixed{still}"}
    run: list[str] = []
    held: dict[str, list[str]] = {}
    for i, s in enumerate(steps):
        if status[s["id"]] != "todo":
            continue
        needs = [a for a in s.get("after") or [] if a in status and a != s["id"]]
        if PROVES_RE.match(str(s.get("title") or "")) or PROVES_RE.match(str(s.get("text") or "")):
            needs += [o["id"] for o in steps[:i] if o["id"] not in needs]
        waits = sorted((a for a in needs if status[a] not in FINISHED), key=num.get)
        if waits:
            held[s["id"]] = waits
        else:
            run.append(s["id"])
    if run:
        return {"state": "run", "group": group, "run": run, "running": running, "note": f"run step {nums(run)}{still}"}
    if running:
        return {"state": "wait", "group": group, "running": running, "note": f"waiting for step {nums(running)}"}
    # nothing due and nothing running: the steps left wait on each other (an `after` list that goes in a circle)
    return {"state": "wait", "group": group,
            "note": "no step can start: " + "; ".join(f"step {num[x]} waits for step {nums(w)}" for x, w in held.items())}


# ---- the end of a run: every process it started is ended too ----------------------------------------------------

MARK = "AXF_SESSION"          # the run's name, on every process of the run (deploy/claude-headless.sh exports it)
PANE = "TMUX_PANE"            # the pane a process was started in (tmux sets it; a child keeps it)
POLL_S = 2.0                  # how often the keeper looks (AXF_PV1_KEEP_POLL)
GRACE_S = 5.0                 # SIGTERM, then SIGKILL after this (AXF_PV1_KEEP_GRACE)
KEEP_MAX_S = 3 * 86400        # a keeper never outlives this; the run is left as it is then
STARTED_RE = re.compile(r"^started (pid (\d+)|(\S+)) in ")


def _page() -> int:
    try:
        return int(os.sysconf("SC_PAGE_SIZE"))
    except (ValueError, OSError, AttributeError):
        return 4096


PAGE = _page()


def _ticks() -> float:
    try:
        return float(os.sysconf("SC_CLK_TCK"))
    except (ValueError, OSError, AttributeError):
        return 100.0


def _boot() -> float:
    try:
        for line in open("/proc/stat", encoding="ascii", errors="replace"):
            if line.startswith("btime "):
                return float(line.split()[1])
    except OSError:
        pass
    return 0.0


def procs() -> dict[int, dict[str, Any]]:
    """Every process on this machine: {pid: {ppid, start (epoch seconds), state, cpu (seconds used so far), rss
    (bytes of memory held)}}; {} without /proc."""
    out: dict[int, dict[str, Any]] = {}
    tck, boot = _ticks(), _boot()
    try:
        names = os.listdir("/proc")
    except OSError:
        return out
    for n in names:
        if not n.isdigit():
            continue
        try:
            with open(f"/proc/{n}/stat", "rb") as f:
                raw = f.read().decode("ascii", "replace")
        except OSError:
            continue
        rest = raw[raw.rfind(")") + 2:].split()   # after "pid (comm) ": state ppid … starttime is field 22
        try:
            out[int(n)] = {"state": rest[0], "ppid": int(rest[1]), "start": boot + int(rest[19]) / tck}
        except (IndexError, ValueError):
            continue
        try:   # utime + stime (fields 14, 15) and rss (field 24, in pages): what the step's measuring reads
            out[int(n)].update(cpu=(int(rest[11]) + int(rest[12])) / tck, rss=int(rest[21]) * PAGE)
        except (IndexError, ValueError):
            out[int(n)].update(cpu=0.0, rss=0)
    return out


def env_of(pid: int, keys: Iterable[str] = (MARK, PANE)) -> dict[str, str]:
    """The named variables of a process's environment ({} when it can't be read)."""
    want, out = set(keys), {}
    try:
        with open(f"/proc/{pid}/environ", "rb") as f:
            raw = f.read()
    except OSError:
        return out
    for kv in raw.split(b"\0"):
        k, _, v = kv.partition(b"=")
        key = k.decode("utf-8", "replace")
        if key in want:
            out[key] = v.decode("utf-8", "replace")
    return out


def descendants(roots: Iterable[int], table: dict[int, dict[str, Any]]) -> set[int]:
    """Every process under the roots (the roots not counted)."""
    kids: dict[int, list[int]] = {}
    for pid, p in table.items():
        kids.setdefault(p["ppid"], []).append(pid)
    out: set[int] = set()
    todo = list(roots)
    while todo:
        for k in kids.get(todo.pop(), []):
            if k not in out:
                out.add(k)
                todo.append(k)
    return out


def tmux_server() -> set[int]:
    """The tmux server's pid ({} without tmux or a server): never ended, whoever started it."""
    try:
        out = subprocess.run(["tmux", "list-sessions", "-F", "#{pid}"], capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        return set()
    return {int(x) for x in out.stdout.split() if x.isdigit()}


def protected(table: dict[int, dict[str, Any]]) -> set[int]:
    """This process, its ancestors, pid 1 and the tmux server."""
    keep, pid = {0, 1}, os.getpid()
    while pid > 1 and pid not in keep:
        keep.add(pid)
        pid = (table.get(pid) or {}).get("ppid", 0)
    return keep | tmux_server()


def _alive(pid: int, table: dict[int, dict[str, Any]] | None = None) -> bool:
    p = (table if table is not None else procs()).get(pid)
    return bool(p) and p["state"] not in ("Z", "X")


def marked(match, since: float = 0.0, panes: set[str] | None = None, table: dict[int, dict[str, Any]] | None = None) -> set[int]:
    """The live processes whose mark passes `match(value)`, started at or after `since`; with `panes`, a process that
    names a pane must name one of them (a newer run of the same name has panes of its own)."""
    table = procs() if table is None else table
    out = set()
    for pid, p in table.items():
        if p["state"] in ("Z", "X") or p["start"] < since - 1:
            continue
        env = env_of(pid)
        if MARK not in env or not match(env[MARK]):
            continue
        if panes is not None and env.get(PANE) and env[PANE] not in panes:
            continue
        out.add(pid)
    return out


def end_procs(pids: Iterable[int], grace: float | None = None) -> list[int]:
    """SIGTERM each, SIGKILL what is still there after the grace. Returns the pids that were running."""
    grace = float(os.environ.get("AXF_PV1_KEEP_GRACE") or GRACE_S) if grace is None else grace
    table = procs()
    live = [p for p in pids if _alive(p, table)]
    for p in live:
        try:
            os.kill(p, signal.SIGTERM)
        except OSError:
            pass
    until = time.time() + grace
    while time.time() < until:
        t = procs()
        if not any(_alive(p, t) for p in live):
            break
        time.sleep(0.1)
    t = procs()
    for p in live:
        if _alive(p, t):
            try:
                os.kill(p, signal.SIGKILL)
            except OSError:
                pass
    return live


def end_run(name: str, since: float = 0.0, panes: set[str] | None = None, tracked: dict[int, float] | None = None,
            roots: Iterable[int] = (), spare: Iterable[int] = (), rounds: int = 3) -> list[int]:
    """End every process of one run: marked with its name (and its panes), started since `since`, plus the noted
    tree (`tracked` {pid: start}, still the same process) and what is under `roots` now. `spare` is left running.
    Looks again after each round (a process may start another while it ends). Returns every pid ended."""
    gone: list[int] = []
    for _ in range(rounds):
        table = procs()
        hit = marked(lambda v: v == name, since, panes, table)
        hit |= {p for p, st in (tracked or {}).items() if p in table and abs(table[p]["start"] - st) < 0.05}
        hit |= descendants(roots, table)
        hit -= protected(table) | set(spare)
        hit = {p for p in hit if _alive(p, table)}
        if not hit:
            break
        gone += end_procs(hit)
    return sorted(set(gone))


def build_procs(prefix: str) -> list[int]:
    """The live processes of every run whose name starts with `prefix` (a build's `pv1-<build id>-`)."""
    if not prefix:
        return []
    table = procs()
    return sorted(marked(lambda v: v.startswith(prefix), table=table) - protected(table))


def end_build(prefix: str) -> list[int]:
    """End every process of every run of a build at once (recall, after a land). Returns the pids ended."""
    gone: list[int] = []
    for _ in range(3):
        hit = build_procs(prefix)
        if not hit:
            break
        gone += end_procs(hit)
    return sorted(set(gone))


def last_end(events: str, name: str, after: float) -> dict[str, Any] | None:
    """The launcher's last `session-end` line for this run name at or after `after` (epoch seconds), else None."""
    from datetime import datetime
    try:
        with open(events, encoding="utf-8", errors="replace") as f:
            lines = f.read().splitlines()[-5000:]
    except OSError:
        return None
    end = None
    for line in lines:
        try:
            e = json.loads(line)
            if not isinstance(e, dict):
                continue
            at = datetime.fromisoformat(str(e.get("at", "")).replace("Z", "+00:00")).timestamp()
        except ValueError:
            continue
        if e.get("event") == "session-end" and e.get("name") == name and at >= after - 1:
            end = e
    return end


def _panes(target: str) -> tuple[str, dict[str, int]]:
    """(session id, {pane id: pane pid}) of a tmux session: `=<name>` or its id `$N` (ids are never used again on a
    server, names are: a newer run of the same name gets a session of the same name). ('', {}) when it is not there."""
    try:
        out = subprocess.run(["tmux", "list-panes", "-s", "-t", target, "-F", "#{session_id} #{pane_id} #{pane_pid}"],
                             capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        return "", {}
    sid, res = "", {}
    for line in out.stdout.splitlines() if out.returncode == 0 else []:
        parts = line.split()
        if len(parts) == 3 and parts[1].startswith("%") and parts[2].isdigit():
            sid, res[parts[1]] = parts[0], int(parts[2])
    return sid, res


def _pane_ids() -> set[str] | None:
    """Every pane id on the tmux server (None when tmux can't be asked)."""
    try:
        out = subprocess.run(["tmux", "list-panes", "-a", "-F", "#{pane_id}"], capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return set(out.stdout.split()) if out.returncode == 0 else set()


USE_REFS = "refs/pv1-use"     # what a run on this host used: a git ref per run name (git is the record, no data file)


class Meter:
    """What a run's processes use while the keeper watches: CPU cores on average and at most, the most memory, the
    seconds. The shape a build pod's runner reports (`usage`), so a step on the VPS is measured like one on a pod."""

    def __init__(self, t0: float):
        self.t0, self.at, self.cpu, self.peak, self.mem = t0, t0, 0.0, 0.0, 0
        self.last: dict[int, float] = {}

    def look(self, tracked: dict[int, float], table: dict[int, dict[str, Any]]) -> None:
        now, used, mem = time.time(), 0.0, 0
        for p, st in tracked.items():
            x = table.get(p)
            if not x or abs(x["start"] - st) >= 0.05:
                continue
            used += max(0.0, x.get("cpu", 0.0) - self.last.get(p, 0.0))
            self.last[p] = x.get("cpu", 0.0)
            mem += x.get("rss", 0)
        dt = now - self.at
        if dt > 0.2:
            self.peak = max(self.peak, used / dt)
        self.cpu, self.mem, self.at = self.cpu + used, max(self.mem, mem), now

    def usage(self) -> dict[str, Any]:
        s = max(0.001, time.time() - self.t0)
        return {"cpuCores": round(self.cpu / s, 3), "cpuPeak": round(self.peak, 3), "memGb": round(self.mem / 2 ** 30, 3),
                "seconds": round(s, 1), "machine": machine()}


def machine() -> dict[str, Any]:
    """This machine's size: {cores, memGb}."""
    mem = 0.0
    try:
        for line in open("/proc/meminfo", encoding="ascii", errors="replace"):
            if line.startswith("MemTotal:"):
                mem = int(line.split()[1]) / 2 ** 20
                break
    except (OSError, ValueError, IndexError):
        pass
    return {"cores": os.cpu_count() or 1, "memGb": round(mem, 1)}


def use_ref(name: str) -> str:
    return f"{USE_REFS}/{name}"


def keep_use(name: str, usage: dict[str, Any], cwd: str | None = None) -> bool:
    """Keep what a run used under its name, as a git ref of the repo the run worked in (never a file)."""
    try:
        blob = subprocess.run(["git", "hash-object", "-w", "--stdin"], input=json.dumps(usage), capture_output=True, text=True, timeout=30, cwd=cwd)
        if blob.returncode != 0 or not blob.stdout.strip():
            return False
        return subprocess.run(["git", "update-ref", use_ref(name), blob.stdout.strip()], capture_output=True, timeout=30, cwd=cwd).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def read_use(name: str, cwd: str, drop: bool = False) -> dict[str, Any] | None:
    """What a run of this name used (keep_use), or None; `drop` removes the ref once read."""
    try:
        out = subprocess.run(["git", "cat-file", "-p", use_ref(name)], capture_output=True, text=True, timeout=30, cwd=cwd)
        got = json.loads(out.stdout) if out.returncode == 0 else None
        if drop and out.returncode == 0:
            subprocess.run(["git", "update-ref", "-d", use_ref(name)], capture_output=True, timeout=30, cwd=cwd)
    except (OSError, subprocess.TimeoutExpired, ValueError):
        return None
    return got if isinstance(got, dict) else None


def keep(name: str, argv: list[str], events: str, after: float, poll: float | None = None, max_s: float = KEEP_MAX_S) -> dict[str, Any]:
    """The step keeper: start the headless launcher (`argv`) with the run's mark, watch the run until it is over, then
    end every process it started. Returns {how: end | gone | none | cap, ended: [pids]}."""
    poll = float(os.environ.get("AXF_PV1_KEEP_POLL") or POLL_S) if poll is None else poll
    t0 = time.time()
    env = {**os.environ, MARK: name}
    env.pop(PANE, None)
    proc = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env, text=True)
    session, pid = "", 0
    assert proc.stdout is not None
    for line in proc.stdout:   # the launcher's one line: "started <tmux session> in …" or "started pid N in …"
        m = STARTED_RE.match(line.strip())
        if m:
            session, pid = (m.group(3) or ""), int(m.group(2) or 0)
            break
    import threading
    threading.Thread(target=lambda: [None for _ in proc.stdout], daemon=True).start()   # nothing it writes blocks it
    sid, panes = _panes(f"={session}") if session else ("", {})
    for _ in range(20):
        if panes or not session:
            break
        time.sleep(0.1)
        sid, panes = _panes(f"={session}")
    ids = set(panes)
    roots = set(panes.values()) or ({pid} if pid else {proc.pid})
    tracked: dict[int, float] = {}
    meter = Meter(t0)
    how = "none" if not session and not pid else "cap"
    while how == "cap" and time.time() - t0 < max_s:
        table = procs()
        for p in descendants(roots, table):
            tracked.setdefault(p, table[p]["start"])
        meter.look(tracked, table)
        if last_end(events, name, after):
            how = "end"
            break
        if session:
            if sid:   # panes opened later in the same session (never a newer session of the same name)
                now = _panes(sid)[1]
                ids |= set(now)
                roots |= set(now.values())
            live = _pane_ids()
            if live is not None and not (ids & live):
                how = "gone"
                break
        elif not any(_alive(r, table) for r in roots) and proc.poll() is not None:
            how = "gone"
            break
        time.sleep(poll)
    if how == "cap":
        return {"how": how, "ended": []}
    keep_use(name, meter.usage())   # what the run used, for the step's measurement (launcher.settle says it with its end)
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        pass
    spare: set[int] = set()
    if how == "end" and session:   # the pane shows the result and closes by itself: it and its close-wait stay
        table = procs()
        spare = set(panes.values()) | {p for p, x in table.items() if x["ppid"] in panes.values()}
    ended = end_run(name, t0, ids or None, tracked, roots if how == "gone" else (), spare)
    return {"how": how, "ended": ended}


def keeper_argv(name: str, argv: list[str], events: str, after: float) -> list[str]:
    """How the launcher starts the keeper for one run."""
    return [sys.executable, "-I", os.path.abspath(__file__), "keep", "--name", name, "--events", events,
            "--after", repr(float(after)), "--", *argv]


def _main(args: list[str]) -> int:
    if not args or args[0] != "keep" or "--" not in args:
        print("usage: runner.py keep --name <run> --events <events.jsonl> --after <epoch> -- <launcher argv…>", file=sys.stderr)
        return 2
    cut = args.index("--")
    opts, argv = args[1:cut], args[cut + 1:]
    o = dict(zip(opts[::2], opts[1::2]))
    if not o.get("--name") or not argv:
        return 2
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    r = keep(o["--name"], argv, o.get("--events") or "", float(o.get("--after") or 0))
    return 0 if r["how"] != "none" else 1


if __name__ == "__main__":
    sys.exit(_main(sys.argv[1:]))
