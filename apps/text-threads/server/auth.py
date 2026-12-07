"""Who may use the admin API: a hub admin signed in through axHub's wall.

Traefik asks axHub (forwardAuth) before every request to the admin pages and API; for a signed-in browser axHub adds
X-Auth-User, X-Auth-Role, X-Auth-Perms, X-Auth-Via: session and X-Auth-Sig. The headers count only with axHub's
signature (framework/python/axf_server/wall.py, the same check the console uses), because another container on the
Docker network could reach this app without the proxy. Env, read on every request:

    TT_TRUST_WALL=1 + TT_WALL_SECRET   the wall is on; the secret is the hub's AXHUB_WALL_SECRET (32+ characters)
    TT_ADMIN_TOKEN                     optional: `Authorization: Bearer <token>` for server-to-server callers
    TT_DEV_ADMIN=1                     local runs only: everyone is admin
    TT_WALL_HUB                        optional: the hub's base URL; the web app offers its sign-in page when the
                                       wall let a browser through that is not an admin here

`session_of` says who a browser is in words the web app can show (server/routers/session.py serves it).

Share links never come through here: their routes are public and check the share token.
"""
from __future__ import annotations

import hmac
import os
import sys
from pathlib import Path
from typing import Any

from fastapi import HTTPException, Request

ENV_PREFIX = "TT_"
MIN_TOKEN = 24
DEV_ADMIN = {"name": "dev", "role": "admin", "via": "dev"}
TOKEN_ADMIN = {"name": "token", "role": "admin", "via": "token"}


def _wall() -> Any | None:
    """The framework's wall bound to TT_*, or None when framework/python can't be found (then only token/dev work)."""
    try:
        from axf_server.wall import Wall
    except ImportError:
        here = Path(__file__).resolve()
        roots = [Path(os.environ["AXF_ROOT"])] if os.environ.get("AXF_ROOT") else []
        roots += list(here.parents)  # the repo root in a checkout, wherever the image keeps framework/python
        for root in roots:
            d = root / "framework" / "python"
            if (d / "axf_server" / "wall.py").is_file():
                if str(d) not in sys.path:
                    sys.path.insert(0, str(d))
                break
        try:
            from axf_server.wall import Wall
        except ImportError:
            return None
    return Wall(ENV_PREFIX)


def _token_ok(request: Request) -> bool:
    want = (os.environ.get("TT_ADMIN_TOKEN") or "").strip()
    auth = request.headers.get("authorization") or ""
    if len(want) < MIN_TOKEN or not auth.lower().startswith("bearer "):
        return False
    return hmac.compare_digest(auth[7:].strip().encode(), want.encode())


def admin_of(request: Request) -> dict[str, Any] | None:
    """The admin making this request, or None."""
    if (os.environ.get("TT_DEV_ADMIN") or "").strip() == "1":
        return DEV_ADMIN
    if _token_ok(request):
        return TOKEN_ADMIN
    wall = _wall()
    if wall is None:
        return None
    caller = wall.admin(request)  # signed headers, role admin, writes only from this site's own Origin
    return caller.public() if caller else None


def require_admin(request: Request) -> dict[str, Any]:
    """FastAPI dependency: 401 without a signed-in person, 403 for a signed-in non-admin or a cross-site write."""
    who = admin_of(request)
    if who is None:
        wall = _wall()
        signed_in = wall is not None and wall.caller(request.headers) is not None
        if signed_in:
            raise HTTPException(status_code=403, detail="admins only")
        raise HTTPException(status_code=401, detail="sign in at axHub first")
    request.state.tt_admin = who
    return who


def hub_login_url() -> str:
    """The hub's sign-in page (TT_WALL_HUB + /auth/login), or "" when the hub is not configured or not http(s)."""
    hub = (os.environ.get("TT_WALL_HUB") or "").strip().rstrip("/")
    return f"{hub}/auth/login" if hub.startswith(("https://", "http://")) else ""


def session_of(request: Request) -> dict[str, Any]:
    """What the web app shows about the browser's sign-in. Never raises and never says more than this:

        state "admin"       a hub admin: the admin API answers
        state "not-admin"   signed in at the hub as a person who is not an admin
        state "unverified"  the wall says "signed in" but its signature does not check out here (the wall secret of
                            this app is not the hub's, or the wall is switched off in the app): signing in again
                            does not help, the installer has to be run
        state "signed-out"  nobody is signed in
    """
    out: dict[str, Any] = {"state": "signed-out", "admin": False, "name": "", "hubLogin": hub_login_url()}
    who = admin_of(request)
    if who is not None:
        return {**out, "state": "admin", "admin": True, "name": str(who.get("name") or "")}
    wall = _wall()
    caller = wall.caller(request.headers) if wall is not None else None
    if caller is not None:
        return {**out, "state": "not-admin", "name": caller.name}
    if (request.headers.get("x-auth-via") or "") == "session":
        return {**out, "state": "unverified"}
    return out
