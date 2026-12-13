#!/usr/bin/env python3
"""Self-test for Pipeline v1 (build-pipeline@1, splitter only), against the real Build Studio server part in process
(local data mode, a scratch store in a temp folder; never Brett's live plans):

- installing it swaps Build Studio's stub for this adapter (build-studio@1 → build-pipeline@1 lookup), accept / recall;
- split-next takes the head of the queue only when the brake allows (empty, paused, full), dry run reports nothing;
- a real split reports queued → splitting → building, with the parallel groups (shared files never in one group) in
  the note, and the history lines say who moved it;
- it only reports: its code never writes Build Studio's store or names Build Studio's folder, and never starts by
  itself (no timer, thread or loop).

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
name="$2"; printf '%s\\n' "$@" > "$AXF_HEADLESS_DIR/$name.argv"; cp "$4" "$AXF_HEADLESS_DIR/$name.brief"
printf '%s %s' "$AXF_JOB_KIND" "$AXF_SWITCH_BY" > "$AXF_HEADLESS_DIR/$name.kind"
for f in $STUB_TOUCH; do echo changed > "$f"; done
printf '{"event":"session-end","name":"%s","exit":%s,"at":"%s"}\\n' "$name" "${STUB_EXIT:-0}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$AXF_HEADLESS_DIR/events.jsonl"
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
check((HD / f"{r['name']}.kind").read_text() == "build-step pipeline", "a live step runs as job kind build-step (AXF_JOB_KIND), switched by the pipeline")
check(argv[:2] == ["--name", r["name"]] and "--model" in argv and argv[argv.index("--model") + 1] == "claude-opus-5-5", "the launcher got exactly the launch plan's argv (Opus by full id)")
check("Done means:" in (HD / f"{r['name']}.brief").read_text(), "the launcher got the step's brief file")
r = pv("collect", {})
st = item(d["id"])["steps"][0]
check(r["finished"] and r["finished"][0]["status"] == "done" and st["status"] == "done" and st.get("files") == ["m.py"], f"collect: the ended run is reported done with its files ({r.get('note')})")
check(pv("collect", {})["note"] == "no launched step is running", "collect: a reported step is not reported twice")
os.environ.update(STUB_TOUCH="n.py x.py", STUB_EXIT="1")
r = pv("run-step", {"id": d["id"]})
check(r["state"] == "started" and r["step"] == d2 and r["since"] != "", "run-step: group 2 runs once group 1 is done (same worktree, no second prepare)")
for _ in range(100):
    if f'"{r["name"]}"' in (HD / "events.jsonl").read_text():
        break
    time.sleep(0.1)
pv("collect", {"id": d["id"]})
st = item(d["id"])["steps"][1]
check(st["status"] == "failed" and "exit 1" in st.get("result", ""), f"collect: a run that ended non-zero is failed ({st.get('result')})")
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
                  STUB_EXIT="1", STUB_TOUCH="")
o = DR.drive(PV)
it = item(x["id"])
check(it["build"]["fixPrs"][-1]["state"] == "merged" and it["status"] == "landed" and it["build"]["merged"]["sha"] == "d" * 40,
      f"driver pass 5: fix PR green -> merged into the build's branch -> the build's CI green at that head -> built -> landing -> landed ({o['did']})")
check([h["to"] for h in it["history"] if h.get("to")][-4:] == ["testing", "built", "landing", "landed"] and o["events"] and o["events"][0]["kind"] == "landed" and o["events"][0]["id"] == x["id"],
      "driver: the history shows every move, and one landed event goes to the alert")
check(item(q2["id"])["status"] == "building" and item(q2["id"])["steps"][0]["status"] in ("running", "failed"),
      "driver: once the line is free the next queued build is taken in the same pass and its step runs (never skipped)")
wait_end(f"pv1-{q2['id']}-{q2['steps'][0]['id']}")
o = DR.drive(PV)
check(item(q2["id"])["status"] == "building" and o["stuck"] and o["stuck"][0]["id"] == q2["id"] and "failed" in o["stuck"][0]["why"],
      f"driver: a failed step holds the line and is reported stuck with why, never skipped ({o['stuck']})")
o = DR.drive(PV)
check(o["stuck"] and not o["did"], "driver: a stuck build stays stuck pass after pass (one alert key per build), nothing else is taken")
st = bs("GET", "pipeline/status")["pipeline"]
PV.driver_seen({**o, "host": "test"})
st = bs("GET", "pipeline/status")["pipeline"]
check(st["state"] == "stuck" and "holding the line" in st["note"], f"Build Studio's pipeline status shows the driver's pass and what is stuck ({st['note'][:120]})")
pv("give-up", {"id": q2["id"], "why": "drill"})
PV.driver_seen(DR.drive(PV))
st = bs("GET", "pipeline/status")["pipeline"]
check(st["state"] == "ready" and "last pass 0 min ago" in st["note"], f"after give-up the line is free: status ready ({st['note'][:120]})")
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

# 6k. the Tester lane on the live pipeline: lane builds only, its own slots, worktree, branch and run names, never a
#     PR or a landing; the live pause doesn't hold it and it never holds the live line
TS = sys.modules["axf_console_plugins.pipeline_v1_test.tester"]
tsrc = (HERE / "server/tester.py").read_text()
bs("POST", "pipeline/pause", {"why": "live only"})
os.environ.update(STUB_TOUCH="m.py", STUB_EXIT="0")
t1 = bs("POST", "add", {"title": "Try me", "steps": ["edit m"]})["item"]
bs("POST", "step-edit", {"id": t1["id"], "step": t1["steps"][0]["id"], "patch": {"files": ["m.py"]}})
bs("POST", "send", {"id": t1["id"], "to": "tester"})
t2 = bs("POST", "add", {"title": "Try me next", "steps": ["edit n"]})["item"]
bs("POST", "send", {"id": t2["id"], "to": "tester"})
lv = bs("POST", "add", {"title": "Live one", "steps": ["edit n"]})["item"]
bs("POST", "send", {"id": lv["id"], "to": "queued"})
o = DR.drive(PV)
tw = TMP / "pv1/tester/worktrees" / t1["id"]
tname = f"pv1t-{t1['id']}-{t1['steps'][0]['id']}"
it = item(t1["id"])
check(it["status"] == "tester" and it["build"]["tester"]["state"] == "running" and any(f"Tester Try me: step 1 started" in d for d in o["did"]),
      f"tester: the driver starts a Tester run on the lane's head and launches its step, even with the live pipeline paused ({o['tester']['note']})")
check(item(t2["id"])["build"].get("tester") is None and item(lv["id"])["status"] == "queued" and o["paused"] and not o["stuck"],
      "tester: one tester slot (the next lane build waits); the paused live queue is untouched and nothing is stuck")
check(tw.is_dir() and sh("rev-parse", "--abbrev-ref", "HEAD", cwd=tw) == f"claude/pv1t-{t1['id']}" and not (TMP / "pv1/worktrees" / t1["id"]).exists()
      and sh("rev-parse", f"refs/pv1t/{t1['id']}/start/{t1['steps'][0]['id']}", cwd=tw) == sh("rev-parse", "origin/main", cwd=tw),
      "tester: its own worktree and branch off origin/main (never the live worktree), the step's start kept under refs/pv1t/<build>/")
wait_end(tname)
check("Done means:" in (HD / f"{tname}.brief").read_text() and "claude-opus-5-5" in (HD / f"{tname}.argv").read_text(), "tester: the step ran with its brief through the same launcher and model policy")
tb = (HD / f"{tname}.brief").read_text()
check("As the Tester (Build Studio PIPELINE.md 2c)" in tb and f'tester-rule \'{{"build":"{t1["id"]}"' in tb and "tester-fix" in tb and "Never weaken or delete a test" in tb
      and "which test caused it" in tb and "Never merge or land it" in tb, "tester: every step's brief ends with what the Tester may do and never does (2c)")
check((HD / f"{tname}.kind").read_text() == "tester pipeline", "tester: the step runs as job kind tester (the Autofixer's place, renamed), never build-step")
os.environ.update(STUB_EXIT="1", STUB_TOUCH="")  # the next lane build's run (started in this pass) fails
o = DR.drive(PV)
it = item(t1["id"])
tpru = os.environ.get("GH_PR_URL") or "https://github.com/o/r/pull/77"
tprn = int(tpru.rsplit("/", 1)[1])
check(it["status"] == "tester" and it["build"]["tester"]["state"] == "passed" and f"PR #{tprn} opened" in it["build"]["tester"]["note"]
      and any(e["kind"] == "tester-passed" and e["id"] == t1["id"] for e in o["events"]),
      f"tester: every step done -> the run passed (status stays tester, one event for the alert) ({it['build']['tester']['note']})")
ghlog = (HD / "gh.log").read_text()
tbr = f"claude/pv1t-{t1['id']}"
check(not tw.exists() and sh("branch", "--list", tbr, cwd=SCR) and not it["build"].get("pr")
      and it["build"]["tester"].get("pr") == {"number": tprn, "url": tpru}
      and sh("--git-dir", str(TMP / "origin.git"), "rev-parse", f"refs/heads/{tbr}") == sh("rev-parse", tbr, cwd=SCR)
      and f"pr create --head {tbr} --base main --title Tester: Try me" in ghlog and f"workflow run android.yml --ref {tbr}" in ghlog,
      "tester: a passed run pushes its branch and opens one PR against main (kept as build.tester.pr, never the live PR); the worktree goes")
check(not any(l.startswith("pr merge") and tbr in l for l in ghlog.splitlines()) and "--force" not in ghlog, "tester: the Tester never merges its PR (no gh pr merge, no force push)")
check(item(t2["id"])["build"]["tester"]["state"] == "running" and (TMP / "pv1/tester/worktrees" / t2["id"]).is_dir(), "tester: the freed slot takes the next lane build in the same pass")
wait_end(f"pv1t-{t2['id']}-{t2['steps'][0]['id']}")
o = DR.drive(PV)
it2 = item(t2["id"])
check(it2["build"]["tester"]["state"] == "failed" and "step 1 failed" in it2["build"]["tester"]["note"] and not o["stuck"]
      and not sh("branch", "--list", f"claude/pv1t-{t2['id']}", cwd=SCR),
      f"tester: a failed step fails the run (named), never holds the live line; a failed run leaves no branch ({it2['build']['tester']['note']})")
rec1, rec2 = item(t1["id"])["build"]["testerRuns"][-1], it2["build"]["testerRuns"][-1]
check(rec1["state"] == "passed" and "claude/pv1t-" in rec1["planted"] and rec1["pr"] == {"number": tprn, "url": tpru} and rec1["ci"]["state"] == "dispatched"
      and any("started on" in x["what"] for x in rec1["pipeline"]) and any(x["what"].startswith("step ") and "done" in x["what"] for x in rec1["pipeline"])
      and rec1["logs"] and all(l.startswith("pv1t-") and l.endswith(".log") for l in rec1["logs"]) and rec1["endedAt"] and isinstance(rec1["seconds"], int),
      "tester record: what was planted, what the pipeline did, the run logs, the PR, its CI dispatch and the time")
check([(m["from"], m["to"]) for m in rec1["moves"] if m["what"] == "run"] == [("none", "running"), ("running", "passed")]
      and [(m["from"], m["to"]) for m in rec1["moves"] if m["what"].startswith("step ")] == [("todo", "running"), ("running", "done")]
      and [(m["from"], m["to"]) for m in rec2["moves"] if m["what"].startswith("step ")] == [("todo", "running"), ("running", "failed")]
      and rec2["state"] == "failed" and rec2["pr"] == {}, "tester record: the run's and each step's status moves, passed and failed")
bs("POST", "pipeline/resume", {})
lvd = DR.drive(PV)
check(item(lv["id"])["status"] in ("building", "testing") and item(t1["id"])["build"]["tester"]["state"] == "passed",
      "tester: with the live pipeline resumed the live build is taken; ended Tester runs are not started again by themselves")
bs("POST", "pipeline/report", {"id": lv["id"], "status": "failed", "note": "tester drill over"})
check(TS.has_lane(PV.studio()) and not TS.has_lane(object()) and TS.tester_pass(object(), 0, 1)["note"] == "Build Studio has no Tester lane",
      "tester: an older Build Studio without the lane means no Tester runs, never an error")
trsrc = (HERE / "server/prci.py").read_text().split("def open_tester_pr(")[1].split("\ndef ")[0]
check(not re.search(r'"merge"|\.land\(|\.report\(|\.next\(|\.running\(|open_pr\(|open_fix_pr\(|merge_fix\(', tsrc)
      and set(re.findall(r"prci\.\w+", tsrc)) == {"prci.open_tester_pr"} and not re.search(r'"merge"|--force', trsrc),
      "tester code never merges, lands, reports a live status or reads the live queue; its one PR call is prci.open_tester_pr (no merge, no force push)")

# 6l. what a Tester run may do (PIPELINE.md 2c): CI checks beyond its files, never a weakened or deleted test
G = TMP / "guard"
sh("init", "-q", "-b", "main", str(G))
(G / "framework/spec").mkdir(parents=True); (G / ".github/workflows").mkdir(parents=True); (G / "plug").mkdir()
(G / "plug/test.py").write_text("check(a, 'one')\ncheck(b, 'two')\nassert c\n")
(G / ".github/workflows/ci.yml").write_text("jobs:\n  a:\n    steps:\n      - run: node check-a.mjs\n")
(G / "framework/spec/conform-baseline.json").write_text('{"a": 3, "b": 2}\n')
(G / "framework/spec/check-old.mjs").write_text("assert(x)\n")
(G / "m.py").write_text("m\n")
sh("add", "-A", cwd=G); sh("commit", "-qm", "base", cwd=G)
gsince = sh("rev-parse", "HEAD", cwd=G)
gitem = {"id": "g1", "steps": [{"id": "s1", "files": ["m.py"]}]}
check(TS.weakened_tests(G, gsince) == [], "guard: an untouched tree weakens nothing")
(G / "m.py").write_text("m2\n")
(G / "framework/spec/check-new.mjs").write_text("assert(y)\n")
(G / "plug/test.py").write_text("check(a, 'one')\ncheck(b, 'two')\nassert c\ncheck(d, 'three')\n")
(G / ".github/workflows/ci.yml").write_text("jobs:\n  a:\n    steps:\n      - run: node check-a.mjs\n      - run: node check-new.mjs\n")
r = TS.finish(gitem, "s1", G, gsince, True, "", [])
check(r["steps"][0]["status"] == "failed" and r["outside"] == ["plug/test.py"],
      "guard: an existing test outside the step's list is still outside it (only new check files and workflow changes go beyond)")
sh("checkout", "-q", "--", "plug/test.py", cwd=G)
r = TS.finish(gitem, "s1", G, gsince, True, "", [])
check(r["steps"][0]["status"] == "done" and "CI checks added" in r["steps"][0]["result"] and "framework/spec/check-new.mjs" in r["steps"][0]["files"]
      and ".github/workflows/ci.yml" in r["steps"][0]["files"] and r["outside"] == [],
      f"guard: a new check file and a new workflow step may go beyond the step's files ({r['steps'][0]['result']})")
(G / "other.py").write_text("x\n")
r = TS.finish(gitem, "s1", G, gsince, True, "", [])
check(r["steps"][0]["status"] == "failed" and r["outside"] == ["other.py"], "guard: any other file outside the list still fails the step")
(G / "other.py").unlink()
(G / "plug/test.py").write_text("check(a, 'one')\nassert c\n")
check(TS.weakened_tests(G, gsince) == ["plug/test.py has 1 fewer check (3 → 2)"], "guard: a test with fewer checks is weakened")
r = TS.finish({"id": "g1", "steps": [{"id": "s1"}]}, "s1", G, gsince, True, "", [])
check(r["steps"][0]["status"] == "failed" and r["steps"][0]["result"].startswith("weakens or deletes a test: plug/test.py has 1 fewer check"),
      "guard: a step that weakens a test fails, even with no files list")
sh("checkout", "-q", "--", "plug/test.py", cwd=G)
(G / "framework/spec/check-old.mjs").unlink()
(G / ".github/workflows/ci.yml").write_text("jobs:\n  a:\n    steps:\n      - run: node check-new.mjs\n")
(G / "framework/spec/conform-baseline.json").write_text('{"a": 4, "b": 2}\n')
w = TS.weakened_tests(G, gsince)
check(w == ["takes 1 line out of .github/workflows/ci.yml", "raises framework/spec/conform-baseline.json (5 → 6)", "deletes framework/spec/check-old.mjs"]
      or sorted(w) == sorted(["takes 1 line out of .github/workflows/ci.yml", "raises framework/spec/conform-baseline.json (5 → 6)", "deletes framework/spec/check-old.mjs"]),
      f"guard: a deleted check, a workflow line taken out and a raised baseline are all caught ({w})")
sh("add", "-A", cwd=G); sh("commit", "-qm", "commit it", cwd=G)
check(len(TS.weakened_tests(G, gsince)) == 3, "guard: committing the change hides nothing (the diff is since the step's start)")
sh("mv", "plug/test.py", "plug/test_moved.py", cwd=G)
check("deletes plug/test.py" in TS.weakened_tests(G, gsince), "guard: a renamed test counts as deleted (renames are split)")
rs2 = DRV.RestStudio()
check([x["id"] for x in rs2.tester()][:2] == [t1["id"], t2["id"]] and "groups" in rs2.tester()[0] and isinstance(rs2.tester_next(1), list),
      "drive.py RestStudio: the Tester lane over REST (pipeline/tester)")
try:
    rs2.tester_report({"id": lv["id"], "state": "running"})
    check(False, "drive.py RestStudio: a Tester report off the lane is refused")
except DRV.Refused as e:
    check(e.code == 409, "drive.py RestStudio: a Tester report off the lane is refused (409)")
try:
    rs2.tester_rule({"build": t1["id"], "op": "add", "title": "X", "why": "w", "test": "t"})
    check(False, "drive.py RestStudio: a rule change from a build with no Tester run going is refused")
except DRV.Refused as e:
    check(e.code == 409, "drive.py RestStudio: tester-rule over REST, refused (409) when the build has no Tester run going")
try:
    rs2.tester_fix({"build": t1["id"], "title": "F", "steps": ["s"], "why": "w"})
    check(False, "drive.py RestStudio: a fix build with no test is refused")
except DRV.Refused as e:
    check(e.code in (400, 409), "drive.py RestStudio: tester-fix over REST, refused without a run going or a test")
check(DRV.tester_call("tester-rule", "not json") == 2 and DRV.tester_call("tester-fix", "[1]") == 2
      and DRV.tester_call("tester-rule", json.dumps({"build": t1["id"], "op": "add", "title": "X", "why": "w", "test": "t"})) == 1,
      "drive.py tester-rule / tester-fix: one JSON object, a refusal exits 1")
check("pipeline-v1:tester:" in (HERE / "notify.json").read_text() and "tester-passed" in drv, "notify.json declares the Tester run alert drive.py sends")

# 7. reports only, never starts by itself, never names Build Studio's folder
src = "".join((HERE / "server" / f).read_text() for f in ("__init__.py", "runner.py", "launcher.py", "prci.py", "fixer.py", "driver.py", "tester.py"))
check(not re.search(r"\.load\(|\.change\(|data_store|data-store|axf_data", src), "server code never reads or writes a store (reports only)")
check(not re.search(r"\bthreading\b|\basyncio\.create_task|\bsched\b|while True|on_event|lifespan", src), "server code starts nothing by itself (no thread, task, loop or startup hook)")
check(not re.search(r"os\.system|os\.exec|os\.spawn|shell=True", src) and src.count("subprocess.run(") == 3 and "subprocess.run(argv, cwd=cwd" in src
      and 'if argv[0] not in ("git", gh()):' in src and src.count("Popen(") == 1
      and 'subprocess.Popen(plan["argv"]' in src and 'subprocess.run(["git", "-C"' in src and "subprocess.run(argv," in src,
      "it runs only git, gh and the launch plan's argv (prepare = git, launch = the headless launcher), never a shell")
check(f'"{STUDIO_DIR.name}"' not in src and f"plugins/{STUDIO_DIR.name}" not in src, "server code never names Build Studio's folder (capabilities only)")
check(not re.search(r"sonnet|haiku|ANTHROPIC_API_KEY", src, re.I), "no Sonnet / Haiku / API-key anything")

print(f"\nPipeline v1: {'all ok' if not fails else f'{fails} failed'}")
sys.exit(1 if fails else 0)
