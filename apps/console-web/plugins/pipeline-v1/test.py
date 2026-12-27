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
- an account out or at its weekly limit is not a crash either, and never spins: the step moves to another account
  free for its model without using a try, or waits for the reset (nothing relaunched pass after pass, not even when the
  router lost the mark); one warning per account; the step runs again on its first try when the limit resets.

- bad input never holds the line: a step with no brief or a Sonnet / Haiku model is refused before anything starts
  (step failed with the reason, no try used), the build is reported failed; an empty plan is failed from the queue.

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
from typing import Any

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
PLUGINS = HERE.parent
TMP = Path(tempfile.mkdtemp(prefix="axf-pipeline-v1-test-"))
os.environ.update(AXF_STATE=str(TMP / "console/state.json"), AXHUB_PROJECTS_DIR=str(TMP / "projects"), AXF_DATA_NO_APP="1",
                  AXF_PIPELINE_V1_DIR=str(TMP / "pv1"), AXF_PIPELINE_SPLITTER="off")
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
BS_MODEL = sys.modules["axf_console_plugins.studio_for_pipeline_v1_test.model"]
TH = sys.modules["axf_console_plugins.pipeline_v1_test.throttle"]
TH_CHECK = TH.check
TH.check = lambda: {"on": False, "runs": 0, "note": "load normal (test)"}  # never renice this host's real runs from a test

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
# no model picked by hand: Build Studio hands every step over with the splitter's own pick (model assignment, Dec 19
# 2026): model-policy@1's word list over the step's words; a step that says nothing either way is unsure = Fable
POLICY = json.loads((REPO / "framework/schemas/model-policy.json").read_text())
AUTO_MODEL = POLICY["work"]["unsure"]
AUTO_ID = POLICY["ids"][AUTO_MODEL]
check(r["state"] == "plan" and r["model"] == AUTO_MODEL and r["argv"][r["argv"].index("--model") + 1] == AUTO_ID
      and r["argv"][r["argv"].index("--model"):] == ["--model", AUTO_ID, *LN.CLAUDE_ARGS], "launch-plan: no model picked by hand = the splitter's pick for the step (unsure, so Fable), by its full id")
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
# 5b. two builds fighting over the same files: room for a second, but it lists b.py, which the building one touched
bs("POST", "recall", {"id": c2["id"]})
c3 = bs("POST", "add", {"title": "Same file as a", "steps": [{"title": "y", "files": ["b.py"]}]})["item"]
bs("POST", "send", {"id": c3["id"], "to": "queued"})
bs("POST", "pipeline/cap", {"cap": 2, "why": "same-files drill"})
r = pv("split-next", {})
check(r["took"] is None and "'Same file as a' held: same files as" in r["note"] and "b.py" in r["note"] and item(c3["id"])["status"] == "queued",
      "same files: a free slot, but split-next holds the build that would fight the running one over b.py and says why")
bs("POST", "recall", {"id": c3["id"]})
bs("POST", "pipeline/cap", {"cap": 1, "why": "back to one"})
bs("POST", "send", {"id": c2["id"], "to": "queued"})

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

# 6a. the splitter (the old orchestrator's splitter, ported): actual files per step, never folders; a quick model pass
# when the words can't tell; same folder is not a clash; wait-for-a-step; a split log
SP = sys.modules["axf_console_plugins.pipeline_v1_test.splitter"]
GR = TMP / "guess-repo"
for folder, name in (("alpha-board", "Alpha Board"), ("beta-tool", "Beta"), ("notes", "Notes")):
    (GR / SP.PLUGINS / folder / "server").mkdir(parents=True)
    (GR / SP.PLUGINS / folder / "web").mkdir(parents=True)
    (GR / SP.PLUGINS / folder / "plugin.json").write_text(json.dumps({"name": name}))
    (GR / SP.PLUGINS / folder / "server/model.py").write_text("x\n")
    (GR / SP.PLUGINS / folder / "web/page.tsx").write_text("x\n")
(GR / "framework/cli").mkdir(parents=True)
(GR / "framework/cli/tool.mjs").write_text("x\n")
AB, BT = f"{SP.PLUGINS}/alpha-board/", f"{SP.PLUGINS}/beta-tool/"
NO_MODEL = lambda _p, _r: ("", "no model here (test)")  # noqa: E731
# ported as they were: pathsIn, rulesDeps, splitDeps, answerJson
check(SP.paths_in("in `framework/cli/x.mjs` and/or deploy/lander/, 3/4 and app.py.") == ["framework/cli/x.mjs", "deploy/lander/", "app.py"],
      "paths_in (old pathsIn): file paths, folders and file names; a bare word pair like and/or or 3/4 is not a path")
rows = [{"text": "Make the store", "files": ["a.py"]}, {"text": "Then wire it in", "files": []}, {"text": "Read what step 1 makes", "files": []},
        {"text": "Other work", "files": ["a.py"]}, {"text": "Independent", "files": ["b.py"]}]
check(SP.rules_deps(rows) == [[], [0], [0], [0], []], "rules_deps (old rulesDeps): it names a step, carries on (Then …), or changes the same file; the rest are independent")
pr: list[str] = []
check(SP.split_deps(["s1", 2, "s3", "s9"], 2, 4, pr) == [0, 1] and len(pr) == 1 and SP.split_deps(["s4"], 2, 4, pr) == [] and "later step" in pr[-1],
      "split_deps (old splitDeps): earlier steps only, itself dropped, unknown and later ids are problems")
check(SP.answer_json('sure: {"steps": []} done') == {"steps": []} and SP.answer_json("no") is None, "answer_json (old answerJson): the JSON object inside the answer")
# actual files, never folders
sc = [AB]
check(SP.resolve("server/model.py", GR, sc) == (f"{AB}server/model.py", "file") and SP.resolve(f"{AB}server/", GR, sc) == (f"{AB}server/", "folder")
      and SP.resolve("server/store.py", GR, sc) == (f"{AB}server/store.py", "new") and SP.resolve("page.tsx", GR, sc) == (f"{AB}web/page.tsx", "file")
      and SP.resolve("../etc/passwd", GR, sc) == ("", "") and SP.resolve("nowhere/x.py", GR, sc) == ("", ""),
      "resolve: a repo file, a path inside a named plugin, a new file in an existing folder, a bare name found once; folders are places, not files; outside paths dropped")
r0 = SP.split({"title": "Words only", "steps": [
    {"id": "a", "title": "Alpha Board: rows", "text": "change server/model.py"},
    {"id": "b", "title": "Alpha Board: page", "text": f"edit `{AB}web/page.tsx` and {AB}web/"},
    {"id": "c", "title": "Something vague"},
    {"id": "d", "title": "Own list", "files": ["keep/me.py"]}]}, GR, asker=NO_MODEL)
check([x["files"] for x in r0["steps"]] == [[f"{AB}server/model.py"], [f"{AB}web/page.tsx"], [], ["keep/me.py"]]
      and [x["filesFrom"] for x in r0["steps"]] == ["splitter", "splitter", "splitter", "plan"],
      "split, words only: each step gets the actual files its words name (a folder never), a plan's own list is kept")
check(r0["model"]["asked"] and r0["model"]["error"] and r0["by"] == "rules", "split: a step the words can't place asks the model pass; when it can't answer the step keeps no files (runs alone)")
check(SP.split({"steps": [{"id": "a", "title": "framework/cli/tool.mjs"}]}, GR, asker=lambda _p, _r: (_ for _ in ()).throw(AssertionError("asked")))["model"]["asked"] is False,
      "split: no model pass when the words place every step (quick)")
seen: list[str] = []
ANSWER = {"steps": [{"step": "s1", "files": [f"{AB}server/store.py", AB], "dependsOn": [], "why": "the store"},
                    {"step": "s2", "files": [f"{AB}server/model.py"], "dependsOn": ["s1"], "why": "the fixer uses the store"},
                    {"step": "s3", "files": [f"{BT}server/model.py", "../x.py"], "dependsOn": [], "why": ""},
                    {"step": "s4", "files": [f"{AB}web/page.tsx"], "dependsOn": [], "why": ""}]}
r1 = SP.split({"title": "Alpha Board and Beta tool", "steps": [{"id": "a", "title": "A store"}, {"id": "b", "title": "A fixer"},
                                                                {"id": "c", "title": "A switch"}, {"id": "d", "title": "A page"}]},
              GR, asker=lambda p, _r: (seen.append(p), (json.dumps(ANSWER), ""))[1])
check(r1["by"] == "rules+model" and [x["files"] for x in r1["steps"]] == [[f"{AB}server/store.py"], [f"{AB}server/model.py"], [f"{BT}server/model.py"], [f"{AB}web/page.tsx"]]
      and r1["model"]["dropped"] == {"a": [AB], "c": ["../x.py"]},
      "model pass: its files are checked like the words (folders and outside paths dropped, new files in existing folders kept)")
check(r1["steps"][1]["after"] == ["a"] and all(not x["after"] for i, x in enumerate(r1["steps"]) if i != 1), "model pass: wait-for-a-step (the fixer after the store)")
check(bool(seen) and ( SP.DEPENDS_RULE in seen[0] and f"{AB}server/model.py" in seen[0] and "never a whole folder" in seen[0]),
      "model pass prompt: the old dependency rule, the real file list of the plugins named, files never folders")
st1 = [{**s, "files": x["files"], "after": x["after"]} for s, x in zip([{"id": "a"}, {"id": "b"}, {"id": "c"}, {"id": "d"}], r1["steps"])]
g1 = BS_MODEL.parallel_groups(st1)
check(g1 == [["a", "c", "d"], ["b"]], f"groups: same folder is not a clash (a, d in one plugin side by side); b waits for a's work ({g1})")
log1 = SP.explain(g1, st1, r1)
check(any(l.startswith("round 1: step 1, 3, 4 side by side") for l in log1) and any("step 2 (round 2)" in l and "waits for step 1's work (the fixer uses the store)" in l for l in log1)
      and any("dropped from the model's list" in l for l in log1), "split log: rounds, each step's files and why it waits")
check(SP.split({"steps": [{"id": "a", "title": "x"}]}, GR, asker=lambda _p, _r: ('{"steps":[{"files":[],"dependsOn":["s2"]}]}', ""))["model"]["error"],
      "model pass: an answer that names a later or unknown step is not used")
# the recorded split of plan p-8b5fe014 (18 steps; the answer Fable gave, replayed): a few rounds, several slots at once, fixer after the fix store
FX = json.loads((HERE / "test-split-fixture.json").read_text().replace("<studio>/", f"{SP.PLUGINS}/{STUDIO_DIR.name}/"))
rf = SP.split(FX["item"], REPO, asker=lambda _p, _r: (json.dumps(FX["answer"]), ""))
stf = [{**s, "files": x["files"], "after": x["after"]} for s, x in zip(FX["item"]["steps"], rf["steps"])]
gf = BS_MODEL.parallel_groups(stf)
ids = [s["id"] for s in FX["item"]["steps"]]
rnd = {x: n for n, g in enumerate(gf) for x in g}
check(rf["by"] == "rules+model" and all(x["files"] and not any(f.endswith("/") for f in x["files"]) for x in rf["steps"]),
      "p-8b5fe014: every step has actual files (no folders, none empty)")
check(len(gf) <= 10 and sum(1 for g in gf if len(g) > 1) >= 4 and max(map(len, gf)) >= 3,
      f"p-8b5fe014: a few rounds that fill several slots at once ({[len(g) for g in gf]})")
check(rnd[ids[2]] > rnd[ids[1]] and ids[1] in rf["steps"][2]["after"], "p-8b5fe014: the fixer (step 3) runs after the fix store (step 2)")
check(rnd[ids[17]] == 0 and rnd[ids[0]] == 0, "p-8b5fe014: unrelated work (step 18, step 1) starts at once")
# the whole split through the route: files and after reported, groups, the split log on the build and its history
os.environ["AXF_PIPELINE_REPO"] = str(GR)
(TMP / "answer.json").write_text(json.dumps(ANSWER))
os.environ["AXF_PIPELINE_SPLITTER"] = f"cat {TMP / 'answer.json'}"
e = bs("POST", "add", {"title": "Side by side", "steps": [{"title": "Alpha Board: a store"}, {"title": "Alpha Board: the fixer"},
                                                         {"title": "Beta tool: a switch"}, {"title": "Alpha Board: page"}]})["item"]
e1, e2, e3, e4 = [x["id"] for x in e["steps"]]
bs("POST", "send", {"id": e["id"], "to": "queued"})
r = pv("split-next", {"dryRun": True})
check(r["took"] == e["id"] and r["reports"] == [] and all(not x["files"] for x in item(e["id"])["steps"]), "dry run: says what the words tell, reports nothing")
r = pv("split-next", {})
it = item(e["id"])
check(r["ok"] and it["status"] == "building" and [x["files"] for x in it["steps"]] == [[f"{AB}server/store.py"], [f"{AB}server/model.py"], [f"{BT}server/model.py"], [f"{AB}web/page.tsx"]]
      and [x["filesFrom"] for x in it["steps"]] == ["splitter"] * 4 and it["steps"][1]["after"] == [e1],
      "split: actual files (filesFrom splitter) and wait-for-a-step (after) are reported with the splitting move")
check(r["groups"] == [[e1, e3, e4], [e2]] and r["note"] == "split into 2 groups: [1, 3, 4] then [2]",
      f"split: one plugin's steps on different files run side by side; the fixer waits for the store ({r['note']})")
check(it["build"]["split"]["how"] == "rules+model" and any("waits for step 1's work" in l for l in it["build"]["split"]["lines"])
      and "Split log:" in it["history"][-1]["why"], "split log: on the build (build.split) and on the history line of the building move")
check(pv("next-steps", {"id": e["id"]})["run"] == [e1, e3, e4], "runner plan: the first round runs side by side (one slot each)")
brief = next(x for x in PV.studio().running() if x["id"] == e["id"])["steps"][0]["brief"]
check("Where the splitter expects this step to work" in brief and f"{AB}server/store.py" in brief, "the brief lists the step's files")
os.environ["AXF_PIPELINE_SPLITTER"] = "off"
wg = TMP / "guess-wt"
wg.mkdir()
gitg = lambda *xs: subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", "-C", str(wg), *xs], capture_output=True, text=True, check=True).stdout.strip()  # noqa: E731
import subprocess
gitg("init", "-q"); (wg / "r.md").write_text("r\n"); gitg("add", "-A"); gitg("commit", "-qm", "start")
sg = gitg("rev-parse", "HEAD")
(wg / "alpha.py").write_text("a\n"); (wg / "r.md").write_text("r2\n")
(wg / SP.PLUGINS / "alpha-board/server").mkdir(parents=True); (wg / SP.PLUGINS / "alpha-board/server/store.py").write_text("x\n")
r = LN.finish_step(it, e1, wg, sg, siblings=[e3])
check(r["steps"][0]["status"] == "done" and r["outside"] == [] and f"{AB}server/store.py" in r["steps"][0]["files"] and "r.md" in r["steps"][0]["files"]
      and "beyond the splitter's guess" in r["steps"][0]["result"], "finish: a step working beyond the splitter's files is done, and says so (only a plan's list is a hard limit)")
pl = dict(it, steps=[dict(it["steps"][0], filesFrom="plan"), *it["steps"][1:]])
check(LN.finish_step(pl, e1, wg, sg, siblings=[e3])["steps"][0]["status"] == "failed", "finish: the same files beyond a plan's own list still fail it")
bs("POST", "pipeline/report", {"id": e["id"], "status": "failed", "note": "test over"})
del os.environ["AXF_PIPELINE_REPO"]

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
# stand-in for deploy/claude-headless.sh: records its argv, changes $STUB_TOUCH, deletes $STUB_RM, writes the session-end line
# exit: the first line of $AXF_HEADLESS_DIR/exits when there is one (one line per launch), else $STUB_EXIT; a log like the launcher's
name="$2"; printf '%s\\n' "$@" > "$AXF_HEADLESS_DIR/$name.argv"; cp "$4" "$AXF_HEADLESS_DIR/$name.brief"
q="$AXF_HEADLESS_DIR/exits"; ex="${STUB_EXIT:-0}"; if [ -s "$q" ]; then ex="$(head -1 "$q")"; sed -i 1d "$q"; fi
for f in $STUB_TOUCH; do echo changed > "$f"; done
for f in $STUB_RM; do rm -f "$f"; done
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
full = PV._slots_full({"stepSlots": {"total": 6, "used": 6, "free": 0}}, d["id"], d1)
check(full and full["ok"] and full["state"] == "slots" and full["note"].startswith(PV.SLOTS_TAKEN) and "6 of 6" in full["note"]
      and PV._slots_full({"stepSlots": {"total": 6, "used": 5, "free": 1}}, d["id"], d1) is None and PV._slots_full({}, d["id"], d1) is None,
      "step slots: with none free a step waits its turn (state slots, ok: never a failure or a stuck build); a free slot or no slots = it may start")
class _Ahead:   # a Build Studio whose builds ahead in line keep the one free slot
    def step_slots(self, bid):
        return {"free": 1, "freeFor": 0, "reserved": 1, "ahead": [{"id": "pA", "title": "First", "due": 1, "steps": ["sA"]}]}


ah = PV._slots_full({"stepSlots": {"total": 6, "used": 5, "free": 1}}, d["id"], d1, _Ahead())
check(ah and ah["ok"] and ah["state"] == "slots" and ah["note"].startswith(PV.SLOTS_AHEAD) and "'First' (1)" in ah["note"] and ah["ahead"][0]["id"] == "pA"
      and PV._slots_full({"stepSlots": {"total": 6, "used": 5, "free": 1}}, d["id"], d1, object()) is None
      and PV._slots_full({"stepSlots": {"total": 6, "used": 5, "free": 1}}, d["id"], d1, PV.studio()) is None
      and PV.SLOTS_AHEAD == BS.M.SLOTS_AHEAD,
      "step slots in line order: a free slot kept for a build ahead = the later build's step waits its turn (state slots); nothing ahead = it may start")


class _Busy:   # a Build Studio whose step_waits says the step waits on another build's running step
    def step_waits(self, bid, ids):
        return [{"step": ids[0], "title": "edit m", "waitingOn": [{"id": "pX", "title": "Other", "step": "sX", "stepTitle": "other step", "status": "running", "files": ["m.py"]}]}]


busy = PV._files_busy(_Busy(), d["id"], d1)
check(busy and busy["ok"] and busy["state"] == "files" and busy["note"].startswith(PV.FILES_TAKEN) and "'other step' of 'Other'" in busy["note"]
      and "m.py" in busy["note"] and PV._files_busy(object(), d["id"], d1) is None and PV._files_busy(PV.studio(), d["id"], d1) is None,
      "same files: a step on a file another run holds waits its turn (state files, ok: no try used); free files or no step_waits = it may start")
check(PV.FILES_TAKEN == BS.M.FILES_TAKEN,
      "Pipeline v1 knows Build Studio's same-files refusal word for word")
sl = bs("GET", "state")["control"]["stepSlots"]
check(sl["total"] == 6 and sl["used"] == 0 and sl["free"] == 6, "step slots: Build Studio's brake says six free before any step runs")
check(pv("collect", {})["note"] == "no launched step is running", "collect: nothing launched = nothing to report")
r = pv("run-step", {"id": d["id"]})
wd = TMP / "pv1/worktrees" / d["id"]
check(r["state"] == "started" and r["step"] == d1 and r["model"] == AUTO_MODEL and item(d["id"])["steps"][0]["status"] == "running", f"run-step: the plan's first step started on the splitter's pick and is reported running ({r.get('note')})")
sl = bs("GET", "state")["control"]["stepSlots"]
check(sl["used"] == 1 and sl["slots"][0]["id"] == d["id"] and sl["slots"][0]["step"] == d1, "step slots: the started step holds slot 1 of 6 (the brake says which build and step)")
check(wd.is_dir() and sh("rev-parse", "--abbrev-ref", "HEAD", cwd=wd) == f"claude/pv1-{d['id']}" and sh("rev-parse", f"refs/pv1/{d1}", cwd=wd) == r["since"], "run-step: the build's worktree off origin/main on its branch; the start commit kept as refs/pv1/<step>")
for _ in range(100):
    if (HD / "events.jsonl").exists():
        break
    time.sleep(0.1)
argv = (HD / f"{r['name']}.argv").read_text().split("\n") if (HD / f"{r['name']}.argv").exists() else []
check(argv[:2] == ["--name", r["name"]] and "--model" in argv and argv[argv.index("--model") + 1] == AUTO_ID, "the launcher got exactly the launch plan's argv (the step's model by full id)")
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
# a step that hangs with no output is caught and stopped, never waited on: it takes the jam-fix ladder like a crash
for ref_ in sh("for-each-ref", "--format=%(refname)", f"refs/pv1-jam/{d3}/", cwd=wd).split():
    sh("update-ref", "-d", ref_, cwd=wd)
os.environ.update(STUB_HOLD="1", STUB_TOUCH="", STUB_EXIT="0")
(HD / "exits").write_text("")
bs("POST", "pipeline/report", {"id": d["id"], "steps": [{"id": d3, "status": "todo", "result": ""}]})
time.sleep(2.1)  # the same run name ended moments ago: its old session-end line (whole seconds) must stay before this launch
r = pv("run-step", {"id": d["id"]})
hn, hlog = r["name"], wd / f"{r['name']}.log"
for _ in range(100):
    if hlog.exists():
        break
    time.sleep(0.05)
r = pv("collect", {"id": d["id"]})
check(not r["retried"] and r["waiting"] and r["waiting"][0]["quietS"] < JM.HANG_S, "a run that is writing is left alone")
old = time.time() - JM.HANG_S - 120
os.utime(hlog, (old, old))
bs("POST", "pipeline/pause", {"why": "hang test"})
r = pv("collect", {"id": d["id"]})
check(not r["retried"] and r["waiting"][0]["quietS"] > JM.HANG_S, "paused: a quiet run is not stopped (nothing starts while paused)")
bs("POST", "pipeline/resume", {})
stopped, real_stop = [], JM.stop_run
JM.stop_run = lambda name: (stopped.append(name), f"stopped axf-{name}")[1]
TH.ACTIVE = True
r = pv("collect", {"id": d["id"]})
TH.ACTIVE = False
check(not stopped and not r["retried"] and r["waiting"][0].get("throttled") and r["waiting"][0]["quietS"] > JM.HANG_S,
      "VPS under heavy load: a quiet run is never stopped while the throttle is on (nothing gets killed)")
JM.stop_run = lambda name: (stopped.append(name), (HD / f"go-{name}").touch(), f"stopped axf-{name}")[2]
r = pv("collect", {"id": d["id"]})
JM.stop_run = real_stop
st, rt = step_of(d["id"], 2), (r.get("retried") or [{}])[0]
check(stopped == [hn] and rt.get("next") == "t2" and rt.get("hung") == f"stopped axf-{hn}" and st["status"] == "running"
      and st["result"].startswith("try 2 of 3 on fable") and "wrote nothing for 17 min and was stopped" in st["result"],
      f"hung 17 min: the run is stopped and re-run as try 2 of 3, the step says why ({st.get('result')})")
(HD / f"go-{hn}-t2").touch()
for _ in range(100):  # this name ran earlier in the test too: wait for a second end line, not the old one
    if (HD / "events.jsonl").read_text().count(f'"name":"{hn}-t2"') >= 2:
        break
    time.sleep(0.1)
check("wrote nothing for 17 min and was stopped" in (HD / f"{hn}-t2.brief").read_text(), "try 2's brief says the last run hung and was stopped")
r = pv("collect", {"id": d["id"]})
check(r["finished"] and step_of(d["id"], 2)["status"] == "done", "after the hung try the re-run lands: the line moves on")
os.environ.update(STUB_HOLD="")
qd = TMP / "quiet"
qd.mkdir()
check(JM.quiet_s(qd, "r", now=1000.0) == 0.0 and JM.quiet_s(qd, "r", now=1000.0, start=100.0) == 900.0,
      "a run that never wrote a word counts as quiet from its launch")
fake_tmux = TMP / "fakebin"
fake_tmux.mkdir()
(fake_tmux / "tmux").write_text('#!/usr/bin/env bash\ncase "$1" in list-sessions) printf "axf-pv1-a-s1\\naxf-pv1-a-s1-120102\\naxf-pv1-a-s10\\nother\\n" ;;'
                                f' kill-session) echo "$3" >> "{TMP}/killed" ;; esac\n')
(fake_tmux / "tmux").chmod(0o755)
path0 = os.environ["PATH"]
os.environ["PATH"] = f"{fake_tmux}:{path0}"
said = JM.stop_run("pv1-a-s1")
os.environ["PATH"] = path0
check((TMP / "killed").read_text().split() == ["=axf-pv1-a-s1", "=axf-pv1-a-s1-120102"] and said.startswith("stopped axf-pv1-a-s1"),
      "stop_run kills the run's own tmux session (and its time-stamped twin), never another run's")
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
  "pr create") [ -n "$GH_PR_CREATE_ERR" ] && { echo "$GH_PR_CREATE_ERR" >&2; exit 1; }
               bf=""; prev=""; for a in "$@"; do [ "$prev" = "--body-file" ] && bf="$a"; prev="$a"; done   # like GitHub: a description over the limit is refused
               if [ -n "$bf" ] && [ "$(LC_ALL=C.UTF-8 wc -m < "$bf")" -gt "${GH_BODY_MAX:-65536}" ]; then
                 echo "pull request create failed: GraphQL: Body is too long (maximum is 65536 characters) (createPullRequest)" >&2; exit 1; fi
               echo "${GH_PR_URL:-https://github.com/o/r/pull/77}" ;;
  "pr list") echo "${GH_PR_LIST:-[]}" ;;
  "workflow run") [ "${GH_DISPATCH_EXIT:-0}" != 0 ] && echo "${GH_DISPATCH_ERR:-HTTP 422: Workflow does not have 'workflow_dispatch' trigger}" >&2; exit "${GH_DISPATCH_EXIT:-0}" ;;
  "pr view") v="GH_PR_VIEW_$3"; m="GH_PR_VIEW_MERGED_$3"
             if [ -n "${!m}" ] && [ -f "$AXF_HEADLESS_DIR/landed-$3" ]; then echo "${!m}"; elif [ -n "${!v}" ]; then echo "${!v}"
             elif [ -n "$GH_PR_VIEW_MERGED" ] && [ -f "$AXF_HEADLESS_DIR/landed" ]; then echo "$GH_PR_VIEW_MERGED"; else echo "$GH_PR_VIEW"; fi ;;
  "pr merge") m="GH_MERGE_INTO_$3"; [ -n "${!m}" ] && git --git-dir "$GH_ORIGIN" update-ref "refs/heads/${!m}" "refs/heads/$(eval echo \\$GH_MERGE_FROM_$3)"
              [ -z "${!m}" ] && [ -n "$GH_MERGE_INTO" ] && git --git-dir "$GH_ORIGIN" update-ref "refs/heads/$GH_MERGE_INTO" "refs/heads/$GH_MERGE_FROM"
              [ "${GH_MERGE_EXIT:-0}" = 0 ] && { [ -n "$GH_PR_VIEW_MERGED" ] && touch "$AXF_HEADLESS_DIR/landed"; touch "$AXF_HEADLESS_DIR/landed-$3"; }; exit "${GH_MERGE_EXIT:-0}" ;;
  "pr close") [ "${GH_CLOSE_EXIT:-0}" != 0 ] && { echo "${GH_CLOSE_ERR:-HTTP 502: Bad Gateway}" >&2; exit "$GH_CLOSE_EXIT"; }; exit 0 ;;
  "run list") echo "${GH_RUNS:-[]}" ;;
  "run view") case "$*" in *--log-failed*) printf 'console\tbuild\tsome noise\nconsole\tbuild\tError: check-theme.mjs: 1 finding\n' ;;
              *) echo '{"jobs":[{"name":"console","conclusion":"failure"},{"name":"kernel","conclusion":"success"}]}' ;; esac ;;
  "api "*) [ -n "$GH_API_ERR" ] && { echo "$GH_API_ERR" >&2; exit 1; }   # the sandbox gate's status on a commit: that commit's own, else every commit's
           sha="$(echo "$2" | sed -n 's#.*commits/\\([0-9a-f]*\\)/statuses#\\1#p')"; v="GH_STATUSES_$sha"
           if [ -n "${!v}" ]; then echo "${!v}"; else echo "${GH_STATUSES:-[]}"; fi ;;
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

# 6e2. the test guard: a fix that waters down or deletes a test to go green is caught and refused, never pushed
FX = sys.modules["axf_console_plugins.pipeline_v1_test.fixer"]
G = TMP / "guard"
gsh = lambda *xs: sh(*xs, cwd=G)  # noqa: E731
G.mkdir()
gsh("init", "-q")
(G / ".github/workflows").mkdir(parents=True)
(G / "framework/spec").mkdir(parents=True)
(G / "app.py").write_text("def f():\n    return 1\n")
(G / "test_app.py").write_text("def test_f():\n    assert f() == 1\n    assert f() > 0\n\ndef test_g():\n    assert f() != 2\n")
(G / "ui.test.ts").write_text("it('works', () => {\n  expect(f()).toBe(1);\n});\n")
(G / "framework/spec/conform-baseline.json").write_text(json.dumps({"total": 10, "files": {"a.tsx": 4, "b.tsx": 6}}))
(G / ".github/workflows/ci.yml").write_text("jobs:\n  t:\n    steps:\n      - run: python3 test_app.py\n")
gsh("add", "-A"); gsh("commit", "-qm", "base")
g0 = gsh("rev-parse", "HEAD")
BASE = {p: (G / p).read_text() for p in ("app.py", "test_app.py", "ui.test.ts", "framework/spec/conform-baseline.json", ".github/workflows/ci.yml")}


def guard(edits: dict, commit: bool = False, rm: tuple = (), mv: tuple = ()) -> list[str]:
    """weakened() for one change on top of the base (then the scratch repo goes back to the base)."""
    gsh("reset", "-q", "--hard", g0); gsh("clean", "-qfd")
    for p, t in edits.items():
        (G / p).write_text(t)
    for p in rm:
        (G / p).unlink()
    if mv:
        gsh("mv", *mv)
    if commit:
        gsh("add", "-A"); gsh("commit", "-qm", "fix")
    return FX.weakened(G, g0)


check(guard({"app.py": "def f():\n    return 1  # fixed\n"}) == [], "test guard: a fix to the code alone passes")
check(guard({"test_app.py": BASE["test_app.py"].replace("f() > 0", "f() >= 1")}) == [], "test guard: a rewritten assertion (same count) passes")
check(guard({"test_app.py": BASE["test_app.py"] + "\ndef test_h():\n    assert f() == 1\n"}) == [], "test guard: adding tests passes")
check(guard({"framework/spec/conform-baseline.json": json.dumps({"total": 9, "files": {"a.tsx": 3, "b.tsx": 6}})}) == [], "test guard: a baseline that only goes down passes")
w = guard({}, rm=("test_app.py",))
check(w == ["test_app.py: deleted"], f"test guard: a deleted test file is caught ({w})")
w = guard({}, rm=("test_app.py",), commit=True)
check(w == ["test_app.py: deleted"], f"test guard: caught when the fix committed the deletion too ({w})")
w = guard({"test_app.py": BASE["test_app.py"].replace("    assert f() > 0\n", "")})
check(len(w) == 1 and "removes 1 assertion" in w[0], f"test guard: a removed assertion is caught ({w})")
w = guard({"test_app.py": "def test_f():\n    assert f() == 1\n    assert f() > 0\n"})
check(any("removes 1 test" in x for x in w) and any("removes 1 assertion" in x for x in w), f"test guard: a removed test function is caught ({w})")
w = guard({"test_app.py": "import pytest\n\n@pytest.mark.skip\n" + BASE["test_app.py"]})
check(len(w) == 1 and "skip" in w[0], f"test guard: a skip marker is caught ({w})")
w = guard({"ui.test.ts": BASE["ui.test.ts"].replace("it(", "it.skip(")})
check(any("skip" in x for x in w), f"test guard: it.skip is caught ({w})")
w = guard({"test_app.py": BASE["test_app.py"].replace("assert f() != 2", "assert True")})
check(any("always-true" in x for x in w), f"test guard: an assertion made always true is caught ({w})")
w = guard({"framework/spec/conform-baseline.json": json.dumps({"total": 11, "files": {"a.tsx": 5, "b.tsx": 6}})})
check(len(w) == 1 and "baseline raised" in w[0] and "/total 10 -> 11" in w[0], f"test guard: a raised ratchet baseline is caught ({w})")
w = guard({}, rm=("framework/spec/conform-baseline.json",))
check(w == ["framework/spec/conform-baseline.json: deleted"], f"test guard: a deleted baseline is caught ({w})")
w = guard({".github/workflows/ci.yml": BASE[".github/workflows/ci.yml"].replace("      - run:", "      - continue-on-error: true\n        run:")})
check(len(w) == 1 and "ignore a failure" in w[0], f"test guard: CI told to ignore a failure is caught ({w})")
w = guard({".github/workflows/ci.yml": BASE[".github/workflows/ci.yml"].replace("test_app.py", "test_app.py || true")})
check(len(w) == 1 and "ignore a failure" in w[0], f"test guard: '|| true' on a CI step is caught ({w})")
w = guard({}, mv=("test_app.py", "app_cases.py"))
check(len(w) == 1 and "moved out of the tests" in w[0], f"test guard: a test moved where nothing runs it is caught ({w})")
try:
    FX.weakened(G, "not a sha")
    check(False, "test guard: since must be a commit sha")
except ValueError:
    check(True, "test guard: since must be a commit sha")

# the guard in the pipeline: the fix run deletes the build's test -> collect-fix refuses it, nothing pushed, the next brief says why
wd = bs("POST", "add", {"title": "Water me down", "steps": ["edit m and its test"]})["item"]
bs("POST", "step-edit", {"id": wd["id"], "step": wd["steps"][0]["id"], "patch": {"files": ["m.py", "test_m.py"]}})
bs("POST", "send", {"id": wd["id"], "to": "queued"})
pv("split-next", {})
os.environ.update(STUB_TOUCH="m.py test_m.py", STUB_EXIT="0", STUB_RM="", GH_PR_URL="https://github.com/o/r/pull/86")
pv("run-step", {"id": wd["id"]})
wait_end(f"pv1-{wd['id']}-{wd['steps'][0]['id']}")
pv("collect", {"id": wd["id"]})
pv("open-pr", {"id": wd["id"]})
wdh = sh("rev-parse", "HEAD", cwd=TMP / "pv1/worktrees" / wd["id"])
os.environ["GH_RUNS"] = json.dumps([{"databaseId": 86, "status": "completed", "conclusion": "failure", "url": "https://github.com/o/r/actions/runs/86", "headSha": wdh}])
pv("check-ci", {"id": wd["id"]})
check(item(wd["id"])["status"] == "fix-pr", "test guard drill: the build's PR went red -> fix-pr")
os.environ.update(STUB_TOUCH="m.py", STUB_RM="test_m.py", GH_PR_URL="https://github.com/o/r/pull/87")
r = pv("fix-pr", {"id": wd["id"]})
wait_end(r["name"])
check(r["state"] == "started" and "refuses a fix that deletes or skips a test" in (HD / f"{r['name']}.brief").read_text(), "test guard drill: fix 1 starts; its brief says a weakened fix is refused")
n_gh = (HD / "gh.log").read_text().count("pr create")
r = pv("collect-fix", {"id": wd["id"]})
it = item(wd["id"])
wbr = f"claude/pv1-{wd['id']}-fix1"
check(r["state"] == "abandoned" and r.get("weakened") == ["test_m.py: deleted"] and "refused" in r["note"]
      and it["status"] == "fix-pr" and it["build"]["fixPrs"][-1]["state"] == "refused" and it["build"]["fixPrs"][-1]["number"] is None,
      f"test guard drill: the fix that deletes the test is caught and refused (fixPr refused, counts toward the cap, status stays fix-pr) ({r.get('note')})")
check((HD / "gh.log").read_text().count("pr create") == n_gh and not sh("--git-dir", str(TMP / "origin.git"), "branch", "--list", wbr)
      and not (TMP / "pv1/worktrees" / f"{wd['id']}-fix1" / "test_m.py").exists() and (TMP / "pv1/worktrees" / f"{wd['id']}-fix1").is_dir(),
      "test guard drill: nothing was pushed and no PR opened; the refused worktree is kept for a look")
check("weakens the checks" in it["build"]["pipeline"]["note"] and "test_m.py: deleted" in it["build"]["pipeline"]["note"], "test guard drill: Build Studio's note says what was refused and why")
os.environ.update(STUB_RM="")
r = pv("fix-pr", {"id": wd["id"], "dryRun": True})
check(r["attempt"] == 2 and "was refused because it weakened the checks" in r["brief"], "test guard drill: the next attempt's brief says the last one was refused and why")
bs("POST", "pipeline/report", {"id": wd["id"], "status": "failed", "note": "test guard drill over"})
check("fix 1 refused" in PV.cap_note(it, 3), "fix cap note: a refused attempt is named as refused")

# 6g. land: a built build's PR is merged into main at the head whose CI went green, landing -> landed, cleaned up
def gate_says(state: str = "", words: str = "", sha: str = "", by: str = "github-actions[bot]") -> None:
    """What the stub gh answers for the sandbox gate's commit status, on one commit or (no sha) on every commit; no
    state = no status at all. A stand-in: nothing real is written and nothing here is an answer of Brett's."""
    os.environ[f"GH_STATUSES_{sha}" if sha else "GH_STATUSES"] = json.dumps(
        [{"context": "Sandbox approval (Brett)", "state": state, "description": words, "creator": {"login": by}}] if state else [])


APPROVED = "Brett approved this exact commit in the sandbox"


def to_built(title: str, pr: int, emergency: bool = False) -> tuple[str, str, str]:
    """A fresh one-step build taken all the way to built through the pieces (stub launcher, stub gh)."""
    x = bs("POST", "add", {"title": title, "steps": ["edit m"]})["item"]
    bs("POST", "step-edit", {"id": x["id"], "step": x["steps"][0]["id"], "patch": {"files": ["m.py"]}})
    bs("POST", "send", {"id": x["id"], "to": "queued", **({"emergency": True} if emergency else {})})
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
# The sandbox gate (Dec 27 2026): nothing merges before Brett approved that exact commit. The flows below that end
# landed are about the merge itself, so for them the stub GitHub answers "approved" on every commit and the gate leaves
# the merge to the pipeline (GATE_MERGE=off). The waits are in 6g2.
gate_says("success", APPROVED)
os.environ.update(GATE_MERGE="off", AXF_PIPELINE_GATE="on")
lid, lhead, lbr = to_built("Land me", 90)
check(item(lid)["status"] == "built", "land: a build goes split -> steps -> PR -> green -> built through the pieces")
ex = (SCR / ".git/info/exclude").read_text()
check(all(x in ex for x in LN.OWN_FILES) and "pv1-" not in sh("status", "--porcelain", cwd=TMP / "pv1/worktrees" / lid),
      "the launcher's own files are kept out of git (info/exclude): never a touched file, never in the PR")
check(pv("land", {"id": lid, "dryRun": True})["state"] == "plan" and item(lid)["status"] == "built", "land: dry run says what it would do, moves nothing")
os.environ["GH_PR_VIEW"] = json.dumps({"state": "OPEN", "baseRefName": "main", "headRefName": lbr, "headRefOid": "f" * 40})
r = pv("land", {"id": lid})
check(r["state"] == "approval" and item(lid)["status"] == "built" and "merges once CI is green on that commit" in r["note"] and "pr merge 90" not in (HD / "gh.log").read_text(),
      f"land: a PR whose head moved since CI went green is not merged: the approved commit waits for its own green CI ({r.get('note')})")
os.environ.update(GH_PR_VIEW=json.dumps({"state": "OPEN", "baseRefName": "main", "headRefName": lbr, "headRefOid": lhead}),
                  GH_PR_VIEW_MERGED=json.dumps({"state": "MERGED", "baseRefName": "main", "headRefName": lbr, "headRefOid": lhead, "mergeCommit": {"oid": "c" * 40}}),
                  GH_MERGE_EXIT="1")
r = pv("land", {"id": lid})
check(r["state"] == "failed" and item(lid)["status"] == "built", f"land: a merge gh refuses for anything but a conflict (a check) leaves it built, holding the line ({r.get('note')})")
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

# 6g2. the sandbox gate is the only door to main (Dec 27 2026, Brett: "everything has to get approved through the
# sandbox. Everything."): green CI alone merges nothing. Every status is the stub gh's; nothing is his answer.
def merges(n: int) -> list[str]:
    return [ln for ln in (HD / "gh.log").read_text().splitlines() if ln.startswith(f"pr merge {n} ")]


def view(n: int, br: str, h: str) -> None:
    os.environ[f"GH_PR_VIEW_{n}"] = json.dumps({"state": "OPEN", "baseRefName": "main", "headRefName": br, "headRefOid": h})
    os.environ[f"GH_PR_VIEW_MERGED_{n}"] = json.dumps({"state": "MERGED", "baseRefName": "main", "headRefName": br, "headRefOid": h, "mergeCommit": {"oid": "a" * 40}})


gate_says()   # no status anywhere
gid, ghead, gbr = to_built("Gate me", 193)
view(193, gbr, ghead)
r = pv("land", {"id": gid})
check(r["ok"] and r["state"] == "approval" and r["gate"] == "queued" and item(gid)["status"] == "built" and not merges(193),
      f"gate: green CI with no answer does not merge: the build waits its turn at the gate, still built ({r.get('note')})")
os.environ["AXF_PIPELINE_GATE"] = "off"
r = pv("land", {"id": gid})
check(r["state"] == "approval" and r["gate"] == "off" and "not switched on" in r["note"] and not merges(193),
      "gate: on a host where the gate is not switched on there is still no way round: nothing merges, and it says the gate has to be switched on")
os.environ["AXF_PIPELINE_GATE"] = "on"
gate_says("success", APPROVED, by="amberx-server-token")
r = pv("land", {"id": gid})
check(r["state"] == "approval" and r["gate"] == "queued" and not merges(193), "gate: a status of the gate's name that GitHub Actions did not write is not his answer")
gate_says()
os.environ["GH_API_ERR"] = "HTTP 502: Bad Gateway"
r = pv("land", {"id": gid})
check(r["ok"] and r["state"] == "approval" and r["gate"] == "unread" and r.get("github") and "could not be read" in r["note"] and item(gid)["status"] == "built" and not merges(193),
      f"gate: the gate cannot be read: nothing merges; it waits and says so ({r.get('note')})")
os.environ["GH_API_ERR"] = ""
gate_says("pending", "Waiting for Brett in the sandbox (parked, no time cap)", sha=ghead)
r = pv("land", {"id": gid})
check(r["state"] == "approval" and r["gate"] == "pending" and ghead[:8] in r["note"] and item(gid)["status"] == "built" and not merges(193),
      "gate: shown in the sandbox: it waits for Brett's answer (parked, not failed), nothing merged")
gate_says("success", APPROVED, sha=ghead)
view(193, gbr, "9" * 40)   # a new commit on the branch after his approval
r = pv("land", {"id": gid})
check(r["state"] == "approval" and r["gate"] == "queued" and not merges(193), "gate: a new commit after an approval asks again: the new head has no answer, nothing merges")
view(193, gbr, ghead)
os.environ["GATE_MERGE"] = "on"
r = pv("land", {"id": gid})
check(r["state"] == "approval" and r["gate"] == "approved" and item(gid)["status"] == "built" and not merges(193),
      "gate: approved, and the gate does the merging (the default): the pipeline merges nothing itself")
os.environ["GATE_MERGE"] = "off"
r = pv("land", {"id": gid})
check(r["state"] == "landed" and item(gid)["status"] == "landed" and merges(193) == [f"pr merge 193 --merge --match-head-commit {ghead}"],
      f"gate: approve merges that commit only: gh pr merge --match-head-commit <the commit he approved> ({r.get('note')})")
gate_says()
eid, ehead, ebr = to_built("Emergency", 194, emergency=True)
view(194, ebr, ehead)
r = pv("land", {"id": eid})
check(item(eid)["emergency"] and r["state"] == "approval" and r["gate"] == "queued" and item(eid)["status"] == "built" and not merges(194),
      "gate: an emergency build is asked like any other: green CI, no answer, nothing merged")
gate_says("failure", "Brett denied it in the sandbox: not like this", sha=ehead)
r = pv("land", {"id": eid})
check(not r["ok"] and r["state"] == "failed" and r["gate"] == "denied" and "not like this" in r["note"] and item(eid)["status"] == "built" and not merges(194),
      f"gate: deny: the build does not land, with his note ({r.get('note')})")
os.environ[f"GH_STATUSES_{ehead}"] = ""
(HD / "landed-194").write_text("")   # the gate merged it (the stub GitHub says the PR is merged)
gate_says("success", APPROVED, sha=ehead)
os.environ["GATE_MERGE"] = "on"
r = pv("land", {"id": eid})
check(r["state"] == "landed" and item(eid)["status"] == "landed" and not merges(194) and item(eid)["build"]["merged"]["sha"] == "a" * 40,
      f"gate: a PR the gate merged is found merged and reported landed; the pipeline itself merged nothing ({r.get('note')})")
cid, chead, cbr = to_built("Conflicts at the gate", 195)
view(195, cbr, chead)
gate_says("error", "It could not be put in the sandbox: main cannot be pulled into the branch (a conflict)", sha=chead)
r = pv("land", {"id": cid})
check(r["ok"] and r["state"] == "conflict" and r["gate"] == "failed" and item(cid)["status"] == "fix-pr" and (item(cid)["build"].get("ci") or {}).get("state") == FX.CONFLICT
      and "asked again" in r["note"] and not merges(195),
      f"gate: the gate cannot pull main into the branch: nothing merges, and it goes to a fix run that merges main in (its new commit is asked again), never stuck ({r.get('note')})")
bs("POST", "pipeline/report", {"id": cid, "status": "failed", "note": "gate conflict drill over"})
os.environ["GATE_MERGE"] = "off"
for k in [k for k in os.environ if k.startswith("GH_STATUSES_") or k in ("GH_PR_VIEW_193", "GH_PR_VIEW_MERGED_193", "GH_PR_VIEW_194", "GH_PR_VIEW_MERGED_194", "GH_PR_VIEW_195", "GH_PR_VIEW_MERGED_195")]:
    del os.environ[k]
gate_says("success", APPROVED)   # the flows below are about the merge itself again
new_dir = HERE.parents[2] / "devconsole" / "plugins" / "pipeline" / "host"
cut = lambda t, a, b: t[t.index(a):t.index(b, t.index(a))]  # noqa: E731
A, B = "    # the sandbox gate (deploy/sandbox-gate.mjs): nothing merges", '    if b["status"] == "built":'
G1, G2 = 'GATE_CONTEXT = "Sandbox approval (Brett)"', "\ndef _mine("
src_v1 = (HERE / "server/__init__.py").read_text()
if new_dir.is_dir():   # read only
    check(cut(src_v1, A, B) == cut((new_dir / "__init__.py").read_text(), A, B) and cut((HERE / "server/prci.py").read_text(), G1, G2) == cut((new_dir / "prci.py").read_text(), G1, G2),
          "gate: both copies answer the same: the new console's pipeline reads the gate and waits with the very same code")
check("--admin" not in cut(src_v1, A, B) and "AXF_PIPELINE_GATE" not in cut(src_v1, A, B) and src_v1.count("prci.land(") == 1 and src_v1.index("prci.gate(") < src_v1.index("prci.land("),
      "gate: the one place that merges into main comes after the gate is read, and no switch turns the wait off")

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

DR_STOP = (sys.modules.get("axf_console_plugins.pipeline_v1_test.driver") or importlib.import_module("axf_console_plugins.pipeline_v1_test.driver")).drive
# 6h2. recall a running build: stop clears its runs, PRs, branches, worktrees and briefs, then reports it back
sid, shead, sbr = to_built("Stop me", 95)
swt, sfx = TMP / "pv1/worktrees" / sid, TMP / "pv1/worktrees" / f"{sid}-fix1"
sh("push", "-q", "origin", f"{sbr}:refs/heads/{sbr}-fix1", cwd=swt)
sh("worktree", "add", "-q", "-b", f"{sbr}-fix1", str(sfx), "HEAD", cwd=swt)
(TMP / "pv1/briefs" / f"{sid}-fix1.md").write_text("fix brief")
stmux = TMP / "stopbin"
stmux.mkdir()
s1n = f"pv1-{sid}-{item(sid)['steps'][0]['id']}"[:LN.NAME_MAX]
(stmux / "tmux").write_text(f'#!/usr/bin/env bash\ncase "$1" in list-sessions) [ -f "{TMP}/stop-killed" ] || printf "axf-{s1n}\\naxf-pv1-{sid}-fix1-120102\\naxf-pv1-other-s1\\nother\\n" ;;'
                            f' kill-session) echo "$3" >> "{TMP}/stop-killed" ;; esac\n')
(stmux / "tmux").chmod(0o755)
check(pv("stop", {"id": sid})["state"] == "refused" and item(sid)["status"] == "built", "stop: a build nobody recalled is refused")
r = bs("POST", "recall", {"id": sid, "why": "drill"})
check(r["item"]["status"] == "built" and r["item"]["stop"]["to"] == "planned" and r["item"]["build"]["pipeline"]["state"] == "stopping",
      "recall on a running build: it keeps its status, gets stop, and the adapter answers stopping")
r = pv("stop", {"id": sid, "dryRun": True})
check(r["state"] == "plan" and r["prs"] == [95] and s1n in r["runs"] and f"pv1-{sid}-fix1" in r["runs"] and swt.is_dir(), "stop dry run: names its runs and PRs, touches nothing")
other = f"claude/pv1-{sid}x"
os.environ.update(PATH=f"{stmux}:{path0}", GH_CLOSE_EXIT="1", GH_PR_LIST=json.dumps([
    {"number": 95, "url": "u95", "headRefName": sbr}, {"number": 96, "url": "u96", "headRefName": f"{sbr}-fix1"}, {"number": 97, "url": "u97", "headRefName": other}]))
r = pv("stop", {"id": sid})
check(r["state"] == "failed" and r.get("github") == "net" and item(sid)["status"] == "built" and item(sid).get("stop") and swt.is_dir()
      and sh("ls-remote", "--heads", str(TMP / "origin.git"), sbr, cwd=SCR), f"stop: GitHub trouble closing a PR reports nothing and leaves the rest for the next pass ({r.get('note')})")
os.environ["GH_CLOSE_EXIT"] = "0"
(TMP / "stop-killed").unlink(missing_ok=True)
r = pv("stop", {"id": sid})
it = item(sid)
log = (HD / "gh.log").read_text()
killed = (TMP / "stop-killed").read_text().split() if (TMP / "stop-killed").exists() else []
check(r["state"] == "stopped" and it["status"] == "planned" and not it.get("stop") and it["steps"][0]["status"] == "todo" and not it.get("pr")
      and it["build"]["stopped"]["pr"] == 95 and it["build"]["stopped"]["closed"] == ["PR #95", "PR #96"], f"stop: back to planned, steps to do, PR gone from the build ({r.get('note')})")
check("pr close 95 --comment" in log and "pr close 96 --comment" in log and "pr close 97" not in log and "Recalled in Build Studio" in log and not re.search(r"pr merge 95|--admin|--force", log),
      "stop: closes the build's PR and its fix PR with a comment (never merges), never another build's PR")
check(killed == [f"=axf-{s1n}", f"=axf-pv1-{sid}-fix1-120102"], f"stop: stops exactly its own runs' sessions ({killed})")
check(not swt.exists() and not sfx.exists() and not sh("ls-remote", "--heads", str(TMP / "origin.git"), f"{sbr}*", cwd=SCR)
      and not sh("branch", "--list", f"{sbr}*", cwd=SCR) and not list((TMP / "pv1/briefs").glob(f"{sid}-*.md")) and LN.leftovers(sid) == [],
      f"stop: nothing left behind: worktrees, local and remote branches and briefs are gone ({r.get('removed')})")
check(pv("stop", {"id": sid})["state"] == "none", "stop: once stopped it is not in the pipeline any more")
# the driver stops a recalled build on its own, even while paused
did, _dh, dbr = to_built("Stop me by driver", 98)
os.environ["GH_PR_LIST"] = json.dumps([{"number": 98, "url": "u98", "headRefName": dbr}])
bs("POST", "recall", {"id": did, "to": "pending"})
bs("POST", "pipeline/pause", {"why": "stop drill"})
o = DR_STOP(PV)
check(item(did)["status"] == "pending" and not (TMP / "pv1/worktrees" / did).exists() and any("stopped and cleared" in d for d in o["did"]),
      f"driver: a recalled running build is stopped and cleared on the next pass, even while paused ({o['did']})")
bs("POST", "pipeline/resume", {})
os.environ.update(PATH=path0, GH_PR_LIST="[]")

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
gate_says()   # the fix is a new commit on the build's branch: nobody has approved it
o = DR.drive(PV)
it = item(x["id"])
check(it["build"]["fixPrs"][-1]["state"] == "merged" and it["status"] == "built" and "pr merge 92 --merge" in (HD / "gh.log").read_text() and not merges(91)
      and [p_["id"] for p_ in o["parked"]] == [x["id"]] and o["parked"][0]["gate"] == "queued" and not o["stuck"] and "1 waiting for Brett in the sandbox" in o["note"],
      f"driver, a fix PR: it merges into the build's branch only (never main); the build's new head is asked at the gate: built, parked, not stuck, not merged ({o['did']}, {o['parked']})")
gate_says("success", APPROVED, sha=fh)
o = DR.drive(PV)
it = item(x["id"])
del os.environ[f"GH_STATUSES_{fh}"]
gate_says("success", APPROVED)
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
os.environ["GH_PR_VIEW_93"] = json.dumps({"state": "CLOSED", "baseRefName": "main", "headRefName": f"claude/pv1-{q3['id']}", "headRefOid": h3})   # approved, but its PR was closed
o = DR.drive(PV)
check(item(q3["id"])["status"] == "built" and o["stuck"] and o["stuck"][0]["id"] == q3["id"] and o["stuck"][0]["reason"] == "land" and o["stuck"][0]["doing"]
      and "is closed: nothing to land" in o["stuck"][0]["why"], f"driver: a PR that can't land holds the line and is reported stuck with why, never skipped ({o['stuck']})")
o = DR.drive(PV)
check(o["stuck"] and o["stuck"][0]["reason"] == "land" and "holding the line" in o["note"], "driver: a stuck build stays stuck pass after pass (one alert key per build and reason), nothing else is taken")
PV.driver_seen({**o, "fixing": [{"id": "p-x", "title": "X", "why": "w", "doing": "try 2 of 3 is running"}], "host": "test"})
st = bs("GET", "pipeline/status")["pipeline"]
check(st["state"] == "stuck" and "holding the line" in st["note"] and "Fixing itself: X: try 2 of 3 is running" in st["note"],
      f"Build Studio's pipeline status shows the driver's pass, what is stuck and what is fixing itself ({st['note'][:120]})")
TH.check = lambda: {"on": True, "perCpu": 3.4, "memAvailPct": 40.0, "runs": 2, "slowed": 2, "restored": 0, "nice": 10,
                    "note": "VPS under heavy load (load 3.4 per CPU): all 2 pipeline runs slowed evenly (nice 10); nothing is stopped or killed"}
o = DR.drive(PV)
check(o["throttle"]["on"] and "throttled: 2 runs slowed evenly" in o["note"] and "nothing killed" in o["note"] and "holding the line" in o["note"]
      and any("slowed evenly" in x for x in o["did"]), f"driver: under heavy load the pass says every run is slowed evenly, nothing killed ({o['note']})")
PV.driver_seen(o)
st = bs("GET", "pipeline/status")["pipeline"]
check("Throttled: VPS under heavy load" in st["note"] and st["driver"]["throttle"]["on"], f"Build Studio's pipeline status shows the throttle ({st['note'][-160:]})")
TH.check = lambda: (_ for _ in ()).throw(OSError("no /proc"))
o = DR.drive(PV)
check(not o["throttle"]["on"] and "load not read" in o["throttle"]["note"] and o["stuck"], "driver: a throttle that can't read the host never breaks the pass")
TH.check = lambda: {"on": False, "runs": 0, "note": "load normal (test)"}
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
check({"pipeline-v1:stuck:", "pipeline-v1:failed:", "pipeline-v1:landed:", "pipeline-v1:unreachable", "pipeline-v1:signin:", "pipeline-v1:limit:", "pipeline-v1:test:"} =={t["match"]["keyPrefix"] for t in nt}, "notify.json names every alert the driver raises (the Notifications panel controls them)")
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
if grep -qx "$acct" "$AXF_HEADLESS_DIR/limited" 2>/dev/null; then ex=1
  printf '# login %s · own copy (saved)\nYou'"'"'ve hit your weekly limit · resets 2099-01-05T09:00:00Z\n' "$acct" > "$6"
elif grep -qx "$acct" "$AXF_HEADLESS_DIR/dead" 2>/dev/null; then ex=1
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
check(JM.account_for(opus) == {"go": True, "account": "w1", "needs": [], "out": {}, "why": JM.account_for(opus)["why"]}, "account_for: a run goes to the router's pick (the worker)")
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
# 6l-2. an account out or at its weekly limit: switch accounts or wait, never spin (Dec 17 2026). The same router and
#     stand-in launcher; an account listed in `limited` ends its run the way Claude Code does at a weekly limit.
LIM_RESET = "2099-01-05T09:00:00.000Z"
pv("give-up", {"id": behind["id"], "why": "the weekly limit drill starts"})
wl = bs("POST", "add", {"title": "Weekly limit", "steps": ["first", "second"]})["item"]
w1s, w2s = [x["id"] for x in wl["steps"]]
for x in (w1s, w2s):
    bs("POST", "step-edit", {"id": wl["id"], "step": x, "patch": {"files": ["q.py"]}})
bs("POST", "send", {"id": wl["id"], "to": "queued"})
os.environ["STUB_TOUCH"] = "q.py"
m1, m2 = f"pv1-{wl['id']}-{w1s}", f"pv1-{wl['id']}-{w2s}"
ww = TMP / "pv1/worktrees" / wl["id"]
wl_refs = lambda: sh("for-each-ref", "--format=%(refname)", f"refs/pv1-jam/{w1s}/", f"refs/pv1-jam/{w2s}/", cwd=ww)  # noqa: E731
(HD / "limited").write_text("w1\n")
(HD / "wk.log").write_text("You've hit your weekly limit · resets 2099-01-05T09:00:00Z\n")
check(node("hit", "--log", str(HD / "wk.log"), "--exit", "1") == "usage", "the router reads a weekly limit as a usage limit")
o = DR.drive(PV)
wait_ends(m1, 1)
check(runs2(m1) == ["w1"] and item(wl["id"])["steps"][0]["status"] == "running", f"the step started on the worker account ({o['did']})")
o = DR.drive(PV)
wait_ends(m1, 2)
st = step_of(wl["id"], 0)
check(limits().get("w1", {}).get("kind") == "usage" and limits()["w1"]["until"] == LIM_RESET and "weekly" in limits()["w1"]["reason"],
      f"a run that ended on its weekly limit: that account is benched until its real reset ({limits().get('w1')})")
check(runs2(m1) == ["w1", "console"] and st["status"] == "running" and not wl_refs()
      and st["result"] == f"try 1 of 3: running again on console: w1 is out until {LIM_RESET} (hit its weekly limit) (no try was used)",
      f"switch accounts: the step runs again on the next account free for its model, still on try 1 of 3 ({st['result']})")
check(o["signin"] and o["signin"][0]["account"] == "w1" and o["signin"][0]["state"] == "moved" and o["signin"][0].get("kind") == "usage"
      and "limit" in o["signin"][0]["doing"] and not o["stuck"] and not o["fixing"] and not o["events"],
      f"the driver lists the account at its limit as moved, kind usage; nothing stuck, fixing or failed ({o['signin']})")
check(JM.waits_on(st["result"], 0) == {"account": "w1", "state": "moved", "kind": "usage"}, "a running step's result says which account it left at its limit")
# both accounts at their limit: the build waits, and pass after pass nothing is relaunched (no spin)
(HD / "limited").write_text("w1\nconsole\n")
o = DR.drive(PV)
wait_ends(m2, 1)
check(step_of(wl["id"], 0)["status"] == "done" and runs2(m2) == ["console"], "the moved run finished the step; the next step starts on the account the routing gives")
o = DR.drive(PV)
it = item(wl["id"])
st = it["steps"][1]
check(it["status"] == "building" and st["status"] == "running" and st["result"].startswith(f"waiting for an account: console is out until {LIM_RESET} (hit its weekly limit) and w1 is out until")
      and "No try was used" in st["result"] and "limit resets" in st["result"],
      f"no account left: the build waits for a reset, saying which accounts and until when ({st['result'][:160]})")
check({(x["account"], x["state"], x.get("kind")) for x in o["signin"]} == {("console", "wait", "usage"), ("w1", "wait", "usage")}
      and o["note"] == "waiting for an account (console is out on its usage limit, w1 is out on its usage limit)" and not o["stuck"] and not o["events"],
      f"the driver's pass says it waits for an account at its limit ({o['note']})")
at_w, o_wait = st["updatedAt"], o
for _ in range(3):
    o = DR.drive(PV)
check(runs2(m2) == ["console"] and not wl_refs() and item(wl["id"])["steps"][1]["updatedAt"] == at_w and item(wl["id"])["steps"][1]["status"] == "running"
      and limits()["console"]["until"] == LIM_RESET, "never spin: pass after pass nothing is launched, no try is burned, the reset is never pushed out")
# the router lost the mark (or read a reset already past) while the account is still at its limit: no relaunch on it yet
ws = json.loads((WK / "worker-state.json").read_text())
ws["limits"] = {k: v for k, v in ws["limits"].items() if k != "console"}
(WK / "worker-state.json").write_text(json.dumps(ws))
mark_s, JM.USAGE_MARK_S = JM.USAGE_MARK_S, 0  # past the time a limit is marked from its run
o = DR.drive(PV)
check(runs2(m2) == ["console"] and "not started again yet" in item(wl["id"])["steps"][1]["result"] and "console" not in limits(),
      f"the routing gives back the account that just hit its limit: it is not started again within the back-off ({item(wl['id'])['steps'][1]['result'][:200]})")
# Brett is told once per account, as a warning: nothing needs a sign-in
n_raised = len(RAISED)
DRV.tell(o_wait, T[0] + 1500, back=lambda a, t: False)
new = RAISED[n_raised:]
check(sorted(r["key"] for r in new) == ["pipeline-v1:limit:console", "pipeline-v1:limit:w1"] and all(r["severity"] == "warning" for r in new)
      and all("usage limit" in r["title"] and "comes back by itself" in r["body"] for r in new),
      f"one warning per account at its limit, no sign-in alert ({[r['title'] for r in new]})")
DRV.tell(DR.drive(PV), T[0] + 1620, back=lambda a, t: False)
check(len(RAISED) == n_raised + 2, "later passes tell Brett nothing new")
# the limit resets: the step runs again by itself on try 1, and finishes
(HD / "limited").write_text("")
ws = json.loads((WK / "worker-state.json").read_text())
ws["limits"] = {}
(WK / "worker-state.json").write_text(json.dumps(ws))
back_s, JM.USAGE_BACKOFF_S = JM.USAGE_BACKOFF_S, 0
o = DR.drive(PV)
JM.USAGE_MARK_S, JM.USAGE_BACKOFF_S = mark_s, back_s
wait_ends(m2, 2)
st = step_of(wl["id"], 1)
check(runs2(m2) == ["console", "w1"] and st["status"] == "running" and st["result"] == "try 1 of 3: running again on w1: console hit its usage limit (no try was used)" and not wl_refs(),
      f"when the limits reset the step runs again by itself on the account the routing gives, still on try 1 of 3 ({st['result']})")
o = DR.drive(PV)
it = item(wl["id"])
check(it["steps"][1]["status"] == "done" and it["steps"][1]["result"].startswith("try 1 of 3: ") and it["status"] != "failed" and not wl_refs(),
      f"the step finishes on its first try: the weekly limit cost no try and failed nothing ({it['steps'][1]['result']})")
pv("give-up", {"id": wl["id"], "why": "the weekly limit drill is over"})
check(JM.too_soon("w1", "w1", {"at": "2099-01-01T00:00:00Z"}, "usage") and not JM.too_soon("w1", "w2", {"at": "2099-01-01T00:00:00Z"}, "usage")
      and not JM.too_soon("w1", "w1", {"at": "2099-01-01T00:00:00Z"}, "auth") and not JM.too_soon("w1", "w1", {"at": "2000-01-01T00:00:00Z"}, "usage"),
      "too_soon: only the account that just hit its usage limit, only within the back-off")
(HD / "crash.log").write_text("Traceback: boom\n")
check(JM.dead_login(HD, "wk", {"exit": 1, "account": "w1"}) == "" and JM.account_out(HD, "wk", {"exit": 1, "account": "w1"}) == {"account": "w1", "kind": "usage"}
      and JM.account_out(HD, "real", {"exit": 1, "account": "w1"}) == {"account": "w1", "kind": "auth"} and JM.account_out(HD, "crash", {"exit": 1, "account": "w1"}) is None,
      "account_out: a usage limit or a dead login names the account and why; a plain crash is still a crash")
# a fix run that ends on a dead login is not an abandoned attempt, and a plain crash is still a crash
check("_login_dead(wt, {**plan, \"since\": since}, end, False)" in (HERE / "server/__init__.py").read_text(), "collect-fix asks the same question before it calls an attempt abandoned")
(HD / "crash.log").write_text("Traceback: boom\n")
check(JM.dead_login(HD, "crash", {"exit": 1, "account": "w1"}) == "" and JM.dead_login(HD, "real", {"exit": 1, "account": "w1"}) == "w1"
      and JM.dead_login(HD, "real", {"exit": 0, "account": "w1"}) == "", "dead_login: only a failed run whose log ends on a sign-in failure; a plain crash keeps its tries")
os.environ.update(AXF_PIPELINE_WORKERS="off", AXF_PIPELINE_HEADLESS=str(stub))
check(JM.workers() is None and JM.account_for(opus)["go"] is True and JM.dead_login(HD, "real", {"exit": 1, "account": "w1"}) == "", "with no router here a run that died is a plain crash, as before")
# 6l. the test lane: real builds through the same pieces in their own queue, pause and slot, while a live build holds
# the live line; a test build is over at built (it frees the slot by itself, the next test build starts) and never lands
os.environ.update(STUB_HOLD="", STUB_EXIT="0", STUB_TOUCH="t.py", GH_PR_URL="https://github.com/o/r/pull/95", GH_RUNS="[]")
bs("POST", "pipeline/cap", {"cap": 1, "why": "the live line holds one"})
live_hold = None
if not bs("GET", "pipeline/running")["running"]:
    live_hold = bs("POST", "add", {"title": "Live holds the line", "steps": ["edit h"]})["item"]
    bs("POST", "send", {"id": live_hold["id"], "to": "queued"})
    bs("POST", "pipeline/report", {"id": live_hold["id"], "status": "building"})
held = [(b["id"], b["status"]) for b in bs("GET", "pipeline/running")["running"]]
check(bs("GET", "pipeline/running")["control"]["room"] == 0 and held, f"test lane: the live line is full ({held})")
t1 = bs("POST", "add", {"title": "Test lane build", "steps": ["edit t"]})["item"]
bs("POST", "step-edit", {"id": t1["id"], "step": t1["steps"][0]["id"], "patch": {"files": ["t.py"]}})
bs("POST", "send", {"id": t1["id"], "to": "queued", "lane": "test"})
t2 = bs("POST", "add", {"title": "Test lane build two", "steps": ["edit u"]})["item"]
bs("POST", "step-edit", {"id": t2["id"], "step": t2["steps"][0]["id"], "patch": {"files": ["u.py"]}})
bs("POST", "send", {"id": t2["id"], "to": "queued", "lane": "test"})
check(pv("split-next", {"dryRun": True})["took"] is None and pv("split-next", {"dryRun": True, "lane": "test"})["took"] == t1["id"],
      "split-next reads its lane: the live queue never offers a test build, the test lane offers its head")
pv("split-next", {"lane": "nowhere"}, 400)
o = DR.drive(PV, lane="test")
check(o["lane"] == "test" and item(t1["id"])["status"] in ("building", "testing") and item(t1["id"])["steps"][0]["status"] in ("running", "done") and any("run-step started" in d for d in o["did"])
      and item(t2["id"])["status"] == "queued" and [(b["id"], b["status"]) for b in bs("GET", "pipeline/running")["running"]] == held,
      f"driver, test lane: takes the test lane's head and launches its step while the live line is full; the second test build waits (its slot) ({o['did']})")
t1_was = (item(t1["id"])["status"], item(t1["id"])["statusAt"])
o = DR.drive(PV)
check((item(t1["id"])["status"], item(t1["id"])["statusAt"]) == t1_was and item(t2["id"])["status"] == "queued", "driver, live pass: never takes or moves a test-lane build")
wait_end(f"pv1-{t1['id']}-{t1['steps'][0]['id']}")
o = DR.drive(PV, lane="test")
check(item(t1["id"])["status"] == "testing" and item(t1["id"])["build"]["pr"]["number"] == 95, f"driver, test lane: collects the step and opens the PR ({o['did']})")
th = sh("rev-parse", "HEAD", cwd=TMP / "pv1/worktrees" / t1["id"])
os.environ.update(GH_RUNS=json.dumps([{"databaseId": 51, "status": "completed", "conclusion": "success", "url": "https://ci/51", "headSha": th}]),
                  GH_PR_URL="https://github.com/o/r/pull/96", STUB_HOLD="1")
o = DR.drive(PV, lane="test")
it = item(t1["id"])
check(it["status"] == "built" and it["finishedAt"] and not any("land" in d for d in o["did"]), f"driver, test lane: CI green -> built, and it is never landed ({o['did']})")
check(item(t2["id"])["status"] == "building" and item(t2["id"])["steps"][0]["status"] == "running",
      "a built test build frees the test lane's slot by itself: the next test build is taken in the same pass")
r = pv("land", {"id": t1["id"], "lane": "test"})
check(r["state"] == "refused" and "never lands" in r["note"] and item(t1["id"])["status"] == "built", "land in the test lane is refused: a test build never lands on main")
run = bs("GET", f"test-log/{t1['id']}-r1")["run"]
kinds = [e["kind"] for e in run["events"]]
check(run["state"] == "built" and kinds[0] == "sent" and "step" in kinds and "pr" in kinds and "ci" in kinds
      and [e["data"]["to"] for e in run["events"] if e["kind"] == "status"] == ["splitting", "building", "testing", "built"],
      f"the test log has the whole run: sent, split, the step, the PR, CI, built ({kinds})")
st = PV.ADAPTER.status()
check(st["testLane"]["control"]["lane"] == "test" and st["testLane"]["control"]["active"] == 1 and "test lane" in st["parts"], "the adapter's status shows the test lane (its own brake and slot)")
pv("driver", {"lane": "test", "did": ["test pass"], "note": "1 of 1 running"})
check(PV.TEST_DRIVER.get("did") == ["test pass"] and PV.DRIVER.get("did") != ["test pass"], "a test-lane pass is kept apart from the live driver's")
api_was = DRV.api
DRV.api = lambda method, path, body=None, timeout=30: (lambda r: r.json() if r.status_code == 200 else (_ for _ in ()).throw(DRV.Refused(r.status_code, r.text)))(
    c.request(method, "/api/" + path.replace(f"plugins/{STUDIO_DIR.name}/", "plugins/studio/"), json=body))
check(DRV.RestStudio().control("test")["lane"] == "test" and [b["id"] for b in DRV.RestStudio().running("test")] == [t2["id"]]
      and DRV.RestStudio().next(1, "test") == [] and t2["id"] not in [b["id"] for b in DRV.RestStudio().running()],
      "drive.py RestStudio reads the test lane over REST (control, running, next), the live routes never list it")
DRV.api = api_was
bs("POST", "pipeline/pause", {"lane": "test", "why": "drill"})
check(pv("run-step", {"id": t2["id"], "lane": "test"})["state"] in ("refused", "none") and not bs("GET", "pipeline/running")["control"]["paused"],
      "pausing the test lane holds its builds and never the live line")
bs("POST", "pipeline/resume", {"lane": "test"})
(HD / f"go-pv1-{t2['id']}-{t2['steps'][0]['id']}").touch()
pv("give-up", {"id": t2["id"], "why": "the drill is over", "lane": "test"})
check(item(t2["id"])["status"] == "failed" and bs("GET", f"test-log/{t2['id']}-r1")["run"]["state"] == "failed", "give-up in the test lane: the run ends failed in the test log")
if live_hold:
    pv("give-up", {"id": live_hold["id"], "why": "the drill is over"})
os.environ.update(STUB_HOLD="", STUB_TOUCH="m.py")

# 6m. the happy-path drill (Dec 17 2026): one small build sent to the test lane with land: true goes start to finish by
# the driver alone (no hand calls): queued, split, its step, the PR, CI green, merged into main, landed; the test log
# has every move and ends landed, and the slot is free again. A plain test build (above) still never lands.
os.environ.update(STUB_HOLD="", STUB_EXIT="0", STUB_TOUCH="h.py", GH_PR_URL="https://github.com/o/r/pull/97", GH_RUNS="[]", GH_MERGE_INTO="", GH_MERGE_EXIT="0")
live_was = [(b["id"], b["status"]) for b in bs("GET", "pipeline/running")["running"]]
hp = bs("POST", "add", {"title": "Happy path drill", "steps": ["edit h"]})["item"]
bs("POST", "step-edit", {"id": hp["id"], "step": hp["steps"][0]["id"], "patch": {"files": ["h.py"]}})
check(c.post("/api/plugins/studio/send", json={"id": hp["id"], "to": "queued", "land": True}).status_code == 400,
      "land goes only with a send to the test lane (a live build always lands)")
r = bs("POST", "send", {"id": hp["id"], "to": "queued", "lane": "test", "land": True})
check(r["item"]["testLand"] and r["item"]["lane"] == "test" and r["item"]["status"] == "queued", "send {lane: test, land: true}: queued in the test lane, marked to land")
o = DR.drive(PV, lane="test")
check(item(hp["id"])["status"] in ("building", "testing") and any("run-step started" in d for d in o["did"]), f"drill pass 1: queued -> split -> its step runs ({o['did']})")
wait_end(f"pv1-{hp['id']}-{hp['steps'][0]['id']}")
o = DR.drive(PV, lane="test")
check(item(hp["id"])["status"] == "testing" and item(hp["id"])["build"]["pr"]["number"] == 97 and item(hp["id"])["steps"][0]["status"] == "done",
      f"drill pass 2: the step is done and the PR is open ({o['did']})")
hh = sh("rev-parse", "HEAD", cwd=TMP / "pv1/worktrees" / hp["id"])
hbr = f"claude/pv1-{hp['id']}"
os.environ.update(GH_RUNS=json.dumps([{"databaseId": 97, "status": "completed", "conclusion": "success", "url": "https://ci/97", "headSha": hh}]),
                  GH_PR_VIEW_97=json.dumps({"state": "OPEN", "baseRefName": "main", "headRefName": hbr, "headRefOid": hh}),
                  GH_PR_VIEW_MERGED_97=json.dumps({"state": "MERGED", "baseRefName": "main", "headRefName": hbr, "headRefOid": hh, "mergeCommit": {"oid": "e" * 40}}))
o = DR.drive(PV, lane="test")
it = item(hp["id"])
check(it["status"] == "landed" and it["build"]["merged"]["sha"] == "e" * 40 and it["build"]["pr"]["state"] == "merged" and it["finishedAt"],
      f"drill pass 3: CI green -> built -> landing -> merged -> landed ({o['did']})")
check([h["to"] for h in it["history"] if h.get("to")] [-7:] == ["queued", "splitting", "building", "testing", "built", "landing", "landed"],
      f"drill: the history is the happy path, every move in order ({[h.get('to') for h in it['history']]})")
check(f"pr merge 97 --merge --match-head-commit {hh}" in (HD / "gh.log").read_text(), "drill: merged at the head whose CI went green")
run = bs("GET", f"test-log/{hp['id']}-r1")["run"]
kinds = [e["kind"] for e in run["events"]]
check(run["state"] == "landed" and run["finishedAt"] and run["events"][0]["data"].get("land") is True
      and [e["data"]["to"] for e in run["events"] if e["kind"] == "status"] == ["splitting", "building", "testing", "built", "landing", "landed"]
      and all(k in kinds for k in ("sent", "step", "pr", "ci", "merged")),
      f"drill: the test log has the whole run (sent to land, split, step, PR, CI green, merged) and ends landed ({kinds})")
tc = bs("GET", "state")["testControl"]
check(tc["active"] == 0 and tc["room"] == 1 and [(b["id"], b["status"]) for b in bs("GET", "pipeline/running")["running"]] == live_was,
      "drill: landed frees the test lane's slot; the live line never moved")
check(not (TMP / "pv1/worktrees" / hp["id"]).exists(), "drill: its worktree is cleaned up after landing")
check(bs("POST", "recall", {"id": hp["id"]})["item"]["lane"] == "" and not item(hp["id"])["testLand"], "a landed drill build can be re-planned; it leaves the lane and the land mark")
for f in (HD / "landed", HD / "landed-97"):
    f.unlink(missing_ok=True)
os.environ.update(GH_RUNS="[]", GH_PR_VIEW_97="", GH_PR_VIEW_MERGED_97="", STUB_TOUCH="m.py")

# 6n. the out-of-list drill (Dec 17 2026): a test build whose step edits a file outside its list. Every run exits 0, but
# the step is never reported done: each run is failed for the file it had no right to touch (named), re-run by the jam
# fix, and after the last run the step and the build are failed, no PR is opened, and the test log ends failed with the
# failed step in it. The slot is free again.
os.environ.update(STUB_HOLD="", STUB_EXIT="0", STUB_TOUCH="o.py x.py", GH_PR_URL="https://github.com/o/r/pull/98", GH_RUNS="[]")
(HD / "exits").unlink(missing_ok=True)
ob = bs("POST", "add", {"title": "Out of list drill", "steps": ["edit o"]})["item"]
bs("POST", "step-edit", {"id": ob["id"], "step": ob["steps"][0]["id"], "patch": {"files": ["o.py"]}})
bs("POST", "send", {"id": ob["id"], "to": "queued", "lane": "test"})
on = f"pv1-{ob['id']}-{ob['steps'][0]['id']}"
o = DR.drive(PV, lane="test")  # the stub's runs end at once: the driver goes through every try in this one pass
did = [d for d in o["did"] if d.startswith("Out of list drill: step ")]
check(any("run-step started" in d for d in o["did"]) and not any(" done " in d for d in o["did"]),
      f"out-of-list drill: its step runs in the test lane and is never reported done, though every run exits 0 ({o['did']})")
check(len(did) == len(JM.STAGES) and all("touched files outside its list: x.py" in d for d in did[:3]),
      f"out-of-list drill: each try is failed for the file outside its list (named) and re-run by the jam fix ({did})")
check([x for x in (HD / "launches").read_text().split() if x.startswith(on)] == [JM.run_name(on, x) for x in JM.STAGES],
      "out-of-list drill: exactly the jam fix's five runs (3 tries, the fix run, the re-run), then it stops")
it = item(ob["id"])
st = it["steps"][0]
check(st["status"] == "failed" and "touched files outside its list: x.py" in st["result"] and it["status"] == "failed",
      f"out-of-list drill: after the last run the step is failed, naming the file, and the build is failed ({st.get('result')})")
check(not (it.get("build") or {}).get("pr"), "out-of-list drill: a failed step opens no PR")
run = bs("GET", f"test-log/{ob['id']}-r1")["run"]
steps = [e for e in run["events"] if e["kind"] == "step"]
check(run["state"] == "failed" and steps and steps[-1]["data"].get("status") == "failed" and "outside its list: x.py" in steps[-1]["text"],
      f"out-of-list drill: the test log ends failed with the failed step in it ({[e['kind'] for e in run['events']]})")
check(bs("GET", "state")["testControl"]["room"] == 1, "out-of-list drill: the failed test build frees the test lane's slot")
os.environ.update(STUB_TOUCH="m.py")

# 6o. the crash-halfway drill (Dec 17 2026): a test build whose step's first run edits half of its files and then dies
# with an error. The step is not failed and the build does not stop: the jam fix re-runs it as try 2 on Fable in the
# same worktree (the half-done edit still there, the crash and its log tail in the brief), try 2 finishes it, and the
# build goes on to its PR, CI green and built. The test log has the crash, the re-run and the end; the slot is free.
os.environ.update(STUB_HOLD="1", STUB_EXIT="0", STUB_TOUCH="c.py", GH_PR_URL="https://github.com/o/r/pull/99", GH_RUNS="[]")
(HD / "exits").write_text("1\n0\n")
cb = bs("POST", "add", {"title": "Crash halfway drill", "steps": ["edit c and d"]})["item"]
bs("POST", "step-edit", {"id": cb["id"], "step": cb["steps"][0]["id"], "patch": {"files": ["c.py", "d.py"]}})
bs("POST", "send", {"id": cb["id"], "to": "queued", "lane": "test"})
cn = f"pv1-{cb['id']}-{cb['steps'][0]['id']}"
cw = TMP / "pv1/worktrees" / cb["id"]
o = DR.drive(PV, lane="test")
check(any("run-step started" in d for d in o["did"]) and item(cb["id"])["steps"][0]["status"] == "running", f"crash drill: its step's first run starts in the test lane ({o['did']})")
for _ in range(100):  # the first run has done half the step (c.py) and is held: it dies with exit 1 when let go
    if (cw / "c.py").exists():
        break
    time.sleep(0.05)
os.environ["STUB_TOUCH"] = "d.py"  # the re-run does only the other half: c.py must still be the crashed run's
(HD / f"go-{cn}").touch()
wait_end(cn)
o = DR.drive(PV, lane="test")
it = item(cb["id"])
st = it["steps"][0]
check(it["status"] == "building" and st["status"] == "running" and st["result"].startswith("try 2 of 3 on fable") and "exit 1" in st["result"],
      f"crash drill: the crash fails nothing; the step re-runs as try 2 of 3 on Fable and says why ({st.get('result')})")
check(not (it.get("build") or {}).get("pr") and it["status"] != "failed", "crash drill: no PR and no failed build for a step that crashed halfway")
check((cw / "c.py").read_text().strip() == "changed" and sh("rev-parse", f"refs/pv1/{cb['steps'][0]['id']}", cwd=cw) == sh("rev-parse", f"refs/pv1-jam/{cb['steps'][0]['id']}/t2", cwd=cw),
      "crash drill: the re-run goes on in the same worktree from the same start commit, the half-done edit (c.py) still there")
brief2 = (HD / f"{cn}-t2.brief").read_text()
check("Done means:" in brief2 and "try 2 of 3" in brief2 and "exit 1" in brief2 and f"{cn} said: boom, exit 1" in brief2,
      "crash drill: try 2's brief has the step's brief, the crash and the last log tail")
(HD / f"go-{cn}-t2").touch()
wait_end(f"{cn}-t2")
o = DR.drive(PV, lane="test")
it = item(cb["id"])
st = it["steps"][0]
check(st["status"] == "done" and st["result"].startswith("try 2 of 3:") and st.get("files") == ["c.py", "d.py"] and it["status"] == "testing"
      and it["build"]["pr"]["number"] == 99, f"crash drill: try 2 finishes the step (its own d.py plus the crashed run's c.py), and only then is the PR opened ({o['did']})")
check([x for x in (HD / "launches").read_text().split() if x.startswith(cn)] == [cn, f"{cn}-t2"], "crash drill: exactly two runs, the crashed one and the re-run")
ch = sh("rev-parse", "HEAD", cwd=cw)
os.environ.update(GH_RUNS=json.dumps([{"databaseId": 99, "status": "completed", "conclusion": "success", "url": "https://ci/99", "headSha": ch}]))
o = DR.drive(PV, lane="test")
check(item(cb["id"])["status"] == "built", f"crash drill: CI green -> built ({o['did']})")
run = bs("GET", f"test-log/{cb['id']}-r1")["run"]
steps = [e for e in run["events"] if e["kind"] == "step"]
check(run["state"] == "built" and any(e["data"].get("status") == "running" and "try 2 of 3 on fable" in e["text"] and "exit 1" in e["text"] for e in steps)
      and steps[-1]["data"].get("status") == "done" and [e["data"]["to"] for e in run["events"] if e["kind"] == "status"] == ["splitting", "building", "testing", "built"],
      f"crash drill: the test log has the crash and the re-run on the step, then done, the PR, CI and built ({[e['text'][:60] for e in steps]})")
check(bs("GET", "state")["testControl"]["room"] == 1, "crash drill: the built test build frees the test lane's slot")
(HD / "exits").unlink(missing_ok=True)
os.environ.update(STUB_HOLD="", STUB_TOUCH="m.py", GH_RUNS="[]")

# 6p. the red-CI drill (Dec 17 2026): a test build whose step plants a bug. Its PR's CI goes red; by the driver alone
# (no hand calls) the fix run starts on its own branch, becomes its own fix PR stacked on the build's branch, that PR's
# CI goes green, it is merged into the build's branch, the build's CI is green at the merged head and the build ends
# built (a test build never lands). The test log has the red CI, the fix PR and its merge, and ends built.
os.environ.update(STUB_HOLD="", STUB_EXIT="0", STUB_TOUCH="p.py", GH_PR_URL="https://github.com/o/r/pull/100", GH_RUNS="[]",
                  GH_ORIGIN=str(TMP / "origin.git"), GH_MERGE_INTO="", GH_MERGE_EXIT="0", GH_PR_VIEW_MERGED="")
rb = bs("POST", "add", {"title": "Red CI drill", "steps": ["edit p (plants a bug)"]})["item"]
bs("POST", "step-edit", {"id": rb["id"], "step": rb["steps"][0]["id"], "patch": {"files": ["p.py"]}})
bs("POST", "send", {"id": rb["id"], "to": "queued", "lane": "test"})
rbr, rw = f"claude/pv1-{rb['id']}", TMP / "pv1/worktrees" / rb["id"]
o = DR.drive(PV, lane="test")
check(any("run-step started" in d for d in o["did"]), f"red-CI drill pass 1: its step runs in the test lane ({o['did']})")
wait_end(f"pv1-{rb['id']}-{rb['steps'][0]['id']}")
o = DR.drive(PV, lane="test")
check(item(rb["id"])["status"] == "testing" and item(rb["id"])["build"]["pr"]["number"] == 100, f"red-CI drill pass 2: the step is done and PR #100 is open ({o['did']})")
bugged = sh("rev-parse", "HEAD", cwd=rw)
os.environ.update(GH_RUNS=json.dumps([{"databaseId": 100, "status": "completed", "conclusion": "failure", "url": "https://github.com/o/r/actions/runs/100", "headSha": bugged}]),
                  STUB_TOUCH="pfix.py", GH_PR_URL="https://github.com/o/r/pull/101")
o = DR.drive(PV, lane="test")
it = item(rb["id"])
check(it["status"] in ("fix-pr", "testing") and it["build"]["ci"]["state"] == "failure" and any("fix-pr started" in d for d in o["did"]),
      f"red-CI drill pass 3: the planted bug turns CI red -> fix-pr, and the fix run starts ({o['did']})")
rfw = TMP / "pv1/worktrees" / f"{rb['id']}-fix1"
check(rfw.is_dir() and sh("rev-parse", "--abbrev-ref", "HEAD", cwd=rfw) == f"{rbr}-fix1" and sh("rev-parse", "refs/pv1/fix1", cwd=rfw) == bugged,
      "red-CI drill: the fix run works in its own worktree and branch, off the build's red head")
wait_end(f"pv1-{rb['id']}-fix1")
check("check-theme.mjs: 1 finding" in (HD / f"pv1-{rb['id']}-fix1.brief").read_text(), "red-CI drill: the fix run's brief has the red CI's failing log")
o = DR.drive(PV, lane="test")
it = item(rb["id"])
check(it["status"] == "testing" and it["build"]["fixPrs"][-1]["number"] == 101 and it["build"]["fixPrs"][-1]["state"] == "open"
      and f"pr create --head {rbr}-fix1 --base {rbr}" in (HD / "gh.log").read_text(),
      f"red-CI drill pass 4: the fix becomes its own PR #101, stacked on the build's branch; its CI isn't in yet ({o['did']})")
fixed = sh("rev-parse", "HEAD", cwd=rfw)
os.environ.update(GH_RUNS=json.dumps([{"databaseId": 101, "status": "completed", "conclusion": "success", "url": "https://ci/101", "headSha": fixed}]),
                  GH_PR_VIEW_101=json.dumps({"state": "OPEN", "baseRefName": rbr, "headRefName": f"{rbr}-fix1"}),
                  GH_MERGE_INTO_101=rbr, GH_MERGE_FROM_101=f"{rbr}-fix1")
o = DR.drive(PV, lane="test")
it = item(rb["id"])
check(it["build"]["fixPrs"][-1]["state"] == "merged" and sh("rev-parse", "HEAD", cwd=rw) == fixed
      and fixed == sh("--git-dir", str(TMP / "origin.git"), "rev-parse", f"refs/heads/{rbr}"),
      f"red-CI drill pass 5: fix PR #101 green -> merged into the build's branch, the build's worktree is at the fix ({o['did']})")
for _ in range(3):  # merged and green at the same head: the build's own CI reads green on this or the next pass
    if item(rb["id"])["status"] == "built":
        break
    o = DR.drive(PV, lane="test")
it = item(rb["id"])
check(it["status"] == "built" and it["finishedAt"] and "pr merge 100" not in (HD / "gh.log").read_text() and not it["build"].get("merged"),
      f"red-CI drill: CI green at the merged head -> built, and the test build is never landed ({o['did']})")
check([h["to"] for h in it["history"] if h.get("to")][-5:] == ["building", "testing", "fix-pr", "testing", "built"],
      f"red-CI drill: the history is building, testing, fix-pr, testing, built ({[h.get('to') for h in it['history']]})")
run = bs("GET", f"test-log/{rb['id']}-r1")["run"]
kinds = [e["kind"] for e in run["events"]]
fixes = [e for e in run["events"] if e["kind"] == "fix"]
check(run["state"] == "built" and run["finishedAt"] and any(e["kind"] == "ci" and e["data"].get("state") == "failure" for e in run["events"])
      and [e["data"].get("state") for e in fixes][-1:] == ["merged"] and fixes[0]["data"].get("number") == 101
      and [e["data"]["to"] for e in run["events"] if e["kind"] == "status"] == ["splitting", "building", "testing", "fix-pr", "testing", "built"],
      f"red-CI drill: the test log has the red CI, the fix PR and its merge, and ends built ({kinds})")
check(bs("GET", "state")["testControl"]["room"] == 1, "red-CI drill: the built test build frees the test lane's slot")
os.environ.update(STUB_TOUCH="m.py", GH_RUNS="[]", GH_PR_VIEW_101="", GH_MERGE_INTO_101="")

# 6q. the unfixable-red-CI drill (Dec 17 2026): a test build whose CI stays red whatever the fixes do. By the driver
# alone, each fix run becomes its own fix PR and each fix PR's CI is red; past the test lane's fix cap (3) no fourth fix
# run starts: the build is reported failed cleanly (every attempt named, nothing closed, merged or landed, its PR and
# worktrees left for a look), the slot frees and the next queued test build is taken in the same pass, the test log
# ends failed, and Brett is told once (drive.py tell_test).
os.environ.update(STUB_HOLD="1", STUB_EXIT="0", STUB_TOUCH="u.py", GH_PR_URL="https://github.com/o/r/pull/102",
                  GH_RUNS=json.dumps([{"databaseId": 102, "status": "completed", "conclusion": "failure", "url": "https://github.com/o/r/actions/runs/102"}]))
(HD / "exits").unlink(missing_ok=True)
ub = bs("POST", "add", {"title": "Unfixable CI drill", "steps": ["edit u (breaks CI for good)"]})["item"]
bs("POST", "step-edit", {"id": ub["id"], "step": ub["steps"][0]["id"], "patch": {"files": ["u.py"]}})
bs("POST", "send", {"id": ub["id"], "to": "queued", "lane": "test"})
un, ubr, uw = f"pv1-{ub['id']}", f"claude/pv1-{ub['id']}", TMP / "pv1/worktrees" / ub["id"]
gh0 = (HD / "gh.log").read_text()
cap = bs("GET", "state")["testControl"]["fixCap"]
o = DR.drive(PV, lane="test")
check(any("run-step started" in d for d in o["did"]), f"unfixable drill pass 1: its step runs in the test lane ({o['did']})")
(HD / f"go-{un}-{ub['steps'][0]['id']}").touch()
wait_end(f"{un}-{ub['steps'][0]['id']}")
os.environ["STUB_TOUCH"] = "ufix.py"
o = DR.drive(PV, lane="test")
it = item(ub["id"])
check(it["build"]["pr"]["number"] == 102 and it["status"] == "fix-pr" and it["build"]["ci"]["state"] == "failure" and any("fix-pr started" in d for d in o["did"]),
      f"unfixable drill pass 2: PR #102 opened, its CI red -> fix-pr, fix 1 starts ({o['did']})")
for k in range(1, cap + 1):
    (HD / f"go-{un}-fix{k}").touch()
    wait_end(f"{un}-fix{k}")
    os.environ["GH_PR_URL"] = f"https://github.com/o/r/pull/{102 + k}"
    o = DR.drive(PV, lane="test")
    it = item(ub["id"])
    fx = it["build"]["fixPrs"]
    check(len(fx) == k and fx[-1]["number"] == 102 + k and fx[-1]["state"] == "red" and f"pr create --head {ubr}-fix{k} --base {ubr}" in (HD / "gh.log").read_text(),
          f"unfixable drill fix {k}: its own fix PR #{102 + k} stacked on the build's branch, and its CI is red too ({o['did']})")
    if k < cap:
        check(it["status"] == "fix-pr" and any("fix-pr started" in d for d in o["did"]), f"unfixable drill fix {k}: red again -> fix {k + 1} of {cap} starts")
nxt = bs("POST", "add", {"title": "Next test build", "steps": ["edit v"]})["item"]
it = item(ub["id"])
check(it["status"] == "failed" and it["finishedAt"], f"unfixable drill: past the fix cap ({cap}) the build is reported failed ({it['status']})")
launches = [x for x in (HD / "launches").read_text().split() if x.startswith(f"{un}-fix")]
check(launches == [f"{un}-fix{k}" for k in range(1, cap + 1)] and not (TMP / "pv1/worktrees" / f"{ub['id']}-fix{cap + 1}").exists(),
      f"unfixable drill: exactly {cap} fix runs, no fourth one ({launches})")
why = it["history"][-1].get("why", "")
check(why.startswith("fix cap reached") and f"after {cap} fix attempts (cap {cap})" in why and "#103 red, #104 red, #105 red" in why
      and "PR #102" in why and "kept for a look" in why and "re-plan it" in why and "actions/runs/102" in why,
      f"unfixable drill: the failure says why in words to act on: every fix PR, what is left for a look, how to retry, the red run ({why})")
log = (HD / "gh.log").read_text()[len(gh0):]
check(not re.search(r"pr merge|pr close|--delete|push --force|push -f", log) and not it["build"].get("merged") and uw.is_dir()
      and all((TMP / "pv1/worktrees" / f"{ub['id']}-fix{k}").is_dir() for k in range(1, cap + 1)),
      "unfixable drill: fails cleanly: nothing merged, landed, closed or force-pushed; its worktrees and fix worktrees stay for a look")
ev = [e for e in o["events"] if e["id"] == ub["id"]]
check(ev and ev[0]["kind"] == "failed" and "fix cap reached" in ev[0]["note"], f"unfixable drill: the driver's pass reports the build failed as an event ({o['events']})")
check(bs("GET", "state")["testControl"]["active"] == 0, "unfixable drill: the failed build frees the test lane's slot")
bs("POST", "send", {"id": nxt["id"], "to": "queued", "lane": "test"})
o2 = DR.drive(PV, lane="test")
check(item(nxt["id"])["status"] in ("building", "testing"), f"unfixable drill: the next queued test build is taken once the line is free ({o2['did']})")
run = bs("GET", f"test-log/{ub['id']}-r1")["run"]
fixes = [e for e in run["events"] if e["kind"] == "fix"]
check(run["state"] == "failed" and run["finishedAt"] and list(dict.fromkeys(e["data"].get("number") for e in fixes if e["data"].get("number"))) == [103, 104, 105]
      and [e["data"]["to"] for e in run["events"] if e["kind"] == "status"][-1] == "failed"
      and any(e["kind"] == "status" and e["data"]["to"] == "failed" and "fix cap reached" in e["text"] for e in run["events"]),
      f"unfixable drill: the test log has every fix PR and ends failed with the fix cap's why ({[e['kind'] for e in run['events']]})")
n_raised = len(RAISED)
DRV.tell_test(o)
DRV.tell_test({"events": []})
told = RAISED[n_raised:]
check(len(told) == 1 and told[0]["key"] == f"pipeline-v1:test:failed:{ub['id']}" and told[0]["severity"] == "warning"
      and told[0]["title"] == "Test lane: Unfixable CI drill failed" and "fix cap reached" in told[0]["body"] and "#105 red" in told[0]["body"]
      and "test log" in told[0]["body"],
      f"unfixable drill: Brett is told once, in words: the test build failed past the fix cap, every attempt, where the run is ({told})")
check(not [r for r in RAISED[n_raised:] if r["key"].startswith("pipeline-v1:stuck:")], "unfixable drill: the test lane raises no stuck alerts, only how the run ended")
(HD / f"go-pv1-{nxt['id']}-{nxt['steps'][0]['id']}").touch()
pv("give-up", {"id": nxt["id"], "why": "the drill is over", "lane": "test"})
os.environ.update(STUB_HOLD="", STUB_TOUCH="m.py", GH_RUNS="[]")

# 6r. the merge-conflict drill (Dec 17 2026): a test build sent to land, and while its step runs another change lands
# on main touching the same file. Its PR goes green but conflicts with main; by the driver alone (no hand calls) landing
# is not refused for good: it goes landing -> fix-pr with ci `conflict`, a conflict fix run starts with main already
# merged into its own worktree (conflict markers in the file, the brief naming it), resolves it, becomes its own fix PR
# (a merge commit with main as a parent), that PR is merged into the build's branch, CI is green at the merged head, and
# the build lands. The test log has the conflict, the fix PR and its merge, and ends landed; the slot is free again.
os.environ.update(STUB_HOLD="1", STUB_EXIT="0", STUB_TOUCH="c.py", GH_PR_URL="https://github.com/o/r/pull/110", GH_RUNS="[]",
                  GH_ORIGIN=str(TMP / "origin.git"), GH_MERGE_INTO="", GH_MERGE_EXIT="0", GH_PR_VIEW_MERGED="")
FX = sys.modules[PV.__name__ + ".fixer"]
cb = bs("POST", "add", {"title": "Merge conflict drill", "steps": ["edit c"]})["item"]
bs("POST", "step-edit", {"id": cb["id"], "step": cb["steps"][0]["id"], "patch": {"files": ["c.py"]}})
bs("POST", "send", {"id": cb["id"], "to": "queued", "lane": "test", "land": True})
cn, cbr, cw = f"pv1-{cb['id']}", f"claude/pv1-{cb['id']}", TMP / "pv1/worktrees" / cb["id"]
gh0 = (HD / "gh.log").read_text()
o = DR.drive(PV, lane="test")
check(any("run-step started" in d for d in o["did"]) and item(cb["id"])["steps"][0]["status"] == "running",
      f"conflict drill pass 1: its step runs in the test lane ({o['did']})")
MV = TMP / "main-mover"  # another change lands on main while the build runs, on the same file
sh("clone", "-q", str(TMP / "origin.git"), str(MV))
(MV / "c.py").write_text("c as main has it\n")
sh("add", "-A", cwd=MV); sh("commit", "-qm", "main moves: c.py", cwd=MV); sh("push", "-q", "origin", "HEAD:main", cwd=MV)
moved_main = sh("rev-parse", "HEAD", cwd=MV)
(HD / f"go-{cn}-{cb['steps'][0]['id']}").touch()
wait_end(f"{cn}-{cb['steps'][0]['id']}")
o = DR.drive(PV, lane="test")
check(item(cb["id"])["status"] == "testing" and item(cb["id"])["build"]["pr"]["number"] == 110, f"conflict drill pass 2: the step is done and PR #110 is open ({o['did']})")
ch = sh("rev-parse", "HEAD", cwd=cw)
check(subprocess.run(["git", "-C", str(cw), "merge-base", "--is-ancestor", moved_main, ch], capture_output=True).returncode == 1,
      "conflict drill: the build's branch does not have main's new commit (main moved under it)")
os.environ.update(GH_RUNS=json.dumps([{"databaseId": 110, "status": "completed", "conclusion": "success", "url": "https://ci/110", "headSha": ch}]),
                  GH_PR_VIEW_110=json.dumps({"state": "OPEN", "baseRefName": "main", "headRefName": cbr, "headRefOid": ch, "mergeable": "CONFLICTING"}),
                  GH_PR_URL="https://github.com/o/r/pull/111", STUB_TOUCH="")  # fix 1 leaves the conflict as it found it
o = DR.drive(PV, lane="test")
it = item(cb["id"])
check(it["status"] == "fix-pr" and it["build"]["ci"]["state"] == "conflict" and any("land conflict" in d for d in o["did"]) and any("fix-pr started" in d for d in o["did"]),
      f"conflict drill pass 3: CI green -> built -> landing, the PR conflicts with main -> fix-pr (ci conflict), a conflict fix starts ({o['did']})")
check([h["to"] for h in it["history"] if h.get("to")][-4:] == ["testing", "built", "landing", "fix-pr"] and "conflicts with main" in it["history"][-1].get("why", "")
      and "pr merge 110" not in (HD / "gh.log").read_text()[len(gh0):] and not it["build"].get("merged") and not o["stuck"],
      f"conflict drill: nothing merged into main, nothing stuck; the history says why it went back to fix-pr ({it['history'][-1].get('why')})")
cfw = TMP / "pv1/worktrees" / f"{cb['id']}-fix1"
csince = sh("rev-parse", "refs/pv1/fix1", cwd=cfw)
check(cfw.is_dir() and sh("rev-parse", "--abbrev-ref", "HEAD", cwd=cfw) == f"{cbr}-fix1" and csince == ch
      and sh("rev-parse", "MERGE_HEAD", cwd=cfw) == moved_main and "<<<<<<<" in (cfw / "c.py").read_text(),
      "conflict drill: the fix works in its own worktree off the build's head, with main already merged in and the conflict left in c.py")
check(FX.unresolved(cfw, csince) == ["c.py"] and FX.merged_main(cfw, csince) == moved_main,
      "conflict drill: the fixer sees the conflict marker left in c.py and the main commit being merged")
brief = (HD / f"{cn}-fix1.brief").read_text()
check("conflicts with main" in brief and "- c.py" in brief and "keeping both sides" in brief and "Failing log" not in brief,
      "conflict drill: the fix run's brief says the PR conflicts with main, names c.py and asks to keep both sides (no CI log: CI was green)")
os.environ["STUB_TOUCH"] = "c.py"  # fix 2 resolves it
(HD / f"go-{cn}-fix1").touch()
wait_end(f"{cn}-fix1")
o = DR.drive(PV, lane="test")
it = item(cb["id"])
check(it["status"] == "fix-pr" and it["build"]["fixPrs"][0].get("state") == "abandoned" and not it["build"]["fixPrs"][0].get("number")
      and any("conflicts left unresolved in c.py" in d for d in o["did"]) and any("fix-pr started" in d and "fix 2 of 3" in d for d in o["did"])
      and f"--head {cbr}-fix1 " not in (HD / "gh.log").read_text() and sh("--git-dir", str(TMP / "origin.git"), "branch", "--list", f"{cbr}-fix1") == "",
      f"conflict drill pass 4: a fix that leaves a conflict marker is refused (abandoned, nothing pushed) and fix 2 starts with main merged in again ({o['did']})")
cfw = TMP / "pv1/worktrees" / f"{cb['id']}-fix2"
check(sh("rev-parse", "MERGE_HEAD", cwd=cfw) == moved_main, "conflict drill: fix 2's own worktree has main merged in as well")
(HD / f"go-{cn}-fix2").touch()
wait_end(f"{cn}-fix2")
o = DR.drive(PV, lane="test")
it = item(cb["id"])
fixed = sh("rev-parse", "HEAD", cwd=cfw)
check(it["status"] == "testing" and it["build"]["fixPrs"][-1]["number"] == 111 and it["build"]["fixPrs"][-1]["state"] == "open"
      and f"pr create --head {cbr}-fix2 --base {cbr} --title Merge main 2: Merge conflict drill" in (HD / "gh.log").read_text(),
      f"conflict drill pass 5: fix 2 resolves it (to the build's side: still a change, the merge) and becomes its own fix PR #111, stacked on the build's branch ({o['did']})")
check(sh("rev-parse", f"{fixed}^1", cwd=cfw) == ch and sh("rev-parse", f"{fixed}^2", cwd=cfw) == moved_main and "<<<<<<<" not in (cfw / "c.py").read_text()
      and fixed == sh("--git-dir", str(TMP / "origin.git"), "rev-parse", f"refs/heads/{cbr}-fix2"),
      "conflict drill: the fix PR's head is the merge of the build and main, conflict resolved, pushed")
os.environ.update(GH_RUNS=json.dumps([{"databaseId": 111, "status": "completed", "conclusion": "success", "url": "https://ci/111", "headSha": fixed}]),
                  GH_PR_VIEW_111=json.dumps({"state": "OPEN", "baseRefName": cbr, "headRefName": f"{cbr}-fix2"}),
                  GH_MERGE_INTO_111=cbr, GH_MERGE_FROM_111=f"{cbr}-fix2",
                  GH_PR_VIEW_110=json.dumps({"state": "OPEN", "baseRefName": "main", "headRefName": cbr, "headRefOid": fixed, "mergeable": "MERGEABLE"}),
                  GH_PR_VIEW_MERGED_110=json.dumps({"state": "MERGED", "baseRefName": "main", "headRefName": cbr, "headRefOid": fixed, "mergeCommit": {"oid": "c" * 40}}))
for _ in range(4):  # fix PR green -> merged into the build's branch -> the build's CI green at the merged head -> built -> landed
    o = DR.drive(PV, lane="test")
    if item(cb["id"])["status"] == "landed":
        break
it = item(cb["id"])
check(it["status"] == "landed" and it["build"]["merged"]["sha"] == "c" * 40 and it["build"]["fixPrs"][-1]["state"] == "merged"
      and f"pr merge 110 --merge --match-head-commit {fixed}" in (HD / "gh.log").read_text(),
      f"conflict drill: the fix PR is merged into the build's branch, CI green at the merged head, and the build lands at that head ({o['did']})")
check([h["to"] for h in it["history"] if h.get("to")][-7:] == ["built", "landing", "fix-pr", "testing", "built", "landing", "landed"],
      f"conflict drill: the history is built, landing, fix-pr, testing, built, landing, landed ({[h.get('to') for h in it['history']]})")
check(not re.search(r"push --force|push -f|--admin|--squash|--rebase", (HD / "gh.log").read_text()[len(gh0):]), "conflict drill: no force push, admin, squash or rebase anywhere")
run = bs("GET", f"test-log/{cb['id']}-r1")["run"]
fixes = [e for e in run["events"] if e["kind"] == "fix"]
check(run["state"] == "landed" and any(e["kind"] == "ci" and e["data"].get("state") == "conflict" for e in run["events"])
      and [e["data"].get("number") for e in fixes if e["data"].get("number")][:1] == [111] and [e["data"].get("state") for e in fixes][-1] == "merged"
      and [e["data"]["to"] for e in run["events"] if e["kind"] == "status"][-7:] == ["built", "landing", "fix-pr", "testing", "built", "landing", "landed"],
      f"conflict drill: the test log has the conflict, the fix PR and its merge, and ends landed ({[e['kind'] for e in run['events']]})")
check(bs("GET", "state")["testControl"]["active"] == 0 and not cw.exists(), "conflict drill: landed frees the test lane's slot and cleans up its worktrees")
# the fixer refuses a conflict fix that leaves a marker or drops main's merge (unit checks on a scratch merge)
FW = TMP / "conflict-unit"
sh("clone", "-q", str(TMP / "origin.git"), str(FW))
sh("checkout", "-q", "-b", "side", f"{moved_main}^", cwd=FW)
(FW / "c.py").write_text("c as the build has it\n"); sh("add", "-A", cwd=FW); sh("commit", "-qm", "side", cwd=FW)
usince = sh("rev-parse", "HEAD", cwd=FW)
subprocess.run(["git", "-C", str(FW), "merge", "-q", "--no-edit", "origin/main"], capture_output=True)
check(FX.unresolved(FW, usince) == ["c.py"], "fixer.unresolved names a file still holding conflict markers")
sh("merge", "--abort", cwd=FW)
check(FX.merged_main(FW, usince) == "", "fixer.merged_main: an aborted merge is no merge (collect-fix refuses it)")
# the guard in a conflict fix: a test main itself deleted is main's change, not the fix's; one the fix deletes is caught
sh("checkout", "-q", "-b", "base0", moved_main, cwd=FW)
(FW / "test_k.py").write_text("def test_k():\n    assert 1\n"); (FW / "test_j.py").write_text("def test_j():\n    assert 1\n")
sh("add", "-A", cwd=FW); sh("commit", "-qm", "two tests", cwd=FW)
sh("checkout", "-q", "-b", "mainx", cwd=FW); sh("rm", "-q", "test_k.py", cwd=FW); sh("commit", "-qm", "main drops test_k", cwd=FW)
mainx = sh("rev-parse", "HEAD", cwd=FW)
sh("checkout", "-q", "-b", "buildx", "base0", cwd=FW); (FW / "k.py").write_text("k\n"); sh("add", "-A", cwd=FW); sh("commit", "-qm", "build", cwd=FW)
usince = sh("rev-parse", "HEAD", cwd=FW)
sh("merge", "-q", "--no-edit", "mainx", cwd=FW)
check(FX.weakened(FW, usince) == ["test_k.py: deleted"] and FX.weakened(FW, usince, theirs=mainx) == [],
      "the test guard in a conflict fix skips a test main itself deleted (it is main's change, not the fix's)")
(FW / "test_j.py").unlink()
check(FX.weakened(FW, usince, theirs=mainx) == ["test_j.py: deleted"], "the test guard in a conflict fix still catches a test the fix deletes itself")
for f in (HD / "landed-110", HD / "landed-111"):
    f.unlink(missing_ok=True)
os.environ.update(STUB_HOLD="", STUB_TOUCH="m.py", GH_RUNS="[]", GH_PR_VIEW_110="", GH_PR_VIEW_111="", GH_MERGE_INTO_111="", GH_PR_VIEW_MERGED_110="")

# 6s. the GitHub-trouble drill (Dec 18 2026): a test build that meets GitHub trouble at every turn, moved by the driver
# alone. Its push is refused (a pre-receive hook on origin): nothing is force-pushed, nothing fails, the build holds the
# line as github-refused and moves on by itself once the push goes through. Then gh errors (GitHub doesn't answer on
# `gh pr create`): github-net, no second PR; when GitHub made the PR but the answer was lost, the next pass finds it
# and keeps it. Then no CI run ever starts (the dispatch at open fails, nothing triggers): CI is dispatched again after
# CI_START_S, at most CI_DISPATCHES times, each recorded on the build, then it holds as github-ci-none and dispatches no
# more (never spins); once a run starts and goes green the build ends built. The test log has every CI move.
PR_ = sys.modules[PV.__name__ + ".prci"]
check([PR_.classify(x) for x in (
    "! [remote rejected] HEAD -> b (pre-receive hook declined)", "remote: error: GH001: Large files detected", "HTTP 401: Bad credentials (https://api.github.com/graphql)",
    "fatal: could not read Username for 'https://github.com': terminal prompts disabled", "API rate limit exceeded for installation ID 1 (HTTP 403)",
    "error connecting to api.github.com", "HTTP 502: Bad Gateway", "fatal: unable to access 'https://github.com/o/r/': Could not resolve host: github.com",
    "a pull request for branch \"x\" into branch \"main\" already exists")]
    == ["refused", "refused", "auth", "auth", "rate", "net", "net", "net", "gh"], "prci.classify names the kind of GitHub trouble from what gh or git said")
os.environ.update(STUB_HOLD="1", STUB_EXIT="0", STUB_TOUCH="g.py", GH_PR_URL="https://github.com/o/r/pull/120", GH_RUNS="[]", GH_PR_LIST="[]",
                  GH_PR_CREATE_ERR="", GH_DISPATCH_EXIT="0")
gb = bs("POST", "add", {"title": "GitHub trouble drill", "steps": ["edit g"]})["item"]
bs("POST", "step-edit", {"id": gb["id"], "step": gb["steps"][0]["id"], "patch": {"files": ["g.py"]}})
bs("POST", "send", {"id": gb["id"], "to": "queued", "lane": "test"})
gn, gbr, gw = f"pv1-{gb['id']}", f"claude/pv1-{gb['id']}", TMP / "pv1/worktrees" / gb["id"]
ORG = TMP / "origin.git"
gh0 = (HD / "gh.log").read_text()
o = DR.drive(PV, lane="test")
check(any("run-step started" in d for d in o["did"]), f"github drill pass 1: its step runs in the test lane ({o['did']})")
hook = ORG / "hooks/pre-receive"
hook.write_text("#!/bin/sh\necho 'error: GH006: Protected branch update failed.' >&2\nexit 1\n")
hook.chmod(0o755)
(HD / f"go-{gn}-{gb['steps'][0]['id']}").touch()
wait_end(f"{gn}-{gb['steps'][0]['id']}")
n_launch = (HD / "launches").read_text().split().count(f"{gn}-{gb['steps'][0]['id']}")
for k in (1, 2):
    o = DR.drive(PV, lane="test")
    it = item(gb["id"])
    st = [x for x in o["stuck"] if x["id"] == gb["id"]]
    check(it["status"] == "building" and it["steps"][0]["status"] == "done" and st and st[0]["reason"] == "github-refused"
          and "open-pr" in st[0]["why"] and "GH006" in st[0]["why"] and "nothing is force-pushed" in st[0]["doing"],
          f"github drill: push refused (pass {k}): the build holds the line as github-refused, says why and that nothing is forced ({st})")
log = (HD / "gh.log").read_text()[len(gh0):]
check("pr create" not in log and sh("--git-dir", str(ORG), "branch", "--list", gbr) == "" and not it["build"].get("pr")
      and (HD / "launches").read_text().split().count(f"{gn}-{gb['steps'][0]['id']}") == n_launch,
      "github drill: a refused push opens no PR, leaves nothing on origin, fails nothing and re-runs no step")
hook.unlink()
os.environ["GH_PR_CREATE_ERR"] = "error connecting to api.github.com"
o = DR.drive(PV, lane="test")
st = [x for x in o["stuck"] if x["id"] == gb["id"]]
check(item(gb["id"])["status"] == "building" and st and st[0]["reason"] == "github-net" and "GitHub did not answer" in st[0]["doing"]
      and sh("--git-dir", str(ORG), "rev-parse", f"refs/heads/{gbr}") == sh("rev-parse", "HEAD", cwd=gw),
      f"github drill: the push goes through once allowed; gh pr create gets no answer: github-net, the branch is pushed, nothing fails ({st})")
os.environ.update(GH_PR_CREATE_ERR=f'a pull request for branch "{gbr}" into branch "main" already exists:\nhttps://github.com/o/r/pull/120',
                  GH_PR_LIST=json.dumps([{"number": 120, "url": "https://github.com/o/r/pull/120"}]), GH_DISPATCH_EXIT="1")
o = DR.drive(PV, lane="test")
it = item(gb["id"])
log = (HD / "gh.log").read_text()[len(gh0):]
check(it["status"] == "testing" and it["build"]["pr"]["number"] == 120 and log.count("pr create") == 2 and f"pr list --head {gbr} --base main --state open" in log
      and "found open" in it["history"][-1].get("why", "") and "CI dispatch failed" in it["history"][-1].get("why", "") and not o["stuck"],
      f"github drill: the PR GitHub made while the answer was lost is found and kept (#120), never a second one; the failed dispatch is said ({it['history'][-1].get('why')})")
gh_head = sh("rev-parse", "HEAD", cwd=gw)
os.environ.update(GH_DISPATCH_EXIT="0", GH_PR_CREATE_ERR="", GH_PR_LIST="[]")
start_was, PV.CI_START_S = PV.CI_START_S, 1
disp = lambda: (HD / "gh.log").read_text()[len(gh0):].count(f"workflow run android.yml --ref {gbr}")  # noqa: E731
d0 = disp()
o = DR.drive(PV, lane="test")
check(disp() == d0 and not o["stuck"] and item(gb["id"])["build"]["ci"]["state"] == "pending", "github drill: no CI run yet, inside CI_START_S: it waits, dispatches nothing")
for k in (1, 2):
    time.sleep(1.2)
    o = DR.drive(PV, lane="test")
    it = item(gb["id"])
    check(disp() == d0 + k and it["build"]["ci"]["state"] == f"redispatched {k}" and it["status"] == "testing" and not o["stuck"]
          and any("check-ci" in d and f"dispatched again ({k} of {PV.CI_DISPATCHES})" in d for d in o["did"]),
          f"github drill: no CI run started: dispatched again ({k} of {PV.CI_DISPATCHES}), once per pass, recorded on the build ({o['did']})")
for k in (1, 2):
    time.sleep(1.2)
    o = DR.drive(PV, lane="test")
    st = [x for x in o["stuck"] if x["id"] == gb["id"]]
    check(disp() == d0 + 2 and item(gb["id"])["status"] == "testing" and st and st[0]["reason"] == "github-ci-none"
          and f"dispatched again {PV.CI_DISPATCHES} times" in st[0]["why"] and "Actions may be off" in st[0]["doing"],
          f"github drill: CI never started after {PV.CI_DISPATCHES} re-dispatches: it holds as github-ci-none, dispatches no more (pass {k}), fails nothing ({st})")
n_raised = len(RAISED)
DRV.tell({"stuck": st}, T[0] + 50_000)
al = [r for r in RAISED[n_raised:] if r["key"] == f"pipeline-v1:stuck:{gb['id']}:github-ci-none"]
check(len(al) == 1 and "Actions may be off" in al[0]["body"], f"github drill: on the live line that is one alert per build and kind, saying what to do ({al})")
DRV.tell({"stuck": []}, T[0] + 50_100)
os.environ["GH_RUNS"] = json.dumps([{"databaseId": 121, "status": "completed", "conclusion": "success", "url": "https://ci/121", "headSha": gh_head}])
o = DR.drive(PV, lane="test")
it = item(gb["id"])
check(it["status"] == "built" and it["build"]["ci"]["state"] == "success" and not o["stuck"] and disp() == d0 + 2,
      f"github drill: a run starts at last and goes green: the build ends built by itself ({o['did']})")
log = (HD / "gh.log").read_text()[len(gh0):]
check(not re.search(r"push --force|push -f|--admin|pr close|--delete", log), "github drill: nothing force-pushed, closed or deleted anywhere")
run = bs("GET", f"test-log/{gb['id']}-r1")["run"]
cis = [e["data"].get("state") for e in run["events"] if e["kind"] == "ci"]
check(run["state"] == "built" and cis[-3:] == ["redispatched 1", "redispatched 2", "success"] and [e["data"]["to"] for e in run["events"] if e["kind"] == "status"][-2:] == ["testing", "built"],
      f"github drill: the test log has the PR, every re-dispatch and the green run, and ends built ({cis})")
check(bs("GET", "state")["testControl"]["active"] == 0, "github drill: built frees the test lane's slot")
PV.CI_START_S = start_was
os.environ.update(STUB_HOLD="", STUB_TOUCH="m.py", GH_RUNS="[]", GH_PR_LIST="[]", GH_PR_CREATE_ERR="", GH_DISPATCH_EXIT="0")

# 6s2. the long-description drill (Dec 25 2026): GitHub refuses a PR description over 65536 characters, and the stub gh
# does the same (GH_BODY_MAX moves its limit, for a GitHub that counts differently from us). A fix that touches 25000
# files still opens its PR: the description lists the first 100 files and says how many more. Any other description
# over the limit is cut below it before gh reads it. When GitHub still refuses the body as too long, the create is tried
# once more in the same call with the short description; a second refusal is raised (2 creates, never a loop), another
# kind of failure is not retried, and a PR that already exists is kept. Then by the driver alone: a build whose PR
# description is refused pass after pass fails nothing and re-runs nothing, holds the line under one reason, and three
# passes with the same error are one alert (not one per pass) that says why, pushed once when it is 15 min old.
creates = lambda br: (HD / "gh.log").read_text().count(f"pr create --head {br} ")  # noqa: E731
BW = TMP / "big-fix"
sh("clone", "-q", str(ORG), str(BW))
big = {"id": "p-big", "title": "Big fix", "build": {"pr": {"number": 140}}}
sh("checkout", "-q", "-b", "claude/pv1-p-big", cwd=BW)
(BW / "seed.py").write_text("seed\n"); sh("add", "-A", cwd=BW); sh("commit", "-qm", "build", cwd=BW)
sh("push", "-q", "origin", "HEAD:refs/heads/claude/pv1-p-big", cwd=BW)
bsince = sh("rev-parse", "HEAD", cwd=BW)
sh("checkout", "-q", "-b", "fix1", cwd=BW)
for dn in range(250):
    (BW / "gen" / f"d{dn:03d}").mkdir(parents=True)
    for fn in range(100):
        (BW / "gen" / f"d{dn:03d}" / f"f{fn:03d}.py").write_text(f"{dn} {fn}\n")
every = "\n".join(f"- `gen/d{dn:03d}/f{fn:03d}.py`" for dn in range(250) for fn in range(100)) + "\n"
raw = TMP / "raw-body.md"
raw.write_text(every)
try:
    PR_._run([PR_.gh(), "pr", "create", "--head", "raw-list", "--base", "main", "--title", "t", "--body-file", str(raw)], BW)
    check(False, "long description: the stub gh refuses a body over GitHub's limit")
except PR_.GitHubTrouble as ex:
    check(len(every) > 65536 and PR_.TOO_LONG_RE.search(str(ex)) and ex.kind == "gh",
          f"long description: 25000 file lines are {len(every)} characters and GitHub (the stub gh) refuses them as too long ({ex})")
os.environ["GH_PR_URL"] = "https://github.com/o/r/pull/141"
bf = TMP / "big-fix-body.md"
r = PR_.open_fix_pr(big, 1, BW, bsince, bf)
body = bf.read_text()
check(r["number"] == 141 and len(r["touches"]) == 25000 and r["committed"] and "25000 files" in r["note"] and "opened" in r["note"]
      and creates("claude/pv1-p-big-fix1") == 1 and sh("--git-dir", str(ORG), "rev-parse", "refs/heads/claude/pv1-p-big-fix1") == sh("rev-parse", "HEAD", cwd=BW),
      f"long description: a fix that touches 25000 files opens its PR, in one create, with every file still counted ({r['note']})")
check(len(body) < 65536 and body.count("\n- `gen/") == PR_.FILES_MAX == 100 and "- … and 24900 more files" in body and "- `gen/d000/f099.py`" in body
      and "gen/d001/f000.py" not in body and "Fix attempt 1 for build `p-big` (PR #140)" in body and "Generated with" in body,
      f"long description: the fix PR lists the first 100 files, then says how many more ({len(body)} characters)")
check(PR_.file_lines(["a", "b"]) == ["- `a`", "- `b`"] and PR_.file_lines(["a", "b", "c"], 2)[-1] == "- … and 1 more file" and PR_.cap_body("short\n") == "short\n",
      "long description: a short list and a short text are left as they are")
huge = "\n".join(f"{n}. a step whose result says a lot: " + "words " * 30 for n in range(1, 1200)) + "\n"
bf.write_text(huge)
got = PR_.create_pr("claude/pv1-p-huge", "main", "Huge", bf, BW)
body = bf.read_text()
check(got == (141, "https://github.com/o/r/pull/141", True) and len(huge) > 65536 and len(body) <= PR_.BODY_MAX < 65536 and body.endswith(PR_.CUT_NOTE)
      and body.startswith(huge[:5000]) and body[:-len(PR_.CUT_NOTE)].endswith("words") and creates("claude/pv1-p-huge") == 1,
      f"long description: any description over the limit ({len(huge)} characters) is cut below it at a line end, says so, and the PR opens in one create ({len(body)})")
# GitHub still says too long (it counts differently): once more with the short description, in the same call
mid = "\n".join(f"{n}. step {n}: " + "words " * 20 for n in range(1, 120)) + "\n"
bf.write_text(mid)
os.environ.update(GH_BODY_MAX="3000", GH_PR_URL="https://github.com/o/r/pull/142")
got = PR_.create_pr("claude/pv1-p-short", "main", "Short", bf, BW)
body = bf.read_text()
check(PR_.SHORT_MAX < 3000 < len(mid) < PR_.BODY_MAX and got == (142, "https://github.com/o/r/pull/142", True) and creates("claude/pv1-p-short") == 2
      and len(body) <= PR_.SHORT_MAX and body.endswith(PR_.SHORT_NOTE) and body.startswith("1. step 1: words") and body[:-len(PR_.SHORT_NOTE)].endswith("words"),
      f"long description: a body GitHub still refuses as too long falls back to the short one in the same call (2 creates, {len(body)} characters), and the PR opens")
bf.write_text(mid)
os.environ["GH_BODY_MAX"] = "10"
try:
    PR_.create_pr("claude/pv1-p-never", "main", "Never", bf, BW)
    check(False, "long description: a short description refused too is raised")
except PR_.GitHubTrouble as ex:
    check(creates("claude/pv1-p-never") == 2 and PR_.TOO_LONG_RE.search(str(ex)) and ex.kind == "gh" and len(bf.read_text()) <= PR_.SHORT_MAX,
          f"long description: the short one refused as well is raised as it is after 2 creates (once, never a loop) ({ex})")
bf.write_text(mid)
os.environ.update(GH_PR_LIST=json.dumps([{"number": 143, "url": "https://github.com/o/r/pull/143"}]))
got = PR_.create_pr("claude/pv1-p-there", "main", "There", bf, BW)
check(got == (143, "https://github.com/o/r/pull/143", False) and creates("claude/pv1-p-there") == 1 and bf.read_text() == mid,
      "long description: a refused create whose PR is already open keeps that PR (no second create, the body is left alone)")
os.environ.update(GH_PR_LIST="[]", GH_BODY_MAX="", GH_PR_CREATE_ERR="HTTP 502: Bad Gateway")
try:
    PR_.create_pr("claude/pv1-p-502", "main", "Down", bf, BW)
    check(False, "long description: another kind of failure is raised")
except PR_.GitHubTrouble as ex:
    check(creates("claude/pv1-p-502") == 1 and ex.kind == "net" and bf.read_text() == mid, f"long description: another kind of failure is not retried and the body is left alone ({ex})")
os.environ.update(GH_PR_CREATE_ERR="", STUB_HOLD="", STUB_EXIT="0", STUB_TOUCH="k.py", GH_PR_URL="https://github.com/o/r/pull/145", GH_RUNS="[]", GH_BODY_MAX="10")
# the driver alone: the same error pass after pass
kb = bs("POST", "add", {"title": "Long description drill", "steps": ["edit k"]})["item"]
ks = kb["steps"][0]["id"]
bs("POST", "step-edit", {"id": kb["id"], "step": ks, "patch": {"files": ["k.py"]}})
bs("POST", "send", {"id": kb["id"], "to": "queued", "lane": "test"})
kn, kbr, kkey = f"pv1-{kb['id']}-{ks}", f"claude/pv1-{kb['id']}", f"pipeline-v1:stuck:{kb['id']}:github-gh"
o = DR.drive(PV, lane="test")
check(any("run-step started" in d for d in o["did"]), f"long description drill: its step runs in the test lane ({o['did']})")
wait_end(kn)
DR.drive(PV, lane="test")
c0 = creates(kbr)
phone_was = dict(PHONE)
PHONE.update(online=True, lastSeenAt="")
T[0] += 100_000
n_raised, n_hub = len(RAISED), len(HUB)
for k in (1, 2, 3):
    o = DR.drive(PV, lane="test")
    it = item(kb["id"])
    st = [{f: v for f, v in x.items() if f != "since"} for x in o["stuck"] if x["id"] == kb["id"]]
    check(it["status"] == "building" and it["steps"][0]["status"] == "done" and not it["build"].get("pr") and len(st) == 1 and st[0]["reason"] == "github-gh"
          and "open-pr" in st[0]["why"] and "too long" in st[0]["why"] and "tries again every pass" in st[0]["doing"] and creates(kbr) == c0 + 2 * k,
          f"long description drill: the same refusal (pass {k}): the build holds the line as github-gh and says why; 2 creates a pass, nothing fails ({st})")
    T[0] += 120
    DRV.tell({"stuck": st}, T[0])
al = [x for x in RAISED[n_raised:] if x["key"] == kkey]
check(len(al) == 1 and al[0]["severity"] == "info" and al[0]["to"] == ["bell"] and "too long" in al[0]["body"] and "tries again every pass" in al[0]["body"]
      and len([x for x in ITEMS if x["key"] == kkey]) == 1 and (HD / "launches").read_text().split().count(kn) == 1,
      f"long description drill: the same error 3 passes in a row is one alert with the reason, not one per pass, and no step is re-run ({[(x['severity'], x['to']) for x in al]})")
T[0] += DRV.STUCK_ALERT_S
for k in (4, 5):
    DRV.tell({"stuck": st}, T[0] + 120 * k)
al = [x for x in RAISED[n_raised:] if x["key"] == kkey]
loud = [x for x in al if set(x["to"]) - {"bell"}]
check(len(al) == 2 and len(loud) == 1 and loud[0]["severity"] == "error" and {"ntfy", "webpush"} <= set(loud[0]["to"]) and "too long" in loud[0]["body"]
      and len(HUB) == n_hub, f"long description drill: still the same error 15 min on = one notification on every channel, once, with the reason ({[(x['severity'], x['to']) for x in al]})")
os.environ["GH_BODY_MAX"] = ""
o = DR.drive(PV, lane="test")
it = item(kb["id"])
DRV.tell({"stuck": [x for x in o["stuck"] if x["id"] == kb["id"]]}, T[0] + 1000)
check(it["status"] == "testing" and it["build"]["pr"]["number"] == 145 and creates(kbr) == c0 + 7 and not o["stuck"]
      and next(x for x in ITEMS if x["key"] == kkey)["resolved"],
      f"long description drill: once GitHub takes the description the PR opens by itself (#145) and the alert resolves ({it['history'][-1].get('why')})")
os.environ["GH_RUNS"] = json.dumps([{"databaseId": 146, "status": "completed", "conclusion": "success", "url": "https://ci/146", "headSha": sh("rev-parse", "HEAD", cwd=TMP / "pv1/worktrees" / kb["id"])}])
o = DR.drive(PV, lane="test")
check(item(kb["id"])["status"] == "built" and not o["stuck"] and bs("GET", "state")["testControl"]["active"] == 0,
      f"long description drill: CI goes green and the build ends built; the test lane's slot is free ({o['did']})")
PHONE.clear(); PHONE.update(phone_was)
os.environ.update(STUB_HOLD="", STUB_TOUCH="m.py", GH_RUNS="[]", GH_PR_LIST="[]", GH_PR_CREATE_ERR="", GH_DISPATCH_EXIT="0", GH_BODY_MAX="")

# 6t. the pause and queue-full drill (Dec 18 2026): a two-step test build holds the test lane's one slot while two more
# test builds wait in its queue. At the cap the queue is full: pass after pass nothing is taken, the queued builds never
# move, and split-next says why (full). Then the lane is paused in the middle of the build, while step 1 runs: step 1's
# run ends and is collected (done), but step 2 is not launched, no PR is opened, nothing is re-run and nothing fails;
# every starting piece is refused with the pause's why, and the live line is never paused. On resume the next pass
# launches step 2 (each step ran exactly once), the build goes on to its PR, CI green and built, and only then is the
# next queued test build taken; the third still waits. The test log has the whole run.
os.environ.update(STUB_HOLD="1", STUB_EXIT="0", STUB_TOUCH="w.py", GH_PR_URL="https://github.com/o/r/pull/130", GH_RUNS="[]")
pb = bs("POST", "add", {"title": "Pause drill", "steps": ["edit w", "edit w and x"]})["item"]
ps1, ps2 = [x["id"] for x in pb["steps"]]
bs("POST", "step-edit", {"id": pb["id"], "step": ps1, "patch": {"files": ["w.py"]}})
bs("POST", "step-edit", {"id": pb["id"], "step": ps2, "patch": {"files": ["w.py", "x.py"]}})
bs("POST", "send", {"id": pb["id"], "to": "queued", "lane": "test"})
qs = []
for t, f in (("Queued behind the pause drill", "q1.py"), ("Third in the test lane", "q2.py")):
    q = bs("POST", "add", {"title": t, "steps": [f"edit {f}"]})["item"]
    bs("POST", "step-edit", {"id": q["id"], "step": q["steps"][0]["id"], "patch": {"files": [f]}})
    bs("POST", "send", {"id": q["id"], "to": "queued", "lane": "test"})
    qs.append(q["id"])
pn, pw = f"pv1-{pb['id']}", TMP / "pv1/worktrees" / pb["id"]
launched = lambda prefix: [x for x in (HD / "launches").read_text().split() if x.startswith(prefix)]  # noqa: E731
o = DR.drive(PV, lane="test")
it = item(pb["id"])
check(it["status"] == "building" and [s["status"] for s in it["steps"]] == ["running", "todo"] and launched(pn) == [f"{pn}-{ps1}"]
      and [item(q)["status"] for q in qs] == ["queued", "queued"],
      f"pause drill pass 1: the head of the test lane is split and step 1 runs (step 2 is in the next group); the other two wait ({o['did']})")
tc = bs("GET", "state")["testControl"]
check(tc["cap"] == 1 and tc["active"] == 1 and tc["room"] == 0 and not tc["paused"], f"queue full: one test build holds the test lane's only slot ({tc})")
r = pv("split-next", {"dryRun": True, "lane": "test"})
check(r["took"] is None and r["note"] == "nothing to take: full (cap reached)" and bs("GET", "pipeline/next?lane=test&limit=5")["next"] == [],
      f"queue full: split-next takes nothing and says the cap is reached; pipeline/next hands out nothing, whatever the limit ({r['note']})")
q_was = [(item(q)["status"], item(q)["statusAt"], len(item(q)["history"])) for q in qs]
for k in (1, 2):
    o = DR.drive(PV, lane="test")
    check(not any("taken from the queue" in d for d in o["did"]) and [(item(q)["status"], item(q)["statusAt"], len(item(q)["history"])) for q in qs] == q_was
          and o["note"] == "1 of 1 running" and not o["stuck"],
          f"queue full (pass {k}): nothing is taken past the cap, the queued builds never move, nothing is stuck ({o['note']})")
bs("POST", "pipeline/pause", {"lane": "test", "why": "pause drill"})
(HD / f"go-{pn}-{ps1}").touch()  # step 1's run ends while the lane is paused
wait_end(f"{pn}-{ps1}")
os.environ["STUB_TOUCH"] = "x.py"
o = DR.drive(PV, lane="test")
it = item(pb["id"])
check(o["paused"] and o["note"] == "paused: pause drill" and it["status"] == "building" and [s["status"] for s in it["steps"]] == ["done", "todo"]
      and not any("run-step started" in d for d in o["did"]) and launched(pn) == [f"{pn}-{ps1}"],
      f"paused mid-build: step 1's ended run is still collected (done), step 2 is not launched ({o['did']})")
check(not (it.get("build") or {}).get("pr") and it["status"] != "failed" and not o["stuck"] and not o["events"],
      "paused mid-build: no PR is opened, nothing fails, nothing is stuck")
for k in (1, 2):
    o = DR.drive(PV, lane="test")
    check(o["did"] == [] and launched(pn) == [f"{pn}-{ps1}"] and [s["status"] for s in item(pb["id"])["steps"]] == ["done", "todo"]
          and [(item(q)["status"], item(q)["statusAt"], len(item(q)["history"])) for q in qs] == q_was,
          f"paused (pass {k}): nothing moves, nothing is launched or re-run, the queue stays put ({o['did']})")
r = pv("run-step", {"id": pb["id"], "lane": "test"})
check(r["state"] == "refused" and r["note"] == "paused: pause drill: no step starts" and pv("split-next", {"dryRun": True, "lane": "test"})["note"] == "nothing to take: paused: pause drill",
      f"paused: a starting piece called by hand is refused with the pause's why ({r['note']})")
check(not bs("GET", "pipeline/running")["control"]["paused"] and bs("GET", "state")["testControl"]["paused"], "pausing the test lane mid-build never pauses the live line")
bs("POST", "pipeline/resume", {"lane": "test"})
o = DR.drive(PV, lane="test")
it = item(pb["id"])
check(any("run-step started" in d for d in o["did"]) and [s["status"] for s in it["steps"]] == ["done", "running"] and launched(pn) == [f"{pn}-{ps1}", f"{pn}-{ps2}"]
      and [item(q)["status"] for q in qs] == ["queued", "queued"] and o["note"] == "1 of 1 running",
      f"resume: the next pass launches step 2 where the build stopped; each step ran once; the queue is still full ({o['did']})")
(HD / f"go-{pn}-{ps2}").touch()
wait_end(f"{pn}-{ps2}")
o = DR.drive(PV, lane="test")
it = item(pb["id"])
check(it["status"] == "testing" and it["build"]["pr"]["number"] == 130 and [s["status"] for s in it["steps"]] == ["done", "done"],
      f"resume: step 2 is collected and the PR is opened ({o['did']})")
os.environ.update(GH_RUNS=json.dumps([{"databaseId": 130, "status": "completed", "conclusion": "success", "url": "https://ci/130", "headSha": sh("rev-parse", "HEAD", cwd=pw)}]),
                  STUB_TOUCH="q1.py")
o = DR.drive(PV, lane="test")
check(item(pb["id"])["status"] == "built" and item(qs[0])["status"] == "building" and item(qs[1])["status"] == "queued"
      and any("taken from the queue" in d for d in o["did"]),
      f"queue full: the build ends built and frees the slot; the next queued test build is taken in the same pass, the third still waits ({o['did']})")
run = bs("GET", f"test-log/{pb['id']}-r1")["run"]
steps = [e for e in run["events"] if e["kind"] == "step"]
check(run["state"] == "built" and [e["data"]["to"] for e in run["events"] if e["kind"] == "status"] == ["splitting", "building", "testing", "built"]
      and [e["data"].get("status") for e in steps if e["data"].get("status") == "done"] == ["done", "done"],
      f"pause drill: the test log has the whole run, both steps done once, and ends built ({[e['kind'] for e in run['events']]})")
(HD / f"go-pv1-{qs[0]}-{item(qs[0])['steps'][0]['id']}").touch()
pv("give-up", {"id": qs[0], "why": "the drill is over", "lane": "test"})
bs("POST", "recall", {"id": qs[1]})
check(bs("GET", "state")["testControl"]["active"] == 0 and item(qs[1])["status"] == "planned", "pause drill: over, the test lane is empty again")
os.environ.update(STUB_HOLD="", STUB_TOUCH="m.py", GH_RUNS="[]")

# 6z. the emergency lane: an emergency at the head starts even while every slot is full or a stuck build holds the line
class _EmStudio:
    def __init__(self, head):
        self.head = head
    def next(self, n=1):
        return [self.head] if self.head else []
check(DR._emergency_head(_EmStudio({"id": "e", "emergency": True})) and not DR._emergency_head(_EmStudio({"id": "p", "emergency": False}))
      and not DR._emergency_head(_EmStudio(None)), "driver: knows when the build handed out next is an emergency send")
check('c.get("startable", c.get("room", 0)) > 0' in dsrc and "(not stuck or _emergency_head(s))" in dsrc,
      "driver: takes from the queue when anything may start (emergency lane included), and an emergency never waits behind a stuck build")


# the sandbox gate: builds that wait for Brett's answer are parked, not stuck, so the next build is still taken and built
class _GateStudio:
    def control(self):
        return {"paused": False, "startable": 1, "room": 1, "active": 2, "cap": 5}

    def running(self):
        return [{"id": "w1", "status": "built", "title": "Waiting one"}, {"id": "w2", "status": "built", "title": "Waiting two"}]

    def next(self, n=1):
        return []


class _GatePv:
    took = 0

    def studio(self):
        return _GateStudio()

    def land(self, bid):
        return {"ok": True, "id": bid, "state": "approval", "gate": "pending" if bid == "w1" else "queued", "note": f"{bid} waits at the sandbox gate"}

    def split_next(self):
        _GatePv.took += 1
        return {"ok": True, "took": "w3", "title": "Third", "note": "split into 1 group"} if _GatePv.took == 1 else {"ok": True, "state": "none"}


o = DR._drive(_GatePv(), None, "live")
check(any("Third: taken from the queue" in d for d in o["did"]) and [p_["gate"] for p_ in o["parked"]] == ["pending", "queued"] and not o["stuck"]
      and "2 waiting for Brett in the sandbox" in o["note"] and "stuck" not in o["note"],
      f"driver: two builds wait at the sandbox gate while a third is taken from the queue to be built: waiting holds nobody up ({o['note']})")

# 6t. the heavy-load throttle: every run slowed evenly, back to full speed when it clears, nothing stopped or killed
nices = {101: 0, 102: 0, 201: 0, 202: 5, 301: None}
runs = lambda: {"axf-pv1-a-s1": [101, 102], "axf-pv1-b-s1-fix1": [201, 202], "axf-pv1-c-s2": [301]}
def put(p, n):
    nices[p] = n
    return True
lim = {k: os.environ.pop(k, None) for k in ("AXF_PIPELINE_LOAD_HEAVY", "AXF_PIPELINE_LOAD_CLEAR", "AXF_PIPELINE_MEM_LOW", "AXF_PIPELINE_MEM_CLEAR")}
TH.ACTIVE = False
r = TH_CHECK({"load": 3.0, "cpus": 4, "perCpu": 0.75, "memAvailPct": 50.0}, runs, nices.get, put)
check(not r["on"] and nices == {101: 0, 102: 0, 201: 0, 202: 5, 301: None} and not TH.ACTIVE, "throttle: normal load touches nothing")
r = TH_CHECK({"load": 9.0, "cpus": 4, "perCpu": 2.25, "memAvailPct": 50.0}, runs, nices.get, put)
check(r["on"] and TH.ACTIVE and r["slowed"] == 4 and r["runs"] == 3 and {nices[p] for p in (101, 102, 201, 202)} == {TH.NICE} and nices[301] is None
      and "slowed evenly" in r["note"] and "nothing is stopped or killed" in r["note"], f"throttle: heavy load slows every run's processes to the same nice ({r['note']})")
TH.ACTIVE = False  # a restarted driver: the runs' own nice says the throttle was on
r = TH_CHECK({"load": 6.0, "cpus": 4, "perCpu": 1.5, "memAvailPct": 50.0}, runs, nices.get, put)
check(r["on"] and r["slowed"] == 0 and {nices[p] for p in (101, 102, 201, 202)} == {TH.NICE}, "throttle: between the lines it stays on (no flapping), read from the runs' nice")
r = TH_CHECK({"load": 4.0, "cpus": 4, "perCpu": 1.0, "memAvailPct": 50.0}, runs, nices.get, put)
check(not r["on"] and not TH.ACTIVE and r["restored"] == 4 and {nices[p] for p in (101, 102, 201, 202)} == {0} and "full speed" in r["note"],
      "throttle: once the load clears every run is back to full speed")
r = TH_CHECK({"load": 1.0, "cpus": 4, "perCpu": 0.25, "memAvailPct": 5.0}, runs, nices.get, put)
check(r["on"] and r["slowed"] == 4, "throttle: memory almost gone counts as heavy load too")
TH_CHECK({"load": 1.0, "cpus": 4, "perCpu": 0.25, "memAvailPct": 60.0}, runs, nices.get, put)
os.environ["AXF_PIPELINE_LOAD_HEAVY"] = "5"
check(not TH.heavy({"perCpu": 3.0, "memAvailPct": 60.0}, False) and TH.heavy({"perCpu": 5.0, "memAvailPct": 60.0}, False), "throttle: the heavy line can be set on the host")
for k, v in lim.items():
    os.environ.pop(k, None) if v is None else os.environ.update({k: v})
smp = TH.sample()
check(smp["cpus"] >= 1 and smp["perCpu"] >= 0 and (smp["memAvailPct"] is None or 0 <= smp["memAvailPct"] <= 100), "throttle: reads the host's load and memory")
tsrc = (HERE / "server/throttle.py").read_text()
check(not re.search(r"\bkill\b|SIGSTOP|SIGKILL|SIGTERM|os\.kill|kill-session|signal\.", tsrc) and "subprocess.run(" in tsrc,
      "throttle: never stops, pauses or kills a process (it only renices)")
TH.ACTIVE = False

# 6y. bad input never holds the line: a step with no brief and a Sonnet / Haiku model are refused before anything
#     starts (the step is failed with the reason, no try used, no run launched), the build is reported failed and the
#     queue moves on; an empty plan is failed straight from the queue. Build Studio itself never hands these out (it
#     writes every brief, drops other models and refuses to queue an empty plan), so a wrapper bends what it hands out.
BAD: dict[str, Any] = {}
RAW_STUDIO = PV.raw_studio


class _Bent:
    """build-studio@1 handing out bent copies of some builds (BAD: id -> fn(copy)); the store itself is untouched."""

    def __init__(self, s):
        self._s = s

    def _bend(self, xs):
        return [BAD[x["id"]](json.loads(json.dumps(x))) if x["id"] in BAD else x for x in xs]

    def next(self, *a, **k):
        return self._bend(self._s.next(*a, **k))

    def running(self, *a, **k):
        return self._bend(self._s.running(*a, **k))

    def __getattr__(self, name):
        return getattr(self._s, name)


def bent(fn):
    def edit(b):
        for x in b.get("steps") or []:
            fn(x)
        return b
    return edit


PV.raw_studio = lambda: _Bent(RAW_STUDIO())
bs("POST", "pipeline/cap", {"cap": 1, "why": "bad input drill"})
os.environ.update(STUB_EXIT="0", STUB_TOUCH="y.py", STUB_HOLD="")
n_launch = len((HD / "launches").read_text().split()) if (HD / "launches").exists() else 0
bad = {}
for key, title, fn in (("brief", "No brief", bent(lambda x: x.update(brief="  \n"))),
                       ("sonnet", "On Sonnet", bent(lambda x: x.update(model="sonnet"))),
                       ("haiku", "On Haiku", lambda b: {**b, "model": "claude-haiku-5-5"})):
    it = bs("POST", "add", {"title": title, "steps": ["edit z"]})["item"]
    bs("POST", "step-edit", {"id": it["id"], "step": it["steps"][0]["id"], "patch": {"files": ["z.py"]}})
    bs("POST", "send", {"id": it["id"], "to": "queued"})
    BAD[it["id"]], bad[key] = fn, it["id"]
emp = bs("POST", "add", {"title": "Empty plan", "steps": ["only"]})["item"]
bs("POST", "send", {"id": emp["id"], "to": "queued"})
BAD[emp["id"]] = lambda b: {**b, "steps": []}
nxt = bs("POST", "add", {"title": "After the bad ones", "steps": ["edit y"]})["item"]
bs("POST", "step-edit", {"id": nxt["id"], "step": nxt["steps"][0]["id"], "patch": {"files": ["y.py"]}})
bs("POST", "send", {"id": nxt["id"], "to": "queued"})
check(all(item(x)["status"] == "queued" for x in [*bad.values(), emp["id"], nxt["id"]]), "bad input drill: three bent builds, an empty plan and a good build are queued")

lp = None
try:
    PV.launcher.launch_plan({"id": "p-x", "steps": [{"id": "s1", "brief": ""}]}, "s1")
except ValueError as e:
    lp = str(e)
check(lp is not None and "has no brief" in lp, f"launch plan: a step with no brief is refused ({lp})")
for m in ("sonnet", "haiku", "claude-sonnet-5-5", "SONNET"):
    try:
        PV.launcher.launch_plan({"id": "p-x", "model": m, "steps": [{"id": "s1", "brief": "do it"}]}, "s1")
        check(False, f"launch plan: model {m} is refused")
    except ValueError as e:
        check("not allowed" in str(e) and "Opus or Fable only" in str(e), f"launch plan: model {m} is refused, never coerced ({e})")

# each bad build takes two rounds (refused, then reported failed) and a pass is bounded (PASSES rounds): a few passes
evs, dids, stuck_seen = [], [], []
for _ in range(4):
    o = DR.drive(PV)
    evs += o["events"]
    dids += o["did"]
    stuck_seen += [x["id"] for x in o["stuck"] if x["id"] in BAD]
    if item(nxt["id"])["status"] != "queued":
        break
ib = item(bad["brief"])
check(ib["status"] == "failed" and ib["steps"][0]["status"] == "failed" and "has no brief" in ib["steps"][0]["result"]
      and "No run started, no try used" in ib["steps"][0]["result"] and "has no brief" in ib["history"][-1].get("why", ""),
      f"no brief: the step is failed with the reason and the build is reported failed ({ib['steps'][0].get('result')})")
for key in ("sonnet", "haiku"):
    ix = item(bad[key])
    check(ix["status"] == "failed" and re.search(r"model '(sonnet|claude-haiku-5-5)' is not allowed \(Opus or Fable only", ix["steps"][0]["result"]) and key in ix["steps"][0]["result"] and "refused before it started" in ix["steps"][0]["result"],
          f"{key} model: refused before it started, the build is reported failed ({ix['steps'][0].get('result')})")
ie = item(emp["id"])
check(ie["status"] == "failed" and "the plan has no steps" in ie["history"][-1].get("why", "") and not ie.get("startedAt")
      and [h["to"] for h in ie["history"] if h.get("to")][-2:] == ["queued", "failed"],
      f"empty plan: failed straight from the queue, never split or started ({ie['history'][-1]}, {ie['status']})")
launched = (HD / "launches").read_text().split()[n_launch:] if (HD / "launches").exists() else []
check(not any(x.startswith(tuple(f"pv1-{i}" for i in [*bad.values(), emp["id"]])) for x in launched),
      f"bad input: no run was launched for any of them ({launched})")
check(item(nxt["id"])["status"] in ("building", "testing") and any(x.startswith(f"pv1-{nxt['id']}") for x in launched) and not stuck_seen,
      f"bad input: nothing held the line or was listed stuck; the good build behind them was taken and its step launched ({dids[-3:]}, {stuck_seen})")
check(sorted(e["id"] for e in evs if e["kind"] == "failed") == sorted([*bad.values(), emp["id"]]),
      "bad input: one failed event per bad build goes to the alert (never silent)")
check(any("failed from the queue" in d and "no steps" in d for d in dids) and sum("run-step failed" in d for d in dids) == 3
      and sum(": fail failed" in d and "refused before it started" in d for d in dids) == 3,
      f"bad input: the passes say what was refused and why ({[d for d in dids if 'failed' in d]})")
r = PV.split_next(dry_run=True)
check(r["took"] is None or r["took"] not in BAD, "bad input: a failed bad build is never taken again")
PV.raw_studio = RAW_STUDIO
BAD.clear()
pv("give-up", {"id": nxt["id"], "why": "bad input drill over"})

# 7. reports only, never starts by itself, never names Build Studio's folder
src = "".join((HERE / "server" / f).read_text() for f in ("__init__.py", "runner.py", "launcher.py", "prci.py", "fixer.py", "jam.py", "driver.py", "throttle.py"))
check(not re.search(r"\.load\(|\.change\(|data_store|data-store|axf_data", src), "server code never reads or writes a store (reports only)")
check(not re.search(r"\bthreading\b|\basyncio\.create_task|\bsched\b|while True|on_event|lifespan", src), "server code starts nothing by itself (no thread, task, loop or startup hook)")
check(not re.search(r"os\.system|os\.exec|os\.spawn|shell=True", src) and src.count("subprocess.run(") == 8 and 'subprocess.run(["tmux", "list-panes", "-s"' in src and "subprocess.run(argv, cwd=cwd" in src
      and 'subprocess.run(["node", str(w), *args]' in src and 'subprocess.run(["tmux", "list-sessions"' in src and 'subprocess.run(["tmux", "kill-session", "-t", f"={s}"]' in src
      and 'if argv[0] not in ("git", gh()):' in src and src.count("Popen(") == 1
      and 'subprocess.Popen(plan["argv"]' in src and 'subprocess.run(["git", "-C"' in src and "subprocess.run(argv," in src,
      "it runs only git, gh, the launch plan's argv (prepare = git, launch = the headless launcher) the worker accounts router and tmux (stopping a hung run's own session, listing the runs' processes to slow them), never a shell")
check(f'"{STUDIO_DIR.name}"' not in src and f"plugins/{STUDIO_DIR.name}" not in src, "server code never names Build Studio's folder (capabilities only)")
check(not re.search(r"sonnet|haiku|ANTHROPIC_API_KEY", src, re.I), "no Sonnet / Haiku / API-key anything")

print(f"\nPipeline v1: {'all ok' if not fails else f'{fails} failed'}")
sys.exit(1 if fails else 0)
