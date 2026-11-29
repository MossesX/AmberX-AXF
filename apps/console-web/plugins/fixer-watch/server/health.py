"""Host health for the fixer watch page: CPU load, memory and disk free, read from /proc and statvfs.

    sample()  →  { cpuPct, load1, cores, memUsedBytes, memTotalBytes, diskFreeBytes, diskTotalBytes, mount }

The shape is the body of a fixer-run@1 `health` event (framework/spec/FIXER-RUN.md). `cpuPct` is the busy share of
all cores between this call and the one before it (the first call measures over a short pause); on a host without
/proc it falls back to the 1-minute load over the core count. AXF_FIXER_WATCH_PROC points the reader at another
/proc (tests); AXF_FIXER_WATCH_MOUNT picks the disk (default `/`).
"""
from __future__ import annotations

import os
import threading
import time
from pathlib import Path
from typing import Any

_lock = threading.Lock()
_last_cpu: tuple[int, int] | None = None  # (busy jiffies, total jiffies)
FIRST_PAUSE_S = 0.1


def proc_root() -> Path:
    return Path(os.environ.get("AXF_FIXER_WATCH_PROC") or "/proc")


def mount() -> str:
    return os.environ.get("AXF_FIXER_WATCH_MOUNT") or "/"


def _read(name: str) -> str:
    try:
        return (proc_root() / name).read_text()
    except OSError:
        return ""


def parse_stat(text: str) -> tuple[int, int] | None:
    """The first `cpu` line of /proc/stat → (busy, total) jiffies. Idle and iowait are not busy."""
    for line in text.splitlines():
        parts = line.split()
        if parts[:1] == ["cpu"] and len(parts) >= 5:
            try:
                nums = [int(x) for x in parts[1:9]]
            except ValueError:
                return None
            idle = nums[3] + (nums[4] if len(nums) > 4 else 0)
            total = sum(nums)
            return total - idle, total
    return None


def parse_meminfo(text: str) -> tuple[int, int]:
    """/proc/meminfo → (used, total) bytes. Used is total minus what the kernel says is available."""
    kb: dict[str, int] = {}
    for line in text.splitlines():
        name, _, rest = line.partition(":")
        value = rest.split()
        if value and value[0].isdigit():
            kb[name.strip()] = int(value[0])
    total = kb.get("MemTotal", 0)
    free = kb.get("MemAvailable", kb.get("MemFree", 0) + kb.get("Buffers", 0) + kb.get("Cached", 0))
    return max(0, total - free) * 1024, total * 1024


def parse_loadavg(text: str) -> float:
    try:
        return max(0.0, float(text.split()[0]))
    except (IndexError, ValueError):
        return 0.0


def cpu_pct(prev: tuple[int, int] | None, now: tuple[int, int] | None) -> float | None:
    if prev is None or now is None or now[1] <= prev[1]:
        return None
    return round(max(0.0, min(100.0, 100.0 * (now[0] - prev[0]) / (now[1] - prev[1]))), 1)


def disk(path: str) -> tuple[int, int]:
    """(free, total) bytes of the file system holding `path`; free is what an unprivileged writer can use."""
    try:
        st = os.statvfs(path)
    except OSError:
        return 0, 0
    return st.f_bavail * st.f_frsize, st.f_blocks * st.f_frsize


def sample() -> dict[str, Any]:
    global _last_cpu
    cores = os.cpu_count() or 1
    load1 = parse_loadavg(_read("loadavg"))
    with _lock:
        now = parse_stat(_read("stat"))
        prev = _last_cpu
        if prev is None and now is not None:
            time.sleep(FIRST_PAUSE_S)
            prev, now = now, parse_stat(_read("stat"))
        pct = cpu_pct(prev, now)
        if now is not None:
            _last_cpu = now
    if pct is None:
        pct = round(max(0.0, min(100.0, 100.0 * load1 / cores)), 1)
    used, total = parse_meminfo(_read("meminfo"))
    where = mount()
    free, size = disk(where)
    return {"cpuPct": pct, "load1": round(load1, 2), "cores": cores, "memUsedBytes": used, "memTotalBytes": total,
            "diskFreeBytes": free, "diskTotalBytes": size, "mount": where}
