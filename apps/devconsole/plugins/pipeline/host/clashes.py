"""Clashes per file: which files keep clashing when steps run side by side, and the list of files to split.

A clash is one file in one build that two steps both changed: git joined it by itself ("git"), the Fable run had to
join it ("fable"), or it could not be joined ("failed"). together.py records each one; splitter.py reads `to_split()`
and cuts a build so steps stop meeting in the files on that list.

Kept in one small file on the host, beside the pipeline's worktrees and briefs (`launcher.data_dir()/clashes.json`,
or AXF_PIPELINE_CLASHES). Every change takes a lock, reads, and writes a temp file that is renamed over the old one,
so two writers at once lose nothing and a reader never sees half a file.

    record(build_id, path, how)       one clash on that file in that build
    counts(last_builds=20)            {path: count} over the last builds
    for_build(build_id)               {path: count} in one build
    to_split(min_clashes=3, last_builds=20)   files that keep clashing, most first
"""
from __future__ import annotations

import fcntl
import json
import os
import tempfile
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

HOWS = ("git", "fable", "failed")
KEEP_BUILDS = 200   # older builds are dropped from the file; counts only ever read the last few


def file_path() -> Path:
    env = os.environ.get("AXF_PIPELINE_CLASHES")
    if env:
        return Path(env)
    from . import launcher
    return launcher.data_dir() / "clashes.json"


def _empty() -> dict[str, Any]:
    return {"$axf": "pipeline-clashes@1", "builds": []}


def _read(f: Path) -> dict[str, Any]:
    try:
        d = json.loads(f.read_text())
    except (OSError, ValueError):
        return _empty()
    if not isinstance(d, dict) or not isinstance(d.get("builds"), list):
        return _empty()
    d["builds"] = [b for b in d["builds"] if isinstance(b, dict) and isinstance(b.get("id"), str) and isinstance(b.get("files"), dict)]
    return d


def _write(f: Path, d: dict[str, Any]) -> None:
    f.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".clashes-", suffix=".tmp", dir=str(f.parent))
    try:
        with os.fdopen(fd, "w") as out:
            # axf-data: not data (host build-workspace bookkeeping beside the pipeline's worktrees, rebuilt by later builds)
            json.dump(d, out, ensure_ascii=False, indent=1)
            out.flush()
            os.fsync(out.fileno())
        os.replace(tmp, f)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


@contextmanager
def _locked(f: Path) -> Iterator[None]:
    f.parent.mkdir(parents=True, exist_ok=True)
    with open(f.with_name(f.name + ".lock"), "a") as lk:
        fcntl.flock(lk.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(lk.fileno(), fcntl.LOCK_UN)


def record(build_id: str, path: str, how: str) -> None:
    """One clash on `path` in build `build_id`; `how` is "git", "fable" or "failed"."""
    bid, p = str(build_id or "").strip(), str(path or "").strip()
    if not bid or not p:
        raise ValueError("record needs a build id and a path")
    if how not in HOWS:
        raise ValueError(f"how must be one of {', '.join(HOWS)}, not {how!r}")
    f = file_path()
    with _locked(f):
        d = _read(f)
        b = next((x for x in d["builds"] if x["id"] == bid), None)
        if b is None:
            b = {"id": bid, "at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "files": {}}
            d["builds"].append(b)
        hows = b["files"].setdefault(p, {})
        hows[how] = int(hows.get(how, 0)) + 1
        d["builds"] = d["builds"][-KEEP_BUILDS:]
        _write(f, d)


def _total(hows: Any) -> int:
    return sum(int(v) for v in hows.values() if isinstance(v, int)) if isinstance(hows, dict) else 0


def _builds(last_builds: int) -> list[dict[str, Any]]:
    bs = _read(file_path())["builds"]
    return bs[-last_builds:] if last_builds > 0 else []


def counts(last_builds: int = 20) -> dict[str, int]:
    """{path: clashes} over the last `last_builds` builds that had a clash."""
    out: dict[str, int] = {}
    for b in _builds(last_builds):
        for p, hows in b["files"].items():
            out[p] = out.get(p, 0) + _total(hows)
    return out


def for_build(build_id: str) -> dict[str, int]:
    """{path: clashes} in one build ({} when it had none)."""
    b = next((x for x in _read(file_path())["builds"] if x["id"] == build_id), None)
    return {p: _total(h) for p, h in b["files"].items()} if b else {}


def to_split(min_clashes: int = 3, last_builds: int = 20) -> list[str]:
    """The list of files to split: files with at least `min_clashes` clashes in the last builds, most first."""
    c = counts(last_builds)
    return [p for p, n in sorted(c.items(), key=lambda kv: (-kv[1], kv[0])) if n >= min_clashes]
