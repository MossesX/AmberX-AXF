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

An upload, any type and any size: POST uploads with the folder, the name and the size in bytes; then PUT the file in
pieces (chunkSize from the answer, in order, each with the offset it starts at). The answer to each piece is the new
offset; the piece that completes the file answers done with the file. After a dropped connection, GET uploads/{uid}
(or POST uploads again with the same folder, name and size) says where it stands, and the upload goes on from there.
A piece sent at the wrong offset is refused with the right one (409), so nothing is ever written twice.

Files are plain files on disk (server/store.py), in the plugin's data folder, where Claude reads them by path:
  AXF_MEDIA_DROP_DIR        the data folder (default <repo>/.axf-console/plugins/media-drop)
  AXF_MEDIA_DROP_HOST_DIR   the same folder as seen outside the console's container; paths in answers use it
"""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from starlette.concurrency import run_in_threadpool

import console_context as cx

from .store import MAX_CHUNK_BYTES, Store, StoreError

router = APIRouter()
FOLDER = "media-drop"

_MANIFEST = Path(__file__).resolve().parent.parent / "plugin.json"

# The parts of Media Drop and whether each is built yet; a part turns true in the step that builds it.
PARTS: dict[str, bool] = {"uploads": True, "voiceCut": False, "hubService": False}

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
        finally:
            # A connection that drops midway keeps what arrived: the next piece starts where it stopped.
            await run_in_threadpool(fh.close)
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
