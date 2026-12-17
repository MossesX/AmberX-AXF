#!/usr/bin/env python3
"""Self-test for Pipeline v1 (build-pipeline@1, splitter only), against the real Build Studio server part in process
(local data mode, a scratch store in a temp folder; never Brett's live plans):

- installing it swaps Build Studio's stub for this adapter (build-studio@1 → build-pipeline@1 lookup), accept / recall;
- split-next takes the head of the queue only when the brake allows (empty, paused, full), dry run reports nothing;
- a real split reports queued → splitting → building, with the parallel groups (shared files never in one group) in
  the note, and the history lines say who moved it;
- it only reports: its code never writes Build Studio's store or names Build Studio's folder, and never starts by
  itself (no timer, thread or loop).

- the jam fix: a step that crashes once re-runs and lands; three crashes get a Fable fix run and one more run; an
  unfixable one is reported failed and the queue moves on in the same pass; a build stuck over 15 min alerts on every
  channel, once per reason, and an offline phone gets it another way (an axHub tool) or a banner line saying it can't.

- a dead login is not a crash: a step whose account's login is dead moves to another account without using a try;
  with none left the line waits and no queued build fails; one alert names the account; the step runs again when the
  account is back (the real worker accounts router, deploy/claude-workers.mjs, on scratch accounts).

    python3 apps/console-web/plugins/pipeline-v1/test.py
"""
from __future__ import annotations

import importlib.util
import json
import os
import re
import sys
import tempfile
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
PLUGINS = HERE.parent
TMP = Path(tempfile.mkdtemp(prefix="axf-pipeline-v1-test-"))
os.environ.update(AXF_STATE=str(TMP / "console/state.json"), AXHUB_PROJECTS_DIR=str(TMP / "projects"), AXF_DATA_NO_APP="1",
                  AXF_PIPELINE_V1_DIR=str(TMP / "pv1"))
sys.path.insert(0, str(REPO / "apps/console-web/server"))
sys.path.insert(0, str(REPO / "services/axf-data"))

import plugin_services  # noqa: E402
from fastapi import FastAPI, Request  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

fails = 0


def check(ok: bool, name: str) -> None:
    global fails
    print(f"  {'✓' if ok else '✗'} {name}")
    if not ok:
        fails += 1


def provider_of(cap: str) -> Path:
    """The plugin folder that provides a capability (found from plugin.json, so nothing here depends on a folder name)."""
    for man in sorted(PLUGINS.glob("*/plugin.json")):
        if f"service:{cap}" in (json.loads(man.read_text()).get("provides") or []):
            return man.parent
    raise SystemExit(f"no plugin provides {cap}")


def load(folder: Path, name: str):
    sys.modules.setdefault("axf_console_plugins", types.ModuleType("axf_console_plugins")).__path__ = []
    spec = importlib.util.spec_from_file_location(f"axf_console_plugins.{name}", folder / "server/__init__.py", submodule_search_locations=[str(folder / "server")])
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


STUDIO_DIR = provider_of("build-studio@1")
BS = load(STUDIO_DIR, "studio_for_pipeline_v1_test")
enabled = {"pipeline-v1": False}
plugin_services.configure(lambda f: enabled.get(f, True))
PV = load(HERE, "pipeline_v1_test")

app = FastAPI()


@app.middleware("http")
async def who(request: Request, call_next):
    request.state.axf_user = types.SimpleNamespace(name="Brett", via="session", admin=True)
    return await call_next(request)


app.include_router(BS.router, prefix="/api/plugins/studio")
app.include_router(PV.router, prefix="/api/plugins/pipeline-v1")
c = TestClient(app)


def bs(method: str, path: str, body: dict | None = None) -> dict:
    r = c.request(method, f"/api/plugins/studio/{path}", json=body)
    assert r.status_code == 200, (path, r.status_code, r.text[:300])
    return r.json()


def pv(path: str, body: dict | None = None, status: int = 200) -> dict:
    r = c.post(f"/api/plugins/pipeline-v1/{path}", json=body or {}) if body is not None or path != "status" else c.get("/api/plugins/pipeline-v1/status")
    if r.status_code != status:
        print("     ", path, r.status_code, r.text[:300])
    return r.json()


def item(i: str) -> dict:
    return bs("GET", f"item/{i}")["item"]


print("\nPipeline v1 (adapter + splitter, scratch store)")
bs("POST", "pipeline/cap", {"cap": 1, "why": "these checks run one build at a time"})  # builds at once is a Build Studio setting (default 2)

# 1. the swap: off = Build Studio's stub answers; on = this adapter
st = bs("GET", "pipeline/status")
check(st.get("pipeline", st)["id"] == "none" and st.get("pipeline", st)["state"] == "off", "switched off: Build Studio says no pipeline (no stub answers in its place)")
man = json.loads((HERE / "plugin.json").read_text())
check(man["enabledByDefault"] is True and "service:build-pipeline@1" in man["provides"], "plugin.json: provides build-pipeline@1, on by default (the live pipeline)")
enabled["pipeline-v1"] = True
st = bs("GET", "pipeline/status")
st = st.get("pipeline", st)
check(st["id"] == "pipeline-v1" and st["built"] is True and st["state"] == "ready" and "lander" in st["parts"] and "driver" in st["parts"]
      and "not reported a pass" in st["note"], "on: Build Studio's pipeline status is this adapter, built, with the driver's state")

# 2. hand-over: accept carries the rules, recall answers
a = bs("POST", "add", {"title": "Split me", "steps": ["one", "two", "three", "four"]})["item"]
s1, s2, s3, s4 = [x["id"] for x in a["steps"]]
bs("POST", "step-edit", {"id": a["id"], "step": s1, "patch": {"files": ["a.py"]}})
bs("POST", "step-edit", {"id": a["id"], "step": s2, "patch": {"files": ["b.py"]}})
bs("POST", "step-edit", {"id": a["id"], "step": s3, "patch": {"files": ["a.py", "c.py"]}})
bs("POST", "send", {"id": a["id"], "to": "queued"})
p = item(a["id"])["build"]["pipeline"]
check(p["adapter"] == "pipeline-v1" and p["state"] == "accepted" and "4 steps" in p["note"], "accept: the build's hand-over is kept on it (adapter, state, note)")
b = bs("POST", "add", {"title": "Recall me", "steps": ["x"]})["item"]
bs("POST", "send", {"id": b["id"], "to": "queued"})
bs("POST", "recall", {"id": b["id"]})
check(item(b["id"])["build"]["pipeline"]["state"] == "recalled", "recall: answered and kept")

# 3. the brake decides what split-next may take
bs("POST", "pipeline/pause", {"why": "pipeline-v1 test"})
r = pv("split-next", {})
check(r["took"] is None and "paused" in r["note"] and item(a["id"])["status"] == "queued", "paused: split-next takes nothing")
bs("POST", "pipeline/resume", {})
r = pv("split-next", {"dryRun": True})
check(r["took"] == a["id"] and r["dryRun"] and r["reports"] == [] and item(a["id"])["status"] == "queued", "dry run: shows the groups, reports nothing")
check(r["groups"] == [[s1, s2], [s3], [s4]], f"groups: shared file a.py splits steps 1 and 3; the step with no files runs alone ({r['groups']})")
check(r["note"] == "split into 3 groups: [1, 2] then [3] then [4]", f"the note names the groups by step number ({r['note']})")

# 4. a real split: queued -> splitting -> building, history says who
r = pv("split-next", {})
it = item(a["id"])
check(r["ok"] and [x["now"] for x in r["reports"]] == ["splitting", "building"] and it["status"] == "building", "split: reported splitting, then building")
check(it.get("startedAt") and any("split into 3 groups" in json.dumps(h) for h in it.get("history") or []), "the groups are in the build's history; startedAt is set")
check(any("pipeline-v1" in json.dumps(h) for h in it.get("history") or []), "the history names pipeline-v1 as who moved it")

# 4b. the runner's plan: groups in order, only the current group's todo steps run, failed blocks, all done -> testing
RN = sys.modules["axf_console_plugins.pipeline_v1_test.runner"]
P = RN.plan_steps
st = lambda *xs: [{"id": f"s{i}", "status": x} for i, x in enumerate(xs, 1)]  # noqa: E731
G = [["s1", "s2"], ["s3"], ["s4"]]
check(P(G, st("todo", "todo", "todo", "todo"))["run"] == ["s1", "s2"], "plan: group 1's steps run side by side; later groups wait")
r = P(G, st("running", "todo", "todo", "todo"))
check(r["state"] == "run" and r["run"] == ["s2"] and r["running"] == ["s1"], "plan: a running step is never started twice")
check(P(G, st("running", "done", "todo", "todo"))["state"] == "wait", "plan: group 2 waits while group 1 still runs")
r = P(G, st("done", "skipped", "todo", "todo"))
check(r["group"] == 2 and r["run"] == ["s3"], "plan: done or skipped finishes a step; the next group runs")
r = P(G, st("failed", "todo", "todo", "todo"))
check(r["state"] == "blocked" and r["run"] == [] and r["failed"] == ["s1"], "plan: a failed step blocks the build (nothing else starts)")
check(P(G, st("done", "done", "done", "skipped"))["state"] == "all-done", "plan: every step done -> ready for testing")
r = P(G, st("todo", "todo", "todo", "todo", "todo"))
check(r["state"] == "unsplit" and r["unplanned"] == ["s5"] and r["run"] == [], "plan: a step added after the split runs nowhere until it is split again")
r = pv("next-steps", {})
check(r["id"] == a["id"] and r["state"] == "run" and r["run"] == [s1, s2], f"next-steps: the building build's group 1 runs ({r.get('note')})")
check(set(r["briefs"]) == {s1, s2} and "Done means:" in r["briefs"][s1] and "a.py" in r["briefs"][s1], "next-steps: each step to run comes with its brief (and only those)")
bs("POST", "pipeline/report", {"id": a["id"], "steps": [{"id": s1, "status": "done", "result": "ok"}, {"id": s2, "status": "running"}]})
r = pv("next-steps", {"id": a["id"]})
check(r["state"] == "wait" and r["running"] == [s2] and r["run"] == [], "next-steps reads step reports through build-studio@1.running(): waits for step 2")
check(item(a["id"])["status"] == "building", "next-steps reports nothing (the build is still building)")
check(pv("next-steps", {"id": "p-nope"})["state"] == "none", "next-steps: an id that is not building answers none")

# 4c. the launch plan (starts nothing) and the step finish report (from the build's worktree diff)
LN = sys.modules["axf_console_plugins.pipeline_v1_test.launcher"]
r = pv("launch-plan", {"id": a["id"]})
check(r["state"] == "wait" and "argv" not in r, "launch-plan: nothing to launch while group 1 waits on a running step")
r = pv("launch-plan", {"id": a["id"], "step": s2})
wt = TMP / "pv1/worktrees" / a["id"]
check(r["state"] == "plan" and r["model"] == "opus" and r["argv"][r["argv"].index("--model") + 1] == "claude-opus-5-5"
      and r["argv"][r["argv"].index("--model"):] == ["--model", "claude-opus-5-5", *LN.CLAUDE_ARGS], "launch-plan: no model on the plan = the policy default (Opus), by its full id")
check("--permission-mode" in r["argv"] and "acceptEdits" in r["argv"] and '{"disableAllHooks":true}' in r["argv"] and len(r["name"]) <= 48,
      "launch-plan: a step can edit (acceptEdits + file and shell tools), the sync hook is off (no _claude files poured in), name ≤ 48 (the launcher's cut)")
check(r["argv"][1].endswith("deploy/claude-headless.sh") and r["argv"][r["argv"].index("--brief") + 1] == r["briefFile"], "launch-plan: headless Claude through deploy/claude-headless.sh, the brief file as --brief")
check(r["worktree"] == str(wt) and r["branch"] == f"claude/pv1-{a['id']}" and r["prepare"][-1][3:] == ["worktree", "add", "-b", r["branch"], str(wt), "origin/main"], "launch-plan: one worktree per build, its own branch, off origin/main")
check("Done means:" in r["brief"] and "b.py" in r["brief"], "launch-plan: the step's brief (rules, files, Done means) is the whole hand-over")
check(not wt.exists() and not Path(r["briefFile"]).exists(), "launch-plan starts nothing: no worktree, no brief file")
st2 = lambda m: {"id": "p-x", "model": "", "steps": [{"id": "s1", "model": m, "brief": "b"}]}  # noqa: E731
check(LN.launch_plan(st2("fable"), "s1")["modelId"] == "claude-fable-5-2", "launch plan: a Fable step runs on Fable")
for bad in ("sonnet", "haiku", "gpt"):
    try:
        LN.launch_plan(st2(bad), "s1")
        check(False, f"launch plan refuses {bad}")
    except ValueError as e:
        check("not allowed" in str(e), f"launch plan refuses {bad} (never coerced down)")
check(pv("launch-plan", {"id": a["id"], "step": "s-nope"})["state"] == "refused", "launch-plan: an unknown step is refused")

def git(*xs: str) -> str:
    import subprocess
    return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", "-C", str(wt), *xs], capture_output=True, text=True, check=True).stdout.strip()

check(pv("finish-step", {"id": a["id"], "step": s2, "since": "abc1234"})["note"].endswith("has no worktree yet"), "finish-step: no worktree yet = nothing reported")
wt.mkdir(parents=True)
git("init", "-q"); (wt / "a.py").write_text("a\n"); (wt / "b.py").write_text("b\n"); git("add", "-A"); git("commit", "-qm", "start")
since = git("rev-parse", "HEAD")
(wt / "a.py").write_text("a2\n"); (wt / "b.py").write_text("b2\n"); (wt / "z.py").write_text("z\n")
r = pv("finish-step", {"id": a["id"], "step": s2, "since": since, "dryRun": True})
st = r["report"]["steps"][0]
check(st["status"] == "failed" and r["outside"] == ["z.py"] and "z.py" in st["result"], "finish: a file outside the step's list (and its group's) fails the step, named")
check(st["files"] == ["b.py"], "finish: the step's files are its own (a.py belongs to its group sibling, not counted, not blamed)")
check(item(a["id"])["steps"][1]["status"] == "running", "finish dry run reports nothing")
(wt / "z.py").unlink(); git("add", "-A"); git("commit", "-qm", "step 2")
check(pv("finish-step", {"id": a["id"], "step": s2, "since": "not a sha"})["state"] == "refused", "finish: since must be a commit sha")
r = pv("finish-step", {"id": a["id"], "step": s2, "since": since, "result": "b.py updated"})
st = item(a["id"])["steps"][1]
check(r["ok"] and st["status"] == "done" and st.get("files") == ["b.py"] and st.get("result") == "b.py updated", "finish: committed changes count; reported done with result and files")
check(pv("next-steps", {"id": a["id"]})["run"] == [s3], "after finish: the runner plan moves on to group 2")
r = LN.finish_step(item(a["id"]), s3, wt, since, ok=False, result="claude exited 1")
check(r["steps"][0]["status"] == "failed" and r["steps"][0]["result"] == "claude exited 1", "finish: a failed run is failed whatever the diff says")
r = LN.finish_step(item(a["id"]), s4, wt, since)
check(r["steps"][0]["status"] == "done" and r["outside"] == [] and r["steps"][0]["files"] == ["a.py", "b.py"], "finish: a step with no files list runs alone and may touch anything")

# 5. full: the cap (1) holds the next one back
c2 = bs("POST", "add", {"title": "Wait your turn", "steps": ["y"]})["item"]
bs("POST", "send", {"id": c2["id"], "to": "queued"})
r = pv("split-next", {})
check(r["took"] is None and "full" in r["note"] and item(c2["id"])["status"] == "queued", "full (cap 1, one building): split-next takes nothing")
check(PV.split_next(dry_run=True)["took"] is None, "in process: split_next() keeps the same brake")

# 6. empty queue, and Build Studio missing
bs("POST", "pipeline/report", {"id": a["id"], "status": "failed", "note": "test over"})
bs("POST", "recall", {"id": c2["id"]})
r = pv("split-next", {})
check(r["took"] is None and "empty" in r["note"], "empty queue: nothing to take")
check(pv("next-steps", {})["state"] == "none", "nothing building: next-steps answers none")
enabled[STUDIO_DIR.name] = False
check(pv("split-next", {}, 503).get("detail", "").startswith("build-studio@1 is not available"), "Build Studio off: split-next answers 503, nothing breaks")
check(PV.ADAPTER.status()["state"] == "error", "Build Studio off: status says so")
enabled[STUDIO_DIR.name] = True

# 6b. the real launch (a stub launcher in a scratch repo with an origin) and collect (the run's session-end line)
import subprocess
import time
SCR = TMP / "scratch"
sh = lambda *xs, cwd=None: subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *xs], cwd=cwd, capture_output=True, text=True, check=True).stdout.strip()  # noqa: E731
sh("init", "-q", "--bare", "-b", "main", str(TMP / "origin.git"))
sh("clone", "-q", str(TMP / "origin.git"), str(SCR))
(SCR / "m.py").write_text("m\n"); (SCR / "n.py").write_text("n\n")
sh("add", "-A", cwd=SCR); sh("commit", "-qm", "base", cwd=SCR); sh("push", "-q", "origin", "HEAD:main", cwd=SCR)
HD = TMP / "headless"
HD.mkdir()
stub = HD / "stub.sh"
stub.write_text("""#!/usr/bin/env bash
# stand-in for deploy/claude-headless.sh: records its argv, changes $STUB_TOUCH, writes the session-end line
# exit: the first line of $AXF_HEADLESS_DIR/exits when there is one (one line per launch), else $STUB_EXIT; a log like the launcher's
name="$2"; printf '%s\\n' "$@" > "$AXF_HEADLESS_DIR/$name.argv"; cp "$4" "$AXF_HEADLESS_DIR/$name.brief"
q="$AXF_HEADLESS_DIR/exits"; ex="${STUB_EXIT:-0}"; if [ -s "$q" ]; then ex="$(head -1 "$q")"; sed -i 1d "$q"; fi
for f in $STUB_TOUCH; do echo changed > "$f"; done
echo "$name" >> "$AXF_HEADLESS_DIR/launches"
if [ "$ex" = 0 ]; then echo "$name said: all fine" > "$6"; else echo "$name said: boom, exit $ex" > "$6"; fi
while [ -n "$STUB_HOLD" ] && [ ! -f "$AXF_HEADLESS_DIR/go-$name" ]; do sleep 0.05; done   # held until the test lets it end
printf '{"event":"session-end","name":"%s","exit":%s,"at":"%s"}\\n' "$name" "$ex" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$AXF_HEADLESS_DIR/events.jsonl"
""")
os.environ.update(AXF_PIPELINE_REPO=str(SCR), AXF_PIPELINE_HEADLESS=str(stub), AXF_HEADLESS_DIR=str(HD), STUB_TOUCH="m.py", AXF_PIPELINE_GH="/bin/true")
d = bs("POST", "add", {"title": "Run me", "steps": ["edit m", "edit n", "after"]})["item"]
d1, d2, d3 = [x["id"] for x in d["steps"]]
bs("POST", "step-edit", {"id": d["id"], "step": d1, "patch": {"files": ["m.py"]}})
bs("POST", "step-edit", {"id": d["id"], "step": d2, "patch": {"files": ["m.py", "n.py"]}})
bs("POST", "send", {"id": d["id"], "to": "queued"})
check(pv("split-next", {})["took"] == d["id"], "launch: a fresh build is split (cap 1 is free again)")
check(pv("run-step", {"id": d["id"], "step": d2})["state"] == "refused" and item(d["id"])["steps"][1]["status"] == "todo", "run-step: a step of a later group is refused, nothing starts")
bs("POST", "pipeline/pause", {"why": "launch test"})
check(pv("run-step", {"id": d["id"]})["state"] == "refused" and not (TMP / "pv1/worktrees" / d["id"]).exists(), "run-step: nothing starts while paused")
bs("POST", "pipeline/resume", {})
check(pv("collect", {})["note"] == "no launched step is running", "collect: nothing launched = nothing to report")
r = pv("run-step", {"id": d["id"]})
wd = TMP / "pv1/worktrees" / d["id"]
check(r["state"] == "started" and r["step"] == d1 and r["model"] == "opus" and item(d["id"])["steps"][0]["status"] == "running", f"run-step: the plan's first step started on Opus and is reported running ({r.get('note')})")
check(wd.is_dir() and sh("rev-parse", "--abbrev-ref", "HEAD", cwd=wd) == f"claude/pv1-{d['id']}" and sh("rev-parse", f"refs/pv1/{d1}", cwd=wd) == r["since"], "run-step: the build's worktree off origin/main on its branch; the start commit kept as refs/pv1/<step>")
for _ in range(100):
    if (HD / "events.jsonl").exists():
        break
    time.sleep(0.1)
argv = (HD / f"{r['name']}.argv").read_text().split("\n") if (HD / f"{r['name']}.argv").exists() else []
check(argv[:2] == ["--name", r["name"]] and "--model" in argv and argv[argv.index("--model") + 1] == "claude-opus-5-5", "the launcher got exactly the launch plan's argv (Opus by full id)")
check("Done means:" in (HD / f"{r['name']}.brief").read_text(), "the launcher got the step's brief file")
r = pv("collect", {})
st = item(d["id"])["steps"][0]
check(r["finished"] and r["finished"][0]["status"] == "done" and st["status"] == "done" and st.get("files") == ["m.py"], f"collect: the ended run is reported done with its files ({r.get('note')})")
check(pv("collect", {})["note"] == "no launched step is running", "collect: a reported step is not reported twice")
# 6b2. the jam fix: a run that crashed or failed re-runs by itself (tries 2 and 3 on Fable, then a fix run, then once more)
JM = sys.modules["axf_console_plugins.pipeline_v1_test.jam"]


def wait_run(name: str) -> None:
    for _ in range(100):
        if f'"name":"{name}"' in (HD / "events.jsonl").read_text():
            return
        time.sleep(0.1)


def step_of(i: str, n: int) -> dict:
    return item(i)["steps"][n]


check(JM.STAGES == ["t1", "t2", "t3", "fix", "t4"] and JM.TRIES == 3 and JM.MODEL == "fable", "jam fix: three tries, a fix run, one re-run; the re-runs are on Fable")
os.environ.update(STUB_TOUCH="n.py", STUB_EXIT="0")
(HD / "exits").write_text("1\n0\n")
r = pv("run-step", {"id": d["id"]})
n1 = r["name"]
check(r["state"] == "started" and r["step"] == d2 and r["since"] != "" and step_of(d["id"], 1)["result"].startswith("try 1 of 3"),
      "run-step: group 2 runs once group 1 is done (same worktree, no second prepare); the step shows try 1 of 3")
wait_run(n1)
r = pv("collect", {"id": d["id"]})
st = step_of(d["id"], 1)
rt = (r.get("retried") or [{}])[0]
check(not r["finished"] and rt.get("next") == "t2" and rt.get("name") == f"{n1}-t2" and st["status"] == "running"
      and st["result"].startswith("try 2 of 3 on fable") and "exit 1" in st["result"],
      f"crashed once: the step is not failed, it re-runs as try 2 of 3 on Fable and Build Studio shows it on the step ({st.get('result')})")
wait_run(f"{n1}-t2")
argv = (HD / f"{n1}-t2.argv").read_text().split("\n")
brief2 = (HD / f"{n1}-t2.brief").read_text()
check(argv[argv.index("--model") + 1] == "claude-fable-5-2" and argv[argv.index("--log") + 1] == f"{n1}-t2.log", "try 2: a fresh session on Fable, with its own run name and log")
check("Done means:" in brief2 and "try 2 of 3" in brief2 and "exit 1" in brief2 and f"{n1} said: boom, exit 1" in brief2,
      "try 2's brief: the step's own brief, the failure and the last log tail")
check(sh("rev-parse", f"refs/pv1/{d2}", cwd=wd) == r["retried"][0].get("since", sh("rev-parse", f"refs/pv1/{d2}", cwd=wd)) == sh("rev-parse", f"refs/pv1-jam/{d2}/t2", cwd=wd)
      and JM.stage_of(wd, d2) == "t2", "the try is kept as a git ref in the worktree (no data file); the step's start commit stays the first try's")
r = pv("collect", {"id": d["id"]})
st = step_of(d["id"], 1)
check(r["finished"] and r["finished"][0]["status"] == "done" and st["status"] == "done" and st["result"].startswith("try 2 of 3:") and st.get("files") == ["m.py", "n.py"],
      f"crashed once: the re-run lands, the step is done on try 2 ({st.get('result')})")
check(pv("collect", {})["note"] == "no launched step is running", "collect: a step that landed on a re-run is not reported twice")
# three crashes -> a fix run -> one more run
os.environ.update(STUB_TOUCH="", STUB_EXIT="0")
(HD / "exits").write_text("1\n1\n1\n0\n0\n")
r = pv("run-step", {"id": d["id"]})
n3 = r["name"]
check(r["step"] == d3, "run-step: the last group's step starts")
seen = []
for stage in ("t1", "t2"):
    wait_run(JM.run_name(n3, stage))
    seen.append((pv("collect", {"id": d["id"]}).get("retried") or [{}])[0].get("next"))
wait_run(JM.run_name(n3, "t3"))
bs("POST", "pipeline/pause", {"why": "jam test"})
r = pv("collect", {"id": d["id"]})
check(not r["retried"] and not r["finished"] and r["waiting"][0].get("held") == "paused" and JM.stage_of(wd, d3) == "t3", "paused: an ended try is not re-run (the reads still run, nothing starts)")
bs("POST", "pipeline/resume", {})
r = pv("collect", {"id": d["id"]})
st = step_of(d["id"], 2)
check(seen == ["t2", "t3"] and r["retried"][0]["next"] == "fix" and st["status"] == "running" and st["result"].startswith("fix run after 3 failed tries on fable"),
      f"three crashes: tries 2 and 3 ran, then the fix run starts; the step is still not failed ({st.get('result')})")
wait_run(f"{n3}-fix")
fb = (HD / f"{n3}-fix.brief").read_text()
argv = (HD / f"{n3}-fix.argv").read_text().split("\n")
check(argv[argv.index("--model") + 1] == "claude-fable-5-2" and fb.startswith("Fix run:") and "failed 3 times" in fb and all(f"{JM.run_name(n3, x)} said: boom" in fb for x in ("t1", "t2", "t3"))
      and "You do not do the step" in fb and "Fix library" not in fb,
      "the fix run: on Fable, its brief has the step, all three failures with their log tails, and says it repairs the cause (no fix library here, so none is named)")
lib = TMP / "pv1/fix-library"
lib.mkdir(parents=True)
check(str(lib) in JM.fix_brief(item(d["id"]), step_of(d["id"], 2), [], "abc1234", JM.fix_library(wd)), "the fix run reads the fix library when there is one")
lib.rmdir()
r = pv("collect", {"id": d["id"]})
st = step_of(d["id"], 2)
check(r["retried"] and r["retried"][0]["next"] == "t4" and st["status"] == "running" and st["result"].startswith("re-run after the fix run on fable"), f"after the fix run the step re-runs ({st.get('result')})")
wait_run(f"{n3}-t4")
check(f"{n3}-fix said: all fine" in (HD / f"{n3}-t4.brief").read_text() and "A fix run looked" in (HD / f"{n3}-t4.brief").read_text(), "the re-run's brief carries what the fix run said")
r = pv("collect", {"id": d["id"]})
st = step_of(d["id"], 2)
check(r["finished"] and st["status"] == "done" and st["result"].startswith("re-run after the fix run:") and pv("next-steps", {"id": d["id"]})["state"] == "all-done",
      f"3 crashes, a fix run, a re-run: the step lands and the build goes on ({st.get('result')})")
check((HD / "launches").read_text().split().count(f"{n3}-t2") == 1 and len({JM.run_name(n3, x) for x in JM.STAGES}) == 5 and all(len(JM.run_name("x" * 48, x)) <= 48 for x in JM.STAGES),
      "every stage has its own run name (never launched twice, never over the launcher's 48)")
check(sh("status", "--porcelain", cwd=wd).count("pv1-") == 0, "the tries' logs stay out of git (never a touched file)")
# a launch that fails before a session starts is tried again, then failed
real_start = LN.start_step
LN.start_step = lambda plan: (_ for _ in ()).throw(RuntimeError("git worktree add failed: no space"))
bs("POST", "pipeline/report", {"id": d["id"], "steps": [{"id": d3, "status": "todo", "result": ""}]})
outs = [pv("run-step", {"id": d["id"]}) for _ in range(3)]
LN.start_step = real_start
st = step_of(d["id"], 2)
check([o["state"] for o in outs] == ["retry", "retry", "failed"] and st["status"] == "failed" and st["result"].startswith("launch failed (try 3 of 3)"),
      f"a launch that fails is tried again on the next pass, failed after the third ({st.get('result')})")
check(pv("run-step", {"id": d["id"]})["state"] == "blocked", "run-step: a failed step blocks the build (nothing more starts)")
bs("POST", "pipeline/report", {"id": d["id"], "status": "failed", "note": "launch test over"})

# 6c. PR + CI watch: open-pr once every step is done (a stub gh), check-ci reads the run (green -> built, red -> fix-pr)
ghs = HD / "gh.sh"
ghs.write_text("""#!/usr/bin/env bash
# stand-in for gh: logs its argv, answers from the environment
echo "$*" >> "$AXF_HEADLESS_DIR/gh.log"
case "$1 $2" in
  "pr create") echo "${GH_PR_URL:-https://github.com/o/r/pull/77}" ;;
  "workflow run") exit "${GH_DISPATCH_EXIT:-0}" ;;
  "pr view") v="GH_PR_VIEW_$3"; m="GH_PR_VIEW_MERGED_$3"
             if [ -n "${!m}" ] && [ -f "$AXF_HEADLESS_DIR/landed-$3" ]; then echo "${!m}"; elif [ -n "${!v}" ]; then echo "${!v}"
             elif [ -n "$GH_PR_VIEW_MERGED" ] && [ -f "$AXF_HEADLESS_DIR/landed" ]; then echo "$GH_PR_VIEW_MERGED"; else echo "$GH_PR_VIEW"; fi ;;
  "pr merge") m="GH_MERGE_INTO_$3"; [ -n "${!m}" ] && git --git-dir "$GH_ORIGIN" update-ref "refs/heads/${!m}" "refs/heads/$(eval echo \\$GH_MERGE_FROM_$3)"
              [ -z "${!m}" ] && [ -n "$GH_MERGE_INTO" ] && git --git-dir "$GH_ORIGIN" update-ref "refs/heads/$GH_MERGE_INTO" "refs/heads/$GH_MERGE_FROM"
              [ "${GH_MERGE_EXIT:-0}" = 0 ] && { [ -n "$GH_PR_VIEW_MERGED" ] && touch "$AXF_HEADLESS_DIR/landed"; touch "$AXF_HEADLESS_DIR/landed-$3"; }; exit "${GH_MERGE_EXIT:-0}" ;;
  "run list") echo "${GH_RUNS:-[]}" ;;
  "run view") case "$*" in *--log-failed*) printf 'console\tbuild\tsome noise\nconsole\tbuild\tError: check-theme.mjs: 1 finding\n' ;;
              *) echo '{"jobs":[{"name":"console","conclusion":"failure"},{"name":"kernel","conclusion":"success"}]}' ;; esac ;;
  *) exit 2 ;;
esac
""")
ghs.chmod(0o755)
os.environ.update(AXF_PIPELINE_GH=str(ghs), STUB_TOUCH="m.py", STUB_EXIT="0",
                  GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@t")
e = bs("POST", "add", {"title": "Ship me", "steps": ["edit m"]})["item"]
e1 = e["steps"][0]["id"]
bs("POST", "step-edit", {"id": e["id"], "step": e1, "patch": {"files": ["m.py"]}})
bs("POST", "send", {"id": e["id"], "to": "queued"})
pv("split-next", {})
check(pv("open-pr", {"id": e["id"]})["state"] == "refused", "open-pr: refused before every step is done")
r = pv("run-step", {"id": e["id"]})
for _ in range(100):
    if f'"{r["name"]}"' in (HD / "events.jsonl").read_text():
        break
    time.sleep(0.1)
pv("collect", {"id": e["id"]})
we = TMP / "pv1/worktrees" / e["id"]
check(item(e["id"])["steps"][0]["status"] == "done", "PR setup: the one step ran and is done")
r = pv("open-pr", {"id": e["id"], "dryRun": True})
check(r["state"] == "plan" and item(e["id"])["status"] == "building" and not (HD / "gh.log").exists(), "open-pr dry run: says what it would do, runs no gh, reports nothing")
bs("POST", "pipeline/pause", {"why": "pr test"})
check(pv("open-pr", {"id": e["id"]})["state"] == "refused", "open-pr: refused while paused")
bs("POST", "pipeline/resume", {})
r = pv("open-pr", {"id": e["id"]})
it = item(e["id"])
log = (HD / "gh.log").read_text()
check(r["state"] == "opened" and r["number"] == 77 and r["committed"] and it["status"] == "testing" and it.get("pr") == 77
      and (it["build"].get("pr") or {}).get("url", "").endswith("/pull/77") and (it["build"].get("ci") or {}).get("state") == "pending",
      f"open-pr: commits the step's work, opens PR #77, reports building -> testing with the PR ({r.get('note')})")
check(sh("rev-parse", "HEAD", cwd=we) == sh("--git-dir", str(TMP / "origin.git"), "rev-parse", f"refs/heads/claude/pv1-{e['id']}")
      and sh("status", "--porcelain", cwd=we) == "", "open-pr: the worktree's commit is pushed to origin on claude/pv1-<id>, nothing left uncommitted")
check(f"pr create --head claude/pv1-{e['id']} --base main" in log and f"workflow run android.yml --ref claude/pv1-{e['id']}" in log
      and log.count("pr create") == 1 and "--force" not in log, "open-pr: one PR against main, CI dispatched once, no force")
check("Generated with [Claude Code]" in (TMP / "pv1/briefs" / f"{e['id']}-pr.md").read_text(), "open-pr: the PR body lists the steps and ends with the attribution line")
head = sh("rev-parse", "HEAD", cwd=we)
os.environ["GH_RUNS"] = "[]"
check(pv("check-ci", {"id": e["id"]})["state"] == "waiting" and item(e["id"])["status"] == "testing", "check-ci: no run yet = waits, reports nothing")
os.environ["GH_RUNS"] = json.dumps([{"databaseId": 5, "status": "completed", "conclusion": "success", "url": "u", "headSha": "0" * 40}])
check(pv("check-ci", {"id": e["id"]})["state"] == "waiting", "check-ci: a run for an older commit is not this PR's result")
os.environ["GH_RUNS"] = json.dumps([{"databaseId": 6, "status": "in_progress", "conclusion": "", "url": "u", "headSha": head}])
check(pv("check-ci", {"id": e["id"]})["state"] == "waiting", "check-ci: a run still going waits")
os.environ["GH_RUNS"] = json.dumps([{"databaseId": 7, "status": "completed", "conclusion": "failure", "url": "https://github.com/o/r/actions/runs/7", "headSha": head}])
r = pv("check-ci", {"id": e["id"]})
it = item(e["id"])
check(r["state"] == "red" and r["failing"] == ["console"] and it["status"] == "fix-pr" and it["build"]["ci"]["state"] == "failure"
      and "console" in it["history"][-1].get("why", ""), f"check-ci: red reports testing -> fix-pr naming the failing jobs ({r.get('note')})")
# 6d. the fix run on red: its own branch and worktree off the build's branch, the fix brief, once per attempt
check(pv("fix-pr", {"dryRun": True})["id"] == e["id"] and pv("fix-pr", {"id": "nope"})["state"] == "none", "fix-pr: finds the build in fix-pr; anything else is none")
wf = TMP / "pv1/worktrees" / f"{e['id']}-fix1"
r = pv("fix-pr", {"id": e["id"], "dryRun": True})
check(r["state"] == "plan" and r["attempt"] == 1 and r["branch"] == f"claude/pv1-{e['id']}-fix1" and r["base"] == f"origin/claude/pv1-{e['id']}"
      and r["model"] == "opus" and not wf.exists(), "fix-pr dry run: attempt 1 on its own branch off the build's branch, on Opus, nothing made")
check(r["failing"] == ["console"] and "- console" in r["brief"] and "check-theme.mjs: 1 finding" in r["brief"] and "attempt 1 of 3" in r["brief"]
      and "PR #77" in r["brief"] and "Done means:" in r["brief"] and "never push or open a PR yourself" in r["brief"],
      "fix brief: the PR, the attempt of the cap, the failing jobs, the log tail and Done means")
bs("POST", "pipeline/pause", {"why": "fix test"})
check(pv("fix-pr", {"id": e["id"]})["state"] == "refused" and not wf.exists(), "fix-pr: refused while paused, nothing made")
bs("POST", "pipeline/resume", {})
os.environ.update(STUB_TOUCH="n.py", STUB_EXIT="0")
r = pv("fix-pr", {"id": e["id"]})
check(r["state"] == "started" and wf.is_dir() and sh("rev-parse", "--abbrev-ref", "HEAD", cwd=wf) == f"claude/pv1-{e['id']}-fix1"
      and sh("rev-parse", "refs/pv1/fix1", cwd=wf) == head == r["since"], f"fix-pr: launched in its own worktree at the build branch's head, start kept as refs/pv1/fix1 ({r.get('note')})")
for _ in range(100):
    if f'"{r["name"]}"' in (HD / "events.jsonl").read_text():
        break
    time.sleep(0.1)
check("check-theme.mjs" in (HD / f"{r['name']}.brief").read_text(), "fix-pr: the launcher got the fix brief")
it = item(e["id"])
check(it["status"] == "fix-pr" and "fix 1 of 3 started" in it["build"]["pipeline"]["note"], "fix-pr: the start is reported as a note, the status stays fix-pr")
r2 = pv("fix-pr", {"id": e["id"]})
check(r2["state"] in ("running", "ended") and (HD / "events.jsonl").read_text().count(f'"{r["name"]}"') == 1, f"fix-pr: an attempt already launched is answered, never launched twice ({r2['state']})")
# 6e. collect-fix: the ended fix run becomes its own PR stacked on the build's branch (or the attempt is abandoned);
#     while it is open, check-ci reads the fix branch, never the build branch's old red run
def wait_end(name: str) -> None:
    for _ in range(100):
        if f'"{name}"' in (HD / "events.jsonl").read_text():
            return
        time.sleep(0.1)

wait_end(r["name"])
check(pv("collect-fix", {"id": "nope"})["state"] == "none", "collect-fix: a build not in fix-pr is none")
r = pv("collect-fix", {"id": e["id"], "dryRun": True})
check(r["state"] == "plan" and item(e["id"])["status"] == "fix-pr" and "pull/88" not in (HD / "gh.log").read_text(), f"collect-fix dry run: says what it would do, reports nothing ({r.get('note')})")
bs("POST", "pipeline/pause", {"why": "collect-fix test"})
check(pv("collect-fix", {"id": e["id"]})["state"] == "refused", "collect-fix: refused while paused")
bs("POST", "pipeline/resume", {})
os.environ["GH_PR_URL"] = "https://github.com/o/r/pull/88"
r = pv("collect-fix", {"id": e["id"]})
it = item(e["id"])
fx = it["build"].get("fixPrs") or [{}]
log = (HD / "gh.log").read_text()
fix1 = sh("rev-parse", "HEAD", cwd=wf)
check(r["state"] == "opened" and r["number"] == 88 and it["status"] == "testing" and fx[-1].get("number") == 88 and fx[-1].get("state") == "open"
      and fx[-1].get("touches") == ["n.py"] and it.get("pr") == 77, f"collect-fix: fix 1 opened as PR #88, reported as the build's fix PR (touches n.py), fix-pr -> testing, the build keeps PR #77 ({r.get('note')})")
check(f"pr create --head claude/pv1-{e['id']}-fix1 --base claude/pv1-{e['id']}" in log and f"workflow run android.yml --ref claude/pv1-{e['id']}-fix1" in log
      and "--force" not in log and fix1 == sh("--git-dir", str(TMP / "origin.git"), "rev-parse", f"refs/heads/claude/pv1-{e['id']}-fix1"),
      "collect-fix: pushed its own branch, PR stacked on the build's branch, CI dispatched once on it, no force")
check(pv("collect-fix", {"id": e["id"]})["state"] == "none", "collect-fix: nothing in fix-pr any more = none (never opened twice)")
os.environ["GH_RUNS"] = json.dumps([{"databaseId": 7, "status": "completed", "conclusion": "failure", "url": "https://github.com/o/r/actions/runs/7", "headSha": head}])
r = pv("check-ci", {"id": e["id"]})
check(r["state"] == "waiting" and item(e["id"])["status"] == "testing", f"check-ci: with a fix PR open the build branch's old red run is not news (no fix-pr loop) ({r.get('note')})")
os.environ["GH_RUNS"] = json.dumps([{"databaseId": 9, "status": "completed", "conclusion": "failure", "url": "https://github.com/o/r/actions/runs/9", "headSha": fix1}])
r = pv("check-ci", {"id": e["id"]})
it = item(e["id"])
check(r["state"] == "red" and r.get("fix") == 1 and it["status"] == "fix-pr" and it["build"]["fixPrs"][-1]["state"] == "red"
      and it["build"]["ci"]["url"].endswith("/runs/9"), f"check-ci: the fix PR's own red run -> fix PR red, testing -> fix-pr ({r.get('note')})")
os.environ.update(STUB_EXIT="1")
r = pv("fix-pr", {"id": e["id"]})
check(r["state"] == "started" and r["attempt"] == 2 and r["branch"] == f"claude/pv1-{e['id']}-fix2", f"fix-pr: after a red fix PR the next attempt is 2, on its own branch ({r.get('note')})")
wait_end(r["name"])
r = pv("collect-fix", {"id": e["id"]})
it = item(e["id"])
check(r["state"] == "abandoned" and "exit 1" in r["note"] and it["status"] == "fix-pr" and len(it["build"]["fixPrs"]) == 2
      and it["build"]["fixPrs"][-1]["number"] is None and it["build"]["fixPrs"][-1]["state"] == "abandoned",
      f"collect-fix: a fix run that failed is reported abandoned (no PR, counts toward the cap), status stays fix-pr ({r.get('note')})")
os.environ.update(STUB_EXIT="0", STUB_TOUCH="n.py", GH_PR_URL="https://github.com/o/r/pull/89")
r = pv("fix-pr", {"id": e["id"]})
check(r["state"] == "started" and r["attempt"] == 3, "fix-pr: after an abandoned attempt the next is 3")
wait_end(r["name"])
r = pv("collect-fix", {"id": e["id"]})
wf3 = TMP / "pv1/worktrees" / f"{e['id']}-fix3"
fix3 = sh("rev-parse", "HEAD", cwd=wf3)
check(r["state"] == "opened" and r["number"] == 89 and item(e["id"])["status"] == "testing", f"collect-fix: fix 3 opened as PR #89 ({r.get('note')})")
os.environ["GH_RUNS"] = json.dumps([{"databaseId": 10, "status": "completed", "conclusion": "success", "url": "https://ci/10", "headSha": fix3}])
r = pv("check-ci", {"id": e["id"]})
it = item(e["id"])
check(r["state"] == "green" and r.get("fix") == 3 and it["status"] == "testing" and it["build"]["fixPrs"][-1]["state"] == "green",
      f"check-ci: the fix PR's green run marks the fix PR green; the build stays testing until the fix is merged in ({r.get('note')})")
check(pv("check-ci", {"id": e["id"]})["state"] == "waiting", "check-ci: a green fix PR waits for its merge into the build's branch")
# 6f. merge-fix: a green fix PR is merged into the build's branch, the build's worktree fast-forwards, CI is dispatched
#     once on the build's branch, the fix PR is reported merged; check-ci then reads the build branch at the new head
bb = f"claude/pv1-{e['id']}"
check(pv("merge-fix", {"id": "nope"})["state"] == "none", "merge-fix: a build not testing is none")
r = pv("merge-fix", {"id": e["id"], "dryRun": True})
check(r["state"] == "plan" and r["fix"] == 3 and "pr merge" not in (HD / "gh.log").read_text() and item(e["id"])["build"]["fixPrs"][-1]["state"] == "green",
      f"merge-fix dry run: says what it would do, runs no merge, reports nothing ({r.get('note')})")
bs("POST", "pipeline/pause", {"why": "merge-fix test"})
check(pv("merge-fix", {"id": e["id"]})["state"] == "refused", "merge-fix: refused while paused")
bs("POST", "pipeline/resume", {})
os.environ["GH_PR_VIEW"] = json.dumps({"state": "OPEN", "baseRefName": "main", "headRefName": f"{bb}-fix3"})
r = pv("merge-fix", {"id": e["id"]})
check(r["state"] == "refused" and "pr merge" not in (HD / "gh.log").read_text() and item(e["id"])["build"]["fixPrs"][-1]["state"] == "green",
      f"merge-fix: a PR whose base isn't the build's branch is never merged ({r.get('note')})")
os.environ.update(GH_PR_VIEW=json.dumps({"state": "OPEN", "baseRefName": bb, "headRefName": f"{bb}-fix3"}),
                  GH_ORIGIN=str(TMP / "origin.git"), GH_MERGE_INTO=bb, GH_MERGE_FROM=f"{bb}-fix3", GH_MERGE_EXIT="1")
r = pv("merge-fix", {"id": e["id"]})
check(r["state"] == "failed" and item(e["id"])["build"]["fixPrs"][-1]["state"] == "green" and sh("rev-parse", "HEAD", cwd=we) == head,
      f"merge-fix: a merge gh refuses reports nothing, the worktree doesn't move ({r.get('note')})")
os.environ.update(GH_MERGE_EXIT="0")
n0 = (HD / "gh.log").read_text().count(f"workflow run android.yml --ref {bb}\n")
r = pv("merge-fix", {"id": e["id"]})
it = item(e["id"])
log = (HD / "gh.log").read_text()
check(r["state"] == "merged" and r["sha"] == fix3 == sh("rev-parse", "HEAD", cwd=we) and it["status"] == "testing"
      and it["build"]["fixPrs"][-1]["state"] == "merged" and it["build"]["fixPrs"][-1]["number"] == 89 and it["build"]["ci"]["state"] == "pending",
      f"merge-fix: fix PR #89 merged, the build's worktree fast-forwarded to it, reported merged, the build stays testing ({r.get('note')})")
check("pr merge 89 --merge" in log and not re.search(r"--admin|--squash|--rebase|--force", log)
      and log.count(f"workflow run android.yml --ref {bb}\n") == n0 + 1, "merge-fix: gh pr merge --merge only (no admin, squash, rebase or force), CI dispatched once on the build's branch")
check(pv("merge-fix", {"id": e["id"]})["state"] == "none", "merge-fix: a fix PR already merged is not merged twice")
os.environ["GH_RUNS"] = json.dumps([{"databaseId": 8, "status": "completed", "conclusion": "success", "url": "https://ci/8", "headSha": head}])
check(pv("check-ci", {"id": e["id"]})["state"] == "waiting", "check-ci: after the merge the build branch's run for the old head is not news")
os.environ["GH_RUNS"] = json.dumps([{"databaseId": 8, "status": "completed", "conclusion": "success", "url": "https://ci/8", "headSha": fix3}])
r = pv("check-ci", {"id": e["id"]})
check(r["state"] == "green" and item(e["id"])["status"] == "built" and item(e["id"])["build"]["ci"]["url"] == "https://ci/8", "check-ci: once the fix is merged in, the build branch's green run reports testing -> built")
check(pv("check-ci", {})["state"] == "none", "check-ci: nothing testing = none")
bs("POST", "pipeline/report", {"id": e["id"], "status": "fix-pr", "note": "red again"})
check(pv("fix-pr", {"id": e["id"], "dryRun": True})["state"] == "failed" and item(e["id"])["status"] == "fix-pr", "fix cap: dry run says it would give up, reports nothing")
r = pv("fix-pr", {"id": e["id"]})
check(r["state"] == "failed" and item(e["id"])["status"] == "failed" and "fix cap reached" in item(e["id"])["history"][-1].get("why", ""),
      "fix cap: past Build Studio's fixCap the build is reported failed, no fourth fix run")

# 6g. land: a built build's PR is merged into main at the head whose CI went green, landing -> landed, cleaned up
def to_built(title: str, pr: int) -> tuple[str, str, str]:
    """A fresh one-step build taken all the way to built through the pieces (stub launcher, stub gh)."""
    x = bs("POST", "add", {"title": title, "steps": ["edit m"]})["item"]
    bs("POST", "step-edit", {"id": x["id"], "step": x["steps"][0]["id"], "patch": {"files": ["m.py"]}})
    bs("POST", "send", {"id": x["id"], "to": "queued"})
    pv("split-next", {})
    os.environ.update(STUB_TOUCH="m.py", STUB_EXIT="0", GH_PR_URL=f"https://github.com/o/r/pull/{pr}")
    pv("run-step", {"id": x["id"]})
    wait_end(f"pv1-{x['id']}-{x['steps'][0]['id']}")
    pv("collect", {"id": x["id"]})
    pv("open-pr", {"id": x["id"]})
    h = sh("rev-parse", "HEAD", cwd=TMP / "pv1/worktrees" / x["id"])
    os.environ["GH_RUNS"] = json.dumps([{"databaseId": pr, "status": "completed", "conclusion": "success", "url": f"https://ci/{pr}", "headSha": h}])
    pv("check-ci", {"id": x["id"]})
    return x["id"], h, f"claude/pv1-{x['id']}"


os.environ.update(GH_MERGE_INTO="", GH_MERGE_EXIT="0", GH_PR_VIEW_MERGED="")
lid, lhead, lbr = to_built("Land me", 90)
check(item(lid)["status"] == "built", "land: a build goes split -> steps -> PR -> green -> built through the pieces")
ex = (SCR / ".git/info/exclude").read_text()
check(all(x in ex for x in LN.OWN_FILES) and "pv1-" not in sh("status", "--porcelain", cwd=TMP / "pv1/worktrees" / lid),
      "the launcher's own files are kept out of git (info/exclude): never a touched file, never in the PR")
check(pv("land", {"id": lid, "dryRun": True})["state"] == "plan" and item(lid)["status"] == "built", "land: dry run says what it would do, moves nothing")
os.environ["GH_PR_VIEW"] = json.dumps({"state": "OPEN", "baseRefName": "main", "headRefName": lbr, "headRefOid": "f" * 40})
r = pv("land", {"id": lid})
check(r["state"] == "failed" and item(lid)["status"] == "built" and "moved since CI went green" in item(lid)["history"][-1].get("why", ""),
      f"land: a PR whose head moved since CI went green is not merged, the build is built again with why ({r.get('note')})")
os.environ.update(GH_PR_VIEW=json.dumps({"state": "OPEN", "baseRefName": "main", "headRefName": lbr, "headRefOid": lhead}),
                  GH_PR_VIEW_MERGED=json.dumps({"state": "MERGED", "baseRefName": "main", "headRefName": lbr, "headRefOid": lhead, "mergeCommit": {"oid": "c" * 40}}),
                  GH_MERGE_EXIT="1")
r = pv("land", {"id": lid})
check(r["state"] == "failed" and item(lid)["status"] == "built", f"land: a merge gh refuses (a conflict) leaves it built, holding the line ({r.get('note')})")
bs("POST", "pipeline/pause", {"why": "test"})
check(pv("land", {"id": lid})["state"] == "refused" and item(lid)["status"] == "built", "land: refused while paused")
bs("POST", "pipeline/resume", {})
os.environ["GH_MERGE_EXIT"] = "0"
sh("push", "-q", "origin", f"{lbr}:refs/heads/{lbr}-fix1", cwd=TMP / "pv1/worktrees" / lid)
r = pv("land", {"id": lid})
it = item(lid)
log = (HD / "gh.log").read_text()
check(r["state"] == "landed" and it["status"] == "landed" and it["build"]["merged"]["sha"] == "c" * 40 and it["build"]["pr"]["state"] == "merged" and it["finishedAt"],
      f"land: built -> landing -> landed with the merge commit ({r.get('note')})")
check(f"pr merge 90 --merge --match-head-commit {lhead}" in log and not re.search(r"--admin|--squash|--rebase|--force", log),
      "land: gh pr merge --merge --match-head-commit <the green head> only (no admin, squash, rebase or force)")
check([h["to"] for h in it["history"]][-2:] == ["landing", "landed"], "land: the history shows landing then landed")
check(not (TMP / "pv1/worktrees" / lid).exists() and not sh("ls-remote", "--heads", str(TMP / "origin.git"), f"{lbr}*", cwd=SCR),
      f"land: its worktree, its branch and its fix branches are gone ({r.get('removed')})")
check(pv("land", {})["state"] == "none", "land: nothing built = none")
(HD / "landed").unlink()

# 6h. the host guard: where gh or the headless launcher isn't (the console container), the hands answer refused
gid, _, _ = (bs("POST", "add", {"title": "Guard me", "steps": ["edit m"]})["item"]["id"], 0, 0)
bs("POST", "step-edit", {"id": gid, "step": item(gid)["steps"][0]["id"], "patch": {"files": ["m.py"]}})
bs("POST", "send", {"id": gid, "to": "queued"})
pv("split-next", {})
os.environ["AXF_PIPELINE_GH"] = "/nonexistent/gh"
r = pv("run-step", {"id": gid})
check(r["state"] == "refused" and "gh is not installed here" in r["note"] and item(gid)["steps"][0]["status"] == "todo",
      "no gh here (the console container): run-step is refused with why and reports nothing")
os.environ["AXF_PIPELINE_GH"] = str(ghs)
r = pv("give-up", {"id": gid, "why": "test"})
check(r["state"] == "failed" and item(gid)["status"] == "failed" and "given up: test" in item(gid)["history"][-1].get("why", ""),
      "give-up: a build in the pipeline is reported failed by hand (frees the line)")
check(pv("give-up", {"id": "p-nope"})["state"] == "none", "give-up: an id not in the pipeline answers none")

# 6i. the driver: passes call the pieces in order, a queued build goes all the way to landed on its own
DR = sys.modules["axf_console_plugins.pipeline_v1_test.driver"] if "axf_console_plugins.pipeline_v1_test.driver" in sys.modules else importlib.import_module("axf_console_plugins.pipeline_v1_test.driver")
dsrc = (HERE / "server/driver.py").read_text()
x = bs("POST", "add", {"title": "Drive me", "steps": ["edit m"]})["item"]
bs("POST", "step-edit", {"id": x["id"], "step": x["steps"][0]["id"], "patch": {"files": ["m.py"]}})
bs("POST", "send", {"id": x["id"], "to": "queued"})
q2 = bs("POST", "add", {"title": "Wait behind", "steps": ["edit n"]})["item"]
bs("POST", "send", {"id": q2["id"], "to": "queued"})
bs("POST", "pipeline/pause", {"why": "drill"})
o = DR.drive(PV)
check(item(x["id"])["status"] == "queued" and o["paused"] and not o["did"], "driver: while paused nothing is taken or started")
bs("POST", "pipeline/resume", {})
os.environ.update(GH_PR_URL="https://github.com/o/r/pull/91", STUB_TOUCH="m.py", STUB_EXIT="0")
o = DR.drive(PV)
check(item(x["id"])["status"] in ("building", "testing") and item(x["id"])["steps"][0]["status"] in ("running", "done") and any("run-step started" in d for d in o["did"])
      and item(q2["id"])["status"] == "queued",
      f"driver pass 1: takes the head of the queue, splits it and launches its step; the next build waits (cap 1) ({o['did']})")
wait_end(f"pv1-{x['id']}-{x['steps'][0]['id']}")
o = DR.drive(PV)
wx = TMP / "pv1/worktrees" / x["id"]
check(item(x["id"])["status"] == "testing" and item(x["id"])["build"]["pr"]["number"] == 91, f"driver pass 2: collects the ended step and opens the PR ({o['did']})")
xh = sh("rev-parse", "HEAD", cwd=wx)
xbr = f"claude/pv1-{x['id']}"
os.environ["GH_RUNS"] = json.dumps([{"databaseId": 31, "status": "completed", "conclusion": "failure", "url": "https://github.com/o/r/actions/runs/31", "headSha": xh}])
os.environ.update(STUB_TOUCH="n.py", GH_PR_URL="https://github.com/o/r/pull/92")
o = DR.drive(PV)
check(item(x["id"])["status"] in ("fix-pr", "testing") and any("fix-pr started" in d for d in o["did"]), f"driver pass 3: red CI -> fix-pr and the fix run starts ({o['did']})")
wait_end(f"pv1-{x['id']}-fix1")
o = DR.drive(PV)
fx = TMP / "pv1/worktrees" / f"{x['id']}-fix1"
check(item(x["id"])["status"] == "testing" and item(x["id"])["build"]["fixPrs"][-1]["number"] == 92 and item(x["id"])["build"]["fixPrs"][-1]["state"] == "open",
      f"driver pass 4: the ended fix run becomes its own PR; CI for the fix head isn't in yet, so it waits ({o['did']})")
fh = sh("rev-parse", "HEAD", cwd=fx)
os.environ["GH_RUNS"] = json.dumps([{"databaseId": 32, "status": "completed", "conclusion": "success", "url": "https://ci/32", "headSha": fh}])
os.environ.update(GH_PR_VIEW_92=json.dumps({"state": "OPEN", "baseRefName": xbr, "headRefName": f"{xbr}-fix1"}),
                  GH_ORIGIN=str(TMP / "origin.git"), GH_MERGE_INTO="", GH_MERGE_INTO_92=xbr, GH_MERGE_FROM_92=f"{xbr}-fix1", GH_PR_VIEW_MERGED="",
                  GH_PR_VIEW_91=json.dumps({"state": "OPEN", "baseRefName": "main", "headRefName": xbr, "headRefOid": fh}),
                  GH_PR_VIEW_MERGED_91=json.dumps({"state": "MERGED", "baseRefName": "main", "headRefName": xbr, "headRefOid": fh, "mergeCommit": {"oid": "d" * 40}}),
                  STUB_EXIT="1", STUB_TOUCH="", STUB_HOLD="1")  # the next build's runs are held: each ends when the test lets it go
o = DR.drive(PV)
it = item(x["id"])
check(it["build"]["fixPrs"][-1]["state"] == "merged" and it["status"] == "landed" and it["build"]["merged"]["sha"] == "d" * 40,
      f"driver pass 5: fix PR green -> merged into the build's branch -> the build's CI green at that head -> built -> landing -> landed ({o['did']})")
check([h["to"] for h in it["history"] if h.get("to")][-4:] == ["testing", "built", "landing", "landed"] and o["events"] and o["events"][0]["kind"] == "landed" and o["events"][0]["id"] == x["id"],
      "driver: the history shows every move, and one landed event goes to the alert")
check(item(q2["id"])["status"] == "building" and item(q2["id"])["steps"][0]["status"] in ("running", "failed"),
      "driver: once the line is free the next queued build is taken in the same pass and its step runs (never skipped)")
# the jam fix through the driver: an unfixable step (every run crashes) gets 3 tries, a fix run and a re-run, then the
# build is reported failed and the queue moves on in the same pass; nothing holds the line, nothing is silent
q3 = bs("POST", "add", {"title": "Next in line", "steps": ["edit n"]})["item"]
bs("POST", "step-edit", {"id": q3["id"], "step": q3["steps"][0]["id"], "patch": {"files": ["n.py"]}})
bs("POST", "send", {"id": q3["id"], "to": "queued"})
qn = f"pv1-{q2['id']}-{q2['steps'][0]['id']}"
passes = []


def let_go(name: str) -> None:
    (HD / f"go-{name}").touch()
    wait_run(name)


for stage in JM.STAGES:
    let_go(JM.run_name(qn, stage))
    if stage == "t4":
        (HD / "exits").write_text("1\n")  # its last run (already going) crashes too, and so does the next build's first run
        os.environ.update(STUB_EXIT="0", STUB_TOUCH="n.py", GH_PR_URL="https://github.com/o/r/pull/93")
    o = DR.drive(PV)
    passes.append(o)
    if stage != "t4":
        check(item(q2["id"])["status"] == "building" and item(q2["id"])["steps"][0]["status"] == "running" and not o["stuck"] and not o["events"]
              and o["fixing"] and o["fixing"][0]["id"] == q2["id"] and JM.label(JM.next_stage(stage)) in o["fixing"][0]["doing"] and "fixing itself" in o["note"],
              f"driver, {stage} crashed: not stuck, not failed; the build is listed as fixing itself with what the driver is doing ({o['fixing'][0]['doing'][:60] if o['fixing'] else o})")
o = passes[-1]
it = item(q2["id"])
check(it["status"] == "failed" and it["steps"][0]["status"] == "failed" and it["steps"][0]["result"].startswith("failed after 3 tries, a fix run and a re-run")
      and "exit 1" in it["history"][-1].get("why", ""), f"driver, unfixable: after the re-run crashes too the step is failed and the build is reported failed ({it['steps'][0].get('result')})")
check([e["kind"] for e in o["events"]] == ["failed"] and o["events"][0]["id"] == q2["id"] and not o["stuck"], "driver: one failed event goes to the alert; nothing is stuck")
check((HD / "launches").read_text().split().count(JM.run_name(qn, "t4")) == 1 and [x for x in (HD / "launches").read_text().split() if x.startswith(qn)] == [JM.run_name(qn, x) for x in JM.STAGES],
      "driver: exactly five runs for the unfixable step (3 tries, the fix run, the re-run), in order")
check(item(q3["id"])["status"] == "building" and item(q3["id"])["steps"][0]["status"] == "running",
      "driver: failed frees the line, the next queued build starts in the same pass (the queue moves on)")
q3n = f"pv1-{q3['id']}-{q3['steps'][0]['id']}"
let_go(q3n)
o = DR.drive(PV)
check(o["fixing"] and o["fixing"][0]["reason"] == f"step-{q3['steps'][0]['id']}" and item(q3["id"])["steps"][0]["result"].startswith("try 2 of 3 on fable"), "driver: the next build's step crashes once and re-runs")
let_go(f"{q3n}-t2")
o = DR.drive(PV)
w3 = TMP / "pv1/worktrees" / q3["id"]
check(item(q3["id"])["status"] == "testing" and item(q3["id"])["steps"][0]["result"].startswith("try 2 of 3:") and not o["fixing"] and not o["stuck"],
      f"driver: a step that crashes once re-runs and lands; the build goes on to its PR ({o['did']})")
os.environ["STUB_HOLD"] = ""
# a hold that is not a crashed step still holds the line and is listed stuck, with what the driver is doing about it
h3 = sh("rev-parse", "HEAD", cwd=w3)
os.environ["GH_RUNS"] = json.dumps([{"databaseId": 41, "status": "completed", "conclusion": "success", "url": "https://ci/41", "headSha": h3}])
os.environ["GH_PR_VIEW_93"] = json.dumps({"state": "OPEN", "baseRefName": "main", "headRefName": f"claude/pv1-{q3['id']}", "headRefOid": "e" * 40})
o = DR.drive(PV)
check(item(q3["id"])["status"] == "built" and o["stuck"] and o["stuck"][0]["id"] == q3["id"] and o["stuck"][0]["reason"] == "land" and o["stuck"][0]["doing"]
      and "moved since CI went green" in o["stuck"][0]["why"], f"driver: a PR that can't land holds the line and is reported stuck with why, never skipped ({o['stuck']})")
o = DR.drive(PV)
check(o["stuck"] and o["stuck"][0]["reason"] == "land" and "holding the line" in o["note"], "driver: a stuck build stays stuck pass after pass (one alert key per build and reason), nothing else is taken")
PV.driver_seen({**o, "fixing": [{"id": "p-x", "title": "X", "why": "w", "doing": "try 2 of 3 is running"}], "host": "test"})
st = bs("GET", "pipeline/status")["pipeline"]
check(st["state"] == "stuck" and "holding the line" in st["note"] and "Fixing itself: X: try 2 of 3 is running" in st["note"],
      f"Build Studio's pipeline status shows the driver's pass, what is stuck and what is fixing itself ({st['note'][:120]})")
pv("give-up", {"id": q3["id"], "why": "drill"})
PV.driver_seen(DR.drive(PV))
st = bs("GET", "pipeline/status")["pipeline"]
check(st["state"] == "ready" and "last pass 0 min ago" in st["note"], f"after give-up the line is free: status ready ({st['note'][:120]})")
# a run that has gone quiet is stuck (never silent), with since = when it last wrote
qo, qs = [], {}
fake = types.SimpleNamespace(collect=lambda bid: {"finished": [], "retried": [], "waiting": [{"id": bid, "step": "s1", "name": "pv1-x-s1", "stage": "t1", "quietS": 1000}]},
                             next_steps=lambda bid: {"state": "wait"}, studio=PV.studio)
DR.advance(fake, {"id": "p-q", "title": "Quiet", "status": "building", "steps": [{"id": "s1", "title": "one", "status": "running"}]}, False, 5000.0, qo, qs, [], {})
check(qs["p-q"]["reason"] == "quiet-s1" and qs["p-q"]["since"] == 4000.0 and "written nothing for 16 min" in qs["p-q"]["why"], "driver: a run that has written nothing for over 15 min is listed stuck, since when it went quiet")
check(not re.search(r"\bthreading\b|\basyncio\.create_task|\bsched\b|while True|subprocess|os\.system", dsrc) and "PASSES = 8" in dsrc,
      "the driver is one bounded pass (no thread, loop or process of its own): the cron line on the host runs it")
drv = (HERE / "drive.py").read_text()
host = (HERE / "deploy/host.sh").read_text()
check("flock -n" in host and "*/2 * * * *" in host and "rm -f $CRON" in host and "AXF_TOKEN" in drv and "print(token" not in drv,
      "deploy/host.sh: one pass every 2 min under flock, removes itself with the plugin; drive.py reads the token, never prints it")

# 6j. drive.py itself (the host entry the cron runs): it finds the checkout, the console server and Build Studio's
#     routes, and its REST client answers like build-studio@1 (a fake console in process: the routes above)
dspec = importlib.util.spec_from_file_location("pv1_drive_test", HERE / "drive.py")
DRV = importlib.util.module_from_spec(dspec)
dspec.loader.exec_module(DRV)
check(DRV.REPO == REPO and (DRV.REPO / "deploy/claude-headless.sh").is_file() and (DRV.REPO / "apps/console-web/server/plugin_services.py").is_file(),
      f"drive.py: the checkout it works from is the repo root ({DRV.REPO}), with the launcher and the console server")
check(DRV.provider_of("build-studio@1") == STUDIO_DIR.name, "drive.py: Build Studio's routes are found by capability, never by a folder name")
DRV.api = lambda method, path, body=None, timeout=30: (lambda r: r.json() if r.status_code == 200 else (_ for _ in ()).throw(DRV.Refused(r.status_code, r.text)))(
    c.request(method, "/api/" + path.replace(f"plugins/{STUDIO_DIR.name}/", "plugins/studio/"), json=body))
rs = DRV.RestStudio()
check(rs.control()["cap"] == 1 and isinstance(rs.running(), list) and rs.next(1) == [] or isinstance(rs.next(1), list), "drive.py RestStudio: control / running / next over REST")
try:
    rs.report({"id": "p-nope", "status": "building"})
    check(False, "drive.py RestStudio: a refused report raises")
except DRV.Refused as e:
    check(e.code in (400, 404, 409) and e.detail, f"drive.py RestStudio: a refused report raises with the console's reason ({e.code})")

# 6k. never silent: drive.py's alerts. One alert per build and stuck reason, a banner line at first, every channel once
#     it is 15 min old, and another way (an axHub tool) when the phone has been offline over 30 min. The console's real
#     alert engine (server/alerts.py) decides what each raise delivers; the hub and the phone are fakes.
import alerts as AH  # noqa: E402
from datetime import datetime, timezone  # noqa: E402

os.environ.update(AXF_CONSOLE_ENV=str(TMP / "no-env-file"), AXF_PIPELINE_ALERT_TOOL="", AXF_PIPELINE_ALERT_ARGS="")
os.environ.pop("AXHUB_TOKEN", None)
ITEMS: list = []
RAISED: list = []
HUB: list = []
T = [1_800_000_000.0]
PHONE = {"online": True, "lastSeenAt": ""}
iso = lambda t: datetime.fromtimestamp(t, timezone.utc).isoformat().replace("+00:00", "Z")  # noqa: E731


def fake_console(method, path, body=None, timeout=30):
    if path == "alerts" and method == "GET":
        return {"alerts": [dict(x) for x in ITEMS]}
    if path == "alerts":
        ITEMS[:], al, ev = AH.apply_alert(ITEMS, body, int(T[0] * 1000))
        RAISED.append({"key": al["key"], "severity": al["severity"], "event": ev, "to": AH.delivery_targets(al, ev), "title": al["title"], "body": al["body"]})
        return {"ok": True}
    if path == "alerts/resolve":
        ITEMS[:] = AH.resolve_alerts(ITEMS, body["keys"], int(T[0] * 1000))
        return {"ok": True}
    if path.endswith("/presence"):
        return dict(PHONE)
    raise DRV.Refused(404, path)


DRV.api = fake_console
# hub_call itself, against a fake hub on the wire: initialize, then one `call` with the tool, its arguments and a reason
WIRE: list = []


class _Ans:
    def __init__(self, body: str):
        self.body, self.headers = body.encode(), {"mcp-session-id": "sid-1"}

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self):
        return self.body


def fake_hub(req, timeout=0):
    m = json.loads(req.data)
    WIRE.append({"url": req.full_url, "auth": req.get_header("Authorization"), "sid": req.get_header("Mcp-session-id"), **m})
    res = {} if m["method"] == "initialize" else {"content": [{"type": "text", "text": json.dumps({"held": True, "job_id": "j1"})}]}
    return _Ans("event: message\ndata: " + json.dumps({"jsonrpc": "2.0", "id": 1, "result": res}) + "\n\n")


real_open = DRV.urllib.request.urlopen
try:
    DRV.hub_call("mail.send", {}, {"title": "t", "description": "d"})
    check(False, "hub_call: no hub token = refused")
except DRV.Refused as e:
    check("AXHUB_TOKEN" in e.detail and not WIRE, "hub_call: with no hub token nothing is sent")
os.environ.update(AXHUB_TOKEN="test-hub-token", AXHUB_URL="https://hub.test")
DRV.urllib.request.urlopen = fake_hub
out = DRV.hub_call("mail.send", {"to": "owner"}, {"title": "t", "description": "d"})
DRV.urllib.request.urlopen = real_open
os.environ.pop("AXHUB_TOKEN")
check([w["method"] for w in WIRE] == ["initialize", "tools/call"] and all(w["url"] == "https://hub.test/mcp" and w["auth"] == "Bearer test-hub-token" for w in WIRE)
      and WIRE[1]["sid"] == "sid-1" and WIRE[1]["params"] == {"name": "call", "arguments": {"tool": "mail.send", "arguments": {"to": "owner"}, "reason": {"title": "t", "description": "d"}}}
      and "held" in out, "hub_call: one `call` on axHub over MCP (tool, arguments, reason; the hub's token only to the hub); a held veto call counts as sent")
DRV.hub_call = lambda tool, arguments, reason, timeout=40: HUB.append({"tool": tool, "arguments": arguments, "reason": reason}) or "held: true"
pushes = lambda: [r for r in RAISED if set(r["to"]) - {"bell"}]  # noqa: E731
J = {"id": "p-jam", "title": "Jammed", "reason": "step-s1", "why": "step one: the run ended with exit 1 (crash)", "doing": "try 2 of 3 is running on Fable"}
key = "pipeline-v1:stuck:p-jam:step-s1"
DRV.tell({"fixing": [J]}, T[0])
check([(r["key"], r["severity"], r["to"]) for r in RAISED] == [(key, "info", ["bell"])] and RAISED[0]["title"] == "Pipeline fixing itself: Jammed"
      and "What the driver is doing: try 2 of 3 is running on Fable" in RAISED[0]["body"],
      "alerts: a jam shows in the console banner at once, saying what the driver is already doing (no push yet)")
T[0] += 14 * 60
DRV.tell({"fixing": [{**J, "doing": "try 3 of 3 is running on Fable"}]}, T[0])
check(not pushes() and len(ITEMS) == 1 and "try 3 of 3" in ITEMS[0]["body"], "alerts: under 15 min nothing is pushed; the banner line follows what the driver is doing (one alert, not one per try)")
T[0] += 2 * 60
DRV.tell({"fixing": [{**J, "doing": "the fix run is running on Fable"}]}, T[0])
check(len(pushes()) == 1 and pushes()[0]["event"] == "escalated" and pushes()[0]["severity"] == "error" and set(pushes()[0]["to"]) == {"bell", "ntfy", "webpush"}
      and "Stuck for 16 min" in pushes()[0]["body"] and "the fix run is running" in pushes()[0]["body"] and not HUB,
      f"alerts: stuck over 15 min = one alert on every channel (banner, web push, ntfy, the phone's push), saying what the driver is doing ({pushes()[-1:] and pushes()[-1]['to']})")
check(AH.rank("error") >= AH.rank("warning"), "alerts: error is over the hub's bar for the paired phone (Phone Connect gets it)")
T[0] += 4 * 60
DRV.tell({"fixing": [{**J, "doing": "the re-run after the fix run is running"}]}, T[0])
DRV.tell({"fixing": [{**J, "doing": "the re-run after the fix run is running"}]}, T[0] + 120)
check(len(pushes()) == 1 and len(ITEMS) == 1 and not HUB, "alerts: one alert per stuck reason (later passes and tries push nothing more); the phone is online, so no other way is needed")
# the phone goes offline: under 30 min nothing more, over 30 min the alert goes out another way, once
T[0] += 10 * 60
PHONE.update(online=False, lastSeenAt=iso(T[0] - 20 * 60))
DRV.tell({"fixing": [J]}, T[0])
check(not HUB, "offline phone, under 30 min: nothing more yet")
PHONE.update(lastSeenAt=iso(T[0] - 31 * 60))
DRV.tell({"fixing": [J]}, T[0])
check(not HUB and any(r["key"] == "pipeline-v1:unreachable" and r["severity"] == "warning" and "AXF_PIPELINE_ALERT_TOOL" in r["body"] and "offline for 31 min" in r["body"] for r in RAISED)
      and ITEMS[0]["meta"].get("otherWay", "").startswith("no way"),
      "offline phone, no axHub text or mail tool set: never silent, one banner alert says the phone can't be reached and what to set")
n_un = sum(r["key"] == "pipeline-v1:unreachable" for r in RAISED)
DRV.tell({"fixing": [J]}, T[0] + 120)
check(sum(r["key"] == "pipeline-v1:unreachable" for r in RAISED) == n_un, "the can't-reach alert is raised once, not every pass")
os.environ.update(AXF_PIPELINE_ALERT_TOOL="mail.send", AXF_PIPELINE_ALERT_ARGS=json.dumps({"to": "owner", "subject": "{title}", "text": "{body}"}))
K = {"id": "p-land", "title": "Held", "reason": "land", "why": "land: PR #9 did not land", "doing": "it tries again every pass", "since": T[0] - 20 * 60}
DRV.tell({"fixing": [J], "stuck": [K]}, T[0] + 240)
k2 = next(x for x in ITEMS if x["key"] == "pipeline-v1:stuck:p-land:land")
check(len(HUB) == 1 and HUB[0]["tool"] == "mail.send" and HUB[0]["arguments"]["to"] == "owner" and HUB[0]["arguments"]["subject"] == "Pipeline stuck: Held"
      and "land: PR #9 did not land" in HUB[0]["arguments"]["text"] and "What the driver is doing: it tries again every pass" in HUB[0]["arguments"]["text"]
      and HUB[0]["reason"]["title"] and HUB[0]["reason"]["description"] and k2["severity"] == "error" and k2["meta"]["otherWay"] == "sent by mail.send",
      "offline phone over 30 min: the stuck alert (already 20 min old by the driver's own clock) goes out through the axHub tool, with a reason, and the alert says so")
DRV.tell({"fixing": [J], "stuck": [K]}, T[0] + 360)
check(len(HUB) == 1, "the other way is used once per alert, not every pass")
DRV.tell({"stuck": [K, {**K, "reason": "ci", "why": "CI has not answered"}]}, T[0] + 480)
check({x["key"] for x in ITEMS if not x["resolved"]} >= {"pipeline-v1:stuck:p-land:land", "pipeline-v1:stuck:p-land:ci"} and next(x for x in ITEMS if x["key"] == key)["resolved"],
      "one alert per build and reason (two reasons = two alerts); the jam's alert resolves itself once the build moves")
n_hub = len(HUB)  # 2: the second reason is its own alert, so it went out the other way too
DRV.tell({"stuck": [], "events": [{"kind": "failed", "id": "p-jam", "title": "Jammed", "note": "step one: failed after 3 tries, a fix run and a re-run"}]}, T[0] + 600)
f = next(x for x in ITEMS if x["key"] == "pipeline-v1:failed:p-jam")
check(f["severity"] == "error" and "the line is free" in f["body"] and n_hub == 2 and len(HUB) == 3 and HUB[-1]["arguments"]["subject"] == "Pipeline gave up: Jammed"
      and all(x["resolved"] for x in ITEMS if x["key"].startswith("pipeline-v1:stuck:") or x["key"] == "pipeline-v1:unreachable"),
      "a build reported failed: one alert on every channel (and the other way, the phone still being offline); every stuck alert resolves")
PHONE.update(online=None, lastSeenAt="")
check(DRV.phone_offline_s(T[0]) == float("inf") and DRV._fill({"a": ["{title}"], "n": 1}, "t", "b") == {"a": ["t"], "n": 1}, "no phone paired counts as out of reach; the tool's arguments are filled in at any depth")
nt = json.loads((HERE / "notify.json").read_text())["types"]
check({"pipeline-v1:stuck:", "pipeline-v1:failed:", "pipeline-v1:landed:", "pipeline-v1:unreachable", "pipeline-v1:signin:"} == {t["match"]["keyPrefix"] for t in nt}, "notify.json names every alert the driver raises (the Notifications panel controls them)")
check("print(setting" not in drv and "AXHUB_TOKEN" in drv and 'startswith("https://")' in drv, "drive.py: the hub token is read, never printed, and only goes to an https hub")


# 6l. a dead login is not a crash (Dec 17 2026). The real worker accounts router on scratch accounts: `console` (the
#     console's account) and the worker `w1`. The stand-in launcher picks its account the way the real one does (the one
#     build account, else the router, else the console's) and ends like Claude Code does on a login past its time limit.
AC, WK = TMP / "accounts", TMP / "workers"
for n in ("console", "w1"):
    (AC / n).mkdir(parents=True)
    (AC / n / ".credentials.json").write_text(json.dumps({"claudeAiOauth": {"accessToken": f"fake-{n}", "refreshToken": f"fake-{n}-r"}}))
(AC / ".active").write_text("console\n")
(TMP / "claude-home").mkdir()
(TMP / "claude-home/.credentials.json").write_text((AC / "console/.credentials.json").read_text())
WK.mkdir()
(WK / "workers.json").write_text(json.dumps({"$axf": "claude-workers@1", "workers": ["w1"]}))
ROUTER = REPO / "deploy/claude-workers.mjs"
stub2 = HD / "stub-accounts.sh"
stub2.write_text("""#!/usr/bin/env bash
name="$2"; W="$AXF_PIPELINE_WORKERS"
acct="$(node "$W" build-account 2>/dev/null | grep -vx off | head -1)"
[ -z "$acct" ] && acct="$(node "$W" route 2>/dev/null)"
[ -z "$acct" ] && acct="$(cat "$AXF_CLAUDE_ACCOUNTS/.active")"
echo "$name $acct" >> "$AXF_HEADLESS_DIR/launches2"
if grep -qx "$acct" "$AXF_HEADLESS_DIR/dead" 2>/dev/null; then ex=1
  printf '# login %s · own copy (saved)\\nFailed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again, or use `claude setup-token`\\n' "$acct" > "$6"
else ex=0; for f in $STUB_TOUCH; do echo "changed by $name on $acct" > "$f"; done; echo "$name said: all fine" > "$6"; fi
printf '{"event":"session-end","session":"axf-%s","name":"%s","exit":%s,"kind":"%s","account":"%s","at":"%s"}\\n' "$name" "$name" "$ex" "$([ $ex = 0 ] && echo done || echo crash)" "$acct" "$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)" >> "$AXF_HEADLESS_DIR/events.jsonl"
""")
os.environ.update(AXF_CLAUDE_ACCOUNTS=str(AC), AXF_CLAUDE_HOME=str(TMP / "claude-home"), AXF_CLAUDE_GLOBAL=str(TMP / "claude-global.json"), AXF_CLAUDE_SEEN=str(WK / "seen.json"),
                  AXF_CLAUDE_WORKERS=str(WK), AXF_WORKERS_ALIVE="", AXF_PIPELINE_WORKERS=str(ROUTER), AXF_PIPELINE_HEADLESS=str(stub2), STUB_HOLD="", STUB_TOUCH="n.py")
real_log = "Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again"
(HD / "real.log").write_text(real_log + "\n")
node = lambda *xs: subprocess.run(["node", str(ROUTER), *xs], capture_output=True, text=True).stdout.strip()  # noqa: E731
check(node("hit", "--log", str(HD / "real.log"), "--exit", "1") == "auth" and node("hit", "--log", str(HD / "real.log"), "--exit", "0") == "",
      "the router reads a login past its time limit as a dead login (the message that held the line on Dec 16), only on a failed run")
limits = lambda: json.loads((WK / "worker-state.json").read_text()).get("limits", {}) if (WK / "worker-state.json").exists() else {}  # noqa: E731
ends = lambda name: sum(1 for ln in (HD / "events.jsonl").read_text().splitlines() if f'"name":"{name}"' in ln)  # noqa: E731
runs2 = lambda name: [ln.split()[1] for ln in (HD / "launches2").read_text().splitlines() if ln.split()[0] == name] if (HD / "launches2").exists() else []  # noqa: E731


def wait_ends(name: str, n: int) -> None:
    for _ in range(200):
        if ends(name) >= n:
            return
        time.sleep(0.05)


for x in PV.studio().running():  # the line is free for this part
    pv("give-up", {"id": x["id"], "why": "the dead login drill starts"})
al = bs("POST", "add", {"title": "Dead login", "steps": ["first", "second"]})["item"]
a1, a2 = [x["id"] for x in al["steps"]]
for x in (a1, a2):
    bs("POST", "step-edit", {"id": al["id"], "step": x, "patch": {"files": ["n.py"]}})
bs("POST", "send", {"id": al["id"], "to": "queued"})
behind = bs("POST", "add", {"title": "Behind the dead login", "steps": ["edit m"]})["item"]
bs("POST", "step-edit", {"id": behind["id"], "step": behind["steps"][0]["id"], "patch": {"files": ["m.py"]}})
bs("POST", "send", {"id": behind["id"], "to": "queued"})
check([x["id"] for x in PV.studio().next(1)] == [al["id"]], "the drill's build is the head of the queue, one more waits behind it")
n1, n2 = f"pv1-{al['id']}-{a1}", f"pv1-{al['id']}-{a2}"
wa = TMP / "pv1/worktrees" / al["id"]
jam_refs = lambda: sh("for-each-ref", "--format=%(refname)", f"refs/pv1-jam/{a1}/", f"refs/pv1-jam/{a2}/", cwd=wa)  # noqa: E731  (the stages past the first try)
opus = PV.launcher.policy()["ids"]["opus"]
check(JM.account_for(opus) == {"go": True, "account": "w1", "needs": [], "why": JM.account_for(opus)["why"]}, "account_for: a run goes to the router's pick (the worker)")
# 1. the worker's login is dead: the step dies in a moment, no try is used, it runs again on the next account
(HD / "dead").write_text("w1\n")
o = DR.drive(PV)
wait_ends(n1, 1)
check(runs2(n1) == ["w1"] and item(al["id"])["steps"][0]["status"] == "running", f"the step started on the worker account ({o['did']})")
o = DR.drive(PV)
wait_ends(n1, 2)
st = step_of(al["id"], 0)
check(limits().get("w1", {}).get("kind") == "auth", "a run that ended on a sign-in failure: the driver marks that account out (limit w1 --kind auth)")
check(runs2(n1) == ["w1", "console"] and st["status"] == "running" and st["result"] == "try 1 of 3: running again on console: w1 needs a sign-in (no try was used)" and not jam_refs(),
      f"the step runs again on the next account the routing allows, on the same model, still on try 1 of 3: no try is counted ({st['result']})")
argv1 = (HD / f"{n1}.argv").read_text().split("\n") if (HD / f"{n1}.argv").exists() else None
check(o["signin"] == [{"id": al["id"], "title": "Dead login", "account": "w1", "state": "moved", "why": o["signin"][0]["why"], "doing": o["signin"][0]["doing"]}]
      and not o["stuck"] and not o["fixing"] and not o["events"] and "w1 needs a sign-in" in o["signin"][0]["why"] and "no try" in o["signin"][0]["doing"],
      f"the driver lists the account that needs a sign-in; nothing is stuck, fixing or failed ({o['signin']})")
until1 = limits()["w1"]["until"]
# 2. the console's account dies too: no account is left, the build waits and nothing behind it is failed
(HD / "dead").write_text("w1\nconsole\n")
o = DR.drive(PV)
wait_ends(n2, 1)
st = step_of(al["id"], 0)
check(st["status"] == "done" and st["result"].startswith("try 1 of 3: ") and runs2(n2) == ["console"] and step_of(al["id"], 1)["status"] == "running",
      f"the moved run finished the step on its first try; the next step starts on the account the routing gives ({st['result']})")
o = DR.drive(PV)
it = item(al["id"])
st = it["steps"][1]
check(it["status"] == "building" and st["status"] == "running" and st["result"].startswith("waiting for an account: console needs a sign-in and w1 needs a sign-in (")
      and "No try was used" in st["result"] and it["build"]["pipeline"]["note"].startswith("waiting for an account: console needs a sign-in and w1 needs a sign-in"),
      f"no account left: the build waits, and its status says waiting for an account, which ones and why ({st['result'][:140]})")
check({(x["account"], x["state"]) for x in o["signin"]} == {("console", "wait"), ("w1", "wait")} and o["note"] == "waiting for an account (console needs a sign-in, w1 needs a sign-in)"
      and not o["stuck"] and not o["fixing"] and not o["events"], f"the driver's pass says it waits for an account: not stuck, not fixing, nothing failed ({o['note']})")
check(set(limits()) == {"w1", "console"} and limits()["w1"]["until"] == until1, "both accounts are out; a later pass never keeps an account out longer than its own dead run says")
at2 = st["updatedAt"]
for _ in range(3):
    o = DR.drive(PV)
it = item(al["id"])
check(runs2(n2) == ["console"] and not jam_refs() and it["steps"][1]["updatedAt"] == at2 and it["status"] == "building" and it["steps"][1]["status"] == "running"
      and {x["state"] for x in o["signin"]} == {"wait"},
      "pass after pass: nothing is launched on the dead login, no try is burned, the step is never failed, the wait is reported once")
check(item(behind["id"])["status"] == "queued" and not [x for x in bs("GET", "pipeline/running")["running"] if x["id"] == behind["id"]],
      "the build queued behind it is not taken and not failed: the line waits")
PV.driver_seen(o)
ps = bs("GET", "pipeline/status")["pipeline"]
check(ps["state"] == "stuck" and "Waiting for an account: Dead login: step second: waiting for an account: console needs a sign-in" in ps["note"],
      f"Build Studio's pipeline status says what the line waits for ({ps['note'][:160]})")
# 3. Brett is told once, on every channel, which account needs a sign-in; the alert opens Claude accounts
n_raised = len(RAISED)
PHONE.update(online=True, lastSeenAt="")
T[0] += 3600
DRV.tell(o, T[0], back=lambda a, t: False)
new = RAISED[n_raised:]
check(sorted(r["key"] for r in new) == ["pipeline-v1:signin:console", "pipeline-v1:signin:w1"] and all(r["severity"] == "error" and set(r["to"]) == {"bell", "ntfy", "webpush"} for r in new)
      and {r["title"] for r in new} == {"Claude account console needs a sign-in", "Claude account w1 needs a sign-in"}
      and all("Dead login" in r["body"] and "Claude accounts →" in r["body"] and "→ Sign in" in r["body"] for r in new),
      f"the alert names the account that needs a sign-in and goes out on every channel ({[r['title'] for r in new]})")
sg = [x for x in ITEMS if x["key"].startswith("pipeline-v1:signin:")]
check(all(x["link"] == "view:claude-accounts" and x["meta"]["account"] == x["key"].rsplit(":", 1)[1] for x in sg), "the alert opens Claude accounts, where that account's Sign in is")
for k in range(3):
    DRV.tell(DR.drive(PV), T[0] + 120 * (k + 1), back=lambda a, t: False)
check(len(RAISED) == n_raised + 2 and not [r for r in RAISED[n_raised:] if r["key"].startswith("pipeline-v1:stuck:")],
      "Brett is told once per account: later passes raise nothing more, and there is no second 'stuck' alert for the same wait")
# 4. the console's account is signed in again and its time out is over: the step runs again by itself, on try 1
(HD / "dead").write_text("w1\n")
ws = json.loads((WK / "worker-state.json").read_text())
ws["limits"].pop("console")
(WK / "worker-state.json").write_text(json.dumps(ws))
wait_s, JM.AUTH_WAIT_S = JM.AUTH_WAIT_S, 0  # the ten minutes after its dead run are over
o = DR.drive(PV)
JM.AUTH_WAIT_S = wait_s
wait_ends(n2, 2)
st = step_of(al["id"], 1)
check(runs2(n2) == ["console", "console"] and st["status"] == "running" and st["result"] == "try 1 of 3: trying console again, its login was dead (no try was used)" and not jam_refs()
      and ("console", "probe") in {(x["account"], x["state"]) for x in o["signin"]} and "console" not in limits(),
      f"when the account is back the step runs again by itself, still on try 1 of 3 ({st['result']})")
DRV.tell(o, T[0] + 900, back=lambda a, t: False)
check(len(RAISED) == n_raised + 2, "trying the account again tells Brett nothing new")
os.environ["GH_PR_URL"] = "https://github.com/o/r/pull/94"
o = DR.drive(PV)
it = item(al["id"])
check(it["steps"][1]["status"] == "done" and it["steps"][1]["result"].startswith("try 1 of 3: ") and it["status"] in ("testing", "building") and not o["signin"] and not jam_refs()
      and all(x["status"] != "failed" for x in it["steps"]) and it["status"] != "failed",
      f"the step finishes on its first try: a dead login cost it no try and failed nothing ({it['steps'][1]['result']}; build {it['status']})")
now_real = time.time()
check(JM.works_again("console", 0) and not JM.works_again("w1", 0) and not JM.works_again("console", now_real + 60),
      "works_again: an account has worked again once a run on it ended clean after the alert; a dead one has not")
DRV.tell(o, T[0] + 1200, back=lambda a, t: JM.works_again(a, 0))
sg = {x["key"]: x["resolved"] for x in ITEMS if x["key"].startswith("pipeline-v1:signin:")}
check(sg == {"pipeline-v1:signin:console": True, "pipeline-v1:signin:w1": False} and len(RAISED) == n_raised + 2,
      "the alert of the account that works again resolves itself; the one still dead stays, and is not sent again")
# a run still going on another account keeps saying who needs a sign-in; a run that tries the account again says so
# for its first minutes only
check(JM.waits_on("try 1 of 3: running again on console: w1 needs a sign-in (no try was used)", 0) == {"account": "w1", "state": "moved"}
      and JM.waits_on("try 2 of 3 on fable: trying w1 again, its login was dead (no try was used)", now_real - 60) == {"account": "w1", "state": "probe"}
      and JM.waits_on("try 2 of 3 on fable: trying w1 again, its login was dead (no try was used)", now_real - JM.PROBE_S - 5) is None
      and JM.waits_on("try 1 of 3: started on opus as pv1-x-s1", 0) is None, "a running step's result says which account it left behind, or which one it is trying again")
# 5. a step that has not started yet: with no account for it nothing is launched and nothing fails; it starts by itself later
pv("give-up", {"id": al["id"], "why": "the drill moves on"})
node("limit", "console", "--kind", "auth")
n3 = f"pv1-{behind['id']}-{behind['steps'][0]['id']}"
o = DR.drive(PV)
it = item(behind["id"])
check(it["status"] == "building" and it["steps"][0]["status"] == "todo" and it["steps"][0]["result"].startswith("waiting for an account: console needs a sign-in and w1 needs a sign-in")
      and not runs2(n3) and {x["state"] for x in o["signin"]} == {"wait"} and not o["stuck"] and not o["events"] and o["note"].startswith("waiting for an account"),
      f"the next build: its step is not launched on a login known to be dead; it waits, nothing fails ({it['steps'][0].get('result', '')[:90]})")
o = DR.drive(PV)
check(not runs2(n3) and item(behind["id"])["steps"][0]["status"] == "todo" and item(behind["id"])["status"] == "building", "it keeps waiting pass after pass, without a launch")
node("build-account", "w1")
g = JM.account_for(opus)
check(g["go"] is False and g["account"] == "w1" and "one build account" in g["why"], "with one build account picked and its login dead, no other account takes over: the run waits for it")
node("build-account", "off")
ws = json.loads((WK / "worker-state.json").read_text())
ws["limits"] = {}
(WK / "worker-state.json").write_text(json.dumps(ws))
(HD / "dead").write_text("")
os.environ["STUB_TOUCH"] = "m.py"
o = DR.drive(PV)
wait_ends(n3, 1)
check(runs2(n3) == ["w1"] and item(behind["id"])["steps"][0]["status"] == "running" and not o["signin"], "once an account is back its step starts by itself")
o = DR.drive(PV)
check(item(behind["id"])["steps"][0]["status"] == "done" and item(behind["id"])["status"] != "failed", "and finishes: no queued build failed on the dead login")
# a fix run that ends on a dead login is not an abandoned attempt, and a plain crash is still a crash
check("_login_dead(wt, {**plan, \"since\": since}, end, False)" in (HERE / "server/__init__.py").read_text(), "collect-fix asks the same question before it calls an attempt abandoned")
(HD / "crash.log").write_text("Traceback: boom\n")
check(JM.dead_login(HD, "crash", {"exit": 1, "account": "w1"}) == "" and JM.dead_login(HD, "real", {"exit": 1, "account": "w1"}) == "w1"
      and JM.dead_login(HD, "real", {"exit": 0, "account": "w1"}) == "", "dead_login: only a failed run whose log ends on a sign-in failure; a plain crash keeps its tries")
pv("give-up", {"id": behind["id"], "why": "the drill is over"})
os.environ.update(AXF_PIPELINE_WORKERS="off", AXF_PIPELINE_HEADLESS=str(stub))
check(JM.workers() is None and JM.account_for(opus)["go"] is True and JM.dead_login(HD, "real", {"exit": 1, "account": "w1"}) == "", "with no router here a run that died is a plain crash, as before")
# 7. reports only, never starts by itself, never names Build Studio's folder
src = "".join((HERE / "server" / f).read_text() for f in ("__init__.py", "runner.py", "launcher.py", "prci.py", "fixer.py", "jam.py", "driver.py"))
check(not re.search(r"\.load\(|\.change\(|data_store|data-store|axf_data", src), "server code never reads or writes a store (reports only)")
check(not re.search(r"\bthreading\b|\basyncio\.create_task|\bsched\b|while True|on_event|lifespan", src), "server code starts nothing by itself (no thread, task, loop or startup hook)")
check(not re.search(r"os\.system|os\.exec|os\.spawn|shell=True", src) and src.count("subprocess.run(") == 4 and "subprocess.run(argv, cwd=cwd" in src
      and 'subprocess.run(["node", str(w), *args]' in src
      and 'if argv[0] not in ("git", gh()):' in src and src.count("Popen(") == 1
      and 'subprocess.Popen(plan["argv"]' in src and 'subprocess.run(["git", "-C"' in src and "subprocess.run(argv," in src,
      "it runs only git, gh, the launch plan's argv (prepare = git, launch = the headless launcher) and the worker accounts router, never a shell")
check(f'"{STUDIO_DIR.name}"' not in src and f"plugins/{STUDIO_DIR.name}" not in src, "server code never names Build Studio's folder (capabilities only)")
check(not re.search(r"sonnet|haiku|ANTHROPIC_API_KEY", src, re.I), "no Sonnet / Haiku / API-key anything")

print(f"\nPipeline v1: {'all ok' if not fails else f'{fails} failed'}")
sys.exit(1 if fails else 0)
