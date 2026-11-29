"""fixer-run@1 reducer, Python port of the reference core (framework/core/fixer-run.mjs; spec
framework/spec/FIXER-RUN.md, schema framework/schemas/fixer-run.json).

Folds a run's event stream into the one document every surface reads: the header, the plan / decision / action tree
with its badges and costs, the run's total cost, the timer, the newest health sample, the kill switch and the tails
of the terminal and the plain-English feed. Same rules, same limits and the same answers as `step` in the reference:
test.py replays one event script through both and compares the documents.

    f = Fold("run-1")
    f.apply(event)        # → applied | unknown | snapshot | duplicate | gap | ended | other-run | invalid
    f.state               # the fixer-run@1 document (owned by the fold: copy it before handing it out)
    fold(events)          # a whole stream → document

Unlike the reference, which rebuilds every derived figure on each event, this port keeps the document in place and
re-settles only the rows above the one an event touched (badges and subtree costs roll up the parent chain), so a
long run folds in linear time. The end of a run, a snapshot and the node limit take the full pass.
"""
from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Any, Iterable
import re

CONTRACT = "fixer-run@1"
VERSION = 1
KINDS = ("run", "output", "say", "plan", "decision", "action-start", "action-detail", "action-end", "cost", "timer", "health", "kill", "snapshot")
NODE_TYPES = ("plan", "decision", "action")
STATUSES = ("running", "passed", "failed", "skipped")
END_STATUSES = ("passed", "failed", "skipped")
RUN_STATES = ("starting", "running", "stopping", "ended")
OUTCOMES = ("", "passed", "failed", "killed", "capped", "stopped")
TONES = ("info", "good", "warn", "bad")
STREAMS = ("out", "err", "in")
KILL_PHASES = ("requested", "stopping", "done", "refused")
TOKEN_KINDS = ("input", "output", "cacheRead", "cacheWrite")
ROLLUP_ORDER = ("running", "failed", "passed", "skipped")
STEP_RESULTS = ("applied", "unknown", "snapshot", "duplicate", "gap", "ended", "other-run", "invalid")
LIMITS = {
    "nodes": 5000, "output": 2000, "says": 500,
    "title": 200, "model": 80, "session": 120, "why": 600, "by": 80, "mount": 200,
    "chunk": 8000, "say": 600,
    "goal": 1000, "step": 300, "steps": 100, "reason": 2000, "optionLabel": 200, "optionWhy": 600, "options": 20,
    "tool": 80, "line": 2000, "list": 200, "detailOutput": 20000, "file": 400,
    "linkLabel": 120, "linkUrl": 600, "links": 50, "summary": 1000,
}
ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}\Z")

Doc = dict[str, Any]


# ── small pure helpers ────────────────────────────────────────────────────────────────────────────────────────────────

def is_obj(v: Any) -> bool:
    return isinstance(v, dict)


def _is_number(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def text(v: Any, limit: int) -> str:
    return v.strip()[:limit] if isinstance(v, str) else ""


def one_of(v: Any, allowed: Iterable[str], fallback: str) -> str:
    return v if isinstance(v, str) and v in allowed else fallback


def node_id(v: Any) -> str:
    return v if isinstance(v, str) and ID_RE.match(v) else ""


def is_id(v: Any) -> bool:
    return node_id(v) != ""


def _ms(v: Any) -> float | None:
    """A time → epoch milliseconds: an ISO string, or a number of milliseconds."""
    if isinstance(v, bool) or v is None or v == "":
        return None
    if _is_number(v):
        return float(v)
    if not isinstance(v, str):
        return None
    try:
        d = datetime.fromisoformat(v.strip().replace("Z", "+00:00").replace("z", "+00:00"))
    except ValueError:
        return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.timestamp() * 1000


def iso(v: Any) -> str:
    """An ISO time in UTC with milliseconds, or '' when the value is not a time."""
    ms = _ms(v)
    if ms is None:
        return ""
    try:
        d = datetime.fromtimestamp(math.floor(ms) / 1000, tz=timezone.utc)
    except (OverflowError, OSError, ValueError):
        return ""
    return d.strftime("%Y-%m-%dT%H:%M:%S.") + f"{d.microsecond // 1000:03d}Z"


def between(start: str, end: str) -> int:
    a, b = _ms(start), _ms(end)
    if a is None or b is None:
        return 0
    d = b - a
    return int(d) if d > 0 else 0


def count(v: Any) -> int:
    """A whole number of 0 or more."""
    if isinstance(v, bool) or v is None or v == "":
        return 0
    try:
        n = float(v)
    except (TypeError, ValueError):
        return 0
    return math.floor(n) if math.isfinite(n) and n > 0 else 0


def is_count(v: Any) -> bool:
    return _is_number(v) and v >= 0 and float(v).is_integer()


def num(v: Any) -> float:
    return v if _is_number(v) and v > 0 else 0


def usd(v: Any) -> float:
    """A USD amount: finite, never negative, 6 decimal places."""
    if isinstance(v, bool) or v is None:
        return 0
    try:
        n = float(v)
    except (TypeError, ValueError):
        return 0
    if not math.isfinite(n) or n <= 0:
        return 0
    r = math.floor(n * 1e6 + 0.5) / 1e6
    return int(r) if r.is_integer() else r


# ── cost ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

def empty_tokens() -> Doc:
    return {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0}


def empty_cost() -> Doc:
    return {"tokens": empty_tokens(), "usd": 0}


def tokens(raw: Any = None) -> Doc:
    t = raw if is_obj(raw) else {}
    return {k: count(t.get(k)) for k in TOKEN_KINDS}


def cost(raw: Any = None) -> Doc:
    c = raw if is_obj(raw) else {}
    return {"tokens": tokens(c.get("tokens")), "usd": usd(c.get("usd"))}


def _combine(a: Doc, b: Doc, f: Any) -> Doc:
    return {"tokens": {k: f(a["tokens"][k], b["tokens"][k]) for k in TOKEN_KINDS}, "usd": usd(f(a["usd"], b["usd"]))}


def add_cost(a: Doc, b: Doc) -> Doc:
    return _combine(a, b, lambda x, y: x + y)


def max_cost(a: Doc, b: Doc) -> Doc:
    return _combine(a, b, max)


def rest_cost(a: Doc, b: Doc) -> Doc:
    return _combine(a, b, lambda x, y: max(0, x - y))


def is_zero_cost(c: Doc) -> bool:
    return c["usd"] == 0 and all(c["tokens"][k] == 0 for k in TOKEN_KINDS)


def token_count(c: Any) -> int:
    return sum(count(((c or {}).get("tokens") or {}).get(k)) for k in TOKEN_KINDS) if is_obj(c) else 0


# ── detail ────────────────────────────────────────────────────────────────────────────────────────────────────────────

def empty_detail() -> Doc:
    return {"goal": "", "steps": [], "why": "", "options": [], "tool": "", "commands": [], "exitCode": None, "output": "",
            "errors": [], "files": [], "links": [], "summary": ""}


def _str_list(v: Any, length: int, limit: int) -> list[str]:
    out: list[str] = []
    for x in v if isinstance(v, list) else []:
        s = text(x, length)
        if s and s not in out:
            out.append(s)
    return out[-limit:] if len(out) > limit else out


def _keyed_list(v: Any, norm: Any, key: str, limit: int) -> list[Doc]:
    out: list[Doc] = []
    for x in v if isinstance(v, list) else []:
        item = norm(x)
        if not item[key]:
            continue
        at = next((i for i, o in enumerate(out) if o[key] == item[key]), -1)
        if at >= 0:
            out[at] = item
        else:
            out.append(item)
    return out[-limit:] if len(out) > limit else out


def _option(raw: Any) -> Doc:
    o = raw if is_obj(raw) else {}
    return {"label": text(o.get("label"), LIMITS["optionLabel"]), "chosen": o.get("chosen") is True, "why": text(o.get("why"), LIMITS["optionWhy"])}


def _link(raw: Any) -> Doc:
    l = raw if is_obj(raw) else {}  # noqa: E741
    return {"label": text(l.get("label"), LIMITS["linkLabel"]), "url": text(l.get("url"), LIMITS["linkUrl"])}


def _exit_code(v: Any) -> int | None:
    return int(v) if _is_number(v) and float(v).is_integer() else None


def detail(raw: Any = None) -> Doc:
    """The full detail record in a fixed key order. A fixed point."""
    d = raw if is_obj(raw) else {}
    out = d.get("output") if isinstance(d.get("output"), str) else ""
    return {
        "goal": text(d.get("goal"), LIMITS["goal"]),
        "steps": _str_list(d.get("steps"), LIMITS["step"], LIMITS["steps"]),
        "why": text(d.get("why"), LIMITS["reason"]),
        "options": _keyed_list(d.get("options"), _option, "label", LIMITS["options"]),
        "tool": text(d.get("tool"), LIMITS["tool"]),
        "commands": _str_list(d.get("commands"), LIMITS["line"], LIMITS["list"]),
        "exitCode": _exit_code(d.get("exitCode")),
        "output": out[-LIMITS["detailOutput"]:] if len(out) > LIMITS["detailOutput"] else out,
        "errors": _str_list(d.get("errors"), LIMITS["line"], LIMITS["list"]),
        "files": _str_list(d.get("files"), LIMITS["file"], LIMITS["list"]),
        "links": _keyed_list(d.get("links"), _link, "url", LIMITS["links"]),
        "summary": text(d.get("summary"), LIMITS["summary"]),
    }


def merge_detail(base: Any, more: Any) -> Doc:
    """Lists append and drop repeats (newest kept), `output` appends and keeps its tail, every other field replaces."""
    b = detail(base)
    if not is_obj(more):
        return b
    merged = dict(b)
    for k in ("steps", "options", "commands", "errors", "files", "links"):
        if isinstance(more.get(k), list):
            merged[k] = [*b[k], *more[k]]
    for k in ("goal", "why", "tool", "summary"):
        if isinstance(more.get(k), str):
            merged[k] = more[k]
    if "exitCode" in more:
        merged["exitCode"] = more["exitCode"]
    if isinstance(more.get("output"), str):
        merged["output"] = b["output"] + more["output"]
    return detail(merged)


# ── the document's parts ──────────────────────────────────────────────────────────────────────────────────────────────

def empty_run(run_id: str = "") -> Doc:
    return {"id": node_id(run_id), "state": "starting", "outcome": "", "title": "", "model": "", "session": "", "startedAt": "", "endedAt": "",
            "cap": {"ms": 0, "usd": 0}, "why": ""}


def _cap(raw: Any) -> Doc:
    c = raw if is_obj(raw) else {}
    return {"ms": count(c.get("ms")), "usd": usd(c.get("usd"))}


def norm_run(raw: Any) -> Doc:
    r = raw if is_obj(raw) else {}
    state = one_of(r.get("state"), RUN_STATES, "starting")
    ended = state == "ended"
    return {"id": node_id(r.get("id")), "state": state, "outcome": (one_of(r.get("outcome"), OUTCOMES, "") or "stopped") if ended else "",
            "title": text(r.get("title"), LIMITS["title"]), "model": text(r.get("model"), LIMITS["model"]),
            "session": text(r.get("session"), LIMITS["session"]), "startedAt": iso(r.get("startedAt")),
            "endedAt": iso(r.get("endedAt")) if ended else "", "cap": _cap(r.get("cap")), "why": text(r.get("why"), LIMITS["why"])}


def empty_timer() -> Doc:
    return {"at": "", "elapsedMs": 0, "capMs": 0, "leftMs": 0, "action": "", "actionElapsedMs": 0}


def _left(cap_ms: int, elapsed_ms: int) -> int:
    return max(0, cap_ms - elapsed_ms) if cap_ms > 0 else 0


def norm_timer(raw: Any) -> Doc:
    t = raw if is_obj(raw) else {}
    elapsed, cap_ms, action = count(t.get("elapsedMs")), count(t.get("capMs")), node_id(t.get("action"))
    left = min(int(t["leftMs"]) if is_count(t.get("leftMs")) else _left(cap_ms, elapsed), cap_ms) if cap_ms > 0 else 0
    return {"at": iso(t.get("at")), "elapsedMs": elapsed, "capMs": cap_ms, "leftMs": left, "action": action,
            "actionElapsedMs": count(t.get("actionElapsedMs")) if action else 0}


def timer_at(timer: Doc, at: str) -> Doc:
    """The timer moved to a later moment on the emitter's own clock; an earlier or missing `at` leaves it alone."""
    d = between(timer["at"], at)
    if not d and timer["at"]:
        return timer
    elapsed = timer["elapsedMs"] + d
    return {"at": at or timer["at"], "elapsedMs": elapsed, "capMs": timer["capMs"], "leftMs": _left(timer["capMs"], elapsed),
            "action": timer["action"], "actionElapsedMs": timer["actionElapsedMs"] + d if timer["action"] else 0}


def _whole(v: float) -> Any:
    return int(v) if isinstance(v, float) and v.is_integer() else v


def norm_health(raw: Any) -> Doc | None:
    if not is_obj(raw):
        return None
    load = raw.get("load1")
    return {"at": iso(raw.get("at")), "cpuPct": _whole(min(100, num(raw.get("cpuPct")))),
            "load1": _whole(load) if _is_number(load) and load >= 0 else None, "cores": count(raw.get("cores")) or None,
            "memUsedBytes": count(raw.get("memUsedBytes")), "memTotalBytes": count(raw.get("memTotalBytes")),
            "diskFreeBytes": count(raw.get("diskFreeBytes")), "diskTotalBytes": count(raw.get("diskTotalBytes")),
            "mount": text(raw.get("mount"), LIMITS["mount"]) or "/"}


def empty_kill() -> Doc:
    return {"phase": "", "by": "", "why": "", "at": ""}


def norm_kill(raw: Any) -> Doc:
    k = raw if is_obj(raw) else {}
    return {"phase": one_of(k.get("phase"), KILL_PHASES, ""), "by": text(k.get("by"), LIMITS["by"]), "why": text(k.get("why"), LIMITS["why"]), "at": iso(k.get("at"))}


def _norm_say(raw: Any) -> Doc:
    s = raw if is_obj(raw) else {}
    return {"seq": count(s.get("seq")), "at": iso(s.get("at")), "text": text(s.get("text"), LIMITS["say"]), "tone": one_of(s.get("tone"), TONES, "info"),
            "node": node_id(s.get("node"))}


def _norm_chunk(raw: Any) -> Doc:
    o = raw if is_obj(raw) else {}
    return {"seq": count(o.get("seq")), "at": iso(o.get("at")), "stream": one_of(o.get("stream"), STREAMS, "out"),
            "text": o["text"][: LIMITS["chunk"]] if isinstance(o.get("text"), str) else "", "node": node_id(o.get("node"))}


def norm_node(raw: Any) -> Doc:
    n = raw if is_obj(raw) else {}
    kind = one_of(n.get("type"), NODE_TYPES, "action")
    return {"id": node_id(n.get("id")), "type": kind, "parent": node_id(n.get("parent")), "title": text(n.get("title"), LIMITS["title"]),
            "status": one_of(n.get("status"), STATUSES, "running"), "explicit": True if kind == "action" else n.get("explicit") is True,
            "seq": count(n.get("seq")), "startedAt": iso(n.get("startedAt")), "endedAt": iso(n.get("endedAt")),
            "cost": cost(n.get("cost")), "subtreeCost": cost(n.get("subtreeCost")), "detail": detail(n.get("detail"))}


def rollup(child_statuses: list[str]) -> str:
    for s in ROLLUP_ORDER:
        if s in child_statuses:
            return s
    return "running"


def empty(run_id: str = "") -> Doc:
    return {"$axf": CONTRACT, "seq": 0, "run": empty_run(run_id), "nodes": [], "cost": empty_cost(), "unattributed": empty_cost(),
            "timer": empty_timer(), "health": None, "kill": empty_kill(), "says": [], "output": []}


# ── the fold ──────────────────────────────────────────────────────────────────────────────────────────────────────────

class Fold:
    """One run's document and the indexes that keep folding it cheap."""

    def __init__(self, run_id: str = "", state: Any = None):
        self.state: Doc = empty(run_id)
        self.by_id: dict[str, Doc] = {}
        self.kids: dict[str, list[Doc]] = {}
        self.own: Doc = empty_cost()
        if state is not None:
            self._load(state)

    # shape ───────────────────────────────────────────────────────────────────

    def _reindex(self) -> None:
        self.by_id = {}
        for n in self.state["nodes"]:
            self.by_id[n["id"]] = n
        self.kids = {}
        for n in self.state["nodes"]:
            if self._parent(n) is not None:
                self.kids.setdefault(n["parent"], []).append(n)
        own = empty_cost()
        for n in self.state["nodes"]:
            if not is_zero_cost(n["cost"]):
                own = add_cost(own, n["cost"])
        self.own = own

    def _parent(self, n: Doc) -> Doc | None:
        p = n["parent"]
        return self.by_id.get(p) if p and p != n["id"] else None

    def _loop_free(self, nid: str, parent: str) -> str:
        at = parent
        for _ in range(len(self.by_id) + 1):
            if not at:
                break
            if at == nid:
                return ""
            at = (self.by_id.get(at) or {}).get("parent", "")
        return parent

    def _order(self) -> list[Doc]:
        """Parents first, siblings in list order (the reference's `shape().order`)."""
        roots = [n for n in self.state["nodes"] if self._parent(n) is None]
        out: list[Doc] = []
        stack = roots[::-1]
        while stack:
            n = stack.pop()
            out.append(n)
            stack.extend(reversed(self.kids.get(n["id"], [])))
        return out

    # settling ────────────────────────────────────────────────────────────────

    def _settle_one(self, n: Doc) -> bool:
        mine = self.kids.get(n["id"], [])
        total = n["cost"]
        for c in mine:
            if not is_zero_cost(c["subtreeCost"]):
                total = add_cost(total, c["subtreeCost"])
        status = n["status"] if n["explicit"] else rollup([c["status"] for c in mine])
        changed = status != n["status"] or total != n["subtreeCost"]
        n["status"], n["subtreeCost"] = status, total
        return changed

    def _settle_up(self, n: Doc | None) -> None:
        """Re-settle a row and every row above it."""
        hops = 0
        while n is not None and hops <= len(self.by_id):
            self._settle_one(n)
            n = self._parent(n)
            hops += 1

    def _settle_all(self) -> None:
        self._reindex()
        for n in reversed(self._order()):
            self._settle_one(n)
        if len(self.state["nodes"]) > LIMITS["nodes"]:
            self._fold_away()
        self._unattributed()

    def _unattributed(self) -> None:
        self.state["unattributed"] = rest_cost(self.state["cost"], self.own)

    def _fold_away(self) -> None:
        """Past the node limit the oldest finished top-level branch is folded away, whole; a live branch never is."""
        while len(self.state["nodes"]) > LIMITS["nodes"]:
            drop: set[str] | None = None
            for root in [n for n in self.state["nodes"] if self._parent(n) is None]:
                branch, stack, running = [], [root], False
                while stack and not running:
                    n = stack.pop()
                    branch.append(n["id"])
                    running = n["status"] == "running"
                    stack.extend(self.kids.get(n["id"], []))
                if not running:
                    drop = set(branch)
                    break
            if drop is None:
                break
            self.state["nodes"] = [n for n in self.state["nodes"] if n["id"] not in drop]
            self._reindex()
        for n in reversed(self._order()):
            self._settle_one(n)

    def _load(self, raw: Any) -> None:
        """Any document (a snapshot off the wire, a stored copy, garbage) → the full document, settled."""
        s = raw if is_obj(raw) else {}
        self.by_id = {}
        rows = sorted((n for n in (norm_node(x) for x in (s.get("nodes") if isinstance(s.get("nodes"), list) else [])) if n["id"]), key=lambda n: n["seq"])
        for n in rows:
            if n["id"] in self.by_id:
                continue
            n["parent"] = self._loop_free(n["id"], "" if n["parent"] == n["id"] else n["parent"])
            self.by_id[n["id"]] = n
        timer, run = norm_timer(s.get("timer")), norm_run(s.get("run"))
        if timer["capMs"] and not run["cap"]["ms"]:
            run["cap"]["ms"] = timer["capMs"]
        elif run["cap"]["ms"] != timer["capMs"]:
            timer["capMs"] = run["cap"]["ms"]
            timer["leftMs"] = _left(timer["capMs"], timer["elapsedMs"])
        says = [x for x in (_norm_say(v) for v in (s.get("says") if isinstance(s.get("says"), list) else [])) if x["text"]]
        output = [x for x in (_norm_chunk(v) for v in (s.get("output") if isinstance(s.get("output"), list) else [])) if x["text"]]
        self.state = {"$axf": CONTRACT, "seq": count(s.get("seq")), "run": run, "nodes": list(self.by_id.values()), "cost": cost(s.get("cost")),
                      "unattributed": empty_cost(), "timer": timer, "health": norm_health(s.get("health")), "kill": norm_kill(s.get("kill")),
                      "says": says[-LIMITS["says"]:], "output": output[-LIMITS["output"]:]}
        self._settle_all()

    # nodes ───────────────────────────────────────────────────────────────────

    def _add(self, e: Doc, kind: str, at: str) -> None:
        parent = node_id(e.get("parent"))
        status = "running" if kind == "action" else one_of(e.get("status"), STATUSES, "")
        n = {"id": e["id"], "type": kind, "parent": self._loop_free(e["id"], "" if parent == e["id"] else parent),
             "title": text(e.get("title"), LIMITS["title"]), "status": status or "running", "explicit": kind == "action" or status != "",
             "seq": e["seq"], "startedAt": at, "endedAt": at if status and status != "running" else "",
             "cost": empty_cost(), "subtreeCost": empty_cost(), "detail": detail(e.get("detail"))}
        self.state["nodes"].append(n)
        self.by_id[n["id"]] = n
        # rows that named this id as their parent before it arrived move under it now
        orphans = [c for c in self.state["nodes"] if c["parent"] == n["id"] and c is not n]
        if orphans:
            self.kids[n["id"]] = orphans
        if self._parent(n) is not None:
            self.kids.setdefault(n["parent"], []).append(n)
        self._settle_up(n)
        if len(self.state["nodes"]) > LIMITS["nodes"]:
            self._fold_away()
            self._unattributed()

    def _branch(self, e: Doc, kind: str, at: str) -> None:
        if not node_id(e.get("id")):
            return
        old = self.by_id.get(e["id"])
        if old is None:
            self._add(e, kind, at)
            return
        if old["type"] != kind:
            return
        if isinstance(e.get("title"), str):
            old["title"] = text(e["title"], LIMITS["title"])
        if e.get("status") in STATUSES:
            was_done = old["explicit"] and old["status"] != "running" and old["endedAt"]
            old["endedAt"] = "" if e["status"] == "running" else (was_done or at)
            old["status"], old["explicit"] = e["status"], True
        if is_obj(e.get("detail")):
            old["detail"] = merge_detail(old["detail"], e["detail"])
        self._settle_up(old)

    def _running_parent_action(self, n: Doc) -> Doc | None:
        at = n["parent"]
        for _ in range(len(self.by_id) + 1):
            p = self.by_id.get(at) if at else None
            if p is None:
                return None
            if p["type"] == "action" and p["status"] == "running":
                return p
            at = p["parent"]
        return None

    # one event ───────────────────────────────────────────────────────────────

    def apply(self, event: Any) -> str:
        """Fold one event in. Says what became of it (STEP_RESULTS)."""
        s = self.state
        e = event
        if not (is_obj(e) and (e.get("v") == VERSION or e.get("v") is None) and node_id(e.get("run")) and is_count(e.get("seq")) and e["seq"] >= 1
                and isinstance(e.get("kind"), str)):
            return "invalid"
        if e["kind"] == "snapshot":
            if not is_obj(e.get("state")):
                return "invalid"
            nxt = Fold(state=e["state"])
            if not nxt.state["run"]["id"]:
                nxt.state["run"]["id"] = e["run"]
            if not nxt.state["seq"]:
                nxt.state["seq"] = int(e["seq"])
            if s["run"]["id"] == nxt.state["run"]["id"] and nxt.state["seq"] <= s["seq"]:
                return "duplicate"
            self.state, self.by_id, self.kids, self.own = nxt.state, nxt.by_id, nxt.kids, nxt.own
            return "snapshot"
        if s["run"]["id"] and e["run"] != s["run"]["id"]:
            return "other-run"
        if e["seq"] <= s["seq"]:
            return "duplicate"
        if e["seq"] > s["seq"] + 1:
            return "gap"
        if s["run"]["state"] == "ended":
            return "ended"
        s["seq"] = int(e["seq"])
        if not s["run"]["id"]:
            s["run"]["id"] = e["run"]
        fn = getattr(self, "_on_" + e["kind"].replace("-", "_"), None) if e["kind"] in KINDS else None
        if fn is None:
            return "unknown"
        fn(e, iso(e.get("at")))
        return "applied"

    def _on_run(self, e: Doc, at: str) -> None:
        s, old = self.state, self.state["run"]
        state = one_of(e.get("state"), RUN_STATES, old["state"])
        ended = state == "ended"
        cap = old["cap"]
        if is_obj(e.get("cap")):
            cap = {"ms": count(e["cap"]["ms"]) if "ms" in e["cap"] else old["cap"]["ms"], "usd": usd(e["cap"]["usd"]) if "usd" in e["cap"] else old["cap"]["usd"]}

        def field(k: str, limit: int) -> str:
            return text(e[k], limit) if isinstance(e.get(k), str) else old[k]

        run = {"id": old["id"], "state": state, "outcome": (one_of(e.get("outcome"), OUTCOMES, "") or "stopped") if ended else "",
               "title": field("title", LIMITS["title"]), "model": field("model", LIMITS["model"]), "session": field("session", LIMITS["session"]),
               "startedAt": iso(e.get("startedAt")) or old["startedAt"] or at, "endedAt": (iso(e.get("endedAt")) or at) if ended else "",
               "cap": cap, "why": field("why", LIMITS["why"])}
        s["run"] = run
        if cap["ms"] != s["timer"]["capMs"]:
            s["timer"] = {**s["timer"], "capMs": cap["ms"], "leftMs": _left(cap["ms"], s["timer"]["elapsedMs"])}
        if not ended:
            return
        # the last event of the run: the clocks stop here and every row still running is closed
        s["timer"] = timer_at(s["timer"], run["endedAt"])
        close = "failed" if run["outcome"] == "failed" else "skipped"
        for n in s["nodes"]:
            is_open = n["status"] == "running" if n["explicit"] else not self.kids.get(n["id"])
            if is_open:
                n["status"], n["explicit"], n["endedAt"] = close, True, run["endedAt"]
        self._settle_all()

    def _on_output(self, e: Doc, at: str) -> None:
        if not isinstance(e.get("text"), str) or e["text"] == "":
            return
        out = self.state["output"]
        out.append({"seq": e["seq"], "at": at, "stream": one_of(e.get("stream"), STREAMS, "out"), "text": e["text"][: LIMITS["chunk"]], "node": node_id(e.get("node"))})
        if len(out) > LIMITS["output"]:
            del out[: len(out) - LIMITS["output"]]

    def _on_say(self, e: Doc, at: str) -> None:
        words = text(e.get("text"), LIMITS["say"])
        if not words:
            return
        says = self.state["says"]
        says.append({"seq": e["seq"], "at": at, "text": words, "tone": one_of(e.get("tone"), TONES, "info"), "node": node_id(e.get("node"))})
        if len(says) > LIMITS["says"]:
            del says[: len(says) - LIMITS["says"]]

    def _on_plan(self, e: Doc, at: str) -> None:
        self._branch(e, "plan", at)

    def _on_decision(self, e: Doc, at: str) -> None:
        self._branch(e, "decision", at)

    def _on_action_start(self, e: Doc, at: str) -> None:
        if not node_id(e.get("id")) or e["id"] in self.by_id:
            return
        # the action clock restarts at 0 without waiting for the next timer event
        self.state["timer"] = {**timer_at(self.state["timer"], at), "action": e["id"], "actionElapsedMs": 0}
        self._add(e, "action", at)

    def _on_action_detail(self, e: Doc, at: str) -> None:
        n = self.by_id.get(node_id(e.get("id")))
        if n is None or not is_obj(e.get("detail")) or n["type"] != "action" or n["status"] != "running":
            return
        n["detail"] = merge_detail(n["detail"], e["detail"])

    def _on_action_end(self, e: Doc, at: str) -> None:
        n = self.by_id.get(node_id(e.get("id")))
        if n is None or e.get("status") not in END_STATUSES or n["type"] != "action" or n["status"] != "running":
            return
        n["status"], n["endedAt"] = e["status"], at
        if is_obj(e.get("detail")):
            n["detail"] = merge_detail(n["detail"], e["detail"])
        timer = self.state["timer"]
        if timer["action"] == n["id"]:
            # the action clock goes back to the parent action when that is still running, else it clears
            timer = timer_at(timer, at)
            outer = self._running_parent_action(n)
            self.state["timer"] = {**timer, "action": outer["id"] if outer else "", "actionElapsedMs": between(outer["startedAt"], timer["at"]) if outer else 0}
        self._settle_up(n)

    def _on_cost(self, e: Doc, at: str) -> None:
        s = self.state
        delta = cost({"tokens": e.get("tokens"), "usd": e.get("usd")})
        # the total on the event is authoritative and never goes down; without one the delta is all there is
        s["cost"] = max_cost(s["cost"], cost(e["total"])) if is_obj(e.get("total")) else add_cost(s["cost"], delta)
        n = None if is_zero_cost(delta) else self.by_id.get(node_id(e.get("node")))
        if n is not None:
            n["cost"] = add_cost(n["cost"], delta)
            self.own = add_cost(self.own, delta)
            self._settle_up(n)
        self._unattributed()

    def _on_timer(self, e: Doc, at: str) -> None:
        s = self.state
        if not is_count(e.get("elapsedMs")):
            return
        cap_ms = int(e["capMs"]) if is_count(e.get("capMs")) else s["timer"]["capMs"]
        s["timer"] = norm_timer({"at": at, "elapsedMs": e["elapsedMs"], "capMs": cap_ms, "leftMs": e.get("leftMs"), "action": e.get("action"),
                                 "actionElapsedMs": e.get("actionElapsedMs")})
        if cap_ms != s["run"]["cap"]["ms"]:
            s["run"] = {**s["run"], "cap": {**s["run"]["cap"], "ms": cap_ms}}

    def _on_health(self, e: Doc, at: str) -> None:
        self.state["health"] = norm_health({**e, "at": at})

    def _on_kill(self, e: Doc, at: str) -> None:
        if e.get("phase") not in KILL_PHASES:
            return
        old = self.state["kill"]
        # a new request starts a new attempt; the later phases of one attempt keep who pulled it and why
        fresh = e["phase"] == "requested" and old["phase"] != "requested"

        def field(k: str, limit: int) -> str:
            return text(e[k], limit) if isinstance(e.get(k), str) else ("" if fresh else old[k])

        self.state["kill"] = {"phase": e["phase"], "by": field("by", LIMITS["by"]), "why": field("why", LIMITS["why"]), "at": at}

    _on_snapshot = None  # handled in apply()


def fold(events: Iterable[Any], run_id: str = "") -> Doc:
    f = Fold(run_id)
    for ev in events:
        f.apply(ev)
    return f.state


def is_live(state: Doc) -> bool:
    return count(state.get("seq")) > 0 and state["run"]["state"] != "ended"


def summary(state: Doc) -> Doc:
    """One line of the run list: the header, the totals and the badge counts of its actions."""
    counts = {s: 0 for s in STATUSES}
    plans = 0
    for n in state["nodes"]:
        if n["type"] == "action":
            counts[n["status"]] += 1
        elif n["type"] == "plan":
            plans += 1
    return {**{k: state["run"][k] for k in ("id", "state", "outcome", "title", "model", "startedAt", "endedAt")}, "seq": state["seq"],
            "usd": state["cost"]["usd"], "tokens": token_count(state["cost"]), "plans": plans, "actions": counts,
            "elapsedMs": state["timer"]["elapsedMs"]}
