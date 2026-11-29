"""Fixer watch ingest: the autonomous fixer's output and plan log → fixer-run@1 events (framework/spec/FIXER-RUN.md).

Two files are tailed, both optional:

  output log   the headless session's `--output-format stream-json` log. Assistant text, tool calls and tool results
               become `output` chunks; a tool call becomes an action under the decision that caused it (the text the
               fixer wrote just before it, or a synthesized "Run the next step of the plan"); a TodoWrite call becomes
               a plan; every message's usage becomes a `cost` event; the closing `result` line ends the run.
  plan log     JSON lines the fixer writes itself, one event body per line without the envelope:
               { "kind": "plan" | "decision" | "action-start" | "action-detail" | "action-end" | "say" | "run" | "cost", … }
               plus an optional "summary": its own plain-English line for that step. Ids it gives are kept, so the
               actions read from the output log nest under the decisions the plan log states.

Plain English: the fixer's own step summary when it gave one (a plan-log `summary` or `say`, or the sentence it wrote
before acting), else a template per event kind (TEMPLATES).

Cost: token counts come from each message's `usage` (counted once per message id, the largest figures seen), priced
with framework/schemas/model-pricing.json and marked `estimated`; a `result` line that reports `total_cost_usd` sets
the authoritative total.

One writer per run assigns `seq` (Writer); every event goes to the store before anyone is told about it:
`events/<run>/<seq, 8 digits>.json` in the plugin's data folder through the console's data layer (data_store), one row
per event (table fixer_run_events). The last row of each batch also carries `cursor` (where the tailer is in both
files and what it has counted), so a restarted tailer carries on without writing or counting anything twice. Secrets
are redacted with the session@1 rules (framework/schemas/session.json `redact`) before a seq is assigned.

Where the fixer is (source()): capability `axf.fixer-source@1` when a plugin provides it, else the environment:
AXF_FIXER_WATCH_OUTPUT, AXF_FIXER_WATCH_PLAN (paths), AXF_FIXER_WATCH_RUN, AXF_FIXER_WATCH_TITLE,
AXF_FIXER_WATCH_CAP_MIN, AXF_FIXER_WATCH_CAP_USD, and for the kill switch AXF_FIXER_WATCH_UNIT (a systemd unit),
AXF_FIXER_WATCH_SESSION (a tmux session) or AXF_FIXER_WATCH_STOP (a fixed command).

    python3 ingest.py follow [--once]     tail until stopped (the console server runs the same loop in a thread)
"""
from __future__ import annotations

import json
import os
import re
import shlex
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

if __package__:
    from . import fold, health
else:  # run as a script
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "server"))
    import fold  # type: ignore[no-redef]
    import health  # type: ignore[no-redef]

import data_store as ds
import plugin_services

FOLDER = "fixer-watch"
SOURCE = "axf.fixer-source@1"
REPO = Path(__file__).resolve().parents[5]
CHUNK_MAX = 4000
OUTPUT_DETAIL_MAX = 6000
TITLE_MAX = 200
SAY_MAX = 600
POLL_S = 0.5
READ_MAX = 1 << 20
HEALTH_DEFAULT_S = 5.0
HEALTH_MIN_S = 1.0
HEALTH_MAX_S = 5.0  # the contract: at least every 5 seconds while the run is live
STOP_TIMEOUT_S = 30
PLAN_KINDS = ("plan", "decision", "action-start", "action-detail", "action-end", "say", "run", "cost")

TEMPLATES = {
    "run-start": "The fixer has started.",
    "plan": "Made a plan: {title}.",
    "plan-steps": "Made a plan with {n} steps: {title}.",
    "decision": "Decided what to do next: {title}.",
    "action-failed": "A step did not work: {title}. Looking at what went wrong.",
    "kill-requested": "The kill switch was pulled. Stopping the fixer.",
    "kill-done": "The fixer was stopped.",
    "kill-refused": "The fixer could not be stopped: {why}",
    "ended-passed": "The fixer finished and its final check passed.",
    "ended-failed": "The fixer stopped without finishing: {why}",
    "ended-killed": "The run ended: it was stopped with the kill switch.",
    "ended-capped": "The run ended: it used up its time or spending limit.",
    "ended-stopped": "The run ended.",
}

# What a tool call is called in the tree (with what it touched) and in plain English (without).
TOOL_WORDS = {
    "bash": ("Run a command", "Running a command"), "edit": ("Edit", "Changing a file"), "multiedit": ("Edit", "Changing a file"),
    "write": ("Write", "Writing a file"), "read": ("Read", "Reading a file"), "grep": ("Search", "Searching the code"),
    "glob": ("Find files", "Looking for files"), "webfetch": ("Fetch a page", "Reading a web page"), "websearch": ("Search the web", "Searching the web"),
    "task": ("Hand off a job", "Handing a job to a helper"), "notebookedit": ("Edit a notebook", "Changing a notebook"),
}


# ── small helpers ─────────────────────────────────────────────────────────────────────────────────────────────────────

def now_iso() -> str:
    pinned = os.environ.get("AXF_FIXER_WATCH_NOW")
    if pinned and parse_ms(pinned) is not None:
        return pinned
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def parse_ms(s: Any) -> float | None:
    if not isinstance(s, str) or not s:
        return None
    try:
        d = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.timestamp() * 1000


def iso_of(v: Any) -> str:
    return v if parse_ms(v) is not None else ""


_SLUG = re.compile(r"[^a-z0-9._-]+")


def slug(s: Any, limit: int = 64) -> str:
    out = _SLUG.sub("-", str(s or "").lower()).strip("-._")[:limit].rstrip("-._")
    return out if fold.is_id(out) else ""


def _redact_rules() -> list[tuple[str, re.Pattern[str], int, int]]:
    try:
        rules = json.loads((REPO / "framework/schemas/session.json").read_text()).get("redact") or []
    except (OSError, ValueError):
        rules = []
    out = []
    for r in rules:
        try:
            flags = re.I if "i" in str(r.get("flags") or "") else 0
            out.append((str(r["id"]), re.compile(r["pattern"], flags), int(r.get("pre") or 0), int(r.get("post") or 0)))
        except (KeyError, TypeError, ValueError, re.error):
            continue
    # always on, whatever the registry holds: bearer headers and key=value secrets
    out.append(("bearer", re.compile(r"(Bearer\s+)(?!\[redacted)[A-Za-z0-9._~+/=-]{16,}"), 1, 0))
    out.append(("secret-value", re.compile(r"(?i)\b((?:password|passwd|secret|token|api[_-]?key)\s*[=:]\s*)(?!\[redacted)[^\s'\"&]{6,}"), 1, 0))
    return out


_RULES = _redact_rules()


def redact(text: Any) -> str:
    """Every secret-looking value → [redacted:<id>] (session@1 rules). Idempotent."""
    out = text if isinstance(text, str) else ""
    for rid, rx, pre, post in _RULES:
        def sub(m: re.Match[str], rid: str = rid, pre: int = pre, post: int = post) -> str:
            return f"{(m.group(pre) or '') if pre else ''}[redacted:{rid}]{(m.group(post) or '') if post else ''}"
        try:
            out = rx.sub(sub, out)
        except (IndexError, re.error):
            continue
    return out


def redact_any(v: Any) -> Any:
    if isinstance(v, str):
        return redact(v)
    if isinstance(v, list):
        return [redact_any(x) for x in v]
    if isinstance(v, dict):
        return {k: redact_any(x) for k, x in v.items()}
    return v


def split_text(text: str, limit: int = CHUNK_MAX) -> list[str]:
    """A long text → chunks of at most `limit` characters, cut on line ends where there is one."""
    out = []
    while len(text) > limit:
        cut = text.rfind("\n", 0, limit)
        cut = cut + 1 if cut > limit // 2 else limit
        out.append(text[:cut])
        text = text[cut:]
    if text:
        out.append(text)
    return out


def first_sentence(text: str, limit: int = 160) -> str:
    line = next((ln.strip() for ln in text.splitlines() if ln.strip()), "")
    line = re.sub(r"^[#>*\-\s]+", "", line)
    m = re.search(r"(?<=[.!?])\s", line)
    if m and m.start() <= limit:
        line = line[: m.start()]
    return line[:limit].rstrip(" :.")


def content_text(c: Any) -> str:
    if isinstance(c, str):
        return c
    if isinstance(c, list):
        return "\n".join(t for t in (content_text(b.get("text") if isinstance(b, dict) and b.get("type") == "text" else (b if isinstance(b, str) else "")) for b in c) if t)
    return ""


def pricing() -> dict[str, dict[str, float]]:
    try:
        return json.loads((REPO / "framework/schemas/model-pricing.json").read_text()).get("models") or {}
    except (OSError, ValueError):
        return {}


_PRICES = pricing()


def family(model: str) -> str:
    m = (model or "").lower()
    return next((f for f in _PRICES if f in m), "")


def price(tokens: dict[str, int], model: str) -> float:
    p = _PRICES.get(family(model))
    if not p:
        return 0.0
    return sum(tokens.get(k, 0) * float(p.get(k, 0)) for k in fold.TOKEN_KINDS) / 1e6


def usage_tokens(u: Any) -> dict[str, int]:
    u = u if isinstance(u, dict) else {}
    return fold.tokens({"input": u.get("input_tokens"), "output": u.get("output_tokens"), "cacheRead": u.get("cache_read_input_tokens"),
                        "cacheWrite": u.get("cache_creation_input_tokens")})


# ── where the fixer is ────────────────────────────────────────────────────────────────────────────────────────────────

def source() -> dict[str, Any]:
    """The fixer to watch: { run, title, model, output, plan, capMs, capUsd, unit, session, stop, stopper }."""
    env = os.environ
    out: dict[str, Any] = {"run": env.get("AXF_FIXER_WATCH_RUN", ""), "title": env.get("AXF_FIXER_WATCH_TITLE", ""), "model": "",
                           "output": env.get("AXF_FIXER_WATCH_OUTPUT", ""), "plan": env.get("AXF_FIXER_WATCH_PLAN", ""),
                           "capMs": 0, "capUsd": 0.0, "unit": env.get("AXF_FIXER_WATCH_UNIT", ""), "session": env.get("AXF_FIXER_WATCH_SESSION", ""),
                           "stop": env.get("AXF_FIXER_WATCH_STOP", ""), "stopper": None}
    try:
        out["capMs"] = max(0, int(float(env.get("AXF_FIXER_WATCH_CAP_MIN", "0") or 0) * 60_000))
        out["capUsd"] = max(0.0, float(env.get("AXF_FIXER_WATCH_CAP_USD", "0") or 0))
    except ValueError:
        pass
    provider = plugin_services.get(SOURCE)
    if provider is not None:
        try:
            given = provider.source() if callable(getattr(provider, "source", None)) else {}
        except Exception:  # noqa: BLE001 — a broken provider leaves the environment's answer standing
            given = {}
        if isinstance(given, dict):
            for k in ("run", "title", "model", "output", "plan", "unit", "session"):
                if isinstance(given.get(k), str) and given[k]:
                    out[k] = given[k]
            for k in ("capMs", "capUsd"):
                if isinstance(given.get(k), (int, float)) and not isinstance(given.get(k), bool) and given[k] > 0:
                    out[k] = given[k]
        if callable(getattr(provider, "stop", None)):
            out["stopper"] = provider.stop
    return out


def stop_fixer(src: dict[str, Any], reason: str) -> dict[str, Any]:
    """Stop the fixer process. → { ok, message }. Never raises."""
    if callable(src.get("stopper")):
        try:
            r = src["stopper"](reason)
        except Exception as e:  # noqa: BLE001 — the answer says what failed
            return {"ok": False, "message": f"the fixer's own stop failed: {str(e)[:200]}"}
        ok = r.get("ok", r.get("state") in ("done", "started")) if isinstance(r, dict) else bool(r)
        return {"ok": bool(ok), "message": (r.get("message") if isinstance(r, dict) else "") or ("stopped" if ok else "the fixer's own stop refused")}
    if src.get("stop"):
        argv = shlex.split(src["stop"])
    elif src.get("unit"):
        argv = ["systemctl", "stop", src["unit"]]
    elif src.get("session"):
        argv = ["tmux", "kill-session", "-t", src["session"]]
    else:
        return {"ok": False, "message": "no way to stop the fixer is set up here (AXF_FIXER_WATCH_UNIT, AXF_FIXER_WATCH_SESSION or AXF_FIXER_WATCH_STOP)"}
    try:
        p = subprocess.run(argv, capture_output=True, text=True, timeout=STOP_TIMEOUT_S)
    except (OSError, subprocess.TimeoutExpired) as e:
        return {"ok": False, "message": f"could not stop the fixer: {str(e)[:200]}"}
    if p.returncode == 0:
        return {"ok": True, "message": "stopped"}
    return {"ok": False, "message": redact((p.stderr or p.stdout).strip()[-300:]) or f"exit {p.returncode}"}


# ── the store: one row per event ──────────────────────────────────────────────────────────────────────────────────────

class Store:
    """Event rows through the console's data layer (ds.plugin): events/<run>/<seq>.json."""

    @property
    def d(self) -> ds.PluginData:
        return ds.plugin(FOLDER)

    @staticmethod
    def rel(run: str, seq: int) -> str:
        return f"events/{run}/{seq:08d}.json"

    def _list(self, rel: str) -> list[str]:
        try:
            return ds.list_files(self.d.path(rel))
        except (ds.DataStoreError, OSError, ValueError):
            return []

    def runs(self) -> list[str]:
        seen: dict[str, None] = {}
        for name in self._list("events"):
            head, _, rest = name.partition("/")
            if rest and fold.is_id(head):
                seen.setdefault(head)
        return list(seen)

    def seqs(self, run: str) -> list[int]:
        if not fold.is_id(run):
            return []
        out = []
        for name in self._list(f"events/{run}"):
            stem = name[:-5] if name.endswith(".json") and "/" not in name else ""
            if stem.isdigit():
                out.append(int(stem))
        return sorted(out)

    def row(self, run: str, seq: int) -> dict[str, Any] | None:
        try:
            doc = self.d.read_json(self.rel(run, seq), None)
        except (ds.DataStoreError, ValueError, OSError):
            return None
        return doc if isinstance(doc, dict) else None

    def event(self, run: str, seq: int) -> dict[str, Any] | None:
        row = self.row(run, seq)
        if row is None:
            return None
        row.pop("cursor", None)
        return row

    def write(self, ev: dict[str, Any], cursor: dict[str, Any] | None = None) -> None:
        self.d.write_json(self.rel(ev["run"], ev["seq"]), {**ev, "cursor": cursor} if cursor is not None else ev)

    def last_cursor(self, run: str) -> tuple[int, dict[str, Any] | None]:
        """The newest seq stored and the newest cursor at or before it."""
        seqs = self.seqs(run)
        if not seqs:
            return 0, None
        for seq in reversed(seqs[-400:]):
            row = self.row(run, seq)
            if row is not None and isinstance(row.get("cursor"), dict):
                return seqs[-1], row["cursor"]
        return seqs[-1], None


STORE = Store()


# ── the writer: one per run ───────────────────────────────────────────────────────────────────────────────────────────

Listener = Callable[[dict[str, Any]], None]
_listeners: list[Listener] = []


def on_event(fn: Listener) -> None:
    """Called with every event right after it is stored (the routes feed their live streams from it)."""
    if fn not in _listeners:
        _listeners.append(fn)


class Writer:
    """Assigns seq for one run and stores every event before it tells anyone. Keeps the folded state as it goes."""

    def __init__(self, run: str, store: Store | None = None):
        self.run = run
        self.store = store or STORE
        self.lock = threading.RLock()
        self.fold = fold.Fold(run)
        for seq in self.store.seqs(run):
            ev = self.store.event(run, seq)
            if ev is not None:
                self.fold.apply(ev)

    @property
    def state(self) -> dict[str, Any]:
        return self.fold.state

    @property
    def seq(self) -> int:
        return self.state["seq"]

    @property
    def ended(self) -> bool:
        return self.state["run"]["state"] == "ended"

    def emit(self, kind: str, at: str = "", cursor: dict[str, Any] | None = None, **fields: Any) -> dict[str, Any] | None:
        """Store one event and fold it in. None when the run has ended: nothing follows the `ended` event."""
        with self.lock:
            if self.ended:
                return None
            ev = {"v": 1, "run": self.run, "seq": self.seq + 1, "at": iso_of(at) or now_iso(), "kind": kind, **redact_any(fields)}
            self.store.write(ev, cursor)
            self.fold.apply(ev)
        for fn in list(_listeners):
            try:
                fn(ev)
            except Exception:  # noqa: BLE001 — a listener never stops the writer
                pass
        return ev

    def mark(self, cursor: dict[str, Any]) -> None:
        """Put the cursor on the newest row (the end of a batch)."""
        with self.lock:
            if not self.seq:
                return
            row = self.store.event(self.run, self.seq)
            if row is not None:
                self.store.write(row, cursor)


_writers: dict[str, Writer] = {}
_writers_lock = threading.Lock()


def writer(run: str) -> Writer:
    with _writers_lock:
        w = _writers.get(run)
        if w is None:
            w = _writers[run] = Writer(run)
        return w


def forget_writers() -> None:
    with _writers_lock:
        _writers.clear()


# ── the translator: log lines → event bodies (pure but for its own memory) ────────────────────────────────────────────

class Tracker:
    """What the translator remembers between two lines of one run. `dump()` goes into the cursor, `load()` reads it back."""

    def __init__(self, title: str = "", model: str = ""):
        self.title = title
        self.model = model
        self.n = 0                       # ids handed out
        self.plan = ""                   # the plan in hand
        self.plan_steps: list[str] = []  # its steps as last written
        self.decision = ""               # the decision in hand
        self.pending = ""                # what the fixer wrote since its last tool call: the next decision's words
        self.open: dict[str, dict[str, str]] = {}  # tool_use id → { id, title, plain }
        self.last_node = ""              # where the next usage is booked
        self.messages: dict[str, dict[str, int]] = {}  # message id → tokens already counted
        self.total = fold.cost()
        self.started = False

    def dump(self) -> dict[str, Any]:
        return {"title": self.title, "model": self.model, "n": self.n, "plan": self.plan, "planSteps": self.plan_steps, "decision": self.decision,
                "pending": self.pending[-2000:], "open": self.open, "lastNode": self.last_node,
                "messages": dict(list(self.messages.items())[-60:]), "total": self.total, "started": self.started}

    def load(self, d: Any) -> "Tracker":
        if isinstance(d, dict):
            self.title, self.model = str(d.get("title") or self.title), str(d.get("model") or self.model)
            self.n = int(d.get("n") or 0)
            self.plan, self.decision, self.pending = str(d.get("plan") or ""), str(d.get("decision") or ""), str(d.get("pending") or "")
            self.plan_steps = [s for s in d.get("planSteps") or [] if isinstance(s, str)]
            self.open = {k: v for k, v in (d.get("open") or {}).items() if isinstance(v, dict)}
            self.last_node = str(d.get("lastNode") or "")
            self.messages = {k: fold.tokens(v) for k, v in (d.get("messages") or {}).items()}
            self.total = fold.cost(d.get("total"))
            self.started = bool(d.get("started"))
        return self

    def new_id(self, prefix: str) -> str:
        self.n += 1
        return f"{prefix}-{self.n:04d}"


Body = dict[str, Any]


def _say(text: str, tone: str = "info", node: str = "") -> Body:
    return {"kind": "say", "text": text[:SAY_MAX], "tone": tone, "node": node}


def _output(text: str, stream: str = "out", node: str = "") -> list[Body]:
    return [{"kind": "output", "stream": stream, "text": t, "node": node} for t in split_text(text)]


def _ensure_plan(t: Tracker, out: list[Body]) -> str:
    if not t.plan:
        t.plan = t.new_id("plan")
        title = t.title or "Fix what is broken"
        out.append({"kind": "plan", "id": t.plan, "parent": "", "title": title[:TITLE_MAX], "detail": {"goal": title}})
        out.append(_say(TEMPLATES["plan"].format(title=title), node=t.plan))
    return t.plan


def _ensure_decision(t: Tracker, out: list[Body]) -> str:
    """The decision the next action hangs under: the fixer's own words since its last tool call, or a synthesized one."""
    words = t.pending.strip()
    if words or not t.decision:
        plan = _ensure_plan(t, out)
        t.decision = t.new_id("d")
        title = first_sentence(words) or "Run the next step of the plan"
        body: Body = {"kind": "decision", "id": t.decision, "parent": plan, "title": title[:TITLE_MAX]}
        if words:
            body["detail"] = {"why": words[:2000]}
            out.append(body)
            out.append(_say(title + ".", node=t.decision))  # the fixer's own summary of the step
        else:
            out.append(body)
        t.pending = ""
    return t.decision


def tool_words(name: str, inp: Any) -> tuple[str, str, Body]:
    """A tool call → (row title, plain-English words, detail)."""
    inp = inp if isinstance(inp, dict) else {}
    key = str(name or "").lower()
    title, plain = TOOL_WORDS.get(key, (f"Use {name or 'a tool'}", "Using a tool"))
    detail: Body = {"tool": key or "tool"}
    described = inp.get("description") if isinstance(inp.get("description"), str) else ""
    if isinstance(inp.get("command"), str):
        detail["commands"] = [inp["command"][:2000]]
        title = described or f"Run: {inp['command'].splitlines()[0][:120]}" if inp["command"].strip() else title
        plain = described or plain
    path = next((inp[k] for k in ("file_path", "path", "notebook_path") if isinstance(inp.get(k), str) and inp[k]), "")
    if path:
        detail["files"] = [path[:400]]
        if key in ("edit", "multiedit", "write", "read", "notebookedit"):
            title = f"{title} {Path(path).name}"
    if isinstance(inp.get("pattern"), str) and key in ("grep", "glob"):
        title = f"{title}: {inp['pattern'][:80]}"
    if key == "task" and described:
        title, plain = described, described
    return title[:TITLE_MAX], plain, detail


def _todo_plan(t: Tracker, inp: Any, out: list[Body]) -> None:
    todos = [x for x in (inp.get("todos") if isinstance(inp, dict) else None) or [] if isinstance(x, dict) and isinstance(x.get("content"), str)]
    if not todos:
        return
    steps = [x["content"][:300] for x in todos][:100]
    done = all(x.get("status") == "completed" for x in todos)
    same = bool(t.plan_steps) and (set(t.plan_steps) & set(steps))
    if not same:
        # a new list of steps is a new plan: the first hangs at the top, a later one under the decision that called for it
        parent = (t.decision or t.plan) if t.plan else ""
        t.plan = t.new_id("plan")
        title = (t.title if not parent and t.title else steps[0])[:TITLE_MAX]
        out.append({"kind": "plan", "id": t.plan, "parent": parent, "title": title, "detail": {"goal": title, "steps": steps}})
        out.append(_say(TEMPLATES["plan-steps"].format(n=len(steps), title=title), node=t.plan))
        t.decision, t.plan_steps = "", steps
        return
    new = [s for s in steps if s not in t.plan_steps]
    body: Body = {"kind": "plan", "id": t.plan}
    if new:
        body["detail"] = {"steps": new}
        t.plan_steps = [*t.plan_steps, *new]
    if done:
        body["status"] = "passed"
    if len(body) > 2:
        out.append(body)


def from_session(t: Tracker, line: str) -> tuple[list[Body], str]:
    """One line of the stream-json output log → event bodies, and the line's own time ('' when it has none)."""
    raw = line.rstrip("\r\n")
    if not raw.strip():
        return [], ""
    try:
        ev = json.loads(raw)
    except ValueError:
        return _output(raw + "\n", "err", t.last_node if t.open else ""), ""
    if not isinstance(ev, dict):
        return _output(raw + "\n"), ""
    at = iso_of(ev.get("timestamp")) or iso_of(ev.get("at"))
    out: list[Body] = []
    msg = ev.get("message") if isinstance(ev.get("message"), dict) else {}
    kind = ev.get("type")

    if kind == "system":
        if ev.get("subtype") == "init":
            t.model = str(ev.get("model") or t.model)
            out.append({"kind": "run", "state": "running", "model": t.model, "session": str(ev.get("session_id") or "")[:120], **({"title": t.title[:TITLE_MAX]} if t.title else {})})
            if not t.started:
                t.started = True
                out.append(_say(TEMPLATES["run-start"]))
            out += _output(f"[session started{' · ' + t.model if t.model else ''}]\n")
        elif isinstance(ev.get("content"), str) or isinstance(ev.get("text"), str):
            out += _output(str(ev.get("content") or ev.get("text")) + "\n")
    elif kind == "assistant":
        blocks = msg.get("content")
        blocks = blocks if isinstance(blocks, list) else ([{"type": "text", "text": blocks}] if isinstance(blocks, str) else [])
        for b in blocks:
            if not isinstance(b, dict):
                continue
            if b.get("type") == "text" and isinstance(b.get("text"), str) and b["text"].strip():
                t.pending = (t.pending + "\n" + b["text"]).strip()
                out += _output(b["text"].rstrip("\n") + "\n")
            elif b.get("type") in ("tool_use", "server_tool_use"):
                name, inp = str(b.get("name") or ""), b.get("input")
                if name.lower() == "todowrite":
                    _todo_plan(t, inp, out)
                    continue
                decision = _ensure_decision(t, out)
                title, plain, detail = tool_words(name, inp)
                aid = t.new_id("a")
                t.open[str(b.get("id") or aid)] = {"id": aid, "title": title, "plain": plain}
                t.last_node = aid
                out.append({"kind": "action-start", "id": aid, "parent": decision, "title": title, "detail": detail})
                shown = (detail.get("commands") or [""])[0] or json.dumps(inp, default=str)[:CHUNK_MAX]
                out += _output(f"$ {shown}\n" if detail.get("commands") else f"[{name}] {shown}\n", "in", aid)
        usage = msg.get("usage")
        if isinstance(usage, dict):
            out += _cost(t, str(msg.get("id") or ev.get("uuid") or ""), str(msg.get("model") or t.model), usage_tokens(usage))
        if isinstance(ev.get("error"), str) and ev["error"]:
            out += _output(f"Error: {ev['error']}\n", "err")
    elif kind == "user":
        c = msg.get("content", ev.get("content"))
        for b in c if isinstance(c, list) else ([{"type": "text", "text": c}] if isinstance(c, str) else []):
            if not isinstance(b, dict):
                continue
            if b.get("type") == "tool_result":
                act = t.open.pop(str(b.get("tool_use_id") or ""), None)
                text = content_text(b.get("content"))
                failed = b.get("is_error") is True
                node = act["id"] if act else ""
                if text.strip():
                    out += _output(text.rstrip("\n") + "\n", "err" if failed else "out", node)
                if act:
                    detail: Body = {"output": text[-OUTPUT_DETAIL_MAX:]}
                    if failed:
                        detail["errors"] = [ln[:2000] for ln in text.strip().splitlines()[-5:] if ln.strip()]
                        detail["summary"] = "This step failed."
                    code = re.search(r"[Ee]xit code:? (\d+)", text)
                    if code:
                        detail["exitCode"] = int(code.group(1))
                    out.append({"kind": "action-end", "id": node, "status": "failed" if failed else "passed", "detail": detail})
                    if failed:
                        out.append(_say(TEMPLATES["action-failed"].format(title=act.get("plain") or "one step"), "warn", node))
            elif b.get("type") == "text" and isinstance(b.get("text"), str) and b["text"].strip():
                out += _output(b["text"].rstrip("\n") + "\n", "in")
    elif kind == "result":
        ok = ev.get("subtype") == "success" and ev.get("is_error") is not True
        text = ev.get("result") if isinstance(ev.get("result"), str) else ""
        if text.strip():
            out += _output(text.rstrip("\n") + "\n")
        if isinstance(ev.get("total_cost_usd"), (int, float)) and not isinstance(ev.get("total_cost_usd"), bool) and ev["total_cost_usd"] > t.total["usd"]:
            delta = fold.usd(ev["total_cost_usd"] - t.total["usd"])
            t.total = {"tokens": t.total["tokens"], "usd": fold.usd(ev["total_cost_usd"])}
            out.append({"kind": "cost", "node": "", "tokens": fold.tokens(), "usd": delta, "total": t.total, "model": t.model, "estimated": False})
        for act in t.open.values():  # a session that ends with a call in the air: the call did not finish
            out.append({"kind": "action-end", "id": act["id"], "status": "skipped", "detail": {"summary": "The session ended before this step finished."}})
        t.open = {}
        why = first_sentence(text, 300) if text else ("" if ok else str(ev.get("subtype") or "the session ended with an error").replace("_", " "))
        out.append(_say(TEMPLATES["ended-passed"] if ok else TEMPLATES["ended-failed"].format(why=why or "no reason given"), "good" if ok else "bad"))
        out.append({"kind": "run", "state": "ended", "outcome": "passed" if ok else "failed", "why": why[:600]})
    elif kind == "error":
        err = ev.get("error")
        out += _output(f"Error: {err if isinstance(err, str) else json.dumps(err if err is not None else ev, default=str)}\n", "err")
    return out, at


def _cost(t: Tracker, message_id: str, model: str, tokens: dict[str, int]) -> list[Body]:
    """A usage report → one cost event for what grew since this message was last counted."""
    seen = t.messages.get(message_id, fold.tokens()) if message_id else fold.tokens()
    delta = {k: max(0, tokens[k] - seen[k]) for k in fold.TOKEN_KINDS}
    if not any(delta.values()):
        return []
    if message_id:
        t.messages[message_id] = {k: max(tokens[k], seen[k]) for k in fold.TOKEN_KINDS}
        while len(t.messages) > 200:
            t.messages.pop(next(iter(t.messages)))
    spent = fold.usd(price(delta, model or t.model))
    t.total = fold.add_cost(t.total, {"tokens": delta, "usd": spent})
    return [{"kind": "cost", "node": t.last_node or t.decision or t.plan, "tokens": delta, "usd": spent, "total": t.total, "model": (model or t.model)[:80], "estimated": True}]


def from_plan(t: Tracker, line: str) -> tuple[list[Body], str]:
    """One line of the fixer's own plan log → event bodies. A line that is not one of PLAN_KINDS is dropped."""
    try:
        ev = json.loads(line)
    except ValueError:
        return [], ""
    if not isinstance(ev, dict) or ev.get("kind") not in PLAN_KINDS:
        return [], ""
    at = iso_of(ev.get("at"))
    kind = ev["kind"]
    summary = ev.get("summary") if isinstance(ev.get("summary"), str) else ""
    body: Body = {k: v for k, v in ev.items() if k not in ("v", "run", "seq", "at", "summary")}
    out: list[Body] = []
    node = body.get("id") if fold.is_id(body.get("id")) else ""
    title = str(body.get("title") or "")
    if kind == "plan":
        if not node:
            return [], at
        body["parent"] = body.get("parent") if fold.is_id(body.get("parent")) else ""
        fresh = node != t.plan
        t.plan, t.decision = node, "" if fresh else t.decision
        steps = (body.get("detail") or {}).get("steps") if isinstance(body.get("detail"), dict) else None
        if isinstance(steps, list):
            t.plan_steps = [s for s in steps if isinstance(s, str)]
        out.append(body)
        if summary or (fresh and title):
            out.append(_say(summary or TEMPLATES["plan"].format(title=title), node=node))
    elif kind == "decision":
        if not node:
            return [], at
        if not fold.is_id(body.get("parent")):
            body["parent"] = _ensure_plan(t, out)
        fresh = node != t.decision
        t.decision, t.pending = node, ""
        out.append(body)
        if summary or (fresh and title):
            out.append(_say(summary or TEMPLATES["decision"].format(title=title), node=node))
    elif kind == "action-start":
        if not node or not title:
            return [], at
        if not fold.is_id(body.get("parent")):
            body["parent"] = _ensure_decision(t, out)
        t.last_node = node
        out.append(body)
        if summary:
            out.append(_say(summary, node=node))
    elif kind in ("action-detail", "action-end"):
        if not node:
            return [], at
        out.append(body)
        failed = kind == "action-end" and body.get("status") == "failed"
        if summary or failed:
            out.append(_say(summary or TEMPLATES["action-failed"].format(title="one step"), "warn" if failed else "info", node))
    elif kind == "say":
        if isinstance(body.get("text"), str) and body["text"].strip():
            out.append(_say(body["text"], body.get("tone") if body.get("tone") in fold.TONES else "info", body.get("node") if fold.is_id(body.get("node")) else ""))
    elif kind == "run":
        if body.get("state") in fold.RUN_STATES:
            if isinstance(body.get("title"), str) and body["title"]:
                t.title = body["title"]
            if summary:
                out.append(_say(summary))
            out.append(body)
    elif kind == "cost":
        delta = fold.cost({"tokens": body.get("tokens"), "usd": body.get("usd")})
        t.total = fold.cost(body["total"]) if isinstance(body.get("total"), dict) else fold.add_cost(t.total, delta)
        out.append({"kind": "cost", "node": body.get("node") if fold.is_id(body.get("node")) else "", "tokens": delta["tokens"], "usd": delta["usd"],
                    "total": t.total, "model": str(body.get("model") or t.model)[:80], "estimated": body.get("estimated") is True})
    return out, at


# ── tailing ───────────────────────────────────────────────────────────────────────────────────────────────────────────

class Tail:
    """Reads the complete new lines of one file from a byte offset. A file that shrank or was replaced starts again at 0."""

    def __init__(self, path: str = ""):
        self.path = path
        self.offset = 0
        self.inode = 0

    def dump(self) -> dict[str, Any]:
        return {"path": self.path, "offset": self.offset, "inode": self.inode}

    def load(self, d: Any) -> "Tail":
        if isinstance(d, dict) and d.get("path") == self.path:
            self.offset, self.inode = int(d.get("offset") or 0), int(d.get("inode") or 0)
        return self

    def lines(self) -> list[str]:
        if not self.path:
            return []
        try:
            st = os.stat(self.path)
        except OSError:
            return []
        if (self.inode and st.st_ino != self.inode) or st.st_size < self.offset:
            self.offset = 0
        self.inode = st.st_ino
        if st.st_size == self.offset:
            return []
        try:
            with open(self.path, "rb") as f:
                f.seek(self.offset)
                data = f.read(READ_MAX)
        except OSError:
            return []
        end = data.rfind(b"\n")
        if end < 0:
            if len(data) < READ_MAX:
                return []  # a line still being written
            end = len(data) - 1
        self.offset += end + 1
        return data[: end + 1].decode("utf-8", "replace").splitlines()


def peek_session(path: str) -> str:
    """The session id on the first `init` line of an output log ('' when there is none yet)."""
    try:
        with open(path, "rb") as f:
            head = f.read(65536).decode("utf-8", "replace")
    except OSError:
        return ""
    for line in head.splitlines():
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        if isinstance(ev, dict) and ev.get("type") == "system" and ev.get("subtype") == "init":
            return str(ev.get("session_id") or "")
    return ""


def run_id_for(src: dict[str, Any]) -> str:
    """The id of the run the source is on: the one it names, else one made from the session id in its output log."""
    named = slug(src.get("run"))
    if named:
        return named
    session = peek_session(src.get("output") or "")
    if session:
        return slug(f"run-{session[:12]}") or ""
    if src.get("plan") and os.path.exists(src["plan"]):
        try:
            return f"run-{int(os.stat(src['plan']).st_ctime)}"
        except OSError:
            return ""
    return ""


class Ingest:
    """Follows one fixer: tails its two logs into events and keeps the timer and the health strip current."""

    def __init__(self, src: dict[str, Any] | None = None):
        self.src = src
        self.run = ""
        self.w: Writer | None = None
        self.t = Tracker()
        self.out = Tail()
        self.plan = Tail()
        self.health_s = HEALTH_DEFAULT_S
        self._beat = 0.0
        self._action_since: dict[str, float] = {}
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self.lock = threading.RLock()

    # the run in hand ─────────────────────────────────────────────────────────

    def source(self) -> dict[str, Any]:
        return self.src if self.src is not None else source()

    def _attach(self) -> bool:
        src = self.source()
        run = run_id_for(src)
        if not run:
            return False
        if run != self.run:
            self.run, self.w = run, writer(run)
            self.t = Tracker(src.get("title") or "", src.get("model") or "")
            self.out, self.plan = Tail(src.get("output") or ""), Tail(src.get("plan") or "")
            self._action_since = {}
            _, cursor = self.w.store.last_cursor(run)
            if cursor:
                self.t.load(cursor.get("tracker"))
                self.out.load(cursor.get("output"))
                self.plan.load(cursor.get("plan"))
            if not self.w.seq:
                cap = {"ms": int(src.get("capMs") or 0), "usd": fold.usd(src.get("capUsd") or 0)}
                self.w.emit("run", state="starting", outcome="", title=(src.get("title") or "")[:TITLE_MAX], model=src.get("model") or "", cap=cap, cursor=self._cursor())
                self._timer()
        self._src = src
        return True

    def _cursor(self) -> dict[str, Any]:
        return {"tracker": self.t.dump(), "output": self.out.dump(), "plan": self.plan.dump()}

    # one pass ────────────────────────────────────────────────────────────────

    def poll(self) -> int:
        """Read what is new in both logs, write it, keep the clocks and the health current. → events written."""
        with self.lock:
            if not self._attach() or self.w is None:
                return 0
            w, before = self.w, self.w.seq
            wrote = False
            for tail, translate in ((self.plan, from_plan), (self.out, from_session)):
                for line in tail.lines():
                    bodies, at = translate(self.t, line)
                    for b in bodies:
                        kind = b.pop("kind")
                        if kind == "run" and b.get("state") != "ended" and all(w.state["run"].get(k) == v for k, v in b.items() if k != "cap"):
                            continue  # a header that says nothing new
                        ev = w.emit(kind, at=at, **b)
                        if ev is not None:
                            wrote = True
                            if kind == "action-start":
                                self._action_since[ev["id"]] = time.monotonic()
                            elif kind == "action-end":
                                self._action_since.pop(ev["id"], None)
            if wrote:
                w.mark(self._cursor())
            live = not w.ended
            if live and time.monotonic() - self._beat >= self.health_s:
                self._beat = time.monotonic()
                self._timer()
                try:
                    w.emit("health", **health.sample())
                except OSError:
                    pass
                self._cap()
            return w.seq - before

    def _elapsed_ms(self) -> int:
        assert self.w is not None
        start = parse_ms(self.w.state["run"]["startedAt"]) or parse_ms(next((n["startedAt"] for n in self.w.state["nodes"]), "")) or parse_ms(now_iso())
        return max(0, int((parse_ms(now_iso()) or 0) - (start or 0)))

    def _timer(self) -> None:
        if self.w is None or self.w.ended:
            return
        st = self.w.state
        cap_ms = st["run"]["cap"]["ms"]
        elapsed = self._elapsed_ms() if st["run"]["state"] != "starting" else 0
        running = [n for n in st["nodes"] if n["type"] == "action" and n["status"] == "running"]
        action = running[-1] if running else None
        action_ms = 0
        if action is not None:
            since = self._action_since.get(action["id"])
            started = parse_ms(action["startedAt"])
            action_ms = int((time.monotonic() - since) * 1000) if since is not None else max(0, int((parse_ms(now_iso()) or 0) - started)) if started else 0
        self.w.emit("timer", elapsedMs=elapsed, capMs=cap_ms, leftMs=max(0, cap_ms - elapsed) if cap_ms else 0,
                    action=action["id"] if action else "", actionElapsedMs=action_ms)

    def _cap(self) -> None:
        """A cap that ran out ends the run: the runner's job, not the page's."""
        if self.w is None or self.w.ended:
            return
        st = self.w.state
        cap = st["run"]["cap"]
        over_time = cap["ms"] and st["run"]["state"] == "running" and self._elapsed_ms() >= cap["ms"]
        over_spend = cap["usd"] and st["cost"]["usd"] >= cap["usd"]
        if over_time or over_spend:
            self.kill("cap", "The time cap ran out." if over_time else "The spending cap ran out.")

    # the kill switch ─────────────────────────────────────────────────────────

    def kill(self, by: str, why: str) -> dict[str, Any]:
        """Stop the fixer and say so on the stream: requested → stopping → done + run ended, or refused."""
        with self.lock:
            if not self._attach() or self.w is None:
                return {"ok": False, "phase": "refused", "message": "There is no fixer run to stop."}
            w = self.w
            if w.ended:
                return {"ok": False, "phase": "refused", "run": w.run, "message": "The run has already ended."}
            if w.state["kill"]["phase"] in ("requested", "stopping"):
                return {"ok": True, "phase": w.state["kill"]["phase"], "run": w.run, "message": "The kill switch was already pulled: one kill is under way."}
            by, why = (by or "console")[:80], why[:600]
            w.emit("kill", phase="requested", by=by, why=why)
            w.emit("say", text=TEMPLATES["kill-requested"], tone="warn", node="")
            w.emit("run", state="stopping")
            w.emit("kill", phase="stopping", by=by, why=why)
            r = stop_fixer(self._src, why)
            if not r["ok"]:
                w.emit("kill", phase="refused", by=by, why=r["message"][:600])
                w.emit("say", text=TEMPLATES["kill-refused"].format(why=r["message"])[:SAY_MAX], tone="bad", node="")
                w.emit("run", state="running")
                return {"ok": False, "phase": "refused", "run": w.run, "message": r["message"]}
            capped = by == "cap"
            w.emit("kill", phase="done", by=by, why=why)
            w.emit("say", text=TEMPLATES["ended-capped" if capped else "kill-done"], tone="warn", node="")
            self._timer()
            w.emit("run", state="ended", outcome="capped" if capped else "killed", why=why, cursor=self._cursor())
            return {"ok": True, "phase": "done", "run": w.run, "message": "The fixer was stopped."}

    # the loop ────────────────────────────────────────────────────────────────

    def follow(self, once: bool = False) -> None:
        while not self._stop.is_set():
            try:
                self.poll()
            except Exception as e:  # noqa: BLE001 — the tailer outlives one bad pass
                print(f"fixer-watch ingest: {e}", file=sys.stderr)
            if once:
                return
            self._stop.wait(POLL_S)

    def start(self) -> None:
        if self._thread is None or not self._thread.is_alive():
            self._stop.clear()
            self._thread = threading.Thread(target=self.follow, name="fixer-watch-ingest", daemon=True)
            self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    def set_health_interval(self, seconds: float) -> float:
        self.health_s = max(HEALTH_MIN_S, min(HEALTH_MAX_S, float(seconds)))
        return self.health_s


INGEST = Ingest()


if __name__ == "__main__":
    if sys.argv[1:2] != ["follow"]:
        print(__doc__.strip().splitlines()[-1].strip(), file=sys.stderr)
        raise SystemExit(2)
    INGEST.follow(once="--once" in sys.argv)
