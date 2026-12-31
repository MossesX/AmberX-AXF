"""A test result is kept by what went into it (build p-a22af5e9, Dec 31 2026).

When nothing a test reads has changed, the result of before counts and the test is not run again. drive.py calls it
(a later step); this file has no store, no model and no console.

- `key(test_id, read_files, repo_root, extra=())`  a sha256 over the test's own name, the content of every file it reads
                                                   (sorted by path; a missing file counts as missing) and `extra` (the
                                                   lock files' content and tool versions that count)
- `get(key)` / `put(key, result)`                  the kept result or None / keep one. Only a green or red result is
                                                   kept (`result["state"]` in pass | fail), never one that was stopped
                                                   or broke off. Written to a temp file, then renamed into place.
- `run_or_kept(test_id, read_files, repo_root, run)`  {"result", "kept": bool}: the kept result when nothing the test
                                                   reads has changed, else run() and keep what it gives

A kept red result is used too: it is still red. Nothing is made green by this.

The kept results live under the pipeline's state folder: `$AXF_PIPELINE_STATE/test-cache/` (default
/var/tmp/axf-pipeline, beside the headless events; not the build workspace, which test.py holds to worktrees and briefs).
They are a cache that running the test again rebuilds, not records: losing the folder only means tests run again.
"""
from __future__ import annotations

import hashlib
import json
import os
import tempfile
from pathlib import Path
from typing import Any, Callable, Iterable

DEFAULT_STATE = "/var/tmp/axf-pipeline"   # beside /var/tmp/axf-headless; never in the build workspace (pv1 holds only worktrees + briefs)
KEPT_STATES = ("pass", "fail")      # green and red; stopped, timeout, error and the rest are never kept
VERSION = "test-cache@1"


def state_dir() -> Path:
    return Path(os.environ.get("AXF_PIPELINE_STATE") or DEFAULT_STATE) / "test-cache"


def _feed(h: "hashlib._Hash", tag: str, data: bytes) -> None:
    # length-prefixed so no two different inputs give the same stream
    h.update(f"{tag}:{len(data)}:".encode())
    h.update(data)


def key(test_id: str, read_files: Iterable[str], repo_root: str | os.PathLike, extra: Iterable[Any] = ()) -> str:
    """The hash of everything that went into a test: its name, every file it reads and the extra that counts."""
    root = Path(repo_root)
    h = hashlib.sha256()
    _feed(h, "v", VERSION.encode())
    _feed(h, "id", str(test_id).encode())
    for rel in sorted({str(f) for f in read_files}):
        _feed(h, "path", rel.encode())
        p = root / rel
        try:
            _feed(h, "file", p.read_bytes())
        except FileNotFoundError:
            _feed(h, "missing", b"")
        except IsADirectoryError:
            _feed(h, "dir", b"")
    for x in extra:
        _feed(h, "extra", (x if isinstance(x, bytes) else str(x).encode()))
    return h.hexdigest()


def keepable(result: Any) -> bool:
    return isinstance(result, dict) and result.get("state") in KEPT_STATES


def _path(k: str, folder: Path | None = None) -> Path:
    if not k or not all(c in "0123456789abcdef" for c in k):
        raise ValueError(f"not a test-cache key: {k!r}")
    return (folder or state_dir()) / f"{k}.json"


def get(k: str, folder: Path | None = None) -> dict | None:
    """The kept result for this key, or None (never kept, unreadable, or not a green or red one)."""
    p = _path(k, folder)   # a key that is not a hash is refused, never read
    try:
        got = json.loads(p.read_text())
    except (OSError, ValueError):
        return None
    res = got.get("result") if isinstance(got, dict) else None
    return res if keepable(res) else None


def put(k: str, result: dict, folder: Path | None = None) -> bool:
    """Keep a green or red result under its key (temp file + rename). Returns whether it was kept."""
    if not keepable(result):
        return False
    p = _path(k, folder)
    p.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".tmp-", suffix=".json", dir=str(p.parent))
    try:
        with os.fdopen(fd, "w") as f:
            json.dump({"$axf": VERSION, "key": k, "result": result}, f)  # axf-data: not data (cache of a test result, rebuilt by running the test)
        os.replace(tmp, p)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    return True


def run_or_kept(test_id: str, read_files: Iterable[str], repo_root: str | os.PathLike, run: Callable[[], dict],
                extra: Iterable[Any] = (), folder: Path | None = None) -> dict:
    """The kept result when nothing the test reads has changed, else run() (and keep it when green or red)."""
    files = list(read_files)
    k = key(test_id, files, repo_root, extra)
    kept = get(k, folder)
    if kept is not None:
        return {"result": kept, "kept": True}
    result = run()
    put(k, result, folder)
    return {"result": result, "kept": False}
