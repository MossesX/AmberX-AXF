"""Fill every step slot, proved across the files (Dec 30 2026, build p-3c090577).

    python3 apps/devconsole/plugins/pipeline/host/test_fill_slots.py      (exit 1 on a failure)

The whole thing together: the splitter's pass after the design (host/splitter.py), the runner plan (host/runner.py),
the host's step runs and passes (host/__init__.py, host/driver.py) and the real host/together.py, on a scratch git
repository. Only the Claude session of a step is a stand-in: a script that makes the step's change in the folder it is
started in and waits until the test lets it end. Build Studio is a small stand-in that keeps the step slots and
`noRounds` (its own model is proved in build-studio.test.ts). Fails when:
1. a design of 6 steps with no `after`, through the splitter's pass and plan_steps with 6 step slots, does not start
   all 6 at once (each in its own worktree)
2. a slow step holds a step that does not need it
3. two steps of one build that list the same file do not both start, each in its own worktree, or the file does not
   hold both changes once they are brought in; or, on a real conflict, the first step's work is not kept, the other is
   not joined on top of it by the short Fable run (a stand-in), or a step is built again
4. a "Prove it" step starts before every step before it is finished; a failed step lets a new one start or drops the
   running ones; more steps start than there are step slots; a build without `noRounds: true` no longer runs in rounds
5. runner.plan_steps and Build Studio's dueSteps (model.ts, run through tsx) start different steps for the same plans
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[4]
sys.path.insert(0, str(HERE.parent))

TMP = Path(tempfile.mkdtemp(prefix="pv-fill-slots-"))
ORIGIN, SCR, HD, PV1 = TMP / "origin.git", TMP / "scratch", TMP / "headless", TMP / "pv1"
sh = lambda *xs, cwd=None: subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *xs], cwd=cwd, capture_output=True, text=True, check=True).stdout.strip()  # noqa: E731
SHARED = 'TOP = "base"\n# one\n# two\n# three\n# four\nMID = "base"\n# five\n# six\n# seven\n# eight\nEND = "base"\n'
sh("init", "-q", "--bare", "-b", "main", str(ORIGIN))
sh("clone", "-q", str(ORIGIN), str(SCR))
for f in ("shared.py", "c.py", "d.py", "e.py", "f.py"):
    (SCR / f).write_text(SHARED if f == "shared.py" else f"{f[0].upper()} = 1\n")
sh("add", "-A", cwd=SCR); sh("commit", "-qm", "base", cwd=SCR); sh("push", "-q", "origin", "HEAD:main", cwd=SCR)  # noqa: E702
HD.mkdir()
stub = HD / "stub.sh"
# the stand-in for a step's Claude session (deploy/claude-headless.sh): it runs `do-<run name>.py` in the folder it was
# started in when the test wrote one (the step's change), else writes a file named after its run; then it waits until
# the test lets it end and writes the end line
stub.write_text("""#!/usr/bin/env bash
name="$2"
if [ -f "$AXF_HEADLESS_DIR/do-$name.py" ]; then python3 "$AXF_HEADLESS_DIR/do-$name.py"; else echo "by $name" > "made-$name.txt"; fi
echo "$name said: all fine" > "$6"; echo "$name" >> "$AXF_HEADLESS_DIR/launches"
while [ ! -f "$AXF_HEADLESS_DIR/go-$name" ]; do sleep 0.05; done
printf '{"event":"session-end","name":"%s","exit":0,"at":"%s"}\\n' "$name" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$AXF_HEADLESS_DIR/events.jsonl"
""")
ghs = HD / "gh.sh"
ghs.write_text("#!/usr/bin/env bash\nexit 0\n")
stub.chmod(0o755); ghs.chmod(0o755)  # noqa: E702
# the stand-in for the short Fable run that joins a file git could not (together.fable_run, AXF_PIPELINE_JOINER): it
# keeps the prompt, and answers with the file as git left it, each marked part holding both sides' lines
(HD / "joiner.py").write_text(
    "import sys\np = sys.stdin.read()\nopen(sys.argv[1], 'w').write(p)\n"
    "body = p[p.rfind('## The file as git left it'):].split('```\\n', 1)[1].rsplit('\\n```', 1)[0]\n"
    "out, side = [], ''\n"
    "for ln in body.split('\\n'):\n"
    "    if ln.startswith('<<<<<<<'): side = 'o'\n"
    "    elif side and ln.startswith('|||||||'): side = 'b'\n"
    "    elif side and ln.startswith('======='): side = 't'\n"
    "    elif side and ln.startswith('>>>>>>>'): side = ''\n"
    "    elif side != 'b': out.append(ln)\n"
    "print('\\n'.join(out))\n")
JOIN_CMD = f"{sys.executable} {HD / 'joiner.py'} {TMP / 'join-prompt.txt'}"
os.environ.update(
    AXF_PIPELINE_V1_DIR=str(PV1), AXF_PIPELINE_REPO=str(SCR), AXF_PIPELINE_HEADLESS=str(stub), AXF_HEADLESS_DIR=str(HD), AXF_PIPELINE_GH=str(ghs),
    AXF_PIPELINE_SPLITTER="off", AXF_PIPELINE_WORKERS="off", AXF_RULES_URL="off", AXF_PIPELINE_JOINER="off",
    AXF_PIPELINE_CLASHES=str(TMP / "clashes.json"), AXF_PIPELINE_WAKE="",
    GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@t")

import host as pv  # noqa: E402
from host import driver, splitter, together  # noqa: E402
from host.runner import plan_steps  # noqa: E402

fails = passed = 0


def check(ok, name: str, detail="") -> None:
    global fails, passed
    if ok:
        passed += 1
        return
    fails += 1
    print(f"  ✗ {name}" + (f"\n      {str(detail)[:900]}" if detail != "" else ""))


class Studio:
    """A stand-in Build Studio: builds and steps in memory, the step slots, `noRounds` kept on the build's record."""

    def __init__(self, slots: int = 6):
        self.items: dict[str, dict] = {}
        self.groups: dict[str, list[list[str]]] = {}
        self.slots = slots

    def add(self, bid: str, steps: list[dict], groups: list[list[str]] | None, no_rounds: bool) -> dict:
        it = {"id": bid, "title": f"Build {bid}", "status": "building", "steps": steps, "build": {}, **({"noRounds": True} if no_rounds else {})}
        self.items[bid], self.groups[bid] = it, groups or [[s["id"]] for s in steps]   # default: the worst case, every step alone
        return it

    def _used(self) -> int:
        return sum(1 for it in self.items.values() for st in it["steps"] if st.get("status") == "running")

    def next(self, limit: int = 1, lane: str = "live") -> list[dict]:
        return []

    def running(self, lane: str = "live") -> list[dict]:
        return [it for it in self.items.values() if it["status"] in ("splitting", "building")]

    def control(self, lane: str = "live") -> dict:
        used = self._used()
        return {"paused": False, "room": 1, "stepSlots": {"total": self.slots, "used": used, "free": self.slots - used}}

    def step_slots(self, item_id: str = "") -> dict:
        used = self._used()
        return {"total": self.slots, "used": used, "free": self.slots - used, "freeFor": self.slots - used}

    def parallel_groups(self, item_id: str) -> list[list[str]]:
        return self.groups[item_id]

    def report(self, rep: dict, by: str = "pipeline") -> dict:
        it = self.items[rep["id"]]
        if rep.get("status"):
            it["status"] = rep["status"]
        if rep.get("noRounds") is True:
            it["noRounds"] = True
        for sr in rep.get("steps") or []:
            st = next(x for x in it["steps"] if x["id"] == sr["id"])
            st.update({k: sr[k] for k in ("status", "result", "files", "after") if k in sr})
        return {"item": it}


def ready(x: dict) -> dict:
    """A step as Build Studio hands it to the pipeline."""
    return {"status": "todo", "text": "", "after": [], "files": [], "brief": f"Do step {x['id']}.", "model": "opus", **x,
            **({"filesFrom": "splitter"} if x.get("files") else {})}


def a_pass(bid: str, p=None) -> None:
    driver.advance(p or NO_PR, S.items[bid], False, time.time(), [], {})


def run_name(bid: str, sid: str) -> str:
    return together.run_base(bid, sid)


def change(bid: str, sid: str, old: str, new: str, n: int = 0) -> None:
    """What the stand-in session of a step (its n-th run after a clash) does: one edit to shared.py."""
    (HD / f"do-{together.run_base(bid, sid, n)}.py").write_text(
        f"from pathlib import Path\np = Path('shared.py')\np.write_text(p.read_text().replace({old!r}, {new!r}))\n")


def let_end(bid: str, sid: str) -> None:
    name = run_name(bid, sid)
    (HD / f"go-{name}").write_text("")
    for _ in range(400):
        f = HD / "events.jsonl"
        if f.exists() and f'"name":"{name}"' in f.read_text():
            return
        time.sleep(0.05)
    raise RuntimeError(f"the stand-in run {name} never ended")


def status(bid: str) -> dict[str, str]:
    return {st["id"]: st["status"] for st in S.items[bid]["steps"]}


def compiles(p: Path) -> bool:
    return subprocess.run([sys.executable, "-c", f"compile(open({str(p)!r}).read(), 'x', 'exec')"], capture_output=True).returncode == 0


S = Studio()
pv.use_studio(S)
NO_PR = types.SimpleNamespace(collect=pv.collect, next_steps=pv.next_steps, run_step=pv.run_step, fail_blocked=pv.fail_blocked, open_pr=lambda bid: {})
own = lambda bid, sid: together.step_dir(bid, sid).is_dir()  # noqa: E731
bwt = together.build_dir
NEW = {"noRounds": True}

try:
    # ── 1. 6 independent steps all start at once: the design, the splitter's pass, plan_steps, the host ─────────────
    def row(n: int, files: list[str], text: str = "") -> dict:
        return {"title": f"Part {n}", "text": text or f"Do part {n}.", "files": files, "dependsOn": [], "why": "its own part",
                "minutes": 10, "model": "Opus", "modelWhy": "plain code", "covers": ["pa"]}
    SIX = [row(1, ["shared.py"]), row(2, ["shared.py"]), row(3, ["c.py"], "Write c.py; it reads shared.py and d.py."),
           row(4, ["d.py"], "Then d.py. See step 1."), row(5, ["e.py"]), row(6, ["f.py"])]
    PLAN = {"id": "p-six", "title": "Six parts", "steps": [{"id": "pa", "title": "Six parts", "text": "Build the six parts."}]}

    def ask(prompt: str, _r: Path) -> tuple[str, str]:
        return (json.dumps({"steps": SIX}), "") if "Design the build steps for the plan below" in prompt else (json.dumps({"steps": []}), "")
    d = splitter.design(PLAN, SCR, 6, asker=ask)
    res = splitter.split({**PLAN, "steps": [{**x, "status": "todo"} for x in d["steps"]]}, SCR, asker=ask, keep=True)
    six = [ready({"id": x["id"], "title": f"Part {i}", "after": x["after"], "files": x["files"]}) for i, x in enumerate(res["steps"], 1)]
    check(d.get("by") == "fable" and len(six) == 6 and all(x["after"] == [] for x in six), "1: the splitter's pass keeps the design's 6 steps with no wait",
          [d.get("by"), [x["after"] for x in six]])
    p = plan_steps([[x["id"]] for x in six], six, NEW)
    check(p["state"] == "run" and p["run"] == [x["id"] for x in six], "1: plan_steps with 6 step slots starts all 6, none waits", p)
    A = "p-six"
    S.add(A, six, None, True)
    s1, s2 = six[0]["id"], six[1]["id"]
    change(A, s1, 'TOP = "base"', 'TOP = "step one"')   # two steps on one file, each its own part of it
    change(A, s2, 'END = "base"', 'END = "step two"')
    a_pass(A)
    check(set(status(A).values()) == {"running"} and S._used() == 6, "1: the host starts all 6 in one pass", status(A))
    check(all(own(A, x["id"]) for x in six), "1: each in a worktree of its own", sorted(p_.name for p_ in (PV1 / "worktrees").iterdir()))

    # ── 3. two steps on one file both started; once both are in, the file holds both changes ────────────────────────
    check('TOP = "step one"' in (together.step_dir(A, s1) / "shared.py").read_text() and 'END = "step two"' in (together.step_dir(A, s2) / "shared.py").read_text(),
          "3: two steps that list the same file both run, each changing its own worktree's copy")
    for x in reversed(six):   # the order they end in does not matter
        let_end(A, x["id"])
    a_pass(A)
    sp = (bwt(A) / "shared.py").read_text()
    check(set(status(A).values()) == {"done"} and not any(own(A, x["id"]) for x in six), "3: every step is in and no step worktree is left", status(A))
    check('TOP = "step one"' in sp and 'END = "step two"' in sp and compiles(bwt(A) / "shared.py"), "3: the shared file holds both steps' changes, and still compiles", sp)
    check(not together.clashes(s1) and not together.clashes(s2), "3: changes to different parts of one file are no clash")
    S.items[A]["status"] = "testing"

    # ── 3b. a real conflict: the first step's work is kept, the other is joined on top of it, never built again ──────
    C = "p-clash"
    S.add(C, [ready({"id": "k1", "files": ["shared.py"]}), ready({"id": "k2", "files": ["shared.py"]})], None, True)
    change(C, "k1", 'MID = "base"', 'MID = "k1"')
    change(C, "k2", 'MID = "base"', 'MID = "k2"')
    change(C, "k2", 'MID = "k1"\n', 'MID = "k1"\nK2 = "rebuilt"\n', n=1)   # what a re-run would do, were one made
    a_pass(C)
    check(status(C) == {"k1": "running", "k2": "running"} and own(C, "k1") and own(C, "k2"), "3b: two steps on the same line both start, each in its own worktree", status(C))
    let_end(C, "k1")
    a_pass(C)
    let_end(C, "k2")
    k1_in = sh("rev-parse", "refs/heads/" + together.build_branch(C), cwd=SCR)
    os.environ["AXF_PIPELINE_JOINER"] = JOIN_CMD   # the short Fable run that joins the file is a stand-in
    try:
        for _ in range(15):   # the put-in runs in the background; a pass never waits for it long
            a_pass(C)
            if status(C)["k2"] != "running":
                break
            time.sleep(0.3)
    finally:
        os.environ["AXF_PIPELINE_JOINER"] = "off"
    sp = (bwt(C) / "shared.py").read_text()
    launched = (HD / "launches").read_text().split()
    check(status(C) == {"k1": "done", "k2": "done"} and together.clashes("k2") == 0 and together.run_base(C, "k2", 1) not in launched
          and launched.count(run_name(C, "k2")) == 1 and (together.results("k2") or [{}])[-1].get("how") == "fable",
          "3b: the step that ended second clashed and was joined by the short Fable run, not built again", [status(C), together.results("k2")[-1:], launched])
    check('MID = "k1"' in sp and sh("merge-base", "--is-ancestor", k1_in, "refs/heads/" + together.build_branch(C), cwd=SCR) == "",
          "3b: the first step's work is kept in the build as it was", sp)
    check('MID = "k2"' in sp and 'K2 = "rebuilt"' not in sp and compiles(bwt(C) / "shared.py") and not own(C, "k2"),
          "3b: the other step's work is joined in too, never dropped, and the file still compiles", sp)
    check(together.clash_counts(C) == {"shared.py": 1} and S._used() == 0 and "Two steps of one build changed the same part of `shared.py`" in (TMP / "join-prompt.txt").read_text(),
          "3b: the clash is counted on its file, the Fable run was told what clashed, and both steps' slots are let go once they are in", [together.clash_counts(C), S._used()])
    S.items[C]["status"] = "testing"

    # ── 2 + 4. a slow step holds no one; "Prove it" waits for every step before it ──────────────────────────────────
    B = "p-slow"
    S.add(B, [ready({"id": "a"}), ready({"id": "b"}), ready({"id": "c", "after": ["b"]}), ready({"id": "p", "title": "Prove it: try it all"})], None, True)
    a_pass(B)
    check(status(B) == {"a": "running", "b": "running", "c": "todo", "p": "todo"}, "2: the steps that need nothing start; the ones that need a step wait", status(B))
    let_end(B, "b")
    a_pass(B)
    check(status(B) == {"a": "running", "b": "done", "c": "running", "p": "todo"}, "2: with step a still running, step c (which does not need it) starts", status(B))
    let_end(B, "c")
    a_pass(B)
    check(status(B)["p"] == "todo", "4: a \"Prove it\" step (no after list) waits while any step before it still runs", status(B))
    let_end(B, "a")
    a_pass(B)
    check(status(B) == {"a": "done", "b": "done", "c": "done", "p": "running"}, "4: once every step before it is done, it starts", status(B))
    let_end(B, "p")
    a_pass(B)
    check(pv.next_steps(B)["state"] == "all-done", "4: and the build is all done", pv.next_steps(B))
    S.items[B]["status"] = "testing"

    # ── 4. the slot limit is not passed ─────────────────────────────────────────────────────────────────────────────
    L = "p-slots"
    S.slots = 2
    S.add(L, [ready({"id": "l1"}), ready({"id": "l2"}), ready({"id": "l3"})], None, True)
    a_pass(L)
    check(status(L) == {"l1": "running", "l2": "running", "l3": "todo"} and S._used() == 2, "4: no more steps start than there are step slots", status(L))
    let_end(L, "l1")
    a_pass(L)
    check(status(L) == {"l1": "done", "l2": "running", "l3": "running"}, "4: the next starts as soon as a slot is free", status(L))
    for x in ("l2", "l3"):
        let_end(L, x)
    a_pass(L)
    S.items[L]["status"] = "testing"
    S.slots = 6

    # ── 4. a failed step: nothing new starts, the running ones finish ───────────────────────────────────────────────
    st_ = lambda sid, s="todo", after=None, title="": {"id": sid, "title": title or f"Step {sid}", "text": "", "status": s, "after": after or [], "files": []}  # noqa: E731
    p = plan_steps([["a"], ["b"], ["c"]], [st_("a", "failed"), st_("b", "running"), st_("c")], NEW)
    check(p["state"] == "blocked" and p["run"] == [] and p["running"] == ["b"] and p["failed"] == ["a"], "4: a failed step starts nothing new; the running one is left to finish", p)

    # ── 4. a build without noRounds: true finishes the old way ──────────────────────────────────────────────────────
    O = "p-old"
    S.add(O, [ready({"id": "o1", "files": ["c.py"]}), ready({"id": "o2", "files": ["c.py"]})], [["o1"], ["o2"]], False)
    a_pass(O)
    check(status(O) == {"o1": "running", "o2": "todo"} and not own(O, "o1"), "4: a build without noRounds runs in rounds, a step alone in its round in the build's worktree", status(O))
    let_end(O, "o1")
    a_pass(O)
    check(status(O) == {"o1": "done", "o2": "running"}, "4: its next round starts when the first is over", status(O))
    let_end(O, "o2")
    a_pass(O)
    check(set(status(O).values()) == {"done"}, "4: and it finishes", status(O))
    S.items[O]["status"] = "testing"

    # ── 5. agreement: runner.plan_steps and Build Studio's dueSteps start the same steps ────────────────────────────
    # the same sample plans as build-studio.test.ts ("agreement with runner.plan_steps")
    SAMPLES = [
        ("six independent", [st_(x) for x in "abcdef"]),
        ("a slow step", [st_("a", "running"), st_("b", "done"), st_("c", after=["b"]), st_("d", after=["a"]), st_("e")]),
        ("one file, no files", [{**st_("a"), "files": ["x.ts"]}, {**st_("b"), "files": ["x.ts"]}, st_("c")]),
        ("Prove it with no after", [st_("a", "done"), st_("b", "running"), st_("c"), st_("p", title="Prove it on a phone"), st_("z")]),
        ("Prove it, all before done", [st_("a", "done"), st_("b", "skipped"), st_("p", title="Prove it")]),
        ("a failed step", [st_("a", "failed"), st_("b", "running"), st_("c")]),
        ("an after naming no step", [st_("a", after=["nobody"]), st_("b", after=["a"])]),
    ]
    py = {name: plan_steps([[s["id"]] for s in steps], steps, NEW)["run"] for name, steps in SAMPLES}
    script = (f"import * as M from {json.dumps(str(REPO / 'apps/devconsole/plugins/build-studio/model.ts'))};\n"
              "const samples = JSON.parse(process.argv[process.argv.length - 1]); const out = {};\n"
              "for (const [name, steps] of samples) {\n"
              "  const doc = M.openDoc(M.normalize({ items: [{ id: 'p-n', title: 'n', app: 'devconsole', status: 'building', noRounds: true, steps }] }), { cap: 2, stepSlots: 6 });\n"
              "  out[name] = M.dueSteps(M.find(doc, 'p-n')).filter((x) => (x.status || 'todo') === 'todo').map((x) => x.id);\n"
              "}\nconsole.log(JSON.stringify(out));\n")
    (TMP / "agree.mts").write_text(script)
    r = subprocess.run(["npx", "-y", "tsx", str(TMP / "agree.mts"), json.dumps(SAMPLES)], cwd=str(REPO), capture_output=True, text=True, timeout=180)
    ts = json.loads(r.stdout.strip().splitlines()[-1]) if r.returncode == 0 and r.stdout.strip() else None
    check(ts is not None, "5: model.ts ran through tsx", (r.stdout + r.stderr)[-900:])
    for name, _ in SAMPLES:
        check(ts is not None and ts.get(name) == py[name], f"5: runner.plan_steps and dueSteps start the same steps: {name}", [py[name], (ts or {}).get(name)])
finally:
    for it in S.items.values():   # let every stand-in run that is still held end
        for st in it["steps"]:
            for n in range(0, together.CLASH_MAX + 1):
                (HD / f"go-{together.run_base(it['id'], st['id'], n)}").write_text("")
    time.sleep(0.3)
    shutil.rmtree(TMP, ignore_errors=True)

print(f"host/test_fill_slots.py: {passed} passed, {fails} failed")
sys.exit(1 if fails else 0)
