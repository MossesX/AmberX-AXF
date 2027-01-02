"""The pipeline's hang check: a dead run is stopped within seven minutes, and a working one never is.

Until now a run was called hung when it had written nothing to its log or raw stream for jam.HANG_S (15 minutes), and
that one sign was wrong both ways. On Dec 31 2026 step s-548d1625 of p-6b1ca5c2 had done its work and was waiting for
its own tests, which were busy: it was silent, so it was stopped and a failed try was counted. And it was stopped after
19 minutes, not 15: the passes did run every two minutes, but the server was busy (the throttle was on from 10:01 to
10:25), which holds the stop, and the time it was held was still counted as silence, so the first pass after the load
cleared found 19 minutes and stopped the run on the spot.

**Nothing means all three signs at once** (`probe`), for the whole hang time:

1. no new output: the size and time of the run's log (`<name>.log`) and raw stream (`<name>.jsonl`) in its worktree;
2. no file written in the step's worktree: the newest file or folder time in it (`newest`), and the worktree's own
   git files, so a commit counts. Only the launcher's own files (OWN) and the insides of HEAVY folders are left out;
3. no processor time used by the run or by anything it started: the run's process tree is read from /proc (`tree`)
   and its processor time is added up. Every process seen is remembered with its start time, so a child that was
   handed to init is still counted, and still stopped. Below BUSY (a share of one processor) counts as nothing: a
   Claude session that only waits uses one to two percent by itself (measured), a test that is working far more.
   A run that thinks uses no more processor time than one that waits (measured: two to three percent), and its raw
   stream only gets whole messages, so a long answer would look like nothing. What does show it is the answer
   coming in: about 1 KB a second on the run's network connections while Claude thinks or writes, nothing while it
   waits (measured, `received`). So bytes received by the run's processes, at NET_BUSY or more, count as this sign too.
   The launcher's own helpers beside the run (HELPERS: watch live, the token keeper, the stream printer) are never
   a sign: watch live alone uses four to five percent of a processor for as long as the session lives (measured),
   dead run or not. They are still part of the tree, and are stopped with it.

**Held time never counts.** `check` is told when the pipeline is paused, the run waits for an account, or the runs are
slowed down because the server is busy (`held`). The run is kept, and the seconds between two looks of which either
was held are taken off the silence, so a run is never stopped the moment a hold ends.

**A run that ended its turn while its own tests go on** is not a dead run: `check(..., ended_at=<when it ended>)`
answers `tests` while processes the run left behind are still there (the caller waits instead of collecting, and no
try is counted), `over` once they have gone on for TESTS_MAX_S (20 minutes) or have done nothing for the hang time
(the caller stops them with `stop(run, only_loose=True)` and collects the run as it ended), `ended` when nothing is left.

**The stop** (`stop`) ends every process of the run's tree: first asked (SIGTERM), then killed, looked at again twice
for late children, then the run's tmux session. Only that tree: a process is stopped only when it hangs under the
run's own session, or was seen there before and still has the same start time. Never this process or one above it,
never another run's, the pipeline's or the server's.

**No data file.** What the last look saw (times, sizes, the processes and their processor time) is kept in this
process and, so the next pass (a new process, every two minutes) reads on where this one stopped, as one option of
the tmux server the runs live in (`@axf_hang_<name>`; `forget` takes it away). Without tmux it lives in this process only.

**Safe from a timer.** `check`, `stop` and `forget` take one lock and touch nothing of the pass's own, so `every`
(a thread of its own, CHECK_S apart) can look at every run while the pass is busy with something slow. A look every
minute and five minutes of nothing is a stop within seven minutes of the last sign, also when the last sign was
processor time (seen at a look, not at its own time).

What the wiring takes from here: `Run`, `check`, `stop`, `line`, `forget`, `hang_s` (hangMinutes: 5 unless set, 2 at
the least), `BRIEF_LINES` (the two lines for every step's brief), `every`, and EXIT (read like jam.HUNG_EXIT).
"""
from __future__ import annotations

import base64
import fnmatch
import json
import os
import re
import shutil
import signal
import subprocess
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, NamedTuple

DEFAULT_MIN = 5          # hangMinutes when Brett set nothing
MIN_MIN = 2              # hangMinutes may go down to this, never lower
MAX_MIN = 240
CHECK_S = 60             # how far apart the looks of `every` are (at least every two minutes; one keeps it under seven)
TESTS_MAX_S = 20 * 60    # how long a run that ended its turn may leave its own tests going
GRACE_S = 3.0            # how long a stopped run gets to end by itself before it is killed
BUSY = 0.05              # share of one processor, over the time between two looks, from which the run counts as working
NET_BUSY = 300           # bytes a second received by the run's processes from which an answer counts as coming in
NET_MIN = 2048           # and never fewer bytes than this between two looks (keep-alives are a few hundred)
WALK_S = 5.0             # the longest one walk of a worktree may take; a walk cut off counts as "a file may have been written"
EXIT = 124               # the exit a stopped hung run is read as (jam.HUNG_EXIT)
OWN = ("pv1-*.log", "pv1-*.jsonl", ".axf-watch-live.log")   # the launcher's own files in a worktree (launcher.OWN_FILES)
HELPERS = ("watch-live.mjs", "claude-token-save.mjs", "claude-stream.mjs", "claude-login-notify.mjs")   # deploy/claude-headless.sh starts these beside a run
HEAVY = ("node_modules",)   # only the folders in these are looked at, two levels down: a package added or removed shows there
GIT_FILES = ("HEAD", "index", "ORIG_HEAD", "logs/HEAD", "COMMIT_EDITMSG")
TMUX = ["tmux"]          # the tmux the runs live in (a test names a server of its own)
HELD = {"paused": "the pipeline is paused", "account": "the run waits for an account",
        "throttled": "the runs are slowed down because the server is busy"}
BRIEF_LINES = ("Run your tests in the foreground, with a time limit on each command (for example `timeout 600 <command>`). "
               "Never start a test in the background and wait for it.\n"
               "Never end on \"still running\": before your last message every test you started has ended, and the message "
               "says what passed and what failed.")

_TICK = os.sysconf("SC_CLK_TCK") if hasattr(os, "sysconf") else 100
_LOCK = threading.RLock()
_MEM: dict[str, dict[str, Any]] = {}


@dataclass(frozen=True)
class Run:
    """One run, as host/__init__.py collect knows it: its name (jam.run_name), the worktree it works in (where its log
    `<name>.log` and raw stream `<name>.jsonl` are), and when it was launched (its brief file's time). `pids` names
    its first processes when there is no tmux session to ask (a run started without tmux, a test)."""
    name: str
    worktree: Path | str
    launched: float = 0.0
    pids: tuple[int, ...] | None = None


class Proc(NamedTuple):
    ppid: int
    sid: int
    start: int    # clock ticks since boot: with the pid, this names one process for good
    own: int      # processor ticks it used itself
    kids: int     # processor ticks of children it has waited for
    state: str
    comm: str


# ── the setting ─────────────────────────────────────────────────────────────────────────────────────────────────────

def hang_minutes(settings: dict[str, Any] | None) -> int:
    """hangMinutes from the plugin's settings: 5 when nothing is set (or what is set is no number), else the value
    Brett set, held between 2 and 240."""
    v = (settings or {}).get("hangMinutes")
    if v is None or isinstance(v, bool):
        return DEFAULT_MIN
    try:
        n = int(float(v))
    except (TypeError, ValueError):
        return DEFAULT_MIN
    return max(MIN_MIN, min(n, MAX_MIN))


def hang_s(settings: dict[str, Any] | None) -> int:
    """The hang time in seconds (what drive.py apply_settings sets)."""
    return hang_minutes(settings) * 60


# ── the run's processes ─────────────────────────────────────────────────────────────────────────────────────────────

def procs() -> dict[int, Proc]:
    """Every process on the host, from /proc/<pid>/stat."""
    out: dict[int, Proc] = {}
    try:
        names = os.listdir("/proc")
    except OSError:
        return out
    for d in names:
        if not d.isdigit():
            continue
        try:
            with open(f"/proc/{d}/stat", "rb") as fh:
                raw = fh.read().decode("utf-8", "replace")
            r = raw.rfind(")")
            f = raw[r + 2:].split()
            out[int(d)] = Proc(int(f[1]), int(f[3]), int(f[19]), int(f[11]) + int(f[12]), int(f[13]) + int(f[14]), f[0], raw[raw.find("(") + 1:r])
        except (OSError, IndexError, ValueError):
            continue   # it ended while it was read
    return out


def _above_me(table: dict[int, Proc]) -> set[int]:
    """This process and every one above it (the pass, its cron shell, a test's runner), plus init: never in a tree."""
    out, p = {0, 1}, os.getpid()
    while p > 1 and p not in out:
        out.add(p)
        p = table[p].ppid if p in table else 0
    return out


def tree(roots: list[int] | set[int], known: dict[int, int] | None = None, table: dict[int, Proc] | None = None) -> dict[int, Proc]:
    """The run's processes: its first ones (`roots`), every process seen before that is still the same one (`known`:
    pid -> start time), everything started by one of them, and everything in a session one of them leads (so a child
    handed to init is found while its session's leader lives; afterwards because it was seen before)."""
    table = procs() if table is None else table
    out_of = _above_me(table)
    kids: dict[int, list[int]] = {}
    sess: dict[int, list[int]] = {}
    for pid, p in table.items():
        kids.setdefault(p.ppid, []).append(pid)
        sess.setdefault(p.sid, []).append(pid)
    todo = [p for p in roots if p in table and p not in out_of]
    todo += [p for p, start in (known or {}).items() if p in table and table[p].start == start and p not in out_of]
    seen: set[int] = set()
    while todo:
        p = todo.pop()
        if p in seen:
            continue
        seen.add(p)
        for c in kids.get(p, []) + (sess.get(p, []) if table[p].sid == p else []):
            if c not in seen and c not in out_of:
                todo.append(c)
    return {p: table[p] for p in seen}


def _attached(roots: set[int], members: dict[int, Proc]) -> set[int]:
    """The members that still hang under a living first process of the run (the launcher's own); the others are loose:
    what the run left behind."""
    kids: dict[int, list[int]] = {}
    for pid, p in members.items():
        kids.setdefault(p.ppid, []).append(pid)
    todo, seen = [r for r in roots if r in members and members[r].state != "Z"], set()
    while todo:
        p = todo.pop()
        if p not in seen:
            seen.add(p)
            todo += kids.get(p, [])
    return seen


def _helpers(members: dict[int, Proc]) -> set[int]:
    """The members that are the launcher's own helpers (HELPERS, by the script they run), and everything under them."""
    kids: dict[int, list[int]] = {}
    for pid, p in members.items():
        kids.setdefault(p.ppid, []).append(pid)
    todo: list[int] = []
    for pid in members:
        try:
            with open(f"/proc/{pid}/cmdline", "rb") as fh:
                args = fh.read(4096).split(b"\0")[:4]
        except OSError:
            continue
        if any(a.decode("utf-8", "replace").rsplit("/", 1)[-1] in HELPERS for a in args):
            todo.append(pid)
    seen: set[int] = set()
    while todo:
        p = todo.pop()
        if p not in seen:
            seen.add(p)
            todo += kids.get(p, [])
    return seen


def _tmux(*args: str) -> str | None:
    """A tmux command's output, None when there is no tmux, no server, or it failed."""
    if not shutil.which(TMUX[0]):
        return None
    try:
        out = subprocess.run([*TMUX, *args], capture_output=True, text=True, timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return out.stdout if out.returncode == 0 else None


def sessions(name: str) -> list[str]:
    """The tmux sessions of a run (`axf-<name>` / `axf-<name>-HHMMSS`, the launcher's), exactly those."""
    mine = re.compile(r"^axf-" + re.escape(name) + r"(-\d{6})?$")
    return [x for x in (_tmux("list-sessions", "-F", "#S") or "").split() if mine.match(x)]


def _roots(run: Run) -> set[int]:
    if run.pids is not None:
        return {int(p) for p in run.pids}
    out: set[int] = set()
    for s in sessions(run.name):
        out |= {int(x) for x in (_tmux("list-panes", "-s", "-t", f"={s}", "-F", "#{pane_pid}") or "").split() if x.isdigit()}
    return out


def received(pids: set[int]) -> int | None:
    """Bytes received so far on the network connections these processes hold open (`ss -tinp`), None when ss is not
    there or failed. A connection that closed takes its bytes with it, so only growth between two looks says anything."""
    if not shutil.which("ss"):
        return None
    if not pids:
        return 0
    try:
        out = subprocess.run(["ss", "-tinpH"], capture_output=True, text=True, timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if out.returncode != 0:
        return None
    total, mine = 0, False
    for ln in out.stdout.splitlines():
        if "pid=" in ln:   # a connection's own line names who holds it; its numbers follow on the same or the next line
            mine = any(int(p) in pids for p in re.findall(r"pid=(\d+)", ln))
        m = re.search(r"\bbytes_received:(\d+)", ln)
        if m and mine:
            total += int(m.group(1))
    return total


# ── what the last look saw ──────────────────────────────────────────────────────────────────────────────────────────

def _key(name: str) -> str:
    return "@axf_hang_" + re.sub(r"[^A-Za-z0-9_-]", "_", name)


def _load(run: Run) -> dict[str, Any] | None:
    """What the last look at this run saw, None when there was none. A look from before the run was launched (a run
    of the same name that was stopped and sent again) or in another worktree is not this run's, and is not used."""
    st = _MEM.get(run.name)
    if st is None:
        raw = (_tmux("show-options", "-sv", _key(run.name)) or "").strip()
        if not raw:
            return None
        try:
            st = json.loads(base64.urlsafe_b64decode(raw.encode()).decode())
        except (ValueError, UnicodeDecodeError):
            return None
    if not isinstance(st, dict) or st.get("worktree") != str(run.worktree) or st.get("at", 0.0) < run.launched:
        return None
    return st


def _save(run: Run, st: dict[str, Any]) -> None:
    _MEM[run.name] = st
    _tmux("set-option", "-s", _key(run.name), base64.urlsafe_b64encode(json.dumps(st, separators=(",", ":")).encode()).decode())


def forget(run: Run | str) -> None:
    """Drop what is remembered of a run (it was collected, stopped or given up)."""
    name = run if isinstance(run, str) else run.name
    with _LOCK:
        _MEM.pop(name, None)
        _tmux("set-option", "-su", _key(name))


# ── the three signs ─────────────────────────────────────────────────────────────────────────────────────────────────

def _gitdir(wt: Path) -> Path | None:
    g = wt / ".git"
    if g.is_dir():
        return g
    try:
        text = g.read_text(errors="replace").strip()
    except OSError:
        return None
    return (wt / text[len("gitdir:"):].strip()).resolve() if text.startswith("gitdir:") else None


def newest(run: Run, budget: float = WALK_S) -> dict[str, Any]:
    """The newest thing written in the run's worktree: {at, path, whole}. Every file and folder counts, whatever git
    thinks of it (a build's output, a cache, a test's scratch files all show work), and so do the worktree's own git
    files (a commit, a checkout). Left out: the launcher's own files at the top (OWN, the run's log and raw stream:
    that is the first sign), links (never followed) and the files inside HEAVY folders. `whole` is False when the walk
    ran out of time, which `check` reads as "a file may have been written"."""
    wt = Path(run.worktree)
    skip = (*OWN, f"{run.name}.log", f"{run.name}.jsonl", ".git")
    best, path, whole, n, end = 0.0, "", True, 0, time.monotonic() + budget
    todo: list[tuple[str, int]] = [(str(wt), 0)]
    while todo and whole:
        d, heavy = todo.pop()
        try:
            it = os.scandir(d)
        except OSError:
            continue
        with it:
            for e in it:
                n += 1
                if n % 2000 == 0 and time.monotonic() > end:
                    whole = False
                    break
                try:
                    if heavy == 0 and d == str(wt) and any(fnmatch.fnmatch(e.name, p) for p in skip):
                        continue
                    is_dir = e.is_dir(follow_symlinks=False)
                    if heavy and not is_dir:
                        continue
                    m = e.stat(follow_symlinks=False).st_mtime
                except OSError:
                    continue
                if m > best:
                    best, path = m, e.path
                if is_dir:
                    deep = heavy + 1 if heavy or e.name in HEAVY else 0
                    if deep <= 2:
                        todo.append((e.path, deep))
    g = _gitdir(wt)
    for name in GIT_FILES if g else ():
        try:
            m = (g / name).stat().st_mtime
        except OSError:
            continue
        if m > best:
            best, path = m, f".git/{name}"
    try:
        path = str(Path(path).relative_to(wt)) if path and not path.startswith(".git/") else path
    except ValueError:
        pass
    return {"at": best, "path": path, "whole": whole}


def output(run: Run) -> dict[str, Any]:
    """The run's own words: {at: the newer time of its log and raw stream (0 = neither is there), sig: their sizes and
    times}."""
    sig: list[float] = []
    for f in (Path(run.worktree) / f"{run.name}.log", Path(run.worktree) / f"{run.name}.jsonl"):
        try:
            st = f.stat()
            sig += [st.st_size, st.st_mtime]
        except OSError:
            sig += [-1, 0]
    return {"at": max(sig[1], sig[3]), "sig": sig}


def probe(run: Run, before: dict[str, Any] | None = None) -> dict[str, Any]:
    """One look at one run: the three signs as they are now, and what changed since `before` (the look before this
    one, None on the first).

    {at, output: {at, sig}, file: {at, path, whole}, cpu: {usedS: processor seconds used since `before` by the run
    and everything it started, the launcher's helpers left out (None on the first look), netB: bytes they received over the network since `before`
    (None on the first look or without ss), procs: living processes, loose: living ones no longer under the run's
    first process}, pids: {pid: [start, own, kids, 1 for a launcher's helper]}, roots: [pid], net: bytes received so far}"""
    now = time.time()
    old = {int(k): v for k, v in ((before or {}).get("pids") or {}).items()}
    roots = _roots(run) | {int(r) for r in (before or {}).get("roots") or []}
    members = tree(roots, {p: v[0] for p, v in old.items()})
    helpers = _helpers(members)
    own = kids = 0
    for pid, p in members.items():
        if pid in helpers:
            continue
        was = old.get(pid)
        same = was is not None and was[0] == p.start
        own += p.own - (was[1] if same else 0)
        kids += p.kids - (was[2] if same else 0)
    # a process that ended hands its whole processor time to the one that waited for it: only what it used since the
    # last look is new
    gone = sum(v[1] + v[2] for pid, v in old.items() if not v[3] and (pid not in members or members[pid].start != v[0]))
    used = None if before is None else max(0, own) + max(0, kids - gone)
    living = {pid for pid, p in members.items() if p.state != "Z"}
    live_roots = {r for r in roots if r in living}
    net = received(living - helpers)
    was_net = (before or {}).get("net")
    return {"at": now, "output": output(run), "file": newest(run),
            "cpu": {"usedS": None if used is None else used / _TICK,
                    "netB": None if net is None or was_net is None else max(0, net - was_net),
                    "procs": len(living), "loose": len(living - _attached(live_roots, members))},
            "pids": {str(pid): [p.start, p.own, p.kids, int(pid in helpers)] for pid, p in members.items()}, "roots": sorted(live_roots), "net": net}


# ── what it was doing last ──────────────────────────────────────────────────────────────────────────────────────────

def _tail(f: Path, size: int = 200_000) -> str:
    try:
        with open(f, "rb") as fh:
            fh.seek(0, os.SEEK_END)
            fh.seek(max(0, fh.tell() - size))
            return fh.read().decode("utf-8", "replace")
    except OSError:
        return ""


def last_doing(run: Run, chars: int = 160) -> str:
    """What the run was doing last, in a few words: the last tool it called in its raw stream (with its command, file
    or pattern), else the last thing it said, else the last line of its log; '' when it never wrote a word."""
    said = ""
    for ln in reversed(_tail(Path(run.worktree) / f"{run.name}.jsonl").splitlines()):
        if '"assistant"' not in ln:
            continue
        try:
            blocks = json.loads(ln).get("message", {}).get("content") or []
        except (ValueError, AttributeError):
            continue
        for b in reversed(blocks if isinstance(blocks, list) else []):
            if not isinstance(b, dict):
                continue
            if b.get("type") == "tool_use":
                arg = b.get("input") if isinstance(b.get("input"), dict) else {}
                what = next((str(arg[k]) for k in ("command", "file_path", "pattern", "description", "prompt", "url") if arg.get(k)), "")
                said = f"{b.get('name') or 'a tool'}{': ' + what if what else ''}"
            elif b.get("type") == "text" and str(b.get("text") or "").strip():
                said = "it said: " + str(b["text"]).strip().splitlines()[-1]
            if said:
                break
        if said:
            break
    if not said:
        lines = [x.strip() for x in _tail(Path(run.worktree) / f"{run.name}.log", 20_000).splitlines() if x.strip()]
        said = lines[-1] if lines else ""
    said = " ".join(said.split())
    return said if len(said) <= chars else said[:chars - 1] + "…"


# ── the verdict ─────────────────────────────────────────────────────────────────────────────────────────────────────

def _mins(s: float) -> str:
    s = int(s)
    return f"{s // 60} min" if s >= 120 or s % 60 == 0 and s else f"{s // 60} min {s % 60} s" if s >= 60 else f"{s} s"


def verdict(st: dict[str, Any], now: float, hang: float, held: str = "", ended_at: float | None = None,
            tests_max: float = TESTS_MAX_S) -> dict[str, Any]:
    """Keep or stop, from what the looks so far add up to (`st`, as `check` keeps it). Pure: nothing is read or stopped.

    Not ended: `keep`, or `stop` when all three signs showed nothing for the whole hang time, held time taken off.
    Ended (ended_at): `ended` when the run left nothing behind, `tests` while what it left is still going, `over` when
    that went on for tests_max or did nothing for the hang time. → {verdict, silentS, why}"""
    silent = max(0.0, now - st["last"] - st.get("held", 0.0))
    if ended_at is not None:
        if not st.get("loose"):
            return {"verdict": "ended", "silentS": int(silent), "why": "the run ended and left nothing going"}
        going = max(0.0, now - ended_at - st.get("endHeld", 0.0))
        if held:
            return {"verdict": "tests", "silentS": int(silent), "goingS": int(going), "why": f"the run ended its turn, its own tests are still going; {HELD.get(held, held)}"}
        if going >= tests_max:
            return {"verdict": "over", "silentS": int(silent), "goingS": int(going),
                    "why": f"the run ended its turn and its own tests were still going {_mins(going)} later (the limit is {_mins(tests_max)})"}
        if silent >= hang:
            return {"verdict": "over", "silentS": int(silent), "goingS": int(going),
                    "why": f"the run ended its turn and what it left behind did nothing for {_mins(silent)}"}
        return {"verdict": "tests", "silentS": int(silent), "goingS": int(going),
                "why": f"the run ended its turn {_mins(going)} ago and its own tests are still going (they get {_mins(tests_max)})"}
    if held:
        return {"verdict": "keep", "silentS": int(silent), "why": f"{HELD.get(held, held)}: that time does not count"}
    if silent >= hang:
        return {"verdict": "stop", "silentS": int(silent), "why": f"no output, no file written, no processor time used and no answer coming in for {_mins(silent)}"}
    return {"verdict": "keep", "silentS": int(silent),
            "why": f"last sign {_mins(silent)} ago: {st.get('lastWhat') or 'it was launched'}" if silent >= 1 else f"working: {st.get('lastWhat') or 'just launched'}"}


def check(run: Run, hang: float = DEFAULT_MIN * 60, held: str = "", ended_at: float | None = None,
          tests_max: float = TESTS_MAX_S) -> dict[str, Any]:
    """Look at one run now and say what to do with it. Safe to call from a timer or a thread of its own, and as often
    as wanted (two calls a moment apart are two looks; nothing is counted twice).

    run: the run (Run). hang: the hang time in seconds (`hang_s(settings)`). held: '' or why no silence counts now:
    'paused' (the pipeline is paused), 'account' (jam.waits_on says it waits for one), 'throttled' (throttle.ACTIVE).
    ended_at: when the launcher said the run ended (launcher.run_end's `at`, epoch seconds), None while it runs.

    → {verdict: keep | stop | tests | over | ended, silentS, why, doing, signs: {output, file, cpu}, procs, loose,
       line (stop and over: the step's line, before anything is stopped)}
    Nothing is stopped here: on `stop` the caller calls `stop(run)` and reads the run as ended with EXIT; on `over`
    `stop(run, only_loose=True)`, then collects the run as it ended."""
    with _LOCK:
        before = _load(run)
        p = probe(run, before)
        now = p["at"]
        if before is None:   # the first look: the processor sign needs a second one, so the silence starts here
            st: dict[str, Any] = {"worktree": str(run.worktree), "last": now, "lastWhat": "", "held": 0.0, "endHeld": 0.0}
            dt = 0.0
        else:
            st = dict(before)
            dt = max(0.0, now - before["at"])
        signs: list[tuple[float, str]] = []
        if before is not None and p["output"]["sig"] != before.get("out"):
            signs.append((min(now, p["output"]["at"] or now), "it wrote to its log"))
        if not p["file"]["whole"]:
            signs.append((now, "its worktree is too big to look through in time, so a file may have been written"))
        elif before is not None and p["file"]["at"] > before.get("fileAt", 0.0):
            signs.append((min(now, p["file"]["at"]), f"it wrote {p['file']['path']}"))
        used = p["cpu"]["usedS"]
        if used is not None and used >= max(2 / _TICK, BUSY * dt):
            signs.append((now, f"it or something it started used {used:.1f} s of processor time"))
        got = p["cpu"]["netB"]
        if got is not None and got >= max(NET_MIN, NET_BUSY * dt):
            signs.append((now, f"an answer was coming in ({got // 1024} KB received)"))
        if before is None:
            known = [(p["output"]["at"], "it wrote to its log"), (p["file"]["at"], f"it wrote {p['file']['path']}")]
            st["lastWhat"] = max(known)[1] if max(known)[0] else ""
        if signs:
            at, what = max(signs)
            if at >= st["last"]:
                st.update(last=at, lastWhat=what, held=0.0)
        was_held = bool(st.get("wasHeld"))
        if (held or was_held) and dt:
            st["held"] = st.get("held", 0.0) + min(dt, max(0.0, now - st["last"]))
            if ended_at is not None:
                st["endHeld"] = st.get("endHeld", 0.0) + min(dt, max(0.0, now - ended_at))
        st.update(at=now, out=p["output"]["sig"], fileAt=max(p["file"]["at"], st.get("fileAt", 0.0)), pids=p["pids"],
                  roots=p["roots"], net=p["net"], wasHeld=bool(held), loose=p["cpu"]["loose"])
        _save(run, st)
        res = verdict(st, now, hang, held, ended_at, tests_max)
        res.update(doing=last_doing(run), signs={"output": p["output"], "file": p["file"], "cpu": p["cpu"]},
                   procs=p["cpu"]["procs"], loose=p["cpu"]["loose"])
        if res["verdict"] in ("stop", "over"):
            res["line"] = line(res)
        return res


# ── the stop ────────────────────────────────────────────────────────────────────────────────────────────────────────

def stop(run: Run, only_loose: bool = False, grace: float = GRACE_S) -> dict[str, Any]:
    """Stop everything the run started, tests in the background too, and nothing else: every process of its tree is
    asked to end (SIGTERM), what is still there after `grace` is killed, and the tree is read again twice for children
    started meanwhile; then the run's tmux session is closed. `only_loose` (a run that ended its turn) stops only what
    no longer hangs under the launcher, and leaves the session. A process is only ever signalled when it is in the
    run's tree now and has the start time it was read with.

    → {stopped: how many, procs: [names], sessions: [closed], left: [pids that would not end], text}"""
    with _LOCK:
        st = _load(run) or {}
        known = {int(k): v[0] for k, v in (st.get("pids") or {}).items()}
        roots = _roots(run) | {int(r) for r in st.get("roots") or []}
        hit: dict[int, str] = {}
        had = [] if only_loose else sessions(run.name)
        panes = {int(x) for s in had for x in (_tmux("list-panes", "-s", "-t", f"={s}", "-F", "#{pane_pid}") or "").split() if x.isdigit()}
        for sig, wait in ((signal.SIGTERM, grace), (signal.SIGKILL, 2.0), (signal.SIGKILL, 2.0)):
            table = procs()
            members = tree(roots, known, table)
            known.update({pid: p.start for pid, p in members.items()})
            attached = _attached({r for r in roots if r in members}, members) if only_loose else set()
            aim = {pid: p for pid, p in members.items() if p.state != "Z" and pid not in attached}
            if not aim:
                break
            for pid, p in sorted(aim.items()):
                try:
                    os.kill(pid, sig)
                    hit[pid] = p.comm
                except (ProcessLookupError, PermissionError):
                    pass
            end = time.monotonic() + wait
            while time.monotonic() < end:
                now = procs()
                if not any(pid in now and now[pid].start == p.start and now[pid].state != "Z" for pid, p in aim.items()):
                    break
                time.sleep(0.05)
        for s in [] if only_loose else sessions(run.name):
            _tmux("kill-session", "-t", f"={s}")
        still = [] if only_loose else sessions(run.name)
        closed = [s for s in had if s not in still]   # a session whose last process was stopped ends by itself
        end = time.monotonic() + 2.0   # a session's own process is gone only once tmux has reaped it: wait for that
        while panes and time.monotonic() < end:
            table = procs()
            if not any(pid in table and (pid not in known or table[pid].start == known[pid]) for pid in panes):
                break
            time.sleep(0.05)
        table = procs()
        left = sorted(pid for pid in hit if pid in table and table[pid].start == known.get(pid) and table[pid].state != "Z")
        if not left and not only_loose:
            forget(run)
        n = len(hit) - len(left)
        text = (f"stopped {n} process{'' if n == 1 else 'es'} it had started" if hit else "it had no process left to stop") + \
               (f" and closed its session ({', '.join(closed)})" if closed else "") + \
               (f"; {len(left)} would not end (pid {', '.join(map(str, left))})" if left else "")
        return {"stopped": n, "procs": sorted(set(hit.values())), "sessions": closed, "left": left, "text": text}


# ── the step's line ─────────────────────────────────────────────────────────────────────────────────────────────────

def line(res: dict[str, Any], stopped: dict[str, Any] | None = None) -> str:
    """The step's line in plain words, from `check`'s answer (and `stop`'s, once it is stopped): how long it was
    silent, what it was doing last, and that it was stopped."""
    doing = f" The last thing it did: {res['doing']}." if res.get("doing") else " It never wrote a word."
    what = f" ({stopped['text']})" if stopped else ""
    if res.get("verdict") == "over":
        return (f"The run had ended its turn but left its own tests going; {res.get('why', '').split('; ')[-1].replace('the run ended its turn and ', '')}, "
                f"so they were stopped{what} and the run is read as it ended.{doing}")
    return (f"The run was silent for {_mins(res.get('silentS', 0))}: no output, no file written in its worktree, no processor time "
            f"used by it or by anything it started and no answer coming in from Claude. It was stopped{what}.{doing}")


# ── a timer of its own ──────────────────────────────────────────────────────────────────────────────────────────────

def every(look: Callable[[], Any], seconds: float = CHECK_S) -> Callable[[], None]:
    """Call `look` now and then every `seconds`, on a thread of its own, until the function this returns is called
    (the end of the pass). So the hang check goes on while the pass is busy with something slow (a split, a merge,
    GitHub). A look that raises is dropped and the next one is made as usual; the thread never outlives the process."""
    done = threading.Event()

    def loop() -> None:
        while not done.is_set():
            try:
                look()
            except Exception:  # noqa: BLE001 — a look that failed is made again next time
                pass
            done.wait(seconds)

    t = threading.Thread(target=loop, name="axf-pipeline-hang-check", daemon=True)
    t.start()

    def end() -> None:
        done.set()
        t.join(timeout=30)

    return end
