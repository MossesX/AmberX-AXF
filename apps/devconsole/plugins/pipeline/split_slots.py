"""A build that could use more slots than it does (Dec 29 2026).

    run(SP, PV, DRV, D, check)   SP = the splitter module, PV = the pipeline module, DRV = host/driver.py, D = drive.py

Fails when:
- a build of three or more steps that never runs two side by side, with more than one step slot, is not told about
  (`narrow`), or one is told about that has fewer steps, one slot only, or a round with two steps in it
- the reason does not say what ties the steps together: the file they all change, the step whose work a step needs
  (with the splitter's why), the file two steps share, a step that lists no file; or a notes file counts as a tie
- the driver does not make it an event, or drive.py does not tell it once as a warning with one phone notice
- step slots free while a step that could start waits for its round are not seen (`idle_slots`), or are claimed when
  the step still needs a step's work, shares a file with an unfinished step before it, lists no file, waits on another
  build's run, when no slot is left over, or while the pipeline is paused
- the idle slots are told before ten minutes, told twice, not written to the split log, or not closed when over
- a line added to the split log later drops the lines that were there, or is added twice
"""
from __future__ import annotations

from typing import Any, Callable


class Studio:
    """A stand-in Build Studio: one building build, its groups, the step slots, what was reported."""

    def __init__(self, steps: list[dict], groups: list[list[str]], free: int = 2, total: int = 6, free_for: int | None = None,
                 paused: bool = False, waits: list[str] | None = None, split: dict | None = None):
        self.b = {"id": "p-1", "title": "Deals Desk", "status": "building", "steps": steps, "build": {"split": split or {"how": "words", "lines": ["round 1: step 1"]}}}
        self.groups, self.free, self.total, self.free_for, self.paused, self.waits = groups, free, total, free_for, paused, waits or []
        self.reports: list[dict] = []

    def next(self, limit=1, lane="live"):
        return []

    def running(self, lane="live"):
        return [self.b]

    def control(self, lane="live"):
        return {"paused": self.paused, "stepSlots": {"total": self.total, "used": self.total - self.free, "free": self.free}}

    def parallel_groups(self, item_id):
        return self.groups

    def step_slots(self, item_id=""):
        return {"total": self.total, "free": self.free, **({"freeFor": self.free if self.free_for is None else self.free_for} if item_id else {})}

    def step_waits(self, item_id, steps=None):
        return [{"step": x, "waitingOn": [{"title": "Other build"}]} for x in steps or [] if x in self.waits]

    def report(self, report, by="pipeline"):
        self.reports.append(report)
        if isinstance(report.get("split"), dict):
            self.b["build"]["split"] = report["split"]
        return {"ok": True, "item": self.b}


class Teller:
    """A stand-in for drive.py's Teller: the alerts as the plugin's table would keep them."""

    def __init__(self):
        self.rows: dict[str, dict] = {}
        self.calls: list[tuple] = []
        self.phone: list[str] = []

    def open(self):
        return dict(self.rows)

    def alert(self, severity, key, title, body, meta=None, phone=False):
        old = self.rows.get(key)
        self.calls.append((severity, key, phone))
        if phone and not (old or {}).get("phone"):
            self.phone.append(key)
        self.rows[key] = {"key": key, "severity": severity, "title": title, "body": body, "firstAt": (old or {}).get("firstAt", self.now * 1000),
                          **({"phone": True} if phone or (old or {}).get("phone") else {})}

    def resolve(self, keys):
        for k in keys:
            self.rows.pop(k, None)

    def other_way(self, title, body):
        raise AssertionError("advice never takes the second road")

    now = 0.0


def run(SP: Any, PV: Any, DRV: Any, D: Any, check: Callable[..., None]) -> None:
    def ck(ok: Any, name: str, detail: Any = "") -> None:
        if not ok and detail != "":
            print(f"      {str(detail)[:1200]}")
        check(bool(ok), name)

    F = "apps/devconsole/plugins/deals/"
    st = lambda i, files, **k: {"id": i, "title": f"Step {i}", "files": files, "status": "todo", **k}  # noqa: E731

    # ── after a split: three or more steps, never two side by side ──────────────────────────────────────────────────
    same = [st("a", [F + "model.ts"]), st("b", [F + "model.ts", F + "index.ts"]), st("c", [F + "model.ts"])]
    n = SP.narrow([["a"], ["b"], ["c"]], same, 6)
    ck(n and n["steps"] == 3 and n["slots"] == 6 and n["note"].startswith(SP.NARROW + ": 3 steps and never two side by side, with 6 step slots")
       and "every step changes deals/model.ts" in n["note"] and n["lines"][0].startswith(SP.NARROW) and n["lines"][1] == "what ties the steps together: every step changes deals/model.ts",
       "slots: three steps on one file, six slots: the build says it could use more slots, and that every step changes that file", n)
    ck(SP.narrow([["a"], ["b"]], same[:2], 6) is None, "slots: a build of two steps is not told about")
    ck(SP.narrow([["a"], ["b"], ["c"]], same, 1) is None, "slots: with one step slot there is nothing more to use: not told about")
    ck(SP.narrow([["a", "b"], ["c"]], [st("a", ["x.ts"]), st("b", ["y.ts"]), st("c", ["x.ts"])], 6) is None, "slots: a build with one round of two steps is not told about")
    chain = [st("a", ["x.ts"]), st("b", ["y.ts"], after=["a"], why="it reads the table step 1 makes"), st("c", ["z.ts"], after=["b"])]
    n = SP.narrow([["a"], ["b"], ["c"]], chain, 4)
    ck(n and n["ties"] == ["step 2 needs the work of step 1 (it reads the table step 1 makes)", "step 3 needs the work of step 2"],
       "slots: steps that wait for each other's work: the reason names each wait and the splitter's why", n)
    mixed = [st("a", ["x.ts", "y.ts"]), st("b", ["y.ts"]), st("c", []), st("d", ["q.ts"])]
    n = SP.narrow([["a"], ["b"], ["c"], ["d"]], mixed, 3)
    ck(n and n["ties"] == ["step 2 and step 1 both change y.ts", "step 3 lists no file, so it runs alone", "step 4 comes after step 3, which lists no file and runs alone"],
       "slots: a shared file, a step with no file and the step after it are each named", n)
    noted = [st("a", ["x.ts", "_claude/memory/STATUS.md"]), st("b", ["x.ts", "_claude/memory/STATUS.md"]), st("c", ["x.ts"])]
    n = SP.narrow([["a"], ["b"], ["c"]], noted, 2)
    ck(n and n["ties"] == ["every step changes x.ts"], "slots: a status or notes file is never what ties steps together", n)
    folder = [st("a", ["lib/"]), st("b", ["lib/one.ts"]), st("c", ["lib/two.ts"])]
    n = SP.narrow([["a"], ["b"], ["c"]], folder, 2)
    ck(n and n["ties"] == ["every step works in lib/"], "slots: a folder one step lists ties it to the files in it", n)

    # ── the driver makes it an event; drive.py tells it once, as a warning with one phone notice ───────────────────
    class Pv:
        ADAPTER_ID = "pipeline"

        def __init__(self, s, r):
            self._s, self._r, self.took = s, r, 0

        def studio(self):
            return self._s

        def split_next(self):
            self.took += 1
            return self._r if self.took == 1 else {"ok": True, "took": None, "note": "nothing to take"}

    class Empty(Studio):
        def running(self, lane="live"):
            return []

        def control(self, lane="live"):
            return {"paused": False, "room": 1, "startable": 1, "cap": 1, "active": 0}

    nar = SP.narrow([["a"], ["b"], ["c"]], same, 6)
    out = DRV._drive(Pv(Empty([], []), {"ok": True, "took": "p-9", "title": "Deals Desk", "note": "split", "narrow": nar}), 1000.0, "live")
    ev = [e for e in out["events"] if e["kind"] == "more-slots"]
    ck(len(ev) == 1 and ev[0]["id"] == "p-9" and ev[0]["note"] == nar["note"], "slots: the driver's pass carries one `more-slots` event with the reason", out["events"])
    t = Teller()
    D.tell(t, {"events": ev}, now=1000.0)
    row = t.rows.get("pipeline:more-slots:p-9") or {}
    ck(row.get("severity") == "warning" and row.get("phone") is True and t.phone == ["pipeline:more-slots:p-9"] and "every step changes deals/model.ts" in row.get("body", "")
       and "What the pipeline is doing" in row.get("body", "") and row.get("title") == "Could use more slots: Deals Desk",
       "slots: Brett is told once: a warning, marked for the phone, with the reason and what the pipeline is doing (never the second road)", t.rows)
    t2 = Teller()
    D.tell_test(t2, {"events": ev})
    ck([c[0] for c in t2.calls] == ["info"] and not t2.phone, "slots: in the test lane it is said on the screen only, never sent to the phone", t2.calls)

    # ── free slots stay empty while a step that could start waits for its round ─────────────────────────────────────
    was = PV._STUDIO

    def idle(s: Studio):
        PV.use_studio(s)
        try:
            return PV.idle_slots("p-1")
        finally:
            PV.use_studio(was)

    base = lambda: [st("a", ["x.ts"], status="done"), st("b", ["y.ts"], status="running"), st("c", ["x.ts"])]  # noqa: E731
    G = [["a", "b"], ["c"]]
    r = idle(Studio(base(), G))
    ck(r and r["id"] == "p-1" and [x["n"] for x in r["steps"]] == [3] and r["free"] == 2 and r["round"] == 1 and r["running"] == [2]
       and "2 of 6 step slots are free and step 3 ('Step c') could start" in r["why"] and "only because round 1 (step 2) is not over yet" in r["why"],
       "idle: the step it shared a file with is done, another step of that round still runs, slots are free: the step could start and is named", r)
    ck(idle(Studio(base(), G, free=0)) is None, "idle: no free slot: nothing is claimed")
    ck(idle(Studio(base(), G, free=2, free_for=0)) is None, "idle: the free slots are kept for builds ahead in line: nothing is claimed")
    ck(idle(Studio(base(), G, paused=True)) is None, "idle: while the pipeline is paused nothing is claimed")
    ck(idle(Studio(base(), G, waits=["c"])) is None, "idle: a run of another build is on the same files: the step could not start either")
    x = base(); x[0]["status"] = "running"
    ck(idle(Studio(x, G)) is None, "idle: the step it shares a file with is still running: it could not start")
    x = base(); x[2]["after"] = ["b"]
    ck(idle(Studio(x, G)) is None, "idle: it needs the work of a step that is not finished: it could not start")
    x = base(); x[2]["files"] = []
    ck(idle(Studio(x, G)) is None, "idle: a step that lists no file runs alone: it could not start")
    x = base(); x[1]["files"] = []
    ck(idle(Studio(x, G)) is None, "idle: a step before it that lists no file runs alone: it could not start")
    x = [st("a", ["x.ts"], status="done"), st("b", ["y.ts"], status="running"), st("b2", ["z.ts"]), st("c", ["x.ts"])]
    ck(idle(Studio(x, [["a", "b", "b2"], ["c"]], free=1)) is None, "idle: the one free slot goes to the due round's own step: nothing is left over")
    r2 = idle(Studio(x, [["a", "b", "b2"], ["c"]], free=2))
    ck(r2 and r2["free"] == 1 and [s["id"] for s in r2["steps"]] == ["c"], "idle: one slot more than the due round takes: the waiting step is named", r2)
    x = base(); x[0]["files"] = ["x.ts", "_claude/memory/STATUS.md"]; x[1]["files"] = ["y.ts", "_claude/memory/STATUS.md"]; x[2]["files"] = ["x.ts", "_claude/memory/STATUS.md"]
    ck(idle(Studio(x, G)) is not None, "idle: a status or notes file a running step lists too does not hold the step")

    # the driver's pass lists it; a build that is stuck or waits for an account has its own alert and is left out
    class Pv2:
        ADAPTER_ID = "pipeline"

        def __init__(self, s):
            self._s = s

        def studio(self):
            return self._s

        def idle_slots(self, bid):
            return r

    s = Studio(base(), G)
    ck(DRV._idle(Pv2(s), s, set()) == [r] and DRV._idle(Pv2(s), s, {"p-1"}) == [] and DRV._idle(object(), s, set()) == [], "idle: the pass lists it, but not for a build that is stuck or waits for an account")

    # told once it has lasted ten minutes: a warning with one phone notice and a line in the split log; closed when over
    t = Teller()
    logged: list[tuple] = []
    log = lambda bid, lines: logged.append((bid, lines))  # noqa: E731
    out = {"idle": [r]}
    key = "pipeline:idle-slots:p-1"
    t.now = 1000.0
    D.tell_slots(t, out, t.open(), 1000.0, 600, log)
    ck(t.rows[key]["severity"] == "info" and not t.phone and not logged, "idle: first seen: one quiet alert that keeps when it began, no phone notice, nothing in the split log", t.rows)
    D.tell_slots(t, out, t.open(), 1000.0 + 480, 600, log)
    ck(t.rows[key]["severity"] == "info" and not t.phone and not logged and len(t.calls) == 1, "idle: eight minutes: still quiet")
    D.tell_slots(t, out, t.open(), 1000.0 + 610, 600, log)
    ck(t.rows[key]["severity"] == "warning" and t.phone == [key] and "Free for 10 min." in t.rows[key]["body"] and len(logged) == 1 and logged[0][0] == "p-1"
       and "step slots stayed empty for 10 min while a step that could start waited. 2 of 6 step slots are free and step 3" in logged[0][1][0] and " UTC: " in logged[0][1][0],
       "idle: ten minutes: Brett is told once (a warning, marked for the phone) and the split log gets the line with the time and the reason", [t.rows, logged])
    D.tell_slots(t, out, t.open(), 1000.0 + 900, 600, log)
    D.tell_slots(t, out, t.open(), 1000.0 + 1800, 600, log)
    ck(t.phone == [key] and len(logged) == 1 and len(t.calls) == 2, "idle: it is not told again on later passes, and the split log gets no second line", t.calls)
    D.tell_slots(t, {"idle": []}, t.open(), 1000.0 + 1900, 600, log)
    ck(key not in t.rows, "idle: once the slots are used or the step started, the alert closes")
    t.now = 5000.0
    D.tell_slots(t, out, t.open(), 5000.0, 600, log)
    D.tell_slots(t, out, t.open(), 5000.0 + 300, 600, log)
    ck(t.rows[key]["severity"] == "info" and len(logged) == 1, "idle: when it comes back it is timed anew: quiet for its first ten minutes")

    # a line added to the split log later: the lines that were there stay, Build Studio's own model lines are left to it
    s = Studio(base(), G, split={"how": "design", "lines": ["round 1: step 1, 2 side by side", "round 2: step 3", "step 1 model: Opus 5.5 (the splitter picked: small)"]})
    PV.use_studio(s)
    try:
        a1 = PV.split_log_add("p-1", ["12:00 UTC: step slots stayed empty for 10 min"], "test")
        a2 = PV.split_log_add("p-1", ["12:00 UTC: step slots stayed empty for 10 min"], "test")
        a3 = PV.split_log_add("p-none", ["x"], "test")
    finally:
        PV.use_studio(was)
    ck(a1 == {"ok": True, "id": "p-1", "added": 1} and len(s.reports) == 1 and s.reports[0] == {"id": "p-1", "split": {"how": "design", "lines": ["round 1: step 1, 2 side by side", "round 2: step 3", "12:00 UTC: step slots stayed empty for 10 min"]}},
       "split log: the new line goes at the end of the lines that were there, in one report that moves nothing", s.reports)
    ck(a2["added"] == 0 and len(s.reports) == 1 and a3["ok"] is False, "split log: a line already there is not added twice; a build that is not in the pipeline is answered, not raised", [a2, a3])
