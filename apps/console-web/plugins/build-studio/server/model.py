"""Build Studio's model (build-studio@1): plans and builds as one item with one status, their steps, the undo list, the
queue, and the archive row shape. Pure functions over the store document; no I/O (store.py reads and writes it).

The store document (plugins/build-studio/store.json; axf-data rows: build_studio_items + build_studio_steps):

    { $axf: "build-studio-store@1", rev, undo: [ { kind: plan|step, at, by, index, plan?, item } ], items: [ Item ],
      rules: [ Rule ], ruleUndo: [ … ], rulesSeeded: [ id ],         (the rules table: rules.py)
      control: { paused, why, by, at },                              (the brake: set_paused / control)
      testerAgent: { agent, model, by, at } }                        (who runs Tester runs: set_tester_agent / tester_agent)

A lane build keeps its Tester run going now as `build.tester` {state, note, by, at, startedAt, fixes, pr?} and a record of
every run it had as `build.testerRuns` (newest last, at most TESTER_RUNS_MAX): what was tested and planted, what the
pipeline did, status moves, logs, PRs, CI, rule changes, fix builds, cost and time (tester_record, tester_log).

An Item is a plan and, once sent, the build it becomes (the same row, moved along by `status`):

    { id, kind: "plan", title, notes, status, priority, model, tags, scopes, emergency, queueRank,
      createdAt, updatedAt, statusAt, sentAt, startedAt, finishedAt, by,
      steps: [ { id, title, text, done, status, model, files, result, createdAt, updatedAt } ],
      build: { pipeline: { adapter, state, note, at }, branch, pr, prUrl, ci: { state, url, at }, fixPrs: [ … ], mergeQueue: … },
      history: [ { at, by, from, to, why } ] }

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
EDITABLE = NOT_STARTED | {"failed"}
CONTROL = CONTRACT["pipelineControl"]
CAP = max(1, int(CONTROL["cap"]))
STARTS = set(CONTROL["starts"])
FIX_CAP = max(1, int(CONTROL.get("fixCap", 3)))
TESTER_CAP = max(1, int(CONTROL.get("testerCap", 1)))   # the Tester lane's own slots, never the live cap's
TESTER_RUN_STATES = ("running", "passed", "failed", "stopped")
TESTER_FIX_CAP = max(1, int(CONTROL.get("testerFixCap", 3)))   # fix builds one Tester run may launch (tester_fix)
TESTER_MODEL = str(CONTROL.get("testerModel") or "opus")   # the model a Tester run uses while no agent or model is picked
AGENT_MAX = 80
TESTER_RUNS_MAX = 20      # run records kept per build (build.testerRuns, newest last)
RUN_LINES_MAX = 80        # lines kept per list in one run record (what the pipeline did, moves, logs, rule changes)
PR_URL_RE = re.compile(r"^https://github\.com/[\w.-]+/[\w.-]+/pull/\d+$")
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
           "control": norm_control(d.get("control")), "testerAgent": norm_tester_agent(d.get("testerAgent"))}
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
        "status": status, "priority": it.get("priority") if it.get("priority") in PRIORITIES else "",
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
             steps: list | None = None, by: str = "", scopes: list | None = None) -> dict:
    """A new plan: always **planned** (Brett, Dec 12 2026). `index` places it in the Plans list (default: the top)."""
    at = now()
    it = norm_item({"id": new_id("p"), "title": _title(title), "notes": _text(notes), "status": "planned", "priority": priority, "model": model,
                    "tags": tags or [], "scopes": scopes or [], "createdAt": at, "updatedAt": at, "statusAt": at, "by": by,
                    "steps": [{"title": s} if isinstance(s, str) else s for s in steps or []],
                    "history": [{"at": at, "by": by, "from": "", "to": "planned", "why": "new plan"}]})
    doc["items"].insert(_clamp(0 if index is None else index, len(doc["items"])), it)
    return it


EDIT_FIELDS = ("title", "notes", "priority", "model", "tags", "scopes")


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
    _tester_busy(it, "removed")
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


def tester_lane(doc: dict) -> list[dict]:
    """The Tester lane in the order it was sent there: apart from the live queue, never offered to the live pipeline
    (queue() and pipeline/next read only `queued`, and contract.json gives the pipeline no move out of `tester`)."""
    return sorted([it for it in doc["items"] if it["status"] == "tester"], key=lambda it: it["queueRank"])


def tester_running(it: dict) -> bool:
    """A Tester run holds one of the lane's own slots: the build is in the lane and its run (build.tester) is running."""
    return it["status"] == "tester" and ((it.get("build") or {}).get("tester") or {}).get("state") == "running"


def tester_slots(doc: dict) -> dict:
    """The Tester lane's own slots: {cap, active, room}. Counted apart from the live cap: a live build never takes a
    tester slot (only `tester` builds count) and a Tester run never takes a live slot (IN_PIPELINE has no `tester`).
    The live brake's pause stops the live pipeline only."""
    active = sum(1 for it in doc["items"] if tester_running(it))
    return {"cap": TESTER_CAP, "active": active, "room": max(0, TESTER_CAP - active)}


def tester_due(it: dict) -> bool:
    """A lane build a Tester run may start: no run going and none since it was last sent to the lane (a run that ended,
    passed or failed, is not started again by itself; a person sends the build to the lane again for another run)."""
    run = (it.get("build") or {}).get("tester") or {}
    return it["status"] == "tester" and not tester_running(it) and (not run or str(run.get("startedAt") or "") < str(it.get("statusAt") or ""))


def tester_next(doc: dict, limit: int = 1) -> list[dict]:
    """What a Tester run may start now: lane builds due a run (tester_due), in the order sent, at most the lane's free slots."""
    return [it for it in tester_lane(doc) if tester_due(it)][:max(0, min(int(limit), tester_slots(doc)["room"]))]


def _tester_busy(it: dict, what: str) -> None:
    if tester_running(it):
        raise Refused(f"{it['title']!r} has a Tester run going: it can't be {what} until the run ends (one build never holds a tester slot and a live one)", "conflict")


def tester_report(doc: dict, report: dict, by: str = "tester") -> dict:
    """One report from a Tester run: {id, state: running | passed | failed | stopped, note?}. Only a build in the Tester
    lane; `running` takes one of the lane's own slots (refused when the build already has a run going or the lane is
    full), the others end the run and free it. Never moves the status: the build stays in the lane until a person sends it on."""
    if not isinstance(report, dict):
        raise Refused("a report is an object", "invalid")
    it = find(doc, report.get("id"))
    state = report.get("state")
    if state not in TESTER_RUN_STATES:
        raise Refused(f"a Tester run reports one of: {', '.join(TESTER_RUN_STATES)}", "invalid")
    if it["status"] != "tester":
        raise Refused(f"{it['title']!r} is {it['status']}, not in the Tester lane: a Tester run only takes builds from the lane", "conflict")
    going = tester_running(it)
    if state == "running":
        if going:
            raise Refused(f"{it['title']!r} already has a Tester run going", "conflict")
        if tester_slots(doc)["room"] <= 0:
            raise Refused(f"the Tester lane is full ({TESTER_CAP} of {TESTER_CAP} slots, contract.json → pipelineControl.testerCap); {it['title']!r} waits", "conflict")
    elif not going:
        raise Refused(f"{it['title']!r} has no Tester run going", "conflict")
    at, note = now(), _text(report.get("note"), 400)
    prev = (it.get("build") or {}).get("tester") or {}
    run = {"state": state, "note": note, "by": _text(by, 120), "at": at, "startedAt": at if state == "running" else prev.get("startedAt", "")}
    if state != "running":
        run["fixes"] = list(prev.get("fixes") or [])
        pr = _tester_pr(report)
        if pr:
            run["pr"] = pr
    it["build"] = {**(it.get("build") or {}), "tester": run}
    _record_report(doc, it, run, prev.get("state") if going else "", report, by)
    _history(it, "tester", "tester", by, note or f"Tester run: {state}")
    _touch(it)
    return it


def _tester_pr(report: dict) -> dict:
    """The PR a Tester run opened (it may open PRs, never merge or land them): {number, url} or {}."""
    n, url = report.get("pr"), _text(report.get("prUrl"), 300).strip()
    if n in (None, "") and not url:
        return {}
    if not isinstance(n, int) or isinstance(n, bool) or n <= 0 or (url and not PR_URL_RE.match(url)):
        raise Refused("a Tester run's PR is {pr: number, prUrl: https://github.com/<owner>/<repo>/pull/<n>}", "invalid")
    return {"number": n, "url": url}


# ── the record of every Tester run (build.testerRuns) ──────────────────────────────────────────────────────────────

def _push(lst: list, entry: Any) -> list:
    return [*lst, entry][-RUN_LINES_MAX:]


def tester_runs(it: dict) -> list[dict]:
    """Every Tester run this build had, oldest first (the newest is the one going now or the last one that ended)."""
    return [r for r in ((it.get("build") or {}).get("testerRuns") or []) if isinstance(r, dict)]


def tester_record(it: dict) -> dict:
    """The record of the build's newest Tester run, or {} when it never had one."""
    runs = tester_runs(it)
    return runs[-1] if runs else {}


def _new_record(doc: dict, it: dict, at: str, by: str) -> dict:
    """A run's record as it starts: when, who runs it (the Tester agent and model), and what it was given: `test` (what
    the run tests, the build's title until a report names it) and `planted` (what was planted in the pipeline: the
    lane build's steps, with the files each may touch)."""
    runs = tester_runs(it)
    agent = tester_agent(doc)
    rec = {"run": (int(runs[-1].get("run") or len(runs)) + 1) if runs else 1, "state": "running", "note": "", "by": _text(by, 120),
           "startedAt": at, "endedAt": "", "seconds": 0, "agent": {"agent": agent["runsAs"], "model": agent["runsModel"]},
           "test": it["title"], "planted": "", "plantedSteps": [{"id": st["id"], "title": st["title"], "files": list(st.get("files") or [])} for st in it["steps"]],
           "statusAtStart": it["status"], "statusAtEnd": "", "pipeline": [], "moves": [], "steps": {}, "logs": [], "pr": {}, "ci": {},
           "rules": [], "fixes": [], "cost": {"usd": 0.0, "runs": 0}}
    it["build"]["testerRuns"] = [*runs, rec][-TESTER_RUNS_MAX:]
    return rec


def _seconds(a: str, b: str) -> int:
    try:
        return max(0, int((datetime.fromisoformat(b.replace("Z", "+00:00")) - datetime.fromisoformat(a.replace("Z", "+00:00"))).total_seconds()))
    except ValueError:
        return 0


def _log_into(rec: dict, body: dict, by: str) -> None:
    """Fold what a Tester run says about itself into its record: {test?, planted?, did? (what the pipeline did: a line
    or lines), logs? (run logs: names or paths), steps? [{id, status, result?}] (each change is a status move), ci?
    {state, url?, note?}, cost? {usd} (added up; `runs` counts the step runs it paid for)}. Unknown fields are ignored."""
    at = now()
    for k, cap in (("test", 300), ("planted", 4000)):
        if body.get(k) not in (None, ""):
            rec[k] = _text(body.get(k), cap).strip()
    did = body.get("did")
    for line in (did if isinstance(did, list) else [did] if did else []):
        if _text(line).strip():
            rec["pipeline"] = _push(rec.get("pipeline") or [], {"at": at, "what": _text(line, 300).strip()})
    logs = body.get("logs")
    for name in (logs if isinstance(logs, list) else [logs] if logs else []):
        name = _text(name, 300).strip()
        if name and name not in (rec.get("logs") or []):
            rec["logs"] = _push(rec.get("logs") or [], name)
    steps = body.get("steps")
    for st in steps if isinstance(steps, list) else []:
        if not isinstance(st, dict) or not _text(st.get("id"), 60).strip() or st.get("status") not in STEP_STATUSES:
            continue
        sid, to = _text(st["id"], 60).strip(), st["status"]
        cur = (rec.get("steps") or {}).get(sid) or {}
        if cur.get("status") != to:
            rec["moves"] = _push(rec.get("moves") or [], {"at": at, "what": f"step {sid}", "from": cur.get("status") or "todo", "to": to,
                                                         "why": _text(st.get("result"), 300)})
        rec["steps"] = {**(rec.get("steps") or {}), sid: {"status": to, "result": _text(st.get("result"), 500) or cur.get("result", ""), "at": at}}
    ci = body.get("ci")
    if isinstance(ci, dict) and _text(ci.get("state"), 40).strip():
        rec["ci"] = {"state": _text(ci["state"], 40).strip(), "url": _text(ci.get("url"), 300), "note": _text(ci.get("note"), 300), "at": at}
    cost = body.get("cost")
    if isinstance(cost, dict) and isinstance(cost.get("usd"), (int, float)) and not isinstance(cost.get("usd"), bool) and cost["usd"] >= 0:
        c = rec.get("cost") or {}
        rec["cost"] = {"usd": round(float(c.get("usd") or 0) + float(cost["usd"]), 6), "runs": int(c.get("runs") or 0) + 1}


def _record_report(doc: dict, it: dict, run: dict, was: str, report: dict, by: str) -> None:
    """tester_report's part of the record: `running` starts a new record, an end closes it (state, note, PR, fix builds,
    end status, time); every report adds the run-state move and whatever else it says (_log_into)."""
    rec = _new_record(doc, it, run["at"], by) if run["state"] == "running" else tester_record(it)
    if not rec or rec.get("endedAt"):   # a run that ended before records were kept: start its record now
        rec = _new_record(doc, it, run.get("startedAt") or run["at"], by)
    rec["moves"] = _push(rec.get("moves") or [], {"at": run["at"], "what": "run", "from": was or "none", "to": run["state"], "why": run["note"]})
    _log_into(rec, report, by)
    rec["state"], rec["note"] = run["state"], run["note"]
    if run["state"] != "running":
        rec["endedAt"], rec["statusAtEnd"] = run["at"], it["status"]
        rec["seconds"] = _seconds(rec.get("startedAt") or run["at"], run["at"])
        if run.get("pr"):
            rec["pr"] = run["pr"]


def tester_note(it: dict, kind: str, entry: dict) -> None:
    """Add a rule change (`rules`) or a fix build (`fixes`) a Tester run made to the record of the run going now."""
    rec = tester_record(it)
    if rec and not rec.get("endedAt") and kind in ("rules", "fixes"):
        rec[kind] = _push(rec.get(kind) or [], {"at": now(), **entry})


def tester_log(doc: dict, body: dict, by: str = "tester") -> dict:
    """What a Tester run says about its newest run, without changing its state: {id, test?, planted?, did?, logs?,
    steps?, ci?, cost?} (_log_into). The run going now, or the last one that ended (CI and cost often come after the
    end). Refused when the build never had a Tester run."""
    if not isinstance(body, dict):
        raise Refused("a Tester run's log is an object", "invalid")
    it = find(doc, body.get("id"))
    rec = tester_record(it)
    if not rec:
        raise Refused(f"{it['title']!r} never had a Tester run: nothing to record", "conflict")
    _log_into(rec, body, by)
    _touch(it)
    return it


def tester_run_list(doc: dict, ref: Any = None, limit: int = 50) -> list[dict]:
    """Tester run records, newest first: one build's (`ref`) or every build's, each with {build, title} added."""
    items = [find(doc, ref)] if _text(ref).strip() else doc["items"]
    out = [{"build": it["id"], "title": it["title"], **r} for it in items for r in tester_runs(it)]
    return sorted(out, key=lambda r: str(r.get("startedAt") or ""), reverse=True)[:max(1, min(int(limit or 50), 500))]


def tester_run_going(doc: dict, ref: Any) -> dict:
    """The lane build whose Tester run is going now: what a Tester run's own changes (rules, fix builds) must name. A
    Tester run acts only while it runs, and only for its own build."""
    it = find(doc, ref)
    if not tester_running(it):
        raise Refused(f"{it['title']!r} has no Tester run going: only a running Tester run changes rules or launches fix builds", "conflict")
    return it


def tester_cause(body: dict) -> dict:
    """Why a Tester run changes something and which test caused it: both are required (PIPELINE.md 2c)."""
    why, test = _text(body.get("why"), 2000).strip(), _text(body.get("test"), 300).strip()
    if not why or not test:
        raise Refused("a Tester change says why (`why`) and which test caused it (`test`: the test file or check that failed)", "invalid")
    return {"why": why, "test": test}


def tester_fix(doc: dict, body: dict, by: str = "tester") -> dict:
    """A fix build a Tester run launches: {build (the lane build it ran), title, steps [titles or {title, text?, files?}],
    why, test, notes?}. A new plan straight into the Tester lane (at its back), never the live queue: it builds there
    like any lane build and a person sends it on. At most contract.json → pipelineControl.testerFixCap per run."""
    if not isinstance(body, dict):
        raise Refused("a fix build is an object", "invalid")
    src = tester_run_going(doc, body.get("build"))
    cause = tester_cause(body)
    run = src["build"]["tester"]
    if len(run.get("fixes") or []) >= TESTER_FIX_CAP:
        raise Refused(f"{src['title']!r}'s Tester run already launched {TESTER_FIX_CAP} fix builds (contract.json → pipelineControl.testerFixCap)", "conflict")
    steps = body.get("steps")
    if not isinstance(steps, list) or not steps:
        raise Refused("a fix build has at least one step", "invalid")
    notes = (f"Fix build launched by the Tester run on {src['title']!r} ({src['id']}).\nTest: {cause['test']}\nWhy: {cause['why']}"
             + (f"\n\n{_text(body.get('notes'))}" if body.get("notes") else ""))
    it = add_plan(doc, body.get("title"), notes, model=src.get("model") or "", tags=["tester-fix"], steps=steps, by=by, scopes=src.get("scopes") or [])
    send(doc, it["id"], "tester", by=by, why=f"fix build from the Tester run on {src['id']} ({cause['test']})")
    it["fixOf"] = {"build": src["id"], **cause, "at": now()}
    run["fixes"] = [*(run.get("fixes") or []), it["id"]]
    tester_note(src, "fixes", {"id": it["id"], "title": it["title"], "test": cause["test"], "why": cause["why"]})
    _history(src, "tester", "tester", by, f"Tester launched fix build {it['id']}: {cause['test']}")
    _touch(src)
    return it


def _rank(doc: dict, front: bool, lane: str = "queued") -> float:
    ranks = [it["queueRank"] for it in doc["items"] if it["status"] == lane]
    if not ranks:
        return 0.0
    return (min(ranks) - 1) if front else (max(ranks) + 1)


def allowed_studio(status: str) -> list[str]:
    return list(STUDIO_MOVES.get(status, []))


def send(doc: dict, ref: Any, to: str, *, emergency: bool = False, by: str = "", why: str = "") -> dict:
    """planned → pending | queued | tester, pending → queued | tester, queued ↔ tester; `emergency` (queued only) puts it
    at the front of the queue. `tester` is the Tester lane, apart from the live queue: the live pipeline never takes it."""
    it = find(doc, ref)
    frm = it["status"]
    if to not in ("pending", "queued", "tester"):
        raise Refused("send goes to pending, queued or tester (recall brings it back to planned)", "invalid")
    if emergency and to != "queued":
        raise Refused("an emergency send goes straight to queued", "invalid")
    if frm == to and not (to == "queued" and emergency and not it["emergency"]):
        raise Refused(f"{it['title']!r} is already {to}", "conflict")
    if frm == "tester" and to != "tester":
        _tester_busy(it, f"sent to {to}")
    if frm != to and to not in allowed_studio(frm):
        raise Refused(f"{it['title']!r} is {frm}: it can go to {', '.join(allowed_studio(frm)) or 'nothing from here (only the pipeline moves it)'}", "conflict")
    if to in ("queued", "tester") and not it["steps"]:
        raise Refused(f"{it['title']!r} has no steps: add at least one before {'queueing it' if to == 'queued' else 'sending it to the Tester lane'}", "invalid")
    at = now()
    it["status"], it["statusAt"], it["sentAt"] = to, at, at
    it["emergency"] = bool(emergency) if to == "queued" else False
    if to == "tester":
        it["queueRank"] = _rank(doc, False, "tester") if frm != "tester" else it["queueRank"]
    else:
        it["queueRank"] = _rank(doc, emergency) if to == "queued" and (frm != "queued" or emergency) else (it["queueRank"] if to == "queued" else 0.0)
    _history(it, frm, to, by, why or ("emergency: front of the queue" if emergency else "sent to the Tester lane" if to == "tester" else f"sent to {to}"))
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
    _tester_busy(it, "recalled")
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


# ── the brake: pause switch and cap (contract.json → pipelineControl) ──────────────────────────────────────────────────

def norm_control(c: Any) -> dict:
    c = c if isinstance(c, dict) else {}
    return {"paused": bool(c.get("paused")), "why": _text(c.get("why"), 400), "by": _text(c.get("by"), 120), "at": _text(c.get("at"), 40)}


def norm_tester_agent(a: Any) -> dict:
    a = a if isinstance(a, dict) else {}
    model = str(a.get("model") or "")
    return {"agent": _text(a.get("agent"), AGENT_MAX).strip(), "model": model if model in MODELS else "",
            "by": _text(a.get("by"), 120), "at": _text(a.get("at"), 40)}


def tester_agent(doc: dict) -> dict:
    """Who runs the Tester lane's runs: `agent` (a crew agent's name or id; empty = none assigned yet), `model` (empty =
    the default), and what a run uses now: `runsAs` = the agent or "default", `runsModel` = the model or contract.json →
    pipelineControl.testerModel (opus)."""
    a = norm_tester_agent(doc.get("testerAgent"))
    return {**a, "default": TESTER_MODEL, "runsAs": a["agent"] or "default", "runsModel": a["model"] or TESTER_MODEL}


def set_tester_agent(doc: dict, agent: Any = "", model: Any = "", *, by: str = "") -> dict:
    """Assign an agent (and optionally a model) to the Tester; empty agent = none, empty model = the default (opus)."""
    name = str(agent or "").strip()
    if len(name) > AGENT_MAX:
        raise Refused(f"an agent name is at most {AGENT_MAX} characters", "invalid")
    m = str(model or "").strip().lower()
    if m not in MODELS:
        raise Refused(f"model must be one of: {', '.join(x for x in MODELS if x)} (or empty for the default, {TESTER_MODEL})", "invalid")
    doc["testerAgent"] = {"agent": name, "model": m, "by": _text(by, 120), "at": now()}
    return tester_agent(doc)


def control(doc: dict) -> dict:
    """The brake as the page and the pipeline see it: paused (who, when, why), the cap, how many builds are in the
    pipeline now and how many more may start (`room`); `tester` = the Tester lane's own slots (tester_slots), apart:
    live builds and Tester runs never share a queue or a slot."""
    c = norm_control(doc.get("control"))
    active = sum(1 for it in doc["items"] if it["status"] in IN_PIPELINE)
    return {**c, "cap": CAP, "fixCap": FIX_CAP, "active": active, "room": 0 if c["paused"] else max(0, CAP - active), "tester": tester_slots(doc),
            "testerAgent": tester_agent(doc)}


def set_paused(doc: dict, paused: bool, *, by: str = "", why: str = "") -> dict:
    """Pause or resume the pipeline. Pausing stops new builds starting; builds already started carry on reporting."""
    doc["control"] = {"paused": bool(paused), "why": _text(why, 400), "by": _text(by, 120), "at": now()}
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
