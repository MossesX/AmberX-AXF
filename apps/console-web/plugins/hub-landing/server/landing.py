"""James's landing page: the page james.amberxai.com opens on, which he edits himself from the page. Mounted with the
plugin at /api/plugins/hub-landing/landing/.

  GET    landing              the page as saved (missing keys = the defaults), the defaults, and the choices
  PUT    landing              change part of it (only the keys sent; everything else stays)
  POST   landing/reset        back to the defaults
  GET    landing/picture      the logo, the picture or the wallpaper (which = logo | picture | wallpaper), from Files
  GET    landing/files        James's files and the storage line (sort, limit), for the page and its pickers
  GET    landing/access       who keeps access to the hub (no lockout) and, for a hub admin, its accounts
  POST   landing/access/reset-password   a hub admin (Brett) sets James a temporary password (server/password_reset.py)
  *      james/…              Brett's console reaching James's hub: his files, galleries, page and storage cap
                              (server/hub_files.py, james_router)

  POST   landing/admin/view-as   Brett's admin login opens James's app as James sees it, read-only (server/
                              admin_auth.py: while it is on, every change on these routes is refused; view-as/stop ends it)

  GET    landing/two-step     James's two-step sign-in and the login slow-down (server/login_guard.py; start, turn-on,
                              verify, turn-off), and admin/login behind the same slow-down-then-pause throttle

No lockout (Brett, Dec 20 2026): the page never holds or changes access. Brett keeps his admin login, axHub and the
console keep theirs, and James's first sign-in only asks him to pick his own password; if he forgets it, Brett resets it.
Login protection (Dec 20 2026, no access code): wrong passwords and codes slow down, then pause that address (never an
account), and James can turn on a two-step code for his own sign-in; Brett's admin login never needs it.

The page (mcp-landing@1):
  title, text               the heading and the words under it
  accent                    the colour of the heading and the links: a theme colour by name (accent | info |
                            success | warning | danger), never a colour value, so it follows every theme, light and dark
  background                the page's backdrop: plain | surface | tint (theme surfaces again)
  logo, picture             a file name from the Files page ("" = none); only image files
  links                     [{ id, label, icon, to, show }]; to = "view:<id>" (a console screen) or an https:// address
  sections                  which parts show: welcome, picture, links, files, storage
  openOn                    { hosts: [...], everywhere }: the host names the console opens on this page at start
  home                      what the page shows: landing (the page above) | desktop (the launcher below) | shell
                            (one screen with a nav menu that opens Files, Photos, Videos, ChatGPT setup and Settings
                            in its main area; the pages are fixed, so it has nothing else to save)
  desktop                   the desktop-style launcher: { wallpaper: { kind: theme | picture, tone, picture },
                            icons: [{ id, label, icon, color, to, pinned }] }; icons in the order he dragged them,
                            to = "view:<id>", "action:<command>" or an https:// address, color a theme colour by name,
                            pinned icons sit in the dock at the bottom

It is one small document read and written through the data layer (data-store@1) of the console it runs in, so on
James's hub his edits are his alone: nothing here reads or writes Brett's hub.
"""
from __future__ import annotations

import copy
import re
import time
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse

import data_store

from .admin_auth import audit
from .admin_auth import router as _admin_router
from .hub_files import F, james_router
from .login_guard import gate as login_gate
from .login_guard import router as _guard_router
from .password_reset import ACCESS
from .password_reset import router as _access_router

FOLDER = "hub-landing"
# Where James's hub kept its data before it was split into plugins (Dec 2026): read once, then moved here.
MOVED_FROM = "mcp-client"  # axf-not-plugin:mcp-client (an old data folder name, not a plugin reference)

# Every change made while signed in as admin is written to the admin access log (admin_auth.audit); with James's
# two-step sign-in on, the page's routes wait for his code (login_guard.gate).
router = APIRouter(dependencies=[Depends(audit), Depends(login_gate)])
router.include_router(_access_router)
router.include_router(james_router)
# Before the admin router: its admin/login answers here first, behind the slow-down-then-pause throttle.
router.include_router(_guard_router)
router.include_router(_admin_router)

# Said on the page's access policy, so the admin login is never a hidden one.
ADMIN = {"login": "admin", "firstPassword": "admin, changed on the first sign-in", "log": "every admin sign-in and action, seen only by the admin login"}

DOC = "landing.json"
SCHEMA = "mcp-landing@1"
ACCENTS = ("accent", "info", "success", "warning", "danger")
BACKGROUNDS = ("plain", "surface", "tint")
SECTIONS = ("welcome", "picture", "links", "files", "storage")
ICONS = ("external", "folder", "upload", "sparkles", "home", "star", "cloud", "file", "rocket", "bell",
         "grid", "play", "settings", "monitor", "user", "chart", "mic", "box", "layers", "zap")
HOMES = ("landing", "desktop", "shell")
WALLPAPERS = ("theme", "picture")
MAX_ICONS = 24
MAX_TITLE = 120
MAX_TEXT = 2000
MAX_LINKS = 12
MAX_LABEL = 60
MAX_HOSTS = 8
IMAGE = re.compile(r"\.(png|jpe?g|gif|webp|svg|avif)$", re.I)
HOST = re.compile(r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$")
LINK_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")
VIEW_ID = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
ACTION = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}(:[a-z0-9._-]{1,63})?$")

# The page as it starts (page content, not settings: the only setting, openOn, is part of the page document).
DEFAULT_PAGE: dict[str, Any] = {
    "title": "James's hub",
    "text": "Your files and your ChatGPT connection, in one place.",
    "accent": "accent",
    "background": "plain",
    "logo": "",
    "picture": "",
    "links": [
        {"id": "files", "label": "My files", "icon": "folder", "to": "view:mcp-files", "show": True},
        {"id": "chatgpt", "label": "Set up ChatGPT", "icon": "sparkles", "to": "view:mcp-chatgpt", "show": True},
    ],
    "sections": {"welcome": True, "picture": True, "links": True, "files": True, "storage": True},
    "openOn": {"hosts": ["james.amberxai.com"], "everywhere": False},
    "home": "landing",
    "desktop": {
        "wallpaper": {"kind": "theme", "tone": "accent", "picture": ""},
        "icons": [
            {"id": "files", "label": "Files", "icon": "folder", "color": "accent", "to": "view:mcp-files", "pinned": True},
            {"id": "photos", "label": "Photos", "icon": "grid", "color": "info", "to": "action:mcpgallery.photos", "pinned": False},
            {"id": "videos", "label": "Videos", "icon": "play", "color": "danger", "to": "action:mcpgallery.videos", "pinned": False},
            {"id": "chatgpt", "label": "ChatGPT setup", "icon": "sparkles", "color": "success", "to": "view:mcp-chatgpt", "pinned": False},
            {"id": "settings", "label": "Settings", "icon": "settings", "color": "warning", "to": "action:settings.open:hub-landing", "pinned": True},
        ],
    },
}


class LandingError(Exception):
    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


def _text(v: Any, key: str, most: int, empty_ok: bool = True) -> str:
    if not isinstance(v, str):
        raise LandingError(f"{key} is text.")
    s = v.strip()
    if not s and not empty_ok:
        raise LandingError(f"{key} can't be empty.")
    if len(s) > most:
        raise LandingError(f"{key} is too long (at most {most} characters).")
    if any(ord(c) < 32 and c not in "\n\t" for c in s):
        raise LandingError(f"{key} can't contain control characters.")
    return s


def _image(v: Any, key: str) -> str:
    if v in (None, ""):
        return ""
    try:
        name = F.clean_name(v, f"{key} file name")
    except F.FilesError as e:
        raise LandingError(e.message) from None
    if not IMAGE.search(name):
        raise LandingError(f"The {key} is a picture file (png, jpg, gif, webp, svg or avif).")
    return name


def _to(v: Any) -> str:
    s = _text(v, "A link's place", 500, empty_ok=False)
    if s.startswith("view:") and VIEW_ID.match(s[5:]):
        return s
    if s.startswith("https://") and " " not in s and len(s) > 8:
        return s
    raise LandingError("A link goes to a screen (view:<id>) or to an https:// address.")


def _icon_to(v: Any) -> str:
    s = _text(v, "An icon's place", 500, empty_ok=False)
    if s.startswith("action:") and ACTION.match(s[7:]):
        return s
    try:
        return _to(s)
    except LandingError:
        raise LandingError("An icon opens a screen (view:<id>), runs a command (action:<name>) or goes to an https:// address.") from None


def _accent(v: Any, key: str) -> str:
    if v not in ACCENTS:
        raise LandingError(f"{key} is one of the theme's colours: {', '.join(ACCENTS)}.")
    return v


def _desktop(v: Any, cur: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(v, dict):
        raise LandingError("desktop is { wallpaper, icons }.")
    out = copy.deepcopy(cur)
    for k, val in v.items():
        if k == "wallpaper":
            if not isinstance(val, dict):
                raise LandingError("desktop.wallpaper is { kind, tone, picture }.")
            w = dict(out["wallpaper"])
            for wk, wv in val.items():
                if wk == "kind":
                    if wv not in WALLPAPERS:
                        raise LandingError(f"The wallpaper is one of {', '.join(WALLPAPERS)}.")
                    w["kind"] = wv
                elif wk == "tone":
                    w["tone"] = _accent(wv, "The wallpaper colour")
                elif wk == "picture":
                    w["picture"] = _image(wv, "wallpaper")
                else:
                    raise LandingError(f"The wallpaper has no {wk!r}.")
            if w["kind"] == "picture" and not w["picture"]:
                raise LandingError("Pick a picture from Files for the wallpaper, or use the theme colour.")
            out["wallpaper"] = w
        elif k == "icons":
            if not isinstance(val, list):
                raise LandingError("desktop.icons is a list.")
            if len(val) > MAX_ICONS:
                raise LandingError(f"At most {MAX_ICONS} icons on the desktop.")
            icons: list[dict[str, Any]] = []
            seen: set[str] = set()
            for raw in val:
                if not isinstance(raw, dict):
                    raise LandingError("Each icon is { id, label, icon, color, to, pinned }.")
                iid = str(raw.get("id") or "").strip()
                if not LINK_ID.match(iid) or iid in seen:
                    raise LandingError(f"Each icon needs its own id (lower case letters, digits and dashes), not {iid!r}.")
                seen.add(iid)
                glyph = raw.get("icon") or "external"
                if glyph not in ICONS:
                    raise LandingError(f"An icon's picture is one of {', '.join(ICONS)}.")
                icons.append({"id": iid, "label": _text(raw.get("label"), "An icon's name", MAX_LABEL, empty_ok=False), "icon": glyph,
                              "color": _accent(raw.get("color") or "accent", "An icon's colour"), "to": _icon_to(raw.get("to")),
                              "pinned": raw.get("pinned") is True})
            out["icons"] = icons
        else:
            raise LandingError(f"The desktop has no {k!r}.")
    return out


def _links(v: Any) -> list[dict[str, Any]]:
    if not isinstance(v, list):
        raise LandingError("links is a list.")
    if len(v) > MAX_LINKS:
        raise LandingError(f"At most {MAX_LINKS} links.")
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for raw in v:
        if not isinstance(raw, dict):
            raise LandingError("Each link is { id, label, to }.")
        lid = str(raw.get("id") or "").strip()
        if not LINK_ID.match(lid) or lid in seen:
            raise LandingError(f"Each link needs its own id (lower case letters, digits and dashes), not {lid!r}.")
        seen.add(lid)
        icon = raw.get("icon") or "external"
        if icon not in ICONS:
            raise LandingError(f"A link's icon is one of {', '.join(ICONS)}.")
        out.append({"id": lid, "label": _text(raw.get("label"), "A link's label", MAX_LABEL, empty_ok=False), "icon": icon,
                    "to": _to(raw.get("to")), "show": raw.get("show") is not False})
    return out


def _sections(v: Any, cur: dict[str, bool]) -> dict[str, bool]:
    if not isinstance(v, dict):
        raise LandingError("sections is { welcome, picture, links, files, storage }.")
    out = dict(cur)
    for k, b in v.items():
        if k not in SECTIONS:
            raise LandingError(f"No section {k!r}; sections are {', '.join(SECTIONS)}.")
        if not isinstance(b, bool):
            raise LandingError(f"sections.{k} is on or off.")
        out[k] = b
    return out


def _open_on(v: Any, cur: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(v, dict):
        raise LandingError("openOn is { hosts, everywhere }.")
    out = dict(cur)
    if "hosts" in v:
        hosts = v["hosts"]
        if not isinstance(hosts, list) or len(hosts) > MAX_HOSTS:
            raise LandingError(f"openOn.hosts is a list of at most {MAX_HOSTS} host names.")
        clean = []
        for h in hosts:
            s = str(h or "").strip().lower()
            if not HOST.match(s):
                raise LandingError(f"{h!r} isn't a host name (like james.amberxai.com).")
            if s not in clean:
                clean.append(s)
        out["hosts"] = clean
    if "everywhere" in v:
        if not isinstance(v["everywhere"], bool):
            raise LandingError("openOn.everywhere is on or off.")
        out["everywhere"] = v["everywhere"]
    return out


def _merge(base: dict[str, Any], patch: dict[str, Any]) -> dict[str, Any]:
    """`base` with the keys of `patch` checked and applied; an unknown key or a bad value is a refusal."""
    out = copy.deepcopy(base)
    for k, v in patch.items():
        if k in ("$axf", "updatedAt"):
            continue
        if k == "title":
            out[k] = _text(v, "The title", MAX_TITLE, empty_ok=False)
        elif k == "text":
            out[k] = _text(v, "The text", MAX_TEXT)
        elif k == "accent":
            if v not in ACCENTS:
                raise LandingError(f"The colour is one of the theme's: {', '.join(ACCENTS)}.")
            out[k] = v
        elif k == "background":
            if v not in BACKGROUNDS:
                raise LandingError(f"The background is one of {', '.join(BACKGROUNDS)}.")
            out[k] = v
        elif k in ("logo", "picture"):
            out[k] = _image(v, k)
        elif k == "links":
            out[k] = _links(v)
        elif k == "sections":
            out[k] = _sections(v, out["sections"])
        elif k == "openOn":
            out[k] = _open_on(v, out["openOn"])
        elif k == "home":
            if v not in HOMES:
                raise LandingError(f"The page shows one of {', '.join(HOMES)}.")
            out[k] = v
        elif k == "desktop":
            out[k] = _desktop(v, out["desktop"])
        else:
            raise LandingError(f"The landing page has no {k!r}.")
    return out


def read_landing() -> dict[str, Any]:
    """The saved page over the defaults; a saved value that no longer passes falls back to its default."""
    saved = data_store.plugin(FOLDER).read_json_moved(DOC, {}, MOVED_FROM)
    out = copy.deepcopy(DEFAULT_PAGE)
    if isinstance(saved, dict):
        for k, v in saved.items():
            try:
                out = _merge(out, {k: v})
            except LandingError:
                continue
        if isinstance(saved.get("updatedAt"), str):
            out["updatedAt"] = saved["updatedAt"]
    return out


def write_landing(patch: Any) -> dict[str, Any]:
    if not isinstance(patch, dict):
        raise LandingError("Send the parts of the page to change, as an object.")
    cur = read_landing()
    cur.pop("updatedAt", None)
    new = _merge(cur, patch)
    new["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    data_store.plugin(FOLDER).write_json(DOC, {"$axf": SCHEMA, **new})
    return new


def _choices() -> dict[str, Any]:
    return {"accents": list(ACCENTS), "backgrounds": list(BACKGROUNDS), "sections": list(SECTIONS), "icons": list(ICONS), "maxLinks": MAX_LINKS,
            "homes": list(HOMES), "wallpapers": list(WALLPAPERS), "maxIcons": MAX_ICONS}


# ── routes ─────────────────────────────────────────────────────────────────────────────────────────────────────────

@router.get("/landing")
def get_landing() -> dict[str, Any]:
    return {"landing": read_landing(), "defaults": DEFAULT_PAGE, "choices": _choices(), "access": {**ACCESS, "admin": ADMIN}}


@router.put("/landing")
def put_landing(body: dict[str, Any]) -> dict[str, Any]:
    try:
        return {"landing": write_landing(body)}
    except LandingError as e:
        raise HTTPException(400, e.message) from None


@router.post("/landing/reset")
def reset_landing() -> dict[str, Any]:
    data_store.plugin(FOLDER).write_json(DOC, {"$axf": SCHEMA})
    return {"landing": read_landing()}


@router.get("/landing/files")
def landing_files(sort: str = "newest", limit: int = 200) -> dict[str, Any]:
    """James's files for the page (its "Latest files" and "Storage used" parts, and the logo and picture pickers):
    read from Files through its capability, so this plugin never calls the Files plugin's routes. Files off = 503."""
    s = F.store()
    try:
        rows = s.list("", sort)
        storage = s.storage()
    except F.FilesError as e:
        raise HTTPException(e.status, e.message) from None
    return {"files": rows[: max(0, min(int(limit), 1000))], "storage": storage}


@router.get("/landing/picture")
def landing_picture(which: str = "picture") -> FileResponse:
    if which not in ("logo", "picture", "wallpaper"):
        raise HTTPException(400, "which is logo, picture or wallpaper.")
    page = read_landing()
    name = (page["desktop"]["wallpaper"]["picture"] if which == "wallpaper" else page.get(which)) or ""
    if not name:
        raise HTTPException(404, f"No {which} is set.")
    try:
        path, row = F.store().get(name)
    except F.FilesError:
        raise HTTPException(404, f"The {which} file {name!r} isn't in Files any more.") from None
    return FileResponse(path, media_type=row["type"], headers={"cache-control": "no-store"})
