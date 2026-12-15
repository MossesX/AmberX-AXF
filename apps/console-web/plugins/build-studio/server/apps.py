"""Build Studio's app list: the apps a plan can be built in, as a managed list (id, name, description). Pure functions
over the store document; no I/O (store.py reads and writes it).

The list lives in the same store document as the plans (plugins/build-studio/store.json), one row each in the axf-data
table `build_studio_apps`; what was already put in (`appsSeeded`: seed ids, and `plan:<plan id>:<app>` for a 'new app'
plan) sits in store_heads:

    apps: [ { id, name, description, source, createdAt, createdBy, updatedAt, updatedBy } ]

`id` is the slug a plan's `app` field holds (model.app_slug: "Media Drop" → media-drop). `source` says where the row
came from: `seed`, `plan:<plan id>` (a 'new app' plan made it) or "" (added by hand).

**Seed** (contract.json → apps.seed: the framework, the console, Media Drop): put in when the store loads, once each. A
seeded id is remembered in `appsSeeded`, so an app that was removed stays removed.

**New apps:** a plan whose type is `new-app` adds its app to the list (`sync`, run whenever the store is loaded or
written, so every way of making a plan counts: the page, REST, MCP, voice, plans@1, the Node plan writer, a backfilled
type). The app is named from the plan's title ("New app: Media Drop" → Media Drop) with the first line of its notes as
the description. Each plan adds its app once: an app already listed is left as it is, and one that was removed is not
put back by the same plan.

A plan's `app` stays an open field (any slug): the list is what is offered and described, not a lock.
"""
from __future__ import annotations

import re
from typing import Any

from . import model as M

SEED: list[dict] = M.CONTRACT["apps"].get("seed") or []
SEEDED_AT = "2026-12-15T00:00:00.000Z"   # a seed row's dates until someone edits it (the day the list was made)
NAME_MAX = 80
DESC_MAX = 600
APP_FIELDS = ("name", "description")
_NEW_APP_HEAD = re.compile(r"^\s*(?:brand\s+)?new\s+(?:[a-z]+\s+)?app\s*[:\-–—]\s*(?P<name>.+)$", re.I)


def _name(v: Any) -> str:
    n = " ".join(M._text(v, NAME_MAX * 2).split())[:NAME_MAX]
    if not n:
        raise M.Refused("an app needs a name", "invalid")
    return n


def norm_app(a: dict) -> dict:
    at = a.get("createdAt") or M.now()
    return {**a, "id": a["id"], "name": " ".join(M._text(a.get("name"), NAME_MAX).split()) or a["id"],
            "description": M._text(a.get("description"), DESC_MAX), "source": M._text(a.get("source"), 80),
            "createdAt": at, "createdBy": M._text(a.get("createdBy"), 120), "updatedAt": a.get("updatedAt") or at, "updatedBy": M._text(a.get("updatedBy"), 120)}


def normalize(doc: dict, src: dict) -> dict:
    """The app list part of a store document, seeded (store.json may predate the list: nothing there = only the seed)."""
    seen: set[str] = set()
    apps = []
    for a in src.get("apps") or []:
        if isinstance(a, dict) and isinstance(a.get("id"), str) and M.APP_RE.match(a["id"]) and a["id"] not in seen:
            seen.add(a["id"])
            apps.append(norm_app(a))
    doc["apps"] = apps
    doc["appsSeeded"] = [str(x) for x in src.get("appsSeeded") or [] if isinstance(x, str)]
    return sync(doc)


def sync(doc: dict) -> dict:
    """The list brought up to date with the store: the seed, then the app of every 'new app' plan not counted yet."""
    seed(doc)
    for it in doc["items"]:
        from_plan(doc, it)
    return doc


def seed(doc: dict) -> list[dict]:
    """Put in the seed apps that were never seeded (idempotent: a seeded app that was removed stays removed)."""
    added = []
    for s in SEED:
        if s["id"] in doc["appsSeeded"]:
            continue
        if not any(x["id"] == s["id"] for x in doc["apps"]):
            added.append(norm_app({"id": s["id"], "name": s["name"], "description": s.get("description") or "", "source": "seed",
                                   "createdAt": SEEDED_AT, "createdBy": "build-studio seed", "updatedAt": SEEDED_AT, "updatedBy": "build-studio seed"}))
            doc["apps"].append(added[-1])
        doc["appsSeeded"].append(s["id"])
    return added


# ── finding an app ────────────────────────────────────────────────────────────────────────────────────────────────────

def get(doc: dict, app_id: str) -> dict | None:
    return next((a for a in doc["apps"] if a["id"] == app_id), None)


def find(doc: dict, ref: Any) -> dict:
    """An app by id, by its name, or by the words of its name."""
    r = M._text(ref, 200).strip()
    if not r:
        raise M.Refused("say which app", "invalid")
    a = get(doc, r) or get(doc, M.app_slug(r))
    if a:
        return a
    f = M._fold(r)
    hits = [x for x in doc["apps"] if M._fold(x["name"]) == f] or [x for x in doc["apps"] if f and all(w in M._fold(x["name"]) for w in f.split())]
    if hits:
        return sorted(hits, key=lambda x: len(x["name"]))[0]
    raise M.Refused(f"no app {r!r} in the app list", "not_found")


# ── changes ───────────────────────────────────────────────────────────────────────────────────────────────────────────

def add(doc: dict, name: Any, description: Any = "", *, app_id: Any = None, by: str = "", source: str = "") -> dict:
    """A new app at the end of the list. `app_id` not given = the name as a slug ("Media Drop" → media-drop)."""
    name = _name(name)
    aid = M.app_slug(app_id if app_id not in (None, "") else name)
    if not aid:
        raise M.Refused("an app's id is a short name: letters, digits and dashes (media-drop)", "invalid")
    if get(doc, aid):
        raise M.Refused(f"{aid!r} is already in the app list", "conflict")
    at = M.now()
    a = norm_app({"id": aid, "name": name, "description": M._text(description, DESC_MAX).strip(), "source": source,
                  "createdAt": at, "createdBy": by, "updatedAt": at, "updatedBy": by})
    doc["apps"].append(a)
    return a


def edit(doc: dict, ref: Any, patch: dict, by: str = "") -> dict:
    """Change an app's name or description (its id is what plans hold, so it never changes)."""
    a = find(doc, ref)
    if not isinstance(patch, dict) or not patch:
        raise M.Refused("nothing to change", "invalid")
    bad = [k for k in patch if k not in APP_FIELDS]
    if bad:
        raise M.Refused(f"an app edit changes {', '.join(APP_FIELDS)} (not {', '.join(bad)})", "invalid")
    if "name" in patch:
        a["name"] = _name(patch["name"])
    if "description" in patch:
        a["description"] = M._text(patch["description"], DESC_MAX).strip()
    a["updatedAt"], a["updatedBy"] = M.now(), M._text(by, 120)
    return a


def remove(doc: dict, ref: Any) -> dict:
    """Take an app off the list. Plans keep their `app` (an open field); a removed seed app is not seeded again."""
    a = find(doc, ref)
    doc["apps"] = [x for x in doc["apps"] if x["id"] != a["id"]]
    return a


# ── a 'new app' plan adds its app ─────────────────────────────────────────────────────────────────────────────────────

def name_of(plan: dict) -> str:
    """The name of the app a 'new app' plan makes: what its title says after "New app:", else its slug in words."""
    m = _NEW_APP_HEAD.match(str(plan.get("title") or ""))
    said = " ".join(m.group("name").split())[:NAME_MAX] if m else ""
    if said and M.app_slug(said) == plan.get("app"):
        return said
    return " ".join(w.capitalize() for w in str(plan.get("app") or "").split("-"))


def from_plan(doc: dict, plan: dict) -> dict | None:
    """A plan of type `new-app` with an app named adds that app to the list, once per plan and app (a listed app is left
    alone; a removed one is not put back by the same plan). Returns the app it added, else None."""
    aid = plan.get("app") or ""
    mark = f"plan:{plan.get('id')}:{aid}"
    if plan.get("type") != "new-app" or not aid or mark in doc["appsSeeded"]:
        return None
    doc["appsSeeded"].append(mark)
    if get(doc, aid):
        return None
    desc = next((ln.strip() for ln in str(plan.get("notes") or "").splitlines() if ln.strip()), "")
    at, by = plan.get("createdAt") or M.now(), M._text(plan.get("by"), 120)
    a = norm_app({"id": aid, "name": name_of(plan) or aid, "description": M._text(desc, DESC_MAX), "source": f"plan:{plan['id']}",
                  "createdAt": at, "createdBy": by, "updatedAt": at, "updatedBy": by})
    doc["apps"].append(a)
    return a


def view(doc: dict, a: dict) -> dict:
    """An app as the page and the tools show it: with how many live plans name it."""
    return {**a, "plans": sum(1 for it in doc["items"] if it.get("app") == a["id"])}
