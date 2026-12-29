"""Album link names for X Gallery: a public album opens at `xgallery.amberxai.com/<link name>`.

One place for everything a link name is, so the routes (`routes/links.py`, `routes/albums.py`) and the migration from
the live gallery use the same rules:

    from server.linknames import link_name, refusal, RESERVED

    link_name("Summer at the Lake!")   # "summer-at-the-lake"
    refusal("login")                   # "reserved": a first path word the app itself uses
    refusal("")                        # "empty"

A link name is lower case ASCII letters and digits with single dashes between words (no dash at either end), at
most `MAX_LEN` characters. Looking one up goes through `link_name` too, so capitals and spaces in what a visitor typed
do not matter. Two albums never share one (checked by the routes against every album; the store has no unique index
on it yet) and none of `RESERVED` is ever given out.
"""
from __future__ import annotations

import re
import unicodedata
from typing import Iterable, Optional

MAX_LEN = 64

# Every first path word the app uses itself (web routes, the API, built files and words kept for later screens).
# An album link may never be one of these: `/login` must always be the sign-in page, `/api/...` always the API.
RESERVED: frozenset[str] = frozenset({
    # web app screens (src/views/*.view.tsx) and their short forms
    "albums", "album", "login", "logout", "upload", "uploads", "m", "media", "s", "shared", "share", "feed", "posts",
    "post",
    # the server and the built app
    "api", "assets", "static", "health", "index", "dist", "favicon", "robots", "sitemap", "manifest", "sw",
    "service-worker", ".well-known", "well-known",
    # owner and account words, kept so a later screen never collides with an album
    "admin", "owner", "me", "settings", "account", "auth", "signin", "sign-in", "signout", "sign-out", "register",
    "signup", "sign-up", "password", "favorites", "library", "search", "new", "edit", "delete", "help", "about",
    "privacy", "terms", "public", "private", "g", "galleries", "gallery", "links", "link", "l", "www", "xgallery",
})

_DASHES = re.compile(r"[\s_]+")
_NOT_LINK = re.compile(r"[^a-z0-9-]+")
_RUNS = re.compile(r"-{2,}")


def link_name(text: Optional[str]) -> str:
    """The link name for an album name (or for whatever a visitor typed): accents folded, lower case, spaces and
    underscores to dashes, anything else that does not belong in a link taken out, at most `MAX_LEN` characters.
    May be "" (a name with no letters or digits)."""
    if not isinstance(text, str):
        return ""
    folded = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode("ascii").lower()
    out = _RUNS.sub("-", _NOT_LINK.sub("", _DASHES.sub("-", folded.strip()))).strip("-")
    return out[:MAX_LEN].rstrip("-")


def is_reserved(name: str) -> bool:
    return link_name(name) in RESERVED or name.strip().lower() in RESERVED


def refusal(name: str, taken: Iterable[str] = ()) -> Optional[str]:
    """Why `name` (already a link name) cannot be given out, or None: "empty", "reserved" or "taken"."""
    if not name:
        return "empty"
    if name in RESERVED:
        return "reserved"
    if name in set(taken):
        return "taken"
    return None


def free_link(title: str, taken: Iterable[str]) -> Optional[str]:
    """The album name's own link name when it can be given out, else None (the owner picks one)."""
    name = link_name(title)
    return name if refusal(name, taken) is None else None
