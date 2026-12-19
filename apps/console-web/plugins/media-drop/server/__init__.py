"""Server part of the Media Drop console plugin. Mounted at /api/plugins/media-drop/.

Every route here requires the console login (the console token or a signed-in console admin, for every method) and
answers 404 while the plugin is disabled; the console adds both checks when it mounts the router.

  GET    status                     which parts are built, the version, totals and where the files are
  GET    folders                    every folder (files, bytes, newest change)
  POST   folders                    make a folder                     { folder }
  POST   folders/rename             rename or move a folder           { folder, to }
  DELETE folders                    delete a folder                   folder, recursive (needed when it holds files)
  GET    files                      the files of a folder             folder (none = all), deep
  POST   files/rename               rename or move a file             { folder, name, to?, toFolder? }
  DELETE files                      delete a file                     folder, name
  GET    files/download             the file itself                   folder, name, inline (Range requests work)
  GET    uploads                    uploads still arriving
  POST   uploads                    start or pick up an upload        { folder, name, size, onExists? }
  GET    uploads/{uid}              where an upload stands (its offset)
  PUT    uploads/{uid}              add a piece                       offset (query), the bytes as the body
  DELETE uploads/{uid}              cancel an upload
  GET    voicecut/status            can Voice Cut run here, what it still needs, its defaults and limits
  POST   voicecut/setup             get what is missing (the voice model, ffmpeg) into the data folder
  POST   voicecut/scan              job: listen to a clip for voice   { folder, name, buffer?, mergeGap?, threshold?, minHit? }
  POST   voicecut/plan              the sections it would keep        { folder, name, buffer?, mergeGap?, threshold?, minHit? }
  POST   voicecut/cut               job: cut, join and save the file  { folder, name, buffer?, mergeGap?, threshold?, minHit? }
  GET    voicecut/jobs              every job since the console started, newest first
  GET    voicecut/jobs/{jid}        one job: phase, progress, the plan, the saved file
  DELETE voicecut/jobs/{jid}        stop a job
  GET    files/info                 one file's facts                  folder, name, hash (also its SHA-256)
  GET    tools                      the tools (server/tools.py)       folder + name: only the ones that take that file
  POST   tools/run                  job: run a tool on a file         { tool, folder, name, settings? }
  GET    tools/jobs                 every tool job since the console started, newest first
  GET    tools/jobs/{jid}           one tool job: phase, progress, what it made
  DELETE tools/jobs/{jid}           stop a tool job
  GET    hub                        the axHub service: what axHub is told, its tools, whether it is registered
  POST   mcp                        the axHub service's MCP endpoint (server/hub.py): the tools any session calls

An upload, any type and any size: POST uploads with the folder, the name and the size in bytes; then PUT the file in
pieces (chunkSize from the answer, in order, each with the offset it starts at). The answer to each piece is the new
offset; the piece that completes the file answers done with the file. After a dropped connection, GET uploads/{uid}
(or POST uploads again with the same folder, name and size) says where it stands, and the upload goes on from there.
A piece sent at the wrong offset is refused with the right one (409), so nothing is ever written twice.

Voice Cut (server/voicecut.py: Silero VAD + ffmpeg) keeps only the parts of a clip where someone speaks, each with a
buffer before and after, joined into one new file that lands next to the clip (<name>_cut.mp4, or .m4a for audio).
Listening is the slow part and runs as a background job, one at a time; what it heard is kept in memory, so the
preview answers at once when buffer, merge gap or threshold move (plan), and Cut does not listen twice. buffer and
mergeGap are seconds (10 and 10 to start), threshold is 0.05 to 0.95 (lower finds quieter voices). Jobs live in
memory only: a console restart forgets them, the files stay.

Tools (server/tools.py) work on an uploaded file: each says what it is called, which files it takes, its settings and
what it outputs, and runs as a job. Voice Cut is the first. Any other plugin adds its own through the capability
axf.media-tools@1 (register(tool, owner)); a tool is listed only while the plugin that added it is installed and
switched on, so uninstalling that plugin removes its tools everywhere.

Files are plain files on disk (server/store.py), in the plugin's data folder, where Claude reads them by path:
  AXF_MEDIA_DROP_DIR        the data folder (default <repo>/.axf-console/plugins/media-drop)
  AXF_MEDIA_DROP_HOST_DIR   the same folder as seen outside the console's container; paths in answers use it
"""
from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import threading
import time
import uuid
from collections import OrderedDict
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect

import console_context as cx
import plugin_services

from . import hub
from . import tools as media_tools
from . import voicecut as vc
from .store import MAX_CHUNK_BYTES, Store, StoreError

router = APIRouter()
FOLDER = "media-drop"

_MANIFEST = Path(__file__).resolve().parent.parent / "plugin.json"

# The parts of Media Drop and whether each is built yet; a part turns true in the step that builds it.
PARTS: dict[str, bool] = {"uploads": True, "voiceCut": True, "hubService": True, "tools": True}

WRITE_BUFFER_BYTES = 1024 * 1024  # a piece goes to disk in writes of about this size, off the event loop

# One piece at a time per upload: a second request for the same upload waits, then finds the offset has moved.
# A lock is kept for the life of the process (a few bytes per upload), so no two requests ever hold different ones.
_locks: dict[str, asyncio.Lock] = {}


def data_dir() -> Path:
    return Path(os.environ.get("AXF_MEDIA_DROP_DIR") or (cx.ROOT / ".axf-console" / "plugins" / FOLDER))


def store() -> Store:
    return Store(data_dir(), os.environ.get("AXF_MEDIA_DROP_HOST_DIR", ""))


def _refuse(e: StoreError) -> HTTPException:
    return HTTPException(e.status, {"message": e.message, **e.extra} if e.extra else e.message)


async def _call(fn: Any, *args: Any, **kwargs: Any) -> Any:
    """Run a store call off the event loop; a refusal becomes its HTTP status."""
    try:
        return await run_in_threadpool(lambda: fn(*args, **kwargs))
    except StoreError as e:
        raise _refuse(e) from None


async def _body(request: Request) -> dict[str, Any]:
    """What the caller sent: the JSON body, with query parameters on top."""
    body: Any = {}
    raw = await request.body()
    if raw.strip():
        try:
            body = json.loads(raw)
        except ValueError:
            raise HTTPException(400, "The body must be JSON.") from None
    if not isinstance(body, dict):
        raise HTTPException(400, "The body must be a JSON object.")
    return {**body, **dict(request.query_params)}


# ── status ──────────────────────────────────────────────────────────────────────────────────────────────────────────

@router.get("/status")
async def status() -> dict:
    """Which parts are built, the version, how much is stored and where the files are."""
    manifest = json.loads(_MANIFEST.read_text(encoding="utf-8"))
    return {"ok": True, "name": manifest["name"], "version": manifest["version"], "parts": dict(PARTS),
            "storage": await _call(store().totals)}


# ── folders ─────────────────────────────────────────────────────────────────────────────────────────────────────────

@router.get("/folders")
async def folders() -> dict:
    """Every folder with its file count, size and newest change."""
    return {"ok": True, "folders": await _call(store().list_folders)}


@router.post("/folders")
async def folder_create(request: Request) -> dict:
    """Make a folder (folders inside folders: a/b/c)."""
    b = await _body(request)
    return {"ok": True, **await _call(store().create_folder, b.get("folder"))}


@router.post("/folders/rename")
async def folder_rename(request: Request) -> dict:
    """Rename or move a folder with everything in it."""
    b = await _body(request)
    return {"ok": True, **await _call(store().rename_folder, b.get("folder"), b.get("to"))}


@router.delete("/folders")
async def folder_delete(folder: str, recursive: bool = False) -> dict:
    """Delete a folder. One that still holds files needs recursive=true."""
    return {"ok": True, **await _call(store().delete_folder, folder, recursive=recursive)}


# ── files ───────────────────────────────────────────────────────────────────────────────────────────────────────────

@router.get("/files")
async def files(folder: str = "", deep: bool = False) -> dict:
    """The files of a folder (deep: and of the folders under it); no folder = every file."""
    return {"ok": True, "folder": folder.strip("/"), "files": await _call(store().list_files, folder, deep=deep)}


@router.post("/files/rename")
async def file_rename(request: Request) -> dict:
    """Give a file a new name (to), a new folder (toFolder), or both. Never over another file."""
    b = await _body(request)
    return {"ok": True, "file": await _call(store().rename_file, b.get("folder"), b.get("name"), b.get("to"), b.get("toFolder"))}


@router.delete("/files")
async def file_delete(folder: str, name: str) -> dict:
    """Delete one file."""
    return {"ok": True, **await _call(store().delete_file, folder, name)}


@router.get("/files/info")
async def file_info(folder: str, name: str, hash: bool = False) -> dict:  # noqa: A002 - the query parameter's name
    """One file's facts: size, type, path and, for a clip or a recording, its length and whether it has video."""
    out, refused = await run_in_threadpool(hub.call, sys.modules[__name__], "file_info", {"folder": folder, "name": name, "hash": hash})
    if refused:
        raise HTTPException(out["status"], out["error"])
    return {"ok": True, **out}


@router.get("/files/download")
async def file_download(folder: str, name: str, inline: bool = False) -> FileResponse:
    """The file itself. Range requests work, so a video can be played or a download picked up again."""
    path, row = await _call(store().get_file, folder, name)
    return FileResponse(path, media_type=row["type"], filename=row["name"],
                        content_disposition_type="inline" if inline else "attachment",
                        headers={"cache-control": "private, no-store", "x-content-type-options": "nosniff"})


# ── uploads ─────────────────────────────────────────────────────────────────────────────────────────────────────────

@router.get("/uploads")
async def uploads() -> dict:
    """Uploads still arriving, each with how far it got."""
    return {"ok": True, "uploads": await _call(store().list_uploads)}


@router.post("/uploads")
async def upload_start(request: Request) -> dict:
    """Start an upload, or pick up the one under way for the same folder, name and size."""
    b = await _body(request)
    size = b.get("size")
    if isinstance(size, str) and size.isdigit():
        size = int(size)
    return {"ok": True, **await _call(store().start_upload, b.get("folder"), b.get("name"), size, b.get("onExists") or "rename")}


@router.get("/uploads/{uid}")
async def upload_status(uid: str) -> dict:
    """Where an upload stands: the offset the next piece starts at."""
    return {"ok": True, **await _call(store().upload_status, uid)}


@router.put("/uploads/{uid}")
async def upload_piece(uid: str, request: Request, offset: int) -> Any:
    """Add a piece: the bytes are the body, offset is where they start. The last piece finishes the file."""
    declared = request.headers.get("content-length", "")
    length = int(declared) if declared.isdigit() else None
    s = store()
    async with _locks.setdefault(uid, asyncio.Lock()):
        fh, have, room = await _call(s.open_part, uid, offset, length)
        limit = min(room, MAX_CHUNK_BYTES)
        got = 0
        buf = bytearray()
        dropped = False
        try:
            async for chunk in request.stream():
                got += len(chunk)
                if got > limit:
                    break
                buf.extend(chunk)
                if len(buf) >= WRITE_BUFFER_BYTES:
                    await run_in_threadpool(fh.write, bytes(buf))
                    buf.clear()
            if buf and got <= limit:
                await run_in_threadpool(fh.write, bytes(buf))
        except ClientDisconnect:
            # A connection that drops midway keeps what arrived, to the last byte: the next piece starts where it
            # stopped. Nobody is left to answer, so this is not an error in the log.
            if buf and got <= limit:
                await run_in_threadpool(fh.write, bytes(buf))
            dropped = True
        finally:
            await run_in_threadpool(fh.close)
        if dropped:
            return Response(status_code=499)
        if got > limit:
            await _call(s.cut_part, uid, have)
            return JSONResponse({"detail": {"message": f"The piece is too big: at most {limit} bytes fit here.", "offset": have}}, status_code=413)
        if got == room:
            return {"ok": True, **await _call(s.finish_upload, uid)}
        return {"ok": True, **await _call(s.upload_status, uid)}


@router.delete("/uploads/{uid}")
async def upload_cancel(uid: str) -> dict:
    """Cancel an upload and drop what arrived."""
    async with _locks.setdefault(uid, asyncio.Lock()):
        return {"ok": True, **await _call(store().cancel_upload, uid)}


# ── Voice Cut ───────────────────────────────────────────────────────────────────────────────────────────────────────

JOBS_KEPT = 50
PROBS_KEPT = 4
LIVE = ("queued", "scanning", "cutting")
_jobs: "OrderedDict[str, dict[str, Any]]" = OrderedDict()
_cancel: dict[str, threading.Event] = {}
_probs: "OrderedDict[tuple, Any]" = OrderedDict()   # (path, size, mtime, model) -> (probs, duration, has_video)
_vc_guard = threading.Lock()
_vc_work = threading.Semaphore(1)                   # one scan or cut at a time: they are CPU heavy
_vc_setup = threading.Lock()                        # one Get what's missing at a time


def _models_dir() -> Path:
    return data_dir() / "models"


def _tools_dir() -> Path:
    return data_dir() / "tools"


def _work_dir() -> Path:
    return data_dir() / ".voicecut-work"


def _vc_tools() -> dict[str, Any]:
    vc.use_tools_dir(_tools_dir())
    return vc.tools(_models_dir())


def _vc_options(b: dict[str, Any]) -> dict[str, float]:
    """The four numbers of a run. A number that came as text (a query parameter, a command) is read as a number."""
    raw: dict[str, Any] = {}
    for k in vc.DEFAULTS:
        v = b.get(k)
        if isinstance(v, str) and v.strip():
            try:
                v = float(v)
            except ValueError:
                pass
        raw[k] = None if v == "" else v
    try:
        return vc.clean_options(raw)
    except vc.VoiceCutError as e:
        raise HTTPException(400, str(e)) from None


def _clip(b: dict[str, Any]) -> tuple[Path, dict[str, Any]]:
    try:
        return store().get_file(b.get("folder"), b.get("name"))
    except StoreError as e:
        raise _refuse(e) from None


def _probs_key(p: Path) -> tuple:
    st = p.stat()
    m = vc.find_model(_models_dir())
    return (str(p), st.st_size, int(st.st_mtime_ns), str(m[1]) if m else "")


def _cached(p: Path) -> Any:
    with _vc_guard:
        key = _probs_key(p)
        hit = _probs.get(key)
        if hit is not None:
            _probs.move_to_end(key)
        return hit


def _job_view(j: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in j.items() if not k.startswith("_")}


def _new_job(kind: str, folder: str, name: str, opts: dict[str, float]) -> dict[str, Any]:
    jid = uuid.uuid4().hex[:12]
    now = int(time.time())
    j = {"id": jid, "kind": kind, "folder": folder, "name": name, "phase": "queued", "progress": 0.0, "message": "Waiting its turn",
         "options": opts, "started": now, "updated": now}
    with _vc_guard:
        _jobs[jid] = j
        _cancel[jid] = threading.Event()
        while len(_jobs) > JOBS_KEPT:
            old, oj = next(iter(_jobs.items()))
            if oj["phase"] in LIVE:
                break
            _jobs.popitem(last=False)
            _cancel.pop(old, None)
    return j


def _set(j: dict[str, Any], **kw: Any) -> None:
    with _vc_guard:
        j.update(kw)
        j["updated"] = int(time.time())


def _scan_into(j: dict[str, Any], p: Path, span: tuple[float, float]) -> Any:
    """Voice probabilities for p, from what was kept or a fresh listen (progress mapped into span of the job's bar)."""
    hit = _cached(p)
    if hit is not None:
        return hit
    m = vc.find_model(_models_dir())
    if not m:
        raise vc.VoiceCutError("The voice model is not here yet: use Get what's missing first.")
    dur, video = vc.probe(p)
    _set(j, phase="scanning", message="Listening for voice", duration=round(dur, 3), video=video)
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
                pl = vc.plan(probs, dur, j["options"])
                _set(j, phase="done", progress=1.0, message=f"Found {len(pl['segments'])} section(s)", duration=round(dur, 3), video=video, plan=pl)
                return
            probs, dur, video = _scan_into(j, p, (0.0, 0.5))
            pl = vc.plan(probs, dur, j["options"])
            if not pl["segments"]:
                raise vc.VoiceCutError("No voice found: raise the sensitivity and try again.")
            _set(j, phase="cutting", progress=0.5, message=f"Cutting {len(pl['segments'])} section(s)", duration=round(dur, 3), video=video, plan=pl)
            d = p.parent
            out_name = vc.output_name(p.name, video, lambda n: (d / n).exists())
            work = _work_dir()
            work.mkdir(parents=True, exist_ok=True)
            out = vc.cut_and_join(p, pl["segments"], d / out_name, video, work,
                                  progress=lambda f: _set(j, progress=round(0.5 + 0.5 * f, 4)), cancelled=ev.is_set)
            _, row = store().get_file(j["folder"], out.name)
            cx.log(FOLDER, f"voice cut {j['folder']}/{p.name} -> {out.name} ({len(pl['segments'])} sections, {pl['kept']:.0f}s of {pl['duration']:.0f}s)")
            _set(j, phase="done", progress=1.0, message=f"Saved {out.name}", file=row)
    except vc.Cancelled:
        _set(j, phase="cancelled", message="Stopped")
    except (vc.VoiceCutError, StoreError) as e:
        _set(j, phase="error", message=str(e), error=str(e))
    except Exception as e:  # noqa: BLE001 - a job never takes the server down; the message says what broke
        _set(j, phase="error", message=f"{type(e).__name__}: {e}", error=f"{type(e).__name__}: {e}")


def _start(kind: str, b: dict[str, Any]) -> dict[str, Any]:
    p, row = _clip(b)
    opts = _vc_options(b)
    t = _vc_tools()
    if not t["ready"]:
        raise HTTPException(503, f"Voice Cut needs {', '.join(t['need'])}.")
    j = _new_job(kind, row["folder"], row["name"], opts)
    threading.Thread(target=_run_job, args=(j, p), name=f"voicecut-{j['id']}", daemon=True).start()
    return {"ok": True, **_job_view(j)}


def _job(jid: str) -> dict[str, Any]:
    j = _jobs.get(jid)
    if not j:
        raise HTTPException(404, "No such Voice Cut job. Jobs are forgotten when the console restarts.")
    return j


@router.get("/voicecut/status")
async def voicecut_status() -> dict:
    """Whether Voice Cut can run here, what it still needs (ffmpeg, the voice model), its defaults and limits."""
    return {"ok": True, **await run_in_threadpool(_vc_tools)}


def _setup() -> dict[str, Any]:
    with _vc_setup:
        t = _vc_tools()
        got = []
        try:
            if not t["model"]:
                vc.fetch_model(_models_dir())
                got.append("the voice model")
            if not t["ffmpeg"]:
                vc.fetch_ffmpeg(_tools_dir())
                got.append("ffmpeg")
        except (vc.VoiceCutError, OSError, subprocess.SubprocessError) as e:
            raise HTTPException(502, f"Could not get what Voice Cut needs: {e}") from None
        if got:
            with _vc_guard:
                _probs.clear()
            cx.log(FOLDER, f"voice cut: got {' and '.join(got)}")
        return {"ok": True, "got": got, **_vc_tools()}


@router.post("/voicecut/setup")
async def voicecut_setup() -> dict:
    """Get what Voice Cut is missing (the voice model, ffmpeg) into the plugin's data folder."""
    return await run_in_threadpool(_setup)


@router.post("/voicecut/scan")
async def voicecut_scan(request: Request) -> dict:
    """Start listening to a clip for voice (a job). What it hears is kept, so the plan answers at once afterwards."""
    b = await _body(request)
    return await run_in_threadpool(_start, "scan", b)


@router.post("/voicecut/plan")
async def voicecut_plan(request: Request) -> dict:
    """The sections Voice Cut would keep with these numbers. The clip must have been listened to (scan) first."""
    b = await _body(request)

    def work() -> dict[str, Any]:
        p, _ = _clip(b)
        opts = _vc_options(b)
        hit = _cached(p)
        if hit is None:
            raise HTTPException(409, "Listen to the clip first (voicecut/scan).")
        probs, dur, video = hit
        return {"ok": True, **vc.plan(probs, dur, opts), "video": video}
    return await run_in_threadpool(work)


@router.post("/voicecut/cut")
async def voicecut_cut(request: Request) -> dict:
    """Cut the clip down to its voice sections and save the joined file next to it (a job)."""
    b = await _body(request)
    return await run_in_threadpool(_start, "cut", b)


@router.get("/voicecut/jobs")
async def voicecut_jobs() -> dict:
    """Every Voice Cut job since the console started, newest first."""
    with _vc_guard:
        return {"ok": True, "jobs": [_job_view(j) for j in reversed(_jobs.values())]}


@router.get("/voicecut/jobs/{jid}")
async def voicecut_job(jid: str) -> dict:
    """One Voice Cut job: phase, progress, the plan, and the saved file when it is done."""
    with _vc_guard:
        return {"ok": True, **_job_view(_job(jid))}


@router.delete("/voicecut/jobs/{jid}")
async def voicecut_stop(jid: str) -> dict:
    """Stop a Voice Cut job. It stops at the next stretch of listening or the next section."""
    with _vc_guard:
        j = _job(jid)
        ev = _cancel.get(jid)
    if ev:
        ev.set()
    return {"ok": True, "id": jid, "phase": j["phase"], "stopping": j["phase"] in LIVE}


# ── tools ───────────────────────────────────────────────────────────────────────────────────────────────────────────
# The registry other plugins add their tools to (capability axf.media-tools@1), and Media Drop's own first tool.

TOOLS = media_tools.Registry(enabled=lambda folder: folder == FOLDER or cx.plugin_enabled(folder))
tools_api = media_tools.Api(sys.modules[__name__], TOOLS)
TOOLS.register(media_tools.voice_cut_tool(sys.modules[__name__]), FOLDER)
plugin_services.provide(media_tools.CAPABILITY, TOOLS, FOLDER)
media_tools.mount(router, sys.modules[__name__], tools_api)


# ── the axHub service ───────────────────────────────────────────────────────────────────────────────────────────────

hub.mount(router, sys.modules[__name__])
