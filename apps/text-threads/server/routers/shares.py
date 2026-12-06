"""Admin share-link API: create, list and revoke the public link to one thread.

    POST   /api/threads/{id}/shares  {expiresAt?, passcode?}
                                     201 {id, threadId, token, url, expiresAt, hasPasscode}
    GET    /api/shares               [share]
    DELETE /api/shares/{id}          {ok, id}

    share = {id, threadId, threadName, expiresAt, revokedAt, createdAt, hasPasscode, state: live|expired|revoked}

The token is returned once, by POST, and never again: the store keeps only its sha256 (server.sharing.token_hash).
A thread has at most one live link: POST revokes the thread's live share before it makes the new one. DELETE takes
effect at once, the public share routes check the store on every request. `expiresAt` is ISO-8601 or UTC ms; it is
returned as ISO-8601 UTC. Every route needs an admin (ctx.require_admin).
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import APIRouter, Body, Depends, HTTPException

MAX_PASSCODE = 200


def _int_id(value: Any, what: str) -> int:
    try:
        n = int(str(value))
    except (TypeError, ValueError):
        raise HTTPException(status_code=404, detail=f"{what} not found") from None
    if n <= 0:
        raise HTTPException(status_code=404, detail=f"{what} not found")
    return n


def _iso(value: Any, sharing: Any) -> Optional[str]:
    if value is None or value == "":
        return None
    try:
        return sharing.to_datetime(value).isoformat()
    except (ValueError, OverflowError, OSError):
        return str(value)


def _thread_name(t: dict) -> str:
    return t.get("display_name") or t.get("custom_name") or t.get("name") or ""


def build_router(ctx: Any) -> APIRouter:
    from .. import sharing

    r = APIRouter(dependencies=[Depends(ctx.require_admin)])

    def public_url() -> str:
        return (getattr(ctx.config, "public_url", "") or "").rstrip("/")

    @r.post("/api/threads/{thread_id}/shares", status_code=201)
    def create_share(thread_id: str, body: Optional[dict] = Body(default=None)) -> dict:
        tid = _int_id(thread_id, "thread")
        body = body if isinstance(body, dict) else {}
        if ctx.store.get_thread(tid) is None:
            raise HTTPException(status_code=404, detail="thread not found")

        now = datetime.now(timezone.utc)
        expires_at = None
        raw_expiry = body.get("expiresAt")
        if raw_expiry not in (None, ""):
            try:
                expires_at = sharing.to_datetime(raw_expiry)
            except (ValueError, OverflowError, OSError):
                raise HTTPException(status_code=400, detail="expiresAt must be an ISO date or UTC milliseconds") from None
            if expires_at <= now:
                raise HTTPException(status_code=400, detail="expiresAt is in the past")

        passcode = body.get("passcode")
        if passcode is not None and not isinstance(passcode, str):
            raise HTTPException(status_code=400, detail="passcode must be text")
        passcode = passcode or None
        if passcode is not None and len(passcode) > MAX_PASSCODE:
            raise HTTPException(status_code=400, detail=f"passcode is longer than {MAX_PASSCODE} characters")

        for old in ctx.store.list_shares(thread_id=tid) or []:
            if sharing.is_live(old, now):
                ctx.store.revoke_share(old["id"])

        token = sharing.new_token()
        passcode_hash = sharing.hash_passcode(passcode) if passcode else None
        share_id = ctx.store.create_share(tid, sharing.token_hash(token), passcode_hash, expires_at)
        return {
            "id": share_id,
            "threadId": tid,
            "token": token,
            "url": f"{public_url()}/s/{token}",
            "expiresAt": expires_at.isoformat() if expires_at else None,
            "hasPasscode": passcode_hash is not None,
        }

    @r.get("/api/shares")
    def list_shares() -> list:
        now = datetime.now(timezone.utc)
        names = {t.get("id"): _thread_name(t) for t in (ctx.store.list_threads() or [])}
        out = []
        for s in ctx.store.list_shares() or []:
            out.append({
                "id": s.get("id"),
                "threadId": s.get("thread_id"),
                "threadName": names.get(s.get("thread_id"), ""),
                "expiresAt": _iso(s.get("expires_at"), sharing),
                "revokedAt": _iso(s.get("revoked_at"), sharing),
                "createdAt": _iso(s.get("created_at"), sharing),
                "hasPasscode": bool(s.get("has_passcode")),
                "state": sharing.state(s, now),
            })
        return out

    @r.delete("/api/shares/{share_id}")
    def revoke_share(share_id: str) -> dict:
        sid = _int_id(share_id, "share")
        if not ctx.store.revoke_share(sid):
            raise HTTPException(status_code=404, detail="share not found")
        return {"ok": True, "id": sid}

    return r
