"""Build Studio's model (build-studio@1): plans and builds as one item with one status, their steps, the undo list, the
queue, and the archive row shape. Pure functions over the store document; no I/O (store.py reads and writes it).

The store document (plugins/build-studio/store.json; axf-data rows: build_studio_items + build_studio_steps):

    { $axf: "build-studio-store@1", rev, undo: [ { kind: plan|step, at, by, index, plan?, item } ], items: [ Item ],
      rules: [ Rule ], ruleUndo: [ … ], rulesSeeded: [ id ],         (the rules table: rules.py)
      apps: [ App ], appsSeeded: [ id ],                             (the app list: apps.py)
      control: { paused, why, by, at, cap?, capLog },               (the live brake: set_paused / set_cap / control)
      laneControl: { test: { paused, why, by, at } } }              (the test lane's own pause; its cap is contract.json's)

An Item is a plan and, once sent, the build it becomes (the same row, moved along by `status`):

    { id, kind: "plan", title, notes, status, type, app, priority, model, tags, scopes, emergency, queueRank,
      createdAt, updatedAt, statusAt, sentAt, startedAt, finishedAt, by,
      steps: [ { id, title, text, done, status, model, files, result, createdAt, updatedAt } ],   (model = a pick by hand; "" = the
                                                                                 build's pick, else the splitter's: step_model)
      build: { pipeline: { adapter, state, note, at }, branch, pr, prUrl, ci: { state, url, at }, fixPrs: [ … ], mergeQueue: … },
      history: [ { at, by, from, to, why } ] }

`type` (fix | feature | new-app) and `app` (framework, console, a plugin's or app's folder name, any short slug) say what
a plan is and what it is built in; blank = not said yet. A plan that has neither field yet (made before Dec 15 2026) is
backfilled when the store loads: the type from its title, the app from the files it touches (infer_type / infer_app).

Who may move the status is contract.json: `studio` (a person, REST, MCP, voice) and `pipeline` (the adapter's reports).

Lanes (contract.json → lanes): an item with `lane: "test"` was sent to the test lane. It moves through the same statuses
and the same pipeline, but in its own queue (`queue(doc, "test")`), under its own pause and fixed cap
(`control(doc, "test")`); nothing in the live line ever counts or offers it, and the other way round. A test build is
over at `built` (contract.json → lanes.test.ends: it holds no slot there and never lands), unless it was sent with
`land: true` (`testLand`, lanes.test.land): then it goes on to land like a live build and is over at landed or failed,
holding its slot until then (the happy-path drill: queued, split, steps, PR, CI green, merged). While it runs it carries
`testRun` (the id of its row in the test log); every change to it adds an event to that row (`_log`, written by the
store in the same write as the store document).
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
SLOTS_CFG = CONTROL["stepSlots"]
SLOTS_MIN = max(1, int(SLOTS_CFG["min"]))
SLOTS_MAX = max(SLOTS_MIN, int(SLOTS_CFG["max"]))
SLOTS = min(SLOTS_MAX, max(SLOTS_MIN, int(SLOTS_CFG["default"])))   # the default; the setting on the store wins (step_slots)
STEP_CAP_CFG = CONTROL["stepCap"]
STEP_CAP_MIN = max(1, int(STEP_CAP_CFG["min"]))
STEP_CAP_MAX = max(STEP_CAP_MIN, int(STEP_CAP_CFG["max"]))
STEP_CAP = min(STEP_CAP_MAX, max(STEP_CAP_MIN, int(STEP_CAP_CFG["default"])))   # minutes; the setting on the store wins (step_cap)
QLIMIT_CFG = CONTROL["queueLimit"]
QLIMIT_MIN = max(1, int(QLIMIT_CFG["min"]))
QLIMIT_MAX = max(QLIMIT_MIN, int(QLIMIT_CFG["max"]))
QLIMIT = min(QLIMIT_MAX, max(QLIMIT_MIN, int(QLIMIT_CFG["default"])))   # the default; the setting on the store wins (queue_limit)
QUEUE_FULL = "Queue full"   # how a send past the queue limit is refused (the page opens its Queue full pop-up on it)
LOOP_CFG = CONTROL["loopCheck"]
LOOP_KEYS = ("repeats", "errors", "stallMinutes")
LOOP = {k: min(int(LOOP_CFG[k]["max"]), max(int(LOOP_CFG[k]["min"]), int(LOOP_CFG[k]["default"]))) for k in LOOP_KEYS}
STARTS = set(CONTROL["starts"])
FIX_CAP = max(1, int(CONTROL.get("fixCap", 3)))
EMERGENCY_SLOTS = max(0, int((CONTROL.get("emergency") or {}).get("slots", 0)))   # extra live slots only emergency sends use
IN_PIPELINE = {s["id"] for s in CONTRACT["statuses"] if s["stage"] == "pipeline"}
LANES = [x["id"] for x in CONTRACT["lanes"]["list"]]
TEST = CONTRACT["lanes"]["test"]
TEST_CAP = max(1, int(TEST["cap"]))
TEST_FIX_CAP = max(1, int(TEST["fixCap"]))
TEST_ENDS = set(TEST["ends"])
STOP = CONTROL["stop"]
STOP_TO = tuple(STOP["to"])                    # where a stopped build goes back to (planned | pending)
STOP_NEVER = set(STOP["never"])                # in the pipeline but past pulling back (landing: the merge is under way)
TEST_LAND_ENDS = set(TEST["land"]["ends"])
TEST_LOG_SCHEMA = "build-studio-test-run@1"
TEST_LOG_EVENTS_MAX = 400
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
           "control": norm_control(d.get("control")),
           "laneControl": {"test": norm_pause((d.get("laneControl") or {}).get("test") if isinstance(d.get("laneControl"), dict) else None)}}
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
        "emergencyLane": bool(it.get("emergencyLane")) and status in IN_PIPELINE,
        "createdAt": at, "updatedAt": it.get("updatedAt") or at, "statusAt": it.get("statusAt") or at,
        "sentAt": it.get("sentAt") or "", "startedAt": it.get("startedAt") or "", "finishedAt": it.get("finishedAt") or "",
        "by": _text(it.get("by"), 120), "steps": [norm_step(s) for s in it.get("steps") or [] if isinstance(s, dict)],
        "build": it.get("build") if isinstance(it.get("build"), dict) else {}, "history": [h for h in it.get("history") or [] if isinstance(h, dict)][-HISTORY_MAX:],
        "lane": "test" if it.get("lane") == "test" else "", "testRun": _text(it.get("testRun"), 80) if it.get("lane") == "test" else "",
        "testRuns": max(0, int(it.get("testRuns") or 0)), "testLand": bool(it.get("testLand")) and it.get("lane") == "test",
    }
    item.pop("stop", None)
    if isinstance(it.get("stop"), dict) and status in IN_PIPELINE and it["stop"].get("to") in STOP_TO:   # a stop asked (recall)
        item["stop"] = {"to": it["stop"]["to"], "by": _text(it["stop"].get("by"), 120), "at": _text(it["stop"].get("at"), 40),
                        "why": _text(it["stop"].get("why"), 400), "from": _text(it["stop"].get("from"), 40)}
    return item


def lane_of(it: dict) -> str:
    """Which lane an item is in (contract.json → lanes): "test" for one sent to the test lane, else "live"."""
    return "test" if it.get("lane") == "test" else "live"


def lane_name(lane: Any) -> str:
    """A lane asked for by a caller; anything else is refused (an unknown lane never falls back to the live one)."""
    v = str(lane or "live").strip().lower()
    if v not in LANES:
        raise Refused(f"lane is one of {', '.join(LANES)}", "invalid")
    return v


def ends_of(it: dict) -> set[str]:
    """Where a test build is over (holds no slot, ends its test-log run): built for a plain test build, landed or failed
    for one sent with land: true (contract.json → lanes.test.land). Empty for a live build."""
    if lane_of(it) != "test":
        return set()
    return TEST_LAND_ENDS if it.get("testLand") else TEST_ENDS


def in_lane(doc: dict, lane: str = "live") -> list[dict]:
    return [it for it in doc["items"] if lane_of(it) == lane]


def active_in(doc: dict, lane: str = "live") -> list[dict]:
    """The builds that hold a slot in one lane: in the pipeline, and (test lane) not yet at one of its ends."""
    return [it for it in in_lane(doc, lane) if it["status"] in IN_PIPELINE and it["status"] not in ends_of(it)]


# ── the test log (contract.json → lanes.testLog): one row per run of a test build, events added as it moves ───────────

def _log(doc: dict, it: dict, kind: str, text: str = "", by: str = "", data: dict | None = None, *, start: bool = False,
         state: str = "") -> None:
    """Record one event on the test build's current run (a new run when `start`); `state` ends the run (built, failed,
    landed, recalled). Nothing for a live build. The store writes the rows with the store document (store.save)."""
    if lane_of(it) != "test" or not (start or it.get("testRun")):
        return   # a live build, or a test build whose run has ended: nothing to record
    at = now()
    if start:
        it["testRuns"] = int(it.get("testRuns") or 0) + 1
        it["testRun"] = f"{it['id']}-r{it['testRuns']}"
    ev = {"at": at, "by": _text(by, 120), "kind": kind, "text": _text(text, 1000), **({"data": data} if data else {})}
    doc.setdefault("_log", []).append({"run": it["testRun"], "build": it["id"], "title": it["title"], "start": start, "event": ev,
                                       "state": state, "at": at, "by": _text(by, 120), "steps": len(it["steps"])})
    if state:
        it["testRun"] = ""


def test_log_row(row: dict | None, entry: dict) -> dict:
    """A test-log row (build-studio-test-run@1) with one more event: a new row when the entry starts a run."""
    r = dict(row) if isinstance(row, dict) and not entry.get("start") else {
        "$axf": TEST_LOG_SCHEMA, "id": entry["run"], "build": entry["build"], "title": entry["title"], "lane": "test", "state": "running",
        "startedBy": entry["by"], "startedAt": entry["at"], "finishedAt": "", "steps": entry.get("steps", 0), "events": []}
    r["title"] = entry["title"]
    r["events"] = (list(r.get("events") or []) + [entry["event"]])[-TEST_LOG_EVENTS_MAX:]
    if entry.get("state"):
        r["state"], r["finishedAt"] = entry["state"], entry["at"]
    r["updatedAt"] = entry["at"]
    return r


CHECKS_MAX = 20


def _checks(v: Any) -> list[str]:
    """A step's own 'Done means' lines (the brief adds the contract's defaults after them): short, non-empty, no repeats."""
    out: list[str] = []
    for c in (v if isinstance(v, list) else []):
        t = _text(c, 300).strip()
        if t and t not in out:
            out.append(t)
    return out[:CHECKS_MAX]


AFTER_MAX = 20


def _after(v: Any) -> list[str]:
    """The steps a step waits for (their work, whatever the files): step ids the pipeline's splitter reported."""
    return list(dict.fromkeys(str(x)[:80] for x in (v if isinstance(v, list) else []) if isinstance(x, str) and x.strip()))[:AFTER_MAX]


def norm_step(s: dict) -> dict:
    at = s.get("createdAt") or now()
    done = bool(s.get("done"))
    status = s.get("status") if s.get("status") in STEP_STATUSES else ("done" if done else "todo")
    return {**s, "id": s.get("id") if isinstance(s.get("id"), str) and s.get("id") else new_id("s"), "title": _text(s.get("title"), TITLE_MAX) or "Untitled step",
            "text": _text(s.get("text")), "done": done or status == "done", "status": "done" if done and status == "todo" else status,
            "model": s.get("model") if s.get("model") in MODELS else "", "files": [str(f)[:300] for f in s.get("files") or []][:200],
            "filesFrom": "splitter" if s.get("filesFrom") == "splitter" else "plan", "after": _after(s.get("after")),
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
        st["filesFrom"] = "plan"   # a person listed them: the splitter never guesses over them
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


def queue(doc: dict, lane: str = "live") -> list[dict]:
    """One lane's queue in the order the pipeline takes it: emergency sends first, then by queue rank (when it was
    queued). The live queue never holds a test-lane build, and the other way round."""
    return sorted([it for it in in_lane(doc, lane) if it["status"] == "queued"], key=lambda it: (not it["emergency"], it["queueRank"]))


def _rank(doc: dict, front: bool, lane: str = "live") -> float:
    ranks = [it["queueRank"] for it in in_lane(doc, lane) if it["status"] == "queued"]
    if not ranks:
        return 0.0
    return (min(ranks) - 1) if front else (max(ranks) + 1)


def allowed_studio(status: str) -> list[str]:
    return list(STUDIO_MOVES.get(status, []))


def send(doc: dict, ref: Any, to: str, *, emergency: bool = False, by: str = "", why: str = "", lane: str = "live",
         land: bool = False, limit: Any = None) -> dict:
    """planned → pending | queued, pending → queued; `emergency` (queued only) puts it at the front of the queue.
    A send to the live queue that finds it full (queue_limit) is refused with QUEUE_FULL and nothing is queued; `limit`
    sets the queue limit to it first (logged), so "Raise and queue" is one write.
    `lane: "test"` (queued only) sends it to the test lane's queue instead of the live one (contract.json → lanes);
    `land: true` (test lane only) lets that test build land on main once CI is green (lanes.test.land)."""
    it = find(doc, ref)
    frm = it["status"]
    lane = lane_name(lane)
    if to not in ("pending", "queued"):
        raise Refused("send goes to pending or queued (recall brings it back to planned)", "invalid")
    if emergency and to != "queued":
        raise Refused("an emergency send goes straight to queued", "invalid")
    if lane == "test" and to != "queued":
        raise Refused("a send to the test lane goes straight to its queue (to: queued)", "invalid")
    if land and lane != "test":
        raise Refused("land goes with a send to the test lane (a live build always lands)", "invalid")
    if frm == "queued" and lane != lane_of(it):
        raise Refused(f"{it['title']!r} is already queued in the {lane_of(it)} lane: recall it first to move it to the {lane} lane", "conflict")
    if frm == to and not (to == "queued" and emergency and not it["emergency"]):
        raise Refused(f"{it['title']!r} is already {to}", "conflict")
    if frm != to and to not in allowed_studio(frm):
        raise Refused(f"{it['title']!r} is {frm}: it can go to {', '.join(allowed_studio(frm)) or 'nothing from here (only the pipeline moves it)'}", "conflict")
    if to == "queued" and not it["steps"]:
        raise Refused(f"{it['title']!r} has no steps: add at least one before queueing it", "invalid")
    if to == "queued" and frm != "queued" and lane == "live":
        if limit is not None:
            set_queue_limit(doc, limit, by=by, why=f"raised to queue {it['title']}")
        ql = queue_limit(doc)
        if ql["full"]:
            raise Refused(f"{QUEUE_FULL} ({ql['count']} of {ql['limit']}): {it['title']!r} was not queued. Raise the queue limit to queue it.", "conflict")
    at = now()
    it["status"], it["statusAt"], it["sentAt"] = to, at, at
    if frm != "queued":
        it["lane"] = "test" if lane == "test" else ""
        it["testLand"] = bool(land) and lane == "test"
    it["emergency"] = bool(emergency) if to == "queued" else False
    it["queueRank"] = _rank(doc, emergency, lane_of(it)) if to == "queued" and (frm != "queued" or emergency) else (it["queueRank"] if to == "queued" else 0.0)
    say = why or ("emergency: front of the queue" if emergency else ("sent to the test lane to land" if it["testLand"] else "sent to the test lane") if lane_of(it) == "test" and frm != "queued" else f"sent to {to}")
    _history(it, frm, to, by, say)
    if frm != "queued":
        _log(doc, it, "sent", say, by, {"steps": [s["title"] for s in it["steps"]], **({"land": True} if it["testLand"] else {})}, start=True)
    _touch(it)
    return it


def recall(doc: dict, ref: Any, to: str = "planned", *, by: str = "", why: str = "") -> dict:
    """Anything not started comes back (to planned, or queued → pending); a failed build is re-planned. A build the
    pipeline is running is asked to stop (`stop`, contract.json → pipelineControl.stop): it keeps its status and slot
    until the pipeline has stopped its runs and cleared what it left (PRs, branches, worktrees) and reports it back."""
    it = find(doc, ref)
    frm = it["status"]
    if to not in ("planned", "pending"):
        raise Refused("recall goes to planned or pending", "invalid")
    if frm == to:
        raise Refused(f"{it['title']!r} is already {to}", "conflict")
    if frm in IN_PIPELINE and frm not in ends_of(it):
        return ask_stop(doc, it, to, by=by, why=why)
    if frm in ends_of(it) and to == "planned":
        pass  # a test build is over at its ends (built when it never lands): it can be re-planned from any of them
    elif to not in allowed_studio(frm):
        raise Refused(f"{it['title']!r} is {STATUS[frm]['label'].lower()}: it has started, so only the pipeline moves it now", "conflict")
    at = now()
    it["status"], it["statusAt"], it["emergency"], it["queueRank"] = to, at, False, 0.0
    if to == "planned":
        it["sentAt"] = ""
    pipe = (it.get("build") or {}).get("pipeline")
    if pipe and frm == "queued":
        it["build"] = {**it["build"], "pipeline": {**pipe, "state": "recalled", "note": "Recalled before it started", "at": at}}
    _history(it, frm, to, by, why or f"recalled to {to}")
    if it.get("testRun"):
        _log(doc, it, "recalled", why or f"recalled to {to}", by, state="recalled")
    if to == "planned":
        it["lane"], it["testRun"], it["testLand"] = "", "", False
    _touch(it)
    return it


def ask_stop(doc: dict, it: dict, to: str = "planned", *, by: str = "", why: str = "") -> dict:
    """Ask the pipeline to stop a running build and bring it back to `to` (planned | pending). Nothing moves here: the
    build keeps its status and its slot (so nothing else starts on its files) until the pipeline reports it stopped
    (pipeline_report with status = stop.to). Refused while it is landing (the merge into main is under way)."""
    frm = it["status"]
    if frm in STOP_NEVER:
        raise Refused(f"{it['title']!r} is {STATUS[frm]['label'].lower()}: its PR is being merged into main, so it can't be pulled back now", "conflict")
    if to not in STOP_TO:
        raise Refused(f"a running build goes back to {' or '.join(STOP_TO)}", "invalid")
    if (it.get("stop") or {}).get("to") == to:
        raise Refused(f"{it['title']!r} is already being stopped (asked by {it['stop'].get('by') or 'someone'} at {it['stop'].get('at')})", "conflict")
    it["stop"] = {"to": to, "by": _text(by, 120), "at": now(), "why": _text(why, 400), "from": frm}
    say = why or f"stop asked: back to {to} once its runs are stopped and its PRs, branches and worktrees are gone"
    _history(it, frm, frm, by, say)
    _log(doc, it, "note", say, by)
    _touch(it)
    return it


def _stopped(doc: dict, it: dict, report: dict, by: str) -> dict:
    """The pipeline's report that a build asked to stop is stopped and cleared: back to stop.to with its steps to do,
    its PR, CI and fix PRs gone from the build (kept once in build.stopped: what it was and what was removed)."""
    stop, frm, at = it["stop"], it["status"], now()
    old = it.get("build") or {}
    done = report.get("stopped") if isinstance(report.get("stopped"), dict) else {}
    note = _text(report.get("note"), 400) or f"stopped and cleared: back to {stop['to']}"
    it["status"], it["statusAt"] = stop["to"], at
    it["emergency"], it["emergencyLane"], it["queueRank"], it["startedAt"], it["finishedAt"] = False, False, 0.0, "", ""
    if stop["to"] == "planned":
        it["sentAt"] = ""
    for st in it["steps"]:
        st["status"], st["done"], st["result"], st["updatedAt"] = "todo", False, "", at
        for k in ("runAt", "overtime", "kill", "watch", "stuck"):
            st.pop(k, None)
    it.pop("pr", None)
    it["build"] = {"stopped": {"at": at, "by": stop.get("by") or by, "from": frm, "to": stop["to"], "why": stop.get("why") or "",
                               "branch": _text(old.get("branch"), 200),
                               "pr": (old.get("pr") or {}).get("number"),
                               "fixPrs": [x.get("number") for x in old.get("fixPrs") or [] if isinstance(x.get("number"), int)],
                               **{k: [_text(x, 300) for x in done.get(k) or []][:50] for k in ("stoppedRuns", "closed", "removed") if done.get(k)},
                               "note": note}}
    it.pop("stop", None)
    _history(it, frm, stop["to"], by, note)
    if it.get("testRun"):
        _log(doc, it, "recalled", note, by, {"from": frm, **({k: done[k] for k in ("stoppedRuns", "closed", "removed") if done.get(k)})}, state="recalled")
    if stop["to"] == "planned":
        it["lane"], it["testRun"], it["testLand"] = "", "", False
    _touch(it)
    return it


def nudge_queue(doc: dict, ref: Any, delta: int) -> dict:
    """One place earlier (-1) or later (1) in the queue (emergency sends stay ahead of the rest)."""
    it = find(doc, ref)
    if it["status"] != "queued":
        raise Refused(f"{it['title']!r} is not queued", "conflict")
    q = [x for x in queue(doc, lane_of(it)) if x["emergency"] == it["emergency"]]
    i = next(n for n, x in enumerate(q) if x["id"] == it["id"])
    j = i + (1 if delta > 0 else -1)
    if not 0 <= j < len(q):
        return it
    it["queueRank"], q[j]["queueRank"] = q[j]["queueRank"], it["queueRank"]
    if it["queueRank"] == q[j]["queueRank"]:
        it["queueRank"] += 0.5 if delta > 0 else -0.5
    _touch(it)
    return it


def queue_places(doc: dict, ref: Any) -> dict:
    """Where a queued build sits and the places it may take (1-based, in its lane's whole queue): emergency sends stay
    ahead of the rest, so a build moves only inside its own group. {place, size, first, last}."""
    it = find(doc, ref)
    if it["status"] != "queued":
        raise Refused(f"{it['title']!r} is {it['status']}: only a queued build moves in the queue (one that has started can't)", "conflict")
    q = queue(doc, lane_of(it))
    ems = sum(1 for x in q if x["emergency"])
    first, last = (1, ems) if it["emergency"] else (ems + 1, len(q))
    return {"place": next(n for n, x in enumerate(q, 1) if x["id"] == it["id"]), "size": len(q), "first": first, "last": last}


def move_queue(doc: dict, ref: Any, place: Any = None, *, to: str = "", delta: int = 0, by: str = "") -> dict:
    """Move a queued build to a place in its lane's queue: `place` (1 to N), `to` front | back (of its group: emergency
    sends stay ahead), or `delta` -1 | 1. The others shift; the pipeline takes them in the new order (queue). Logged on
    the build's history (who, when, from place, to place)."""
    it = find(doc, ref)
    pl = queue_places(doc, it["id"])
    if to:
        if to not in ("front", "back"):
            raise Refused("to is front or back", "invalid")
        want = pl["first"] if to == "front" else pl["last"]
    elif delta:
        want = pl["place"] + (1 if delta > 0 else -1)
    else:
        want = _range_value(place, 1, max(1, pl["size"]))
        if want is None:
            raise Refused(f"place is a whole number from 1 to {pl['size']} (the builds in the queue)", "invalid")
    if not pl["first"] <= want <= pl["last"]:
        if delta:
            return it
        raise Refused(f"{it['title']!r} can take places {pl['first']} to {pl['last']}: " + ("emergency sends stay ahead of the rest" if not it["emergency"] else "an emergency send stays ahead of the rest"), "conflict")
    if want == pl["place"]:
        return it
    q = [x for x in queue(doc, lane_of(it)) if x["id"] != it["id"]]
    q.insert(want - 1, it)
    for n, x in enumerate(q):   # one clean rank per place, in the new order
        x["queueRank"] = float(n)
    _history(it, "queued", "queued", by, f"queue place {pl['place']} → {want}")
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


def _slots_value(v: Any) -> int | None:
    """A stored or asked-for number of step slots as a whole number in contract.json's range; None when it isn't one."""
    if isinstance(v, bool):
        return None
    try:
        n = int(str(v).strip()) if not isinstance(v, int) else v
    except (TypeError, ValueError):
        return None
    return n if SLOTS_MIN <= n <= SLOTS_MAX else None


def _cap_log(v: Any, value: Any = None, default: int = CAP) -> list[dict]:
    value = value or _cap_value
    out = []
    for e in v if isinstance(v, list) else []:
        if isinstance(e, dict) and value(e.get("to")) is not None:
            out.append({"from": value(e.get("from")) or default, "to": value(e.get("to")), "by": _text(e.get("by"), 120),
                        "at": _text(e.get("at"), 40), "why": _text(e.get("why"), 400)})
    return out[-CAP_LOG_MAX:]


def norm_control(c: Any) -> dict:
    c = c if isinstance(c, dict) else {}
    out = {"paused": bool(c.get("paused")), "why": _text(c.get("why"), 400), "by": _text(c.get("by"), 120), "at": _text(c.get("at"), 40)}
    if _cap_value(c.get("cap")) is not None:   # unset = contract.json's default
        out["cap"] = _cap_value(c.get("cap"))
    out["capLog"] = _cap_log(c.get("capLog"))
    if _slots_value(c.get("stepSlots")) is not None:   # unset = contract.json's default
        out["stepSlots"] = _slots_value(c.get("stepSlots"))
    out["stepSlotsLog"] = _cap_log(c.get("stepSlotsLog"), _slots_value, SLOTS)
    if _step_cap_value(c.get("stepCap")) is not None:   # unset = contract.json's default
        out["stepCap"] = _step_cap_value(c.get("stepCap"))
    out["stepCapLog"] = _cap_log(c.get("stepCapLog"), _step_cap_value, STEP_CAP)
    lc = c.get("loopCheck") if isinstance(c.get("loopCheck"), dict) else {}
    out["loopCheck"] = {k: _loop_value(k, lc[k]) for k in LOOP_KEYS if _loop_value(k, lc.get(k)) is not None}
    out["loopCheckLog"] = _loop_log(c.get("loopCheckLog"))
    if _qlimit_value(c.get("queueLimit")) is not None:   # unset = contract.json's default
        out["queueLimit"] = _qlimit_value(c.get("queueLimit"))
    out["queueLimitLog"] = _cap_log(c.get("queueLimitLog"), _qlimit_value, QLIMIT)
    return out


def step_runs(doc: dict) -> list[dict]:
    """Every step run going now, across every build in the pipeline (both lanes): a step reported `running` (its
    jam-fix tries included: one run at a time per step). Oldest first: {id, title, lane, step, stepTitle, n, since, model, result}."""
    out = []
    for it in doc["items"]:
        if it["status"] not in IN_PIPELINE:
            continue
        for n, st in enumerate(it.get("steps") or [], 1):
            if st.get("status") == "running":
                out.append({"id": it["id"], "title": it["title"], "lane": lane_of(it), "step": st["id"], "stepTitle": st.get("title") or "",
                            "n": n, "since": st.get("runAt") or st.get("updatedAt") or "", "model": step_model(it, st)["model"], "result": _text(st.get("result"), 300)})
    return sorted(out, key=lambda r: r["since"])


def step_slots(doc: dict, item_id: str = "") -> dict:
    """The step slots (contract.json → pipelineControl.stepSlots): `total` = the Build Studio setting (else the default),
    `used` = step runs going now across every build and lane, `free`, `over` (lowered under what runs: nothing new starts
    until enough finish), and `slots` = one row per slot, what is in it ({slot, id, title, lane, step, stepTitle, n, since,
    model, result}) or {slot, empty: true}; plus the range, the default and the change log. With `item_id` also what
    that build may take (contract.json → pipelineControl.stepSlots.order): `ahead` (slots_ahead), `reserved` (their due
    steps) and `freeFor` = free minus reserved."""
    c = norm_control(doc.get("control"))
    total = c.get("stepSlots", SLOTS)
    runs = step_runs(doc)
    rows = [{"slot": i, **r} for i, r in enumerate(runs, 1)] + [{"slot": i, "empty": True} for i in range(len(runs) + 1, total + 1)]
    out = {"total": total, "default": SLOTS, "min": SLOTS_MIN, "max": SLOTS_MAX, "used": len(runs), "free": max(0, total - len(runs)),
           "over": len(runs) > total, "slots": rows, "log": c["stepSlotsLog"]}
    if item_id:   # what this build may take: the free slots left once the builds ahead of it have taken theirs
        ahead = slots_ahead(doc, item_id)
        out |= {"id": item_id, "ahead": ahead, "reserved": sum(a["due"] for a in ahead), "freeFor": max(0, out["free"] - sum(a["due"] for a in ahead))}
    return out


def slots_ahead(doc: dict, item_id: str) -> list[dict]:
    """The builds ahead of one build in line (_order: an emergency send first, then the one that started first) that
    have steps due to start now: building, not asked to stop, with `todo` steps in their current group (due_steps) that
    nothing else holds (step_waits). Each gets a step slot before this build may take one, so the first build in line
    gets slots first and a later build takes only what is left. [{id, title, due, steps}]."""
    rank = _order(doc)
    me = find(doc, item_id)
    out = []
    for o in sorted((o for lane in LANES for o in active_in(doc, lane)), key=lambda o: rank[o["id"]]):
        if o["id"] == me["id"] or rank[o["id"]] >= rank[me["id"]] or o["status"] != "building" or o.get("stop"):
            continue
        todo = [s["id"] for s in due_steps(o) if (s.get("status") or "todo") == "todo"]
        held = {w["step"] for w in step_waits(doc, o["id"], todo)} if todo else set()
        todo = [x for x in todo if x not in held]
        if todo:
            out.append({"id": o["id"], "title": o["title"], "due": len(todo), "steps": todo})
    return out


def norm_pause(c: Any) -> dict:
    c = c if isinstance(c, dict) else {}
    return {"paused": bool(c.get("paused")), "why": _text(c.get("why"), 400), "by": _text(c.get("by"), 120), "at": _text(c.get("at"), 40)}


def control(doc: dict, lane: str = "live") -> dict:
    """One lane's brake as the page and the pipeline see it: paused (who, when, why), the cap with its range and change
    log, how many of that lane's builds are in the pipeline now and how many more may start (`room`). Live: the cap is
    the Build Studio setting (else contract.json's default), read on every pass. Test lane: its own pause and the fixed
    cap in contract.json → lanes.test; a test build at one of its ends (built) holds no slot. Lanes never share a slot."""
    if lane == "test":
        c = norm_pause((doc.get("laneControl") or {}).get("test"))
        active = len(active_in(doc, "test"))
        room = 0 if c["paused"] else max(0, TEST_CAP - active)
        return {**c, "lane": "test", "cap": TEST_CAP, "capDefault": TEST_CAP, "capMin": TEST_CAP, "capMax": TEST_CAP, "capLog": [],
                "fixCap": TEST_FIX_CAP, "active": active, "room": room, "stepSlots": step_slots(doc), "stepCap": step_cap(doc), "loopCheck": loop_check(doc),
                "startable": len(_pick(doc, "test", room, room)[0]), "held": _pick(doc, "test", 10 ** 6, 10 ** 6)[1]}
    c = norm_control(doc.get("control"))
    cap = c.pop("cap", CAP)
    log = c.pop("capLog")
    c.pop("stepSlots", None), c.pop("stepSlotsLog", None)   # shown whole as `stepSlots` (step_slots)
    for k in ("stepCap", "stepCapLog", "loopCheck", "loopCheckLog", "queueLimit", "queueLimitLog"):
        c.pop(k, None)   # shown whole as `stepCap`, `loopCheck` and `queueLimit` (step_cap, loop_check, queue_limit)
    running = active_in(doc, "live")
    active = len(running)
    room = 0 if c["paused"] else max(0, cap - active)
    em_room = 0 if c["paused"] else max(0, cap + EMERGENCY_SLOTS - active)
    return {**c, "lane": "live", "cap": cap, "capDefault": CAP, "capMin": CAP_MIN, "capMax": CAP_MAX, "capLog": log, "fixCap": FIX_CAP,
            "active": active, "room": room, "stepSlots": step_slots(doc), "stepCap": step_cap(doc), "loopCheck": loop_check(doc), "queueLimit": queue_limit(doc),
            "emergencySlots": EMERGENCY_SLOTS,
            "emergencyActive": sum(1 for it in running if it.get("emergencyLane")), "emergencyRoom": em_room,
            "startable": len(_pick(doc, "live", room, em_room)[0]), "held": _pick(doc, "live", 10 ** 6, 10 ** 6)[1]}


# ── two builds fighting over the same files (contract.json → pipelineControl.sameFiles) ──────────────────────────────

def lands(it: dict) -> bool:
    """Whether a build ends up on main: every live build, and a test build sent with land: true. Only these can fight
    over files (a plain test build never lands, so it never holds a file and is never held)."""
    return lane_of(it) == "live" or bool(it.get("testLand"))


def files_of(it: dict) -> set[str]:
    """The files a build touches as far as Build Studio knows: every step's listed files (the plan's, then what each
    step reported) and every fix PR's `touches`. Empty = it can't tell (no step lists a file yet)."""
    fs = {f for s in it.get("steps") or [] for f in s.get("files") or [] if f}
    fs |= {f for fx in (it.get("build") or {}).get("fixPrs") or [] for f in fx.get("touches") or [] if f}
    return fs


def holders(doc: dict, but: str = "") -> list[tuple[dict, set[str]]]:
    """The builds in the pipeline (any lane) that land and list files: each holds its files until it is over."""
    return [(it, files_of(it)) for lane in LANES for it in active_in(doc, lane)
            if it["id"] != but and lands(it) and files_of(it)]


def _clash(fs: set[str], claimed: list[tuple[dict, set[str]]]) -> list[dict]:
    return [{"id": o["id"], "title": o["title"], "status": o["status"], "files": sorted(common(fs, ofs))[:20]} for o, ofs in claimed if common(fs, ofs)]


def _pick(doc: dict, lane: str, room: int, em_room: int, limit: int | None = None) -> tuple[list[dict], list[dict]]:
    """The queued builds that may start now in one lane (queue order, under `room` / the emergency lane's `em_room`),
    and the ones held because they would fight over files: a build that lists a file a build in the pipeline (or a
    build held ahead of it in the queue) also lists waits, and the next build that touches none of them goes past it.
    A held build keeps its place: it is first again the moment the build it waits on is over. Emergency sends and
    builds that list no files are never held (the merge-conflict fix catches what slips through)."""
    claimed = holders(doc)
    out: list[dict] = []
    held: list[dict] = []
    for it in queue(doc, lane):
        if limit is not None and len(out) >= max(0, limit):
            break
        fs = files_of(it) if lands(it) else set()
        clash = _clash(fs, claimed) if fs and not it["emergency"] else []
        if clash:
            held.append({"id": it["id"], "title": it["title"], "waitingOn": clash,
                         "why": "same files as " + ", ".join(f"{c['title']!r} ({', '.join(c['files'][:3])})" for c in clash)})
            claimed.append((it, fs))   # it keeps its files: a later build touching them waits behind it, never jumps it
            continue
        if room > 0:
            room -= 1
        elif it["emergency"] and em_room > 0:
            pass
        else:
            break
        em_room -= 1
        out.append(it)
        if fs:
            claimed.append((it, fs))
    return out, held


# ── two step runs on the same files (contract.json → pipelineControl.stepFiles) ──────────────────────────────────────

FILES_TAKEN = "a step on the same files is running or due first"   # how a step start that would share files is refused
SLOTS_AHEAD = "the free step slots go to builds ahead in line first"   # how a later build's step start past what is left is refused


def _order(doc: dict) -> dict[str, tuple]:
    """Where each build stands in the pipeline: an emergency send first, then the one that started first (then the
    store's order, so two builds never tie)."""
    return {it["id"]: (not it.get("emergency"), it.get("startedAt") or "~", n) for n, it in enumerate(doc["items"])}


def due_steps(it: dict) -> list[dict]:
    """The steps of a build that run now or are next: its running steps, and the `todo` steps of its current group
    (the first group with a step not done or skipped; none while a step in it has failed). What the runner would start."""
    steps = it.get("steps") or []
    by_id = {s["id"]: s for s in steps}
    running = [s for s in steps if s.get("status") == "running"]
    for g in parallel_groups(steps):
        sts = [by_id[x] for x in g if x in by_id]
        if all(s.get("status") in ("done", "skipped") for s in sts):
            continue
        if any(s.get("status") == "failed" for s in sts):
            return running
        return running + [s for s in sts if (s.get("status") or "todo") == "todo"]
    return running


def step_waits(doc: dict, item_id: str, step_ids: list[str], files: dict[str, list[str]] | None = None) -> list[dict]:
    """The steps of a build that may not start now because a run on the same files is going or due first: two step
    runs never touch the same file at once, and steps on the same files run one after another, in order. A step waits
    on (1) a running step that lists a file it lists (or a folder holding it), in any build that lands (its own
    included), (2) a step of a build ahead of it (_order) that is due now (due_steps) and meets its files, so a later
    build never jumps an earlier one on the same files, and (3) a step listed before it in the same start that meets
    its files. A step that lists no files can't be told and is never held (its build's groups already run it alone).
    A test build that never lands holds nothing and is never held. `files` = {step id: files} a start report lists with
    it (they count instead of the step's own). [] = every step may start.
    Each wait: {step, title, waitingOn: [{id, title, step, stepTitle, status, files}]}."""
    it = find(doc, item_id)
    if not lands(it):
        return []
    mine = {s["id"]: s for s in it.get("steps") or []}
    rank = _order(doc)
    others = [o for lane in LANES for o in active_in(doc, lane) if o["id"] != it["id"] and lands(o)]
    out: list[dict] = []
    starting: list[dict] = []
    for sid in step_ids:
        st = mine.get(sid)
        if st and files and isinstance(files.get(sid), list):
            st = {**st, "files": [str(f) for f in files[sid] if str(f).strip()]}
        if not st or not st.get("files"):
            continue
        fs = set(st["files"])
        on: list[tuple[dict, dict]] = [(it, s) for s in it.get("steps") or [] if s["id"] != sid and s.get("status") == "running"]
        for o in others:
            on += [(o, s) for s in (due_steps(o) if rank[o["id"]] < rank[it["id"]] and not o.get("stop") else [s for s in o.get("steps") or [] if s.get("status") == "running"])]
        on += [(it, s) for s in starting]
        hits = [{"id": o["id"], "title": o["title"], "step": s["id"], "stepTitle": s.get("title") or "", "status": s.get("status") or "todo",
                 "files": sorted(common(fs, s.get("files") or []))[:20]} for o, s in on if s.get("files") and common(fs, s["files"])]
        if hits:
            out.append({"step": sid, "title": st.get("title") or "", "waitingOn": hits})
        else:
            starting.append(st)
    return out


def waits_text(w: dict) -> str:
    """One wait (step_waits) in plain words."""
    return f"step {w['title'] or w['step']!r} waits for " + ", ".join(
        f"{x['stepTitle'] or x['step']!r} of {x['title']!r} ({x['status']}; {', '.join(x['files'][:3])})" for x in w["waitingOn"][:3])


def take(doc: dict, lane: str = "live", limit: int = 1) -> list[dict]:
    """The queued builds the pipeline may start now in one lane, in queue order: up to `room` under builds at once, and
    (live only) an emergency send that finds every slot full still starts in the emergency lane (contract.json →
    pipelineControl.emergency.slots extra slots past the cap, for emergency sends only). A plain build behind a full
    line waits; a build that would fight a running one over the same files is held and the next one goes (_pick)."""
    c = control(doc, lane)
    return _pick(doc, lane, c["room"], c.get("emergencyRoom", c["room"]), limit)[0]


def set_paused(doc: dict, paused: bool, *, by: str = "", why: str = "", lane: str = "live") -> dict:
    """Pause or resume one lane. Pausing stops new builds starting there; builds already started carry on reporting.
    The live cap and its log are kept; pausing one lane never touches the other."""
    if lane_name(lane) == "test":
        doc.setdefault("laneControl", {})["test"] = {"paused": bool(paused), "why": _text(why, 400), "by": _text(by, 120), "at": now()}
        return control(doc, "test")
    keep = norm_control(doc.get("control"))
    doc["control"] = {**{k: keep[k] for k in ("cap", "capLog", "stepSlots", "stepSlotsLog", "stepCap", "stepCapLog", "loopCheck", "loopCheckLog", "queueLimit", "queueLimitLog") if k in keep},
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


def set_step_slots(doc: dict, slots: Any, *, by: str = "", why: str = "") -> dict:
    """How many step runs may go at once across every build (contract.json → pipelineControl.stepSlots's range).
    Lowering it never stops a running step: nothing new starts until enough finish. Every change is logged."""
    n = _slots_value(slots)
    if n is None:
        raise Refused(f"step slots is a whole number from {SLOTS_MIN} to {SLOTS_MAX}", "invalid")
    c = norm_control(doc.get("control"))
    old = c.get("stepSlots", SLOTS)
    if n != old:
        c["stepSlotsLog"] = (c["stepSlotsLog"] + [{"from": old, "to": n, "by": _text(by, 120), "at": now(), "why": _text(why, 400)}])[-CAP_LOG_MAX:]
    c["stepSlots"] = n
    doc["control"] = c
    return control(doc)


# ── the queue limit (contract.json → pipelineControl.queueLimit) ───────────────────────────────────────────────────

def _qlimit_value(v: Any) -> int | None:
    """A stored or asked-for queue limit, in contract.json's range; None when it isn't one."""
    return _range_value(v, QLIMIT_MIN, QLIMIT_MAX)


def queue_limit(doc: dict) -> dict:
    """The live queue's limit as the page reads it: {limit, default, min, max, choices, log, count (builds queued now),
    full (count at or over the limit: a new send is refused), room}."""
    c = norm_control(doc.get("control"))
    n = c.get("queueLimit", QLIMIT)
    count = len(queue(doc, "live"))
    return {"limit": n, "default": QLIMIT, "min": QLIMIT_MIN, "max": QLIMIT_MAX,
            "choices": [int(x) for x in QLIMIT_CFG.get("choices") or [] if _qlimit_value(x) is not None],
            "log": c["queueLimitLog"], "count": count, "full": count >= n, "room": max(0, n - count)}


def set_queue_limit(doc: dict, limit: Any, *, by: str = "", why: str = "") -> dict:
    """How many builds may sit in the live queue at once (contract.json → pipelineControl.queueLimit's range). Lowering
    it never unqueues a build: new sends wait until the queue is under it. Every change is logged: who, when, from, to."""
    n = _qlimit_value(limit)
    if n is None:
        raise Refused(f"the queue limit is a whole number from {QLIMIT_MIN} to {QLIMIT_MAX}", "invalid")
    c = norm_control(doc.get("control"))
    old = c.get("queueLimit", QLIMIT)
    if n != old:
        c["queueLimitLog"] = (c["queueLimitLog"] + [{"from": old, "to": n, "by": _text(by, 120), "at": now(), "why": _text(why, 400)}])[-CAP_LOG_MAX:]
    c["queueLimit"] = n
    doc["control"] = c
    return control(doc)


# ── the step time cap and the loop check (contract.json → pipelineControl.stepCap, loopCheck) ────────────────────────
#
# Brett, Dec 18 2026: "I don't want to kill it unless it's like stuck in some kind of nasty loop." A step past the cap is
# only marked and asked about (a pop-up on his phone: Kill it / Keep going; no answer = it keeps running). A step is
# stopped on its own only when the loop check finds it stuck. Stopping is the step's `kill` (what the pipeline reads:
# it stops the run and reports the step failed, and the step takes its normal fix or retry path).
#
# On a running step:  runAt      when this run started (the report that moved it to running)
#                     overtime   {since, asks, askedAt, nextAt, answer: "" | keep | kill, answeredBy, answeredAt, popup}
#                     watch      {last, repeats, error, errors, progress, progressAt}   what the loop check has seen
#                     kill       {reason: asked | loop, what, by, at, via}               asked to stop, until it stops
# On any step:        stuck      {what, at}   'Stuck in a loop' and what it kept repeating (cleared when it runs again)
#
# Anything the page or Brett's phone must hear about is put on doc["_notify"] ({kind: ask | loop | kill, …}); the
# server takes it off after the write and raises the pop-up (popup@1) or tells the pipeline (no I/O here).

KILL_REASONS = ("asked", "loop")


def _range_value(v: Any, lo: int, hi: int) -> int | None:
    if isinstance(v, bool):
        return None
    try:
        n = int(str(v).strip()) if not isinstance(v, int) else v
    except (TypeError, ValueError):
        return None
    return n if lo <= n <= hi else None


def _step_cap_value(v: Any) -> int | None:
    """A stored or asked-for step time cap in minutes, in contract.json's range; None when it isn't one."""
    return _range_value(v, STEP_CAP_MIN, STEP_CAP_MAX)


def _loop_value(key: str, v: Any) -> int | None:
    """One loop-check limit (repeats, errors, stallMinutes) in contract.json's range; None when it isn't one."""
    if key not in LOOP_KEYS:
        return None
    return _range_value(v, int(LOOP_CFG[key]["min"]), int(LOOP_CFG[key]["max"]))


def _loop_log(v: Any) -> list[dict]:
    out = []
    for e in v if isinstance(v, list) else []:
        if isinstance(e, dict) and e.get("limit") in LOOP_KEYS and _loop_value(e["limit"], e.get("to")) is not None:
            out.append({"limit": e["limit"], "from": _loop_value(e["limit"], e.get("from")) or LOOP[e["limit"]], "to": _loop_value(e["limit"], e["to"]),
                        "by": _text(e.get("by"), 120), "at": _text(e.get("at"), 40), "why": _text(e.get("why"), 400)})
    return out[-CAP_LOG_MAX:]


def step_cap(doc: dict) -> dict:
    """The step time cap as the page reads it: {minutes, default, min, max, choices, log, over: [over_time rows]}."""
    c = norm_control(doc.get("control"))
    return {"minutes": c.get("stepCap", STEP_CAP), "default": STEP_CAP, "min": STEP_CAP_MIN, "max": STEP_CAP_MAX,
            "choices": [int(x) for x in STEP_CAP_CFG.get("choices") or [] if _step_cap_value(x) is not None], "log": c["stepCapLog"], "over": over_time(doc)}


def loop_check(doc: dict) -> dict:
    """The loop check's limits as the page reads them: {repeats, errors, stallMinutes, limits: {key: {label, default,
    min, max, choices}}, log, stuck: [steps marked stuck in a loop]}."""
    c = norm_control(doc.get("control"))
    vals = {k: c["loopCheck"].get(k, LOOP[k]) for k in LOOP_KEYS}
    limits = {k: {"label": LOOP_CFG[k].get("label") or k, "default": LOOP[k], "min": int(LOOP_CFG[k]["min"]), "max": int(LOOP_CFG[k]["max"]),
                  "choices": [int(x) for x in LOOP_CFG[k].get("choices") or [] if _loop_value(k, x) is not None]} for k in LOOP_KEYS}
    stuck = [{"id": it["id"], "title": it["title"], "step": st["id"], "n": n, "stepTitle": st["title"], **st["stuck"]}
             for it in doc["items"] for n, st in enumerate(it.get("steps") or [], 1) if isinstance(st.get("stuck"), dict)]
    return {**vals, "limits": limits, "log": c["loopCheckLog"], "stuck": stuck}


def set_step_cap(doc: dict, minutes: Any, *, by: str = "", why: str = "") -> dict:
    """How long a step may run before Brett is asked about it (minutes, contract.json → pipelineControl.stepCap's
    range). A step already asked about is asked again on its own schedule (a cap after his last answer). Logged."""
    n = _step_cap_value(minutes)
    if n is None:
        raise Refused(f"the step time cap is a whole number of minutes from {STEP_CAP_MIN} to {STEP_CAP_MAX}", "invalid")
    c = norm_control(doc.get("control"))
    old = c.get("stepCap", STEP_CAP)
    if n != old:
        c["stepCapLog"] = (c["stepCapLog"] + [{"from": old, "to": n, "by": _text(by, 120), "at": now(), "why": _text(why, 400)}])[-CAP_LOG_MAX:]
    c["stepCap"] = n
    doc["control"] = c
    return control(doc)


def set_loop_check(doc: dict, patch: Any, *, by: str = "", why: str = "") -> dict:
    """Change one or more loop-check limits: {repeats?, errors?, stallMinutes?} (contract.json → pipelineControl.loopCheck
    ranges). Refused whole when any is outside its range. Every changed limit is logged (which, from, to, who, when)."""
    if not isinstance(patch, dict) or not any(k in patch for k in LOOP_KEYS):
        raise Refused(f"say which loop-check limit to set: {', '.join(LOOP_KEYS)}", "invalid")
    c = norm_control(doc.get("control"))
    new = {}
    for k in LOOP_KEYS:
        if k in patch:
            n = _loop_value(k, patch[k])
            if n is None:
                raise Refused(f"the loop check's {LOOP_CFG[k].get('label') or k} is a whole number from {LOOP_CFG[k]['min']} to {LOOP_CFG[k]['max']}", "invalid")
            new[k] = n
    at = now()
    for k, n in new.items():
        old = c["loopCheck"].get(k, LOOP[k])
        if n != old:
            c["loopCheckLog"] = (c["loopCheckLog"] + [{"limit": k, "from": old, "to": n, "by": _text(by, 120), "at": at, "why": _text(why, 400)}])[-CAP_LOG_MAX:]
        c["loopCheck"][k] = n
    doc["control"] = c
    return control(doc)


def _ms(iso: Any) -> float | None:
    try:
        return datetime.fromisoformat(str(iso).replace("Z", "+00:00")).timestamp() * 1000
    except (TypeError, ValueError):
        return None


def _iso(ms: float) -> str:
    return datetime.fromtimestamp(ms / 1000, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _mins(ms: float) -> int:
    return max(0, int(ms // 60000))


def ran_for(st: dict, at_ms: float | None = None) -> float:
    """How long a running step's current run has gone (ms): from runAt (else its last change)."""
    start = _ms(st.get("runAt")) or _ms(st.get("updatedAt"))
    t = at_ms if at_ms is not None else _ms(now())
    return max(0.0, (t or 0) - (start or t or 0))


def over_time(doc: dict, at_ms: float | None = None) -> list[dict]:
    """Every running step past the step time cap (or already marked over time by the clock's pass): {id, title, step, n,
    stepTitle, runAt, minutes, cap, asks, answer, kill}."""
    cap = norm_control(doc.get("control")).get("stepCap", STEP_CAP)
    out = []
    for it in doc["items"]:
        if it["status"] not in IN_PIPELINE:
            continue
        for n, st in enumerate(it.get("steps") or [], 1):
            if st.get("status") == "running" and (isinstance(st.get("overtime"), dict) or ran_for(st, at_ms) >= cap * 60000):
                ot = st.get("overtime") or {}
                out.append({"id": it["id"], "title": it["title"], "step": st["id"], "n": n, "stepTitle": st.get("title") or "", "runAt": st.get("runAt") or st.get("updatedAt") or "",
                            "minutes": _mins(ran_for(st, at_ms)), "cap": cap, "asks": int(ot.get("asks") or 0), "askedAt": ot.get("askedAt") or "", "answer": ot.get("answer") or "",
                            **({"kill": st["kill"]} if isinstance(st.get("kill"), dict) else {})})
    return out


def _notify(doc: dict, kind: str, it: dict, st: dict, **extra: Any) -> None:
    n = next((i for i, x in enumerate(it.get("steps") or [], 1) if x["id"] == st["id"]), 0)
    doc.setdefault("_notify", []).append({"kind": kind, "id": it["id"], "title": it["title"], "step": st["id"], "n": n, "stepTitle": st.get("title") or "", **extra})


def _step_line(it: dict, st: dict, by: str, text: str) -> None:
    """One line in the build's history (and its test-log run) about one step: logged who / when / what."""
    _history(it, it["status"], it["status"], by, text)


def _running_step(doc: dict, ref: Any, step: Any) -> tuple[dict, dict, int]:
    it = find(doc, ref)
    i, st = find_step(it, step)
    if it["status"] not in IN_PIPELINE or st.get("status") != "running":
        raise Refused(f"step {i + 1} of {it['title']!r} isn't running", "conflict")
    return it, st, i + 1


def step_kill(doc: dict, ref: Any, step: Any, *, by: str = "", why: str = "", via: str = "", reason: str = "asked", what: str = "") -> dict:
    """Ask the pipeline to stop one running step (Kill it): the step's `kill`, which the pipeline reads; it stops the
    run and reports the step failed, and the step takes its normal fix or retry path. Refused when it isn't running or
    is already being stopped."""
    it, st, n = _running_step(doc, ref, step)
    if isinstance(st.get("kill"), dict):
        raise Refused(f"step {n} of {it['title']!r} is already being stopped (asked by {st['kill'].get('by') or 'someone'} at {st['kill'].get('at')})", "conflict")
    at = now()
    reason = reason if reason in KILL_REASONS else "asked"
    st["kill"] = {"reason": reason, "what": _text(what or why, 400), "by": _text(by, 120), "at": at, "via": _text(via, 40)}
    if reason == "asked" and isinstance(st.get("overtime"), dict):
        st["overtime"] = {**st["overtime"], "answer": "kill", "answeredBy": _text(by, 120), "answeredAt": at}
    mins = _mins(ran_for(st))
    say = (f"step {n} ({st['title']}) stopped: stuck in a loop: {_text(what, 300)}" if reason == "loop"
           else f"step {n} ({st['title']}) asked to stop after {mins} min{': ' + _text(why, 300) if why else ''}")
    _step_line(it, st, by, say)
    _log(doc, it, "step", say, by, {"id": st["id"], "kill": reason})
    _notify(doc, "kill", it, st, reason=reason, what=_text(what or why, 400), minutes=mins, by=_text(by, 120))
    _touch(it)
    return it


def step_keep(doc: dict, ref: Any, step: Any, *, by: str = "", via: str = "") -> dict:
    """Keep going: let a step that is over its time cap run, and ask again after another cap's worth of time."""
    it, st, n = _running_step(doc, ref, step)
    cap = norm_control(doc.get("control")).get("stepCap", STEP_CAP)
    if ran_for(st) < cap * 60000 and not isinstance(st.get("overtime"), dict):
        raise Refused(f"step {n} of {it['title']!r} has run {_mins(ran_for(st))} min, under the {cap} min cap: nothing to keep going", "conflict")
    if isinstance(st.get("kill"), dict):
        raise Refused(f"step {n} of {it['title']!r} is already being stopped", "conflict")
    at = now()
    ot = st.get("overtime") if isinstance(st.get("overtime"), dict) else {"since": at, "asks": 0}
    st["overtime"] = {**ot, "answer": "keep", "answeredBy": _text(by, 120), "answeredAt": at, "nextAt": _iso((_ms(at) or 0) + cap * 60000)}
    say = f"step {n} ({st['title']}) over its {cap} min cap: keep going (asked again in {cap} min)"
    _step_line(it, st, by, say)
    _log(doc, it, "step", say, by, {"id": st["id"], "overtime": "keep"})
    _touch(it)
    return it


def _loop_stop(doc: dict, it: dict, st: dict, what: str, by: str = "loop check") -> None:
    if isinstance(st.get("kill"), dict):
        return
    at = now()
    st["stuck"] = {"what": _text(what, 400), "at": at}
    step_kill(doc, it["id"], st["id"], by=by, reason="loop", what=what, via="loop check")
    doc["_notify"][-1]["kind"] = "loop"


def _progress_key(p: Any) -> str:
    if isinstance(p, dict):
        return json.dumps({k: p[k] for k in sorted(p) if k in ("files", "commits", "sha", "changed")}, sort_keys=True, default=str)[:400]
    return _text(p, 400) if p not in (None, "") else ""


def step_watch(doc: dict, it: dict, st: dict, sr: dict, was: str, at: str) -> None:
    """What one step report means for the time cap and the loop check (called by pipeline_report for every step in a
    report). Moving into running starts a run (runAt, a fresh watch, no marks); leaving running ends it (the kill, the
    over-time ask and the watch are done; 'Stuck in a loop' stays to read). While it runs, the report's `doing` (what
    it is doing now), `error` and `progress` ({files, commits, sha}) are what the loop check counts."""
    if st["status"] == "running" and was != "running":
        st["runAt"] = at
        st["watch"] = {"last": "", "repeats": 0, "error": "", "errors": 0, "progress": "", "progressAt": at}
        for k in ("overtime", "kill", "stuck"):
            st.pop(k, None)
    if st["status"] != "running":
        if isinstance(st.get("kill"), dict) and was == "running":
            _step_line(it, st, "pipeline", f"step {next((i for i, x in enumerate(it['steps'], 1) if x is st), 0)} ({st['title']}) stopped ({st['status']})")
        for k in ("overtime", "kill", "watch"):
            st.pop(k, None)
        return
    w = st.get("watch") if isinstance(st.get("watch"), dict) else {"last": "", "repeats": 0, "error": "", "errors": 0, "progress": "", "progressAt": st.get("runAt") or at}
    lim = {**LOOP, **norm_control(doc.get("control"))["loopCheck"]}
    pk = _progress_key(sr.get("progress"))
    if pk and pk != w.get("progress"):   # real progress: new file changes or commits
        w.update(progress=pk, progressAt=at, repeats=0, errors=0, last="", error="")
    act = " ".join(_text(sr.get("doing"), 400).split())   # only what the pipeline says it is doing (a re-sent result is no loop)
    if act:
        w["repeats"], w["last"] = (int(w.get("repeats") or 0) + 1, act) if act == w.get("last") else (1, act)
    err = " ".join(_text(sr.get("error"), 400).split())
    if err:
        w["errors"], w["error"] = (int(w.get("errors") or 0) + 1, err) if err == w.get("error") else (1, err)
    st["watch"] = w
    if w["repeats"] >= lim["repeats"]:
        _loop_stop(doc, it, st, f"kept doing the same thing {w['repeats']} times in a row: {w['last']}")
    elif w["errors"] >= lim["errors"]:
        _loop_stop(doc, it, st, f"hit the same error {w['errors']} times: {w['error']}")


def time_check(doc: dict, at: str = "") -> list[dict]:
    """The clock's pass over every running step (the server runs it every minute, and on POST pipeline/time-check):
    a step with no real progress for the loop check's stallMinutes is stopped as stuck in a loop (only a run whose
    reports carry `progress`: one that never says can't be told and is never stopped for it); a step past the step
    time cap is marked over time and Brett is asked (once, then a cap after each answer or ask; never while it is
    being stopped). Never stops a step for being over time. Returns what it did ([{kind, id, step, …}])."""
    at = at or now()
    t = _ms(at) or 0
    c = norm_control(doc.get("control"))
    cap = c.get("stepCap", STEP_CAP)
    stall = c["loopCheck"].get("stallMinutes", LOOP["stallMinutes"])
    before = len(doc.get("_notify") or [])
    for it in doc["items"]:
        if it["status"] not in IN_PIPELINE:
            continue
        for st in it.get("steps") or []:
            if st.get("status") != "running" or isinstance(st.get("kill"), dict):
                continue
            w = st.get("watch") if isinstance(st.get("watch"), dict) else {}
            # no progress: only for a run whose reports carry `progress` (one that never says can't be told, never stopped)
            quiet = t - (_ms(w.get("progressAt")) or t) if w.get("progress") else 0
            if quiet >= stall * 60000:
                _loop_stop(doc, it, st, f"no real progress (no new file changes or commits) for {_mins(quiet)} min")
                continue
            ran = ran_for(st, t)
            if ran < cap * 60000:
                continue
            ot = st.get("overtime") if isinstance(st.get("overtime"), dict) else None
            if ot and (_ms(ot.get("nextAt")) or 0) > t:
                continue
            asks = int((ot or {}).get("asks") or 0) + 1
            st["overtime"] = {**(ot or {"since": at}), "asks": asks, "askedAt": at, "nextAt": _iso(t + cap * 60000), "answer": ""}
            n = next(i for i, x in enumerate(it["steps"], 1) if x is st)
            say = f"step {n} ({st['title']}) over its time cap: running {_mins(ran)} min of {cap}" + (f" (asked {asks} times)" if asks > 1 else "")
            _step_line(it, st, "time cap", say)
            _log(doc, it, "step", say, "time cap", {"id": st["id"], "overtime": asks})
            _notify(doc, "ask", it, st, minutes=_mins(ran), cap=cap, asks=asks)
            _touch(it)
    return list((doc.get("_notify") or [])[before:])


def kills(doc: dict) -> list[dict]:
    """Every running step asked to stop (what the pipeline must stop now): [{id, title, step, n, stepTitle, reason, what, by, at}]."""
    return [{"id": it["id"], "title": it["title"], "step": st["id"], "n": n, "stepTitle": st.get("title") or "", **st["kill"]}
            for it in doc["items"] if it["status"] in IN_PIPELINE for n, st in enumerate(it.get("steps") or [], 1)
            if st.get("status") == "running" and isinstance(st.get("kill"), dict)]


# ── the pipeline's side: what it reports (only the pipeline moves these statuses) ─────────────────────────────────────

SPLIT_LINES_MAX = 120
SPLIT_LINE_MAX = 300


def _split_of(report: dict) -> dict | None:
    """A report's split log ({how, lines}), cleaned, or None."""
    sp = report.get("split")
    if not isinstance(sp, dict):
        return None
    return {"how": _text(sp.get("how"), 40), "lines": [_text(x, SPLIT_LINE_MAX) for x in sp.get("lines") or [] if isinstance(x, str)][:SPLIT_LINES_MAX]}


def split_log_text(split: dict | None) -> str:
    """The split log as it is added to the history line of the move that reports it (shown in Plans and the drawer)."""
    lines = (split or {}).get("lines") or []
    return _text("\nSplit log:\n" + "\n".join(lines), 6000) if lines else ""


def pipeline_report(doc: dict, report: dict, by: str = "pipeline") -> dict:
    """One report from the pipeline adapter (PIPELINE.md → Reports): a status change, step results, CI, PRs, merges.

    { id, status?, note?, branch?, pr?: { number, url, base?, stackedOn? }, ci?: { state, url? },
      steps?: [ { id, status, result?, files?, filesFrom?, after? } ], split?: { how, lines: [str] }, fixPr?: { number, url, touches: [files], state? }, merged?: { sha?, at? } }"""
    if not isinstance(report, dict):
        raise Refused("a report is an object", "invalid")
    it = find(doc, report.get("id"))
    starting = [sr.get("id") for sr in report.get("steps") or [] if isinstance(sr, dict) and sr.get("status") == "running"
                and next((s for s in it.get("steps") or [] if s["id"] == sr.get("id")), {}).get("status") != "running"]
    if starting:   # a step run starts only in a free step slot (contract.json → pipelineControl.stepSlots)
        sl = step_slots(doc, it["id"])
        if len(starting) > sl["free"]:
            raise Refused(f"every step slot is taken ({sl['used']} of {sl['total']} step runs going); step {', '.join(map(str, starting))} of "
                          f"{it['title']!r} starts once a slot is free", "conflict")
        if len(starting) > sl["freeFor"]:   # the first build in line gets slots first; a later one takes what is left
            raise Refused(f"{SLOTS_AHEAD} ({sl['free']} free, {sl['reserved']} kept for " + ", ".join(f"{a['title']!r} ({a['due']})" for a in sl["ahead"][:3])
                          + f"); step {', '.join(map(str, starting))} of {it['title']!r} starts once a slot is left over", "conflict")
        # never two runs on the same file at once (contract.json → pipelineControl.stepFiles)
        listed = {sr["id"]: sr["files"] for sr in report.get("steps") or [] if isinstance(sr, dict) and isinstance(sr.get("files"), list)}
        if (w := step_waits(doc, it["id"], starting, listed)):
            raise Refused(f"{FILES_TAKEN}: " + "; ".join(waits_text(x) for x in w), "conflict")
    at = now()
    b = dict(it.get("build") or {})
    to = report.get("status")
    moved_to: tuple[str, str] | None = None
    if to in STOP_TO:   # a build asked to stop (recall), stopped and cleared by the pipeline
        if not (it.get("stop") and it["stop"]["to"] == to and it["status"] in IN_PIPELINE):
            raise Refused(f"the pipeline can't move {it['title']!r} to {to}: only a build asked to stop (recall) goes back, to where it was asked", "conflict")
        return _stopped(doc, it, report, by)
    if to and it.get("stop") and to != "failed":
        raise Refused(f"{it['title']!r} is being stopped (recall to {it['stop']['to']}): the pipeline only reports it stopped (status {it['stop']['to']}) or failed now", "conflict")
    if to:
        frm = it["status"]
        if to not in PIPELINE_MOVES.get(frm, []):
            raise Refused(f"the pipeline can't move {it['title']!r} from {frm} to {to} (allowed: {', '.join(PIPELINE_MOVES.get(frm, [])) or 'none'})", "conflict")
        lane = lane_of(it)
        if lane == "test" and to == "landing" and not it.get("testLand"):
            raise Refused(f"{it['title']!r} is a test-lane build: it never lands on main (built is its end; send it with land: true to land it)", "conflict")
        if frm not in IN_PIPELINE and to in STARTS:
            c = control(doc, lane)
            where = "the test lane" if lane == "test" else "the pipeline"
            if c["paused"]:
                raise Refused(f"{where} is paused{': ' + c['why'] if c['why'] else ''}; {it['title']!r} can't start until it is resumed", "conflict")
            if c["room"] <= 0:
                if not (it["emergency"] and c.get("emergencyRoom", 0) > 0):
                    raise Refused(f"{where} is full ({c['active']} of {c['cap']} builds running); {it['title']!r} can't start yet", "conflict")
                it["emergencyLane"] = True   # every slot full: an emergency send starts at once in the emergency lane
            clash = _clash(files_of(it), holders(doc, but=it["id"])) if lands(it) and not it["emergency"] and files_of(it) else []
            if clash:
                raise Refused(f"{it['title']!r} touches the same files as " + ", ".join(f"{c['title']!r} ({', '.join(c['files'][:3])})" for c in clash)
                              + ", which is in the pipeline; it starts once that build is over", "conflict")
        it["status"], it["statusAt"] = to, at
        if to in ("splitting", "building") and not it["startedAt"]:
            it["startedAt"] = at
        if to in ("landed", "failed") or to in ends_of(it):
            it["finishedAt"] = at
        if to not in IN_PIPELINE:
            it["emergencyLane"] = False
            it.pop("stop", None)   # reported failed while being stopped: over, nothing more to stop
        sp_r = _split_of(report)   # the split log, with the model each step runs on (model_lines) after the splitter's own lines
        _history(it, frm, to, by, (_text(report.get("note"), 400) or f"pipeline: {to}") + split_log_text({**sp_r, "lines": sp_r["lines"] + model_lines(it)} if sp_r else None))
        moved_to = (frm, to)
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
        if len(known) >= control(doc, lane_of(it))["fixCap"]:
            raise Refused(f"{it['title']!r} already had {len(known)} fix PRs (the cap, contract.json → pipelineControl.fixCap); report it failed instead", "conflict")
        touches = [str(f) for f in fx.get("touches") or []]
        entry = {"number": num, "url": _text(fx.get("url"), 400), "state": _text(fx.get("state") or "open", 40), "touches": touches,
                 "retest": [s["id"] for s in retest_steps(it["steps"], touches)], "at": at}
        b["fixPrs"] = known + [entry]
    if isinstance(report.get("merged"), dict):
        b["merged"] = {"sha": _text(report["merged"].get("sha"), 80), "at": report["merged"].get("at") or at}
    if _split_of(report):   # the split log: each step's files and why steps run together or apart
        b["split"] = {"at": at, "by": _text(by, 120), **_split_of(report)}
    for sr in report.get("steps") or []:
        _i, st = find_step(it, sr.get("id"))
        if sr.get("status") not in STEP_STATUSES:
            raise Refused(f"step status is one of {', '.join(STEP_STATUSES)}", "invalid")
        was = st.get("status")
        st["status"], st["done"] = sr["status"], sr["status"] == "done"
        if "result" in sr:
            st["result"] = _text(sr["result"], 4000)
        if "files" in sr:
            st["files"] = [str(f)[:300] for f in sr["files"] or []][:200]
        if sr.get("filesFrom") in ("plan", "splitter"):
            st["filesFrom"] = sr["filesFrom"]
        if "after" in sr:
            st["after"] = [x for x in _after(sr["after"]) if x != st["id"]]
        st["updatedAt"] = at
        step_watch(doc, it, st, sr, was, at)   # the time cap and the loop check (contract.json → pipelineControl.stepCap, loopCheck)
    if _split_of(report) or (moved_to and moved_to[1] == "splitting"):   # the split: the model each step runs on, and why
        _split_models(it, b, at, by)
        b.pop("resplit", None)   # a fresh split from the pipeline's splitter answers a re-split asked before it
    if report.get("note"):
        b["pipeline"] = {**(b.get("pipeline") or {}), "note": _text(report["note"], 400), "at": at}
    _log_report(doc, it, report, by)
    if moved_to:   # the status move last, so a report that ends the run records its steps, PR and CI first
        _log(doc, it, "status", _text(report.get("note"), 400) or f"pipeline: {to}", by, {"from": moved_to[0], "to": moved_to[1]},
             state=to if to in ends_of(it) else "")
    it["build"] = b
    _touch(it)
    return it


def _log_report(doc: dict, it: dict, report: dict, by: str) -> None:
    """The parts of a report on a test build beyond its status move, as test-log events (steps, PR, CI, fix PRs, merge)."""
    for sr in report.get("steps") or []:
        _log(doc, it, "step", f"step {sr.get('id')}: {sr.get('status')}" + (f": {_text(sr.get('result'), 300)}" if sr.get("result") else ""), by,
             {k: sr[k] for k in ("id", "status", "files") if k in sr})
    if isinstance(report.get("pr"), dict):
        _log(doc, it, "pr", f"PR #{report['pr'].get('number')}", by, {k: report["pr"].get(k) for k in ("number", "url", "base", "state") if report["pr"].get(k) not in (None, "")})
    if isinstance(report.get("ci"), dict):
        _log(doc, it, "ci", f"CI {report['ci'].get('state')}", by, {k: _text(report["ci"].get(k), 400) for k in ("state", "url") if report["ci"].get(k)})
    if isinstance(report.get("fixPr"), dict):
        fx = report["fixPr"]
        _log(doc, it, "fix", f"fix PR #{fx.get('number')} {fx.get('state') or 'open'}" if isinstance(fx.get("number"), int) else f"fix attempt {fx.get('state') or 'abandoned'}",
             by, {k: fx.get(k) for k in ("number", "url", "state", "touches") if fx.get(k) not in (None, "")})
    if isinstance(report.get("merged"), dict):
        _log(doc, it, "merged", "merged", by, {"sha": _text(report["merged"].get("sha"), 80)})
    if report.get("note") and not report.get("status"):
        _log(doc, it, "note", _text(report["note"], 400), by)


def _meets(a: str, b: str) -> bool:
    """Two listed paths meet: the same file, or one is a folder (ends in '/') the other is in."""
    return a == b or (a.endswith("/") and b.startswith(a)) or (b.endswith("/") and a.startswith(b))


def common(a: set[str] | list[str], b: set[str] | list[str]) -> set[str]:
    """The entries of `a` that meet an entry of `b` (a file both list, or a file of one inside a folder of the other).
    Empty = the two touch nothing in common."""
    bs = set(b)
    return {x for x in a if x in bs or any(_meets(x, y) for y in bs)}


def parallel_groups(steps: list[dict]) -> list[list[str]]:
    """Steps split into groups that can run side by side: two steps that touch the same file never share a group
    (and keep their order across groups). A folder listed (ending in '/', how the pipeline's splitter lists a plugin it
    expects a step to work in) meets every file in it. A step with no files listed runs alone, after the groups before it.
    A step that lists `after` (the steps whose work it needs) goes in a group after every group holding one of them."""
    groups: list[tuple[set, list[str]]] = []
    placed: dict[str, int] = {}
    for st in steps:
        files = set(st.get("files") or [])
        # a step that needs another step's work (`after`, the splitter's wait-for-a-step) goes after the group holding it
        need = max([placed[a] for a in st.get("after") or [] if a in placed] + [-1]) + 1
        if not files:
            groups.append(({"*"}, [st["id"]]))
            placed[st["id"]] = len(groups) - 1
            continue
        # the first group after every group that holds one of its files (or a fileless step) it must follow
        floor = max([n for n, (fs, _ids) in enumerate(groups) if "*" in fs or common(fs, files)] + [need - 1]) + 1
        for n in range(floor, len(groups)):
            if "*" not in groups[n][0] and not common(groups[n][0], files):
                groups[n][0].update(files)
                groups[n][1].append(st["id"])
                placed[st["id"]] = n
                break
        else:
            groups.append((set(files), [st["id"]]))
            placed[st["id"]] = len(groups) - 1
    return [ids for _fs, ids in groups]


def retest_steps(steps: list[dict], touched: list[str]) -> list[dict]:
    """A fix PR retests only the steps whose files it touches (no files listed = it can't tell, so it retests that one)."""
    t = set(touched or [])
    return [s for s in steps if not s.get("files") or common(t, s.get("files") or [])]


# ── model assignment (Brett, Dec 19 2026): the splitter picks Fable or Opus per step; a pick by hand wins ─────────────
#
# A step's `model` and a build's `model` are picks made by hand ("" = none). With no pick the step runs on the splitter's
# own pick: model-policy@1's one word list (framework/schemas/model-policy.json → work; the same rule as the framework's
# workModel) read over the step's title and text: a Fable word → Fable, else an Opus word → Opus, else unsure → Fable.
# Order: the step's pick, else the build's pick (the default for the build), else the splitter's pick.

POLICY_FILE = Path(__file__).resolve().parents[5] / "framework/schemas/model-policy.json"
MODEL_AUTO = tuple(CONTRACT["modelAssignment"]["auto"])       # how a caller says "no pick by hand: the splitter decides"
MODEL_LOCKED = tuple(CONTRACT["modelAssignment"]["locked"])   # a step that is running or has run keeps the model it ran on
MODEL_CLOSED = tuple(CONTRACT["modelAssignment"]["closed"])   # nothing left to run: no assignment
_policy_cache: dict | None = None


def model_policy() -> dict:
    """model-policy@1 (a contract file, read only, read once): the two word lists, what unsure means and the labels."""
    global _policy_cache
    if _policy_cache is None:
        try:
            pol = json.loads(POLICY_FILE.read_text("utf-8"))
        except (OSError, ValueError):
            pol = {}
        work = pol.get("work") if isinstance(pol.get("work"), dict) else {}
        hi, lo = pol.get("foundation") or "fable", pol.get("default") or "opus"
        word_re = lambda words: re.compile(r"(?<![\w-])(?:" + "|".join(words) + r")(?![\w-])", re.I) if words else None  # noqa: E731
        _policy_cache = {"fable": hi, "opus": lo, "unsure": work.get("unsure") or hi, "labels": pol.get("labels") or {},
                         "fableRe": word_re(work.get("fable") or []), "opusRe": word_re(work.get("opus") or [])}
    return _policy_cache


def model_label(m: str) -> str:
    """A model as it is said: the policy's label ("Fable 5.2"), else its name with a capital."""
    return str(model_policy()["labels"].get(m) or (m[:1].upper() + m[1:] if m else "the splitter's pick"))


def advise_model(step: dict) -> dict:
    """The splitter's pick for one step, with the reason: {model, why, word}. The step's title and text decide."""
    pol = model_policy()
    text = f"{step.get('title') or ''}\n{step.get('text') or ''}"
    f = pol["fableRe"].search(text) if pol["fableRe"] else None
    o = None if f or not pol["opusRe"] else pol["opusRe"].search(text)
    if f:
        return {"model": pol["fable"], "why": f'"{f.group(0).lower()}" might need {model_label(pol["fable"])}', "word": f.group(0).lower()}
    if o:
        return {"model": pol["opus"], "why": f'"{o.group(0).lower()}" clearly doesn\'t need {model_label(pol["fable"])}', "word": o.group(0).lower()}
    return {"model": pol["unsure"], "why": f"nothing in the step says it is simple work: unsure, so {model_label(pol['unsure'])}", "word": ""}


def step_model(it: dict, st: dict) -> dict:
    """The model one step runs on and why: {model, source: step | build | auto, why, suggested, suggestedWhy}. `suggested`
    is always the splitter's own pick, so a pick by hand still shows what it would have been."""
    a = advise_model(st)
    if st.get("model"):
        return {"model": st["model"], "source": "step", "why": "picked by hand for this step", "suggested": a["model"], "suggestedWhy": a["why"]}
    if it.get("model"):
        return {"model": it["model"], "source": "build", "why": f"the build is set to {model_label(it['model'])}", "suggested": a["model"], "suggestedWhy": a["why"]}
    return {"model": a["model"], "source": "auto", "why": a["why"], "suggested": a["model"], "suggestedWhy": a["why"]}


def build_model(it: dict) -> dict:
    """The build's own line of the Model dialog: {model (the pick by hand, "" = none), source: build | auto, suggested,
    suggestedWhy, runs: {model: steps}}. Suggested = the splitter picks per step; the reason says how many steps it
    would give Fable and which."""
    pol = model_policy()
    steps = it.get("steps") or []
    hi = [n for n, st in enumerate(steps, 1) if advise_model(st)["model"] == pol["fable"]]
    runs: dict[str, int] = {}
    for st in steps:
        m = step_model(it, st)["model"]
        runs[m] = runs.get(m, 0) + 1
    if not steps:
        why = "no steps yet: the splitter picks a model for each step once there are some"
    elif hi:
        why = (f"{len(hi)} of {len(steps)} step{'' if len(steps) == 1 else 's'} might need {model_label(pol['fable'])} "
               f"(step{'' if len(hi) == 1 else 's'} {', '.join(map(str, hi[:12]))}{'…' if len(hi) > 12 else ''}); the rest run on {model_label(pol['opus'])}")
    else:
        why = f"no step needs {model_label(pol['fable'])}: every step runs on {model_label(pol['opus'])}"
    return {"model": it.get("model") or "", "source": "build" if it.get("model") else "auto", "suggested": "", "suggestedWhy": why, "runs": runs}


def model_lines(it: dict) -> list[str]:
    """The split log's model lines: one per step, the model it runs on and why."""
    out = []
    for n, st in enumerate(it.get("steps") or [], 1):
        m = step_model(it, st)
        tail = m["why"] if m["source"] == "auto" else f"{m['why']}; the splitter's pick was {model_label(m['suggested'])}: {m['suggestedWhy']}"
        out.append(_text(f"step {n} model: {model_label(m['model'])} ({'the splitter' if m['source'] == 'auto' else 'by hand'}: {tail})", SPLIT_LINE_MAX))
    return out


def was_split(it: dict) -> bool:
    """Whether the pipeline's splitter has been over this build (its split log is on it, or it is past splitting)."""
    return bool((it.get("build") or {}).get("split")) or it["status"] in IN_PIPELINE


def _split_models(it: dict, b: dict, at: str, by: str, *, again: bool = False) -> None:
    """Put every step's model (and why) on the build's split record; `again` = a re-split after models were assigned by
    hand: the model lines are made again from the assignments, the files and wait-for lines the splitter reported stay,
    and the record says who re-split it and when. The parallel groups are always worked out from the steps as they are."""
    sp = dict(b.get("split") or {"at": at, "by": _text(by, 120), "how": "", "lines": []})
    lines = [ln for ln in sp.get("lines") or [] if not re.match(r"^(?:step \d+ model: |re-split )", ln)]
    sp["models"] = [{"step": st["id"], **{k: v for k, v in step_model(it, st).items() if k in ("model", "source", "why")}} for st in it.get("steps") or []]
    if again:
        sp["resplits"] = int(sp.get("resplits") or 0) + 1
        sp["resplitAt"], sp["resplitBy"] = at, _text(by, 120)
        lines.append(_text(f"re-split {sp['resplits']} ({at}, {by or 'console'}): models assigned by hand taken into account", SPLIT_LINE_MAX))
    sp["lines"] = lines + model_lines(it)
    b["split"] = sp


def _model_word(v: Any) -> str:
    """A model as a caller names it → "" (the splitter decides), fable or opus; anything else is refused."""
    m = str(v if v is not None else "").strip().lower()
    if m in MODEL_AUTO:
        return ""
    if m not in MODELS:
        raise Refused(f"model is one of {', '.join(x or 'auto' for x in MODELS)} (never Sonnet or Haiku)", "invalid")
    return m


def assign_models(doc: dict, ref: Any, *, build: Any = None, steps: Any = None, by: str = "") -> dict:
    """Assign models by hand (the Model dialog; REST, MCP, voice): `build` = the default for the whole build, `steps` =
    {step (id, number or words): model} for single steps; a model is fable, opus or auto (no pick: the splitter
    decides). A step's pick wins over the build's, and any pick by hand wins over the splitter's. Works on a plan and on
    a build in the pipeline (not once it is landing or landed); a step that is running or has run keeps its model.
    When the build was already split, it is split again with the assignments (the split record's model lines and the
    history say so; the pipeline launches every step still to run on its model now).
    → {item, changed: [words], resplit: bool}"""
    it = find(doc, ref)
    if it["status"] in MODEL_CLOSED:
        raise Refused(f"{it['title']!r} is {STATUS[it['status']]['label'].lower()}: nothing is left to run, so there is no model to assign", "conflict")
    if steps is not None and not isinstance(steps, dict):
        raise Refused("steps is an object: {step id or number: fable | opus | auto}", "invalid")
    changed: list[str] = []
    picks: list[tuple[int, dict, str]] = []
    for sref, word in (steps or {}).items():   # every pick is checked before anything changes
        i, st = find_step(it, sref)
        m = _model_word(word)
        if m == (st.get("model") or ""):
            continue
        if it["status"] in IN_PIPELINE and st.get("status") in MODEL_LOCKED:
            raise Refused(f"step {i + 1} of {it['title']!r} {'is running' if st['status'] == 'running' else 'has already run'} "
                          f"on {model_label(step_model(it, st)['model'])}: its model can't change now"
                          + (" (Kill it first: its next run takes the new model)" if st["status"] == "running" else ""), "conflict")
        picks.append((i, st, m))
    at = now()
    if build is not None:
        m = _model_word(build)
        if m != (it.get("model") or ""):
            it["model"] = m
            changed.append(f"the build → {model_label(m) if m else 'the splitter picks per step'}")
    for i, st, m in picks:
        st["model"], st["updatedAt"] = m, at
        changed.append(f"step {i + 1} → {model_label(m) if m else 'no pick of its own (' + model_label(step_model(it, st)['model']) + ')'}")
    resplit = bool(changed) and was_split(it)
    if changed:
        say = "model assignment: " + "; ".join(changed)
        if resplit:
            b = dict(it.get("build") or {})
            _split_models(it, b, at, by, again=True)
            b["resplit"] = {"at": at, "by": _text(by, 120), "n": b["split"]["resplits"], "why": _text(say, 400)}
            it["build"] = b
            say += f"\nRe-split {b['split']['resplits']} with the assigned models:\n" + "\n".join(model_lines(it))
        _history(it, it["status"], it["status"], by, _text(say, 6000))
        _log(doc, it, "models", _text(say, 1000), by, {"resplit": resplit})
        if resplit:
            doc.setdefault("_notify", []).append({"kind": "resplit", "id": it["id"], "title": it["title"], "by": _text(by, 120)})
        _touch(it)
    return {"item": it, "changed": changed, "resplit": resplit}


def models_view(it: dict) -> dict:
    """What the Model dialog shows for one plan or build: the build's line and every step's
    ({id, n, title, status, locked, model, source, why, pick (by hand, "" = none), suggested, suggestedWhy})."""
    closed = it["status"] in MODEL_CLOSED
    return {"id": it["id"], "title": it["title"], "status": it["status"], "closed": closed, "split": was_split(it),
            "resplits": int(((it.get("build") or {}).get("split") or {}).get("resplits") or 0), "build": build_model(it),
            "steps": [{"id": st["id"], "n": n, "title": st["title"], "status": st.get("status") or "todo", "pick": st.get("model") or "",
                       "locked": closed or (it["status"] in IN_PIPELINE and st.get("status") in MODEL_LOCKED), **step_model(it, st)}
                      for n, st in enumerate(it.get("steps") or [], 1)]}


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
