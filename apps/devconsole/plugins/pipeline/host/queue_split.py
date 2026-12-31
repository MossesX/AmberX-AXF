"""A build is split while it waits in the queue (build p-a22af5e9, Dec 31 2026).

So a build starts working the moment it is its turn, its split is made while it waits, and is made again only when
main changed a file it uses. launcher.py calls this (a later step); this file never splits anything itself and has no
model and no console.

- `to_split_now(queue)`                              the queued builds with no kept split yet, in queue order. The caller
                                                     splits them while they wait, one at a time, never taking a slot
                                                     from a step.
- `keep(build_id, split, main_sha, files_used)`      keep the split with the commit of main it was made on and the files
                                                     it uses (every file in any step's "files", plus `files_used`: the
                                                     files the plan names). Temp file + rename.
- `kept(build_id)`                                   the kept split or None
- `still_good(build_id, repo_root, main_sha_now)`    {"good", "changed": [files]}: git names the files main changed
                                                     between the kept commit and now; good when none is a file it uses
- `on_turn(build_id, repo_root, main_sha_now)`       ("use", split) | ("split_again", changed files) | ("split", None)

A kept split lives beside the pipeline's other build records (the briefs and worktrees): `<data dir>/splits/<id>.json`,
the data dir being launcher.data_dir()'s (AXF_PIPELINE_V1_DIR, else /root/axf-builds/pv1). It is a cache that splitting
again rebuilds: losing it only means the build is split again on its turn. When git cannot answer (the kept commit is
gone, no repository) the split is not trusted and the build is split again.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any, Iterable

DATA_DIR = "/root/axf-builds/pv1"   # launcher.DATA_DIR: the build workspace, beside the briefs and worktrees
VERSION = "queue-split@1"
QUEUED = ("queued", "pending", "waiting")   # a queue entry with a state is taken only in one of these
_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$")
_SHA_RE = re.compile(r"^[0-9a-fA-F]{4,64}$")
GIT_TIMEOUT = 30


def splits_dir() -> Path:
    return Path(os.environ.get("AXF_PIPELINE_V1_DIR") or DATA_DIR) / "splits"


def _path(build_id: str, folder: Path | None = None) -> Path:
    bid = str(build_id or "")
    if not _ID_RE.match(bid):
        raise ValueError(f"not a build id: {build_id!r}")
    return (folder or splits_dir()) / f"{bid}.json"


def _id_of(entry: Any) -> str:
    if isinstance(entry, dict):
        return str(entry.get("id") or "")
    return str(entry or "")


def files_of(split: Any, files_used: Iterable[str] = ()) -> list[str]:
    """Every file in any step's "files", plus the files given (the plan's), sorted, no doubles."""
    out: set[str] = set()
    steps = split.get("steps") if isinstance(split, dict) else None
    for s in steps if isinstance(steps, list) else []:
        for f in (s.get("files") if isinstance(s, dict) and isinstance(s.get("files"), list) else []):
            if isinstance(f, str) and f.strip():
                out.add(f.strip().removeprefix("./"))
    for f in files_used or ():
        if isinstance(f, str) and f.strip():
            out.add(f.strip().removeprefix("./"))
    return sorted(out)


def _read(build_id: str, folder: Path | None = None) -> dict | None:
    try:
        got = json.loads(_path(build_id, folder).read_text())
    except (OSError, ValueError):
        return None
    if not isinstance(got, dict) or got.get("$axf") != VERSION or not isinstance(got.get("split"), dict):
        return None
    return got


def keep(build_id: str, split: dict, main_sha: str, files_used: Iterable[str] = (), folder: Path | None = None) -> dict:
    """Keep the split with the commit of main it was made on and every file it uses. Returns the record kept."""
    if not isinstance(split, dict):
        raise ValueError("a split is a dict")
    sha = str(main_sha or "").strip()
    if not _SHA_RE.match(sha):
        raise ValueError(f"not a commit: {main_sha!r}")
    p = _path(build_id, folder)
    rec = {"$axf": VERSION, "id": str(build_id), "mainSha": sha, "files": files_of(split, files_used),
           "split": split, "keptAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    p.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".tmp-", suffix=".json", dir=str(p.parent))
    try:
        with os.fdopen(fd, "w") as f:
            json.dump(rec, f)  # axf-data: not data (cache of a split, rebuilt by splitting the build again)
        os.replace(tmp, p)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    return rec


def kept(build_id: str, folder: Path | None = None) -> dict | None:
    """The kept split, or None (never kept, or unreadable)."""
    rec = _read(build_id, folder)
    return rec["split"] if rec else None


def drop(build_id: str, folder: Path | None = None) -> bool:
    """Forget a build's kept split (the build was taken out of the queue). Returns whether there was one."""
    try:
        _path(build_id, folder).unlink()
        return True
    except FileNotFoundError:
        return False


def to_split_now(queue: Iterable[Any], folder: Path | None = None) -> list[Any]:
    """The queued builds with no kept split yet, in queue order (entries are build dicts with "id", or ids)."""
    out, seen = [], set()
    for entry in queue or []:
        bid = _id_of(entry)
        if not bid or bid in seen or not _ID_RE.match(bid):
            continue
        state = entry.get("state") if isinstance(entry, dict) else None
        if state and state not in QUEUED:
            continue
        seen.add(bid)
        if _read(bid, folder) is None:
            out.append(entry)
    return out


def changed_on_main(repo_root: str | os.PathLike, since: str, now: str) -> list[str] | None:
    """The files main changed between two commits (renames count as both names), or None when git cannot say."""
    if not (_SHA_RE.match(str(since or "")) and _SHA_RE.match(str(now or ""))):
        return None
    if since == now:
        return []
    try:
        r = subprocess.run(["git", "-C", str(repo_root), "diff", "--name-only", "--no-renames", "-z", f"{since}..{now}", "--"],
                           capture_output=True, timeout=GIT_TIMEOUT)
    except (OSError, subprocess.SubprocessError):
        return None
    if r.returncode != 0:
        return None
    return sorted({f for f in r.stdout.decode("utf-8", "replace").split("\0") if f})


def still_good(build_id: str, repo_root: str | os.PathLike, main_sha_now: str, folder: Path | None = None) -> dict:
    """{"good": bool, "changed": [files it uses that main changed]}; good when main changed none of them."""
    rec = _read(build_id, folder)
    if rec is None:
        return {"good": False, "changed": [], "why": "no kept split"}
    changed = changed_on_main(repo_root, rec["mainSha"], str(main_sha_now or "").strip())
    if changed is None:
        return {"good": False, "changed": [], "why": f"git could not compare {rec['mainSha'][:12]} with {str(main_sha_now)[:12]}"}
    used = set(rec.get("files") or [])
    hit = [f for f in changed if f in used]
    return {"good": not hit, "changed": hit}


def on_turn(build_id: str, repo_root: str | os.PathLike, main_sha_now: str, folder: Path | None = None) -> tuple[str, Any]:
    """What to do when it is the build's turn: use the kept split, split again (with the changed files), or split."""
    rec = _read(build_id, folder)
    if rec is None:
        return ("split", None)
    res = still_good(build_id, repo_root, main_sha_now, folder)
    if res["good"]:
        return ("use", rec["split"])
    return ("split_again", res["changed"])
