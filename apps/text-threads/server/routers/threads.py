"""Admin thread API: list, open, rename, delete threads, page and search their messages, serve their media.

    GET    /api/threads                              [thread]
    GET    /api/threads/{id}                         thread
    PATCH  /api/threads/{id}            {name}       thread (an empty name clears the custom name)
    DELETE /api/threads/{id}                         {ok, id, files: {removed, missing, refused}}
    GET    /api/threads/{id}/messages?before=&after=&around=&limit=
                                                     {messages: [message], hasMoreBefore, hasMoreAfter}
    GET    /api/threads/{id}/search?q=&limit=        {messages: [message]}
    GET    /api/threads/{id}/media/{attachmentId}    the file, 200 / 206 / 416 (Range)

    thread  = {id, name, numbers, isGroup, messageCount, firstAt, lastAt, mediaBytes,
               share: {id, expiresAt, hasPasscode} | null}
    message = {id, kind, direction, senderNumber, senderName, body, sentAt (ms UTC),
               attachments: [{id, contentType, filename, size}]}

`before` / `after` are message ids, `around` is a UTC ms timestamp. Every route needs an admin (ctx.require_admin).
The store (ctx.store) speaks snake_case; this module is the one place that turns it into the API's camelCase.
server.media is imported inside the routes that need it, so this module loads on its own.
"""
from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request
from fastapi.responses import Response

DEFAULT_PAGE = 100
DEFAULT_SEARCH = 50
MAX_NAME = 200


def _int_id(value: Any, what: str = "thread") -> int:
    """Ids are bigserial: anything that is not a positive integer is simply not found."""
    try:
        n = int(str(value))
    except (TypeError, ValueError):
        raise HTTPException(status_code=404, detail=f"{what} not found") from None
    if n <= 0:
        raise HTTPException(status_code=404, detail=f"{what} not found")
    return n


def _ms(value: Any) -> Optional[int]:
    return None if value is None else int(value)


def share_out(share: Optional[dict]) -> Optional[dict]:
    if not share:
        return None
    return {
        "id": share.get("id"),
        "expiresAt": share.get("expires_at"),
        "hasPasscode": bool(share.get("has_passcode")),
    }


def thread_out(t: dict) -> dict:
    name = t.get("display_name") or t.get("custom_name") or t.get("name") or ""
    return {
        "id": t.get("id"),
        "name": name,
        "numbers": list(t.get("numbers") or []),
        "isGroup": bool(t.get("is_group")),
        "messageCount": int(t.get("message_count") or 0),
        "firstAt": _ms(t.get("first_at")),
        "lastAt": _ms(t.get("last_at")),
        "mediaBytes": int(t.get("media_bytes") or 0),
        "share": share_out(t.get("share")),
    }


def attachment_out(a: dict) -> dict:
    return {
        "id": a.get("id"),
        "contentType": a.get("content_type"),
        "filename": a.get("filename"),
        "size": int(a.get("size_bytes") or 0),
    }


def message_out(m: dict) -> dict:
    return {
        "id": m.get("id"),
        "kind": m.get("kind"),
        "direction": m.get("direction"),
        "senderNumber": m.get("sender_number"),
        "senderName": m.get("sender_name"),
        "body": m.get("body"),
        "sentAt": _ms(m.get("sent_at")),
        "attachments": [attachment_out(a) for a in (m.get("attachments") or [])],
    }


def build_router(ctx: Any) -> APIRouter:
    r = APIRouter(prefix="/api/threads", tags=["threads"], dependencies=[Depends(ctx.require_admin)])

    def thread_or_404(id: Any) -> dict:
        t = ctx.store.get_thread(_int_id(id))
        if t is None:
            raise HTTPException(status_code=404, detail="thread not found")
        return t

    @r.get("")
    def list_threads() -> list[dict]:
        return [thread_out(t) for t in ctx.store.list_threads()]

    @r.get("/{id}")
    def get_thread(id: str) -> dict:
        return thread_out(thread_or_404(id))

    @r.patch("/{id}")
    def rename_thread(id: str, payload: dict = Body(...)) -> dict:
        name = payload.get("name") if isinstance(payload, dict) else None
        if name is not None and not isinstance(name, str):
            raise HTTPException(status_code=422, detail="name must be text")
        name = (name or "").strip()
        if len(name) > MAX_NAME:
            raise HTTPException(status_code=422, detail=f"name is longer than {MAX_NAME} characters")
        t = ctx.store.rename_thread(_int_id(id), name)
        if t is None:
            raise HTTPException(status_code=404, detail="thread not found")
        return thread_out(t)

    @r.delete("/{id}")
    def delete_thread(id: str) -> dict:
        tid = thread_or_404(id)["id"]
        paths = ctx.store.delete_thread(tid) or []
        files = {"removed": 0, "missing": 0, "refused": 0}
        if paths:
            from ..media import remove_files

            files = remove_files(ctx.config.data_dir, paths)
        return {"ok": True, "id": tid, "files": files}

    @r.get("/{id}/messages")
    def list_messages(
        id: str,
        before: Optional[int] = Query(None),
        after: Optional[int] = Query(None),
        around: Optional[int] = Query(None),
        limit: int = Query(DEFAULT_PAGE, ge=1, le=500),
    ) -> dict:
        if sum(v is not None for v in (before, after, around)) > 1:
            raise HTTPException(status_code=422, detail="use only one of before, after, around")
        tid = thread_or_404(id)["id"]
        page = ctx.store.list_messages(tid, before=before, after=after, around=around, limit=limit) or {}
        return {
            "messages": [message_out(m) for m in page.get("messages") or []],
            "hasMoreBefore": bool(page.get("has_more_before")),
            "hasMoreAfter": bool(page.get("has_more_after")),
        }

    @r.get("/{id}/search")
    def search_messages(
        id: str,
        q: str = Query("", max_length=200),
        limit: int = Query(DEFAULT_SEARCH, ge=1, le=500),
    ) -> dict:
        tid = thread_or_404(id)["id"]
        if not q.strip():
            return {"messages": []}
        rows = ctx.store.search_messages(tid, q.strip(), limit=limit) or []
        return {"messages": [message_out(m) for m in rows]}

    @r.get("/{id}/media/{attachment_id}")
    def media(id: str, attachment_id: str, request: Request) -> Response:
        tid = _int_id(id)
        a = ctx.store.get_attachment(_int_id(attachment_id, "attachment"))
        # An attachment of another thread is reported exactly like a missing one.
        if a is None or str(a.get("thread_id")) != str(tid) or not a.get("path"):
            raise HTTPException(status_code=404, detail="attachment not found")
        from ..media import MediaPathError, open_range

        try:
            served = open_range(ctx.config.data_dir, a["path"], request.headers.get("range"))
        except (MediaPathError, FileNotFoundError):
            raise HTTPException(status_code=404, detail="attachment not found") from None
        return served.response()

    return r
