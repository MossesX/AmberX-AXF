"""Who the browser is, and the way back in after signing in.

    GET /api/session                 {state, admin, name, hubLogin}   always 200 from the app (see auth.session_of)
    GET /api/session/signin?next=    303 to `next` (a path on this site; anything else becomes /)

Both sit behind axHub's wall like every admin route, and that is what makes sign-in work: a signed-out browser that
*navigates* to /api/session/signin is sent to the hub's sign-in by the wall, comes back here signed in, and is passed
on to the page it asked for. A signed-out `fetch` of /api/session gets the wall's 401 instead, which is how the web
app knows to start that navigation. Neither route needs an admin: a person the wall let through who is not an admin
here must still be told why (state "not-admin" or "unverified"), so the page never ends in "signed out" with no way on.
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Query, Request
from fastapi.responses import RedirectResponse

HOME = "/"
MAX_NEXT = 2000


def safe_next(value: str | None) -> str:
    """`value` when it is a path on this site, else "/". Refused: another site (`//host`, `https://…`), a backslash
    (browsers read `/\\host` as `//host`), control characters, and the sign-in route itself (it would loop)."""
    v = value or ""
    if not v.startswith("/") or v.startswith("//") or len(v) > MAX_NEXT:
        return HOME
    if "\\" in v or any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in v):
        return HOME
    if v.split("?", 1)[0].split("#", 1)[0].rstrip("/") == "/api/session/signin":
        return HOME
    return v


def build_router(ctx: Any) -> APIRouter:
    from ..auth import session_of

    r = APIRouter(prefix="/api/session")

    @r.get("")
    def session(request: Request) -> dict[str, Any]:
        return session_of(request)

    @r.get("/signin", include_in_schema=False)
    def signin(next: str | None = Query(default=None)) -> RedirectResponse:  # noqa: A002 (the query is named `next`)
        return RedirectResponse(safe_next(next), status_code=303, headers={"cache-control": "no-store"})

    return r
