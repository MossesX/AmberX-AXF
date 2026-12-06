"""Admin API for imports: what each uploaded backup brought in.

    GET /api/imports         every import, newest first (store order)
    GET /api/imports/{id}    one import plus its report: per-thread counts, totals and the shortfall

Rows are camelCase. `missing` is what the backup's own count="" claims minus what was read (SMS + MMS/RCS),
so a short import shows at a glance; it is null when the file carried no count. Admin only.
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException

IMPORT_FIELDS = (
    ("id", "id"),
    ("filename", "filename"),
    ("size_bytes", "sizeBytes"),
    ("status", "status"),
    ("claimed_count", "claimedCount"),
    ("sms_count", "smsCount"),
    ("mms_count", "mmsCount"),
    ("attachment_count", "attachmentCount"),
    ("new_messages", "newMessages"),
    ("error", "error"),
    ("created_at", "createdAt"),
    ("finished_at", "finishedAt"),
)


def _int(value: Any) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _missing(claimed: Any, sms: int, mms: int) -> int | None:
    if claimed is None:
        return None
    return _int(claimed) - (sms + mms)


def import_row(row: dict[str, Any]) -> dict[str, Any]:
    """The list row: the import's columns in camelCase."""
    return {camel: row.get(snake) for snake, camel in IMPORT_FIELDS}


def thread_row(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "threadId": row.get("thread_id"),
        "name": row.get("name") or "",
        "numbers": list(row.get("numbers") or []),
        "isGroup": bool(row.get("is_group")),
        "sms": _int(row.get("sms")),
        "mms": _int(row.get("mms")),
        "attachments": _int(row.get("attachments")),
        "newMessages": _int(row.get("new_messages")),
    }


def import_report(row: dict[str, Any]) -> dict[str, Any]:
    """The import row plus threads, totals and missing."""
    out = import_row(row)
    threads = [thread_row(t) for t in row.get("threads") or []]
    sms, mms = _int(row.get("sms_count")), _int(row.get("mms_count"))
    missing = _missing(row.get("claimed_count"), sms, mms)
    out["threads"] = threads
    out["totals"] = {
        "threads": len(threads),
        "sms": sms,
        "mms": mms,
        "messages": sms + mms,
        "attachments": _int(row.get("attachment_count")),
        "newMessages": _int(row.get("new_messages")),
        "claimed": row.get("claimed_count"),
        "missing": missing,
    }
    out["missing"] = missing
    return out


def build_router(ctx: Any) -> APIRouter:
    r = APIRouter(prefix="/api/imports", tags=["imports"], dependencies=[Depends(ctx.require_admin)])

    @r.get("")
    def list_imports() -> list[dict[str, Any]]:
        return [import_row(row) for row in ctx.store.list_imports() or []]

    @r.get("/{import_id}")
    def get_import(import_id: str) -> dict[str, Any]:
        try:
            key = int(import_id)
        except ValueError:
            raise HTTPException(status_code=404, detail="no such import") from None
        row = ctx.store.get_import(key)
        if row is None:
            raise HTTPException(status_code=404, detail="no such import")
        return import_report(row)

    return r
