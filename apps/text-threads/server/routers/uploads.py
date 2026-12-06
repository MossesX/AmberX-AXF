"""Chunked, resumable upload of a backup file, admin only.

    POST   /api/uploads                  {filename, size, fingerprint} -> {id, chunkBytes, received, size, totalChunks}
    PUT    /api/uploads/{id}/chunks/{n}  raw chunk body -> {n, received}
    GET    /api/uploads/{id}             -> {id, chunkBytes, received, size, totalChunks}
    POST   /api/uploads/{id}/complete    -> {importId}
    DELETE /api/uploads/{id}             -> {deleted}

The client cuts the file into ``chunkBytes`` pieces and sends any it is
missing, in any order, as often as it likes: a chunk is stored only once its
size is exactly right, and sending it again replaces it. After a dropped
connection the client posts the same fingerprint again and gets the same id
with the chunks already received. ``complete`` joins the chunks into one file
in the private data folder (streamed, never held in memory), records the
import and starts it in the background.

Disk work is in server/upload_store.py.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, Request
from fastapi.concurrency import run_in_threadpool

from ..upload_store import Upload, UploadError, UploadStore

log = logging.getLogger("text-threads.uploads")

DEFAULT_CHUNK_BYTES = 5 * 1024 * 1024


def _store_for(config: Any) -> UploadStore:
    uploads_dir = getattr(config, "uploads_dir", None)
    root = Path(uploads_dir) if uploads_dir else Path(config.data_dir) / "uploads"
    return UploadStore(root, int(getattr(config, "chunk_bytes", 0) or DEFAULT_CHUNK_BYTES))


def _describe(store: UploadStore, upload: Upload) -> dict[str, Any]:
    return {
        "id": upload.id,
        "chunkBytes": upload.chunk_bytes,
        "received": store.received(upload),
        "size": upload.size,
        "totalChunks": upload.total_chunks,
    }


def _http(exc: UploadError) -> HTTPException:
    return HTTPException(status_code=exc.status, detail=exc.detail)


def build_router(ctx: Any) -> APIRouter:
    uploads = _store_for(ctx.config)
    router = APIRouter(prefix="/api/uploads", tags=["uploads"], dependencies=[Depends(ctx.require_admin)])

    @router.post("")
    def create_upload(
        filename: str = Body(..., embed=True, min_length=1, max_length=1024),
        size: int = Body(..., embed=True),
        fingerprint: str = Body(..., embed=True, min_length=1, max_length=1024),
    ) -> dict[str, Any]:
        try:
            upload = uploads.create(filename, size, fingerprint)
        except UploadError as exc:
            raise _http(exc) from None
        return _describe(uploads, upload)

    @router.get("/{upload_id}")
    def get_upload(upload_id: str) -> dict[str, Any]:
        try:
            upload = uploads.get(upload_id)
        except UploadError as exc:
            raise _http(exc) from None
        return _describe(uploads, upload)

    @router.put("/{upload_id}/chunks/{n}")
    async def put_chunk(upload_id: str, n: int, request: Request) -> dict[str, Any]:
        try:
            writer = await run_in_threadpool(uploads.begin_chunk, upload_id, n)
        except UploadError as exc:
            raise _http(exc) from None
        declared = request.headers.get("content-length")
        if declared is not None and declared.isdigit() and int(declared) > writer.expected:
            writer.close()
            raise HTTPException(status_code=413, detail=f"chunk is larger than the {writer.expected} bytes expected")
        try:
            async for piece in request.stream():
                await run_in_threadpool(writer.write, piece)
            await run_in_threadpool(writer.commit)
        except UploadError as exc:
            raise _http(exc) from None
        finally:
            await run_in_threadpool(writer.close)
        try:
            upload = uploads.get(upload_id)
        except UploadError as exc:
            raise _http(exc) from None
        return {"n": n, "received": uploads.received(upload)}

    @router.post("/{upload_id}/complete")
    def complete_upload(upload_id: str) -> dict[str, Any]:
        try:
            claim = uploads.claim(upload_id)
        except UploadError as exc:
            raise _http(exc) from None
        upload = claim.upload
        try:
            size = claim.assemble()
            import_id = ctx.store.create_import(upload.name, size)
        except UploadError as exc:
            claim.release()
            raise _http(exc) from None
        except Exception:
            claim.release()
            log.exception("upload %s: assembling or recording the import failed", upload.id)
            raise HTTPException(status_code=500, detail="could not assemble the uploaded file") from None
        path = claim.finish(import_id)

        from ..importer import start_import_background

        try:
            start_import_background(str(path), import_id, ctx.store, ctx.config)
        except Exception as exc:
            log.exception("import %s: could not start", import_id)
            update = getattr(ctx.store, "update_import", None)
            if callable(update):
                try:
                    update(import_id, status="failed", error=f"could not start the import: {exc}")
                except Exception:
                    log.exception("import %s: could not record the failure", import_id)
            raise HTTPException(status_code=500, detail="the file was saved but the import could not start") from None
        return {"importId": import_id}

    @router.delete("/{upload_id}")
    def delete_upload(upload_id: str) -> dict[str, Any]:
        if not uploads.delete(upload_id):
            raise HTTPException(status_code=404, detail="upload not found")
        return {"deleted": True}

    return router
