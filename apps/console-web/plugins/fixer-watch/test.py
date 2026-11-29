#!/usr/bin/env python3
"""Self-test for the fixer watch plugin's server part, on a temporary plugin data folder.

    python3 apps/console-web/plugins/fixer-watch/test.py

  fold      the Python reducer port against the reference core (framework/core/fixer-run.mjs, through node): one
            event script with replays, gaps, a late parent, cost, timers, a kill and the end of the run must fold to
            the same document in both; and the golden fixture's scripts, detail merges, roll-ups and documents
  health    /proc/stat, /proc/meminfo and loadavg parsing, the CPU share between two samples, statvfs
  ingest    a stream-json output log and a plan log become fixer-run@1 events: actions nest under the decision that
            caused them, a TodoWrite becomes a plan, usage becomes cost, secrets are redacted, every event the writer
            stores passes the reference's strict validator, a restarted tailer writes nothing twice
  routes    the systems check item, runs, state, events paging, the stream (snapshot first, resume from Last-Event-ID, closes after the end),
            health, the kill switch (confirm and reason required, stops through the source, records it, raises the alert)
"""
from __future__ import annotations

import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
SERVER = HERE / "server"
REPO = HERE.parents[3]
CONSOLE_SERVER = HERE.parents[1] / "server"
TMP = Path(tempfile.mkdtemp(prefix="axf-fixer-watch-test-"))
os.environ["AXF_PLUGINS_DATA_DIR"] = str(TMP / "plugins")
os.environ["AXF_DATA_STORE_DIR"] = str(TMP / "data-store")  # no mode.json: every namespace is local
os.environ["AXF_FIXER_WATCH_NO_INGEST"] = "1"
os.environ["AXF_FIXER_WATCH_NO_HEALTH"] = "1"
os.environ.pop("AXF_DATA_URL", None)
for k in [k for k in os.environ if k.startswith("AXF_FIXER_WATCH_") and k not in ("AXF_FIXER_WATCH_NO_INGEST", "AXF_FIXER_WATCH_NO_HEALTH")]:
    os.environ.pop(k)
sys.path.insert(0, str(CONSOLE_SERVER))

import plugin_services  # noqa: E402

plugin_services.configure(lambda folder: True)
sys.modules.setdefault("axf_console_plugins", types.ModuleType("axf_console_plugins")).__path__ = []
spec = importlib.util.spec_from_file_location("axf_console_plugins.fixer_watch_test", SERVER / "__init__.py", submodule_search_locations=[str(SERVER)])
mod = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = mod
spec.loader.exec_module(mod)
R = sys.modules["axf_console_plugins.fixer_watch_test.routes"]
I = sys.modules["axf_console_plugins.fixer_watch_test.ingest"]  # noqa: E741
F = sys.modules["axf_console_plugins.fixer_watch_test.fold"]
H = sys.modules["axf_console_plugins.fixer_watch_test.health"]

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

app = FastAPI()
app.include_router(mod.router, prefix="/p")
c = TestClient(app)
n_ok = 0


def check(cond, msg):
    global n_ok
    if not cond:
        raise SystemExit(f"FAIL: {msg}")
    n_ok += 1
    print(f"  ✓ {msg}")


CORE = REPO / "framework/core/fixer-run.mjs"
FIXTURE = REPO / "framework/spec/fixtures/fixer-run.json"
NODE = shutil.which("node")


def reference(events, validate=False):
    """The reference core's answer for an event list: the folded document, each step's result, strict errors."""
    script = (
        "import { emptyState, step, validateEvent } from %s;\n"
        "const events = JSON.parse(await new Promise((ok) => { let s = ''; process.stdin.on('data', (d) => s += d).on('end', () => ok(s)); }));\n"
        "let state = emptyState(); const results = []; const errors = [];\n"
        "for (const e of events) { if (%s) { const v = validateEvent(e, state); if (!v.ok) errors.push({ seq: e.seq, kind: e.kind, errors: v.errors }); }\n"
        "  const r = step(state, e); results.push(r.result); state = r.state; }\n"
        "process.stdout.write(JSON.stringify({ state, results, errors }));\n"
    ) % (json.dumps(CORE.as_uri()), "true" if validate else "false")
    p = subprocess.run([NODE, "--input-type=module", "-e", script], input=json.dumps(events), capture_output=True, text=True, timeout=60)
    if p.returncode != 0:
        raise SystemExit(f"FAIL: the reference core did not run: {p.stderr[-600:]}")
    return json.loads(p.stdout)


# ── fold ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

print("fold")
T0 = "2026-11-29T10:00:%02d.000Z"
_seq = 0


def ev(kind, sec=0, **fields):
    global _seq
    _seq += 1
    return {"v": 1, "run": "run-1", "seq": _seq, "at": T0 % sec, "kind": kind, **fields}


tok = lambda i=0, o=0, r=0, w=0: {"input": i, "output": o, "cacheRead": r, "cacheWrite": w}  # noqa: E731
script = [
    ev("run", 0, state="starting", title="  Fix the pipeline  ", model="fable", cap={"ms": 600000, "usd": 5}),
    ev("timer", 0, elapsedMs=0, capMs=600000),
    ev("run", 1, state="running"),
    ev("plan", 1, id="p1", parent="", title="Get CI green", detail={"goal": "CI passes", "steps": ["look", "fix", "look"]}),
    ev("say", 1, text="Made a plan."),
    ev("decision", 2, id="d1", parent="p1", title="Look at the failing job", detail={"why": "it is red", "options": [{"label": "retry", "why": "cheap"}, {"label": "read logs", "chosen": True}]}),
    ev("action-start", 3, id="a1", parent="d1", title="Read the CI log", detail={"tool": "bash", "commands": ["gh run view"]}),
    ev("output", 3, text="$ gh run view\n", stream="in", node="a1"),
    ev("action-detail", 4, id="a1", detail={"output": "line 1\n", "commands": ["gh run view", "gh run view --log"]}),
    ev("cost", 4, node="a1", tokens=tok(100, 20), usd=0.0123456789, total={"tokens": tok(100, 20), "usd": 0.0123456789}),
    ev("timer", 5, elapsedMs=5000, capMs=600000, leftMs=595000, action="a1", actionElapsedMs=2000),
    ev("action-start", 6, id="a2", parent="a1", title="Sub-step"),
    ev("action-end", 7, id="a2", status="passed", detail={"exitCode": 0}),
    ev("action-end", 8, id="a1", status="failed", detail={"exitCode": 1, "errors": ["boom"], "summary": "It failed."}),
    ev("action-detail", 8, id="a1", detail={"output": "ignored: it has ended"}),
    ev("decision", 9, id="d2", parent="a1", title="Retry with a fix"),
    ev("action-start", 9, id="a3", parent="d2", title="Apply the fix"),
    ev("cost", 10, node="a3", tokens=tok(10, 5, 1000, 50), usd=0.5, total={"tokens": tok(110, 25, 1000, 50), "usd": 0.6}),
    ev("cost", 10, node="", tokens=tok(1), usd=0.01, total={"tokens": tok(111, 25, 1000, 50), "usd": 0.61}),
    ev("action-start", 11, id="a9", parent="d9", title="Child before its parent"),
    ev("decision", 11, id="d9", parent="p1", title="The late parent"),
    ev("plan", 12, id="p2", parent="d2", title="Re-plan", status="skipped"),
    ev("plan", 13, id="p2", title="Re-plan, again", status="running", detail={"steps": ["one"]}),
    ev("health", 13, cpuPct=41.26, load1=1.5, cores=4, memUsedBytes=1000, memTotalBytes=4000, diskFreeBytes=500, diskTotalBytes=2000),
    ev("mystery", 13, anything=1),
    ev("kill", 14, phase="requested", by="brett", why="enough"),
    ev("kill", 14, phase="stopping"),
    ev("action-end", 15, id="a3", status="passed"),
    ev("kill", 15, phase="done"),
    ev("run", 16, state="ended", outcome="killed", why="Stopped by hand."),
]
after_end = {"v": 1, "run": "run-1", "seq": _seq + 1, "at": T0 % 17, "kind": "say", "text": "too late"}
replayed = [*script[:6], script[2], script[4], {**script[9], "seq": 99}, *script[6:], after_end, {**script[0], "run": "run-2"}, {"seq": "x"}]

f = F.Fold()
mine = [f.apply(e) for e in replayed]
st = f.state
check(st["seq"] == len(script) and st["run"]["state"] == "ended" and st["run"]["outcome"] == "killed", "a run folds to its end; the ended event is the last one")
check(mine.count("duplicate") == 2 and mine.count("gap") == 1 and mine[-3:] == ["ended", "other-run", "invalid"], "replays are dropped, a gap is not applied, nothing follows the end")
check("unknown" in mine, "an unknown kind only moves the cursor")
by = {n["id"]: n for n in st["nodes"]}
check([n["id"] for n in st["nodes"]] == ["p1", "d1", "a1", "a2", "d2", "a3", "a9", "d9", "p2"], "rows stay in seq order")
check(by["a1"]["status"] == "failed" and by["a1"]["detail"]["output"] == "line 1\n" and by["a1"]["detail"]["commands"] == ["gh run view", "gh run view --log"],
      "an action's detail merges while it runs and is closed for good when it ends")
check(by["d1"]["status"] == "failed" and by["d2"]["status"] == "passed" and by["p1"]["status"] == "failed", "badges roll up: running, then failed, then passed, then skipped")
check(by["a9"]["status"] == "skipped" and by["p2"]["status"] == "skipped" and by["p2"]["endedAt"] == T0 % 16, "the end of a killed run closes what was still running as skipped")
check(by["d9"]["status"] == "skipped" and by["a9"]["parent"] == "d9", "a row whose parent arrived late hangs under it")
check(st["cost"]["usd"] == 0.61 and by["a1"]["cost"]["usd"] == 0.012346 and by["p1"]["subtreeCost"]["usd"] == 0.512346 and st["unattributed"]["usd"] == 0.097654,
      "cost: the total is authoritative, a plan shows its whole subtree, the rest is unattributed")
check(st["timer"]["elapsedMs"] == 16000 and st["timer"]["action"] == "a9" and st["run"]["cap"] == {"ms": 600000, "usd": 5}, "the clocks stop on the run's last event")
check(st["kill"] == {"phase": "done", "by": "brett", "why": "enough", "at": T0 % 15}, "the later phases of a kill keep who pulled it and why")
check(st["health"]["cpuPct"] == 41.26 and st["health"]["mount"] == "/", "the newest health sample is kept")
snap = F.Fold()
check(snap.apply({"v": 1, "run": "run-1", "seq": st["seq"], "at": T0 % 16, "kind": "snapshot", "state": json.loads(json.dumps(st))}) == "snapshot" and snap.state == st,
      "a snapshot replaces the document and is a fixed point")
check(snap.apply({"v": 1, "run": "run-1", "seq": 3, "at": T0 % 16, "kind": "snapshot", "state": {**st, "seq": 3}}) == "duplicate", "an older snapshot of the same run is dropped")

if NODE and CORE.exists():
    ref = reference(replayed)
    check(ref["results"] == mine, "every step gives the same result as the reference core")
    check(ref["state"] == json.loads(json.dumps(st)), "the folded document equals the reference core's, field for field")
    half = F.Fold()
    for e in script[:14]:
        half.apply(e)
    check(reference(script[:14])["state"] == json.loads(json.dumps(half.state)), "and mid-run too (a running action, a live timer)")
else:
    print("  - reference core or node not here: parity with framework/core/fixer-run.mjs not checked")

if FIXTURE.exists():
    # the golden fixture (framework/spec/fixtures/fixer-run.json): the same cases the reference core is held to
    gold = json.loads(FIXTURE.read_text())
    plain = lambda v: json.loads(json.dumps(v))  # noqa: E731
    for case in gold.get("scripts", []):
        g = F.Fold()
        counts = {r: 0 for r in F.STEP_RESULTS}
        for e in case["events"]:
            counts[g.apply(e)] += 1
        if plain(g.state) != case["out"]["state"] or counts != case["out"]["results"]:
            raise SystemExit(f"FAIL: fixture script '{case['name']}' folds differently from the golden state")
    check(True, f"golden fixture: {len(gold.get('scripts', []))} event scripts fold to the golden documents, step results included")
    for case in gold.get("details", []):
        if plain(F.merge_detail(case["base"], case["more"])) != case["out"]:
            raise SystemExit(f"FAIL: fixture detail '{case['name']}' merges differently")
    for case in gold.get("rollups", []):
        if F.rollup(case["children"]) != case["out"]:
            raise SystemExit(f"FAIL: fixture rollup '{case['name']}' differs")
    for case in gold.get("states", []):
        if plain(F.Fold(state=case["in"]).state) != case["out"]:
            raise SystemExit(f"FAIL: fixture state '{case['name']}' normalises differently")
    check(True, f"golden fixture: {len(gold.get('details', []))} detail merges, {len(gold.get('rollups', []))} roll-ups and {len(gold.get('states', []))} documents normalise the same")
else:
    print("  - golden fixture not here: framework/spec/fixtures/fixer-run.json not replayed")

big = F.Fold()
big.apply({"v": 1, "run": "big", "seq": 1, "at": T0 % 0, "kind": "plan", "id": "p", "title": "live"})
big.apply({"v": 1, "run": "big", "seq": 2, "at": T0 % 0, "kind": "plan", "id": "old", "title": "done", "status": "passed"})
for i in range(F.LIMITS["nodes"]):
    big.apply({"v": 1, "run": "big", "seq": 3 + i, "at": T0 % 0, "kind": "decision", "id": f"d{i}", "parent": "p" if i % 2 else "old",
               **({} if i % 2 else {"status": "passed"})})
ids = {n["id"] for n in big.state["nodes"]}
check(len(big.state["nodes"]) <= F.LIMITS["nodes"] and "old" not in ids and "d0" not in ids and "p" in ids and "d1" in ids,
      "past the node limit the oldest finished branch is folded away whole; the live one stays")

# ── health ────────────────────────────────────────────────────────────────────────────────────────────────────────────

print("health")
check(H.parse_stat("cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 1 2 3 4\n") == (150, 1000), "/proc/stat: idle and iowait are not busy")
check(H.cpu_pct((150, 1000), (250, 1200)) == 50.0 and H.cpu_pct(None, (1, 2)) is None and H.cpu_pct((5, 10), (5, 10)) is None, "CPU share between two samples")
check(H.parse_meminfo("MemTotal:       8000 kB\nMemFree:        1000 kB\nMemAvailable:   6000 kB\n") == (2000 * 1024, 8000 * 1024), "/proc/meminfo: used is total minus available")
check(H.parse_loadavg("1.25 0.80 0.50 2/300 1234\n") == 1.25 and H.parse_loadavg("") == 0.0, "loadavg")
proc = TMP / "proc"
proc.mkdir()
(proc / "stat").write_text("cpu  100 0 50 800 50 0 0 0 0 0\n")
(proc / "meminfo").write_text("MemTotal: 8000 kB\nMemAvailable: 6000 kB\n")
(proc / "loadavg").write_text("2.00 1 1 1/1 1\n")
os.environ["AXF_FIXER_WATCH_PROC"] = str(proc)
H.sample()
(proc / "stat").write_text("cpu  200 0 50 900 50 0 0 0 0 0\n")
s = H.sample()
check(s["cpuPct"] == 50.0 and s["memUsedBytes"] == 2000 * 1024 and s["load1"] == 2.0 and s["diskTotalBytes"] > 0 and s["diskFreeBytes"] <= s["diskTotalBytes"] and s["mount"] == "/",
      "a sample: CPU between calls, memory, load, disk from statvfs")
check(F.Fold().apply({"v": 1, "run": "h", "seq": 1, "at": T0 % 0, "kind": "health", **s}) == "applied", "a sample is the body of a health event")

# ── ingest ────────────────────────────────────────────────────────────────────────────────────────────────────────────

print("ingest")
OUT, PLAN = TMP / "session.jsonl", TMP / "plan.jsonl"
SECRET = "sk-ant-" + "a1B2c3D4e5" * 3
stopped: list[str] = []


def line(obj, path=OUT):
    with open(path, "a") as fh:
        fh.write(json.dumps(obj) + "\n")


def assistant(mid, blocks, usage=None, ts="2026-11-29T10:00:05.000Z"):
    return {"type": "assistant", "timestamp": ts, "message": {"id": mid, "model": "claude-fable-5", "content": blocks, **({"usage": usage} if usage else {})}}


def result_of(tool_id, text, error=False):
    return {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": tool_id, "content": text, "is_error": error}]}}


line({"type": "system", "subtype": "init", "session_id": "0f3c9a7e-1111-2222-3333-444455556666", "model": "claude-fable-5", "timestamp": "2026-11-29T10:00:00.000Z"})
line(assistant("m1", [{"type": "text", "text": "The deploy job is red. I will read its log first."},
                      {"type": "tool_use", "id": "t1", "name": "Bash", "input": {"command": f"curl -H 'Authorization: Bearer {SECRET}' https://ci/log", "description": "Read the deploy log"}}],
               {"input_tokens": 1000, "output_tokens": 100, "cache_read_input_tokens": 5000, "cache_creation_input_tokens": 0}))
line(assistant("m1", [{"type": "tool_use", "id": "t1b", "name": "Read", "input": {"file_path": "/opt/axf/deploy/run.sh"}}],
               {"input_tokens": 1000, "output_tokens": 180, "cache_read_input_tokens": 5000, "cache_creation_input_tokens": 0}))
line(result_of("t1", "Exit code 1\nfatal: permission denied", error=True))
line(result_of("t1b", "#!/bin/bash\necho hi"))
line(assistant("m2", [{"type": "tool_use", "id": "t2", "name": "TodoWrite", "input": {"todos": [{"content": "Fix the permission", "status": "in_progress"}, {"content": "Run the deploy again", "status": "pending"}]}}]))
line(assistant("m3", [{"type": "text", "text": "The script is not executable.\nI will make it executable and try again."},
                      {"type": "tool_use", "id": "t3", "name": "Edit", "input": {"file_path": "/opt/axf/deploy/run.sh", "old_string": "a", "new_string": "b"}}],
               {"input_tokens": 500, "output_tokens": 50}))
with open(OUT, "a") as fh:
    fh.write("a stray line that is not JSON\n")
    fh.write('{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t3","content":"ok"}]}}')  # still being written: no line end

src = {"run": "", "title": "Fix the deploy", "model": "", "output": str(OUT), "plan": str(PLAN), "capMs": 3_600_000, "capUsd": 0.0, "unit": "", "session": "", "stop": "",
       "stopper": lambda why: (stopped.append(why), {"ok": True, "message": "stopped"})[1]}
ing = I.Ingest(src)
ing.health_s = 0.0
wrote = ing.poll()
RUN = ing.run
check(RUN == "run-0f3c9a7e-111" and wrote > 10, "the run id comes from the session in the output log")
w = I.writer(RUN)
state = w.state
events = [I.STORE.event(RUN, q) for q in I.STORE.seqs(RUN)]
check([e["seq"] for e in events] == list(range(1, len(events) + 1)) and events[0]["kind"] == "run" and events[0]["state"] == "starting", "seq starts at 1 with the run header and has no gaps")
kinds = [e["kind"] for e in events]
check(kinds[1] == "timer" and "health" in kinds, "a timer follows the header; health samples go into the stream")
nodes = {n["id"]: n for n in state["nodes"]}
types_ = [(n["type"], n["title"]) for n in state["nodes"]]
check(types_[0] == ("plan", "Fix the deploy") and types_[1] == ("decision", "The deploy job is red"), "the fixer's own words before a tool call become the decision; a first plan is made for it")
a1, a2 = [n for n in state["nodes"] if n["type"] == "action"][:2]
check(a1["title"] == "Read the deploy log" and a1["parent"] == state["nodes"][1]["id"] and a2["parent"] == a1["parent"] and a2["title"] == "Read run.sh",
      "tool calls are actions under the decision that caused them")
check(a1["status"] == "failed" and a1["detail"]["exitCode"] == 1 and a1["detail"]["errors"][-1] == "fatal: permission denied" and a2["status"] == "passed", "a tool result ends its action: failed with its errors, or passed")
plans = [n for n in state["nodes"] if n["type"] == "plan"]
check(len(plans) == 2 and plans[1]["detail"]["steps"] == ["Fix the permission", "Run the deploy again"] and plans[1]["parent"] == a1["parent"], "a TodoWrite is a plan, nested under the decision that called for it")
d2 = [n for n in state["nodes"] if n["type"] == "decision"][1]
a3 = [n for n in state["nodes"] if n["type"] == "action"][2]
check(d2["parent"] == plans[1]["id"] and d2["title"] == "The script is not executable" and a3["parent"] == d2["id"] and a3["status"] == "running" and a3["title"] == "Edit run.sh",
      "the next decision serves the new plan; a result still being written is not read yet")
blob = json.dumps(events)
check(SECRET not in blob and "[redacted:" in blob, "secrets are redacted before an event gets its seq")
says = [s_["text"] for s_ in state["says"]]
check("The fixer has started." in says and "The deploy job is red." in says and any(x.startswith("A step did not work: Read the deploy log") for x in says) and any("2 steps" in x for x in says),
      "plain English: the fixer's own summary where it gave one, a template otherwise")
check(not any("/opt/" in x or "curl" in x for x in says), "plain English carries no paths or commands")
usage = {"input": 1500, "output": 230, "cacheRead": 5000, "cacheWrite": 0}
priced = round((1500 * 10 + 230 * 50 + 5000 * 0.25) / 1e6, 6)
check(state["cost"]["tokens"] == usage and abs(state["cost"]["usd"] - priced) < 1e-6, "usage is counted once per message (the largest figures) and priced from model-pricing")
check(sum(n["cost"]["usd"] for n in state["nodes"]) > 0 and plans[0]["subtreeCost"]["usd"] == state["cost"]["usd"], "cost is booked on tree rows and rolls up to the plan")
check(any(o["text"] == "a stray line that is not JSON\n" and o["stream"] == "err" for o in state["output"]), "a line that is not JSON is terminal output as it stands")
if NODE and CORE.exists():
    strict = reference(events, validate=True)
    check(strict["errors"] == [], f"every event the writer stored passes the reference's strict validator ({len(events)} events)")
    check(strict["state"] == json.loads(json.dumps(state)), "and the reference folds the stored stream to the writer's document")

# the fixer's own plan log, and the rest of the output
line({"kind": "decision", "id": "fix-perm", "parent": plans[1]["id"], "title": "Make the script executable", "summary": "The deploy script could not be started, so I am fixing that."}, PLAN)
line({"kind": "action-start", "id": "chmod", "parent": "fix-perm", "title": "Change the file mode", "detail": {"tool": "bash"}}, PLAN)
line({"kind": "action-end", "id": "chmod", "status": "passed", "summary": "The script can be started now."}, PLAN)
line({"kind": "nonsense"}, PLAN)
with open(OUT, "a") as fh:
    fh.write("\n")
before = w.seq
ing.poll()
state = w.state
nodes = {n["id"]: n for n in state["nodes"]}
check(nodes["chmod"]["parent"] == "fix-perm" and nodes["chmod"]["status"] == "passed" and nodes["fix-perm"]["parent"] == plans[1]["id"], "the plan log's own ids are kept and nest as it says")
check("The deploy script could not be started, so I am fixing that." in [s_["text"] for s_ in state["says"]], "a plan-log summary is the plain-English line")
check(nodes[a3["id"]]["status"] == "passed", "the line that was still being written is read once it is whole")

# a restart: a new tailer on the same store carries on from the cursor
I.forget_writers()
again = I.Ingest(src)
again.health_s = 3600.0
again._beat = __import__("time").monotonic()
n_before = len(I.STORE.seqs(RUN))
check(again.poll() == 0 and len(I.STORE.seqs(RUN)) == n_before and again.t.n == ing.t.n, "a restarted tailer writes nothing twice and keeps its id counter")
line(assistant("m4", [{"type": "tool_use", "id": "t4", "name": "Bash", "input": {"command": "bash deploy/run.sh"}}], {"input_tokens": 10, "output_tokens": 10}))
again.poll()
w = I.writer(RUN)
last_action = [n for n in w.state["nodes"] if n["type"] == "action"][-1]
check(last_action["parent"] == "fix-perm" and last_action["title"].startswith("Run: bash deploy/run.sh"), "an action read from the output log nests under the decision the plan log stated")
ing = again

# ── routes ────────────────────────────────────────────────────────────────────────────────────────────────────────────

print("routes")
R.forget_runs()
I.INGEST.src = src  # the routes' own ingest follows the same fixer
I.INGEST.health_s = 3600.0
alerts: list[dict] = []
import console_context as cx  # noqa: E402

cx.raise_alert = lambda inp: (alerts.append(inp), {})[1]

checks: list[dict] = []
plugin_services.provide("axf.health@1", types.SimpleNamespace(register=lambda item, folder: checks.append({**item, "folder": folder})), folder="systems-check-test")
check(R.ensure_health() and len(checks) == 1 and checks[0]["id"] == "fixer-watch" and checks[0]["folder"] == "fixer-watch" and len(checks[0]["instructions"]) >= 3,
      "the systems check item registers through axf.health@1, with the steps to set a source up")
check(checks[0]["run"]()["status"] == "ok" and RUN in checks[0]["run"]()["summary"], "systems check: fine while a run is being followed")
I.INGEST.src = {**src, "output": "", "plan": ""}
live_runs = R.all_runs
R.all_runs = lambda: []
nosrc = checks[0]["run"]()
check(nosrc["status"] == "warn" and "AXF_FIXER_WATCH_OUTPUT" in nosrc["details"][0], "systems check: warns, with the exact setting, while no fixer is followed")
R.all_runs = live_runs
I.INGEST.src = src

r = c.get("/p/runs").json()
check(r["current"] == RUN and r["runs"][0]["id"] == RUN and r["runs"][0]["state"] == "running" and r["runs"][0]["plans"] == 2 and r["runs"][0]["actions"]["failed"] == 1,
      "GET runs: the live run first, with its totals and badge counts")
st = c.get(f"/p/run/{RUN}/state").json()
check(st["$axf"] == "fixer-run@1" and st["seq"] == w.seq and st == json.loads(json.dumps(w.state)), "GET run/<id>/state: the document folded on the server")
check(c.get("/p/run/current/state").json()["run"]["id"] == RUN and c.get("/p/run/nope/state").status_code == 404, "`current` is the live run; an unknown run is 404")
page = c.get(f"/p/run/{RUN}/events", params={"since": 5, "limit": 4}).json()
check([e["seq"] for e in page["items"]] == [6, 7, 8, 9] and page["next"] == 9 and page["more"] is True and "cursor" not in page["items"][0], "GET run/<id>/events?since=: paged, oldest first, no tailer cursor on the rows")
only = c.get(f"/p/run/{RUN}/events", params={"kinds": "say", "limit": 2000}).json()
check(only["items"] and all(e["kind"] == "say" for e in only["items"]) and only["more"] is False, "events can be kept by kind")


def frames(text):
    out = []
    for block in text.split("\n\n"):
        f_ = dict(ln.split(": ", 1) for ln in block.splitlines() if ": " in ln and not ln.startswith(":"))
        if "data" in f_:
            out.append((f_.get("event"), int(f_.get("id", 0)), json.loads(f_["data"])))
    return out


first = frames(c.get(f"/p/run/{RUN}/stream", params={"once": True}).text)
check(len(first) == 1 and first[0][0] == "snapshot" and first[0][1] == w.seq and first[0][2]["state"]["seq"] == w.seq, "GET run/<id>/stream: a first load gets one snapshot whose seq is its state's")
resumed = frames(c.get(f"/p/run/{RUN}/stream", params={"once": True}, headers={"Last-Event-ID": str(w.seq - 3)}).text)
check([f_[1] for f_ in resumed] == [w.seq - 2, w.seq - 1, w.seq] and resumed[0][0] == resumed[0][2]["kind"], "the stream resumes after Last-Event-ID, one event per frame, event = kind, id = seq")
ahead = frames(c.get(f"/p/run/{RUN}/stream", params={"once": True, "since": w.seq + 50}).text)
check(len(ahead) == 1 and ahead[0][0] == "snapshot", "a cursor newer than the stream gets a snapshot")

h = c.get("/p/health").json()
check(h["memTotalBytes"] == 8000 * 1024 and 0 <= h["cpuPct"] <= 100 and h["intervalS"] == 3600.0, "GET health: one sample now")
check(c.post("/p/health/interval", json={"seconds": 0.2}).json()["intervalS"] == 1.0 and c.post("/p/health/interval", json={"seconds": 60}).json()["intervalS"] == 5.0
      and c.post("/p/health/interval", json={}).status_code == 400, "the stream's health interval is kept between 1 and 5 seconds")
I.INGEST.health_s = 3600.0
so = c.get("/p/source").json()
check(so["run"] == RUN and so["output"]["exists"] and so["stoppable"] and so["configured"], "GET source: what is watched, no secrets")

k = c.post("/p/kill", json={})
check(k.status_code == 400 and k.json()["code"] == "confirmation_required" and not stopped, "POST kill without confirm is refused and stops nothing")
check(c.post("/p/kill", json={"confirm": True, "reason": " "}).status_code == 400 and c.post("/p/kill", json={"confirm": "yes", "reason": "looping"}).status_code == 400 and not stopped,
      "a kill needs confirm: true and a reason")
check(c.post("/p/kill", json={"confirm": True, "reason": "wrong run", "run": "run-other"}).status_code == 409 and not stopped, "a kill of a run that is not live is refused")
k = c.post("/p/kill", json={"confirm": True, "reason": "It is looping on the same failure."})
check(k.status_code == 200 and k.json()["phase"] == "done" and stopped == ["It is looping on the same failure."], "POST kill with confirm and a reason stops the fixer process")
st = c.get(f"/p/run/{RUN}/state").json()
check(st["run"]["state"] == "ended" and st["run"]["outcome"] == "killed" and st["kill"]["phase"] == "done" and st["kill"]["why"] == "It is looping on the same failure.",
      "the kill is on the stream: requested, stopping, done, then the run ended as killed")
check(all(n["status"] != "running" for n in st["nodes"]), "nothing is left running in the tree")
check(len(alerts) == 1 and alerts[0]["key"] == f"fixer-watch:kill:{RUN}" and alerts[0]["meta"]["type"] == "fixer-watch.kill" and alerts[0]["source"] == "fixer-watch" and k.json()["alerted"] is True,
      "the kill alert is raised (type fixer-watch.kill)")
check(c.post("/p/kill", json={"confirm": True, "reason": "again please"}).status_code == 409 and len(stopped) == 1, "a second kill of an ended run is refused")
tail_ = frames(c.get(f"/p/run/{RUN}/stream", headers={"Last-Event-ID": str(st["seq"] - 2)}).text)
check([f_[1] for f_ in tail_] == [st["seq"] - 1, st["seq"]] and tail_[-1][2]["state"] == "ended", "the stream closes by itself after the ended event")
kill_events = [e for e in c.get(f"/p/run/{RUN}/events", params={"kinds": "kill", "limit": 2000}).json()["items"]]
check([e["phase"] for e in kill_events] == ["requested", "stopping", "done"], "kill phases in order")
if NODE and CORE.exists():
    allev = [I.STORE.event(RUN, q) for q in I.STORE.seqs(RUN)]
    strict = reference(allev, validate=True)
    check(strict["errors"] == [] and strict["state"] == st, "the whole stored run is valid and folds the same in the reference core")

# a run that fails raises the run-failed alert; a refused stop says so
OUT2 = TMP / "session2.jsonl"
line({"type": "system", "subtype": "init", "session_id": "ffffffff-0000", "model": "claude-opus-4"}, OUT2)
line(assistant("x1", [{"type": "tool_use", "id": "u1", "name": "Bash", "input": {"command": "true"}}]), OUT2)
src2 = {**src, "output": str(OUT2), "plan": "", "stopper": None, "title": ""}
I.INGEST.src = src2
I.INGEST.poll()
RUN2 = I.INGEST.run
check(RUN2 != RUN and c.get("/p/runs").json()["current"] == RUN2 and len(c.get("/p/runs").json()["runs"]) == 2, "a new session is a new run and becomes the current one")
k = c.post("/p/kill", json={"confirm": True, "reason": "no stopper set up"})
st2 = c.get(f"/p/run/{RUN2}/state").json()
check(k.status_code == 409 and k.json()["phase"] == "refused" and st2["kill"]["phase"] == "refused" and st2["run"]["state"] == "running", "a kill that cannot stop the fixer is refused on the stream and the run goes on")
line({"type": "result", "subtype": "error_during_execution", "is_error": True, "result": "I could not finish. The disk is full.", "total_cost_usd": 1.25}, OUT2)
I.INGEST.poll()
st2 = c.get(f"/p/run/{RUN2}/state").json()
check(st2["run"]["outcome"] == "failed" and st2["cost"]["usd"] == 1.25 and st2["nodes"][-1]["status"] == "skipped" and st2["run"]["why"].startswith("I could not finish"),
      "a result line ends the run; its reported cost is the total")
check(any(a["meta"]["type"] == "fixer-watch.run-failed" and a["key"] == f"fixer-watch:run-failed:{RUN2}" for a in alerts), "a run that ends as failed raises the run-failed alert")

shutil.rmtree(TMP, ignore_errors=True)
print(f"\nfixer-watch: {n_ok} checks passed")
