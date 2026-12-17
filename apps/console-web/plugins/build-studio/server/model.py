"""Build Studio's model (build-studio@1): plans and builds as one item with one status, their steps, the undo list, the
queue, and the archive row shape. Pure functions over the store document; no I/O (store.py reads and writes it).

The store document (plugins/build-studio/store.json; axf-data rows: build_studio_items + build_studio_steps):

    { $axf: "build-studio-store@1", rev, undo: [ { kind: plan|step, at, by, index, plan?, item } ], items: [ Item ],
      rules: [ Rule ], ruleUndo: [ … ], rulesSeeded: [ id ],         (the rules table: rules.py)
      apps: [ App ], appsSeeded: [ id ],                             (the app list: apps.py)
      control: { paused, why, by, at, cap?, capLog } }              (the brake: set_paused / set_cap / control)

An Item is a plan and, once sent, the build it becomes (the same row, moved along by `status`):

    { id, kind: "plan", title, notes, status, type, app, priority, model, tags, scopes, emergency, queueRank,
      createdAt, updatedAt, statusAt, sentAt, startedAt, finishedAt, by,
      steps: [ { id, title, text, done, status, model, files, result, createdAt, updatedAt } ],
      build: { pipeline: { adapter, state, note, at }, branch, pr, prUrl, ci: { state, url, at }, fixPrs: [ … ], mergeQueue: … },
      history: [ { at, by, from, to, why } ] }

`type` (fix | feature | new-app) and `app` (framework, console, a plugin's or app's folder name, any short slug) say what
a plan is and what it is built in; blank = not said yet. A plan that has neither field yet (made before Dec 15 2026) is
backfilled when the store loads: the type from its title, the app from the files it touches (infer_type / infer_app).

Who may move the status is contract.json: `studio` (a person, REST, MCP, voice) and `pipeline` (the adapter's reports).
"""
from __future__ import annotations

import copy
import json
import re
import secrets
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

CONTRACT = json.loads((Path(__file__).resolve().parent.parent / "contract.json").read_text("utf-8"))
SCHEMA = "build-studio-store@1"
ARCHIVE_SCHEMA = "build-studio-archive@1"
STATUSES = [s["id"] for s in CONTRACT["statuses"]]
STATUS = {s["id"]: s for s in CONTRACT["statuses"]}
NOT_STARTED = {s["id"] for s in CONTRACT["statuses"] if s.get("notStarted")}
STUDIO_MOVES: dict[str, list[str]] = CONTRACT["studio"]
PIPELINE_MOVES: dict[str, list[str]] = CONTRACT["pipeline"]
STEP_STATUSES = CONTRACT["stepStatuses"]
PRIORITIES = CONTRACT["priorities"]
MODELS = CONTRACT["models"]
TYPES = [""] + [t["id"] for t in CONTRACT["types"]["list"]]
APPS_KNOWN: list[dict] = CONTRACT["apps"]["known"]
APP_FOLDERS: list[str] = CONTRACT["apps"]["folders"]
EDITABLE = NOT_STARTED | {"failed"}
CONTROL = CONTRACT["pipelineControl"]
CAP_MIN = max(1, int(CONTROL["cap"]["min"]))
CAP_MAX = max(CAP_MIN, int(CONTROL["cap"]["max"]))
CAP = min(CAP_MAX, max(CAP_MIN, int(CONTROL["cap"]["default"])))   # the default; the setting on the store wins (control)
CAP_LOG_MAX = 50
STARTS = set(CONTROL["starts"])
FIX_CAP = max(1, int(CONTROL.get("fixCap", 3)))
IN_PIPELINE = {s["id"] for s in CONTRACT["statuses"] if s["stage"] == "pipeline"}
UNDO_MAX = 30
HISTORY_MAX = 60
TITLE_MAX = 300
TEXT_MAX = 100_000
ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,40}$")
SCOPE_RE = re.compile(r"^[a-z][a-z0-9-]{0,30}$")   # a build's scopes pick which rules it reads (rules.py, contract.json → ruleScopes)


def scopes(v: Any) -> list[str]:
    """A build's scopes (ui, server, data, …; empty = not said, so it reads every rule that is on)."""
    out: list[str] = []
    for s in v if isinstance(v, list) else []:
        s = str(s).strip().lower()
        if SCOPE_RE.match(s) and s != "all" and s not in out:
            out.append(s)
    return out[:12]


# ── type and app ──────────────────────────────────────────────────────────────────────────────────────────────────────

APP_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,40}$")
PATH_RE = re.compile(r"(?<![\w./-])(?:\./)?((?:apps|framework|services|deploy|\.github)/[\w./@+-]+)")
_TYPE_MATCH = [(t["id"], re.compile(r"(?<![a-z0-9])(?:" + "|".join(re.escape(m.lower()) for m in t.get("match") or ["\0"]) + r")(?![a-z0-9])"))
               for t in CONTRACT["types"]["list"]]


def app_slug(v: Any) -> str:
    """An app as stored: a short slug ("Media Drop" → media-drop), or "" when it isn't one."""
    s = re.sub(r"[^a-z0-9]+", "-", str(v or "").strip().lower()).strip("-")
    return s if APP_RE.match(s) else ""


def _folder_names() -> dict[str, str]:
    """Names a title can say → app: the known apps' names, then every plugin and app folder in this checkout (read once)."""
    names: dict[str, str] = {}
    try:
        plugins = Path(__file__).resolve().parents[2]
        for d in [plugins, plugins.parents[1]]:   # apps/console-web/plugins, apps
            for f in sorted(d.iterdir()):
                if f.is_dir() and APP_RE.match(f.name):
                    names.setdefault(f.name.replace("-", " "), f.name)
    except OSError:
        pass
    for k in APPS_KNOWN:   # a known name wins over a folder of the same name (apps/console is the console)
        for n in [k["label"], *(k.get("names") or [])]:
            names[n.lower()] = k["id"]
    return names


APP_NAMES = _folder_names()


def infer_type(title: Any) -> str:
    """A plan's type from its title: the first contract type one of whose words is in it, else "" (left to fill in)."""
    t = " ".join(str(title or "").lower().replace("\u2019", "'").split())
    return next((tid for tid, rx in _TYPE_MATCH if rx.search(t)), "")


def app_of_path(path: Any) -> str:
    """The app a file belongs to (contract.json → apps): a plugin, app or service by its folder, else a known app's path."""
    p = re.sub(r"^(?:\./|/)+", "", str(path or "").strip().replace("\\", "/"))
    for pre in APP_FOLDERS:
        name, _, rest = p[len(pre):].partition("/")
        if p.startswith(pre) and rest:
            known = next((k["id"] for k in APPS_KNOWN if f"{pre}{name}/" in k["paths"]), "")   # apps/console-web/… is the console
            if known or APP_RE.match(name):
                return known or name
            break
    hits = [(len(x), k["id"]) for k in APPS_KNOWN for x in k["paths"] if p.startswith(x)]
    return max(hits)[1] if hits else ""


def _most(apps: list[str]) -> str:
    seen = [a for a in apps if a]
    return max(dict.fromkeys(seen), key=seen.count) if seen else ""   # the most files; a tie goes to the one named first


def infer_app(it: dict) -> str:
    """A plan's app: from the files its steps touch, else paths written in its notes and steps, else a known app or
    folder name in its title (what stands before a colon first, then the longest name in it; "New app: <name>" names
    its own). "" = can't tell."""
    steps = [s for s in it.get("steps") or [] if isinstance(s, dict)]
    app = _most([app_of_path(f) for s in steps for f in s.get("files") or []])
    if app:
        return app
    text = "\n".join([str(it.get("notes") or "")] + [f"{s.get('title') or ''}\n{s.get('text') or ''}" for s in steps])
    app = _most([app_of_path(m) for m in PATH_RE.findall(text)])
    if app:
        return app
    title = " ".join(re.sub(r"[^a-z0-9:]+", " ", str(it.get("title") or "").lower().replace("-", " ")).split())
    head, _, rest = (x.strip() for x in title.partition(":"))
    if rest and head in APP_NAMES:
        return APP_NAMES[head]
    if rest and re.fullmatch(r"new (?:[a-z]+ )?app", head):   # "New app: Media Drop" names the app it makes
        return APP_NAMES.get(rest) or app_slug(rest)
    flat = f" {title.replace(':', ' ')} "
    hits = [n for n in APP_NAMES if " " in n and f" {n} " in flat] or [n for k in APPS_KNOWN for n in [k["label"].lower(), *(k.get("names") or [])] if f" {n} " in flat]
    return APP_NAMES[max(hits, key=len)] if hits else ""


class Refused(Exception):
    """A change the rules don't allow (a 400/404/409 at the route); `code` is not_found | refused | invalid | conflict."""

    def __init__(self, message: str, code: str = "refused"):
        super().__init__(message)
        self.code = code


# ── small helpers ─────────────────────────────────────────────────────────────────────────────────────────────────────

def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def new_id(prefix: str) -> str:
    return f"{prefix}-{secrets.token_hex(4)}"


def _text(v: Any, cap: int = TEXT_MAX) -> str:
    return (v if isinstance(v, str) else "" if v is None else str(v))[:cap]


def _title(v: Any) -> str:
    t = " ".join(_text(v, TITLE_MAX * 2).split())[:TITLE_MAX]
    if not t:
        raise Refused("a title is needed", "invalid")
    return t


def empty() -> dict:
    return {"$axf": SCHEMA, "rev": 0, "undo": [], "items": []}


def normalize(doc: Any) -> dict:
    """A store document with every field in place (an older or partial one is filled in, never rejected)."""
    d = doc if isinstance(doc, dict) else {}
    out = {"$axf": SCHEMA, "rev": int(d.get("rev") or 0), "undo": [u for u in d.get("undo") or [] if isinstance(u, dict)][-UNDO_MAX:], "items": [],
           "control": norm_control(d.get("control"))}
    seen: set[str] = set()
    for it in d.get("items") or []:
        if not isinstance(it, dict) or not isinstance(it.get("id"), str) or it["id"] in seen:
            continue
        seen.add(it["id"])
        out["items"].append(norm_item(it))
    return out


def norm_item(it: dict) -> dict:
    at = it.get("createdAt") or now()
    status = it.get("status") if it.get("status") in STATUS else "planned"
    item = {
        **it, "kind": "plan", "title": _text(it.get("title"), TITLE_MAX) or "Untitled plan", "notes": _text(it.get("notes")),
        "status": status,
        # no field yet = a plan from before the fields existed: backfilled once; a blank that was saved stays blank
        "type": (it["type"] if it["type"] in TYPES else "") if "type" in it else infer_type(it.get("title")),
        "app": app_slug(it["app"]) if "app" in it else infer_app(it),
        "priority": it.get("priority") if it.get("priority") in PRIORITIES else "",
        "model": it.get("model") if it.get("model") in MODELS else "", "tags": [str(t)[:40] for t in it.get("tags") or [] if str(t).strip()][:20],
        "scopes": scopes(it.get("scopes")),
        "emergency": bool(it.get("emergency")), "queueRank": float(it.get("queueRank") or 0),
        "createdAt": at, "updatedAt": it.get("updatedAt") or at, "statusAt": it.get("statusAt") or at,
        "sentAt": it.get("sentAt") or "", "startedAt": it.get("startedAt") or "", "finishedAt": it.get("finishedAt") or "",
        "by": _text(it.get("by"), 120), "steps": [norm_step(s) for s in it.get("steps") or [] if isinstance(s, dict)],
        "build": it.get("build") if isinstance(it.get("build"), dict) else {}, "history": [h for h in it.get("history") or [] if isinstance(h, dict)][-HISTORY_MAX:],
    }
    return item


CHECKS_MAX = 20


def _checks(v: Any) -> list[str]:
    """A step's own 'Done means' lines (the brief adds the contract's defaults after them): short, non-empty, no repeats."""
    out: list[str] = []
    for c in (v if isinstance(v, list) else []):
        t = _text(c, 300).strip()
        if t and t not in out:
            out.append(t)
    return out[:CHECKS_MAX]


def norm_step(s: dict) -> dict:
    at = s.get("createdAt") or now()
    done = bool(s.get("done"))
    status = s.get("status") if s.get("status") in STEP_STATUSES else ("done" if done else "todo")
    return {**s, "id": s.get("id") if isinstance(s.get("id"), str) and s.get("id") else new_id("s"), "title": _text(s.get("title"), TITLE_MAX) or "Untitled step",
            "text": _text(s.get("text")), "done": done or status == "done", "status": "done" if done and status == "todo" else status,
            "model": s.get("model") if s.get("model") in MODELS else "", "files": [str(f)[:300] for f in s.get("files") or []][:200],
            "checks": _checks(s.get("checks")), "result": _text(s.get("result"), 4000), "createdAt": at, "updatedAt": s.get("updatedAt") or at}


# ── finding things ────────────────────────────────────────────────────────────────────────────────────────────────────

def _fold(s: str) -> str:
    return " ".join(re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).split())


def find(doc: dict, ref: Any) -> dict:
    """An item by id, else by its title (exact, then every word): the one the words name best."""
    r = _text(ref, 400).strip()
    if not r:
        raise Refused("say which plan", "invalid")
    for it in doc["items"]:
        if it["id"] == r:
            return it
    f = _fold(r)
    exact = [it for it in doc["items"] if _fold(it["title"]) == f]
    if exact:
        return exact[0]
    words = f.split()
    hits = [it for it in doc["items"] if words and all(w in _fold(it["title"]) for w in words)]
    if hits:
        return sorted(hits, key=lambda it: len(it["title"]))[0]
    raise Refused(f"no plan {r!r}", "not_found")


def find_step(item: dict, ref: Any) -> tuple[int, dict]:
    r = _text(ref, 400).strip()
    for i, s in enumerate(item["steps"]):
        if s["id"] == r:
            return i, s
    if r.isdigit() and 1 <= int(r) <= len(item["steps"]):
        return int(r) - 1, item["steps"][int(r) - 1]
    f = _fold(r)
    for i, s in enumerate(item["steps"]):
        if f and (_fold(s["title"]) == f or all(w in _fold(s["title"]) for w in f.split())):
            return i, s
    raise Refused(f"no step {r!r} in {item['title']!r}", "not_found")


def index_of(doc: dict, item_id: str) -> int:
    return next(i for i, it in enumerate(doc["items"]) if it["id"] == item_id)


def _touch(it: dict) -> None:
    it["updatedAt"] = now()


def _editable(it: dict, what: str = "changed") -> None:
    if it["status"] not in EDITABLE:
        raise Refused(f"{it['title']!r} is {STATUS[it['status']]['label'].lower()}: the pipeline has it, so it can't be {what} now (recall it first if it hasn't started)")


def _undo_push(doc: dict, entry: dict) -> None:
    doc["undo"] = (doc["undo"] + [entry])[-UNDO_MAX:]


def _clamp(i: Any, n: int) -> int:
    try:
        i = int(i)
    except (TypeError, ValueError):
        return n
    return max(0, min(i, n))


# ── plans ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

def add_plan(doc: dict, title: str, notes: str = "", *, priority: str = "", model: str = "", tags: list | None = None, index: Any = None,
             steps: list | None = None, by: str = "", scopes: list | None = None, type: str | None = None, app: str | None = None) -> dict:
    """A new plan: always **planned** (Brett, Dec 12 2026). `index` places it in the Plans list (default: the top).
    `type` / `app` not given = worked out from the title and the steps' files, blank when that can't tell."""
    at = now()
    if type not in (None, "") and type not in TYPES:
        raise Refused(f"type is one of {', '.join(t or 'none' for t in TYPES)}", "invalid")
    if app not in (None, "") and not app_slug(app):
        raise Refused("app is a short name (framework, console, a plugin or app name)", "invalid")
    it = norm_item({**({"type": type} if type else {}), **({"app": app} if app else {}),
                    "id": new_id("p"), "title": _title(title), "notes": _text(notes), "status": "planned", "priority": priority, "model": model,
                    "tags": tags or [], "scopes": scopes or [], "createdAt": at, "updatedAt": at, "statusAt": at, "by": by,
                    "steps": [{"title": s} if isinstance(s, str) else s for s in steps or []],
                    "history": [{"at": at, "by": by, "from": "", "to": "planned", "why": "new plan"}]})
    doc["items"].insert(_clamp(0 if index is None else index, len(doc["items"])), it)
    return it


EDIT_FIELDS = ("title", "notes", "type", "app", "priority", "model", "tags", "scopes")


def edit_plan(doc: dict, ref: Any, patch: dict, by: str = "") -> dict:
    it = find(doc, ref)
    if not isinstance(patch, dict) or not patch:
        raise Refused("nothing to change", "invalid")
    bad = [k for k in patch if k not in EDIT_FIELDS]
    if bad:
        raise Refused(f"these can't be edited here: {', '.join(bad)} (status moves through send / recall)", "invalid")
    if "title" in patch:
        it["title"] = _title(patch["title"])
    if "notes" in patch:
        it["notes"] = _text(patch["notes"])
    if "type" in patch:
        if (patch["type"] or "") not in TYPES:
            raise Refused(f"type is one of {', '.join(t or 'none' for t in TYPES)}", "invalid")
        it["type"] = patch["type"] or ""
    if "app" in patch:
        if patch["app"] and not app_slug(patch["app"]):
            raise Refused("app is a short name (framework, console, a plugin or app name)", "invalid")
        it["app"] = app_slug(patch["app"])
    if "priority" in patch:
        if patch["priority"] not in PRIORITIES:
            raise Refused(f"priority is one of {', '.join(p or 'none' for p in PRIORITIES)}", "invalid")
        it["priority"] = patch["priority"]
    if "model" in patch:
        if patch["model"] not in MODELS:
            raise Refused(f"model is one of {', '.join(m or 'any' for m in MODELS)} (never Sonnet or Haiku)", "invalid")
        it["model"] = patch["model"]
    if "tags" in patch:
        it["tags"] = [str(t)[:40] for t in patch["tags"] or [] if str(t).strip()][:20]
    if "scopes" in patch:
        it["scopes"] = scopes(patch["scopes"] if isinstance(patch["scopes"], list) else [patch["scopes"]] if patch["scopes"] else [])
    _touch(it)
    return it


def remove_plan(doc: dict, ref: Any, by: str = "") -> dict:
    it = find(doc, ref)
    _editable(it, "removed")
    i = index_of(doc, it["id"])
    doc["items"].pop(i)
    _undo_push(doc, {"kind": "plan", "at": now(), "by": by, "index": i, "item": it})
    return it


def duplicate_plan(doc: dict, ref: Any, by: str = "") -> dict:
    src = find(doc, ref)
    at = now()
    it = copy.deepcopy(src)
    it.update(id=new_id("p"), title=_title(f"{src['title']} (copy)"), status="planned", emergency=False, queueRank=0, createdAt=at, updatedAt=at, statusAt=at,
              sentAt="", startedAt="", finishedAt="", build={}, by=by, history=[{"at": at, "by": by, "from": "", "to": "planned", "why": f"copy of {src['id']}"}])
    for s in it["steps"]:
        s.update(id=new_id("s"), status="todo", done=False, result="", createdAt=at, updatedAt=at)
    doc["items"].insert(index_of(doc, src["id"]) + 1, it)
    return it


def move_plan(doc: dict, ref: Any, index: Any = None, delta: Any = None) -> dict:
    """Reorder in the Plans list: to `index`, or one place by `delta` (-1 up, 1 down)."""
    it = find(doc, ref)
    i = index_of(doc, it["id"])
    doc["items"].pop(i)
    j = i + int(delta) if delta not in (None, "") else _clamp(index, len(doc["items"]))
    doc["items"].insert(max(0, min(j, len(doc["items"]))), it)
    return it


def undo(doc: dict, by: str = "") -> dict:
    """The newest removal comes back where it was (a plan into the list, a step into its plan)."""
    if not doc["undo"]:
        raise Refused("nothing to undo", "not_found")
    u = doc["undo"].pop()
    if u["kind"] == "plan":
        it = norm_item(u["item"])
        if any(x["id"] == it["id"] for x in doc["items"]):
            it["id"] = new_id("p")
        doc["items"].insert(_clamp(u.get("index"), len(doc["items"])), it)
        return {"kind": "plan", "item": it}
    try:
        plan = find(doc, u.get("plan"))
    except Refused:
        plan = add_plan(doc, f"Restored step: {u['item'].get('title', 'step')}", by=by)
    st = norm_step(u["item"])
    plan["steps"].insert(_clamp(u.get("index"), len(plan["steps"])), st)
    _touch(plan)
    return {"kind": "step", "item": plan, "step": st}


# ── steps ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

def add_step(doc: dict, ref: Any, title: str, text: str = "", *, at: Any = None, before: Any = None, after: Any = None, model: str = "", files: list | None = None) -> tuple[dict, dict]:
    """A step anywhere: `before` / `after` a step (id, number or words), at an `index`, or at the end."""
    it = find(doc, ref)
    _editable(it)
    if model not in MODELS:
        raise Refused("model is fable, opus or empty", "invalid")
    st = norm_step({"id": new_id("s"), "title": _title(title), "text": _text(text), "model": model, "files": files or []})
    if before not in (None, ""):
        i = find_step(it, before)[0]
    elif after not in (None, ""):
        i = find_step(it, after)[0] + 1
    else:
        i = _clamp(len(it["steps"]) if at in (None, "", "end") else at, len(it["steps"]))
    it["steps"].insert(i, st)
    _touch(it)
    return it, st


STEP_FIELDS = ("title", "text", "model", "done", "files", "checks")


def edit_step(doc: dict, ref: Any, step: Any, patch: dict) -> tuple[dict, dict]:
    it = find(doc, ref)
    _editable(it)
    _i, st = find_step(it, step)
    bad = [k for k in patch or {} if k not in STEP_FIELDS]
    if not patch or bad:
        raise Refused(f"a step edit changes {', '.join(STEP_FIELDS)}" + (f" (not {', '.join(bad)})" if bad else ""), "invalid")
    if "title" in patch:
        st["title"] = _title(patch["title"])
    if "text" in patch:
        st["text"] = _text(patch["text"])
    if "model" in patch:
        if patch["model"] not in MODELS:
            raise Refused("model is fable, opus or empty", "invalid")
        st["model"] = patch["model"]
    if "files" in patch:
        st["files"] = [str(f)[:300] for f in patch["files"] or [] if str(f).strip()][:200]
    if "checks" in patch:
        if not isinstance(patch["checks"], list):
            raise Refused("checks is a list of 'Done means' lines", "invalid")
        st["checks"] = _checks(patch["checks"])
    if "done" in patch:
        st["done"] = bool(patch["done"])
        st["status"] = "done" if st["done"] else "todo"
    st["updatedAt"] = now()
    _touch(it)
    return it, st


def remove_step(doc: dict, ref: Any, step: Any, by: str = "") -> tuple[dict, dict]:
    it = find(doc, ref)
    _editable(it)
    i, st = find_step(it, step)
    it["steps"].pop(i)
    _undo_push(doc, {"kind": "step", "at": now(), "by": by, "plan": it["id"], "index": i, "item": st})
    _touch(it)
    return it, st


def move_step(doc: dict, ref: Any, step: Any, *, to: Any = None, index: Any = None, delta: Any = None) -> tuple[dict, dict]:
    """Reorder a step in its plan (`index` or `delta`), or move it into another plan (`to`, at `index`, default the end)."""
    src = find(doc, ref)
    _editable(src)
    i, st = find_step(src, step)
    dst = find(doc, to) if to not in (None, "") else src
    if dst is not src:
        _editable(dst)
    src["steps"].pop(i)
    if dst is src and delta not in (None, ""):
        j = i + int(delta)
    else:
        j = _clamp(len(dst["steps"]) if index in (None, "", "end") else index, len(dst["steps"]))
    dst["steps"].insert(max(0, min(j, len(dst["steps"]))), st)
    st["updatedAt"] = now()
    _touch(src)
    _touch(dst)
    return dst, st


# ── status: send, recall, the queue ───────────────────────────────────────────────────────────────────────────────────

def _history(it: dict, frm: str, to: str, by: str, why: str) -> None:
    it["history"] = (it["history"] + [{"at": now(), "by": by, "from": frm, "to": to, "why": why}])[-HISTORY_MAX:]


def queue(doc: dict) -> list[dict]:
    """The queue in the order the pipeline takes it: emergency sends first, then by queue rank (when it was queued)."""
    return sorted([it for it in doc["items"] if it["status"] == "queued"], key=lambda it: (not it["emergency"], it["queueRank"]))


def _rank(doc: dict, front: bool) -> float:
    ranks = [it["queueRank"] for it in doc["items"] if it["status"] == "queued"]
    if not ranks:
        return 0.0
    return (min(ranks) - 1) if front else (max(ranks) + 1)


def allowed_studio(status: str) -> list[str]:
    return list(STUDIO_MOVES.get(status, []))


def send(doc: dict, ref: Any, to: str, *, emergency: bool = False, by: str = "", why: str = "") -> dict:
    """planned → pending | queued, pending → queued; `emergency` (queued only) puts it at the front of the queue."""
    it = find(doc, ref)
    frm = it["status"]
    if to not in ("pending", "queued"):
        raise Refused("send goes to pending or queued (recall brings it back to planned)", "invalid")
    if emergency and to != "queued":
        raise Refused("an emergency send goes straight to queued", "invalid")
    if frm == to and not (to == "queued" and emergency and not it["emergency"]):
        raise Refused(f"{it['title']!r} is already {to}", "conflict")
    if frm != to and to not in allowed_studio(frm):
        raise Refused(f"{it['title']!r} is {frm}: it can go to {', '.join(allowed_studio(frm)) or 'nothing from here (only the pipeline moves it)'}", "conflict")
    if to == "queued" and not it["steps"]:
        raise Refused(f"{it['title']!r} has no steps: add at least one before queueing it", "invalid")
    at = now()
    it["status"], it["statusAt"], it["sentAt"] = to, at, at
    it["emergency"] = bool(emergency) if to == "queued" else False
    it["queueRank"] = _rank(doc, emergency) if to == "queued" and (frm != "queued" or emergency) else (it["queueRank"] if to == "queued" else 0.0)
    _history(it, frm, to, by, why or ("emergency: front of the queue" if emergency else f"sent to {to}"))
    _touch(it)
    return it


def recall(doc: dict, ref: Any, to: str = "planned", *, by: str = "", why: str = "") -> dict:
    """Anything not started comes back (to planned, or queued → pending); a failed build is re-planned."""
    it = find(doc, ref)
    frm = it["status"]
    if to not in ("planned", "pending"):
        raise Refused("recall goes to planned or pending", "invalid")
    if frm == to:
        raise Refused(f"{it['title']!r} is already {to}", "conflict")
    if to not in allowed_studio(frm):
        raise Refused(f"{it['title']!r} is {STATUS[frm]['label'].lower()}: it has started, so only the pipeline moves it now", "conflict")
    at = now()
    it["status"], it["statusAt"], it["emergency"], it["queueRank"] = to, at, False, 0.0
    if to == "planned":
        it["sentAt"] = ""
    pipe = (it.get("build") or {}).get("pipeline")
    if pipe:
        it["build"] = {**it["build"], "pipeline": {**pipe, "state": "recalled", "note": "Recalled before it started", "at": at}}
    _history(it, frm, to, by, why or f"recalled to {to}")
    _touch(it)
    return it


def nudge_queue(doc: dict, ref: Any, delta: int) -> dict:
    """One place earlier (-1) or later (1) in the queue (emergency sends stay ahead of the rest)."""
    it = find(doc, ref)
    if it["status"] != "queued":
        raise Refused(f"{it['title']!r} is not queued", "conflict")
    q = [x for x in queue(doc) if x["emergency"] == it["emergency"]]
    i = next(n for n, x in enumerate(q) if x["id"] == it["id"])
    j = i + (1 if delta > 0 else -1)
    if not 0 <= j < len(q):
        return it
    it["queueRank"], q[j]["queueRank"] = q[j]["queueRank"], it["queueRank"]
    if it["queueRank"] == q[j]["queueRank"]:
        it["queueRank"] += 0.5 if delta > 0 else -0.5
    _touch(it)
    return it


# ── the brake: pause switch and cap (contract.json → pipelineControl: the cap's default and range) ─────────────────────

def _cap_value(v: Any) -> int | None:
    """A stored or asked-for cap as a whole number in contract.json's range; None when it isn't one."""
    if isinstance(v, bool):
        return None
    try:
        n = int(str(v).strip()) if not isinstance(v, int) else v
    except (TypeError, ValueError):
        return None
    return n if CAP_MIN <= n <= CAP_MAX else None


def _cap_log(v: Any) -> list[dict]:
    out = []
    for e in v if isinstance(v, list) else []:
        if isinstance(e, dict) and _cap_value(e.get("to")) is not None:
            out.append({"from": _cap_value(e.get("from")) or CAP, "to": _cap_value(e.get("to")), "by": _text(e.get("by"), 120),
                        "at": _text(e.get("at"), 40), "why": _text(e.get("why"), 400)})
    return out[-CAP_LOG_MAX:]


def norm_control(c: Any) -> dict:
    c = c if isinstance(c, dict) else {}
    out = {"paused": bool(c.get("paused")), "why": _text(c.get("why"), 400), "by": _text(c.get("by"), 120), "at": _text(c.get("at"), 40)}
    if _cap_value(c.get("cap")) is not None:   # unset = contract.json's default
        out["cap"] = _cap_value(c.get("cap"))
    out["capLog"] = _cap_log(c.get("capLog"))
    return out


def control(doc: dict) -> dict:
    """The brake as the page and the pipeline see it: paused (who, when, why), the cap (the Build Studio setting, else
    contract.json's default) with its range and change log, how many builds are in the pipeline now and how many more
    may start (`room`). Read on every pass, so a new cap takes effect on the driver's next pass."""
    c = norm_control(doc.get("control"))
    cap = c.pop("cap", CAP)
    log = c.pop("capLog")
    active = sum(1 for it in doc["items"] if it["status"] in IN_PIPELINE)
    return {**c, "cap": cap, "capDefault": CAP, "capMin": CAP_MIN, "capMax": CAP_MAX, "capLog": log, "fixCap": FIX_CAP,
            "active": active, "room": 0 if c["paused"] else max(0, cap - active)}


def set_paused(doc: dict, paused: bool, *, by: str = "", why: str = "") -> dict:
    """Pause or resume the pipeline. Pausing stops new builds starting; builds already started carry on reporting.
    The cap and its log are kept."""
    keep = norm_control(doc.get("control"))
    doc["control"] = {**{k: keep[k] for k in ("cap", "capLog") if k in keep},
                      "paused": bool(paused), "why": _text(why, 400), "by": _text(by, 120), "at": now()}
    return control(doc)


def set_cap(doc: dict, cap: Any, *, by: str = "", why: str = "") -> dict:
    """How many builds may be in the pipeline at once (contract.json's range). Lowering it never stops a build already
    running: the queue just waits until enough finish. Every change is logged: who, when, from, to (and why)."""
    n = _cap_value(cap)
    if n is None:
        raise Refused(f"builds at once is a whole number from {CAP_MIN} to {CAP_MAX}", "invalid")
    c = norm_control(doc.get("control"))
    old = c.get("cap", CAP)
    if n != old:
        c["capLog"] = (c["capLog"] + [{"from": old, "to": n, "by": _text(by, 120), "at": now(), "why": _text(why, 400)}])[-CAP_LOG_MAX:]
    c["cap"] = n
    doc["control"] = c
    return control(doc)


# ── the pipeline's side: what it reports (only the pipeline moves these statuses) ─────────────────────────────────────

def pipeline_report(doc: dict, report: dict, by: str = "pipeline") -> dict:
    """One report from the pipeline adapter (PIPELINE.md → Reports): a status change, step results, CI, PRs, merges.

    { id, status?, note?, branch?, pr?: { number, url, base?, stackedOn? }, ci?: { state, url? },
      steps?: [ { id, status, result?, files? } ], fixPr?: { number, url, touches: [files], state? }, merged?: { sha?, at? } }"""
    if not isinstance(report, dict):
        raise Refused("a report is an object", "invalid")
    it = find(doc, report.get("id"))
    at = now()
    b = dict(it.get("build") or {})
    to = report.get("status")
    if to:
        frm = it["status"]
        if to not in PIPELINE_MOVES.get(frm, []):
            raise Refused(f"the pipeline can't move {it['title']!r} from {frm} to {to} (allowed: {', '.join(PIPELINE_MOVES.get(frm, [])) or 'none'})", "conflict")
        if frm not in IN_PIPELINE and to in STARTS:
            c = control(doc)
            if c["paused"]:
                raise Refused(f"the pipeline is paused{': ' + c['why'] if c['why'] else ''}; {it['title']!r} can't start until it is resumed", "conflict")
            if c["room"] <= 0:
                raise Refused(f"the pipeline is full ({c['active']} of {c['cap']} builds running); {it['title']!r} can't start yet", "conflict")
        it["status"], it["statusAt"] = to, at
        if to in ("splitting", "building") and not it["startedAt"]:
            it["startedAt"] = at
        if to in ("landed", "failed"):
            it["finishedAt"] = at
        _history(it, frm, to, by, _text(report.get("note"), 400) or f"pipeline: {to}")
    for k in ("branch",):
        if report.get(k):
            b[k] = _text(report[k], 200)
    if isinstance(report.get("pr"), dict):
        pr = report["pr"]
        b["pr"] = {k: pr.get(k) for k in ("number", "url", "base", "stackedOn", "state") if pr.get(k) not in (None, "")}
        if isinstance(pr.get("number"), int):
            it["pr"] = pr["number"]
    if isinstance(report.get("ci"), dict):
        b["ci"] = {"state": _text(report["ci"].get("state"), 40), "url": _text(report["ci"].get("url"), 400), "at": at}
    if isinstance(report.get("fixPr"), dict):
        fx = report["fixPr"]
        num = fx.get("number") if isinstance(fx.get("number"), int) else None  # no number = an abandoned attempt, never merged with another
        known = [x for x in b.get("fixPrs") or [] if num is None or x.get("number") != num]
        if len(known) >= FIX_CAP:
            raise Refused(f"{it['title']!r} already had {len(known)} fix PRs (the cap, contract.json → pipelineControl.fixCap); report it failed instead", "conflict")
        touches = [str(f) for f in fx.get("touches") or []]
        entry = {"number": num, "url": _text(fx.get("url"), 400), "state": _text(fx.get("state") or "open", 40), "touches": touches,
                 "retest": [s["id"] for s in retest_steps(it["steps"], touches)], "at": at}
        b["fixPrs"] = known + [entry]
    if isinstance(report.get("merged"), dict):
        b["merged"] = {"sha": _text(report["merged"].get("sha"), 80), "at": report["merged"].get("at") or at}
    for sr in report.get("steps") or []:
        _i, st = find_step(it, sr.get("id"))
        if sr.get("status") not in STEP_STATUSES:
            raise Refused(f"step status is one of {', '.join(STEP_STATUSES)}", "invalid")
        st["status"], st["done"] = sr["status"], sr["status"] == "done"
        if "result" in sr:
            st["result"] = _text(sr["result"], 4000)
        if "files" in sr:
            st["files"] = [str(f)[:300] for f in sr["files"] or []][:200]
        st["updatedAt"] = at
    if report.get("note"):
        b["pipeline"] = {**(b.get("pipeline") or {}), "note": _text(report["note"], 400), "at": at}
    it["build"] = b
    _touch(it)
    return it


def parallel_groups(steps: list[dict]) -> list[list[str]]:
    """Steps split into groups that can run side by side: two steps that touch the same file never share a group
    (and keep their order across groups). A step with no files listed runs alone, after the groups before it."""
    groups: list[tuple[set, list[str]]] = []
    placed: dict[str, int] = {}
    for st in steps:
        files = set(st.get("files") or [])
        if not files:
            groups.append(({"*"}, [st["id"]]))
            placed[st["id"]] = len(groups) - 1
            continue
        # the first group after every group that holds one of its files (or a fileless step) it must follow
        floor = max([n for n, (fs, _ids) in enumerate(groups) if fs & files or "*" in fs] + [-1]) + 1
        for n in range(floor, len(groups)):
            if not (groups[n][0] & files) and "*" not in groups[n][0]:
                groups[n][0].update(files)
                groups[n][1].append(st["id"])
                break
        else:
            groups.append((set(files), [st["id"]]))
    return [ids for _fs, ids in groups]


def retest_steps(steps: list[dict], touched: list[str]) -> list[dict]:
    """A fix PR retests only the steps whose files it touches (no files listed = it can't tell, so it retests that one)."""
    t = set(touched or [])
    return [s for s in steps if not s.get("files") or t & set(s.get("files") or [])]


# ── the archive row ───────────────────────────────────────────────────────────────────────────────────────────────────

SAFE = re.compile(r"[^A-Za-z0-9._-]+")


def archive_id(*parts: str) -> str:
    """A key-safe archive id (data-store@1 segments: 80 characters with `.json`)."""
    raw = "-".join(p for p in parts if p)
    s = SAFE.sub("-", raw).strip("-.")
    if s != raw or len(s) > 72:  # anything changed or cut: a hash of the original keeps two ids apart
        import hashlib
        s = s[:58].rstrip("-.") + "-" + hashlib.sha1(raw.encode()).hexdigest()[:10]
    return s or new_id("a")


def archive_row(item: dict, *, kind: str, source_set: str, by: str, reason: str = "", row_id: str = "", plan: dict | None = None,
                at: str = "") -> dict:
    title = _text(item.get("title"), TITLE_MAX) or "(untitled)"
    return {"$axf": ARCHIVE_SCHEMA, "id": row_id or archive_id("bs", item.get("id") or new_id("x")), "kind": kind, "title": title,
            "status": _text(item.get("status"), 40), "sourceSet": source_set, "sourceId": _text(item.get("id"), 200),
            "archivedAt": at or now(), "archivedBy": _text(by, 120) or "console", "reason": _text(reason, 2000),
            **({"plan": {"id": plan["id"], "title": plan["title"]}} if plan else {}), "item": item}


def from_archive(row: dict, by: str = "") -> dict:
    """An archive row back as a live plan (always planned): a plan as it was, a step as its own plan, an old build
    record as a plan with its steps."""
    at = now()
    kind = row.get("kind")
    src = row.get("item") if isinstance(row.get("item"), dict) else {}
    if kind == "step":
        it = {"title": src.get("title") or row.get("title"), "notes": f"From the plan {row.get('plan', {}).get('title', '')!r}." if row.get("plan") else "",
              "steps": [src]}
    else:  # a plan or an old build record: imported ones were made plan-shaped (importer.py), the original kept in `source`
        it = copy.deepcopy(src)
        it.setdefault("title", row.get("title"))
    it.update(status="planned", emergency=False, queueRank=0, statusAt=at, updatedAt=at, sentAt="", startedAt="", finishedAt="", build={}, by=it.get("by") or by)
    it.setdefault("createdAt", at)
    it["id"] = it.get("id") or new_id("p")
    it["history"] = (it.get("history") or []) + [{"at": at, "by": by, "from": "archived", "to": "planned", "why": f"unarchived from {row.get('sourceSet')}"}]
    return norm_item(it)
