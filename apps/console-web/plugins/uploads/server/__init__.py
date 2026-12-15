"""Uploads console plugin, server part. Mounted at /api/plugins/uploads/ (console login on every method).

Resumable, chunked uploads of any file type and size (multi-GB video included), stored per folder, so Brett can send
a file from the phone and Claude can read it on the VPS. Files land in

    <data>/files/<folder>/<name>          data = AXF_UPLOADS_DIR, else <AXF_ROOT>/.axf-console/plugins/uploads

which on the VPS is /opt/axf/.axf-console/plugins/uploads/files/ on the host (the console mounts /opt/axf at /axf).

Upload protocol (tus-like, nothing but the file system holds the state, so it survives a console restart):

    POST   /uploads                 {folder, name, size, overwrite?}   start or resume: {id, offset, size, done}
    GET    /uploads/{id}            where an upload stands: {offset, size, done}
    PUT    /uploads/{id}?offset=N   the raw bytes of the next chunk (offset must equal the stored offset, else 409 with
                                    the real one); the last chunk moves the file into place: {offset, done, file}
    DELETE /uploads/{id}            drop an unfinished upload
    GET    /uploads                 every unfinished upload

The upload id is the target itself (folder, name, size) in url-safe base64, and the bytes so far sit next to the
target as `.<name>.<size>.part`; starting the same file again resumes where it stopped, from any device.

Files and folders:

    GET    /status                  where files land, how many, how big, free disk space, the chunk limit
    GET    /folders                 every folder with its file count and size
    POST   /folders                 {name}                             new folder ("a/b" makes nested ones)
    DELETE /folders?name=           remove an empty folder
    GET    /files?folder=           the files in a folder (name, size, type, modified, path on the VPS)
    POST   /rename                  {folder, name, to, toFolder?}      rename or move a file
    DELETE /files?folder=&name=     delete a file
    GET    /file?folder=&name=      one file's info (+ media length / video for audio and video, how many fetch pieces)
    GET    /fetch?folder=&name=&offset=&length=&encoding=   the bytes in JSON, 4 MB a call (text or base64), for MCP
                                    and axHub (service `media`, axhub/media-drop.downstream.json)
    GET    /download?folder=&name=  the file itself (Range requests supported, so video seeks and downloads resume)

Voice Cut (voicecut.py: Silero VAD + ffmpeg) keeps only the parts of a clip where someone speaks, joined into one file
that lands next to the clip in Media Drop. Scanning is the slow part and runs as a background job; the plan is cheap:

    GET    /voicecut/status         ready or what is missing (ffmpeg, numpy / onnxruntime, the model), defaults, limits
    POST   /voicecut/model          get the model: pip download silero-vad, copy silero_vad.onnx into the data folder
    POST   /voicecut/scan           {folder, name}                     job: voice probabilities of the clip (kept in memory)
    POST   /voicecut/plan           {folder, name, buffer?, mergeGap?, threshold?, minHit?}   the sections it would keep
    POST   /voicecut/cut            {folder, name, buffer?, mergeGap?, threshold?, minHit?}   job: cut, join, save
    GET    /voicecut/jobs           every job since the console started; GET /voicecut/jobs/{id} one job
    DELETE /voicecut/jobs/{id}      stop a job
"""
from __future__ import annotations

import base64
import mimetypes
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
from collections import OrderedDict
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, HTTPException, Request
from fastapi.responses import FileResponse

import console_context as cx

from . import voicecut as vc

router = APIRouter()
FOLDER = "uploads"
CHUNK_MAX_BYTES = 256 * 1024 * 1024    # one PUT; the browser sends 8-32 MB chunks
READ_BYTES = 1024 * 1024               # what is written to disk at a time
NAME_MAX_BYTES = 255
FOLDER_DEPTH_MAX = 8
PART_RE = re.compile(r"^\.(.+)\.(\d+)\.part$")
_BAD_NAME = re.compile(r"[\x00-\x1f\x7f/\\]")
_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


# ── where files live ────────────────────────────────────────────────────────────────────────────────────────────────

def data_dir() -> Path:
    return Path(os.environ.get("AXF_UPLOADS_DIR") or (cx.ROOT / ".axf-console" / "plugins" / FOLDER))


def files_root() -> Path:
    root = data_dir() / "files"
    root.mkdir(parents=True, exist_ok=True)
    return root


def _host_path(p: Path) -> str:
    """The path as Claude on the VPS sees it: /axf inside the console is /opt/axf on the host (AXF_HOST_ROOT)."""
    s = str(p)
    host = os.environ.get("AXF_HOST_ROOT", "/opt/axf").rstrip("/")
    root = str(cx.ROOT).rstrip("/")
    if root == "/axf" and (s == root or s.startswith(root + "/")):
        return host + s[len(root):]
    return s


def _clean_name(name: Any, what: str = "name") -> str:
    n = str(name or "").strip()
    if not n or n in (".", "..") or n.startswith(".") or _BAD_NAME.search(n) or len(n.encode("utf-8")) > NAME_MAX_BYTES:
        raise HTTPException(400, f"{what} {name!r} is not allowed: no slashes or control characters, not starting with a dot, at most {NAME_MAX_BYTES} bytes")
    return n


def _clean_folder(folder: Any) -> str:
    """A folder path relative to the files root: "" (the root) or segments joined by "/"."""
    raw = str(folder or "").strip().strip("/")
    if not raw:
        return ""
    parts = [p for p in raw.split("/") if p != ""]
    if len(parts) > FOLDER_DEPTH_MAX:
        raise HTTPException(400, f"folder {folder!r} is nested more than {FOLDER_DEPTH_MAX} deep")
    return "/".join(_clean_name(p, "folder") for p in parts)


def _inside(p: Path) -> Path:
    root = files_root().resolve()
    r = p.resolve()
    if r != root and root not in r.parents:
        raise HTTPException(400, "that path leaves the uploads folder")
    return p


def _folder_path(folder: str, must_exist: bool = False) -> Path:
    p = _inside(files_root() / folder) if folder else files_root()
    if must_exist and not p.is_dir():
        raise HTTPException(404, f"no folder {folder!r}")
    return p


def _entry(folder: str, p: Path) -> dict[str, Any]:
    st = p.stat()
    return {"folder": folder, "name": p.name, "size": st.st_size, "modified": int(st.st_mtime),
            "type": mimetypes.guess_type(p.name)[0] or "application/octet-stream", "path": _host_path(p)}


# ── uploads ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def _upload_id(folder: str, name: str, size: int) -> str:
    return base64.urlsafe_b64encode(f"{folder}\n{name}\n{size}".encode("utf-8")).decode("ascii").rstrip("=")


def _parse_id(upload_id: str) -> tuple[str, str, int]:
    try:
        raw = base64.urlsafe_b64decode(upload_id + "=" * (-len(upload_id) % 4)).decode("utf-8")
        folder, name, size = raw.split("\n")
        return _clean_folder(folder), _clean_name(name), int(size)
    except HTTPException:
        raise
    except (ValueError, UnicodeDecodeError):
        raise HTTPException(404, "no such upload") from None


def _part_path(folder: str, name: str, size: int) -> Path:
    return _folder_path(folder) / f".{name}.{size}.part"


def _lock(upload_id: str) -> threading.Lock:
    with _locks_guard:
        return _locks.setdefault(upload_id, threading.Lock())


def _state(folder: str, name: str, size: int) -> dict[str, Any]:
    part = _part_path(folder, name, size)
    offset = part.stat().st_size if part.exists() else 0
    return {"id": _upload_id(folder, name, size), "folder": folder, "name": name, "size": size, "offset": offset, "done": False}


@router.post("/uploads")
def start_upload(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """Start an upload, or resume the same file (folder, name, size) where it stopped."""
    folder = _clean_folder(body.get("folder"))
    name = _clean_name(body.get("name"))
    size = body.get("size")
    if not isinstance(size, int) or isinstance(size, bool) or size < 0:
        raise HTTPException(400, "size must be the file's size in bytes")
    d = _folder_path(folder)
    d.mkdir(parents=True, exist_ok=True)
    target = d / name
    if target.exists() and body.get("overwrite") is not True:
        raise HTTPException(409, f"{name!r} is already in {folder or 'the top folder'}: rename it or send overwrite: true")
    free = shutil.disk_usage(d).free
    st = _state(folder, name, size)
    if size - st["offset"] > free:
        raise HTTPException(507, f"not enough disk space: {size - st['offset']} bytes to go, {free} free")
    if size == 0:
        target.write_bytes(b"")
        return {**st, "done": True, "file": _entry(folder, target)}
    _part_path(folder, name, size).touch(exist_ok=True)
    return st


@router.get("/uploads")
def list_uploads() -> dict[str, Any]:
    """Every unfinished upload with how far it got."""
    root = files_root()
    out = []
    for part in root.rglob(".*.part"):
        m = PART_RE.match(part.name)
        if not m:
            continue
        folder = part.parent.relative_to(root).as_posix()
        folder = "" if folder == "." else folder
        name, size = m.group(1), int(m.group(2))
        st = part.stat()
        out.append({"id": _upload_id(folder, name, size), "folder": folder, "name": name, "size": size,
                    "offset": st.st_size, "updated": int(st.st_mtime)})
    out.sort(key=lambda u: -u["updated"])
    return {"uploads": out}


@router.get("/uploads/{upload_id}")
def upload_state(upload_id: str) -> dict[str, Any]:
    """Where one upload stands: the offset to send from next."""
    folder, name, size = _parse_id(upload_id)
    if not _part_path(folder, name, size).exists():
        target = _folder_path(folder) / name
        if target.is_file() and target.stat().st_size == size:
            return {"id": upload_id, "folder": folder, "name": name, "size": size, "offset": size, "done": True, "file": _entry(folder, target)}
        raise HTTPException(404, "no such upload (finished files are under /files; start it again with POST /uploads)")
    return _state(folder, name, size)


@router.put("/uploads/{upload_id}")
async def upload_chunk(upload_id: str, request: Request, offset: int) -> dict[str, Any]:
    """Append the raw bytes of the next chunk at offset; the last chunk moves the file into its folder."""
    folder, name, size = _parse_id(upload_id)
    part = _part_path(folder, name, size)
    lock = _lock(upload_id)
    if not lock.acquire(blocking=False):
        raise HTTPException(409, "another chunk of this upload is still being written")
    try:
        if not part.exists():
            raise HTTPException(404, "no such upload (start it with POST /uploads)")
        have = part.stat().st_size
        if offset != have:
            raise HTTPException(409, {"message": f"offset {offset} does not match the stored {have}", "offset": have})
        written = 0
        with part.open("r+b") as f:
            f.seek(have)
            buf = bytearray()
            async for piece in request.stream():
                written += len(piece)
                if written > CHUNK_MAX_BYTES or have + written > size:
                    f.truncate(have)
                    raise HTTPException(413, f"chunk too big (at most {CHUNK_MAX_BYTES} bytes, and never past the size {size})")
                buf += piece
                if len(buf) >= READ_BYTES:
                    f.write(buf)
                    buf.clear()
            if buf:
                f.write(buf)
            f.flush()
            os.fsync(f.fileno())
        now = have + written
        if now < size:
            return {"id": upload_id, "offset": now, "size": size, "done": False}
        target = _folder_path(folder) / name
        os.replace(part, target)
        cx.log("uploads", f"uploaded {folder + '/' if folder else ''}{name} ({size} bytes)")
        return {"id": upload_id, "offset": size, "size": size, "done": True, "file": _entry(folder, target)}
    finally:
        lock.release()


@router.delete("/uploads/{upload_id}")
def cancel_upload(upload_id: str) -> dict[str, Any]:
    """Drop an unfinished upload and the bytes it had."""
    folder, name, size = _parse_id(upload_id)
    part = _part_path(folder, name, size)
    if not part.exists():
        raise HTTPException(404, "no such upload")
    part.unlink()
    return {"ok": True, "id": upload_id}


# ── files and folders ───────────────────────────────────────────────────────────────────────────────────────────────

@router.get("/status")
def status() -> dict[str, Any]:
    """Where uploads land on the VPS, how many files and bytes, free disk space and the chunk limit."""
    root = files_root()
    count = total = 0
    for p in root.rglob("*"):
        if p.is_file() and not p.name.startswith("."):
            count += 1
            total += p.stat().st_size
    du = shutil.disk_usage(root)
    return {"root": _host_path(root), "files": count, "bytes": total, "free": du.free, "chunkMax": CHUNK_MAX_BYTES,
            "unfinished": len(list_uploads()["uploads"])}


@router.get("/folders")
def list_folders() -> dict[str, Any]:
    """Every folder with how many files it holds and their size."""
    root = files_root()
    out = []
    for d in sorted([root, *(p for p in root.rglob("*") if p.is_dir() and not any(s.startswith(".") for s in p.relative_to(root).parts))]):
        files = [p for p in d.iterdir() if p.is_file() and not p.name.startswith(".")]
        rel = d.relative_to(root).as_posix()
        out.append({"name": "" if rel == "." else rel, "files": len(files), "bytes": sum(p.stat().st_size for p in files),
                    "path": _host_path(d)})
    return {"folders": out}


@router.post("/folders")
def make_folder(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """Make a new folder (a/b makes nested ones)."""
    folder = _clean_folder(body.get("name"))
    if not folder:
        raise HTTPException(400, "name the folder")
    d = _folder_path(folder)
    d.mkdir(parents=True, exist_ok=True)
    return {"ok": True, "name": folder, "path": _host_path(d)}


@router.delete("/folders")
def delete_folder(name: str) -> dict[str, Any]:
    """Remove an empty folder."""
    folder = _clean_folder(name)
    if not folder:
        raise HTTPException(400, "the top folder stays")
    d = _folder_path(folder, must_exist=True)
    if any(d.iterdir()):
        raise HTTPException(409, f"{folder!r} is not empty: delete or move its files first")
    d.rmdir()
    return {"ok": True, "name": folder}


@router.get("/files")
def list_files(folder: str = "") -> dict[str, Any]:
    """The files in one folder, newest first, with their path on the VPS."""
    f = _clean_folder(folder)
    d = _folder_path(f, must_exist=True)
    items = [_entry(f, p) for p in d.iterdir() if p.is_file() and not p.name.startswith(".")]
    items.sort(key=lambda e: -e["modified"])
    return {"folder": f, "files": items}


def _file(folder: str, name: str) -> tuple[str, Path]:
    f = _clean_folder(folder)
    p = _inside(_folder_path(f, must_exist=True) / _clean_name(name))
    if not p.is_file():
        raise HTTPException(404, f"no file {name!r} in {f or 'the top folder'}")
    return f, p


@router.post("/rename")
def rename_file(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """Rename a file, or move it to another folder."""
    f, src = _file(body.get("folder") or "", body.get("name") or "")
    to_folder = _clean_folder(body["toFolder"]) if "toFolder" in body else f
    to_name = _clean_name(body.get("to") or src.name)
    d = _folder_path(to_folder)
    d.mkdir(parents=True, exist_ok=True)
    dst = _inside(d / to_name)
    if dst == src:
        return {"ok": True, "file": _entry(to_folder, dst)}
    if dst.exists():
        raise HTTPException(409, f"{to_name!r} is already in {to_folder or 'the top folder'}")
    os.replace(src, dst)
    return {"ok": True, "file": _entry(to_folder, dst)}


@router.delete("/files")
def delete_file(name: str, folder: str = "") -> dict[str, Any]:
    """Delete one file."""
    f, p = _file(folder, name)
    p.unlink()
    return {"ok": True, "folder": f, "name": p.name}


@router.get("/file")
def file_info(name: str, folder: str = "") -> dict[str, Any]:
    """One file's info: size, type, modified, path on the VPS, and for audio / video its length and whether it has video."""
    f, p = _file(folder, name)
    info = _entry(f, p)
    t = info["type"]
    if t.startswith(("audio/", "video/")):
        try:
            dur, video = vc.probe(p)
            info["media"] = {"duration": round(dur, 3), "video": video}
        except Exception as e:  # no ffmpeg here, or a file it can't read: the rest of the info still answers
            info["media"] = {"error": str(e)[:300]}
    info["fetch"] = {"chunkMax": FETCH_MAX_BYTES, "chunks": max(1, -(-info["size"] // FETCH_MAX_BYTES))}
    return info


FETCH_MAX_BYTES = 4 * 1024 * 1024   # one fetch call over MCP / axHub: the bytes travel base64 inside JSON
_TEXT_TYPES = ("application/json", "application/xml", "application/javascript", "application/x-sh", "application/x-yaml")


@router.get("/fetch")
def fetch(name: str, folder: str = "", offset: int = 0, length: int = FETCH_MAX_BYTES, encoding: str = "auto") -> dict[str, Any]:
    """A file's bytes in a JSON answer, a piece at a time (offset, length up to 4 MB): text as text, the rest base64."""
    f, p = _file(folder, name)
    size = p.stat().st_size
    if offset < 0 or offset > size:
        raise HTTPException(400, f"offset {offset} is outside the file (0-{size})")
    if encoding not in ("auto", "text", "base64"):
        raise HTTPException(400, "encoding is auto, text or base64")
    n = max(0, min(int(length), FETCH_MAX_BYTES, size - offset))
    with open(p, "rb") as fh:
        fh.seek(offset)
        data = fh.read(n)
    t = mimetypes.guess_type(p.name)[0] or "application/octet-stream"
    text = None
    if encoding == "text" or (encoding == "auto" and (t.startswith("text/") or t in _TEXT_TYPES)):
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError:
            if encoding == "text":
                raise HTTPException(400, "that piece is not UTF-8 text; ask for encoding=base64")
    out: dict[str, Any] = {"folder": f, "name": p.name, "type": t, "size": size, "offset": offset, "length": len(data),
                           "next": offset + len(data) if offset + len(data) < size else None, "path": _host_path(p)}
    if text is not None:
        out.update(encoding="text", text=text)
    else:
        out.update(encoding="base64", data=base64.b64encode(data).decode("ascii"))
    return out


@router.get("/download")
def download(name: str, folder: str = "") -> FileResponse:
    """The file itself, with Range support so videos seek and downloads resume."""
    _, p = _file(folder, name)
    return FileResponse(p, filename=p.name, media_type=mimetypes.guess_type(p.name)[0] or "application/octet-stream")


# ── Voice Cut ───────────────────────────────────────────────────────────────────────────────────────────────────────

JOBS_KEPT = 50
PROBS_KEPT = 4
_jobs: "OrderedDict[str, dict[str, Any]]" = OrderedDict()
_cancel: dict[str, threading.Event] = {}
_probs: "OrderedDict[tuple, Any]" = OrderedDict()   # (path, size, mtime, model) -> (probs, duration, has_video)
_vc_guard = threading.Lock()
_vc_work = threading.Semaphore(1)                   # one scan or cut at a time: they are CPU heavy


def _models_dir() -> Path:
    return data_dir() / "models"


def _vc_fail(e: Exception) -> HTTPException:
    return HTTPException(400, str(e))


def _clip(body: dict[str, Any]) -> tuple[str, Path]:
    f, p = _file(body.get("folder") or "", body.get("name") or "")
    return f, p


def _probs_key(p: Path) -> tuple:
    st = p.stat()
    m = vc.find_model(_models_dir())
    return (str(p), st.st_size, int(st.st_mtime_ns), str(m[1]) if m else "")


def _cached(p: Path):
    with _vc_guard:
        key = _probs_key(p)
        hit = _probs.get(key)
        if hit is not None:
            _probs.move_to_end(key)
        return hit


def _job_view(j: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in j.items() if not k.startswith("_")}


def _new_job(kind: str, folder: str, name: str, opts: dict[str, float] | None) -> dict[str, Any]:
    jid = uuid.uuid4().hex[:12]
    now = time.time()
    j = {"id": jid, "kind": kind, "folder": folder, "name": name, "phase": "queued", "progress": 0.0, "message": "waiting its turn",
         "options": opts, "started": int(now), "updated": int(now)}
    with _vc_guard:
        _jobs[jid] = j
        _cancel[jid] = threading.Event()
        while len(_jobs) > JOBS_KEPT:
            old, oj = next(iter(_jobs.items()))
            if oj["phase"] in ("queued", "scanning", "cutting"):
                break
            _jobs.popitem(last=False)
            _cancel.pop(old, None)
    return j


def _set(j: dict[str, Any], **kw: Any) -> None:
    with _vc_guard:
        j.update(kw)
        j["updated"] = int(time.time())


def _scan_into(j: dict[str, Any], p: Path, span: tuple[float, float]):
    """Voice probabilities for p, from the cache or a fresh scan (progress mapped into span of the job's bar)."""
    hit = _cached(p)
    if hit is not None:
        return hit
    m = vc.find_model(_models_dir())
    if not m:
        raise vc.VoiceCutError("no Silero VAD model yet: use Get the model first")
    dur, video = vc.probe(p)
    _set(j, phase="scanning", message="listening for voice", duration=round(dur, 3), video=video)
    a, b = span
    ev = _cancel[j["id"]]
    probs = vc.voice_probs(p, m[1], dur, progress=lambda f: _set(j, progress=round(a + (b - a) * f, 4)), cancelled=ev.is_set)
    val = (probs, dur if dur > 0 else len(probs) * vc.STEP, video)
    with _vc_guard:
        _probs[_probs_key(p)] = val
        while len(_probs) > PROBS_KEPT:
            _probs.popitem(last=False)
    return val


def _run_job(j: dict[str, Any], p: Path) -> None:
    ev = _cancel[j["id"]]
    try:
        with _vc_work:
            if ev.is_set():
                raise vc.Cancelled()
            if j["kind"] == "scan":
                probs, dur, video = _scan_into(j, p, (0.0, 1.0))
                _set(j, phase="done", progress=1.0, message="scanned", duration=round(dur, 3), video=video,
                     plan=vc.plan(probs, dur, j["options"] or dict(vc.DEFAULTS)))
                return
            probs, dur, video = _scan_into(j, p, (0.0, 0.5))
            pl = vc.plan(probs, dur, j["options"])
            if not pl["segments"]:
                raise vc.VoiceCutError("no voice found: raise the sensitivity (a threshold like 0.25) and try again")
            _set(j, phase="cutting", progress=0.5, message=f"cutting {len(pl['segments'])} sections", duration=round(dur, 3), video=video, plan=pl)
            d = p.parent
            out_name = vc.output_name(p.name, video, lambda n: (d / n).exists())
            work = data_dir() / ".voicecut-work"
            work.mkdir(parents=True, exist_ok=True)
            out = vc.cut_and_join(p, pl["segments"], d / out_name, video, work,
                                  progress=lambda f: _set(j, progress=round(0.5 + 0.5 * f, 4)), cancelled=ev.is_set)
            cx.log("uploads", f"voice cut {j['folder'] + '/' if j['folder'] else ''}{p.name} -> {out.name} ({len(pl['segments'])} sections, {pl['kept']:.0f}s of {pl['duration']:.0f}s)")
            _set(j, phase="done", progress=1.0, message=f"saved {out.name}", file=_entry(j["folder"], out))
    except vc.Cancelled:
        _set(j, phase="cancelled", message="stopped")
    except (vc.VoiceCutError, HTTPException) as e:
        _set(j, phase="error", message=str(getattr(e, "detail", e)), error=str(getattr(e, "detail", e)))
    except Exception as e:  # noqa: BLE001 - a job never takes the server down; the message says what broke
        _set(j, phase="error", message=f"{type(e).__name__}: {e}", error=f"{type(e).__name__}: {e}")


def _start(kind: str, body: dict[str, Any]) -> dict[str, Any]:
    f, p = _clip(body)
    try:
        opts = vc.clean_options(body)
    except vc.VoiceCutError as e:
        raise _vc_fail(e) from None
    t = vc.tools(_models_dir())
    if not t["ready"]:
        raise HTTPException(503, f"Voice Cut needs {', '.join(t['need'])}")
    j = _new_job(kind, f, p.name, opts)
    threading.Thread(target=_run_job, args=(j, p), name=f"voicecut-{j['id']}", daemon=True).start()
    return _job_view(j)


@router.get("/voicecut/status")
def voicecut_status() -> dict[str, Any]:
    """Whether Voice Cut can run here, and what it still needs (ffmpeg, numpy / onnxruntime, the Silero VAD model)."""
    return vc.tools(_models_dir())


@router.post("/voicecut/model")
def voicecut_model() -> dict[str, Any]:
    """Get the Silero VAD model: pip download silero-vad and copy silero_vad.onnx into the plugin's data folder."""
    try:
        p = vc.fetch_model(_models_dir())
    except (vc.VoiceCutError, OSError, subprocess.SubprocessError) as e:
        raise HTTPException(502, f"could not get the model: {e}") from None
    with _vc_guard:
        _probs.clear()
    return {"ok": True, "model": str(p), **vc.tools(_models_dir())}


@router.post("/voicecut/scan")
def voicecut_scan(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """Start listening to a clip for voice (a job; the result is kept so the preview re-plans at once)."""
    return _start("scan", body)


@router.post("/voicecut/plan")
def voicecut_plan(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """The sections Voice Cut would keep with these settings (the clip must have been scanned)."""
    _, p = _clip(body)
    try:
        opts = vc.clean_options(body)
    except vc.VoiceCutError as e:
        raise _vc_fail(e) from None
    hit = _cached(p)
    if hit is None:
        raise HTTPException(409, "scan the clip first (POST /voicecut/scan)")
    probs, dur, video = hit
    return {**vc.plan(probs, dur, opts), "video": video}


@router.post("/voicecut/cut")
def voicecut_cut(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """Cut the clip down to its voice sections and save the joined file next to it in Media Drop (a job)."""
    return _start("cut", body)


@router.get("/voicecut/jobs")
def voicecut_jobs() -> dict[str, Any]:
    """Every Voice Cut job since the console started, newest first."""
    with _vc_guard:
        return {"jobs": [_job_view(j) for j in reversed(_jobs.values())]}


@router.get("/voicecut/jobs/{job_id}")
def voicecut_job(job_id: str) -> dict[str, Any]:
    """One Voice Cut job: phase, progress, the plan, and the saved file when done."""
    with _vc_guard:
        j = _jobs.get(job_id)
        if not j:
            raise HTTPException(404, "no such Voice Cut job")
        return _job_view(j)


@router.delete("/voicecut/jobs/{job_id}")
def voicecut_stop(job_id: str) -> dict[str, Any]:
    """Stop a Voice Cut job (it stops at the next chunk or section)."""
    with _vc_guard:
        j = _jobs.get(job_id)
        if not j:
            raise HTTPException(404, "no such Voice Cut job")
        ev = _cancel.get(job_id)
    if ev:
        ev.set()
    return {"ok": True, "id": job_id, "phase": j["phase"]}
