"""The pipeline's throttle (brought over from Pipeline v1): the VPS under heavy load slows every build evenly, and nothing gets killed.

`check()` runs once at the start of every driver pass (host/driver.py), on the host where the runs are:

- **Heavy load** = the 1-minute load average per CPU at or over HEAVY (2.0), or less than MEM_LOW (10 %) of memory
  available. It **clears** only once the load per CPU is under CLEAR (1.25) and memory is above MEM_CLEAR (15 %), so it
  never flaps on the line. Each threshold can be set on the host (AXF_PIPELINE_LOAD_HEAVY, AXF_PIPELINE_LOAD_CLEAR,
  AXF_PIPELINE_MEM_LOW, AXF_PIPELINE_MEM_CLEAR).
- **Slowed evenly.** While heavy, every process of every pipeline run (the tmux sessions the headless launcher made
  for Pipeline v1: `axf-pv1-*`, steps, jam-fix tries and fix runs, both lanes) is reniced to the same NICE (10). The
  same value for every run, so the runs share what CPU is left evenly and the rest of the VPS (the console, axHub,
  the apps) comes first. A run that starts while it is heavy is slowed on the next pass like the others. Once the load
  clears, every process that is at NICE goes back to 0. Only processes under `axf-pv1-*` sessions are touched.
- **Nothing gets killed.** The throttle never stops, pauses or kills a run, never fails a step and never
  holds the queue. While it is on (`ACTIVE`), the jam fix's hang stop (a run that has written nothing for jam.HANG_S) is
  held, since a slowed run may be quiet for longer, and the driver raises no "quiet" stuck alert for it.
- **No data file.** The state is the runs' own nice value: a run at NICE means the throttle was on (that is how the
  clear threshold knows it), so a restarted driver picks up where it left off.

`check()` answers {on, load, cpus, memAvailPct, runs, slowed, restored, nice, note}; the driver puts it on its pass
(`throttle`) and the console shows it in the pipeline status.
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any, Callable

NICE = 10
PREFIX = "axf-pv1-"
ACTIVE = False


def _env(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, "") or default)
    except ValueError:
        return default


def limits() -> dict[str, float]:
    return {"heavy": _env("AXF_PIPELINE_LOAD_HEAVY", 2.0), "clear": _env("AXF_PIPELINE_LOAD_CLEAR", 1.25),
            "memLow": _env("AXF_PIPELINE_MEM_LOW", 10.0), "memClear": _env("AXF_PIPELINE_MEM_CLEAR", 15.0)}


def sample() -> dict[str, Any]:
    """{load, cpus, perCpu, memAvailPct (None when /proc/meminfo can't be read)}."""
    load = os.getloadavg()[0]
    cpus = os.cpu_count() or 1
    mem = None
    try:
        info = {k: int(v.split()[0]) for k, v in (ln.split(":", 1) for ln in Path("/proc/meminfo").read_text().splitlines() if ":" in ln)}
        if info.get("MemTotal"):
            mem = round(100.0 * info.get("MemAvailable", info.get("MemFree", 0)) / info["MemTotal"], 1)
    except (OSError, ValueError):
        pass
    return {"load": round(load, 2), "cpus": cpus, "perCpu": round(load / cpus, 2), "memAvailPct": mem}


def heavy(s: dict[str, Any], was: bool) -> bool:
    """Whether the VPS is under heavy load now; `was` = the throttle was on (it then clears only under the lower line)."""
    lim = limits()
    per, mem = float(s.get("perCpu") or 0), s.get("memAvailPct")
    if per >= lim["heavy"] or (mem is not None and mem < lim["memLow"]):
        return True
    if was:
        return per >= lim["clear"] or (mem is not None and mem < lim["memClear"])
    return False


def sessions() -> list[str]:
    """The pipeline's own tmux sessions (axf-pv1-*); [] without tmux."""
    if not shutil.which("tmux"):
        return []
    try:
        out = subprocess.run(["tmux", "list-sessions", "-F", "#S"], capture_output=True, text=True, timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        return []
    return [x for x in out.stdout.split() if x.startswith(PREFIX)]


def _children() -> dict[int, list[int]]:
    kids: dict[int, list[int]] = {}
    for d in Path("/proc").glob("[0-9]*"):
        try:
            stat = (d / "stat").read_text()
            ppid = int(stat[stat.rindex(")") + 2:].split()[1])
        except (OSError, ValueError, IndexError):
            continue
        kids.setdefault(ppid, []).append(int(d.name))
    return kids


def pids(session: str, kids: dict[int, list[int]] | None = None) -> list[int]:
    """Every process under one tmux session's panes (the pane shells and all they started)."""
    try:
        out = subprocess.run(["tmux", "list-panes", "-s", "-t", f"={session}", "-F", "#{pane_pid}"], capture_output=True, text=True, timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        return []
    kids = _children() if kids is None else kids
    seen: list[int] = []
    todo = [int(x) for x in out.stdout.split() if re.fullmatch(r"\d+", x)]
    while todo:
        p = todo.pop()
        if p not in seen:
            seen.append(p)
            todo.extend(kids.get(p, []))
    return sorted(seen)


def nice_of(pid: int) -> int | None:
    try:
        return os.getpriority(os.PRIO_PROCESS, pid)
    except OSError:
        return None


def set_nice(pid: int, n: int) -> bool:
    try:
        os.setpriority(os.PRIO_PROCESS, pid, n)
        return True
    except OSError:  # gone, or not ours to lower: left as it is
        return False


def check(s: dict[str, Any] | None = None, runs: Callable[[], dict[str, list[int]]] | None = None,
          get: Callable[[int], int | None] = nice_of, put: Callable[[int, int], bool] = set_nice) -> dict[str, Any]:
    """One look at the load, then every pipeline run's processes to the same nice (on) or back to 0 (off). `runs`
    gives {session: [pids]} (default: the axf-pv1-* tmux sessions). Never stops or kills anything."""
    global ACTIVE
    s = s or sample()
    if runs is None:
        kids = _children()
        by = {x: pids(x, kids) for x in sessions()}
    else:
        by = runs()
    now = {p: get(p) for ps in by.values() for p in ps}
    was = ACTIVE or any(n is not None and n >= NICE for n in now.values())
    on = heavy(s, was)
    slowed = restored = 0
    for p, n in now.items():
        if n is None:
            continue
        if on and n < NICE:
            slowed += put(p, NICE)
        elif not on and n == NICE:
            restored += put(p, 0)
    ACTIVE = on
    mem = f", {s['memAvailPct']}% memory free" if s.get("memAvailPct") is not None else ""
    load = f"load {s.get('perCpu')} per CPU ({s.get('load')} on {s.get('cpus')}){mem}"
    if on:
        note = (f"VPS under heavy load ({load}): all {len(by)} pipeline run{'' if len(by) == 1 else 's'} slowed evenly (nice {NICE}); "
                "nothing is stopped or killed, the hang stop waits until the load clears")
    elif restored:
        note = f"load back to normal ({load}): {len(by)} pipeline run{'' if len(by) == 1 else 's'} back to full speed"
    else:
        note = f"load normal ({load})"
    return {"on": on, "load": s.get("load"), "cpus": s.get("cpus"), "perCpu": s.get("perCpu"), "memAvailPct": s.get("memAvailPct"),
            "runs": len(by), "slowed": slowed, "restored": restored, "nice": NICE if on else 0, "note": note}
