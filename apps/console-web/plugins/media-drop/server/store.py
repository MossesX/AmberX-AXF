"""Media Drop's file store: folders of files on disk, and uploads that arrive in pieces and can be picked up again.

Everything is plain files under one root, so Claude (or any tool on the machine) reads an upload by its path:

  <root>/files/<folder>/<name>                   a finished file; a folder may be nested (clips/2026/dec)
  <root>/files/.parts/<id>.<size>/<folder>/<name>  an upload still arriving: the bytes received so far

Nothing else is kept: no index and no state file. A finished file is what is in its folder; an upload in progress is
its part file, whose length is how far it got and whose path says where it is going and how big it will be. That is
what makes an upload resumable after a dropped connection, a closed tab or a console restart: ask where it stands,
send the rest. The part lives on the same disk as its folder, so finishing is one rename, whatever the size.

Standard library only (requirements.txt in the plugin folder names what the routes need).
"""
from __future__ import annotations

import hashlib
import mimetypes
import os
import shutil
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

PARTS = ".parts"
MAX_DEPTH = 8                       # folders inside folders
MAX_SEGMENT_BYTES = 200             # one folder or file name (the disk allows 255; the rest is room for " (2)")
CHUNK_BYTES = 8 * 1024 * 1024       # the piece size clients are told to send
MAX_CHUNK_BYTES = 64 * 1024 * 1024  # the largest piece taken in one request
FREE_RESERVE_BYTES = 512 * 1024 * 1024  # disk space an upload must leave free
STALE_PART_DAYS = 7                 # an unfinished upload nobody touched for this long is cleared
ON_EXISTS = ("rename", "replace", "error")


class StoreError(Exception):
    """A refusal with an HTTP status and a plain sentence. `extra` goes into the answer (the real offset, for one)."""

    def __init__(self, status: int, message: str, **extra: Any) -> None:
        super().__init__(message)
        self.status, self.message, self.extra = status, message, extra


# ── names ───────────────────────────────────────────────────────────────────────────────────────────────────────────

def clean_segment(raw: Any, what: str = "name") -> str:
    """One folder or file name, as given, or a refusal. Never a path: no slashes, no dot names, nothing hidden."""
    s = str(raw if raw is not None else "").strip()
    if not s:
        raise StoreError(400, f"The {what} is empty.")
    if "/" in s or "\\" in s:
        raise StoreError(400, f"The {what} can't contain a slash.")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in s):
        raise StoreError(400, f"The {what} can't contain control characters.")
    if s.startswith("."):
        raise StoreError(400, f"The {what} can't start with a dot.")
    if len(s.encode("utf-8")) > MAX_SEGMENT_BYTES:
        raise StoreError(400, f"The {what} is too long (at most {MAX_SEGMENT_BYTES} bytes).")
    return s


def clean_folder(raw: Any, *, allow_root: bool = False) -> str:
    """A folder as "a/b/c" (forward slashes, no leading or trailing one). "" is the top, where no file is kept."""
    s = str(raw if raw is not None else "").replace("\\", "/").strip().strip("/")
    if not s:
        if allow_root:
            return ""
        raise StoreError(400, "Name the folder.")
    parts = [clean_segment(p, "folder name") for p in s.split("/")]
    if len(parts) > MAX_DEPTH:
        raise StoreError(400, f"Folders go at most {MAX_DEPTH} deep.")
    return "/".join(parts)


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


class Store:
    def __init__(self, root: Path, host_root: str = "") -> None:
        self.root = Path(root)
        self.files = self.root / "files"
        self.parts = self.files / PARTS
        # Where the same folder is seen from outside the console's container ("" = the same path).
        self.host_root = host_root.rstrip("/")

    # ── paths ───────────────────────────────────────────────────────────────────────────────────────────────────────

    def folder_path(self, folder: str) -> Path:
        return self.files.joinpath(*folder.split("/")) if folder else self.files

    def file_path(self, folder: str, name: str) -> Path:
        return self.folder_path(folder) / name

    def read_path(self, p: Path) -> str:
        """The path to hand to Claude: the host's view of it when the console runs in a container."""
        if self.host_root:
            return f"{self.host_root}/{p.relative_to(self.root).as_posix()}"
        return str(p)

    def _file_row(self, folder: str, p: Path, st: os.stat_result) -> dict[str, Any]:
        return {"folder": folder, "name": p.name, "size": st.st_size, "modified": _iso(st.st_mtime),
                "type": mimetypes.guess_type(p.name)[0] or "application/octet-stream", "path": self.read_path(p)}

    def _walk(self, folder: str) -> Iterator[tuple[str, list[os.DirEntry[str]], list[os.DirEntry[str]]]]:
        """(folder, sub-folders, files) for a folder and everything under it; hidden names and links are skipped."""
        base = self.folder_path(folder)
        if not base.is_dir():
            return
        stack = [(folder, base)]
        while stack:
            rel, d = stack.pop()
            dirs: list[os.DirEntry[str]] = []
            files: list[os.DirEntry[str]] = []
            with os.scandir(d) as it:
                for e in it:
                    if e.name.startswith(".") or e.is_symlink():
                        continue
                    (dirs if e.is_dir() else files if e.is_file() else []).append(e)
            yield rel, dirs, files
            for e in dirs:
                stack.append((f"{rel}/{e.name}" if rel else e.name, Path(e.path)))

    # ── folders ─────────────────────────────────────────────────────────────────────────────────────────────────────

    def list_folders(self) -> list[dict[str, Any]]:
        """Every folder with what is directly in it (files, bytes, newest change), by name."""
        out = []
        for rel, dirs, files in self._walk(""):
            if not rel:
                continue
            stats = [f.stat() for f in files]
            out.append({"folder": rel, "files": len(files), "bytes": sum(s.st_size for s in stats), "folders": len(dirs),
                        "modified": _iso(max([s.st_mtime for s in stats] + [os.stat(self.folder_path(rel)).st_mtime])),
                        "path": self.read_path(self.folder_path(rel))})
        return sorted(out, key=lambda r: r["folder"].lower())

    def create_folder(self, folder: Any) -> dict[str, Any]:
        f = clean_folder(folder)
        p = self.folder_path(f)
        if p.exists() and not p.is_dir():
            raise StoreError(409, f"{f} is a file, not a folder.")
        created = not p.exists()
        p.mkdir(parents=True, exist_ok=True)
        return {"folder": f, "created": created, "path": self.read_path(p)}

    def rename_folder(self, folder: Any, to: Any) -> dict[str, Any]:
        src, dst = clean_folder(folder), clean_folder(to)
        a, b = self.folder_path(src), self.folder_path(dst)
        if not a.is_dir():
            raise StoreError(404, f"No folder {src}.")
        if dst == src:
            return {"folder": dst, "from": src, "changed": False}
        if (dst + "/").startswith(src + "/"):
            raise StoreError(400, "A folder can't be moved into itself.")
        if b.exists():
            raise StoreError(409, f"There is already a {dst}.")
        if self._uploads_into(src):
            raise StoreError(409, f"An upload into {src} is still arriving. Let it finish or cancel it first.")
        b.parent.mkdir(parents=True, exist_ok=True)
        os.rename(a, b)
        return {"folder": dst, "from": src, "changed": True, "path": self.read_path(b)}

    def delete_folder(self, folder: Any, *, recursive: bool = False) -> dict[str, Any]:
        f = clean_folder(folder)
        p = self.folder_path(f)
        if not p.is_dir():
            raise StoreError(404, f"No folder {f}.")
        files = sum(len(fs) for _, _, fs in self._walk(f))
        if files and not recursive:
            raise StoreError(409, f"{f} still holds {files} file(s). Send recursive=true to delete them with it.", files=files)
        for up in self._uploads_into(f):
            self.cancel_upload(up["id"])
        shutil.rmtree(p)
        return {"folder": f, "deleted": True, "files": files}

    # ── files ───────────────────────────────────────────────────────────────────────────────────────────────────────

    def list_files(self, folder: Any = "", *, deep: bool = False) -> list[dict[str, Any]]:
        """The files of one folder (deep = and of every folder under it). No folder = every file there is."""
        f = clean_folder(folder, allow_root=True)
        if f and not self.folder_path(f).is_dir():
            raise StoreError(404, f"No folder {f}.")
        out = []
        for rel, _, files in self._walk(f):
            if f and not deep and rel != f:
                continue
            out += [self._file_row(rel, Path(e.path), e.stat()) for e in files if rel]
        return sorted(out, key=lambda r: (r["folder"].lower(), r["name"].lower()))

    def get_file(self, folder: Any, name: Any) -> tuple[Path, dict[str, Any]]:
        f, n = clean_folder(folder), clean_segment(name, "file name")
        p = self.file_path(f, n)
        if p.is_symlink() or not p.is_file():
            raise StoreError(404, f"No file {n} in {f}.")
        return p, self._file_row(f, p, p.stat())

    def rename_file(self, folder: Any, name: Any, to: Any = None, to_folder: Any = None) -> dict[str, Any]:
        """A new name, a new folder, or both. Never over another file."""
        src, row = self.get_file(folder, name)
        f = clean_folder(to_folder) if to_folder not in (None, "") else row["folder"]
        n = clean_segment(to, "new name") if to not in (None, "") else row["name"]
        dst = self.file_path(f, n)
        if dst == src:
            return {**row, "changed": False}
        if dst.exists():
            raise StoreError(409, f"There is already a {n} in {f}.")
        dst.parent.mkdir(parents=True, exist_ok=True)
        os.rename(src, dst)
        return {**self._file_row(f, dst, dst.stat()), "from": {"folder": row["folder"], "name": row["name"]}, "changed": True}

    def delete_file(self, folder: Any, name: Any) -> dict[str, Any]:
        p, row = self.get_file(folder, name)
        p.unlink()
        return {"folder": row["folder"], "name": row["name"], "size": row["size"], "deleted": True}

    # ── uploads ─────────────────────────────────────────────────────────────────────────────────────────────────────

    @staticmethod
    def upload_id(folder: str, name: str, size: int) -> str:
        """The same file going to the same place is the same upload, so starting it again picks it up."""
        return hashlib.sha256(f"{folder}\0{name}\0{size}".encode("utf-8")).hexdigest()[:24]

    def _part_dir(self, uid: str) -> Path | None:
        if not (len(uid) == 24 and all(c in "0123456789abcdef" for c in uid)) or not self.parts.is_dir():
            return None
        return next((d for d in self.parts.glob(f"{uid}.*") if d.is_dir()), None)

    def _part(self, uid: str) -> tuple[Path, str, str, int]:
        """(part file, folder, name, full size) of an upload in progress."""
        d = self._part_dir(uid)
        found = [p for p in d.rglob("*") if p.is_file()] if d else []
        if not d or len(found) != 1 or not d.name.rpartition(".")[2].isdigit():
            raise StoreError(404, "No such upload. It finished, was cancelled, or never started: start it again.")
        rel = found[0].relative_to(d)
        return found[0], "/".join(rel.parts[:-1]), rel.name, int(d.name.rpartition(".")[2])

    def _upload_row(self, uid: str) -> dict[str, Any]:
        part, folder, name, size = self._part(uid)
        st = part.stat()
        return {"id": uid, "folder": folder, "name": name, "size": size, "offset": st.st_size, "done": False,
                "chunkSize": CHUNK_BYTES, "maxChunk": MAX_CHUNK_BYTES, "touched": _iso(st.st_mtime)}

    def list_uploads(self) -> list[dict[str, Any]]:
        out = []
        for d in (sorted(self.parts.iterdir()) if self.parts.is_dir() else []):
            try:
                out.append(self._upload_row(d.name.partition(".")[0]))
            except StoreError:
                continue
        return out

    def _uploads_into(self, folder: str) -> list[dict[str, Any]]:
        return [u for u in self.list_uploads() if (u["folder"] + "/").startswith(folder + "/")]

    def clear_stale(self, now: float | None = None) -> int:
        """Drop unfinished uploads nobody has touched for STALE_PART_DAYS."""
        cut = (now or time.time()) - STALE_PART_DAYS * 86400
        n = 0
        for d in (list(self.parts.iterdir()) if self.parts.is_dir() else []):
            newest = max([p.stat().st_mtime for p in d.rglob("*")] + [d.stat().st_mtime]) if d.is_dir() else 0
            if d.is_dir() and newest < cut:
                shutil.rmtree(d, ignore_errors=True)
                n += 1
        return n

    def start_upload(self, folder: Any, name: Any, size: Any, on_exists: Any = "rename") -> dict[str, Any]:
        """Start an upload, or pick up the one already under way for the same folder, name and size."""
        f, n = clean_folder(folder), clean_segment(name, "file name")
        if isinstance(size, bool) or not isinstance(size, int) or size < 0:
            raise StoreError(400, "size is the file's length in bytes.")
        mode = str(on_exists or "rename")
        if mode not in ON_EXISTS:
            raise StoreError(400, f"onExists is one of: {', '.join(ON_EXISTS)}.")
        uid = self.upload_id(f, n, size)
        if self._part_dir(uid):
            return {**self._upload_row(uid), "resumed": True}
        if mode == "error" and self.file_path(f, n).exists():
            raise StoreError(409, f"There is already a {n} in {f}.")
        self.clear_stale()
        self.files.mkdir(parents=True, exist_ok=True)
        free = shutil.disk_usage(self.files).free
        if size + FREE_RESERVE_BYTES > free:
            raise StoreError(507, f"Not enough disk space: the file is {size} bytes and {free} are free.", free=free)
        d = self.parts / f"{uid}.{size}"
        part = d.joinpath(*f.split("/"), n)
        part.parent.mkdir(parents=True, exist_ok=True)
        part.touch()
        if mode == "replace":
            (d / ".replace").mkdir(exist_ok=True)  # an empty marker folder: _part only counts files
        if size == 0:
            return self.finish_upload(uid)
        return {**self._upload_row(uid), "resumed": False}

    def upload_status(self, uid: str) -> dict[str, Any]:
        return self._upload_row(uid)

    def open_part(self, uid: str, offset: Any, length: int | None) -> tuple[Any, int, int]:
        """Open the part to add a piece at `offset`. Returns (file, bytes received so far, bytes still to come)."""
        part, _, _, size = self._part(uid)
        have = part.stat().st_size
        if isinstance(offset, bool) or not isinstance(offset, int) or offset != have:
            raise StoreError(409, f"This upload stands at byte {have}. Send the piece that starts there.", offset=have, size=size)
        room = size - have
        if length is not None and length > min(room, MAX_CHUNK_BYTES):
            raise StoreError(413, f"The piece is too big: at most {min(room, MAX_CHUNK_BYTES)} bytes fit here.", offset=have, size=size)
        return open(part, "ab"), have, room

    def cut_part(self, uid: str, length: int) -> None:
        """Put the part back to `length` bytes (a piece that was refused midway leaves nothing behind)."""
        part, _, _, _ = self._part(uid)
        os.truncate(part, length)

    def finish_upload(self, uid: str) -> dict[str, Any]:
        """Move a complete part into its folder. Under a name that is taken: a numbered name, unless it replaces."""
        part, folder, name, size = self._part(uid)
        have = part.stat().st_size
        if have != size:
            raise StoreError(409, f"This upload stands at byte {have} of {size}.", offset=have, size=size)
        d = self._part_dir(uid)
        assert d is not None
        replace = (d / ".replace").is_dir()
        dst = self.file_path(folder, name)
        dst.parent.mkdir(parents=True, exist_ok=True)
        if dst.is_dir():
            raise StoreError(409, f"{name} in {folder} is a folder.")
        if not replace:
            stem, dot, ext = name.rpartition(".")
            if not stem:
                stem, dot, ext = name, "", ""
            i = 2
            while dst.exists():
                dst = self.file_path(folder, f"{stem} ({i}){dot}{ext}")
                i += 1
        with open(part, "rb") as fh:
            os.fsync(fh.fileno())
        os.replace(part, dst)
        shutil.rmtree(d, ignore_errors=True)
        return {"id": uid, "done": True, "offset": size, "size": size, "file": self._file_row(folder, dst, dst.stat())}

    def cancel_upload(self, uid: str) -> dict[str, Any]:
        _, folder, name, _ = self._part(uid)
        d = self._part_dir(uid)
        assert d is not None
        shutil.rmtree(d)
        return {"id": uid, "folder": folder, "name": name, "cancelled": True}

    # ── totals ──────────────────────────────────────────────────────────────────────────────────────────────────────

    def totals(self) -> dict[str, Any]:
        files = bytes_ = folders = 0
        for rel, _, fs in self._walk(""):
            folders += 1 if rel else 0
            files += len(fs) if rel else 0
            bytes_ += sum(e.stat().st_size for e in fs) if rel else 0
        usage = shutil.disk_usage(self.files if self.files.is_dir() else self.root if self.root.is_dir() else Path("/"))
        return {"folders": folders, "files": files, "bytes": bytes_, "uploads": len(self.list_uploads()), "free": usage.free,
                "path": self.read_path(self.files)}
