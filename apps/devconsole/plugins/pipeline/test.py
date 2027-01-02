#!/usr/bin/env python3
"""The new console's pipeline, end to end: the real host code (drive.py, host/) against the real Build Studio.

    python3 apps/devconsole/plugins/pipeline/test.py

What is real: Build Studio and the Pipeline plugin, loaded by the shell's own plugin loader in a console started for
this test (`pipeline.test.ts serve`, the store in memory), asked only through `POST /api/shell/run`; the host's
passes (`drive.one_pass`); git (a scratch repo with its own origin); the rules door's reader (deploy/rules-brief.mjs,
the framework's shipped defaults). What is stood in for: the headless launcher (a script that changes files and writes
the launcher's own end line) and `gh` (a script that answers from the environment). Nothing of the old console, of
axHub or of GitHub is asked, and no run of this host is touched.

Fails when:
- it does anything before it is switched on, with the driver off here, or while the old pipeline is still on
- it does not say hello on every pass, a report goes out without the driver's epoch, or one with an older epoch gets in
- the rules are not handed to Build Studio, or a step's brief does not carry them and the fence
- a build does not go queued → splitting → building → testing → built → landed by itself, or lands before Brett
  approved its commit in the sandbox
- THE JAM OF DEC 25 2026: a step retried twice, the build stopped, sent again, and its finished run is not picked up;
  retry markers survive a stop or a first try; a run with no brief, no log and no session is waited on
- files that came only with a merged branch are counted against a step's list, or a real stray file is not
- a step asked to stop is not stopped and reported failed
- a restart in the middle of a step loses the step, or a launch that was cut off holds the line
- a console that does not answer, or a second pass at the same time, breaks anything
- switching it off does not tell Build Studio, or the driver cannot be handed back afterwards
- WHERE A STEP RUNS (section 11: the real Build Studio and RunPod app, a made-up RunPod whose pods really commit and
  push): with VPS slots on anything changes, or Build Studio is not asked, told the end and handed the measurement;
  with RunPod slots on a step is started on the VPS, is sent to a pod before its start point is on GitHub, without
  its brief, branch or own keys, or a key shows up on the host; a finished pod step's branch is not brought back
  into the build (files, fence, merge, PR, main); a wait for RunPod (no limit, not answering, no keys) starts
  something, fails something or uses a try; Build Studio not answering sends a step to the VPS with the fallback
  off, or does not with it on; a pod dying makes its step done, failed or a try; a run that fails on its pod is not
  tried again; flipping the switch either way stops or moves a running step; pause, a person's Stop or a recall do
  not work on a pod step; fewer than fourteen steps run at once on RunPod when the slot limit allows more than 12;
  anything is left running, or kept, when it is over
"""
from __future__ import annotations

import importlib.util
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
TMP = Path(tempfile.mkdtemp(prefix="axf-devconsole-pipeline-test-"))
fails = 0
passed = 0


def check(ok, name: str, detail="") -> None:
    global fails, passed
    if ok:
        passed += 1
        return
    fails += 1
    print(f"  ✗ {name}" + (f"\n      {str(detail)[:900]}" if detail != "" else ""))


# ── the console (the real shell, Build Studio and the Pipeline plugin) ─────────────────────────────────────────────
console = subprocess.Popen(["npx", "-y", "tsx", str(HERE / "pipeline.test.ts"), "serve", "0"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, cwd=str(REPO),
                           start_new_session=True)   # its own process group: all of it is ended with the test, however the test ends


def _end_console() -> None:
    import signal
    try:
        os.killpg(console.pid, signal.SIGTERM)
    except (ProcessLookupError, PermissionError):
        pass


import atexit  # noqa: E402

atexit.register(_end_console)
line = ""
for _ in range(600):
    line = console.stdout.readline()
    if "pipeline test console:" in line or console.poll() is not None:
        break
m = re.search(r"http://127\.0\.0\.1:(\d+)", line)
if not m:
    print(f"the test console did not start: {line}{console.stdout.read() if console.poll() is not None else ''}")
    sys.exit(1)
URL = f"http://127.0.0.1:{m.group(1)}"


def http(method: str, path: str, body: dict | None = None) -> dict:
    req = urllib.request.Request(f"{URL}{path}", method=method, data=json.dumps(body).encode() if body is not None else None, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return json.loads(e.read() or b"{}")


def run(command: str, args: dict | None = None) -> dict:
    return http("POST", "/api/shell/run", {"command": command, "args": args or {}})


def bs(command: str, args: dict | None = None) -> dict:
    return run(f"build-studio.{command}", args)


def plan_of(i: str) -> dict:
    return bs("plan", {"id": i}).get("plan") or {}


def step_of(i: str, n: int = 0) -> dict:
    return plan_of(i)["steps"][n]


# ── the host: a scratch repo with an origin, a stand-in launcher and a stand-in gh ─────────────────────────────────
sh = lambda *xs, cwd=None: subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *xs], cwd=cwd, capture_output=True, text=True, check=True).stdout.strip()  # noqa: E731
ORIGIN, SCR, HD, PV1 = TMP / "origin.git", TMP / "scratch", TMP / "headless", TMP / "pv1"
sh("init", "-q", "--bare", "-b", "main", str(ORIGIN))
sh("clone", "-q", str(ORIGIN), str(SCR))
for f in ("m.py", "n.py", "o.py", "a.py", "b.py", "c.py", "d.py", "e.py", "f.py"):
    (SCR / f).write_text(f"{f}\n")
sh("add", "-A", cwd=SCR); sh("commit", "-qm", "base", cwd=SCR); sh("push", "-q", "origin", "HEAD:main", cwd=SCR)
HD.mkdir()
stub = HD / "stub.sh"
stub.write_text("""#!/usr/bin/env bash
# stand-in for deploy/claude-headless.sh: records its argv and brief, changes $STUB_TOUCH, runs $STUB_CMD, writes the end line.
# exit: the first line of $AXF_HEADLESS_DIR/exits when there is one (one line per launch), else $STUB_EXIT
name="$2"; printf '%s\\n' "$@" > "$AXF_HEADLESS_DIR/$name.argv"; cp "$4" "$AXF_HEADLESS_DIR/$name.brief"
q="$AXF_HEADLESS_DIR/exits"; ex="${STUB_EXIT:-0}"; if [ -s "$q" ]; then ex="$(head -1 "$q")"; sed -i 1d "$q"; fi
for f in $STUB_TOUCH; do echo "changed by $name" > "$f"; done
[ -n "$STUB_CMD" ] && eval "$STUB_CMD" >/dev/null 2>&1
echo "$name" >> "$AXF_HEADLESS_DIR/launches"
if [ "$ex" = 0 ]; then echo "$name said: all fine" > "$6"; else echo "$name said: boom, exit $ex" > "$6"; fi
while [ -n "$STUB_HOLD" ] && [ ! -f "$AXF_HEADLESS_DIR/go-$name" ]; do sleep 0.05; done   # held until the test lets it end
printf '{"event":"session-end","name":"%s","exit":%s,"at":"%s"}\\n' "$name" "$ex" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$AXF_HEADLESS_DIR/events.jsonl"
""")
ghs = HD / "gh.sh"
ghs.write_text("""#!/usr/bin/env bash
# stand-in for gh: logs its argv, answers from files the test writes ($AXF_HEADLESS_DIR/gh-*) or the environment
echo "$*" >> "$AXF_HEADLESS_DIR/gh.log"
f() { cat "$AXF_HEADLESS_DIR/gh-$1" 2>/dev/null || echo "$2"; }
case "$1 $2" in
  "pr create") n="$(cat "$AXF_HEADLESS_DIR/gh-pr-n" 2>/dev/null || echo 76)"; n=$((n + 1)); echo "$n" > "$AXF_HEADLESS_DIR/gh-pr-n"; echo "https://github.com/o/r/pull/$n" ;;   # every PR its own number
  "pr list") f pr-list "[]" ;;
  "workflow run") exit 0 ;;
  "pr view") if [ -f "$AXF_HEADLESS_DIR/landed-$3" ]; then f "pr-view-merged-$3" '{"state":"MERGED"}'; else f "pr-view-$3" '{}'; fi ;;
  "pr merge") touch "$AXF_HEADLESS_DIR/landed-$3"; exit 0 ;;
  "pr close") exit 0 ;;
  "run list") f runs "[]" ;;
  "run view") case "$*" in *--log-failed*) printf 'console\\tbuild\\tError: a check failed\\n' ;; *) echo '{"jobs":[{"name":"console","conclusion":"failure"}]}' ;; esac ;;
  "api "*) [ -f "$AXF_HEADLESS_DIR/gh-api-fails" ] && { echo "HTTP 502: Bad Gateway" >&2; exit 1; }   # GitHub does not answer: the gate cannot be read
           sha="$(echo "$2" | sed -n 's#.*commits/\\([0-9a-f]*\\)/statuses#\\1#p')"   # one commit's own statuses, else the ones every commit has
           if [ -f "$AXF_HEADLESS_DIR/gh-statuses-$sha" ]; then cat "$AXF_HEADLESS_DIR/gh-statuses-$sha"; else f statuses "[]"; fi ;;
  *) exit 2 ;;
esac
""")
stub.chmod(0o755); ghs.chmod(0o755)
os.environ.update(
    AXF_PIPELINE_DOOR=URL, AXF_PIPELINE_OLD=URL, AXF_PIPELINE_ENV=str(TMP / "no.env"), AXF_PIPELINE_LOCK=str(TMP / "pass.lock"),
    AXF_PIPELINE_V1_DIR=str(PV1), AXF_PIPELINE_REPO=str(SCR), AXF_PIPELINE_HEADLESS=str(stub), AXF_HEADLESS_DIR=str(HD), AXF_PIPELINE_GH=str(ghs),
    AXF_PIPELINE_SPLITTER="off", AXF_PIPELINE_WORKERS="off", AXF_RULES_URL="off", AXF_PIPELINE_ALERT_TOOL="", AXHUB_TOKEN="",
    STUB_TOUCH="m.py", STUB_EXIT="0", STUB_HOLD="", STUB_CMD="",
    GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@t")


def load_drive():
    """drive.py and the pieces, loaded afresh: what a new process on the host has (nothing is carried over)."""
    for k in [k for k in sys.modules if k.startswith("axf_devconsole_pipeline") or k == "pipeline_drive"]:
        del sys.modules[k]
    spec = importlib.util.spec_from_file_location("pipeline_drive", HERE / "drive.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules["pipeline_drive"] = mod
    spec.loader.exec_module(mod)
    pv, driver, studio = mod.load_pipeline()
    pv.throttle.check = lambda *a, **k: {"on": False, "runs": 0, "note": "load normal (test)"}   # never renice this host's real runs
    return mod, pv, driver, studio


D, PV, DRV, ST = load_drive()


def a_pass() -> int:
    import contextlib
    import io
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        return D.one_pass()


def ended(name: str, n: int = 1) -> bool:
    for _ in range(200):
        f = HD / "events.jsonl"
        if f.exists() and f.read_text().count(f'"name":"{name}"') >= n:
            return True
        time.sleep(0.05)
    return False


def launches() -> list[str]:
    f = HD / "launches"
    return f.read_text().split() if f.exists() else []


def passes_until(cond, n: int = 12) -> bool:
    for _ in range(n):
        a_pass()
        if cond():
            return True
        time.sleep(0.15)
    return False


def refs(prefix: str = "refs/pv1") -> list[str]:
    return sh("for-each-ref", "--format=%(refname)", prefix, cwd=SCR).split()


def new_plan(title: str, steps: list) -> tuple[str, list[str]]:
    p = bs("plan.add", {"title": title, "steps": steps, "by": "test"})["plan"]
    return p["id"], [s["id"] for s in p["steps"]]


def gh_set(name: str, value) -> None:
    (HD / f"gh-{name}").write_text(value if isinstance(value, str) else json.dumps(value))


def gate_says(state: str, words: str, sha: str = "", by: str = "github-actions[bot]") -> None:
    """What the fake GitHub answers for the sandbox gate's commit status (on one commit, or on every commit). A fake:
    nothing here is an answer of Brett's, and nothing real is written."""
    gh_set(f"statuses-{sha}" if sha else "statuses", [{"context": "Sandbox approval (Brett)", "state": state, "description": words, "creator": {"login": by}}])


def head_of(bid: str) -> str:
    return sh("rev-parse", "HEAD", cwd=PV1 / "worktrees" / bid)


def pr_view(n: int, bid: str, state: str = "OPEN") -> None:
    wt = PV1 / "worktrees" / bid
    head = head_of(bid) if wt.is_dir() else "0" * 40
    doc = {"state": state, "baseRefName": "main", "headRefName": f"claude/pv1-{bid}", "headRefOid": head, "mergeable": "MERGEABLE", "mergeCommit": {"oid": "f" * 40} if state == "MERGED" else None}
    gh_set(f"pr-view-{n}", doc)
    gh_set(f"pr-view-merged-{n}", {**doc, "state": "MERGED", "mergeCommit": {"oid": "f" * 40}})


def green(bid: str) -> None:
    gh_set("runs", [{"databaseId": 1, "status": "completed", "conclusion": "success", "headSha": head_of(bid), "url": "https://github.com/o/r/actions/runs/1", "createdAt": "2026-12-26T00:00:00Z"}])


print("\nThe pipeline of the new console (real Build Studio, real host code, scratch repo)")

# 1. it stays off until the switch ────────────────────────────────────────────────────────────────────────────────────
check(bs("plan.add", {"title": "Too early"}).get("ok") is False, "before the hand-over Build Studio changes nothing here (the old one drives)")
check(a_pass() == 0 and not launches() and run("pipeline.status").get("passes", {}).get("live") is None, "off: a pass does nothing, posts nothing, starts nothing")
over = http("POST", "/test/hand-over")
check(over["took"].get("switched") is True, "the driver is handed to this Build Studio", over)
check(a_pass() == 0 and bs("pipeline.status")["pipeline"]["state"] == "off", "driver here but the pipeline still off: no hello, Build Studio says no pipeline")
check(bs("builds-at-once", {"value": 5}).get("ok") is True, "(builds at once is raised for this test: several builds stay in the pipeline)")
p0, _ = new_plan("First build", [{"title": "edit m", "files": ["m.py"]}])
check(bs("queue", {"id": p0}).get("ok") is True, "a plan is queued")
a_pass()
check(plan_of(p0)["status"] == "queued" and not launches(), "queued, and the pipeline off: nothing is taken")

# 2. never two pipelines ──────────────────────────────────────────────────────────────────────────────────────────────
check(run("pipeline.on", {"confirm": True, "by": "Brett"}).get("switched") is True, "the pipeline is switched on")
http("POST", "/test/old-pipeline", {"on": True})
a_pass()
st = run("pipeline.status")
al = run("pipeline.alerts", {"open": True})["alerts"]
check(st["state"] == "blocked" and "old pipeline" in st["said"] and plan_of(p0)["status"] == "queued" and not launches() and bs("pipeline.status")["pipeline"]["state"] == "off",
      "the old pipeline still on: this one holds back, says why, takes nothing and says no hello", st.get("said"))
check(any(a["key"] == "pipeline:two-pipelines" and a["severity"] == "error" for a in al) and not any(a["key"] == "pipeline:unreachable" for a in al),
      "Brett is told once (the loud alert goes to the phone through Phone Connect; no second road is needed)", [a["key"] for a in al])
a_pass()
check(len([a for a in run("pipeline.alerts", {"open": True})["alerts"] if a["key"] == "pipeline:two-pipelines"]) == 1, "the same alert is not raised twice")
http("POST", "/test/old-pipeline", {"on": False})

# 3. a build from the queue to main ─────────────────────────────────────────────────────────────────────────────────────
os.environ["STUB_HOLD"] = "1"
a_pass()
pipe = bs("pipeline.status")
check(pipe["pipeline"]["id"] == "pipeline" and pipe["pipeline"]["state"] in ("working", "ready") and not [a for a in run("pipeline.alerts", {"open": True})["alerts"] if a["key"] == "pipeline:two-pipelines"],
      "the old one off: the pass says hello, Build Studio shows the pipeline, the alert closes", pipe.get("pipeline"))
name0 = f"pv1-{p0}-{plan_of(p0)['steps'][0]['id']}"[:48]
check(plan_of(p0)["status"] == "building" and step_of(p0)["status"] in ("running", "done") and launches() == [name0], "the queued build is split and its step started", [plan_of(p0)["status"], launches()])
brief = (HD / f"{name0}.brief").read_text()
check("Rules every build follows" in brief and "Framework engines only" in brief and "Files this step may touch:\n- m.py" in brief and "Done means:" in brief,
      "the step's brief carries the rules of the rules store (handed to Build Studio), its files and Done means", brief[:300])
check(PV.launcher.FENCE in brief and brief.index(PV.launcher.FENCE) > brief.index("Done means:"), "and says its file list is a hard fence, and that a merged branch's files are not counted")
live = run("pipeline.status")["passes"]["live"]
check(live["rules"]["count"] == 29 and live["rules"]["source"] == "defaults" and live["rules"]["version"].startswith("d29-") and live["epoch"] == pipe["driver"]["epoch"],
      "the pass says which rules it handed in and the driver's epoch it reports under", live.get("rules"))
(HD / f"go-{name0}").write_text("")
os.environ["STUB_HOLD"] = ""
check(ended(name0), "the run ends")
a_pass()
p = plan_of(p0)
check(p["status"] == "testing" and p["steps"][0]["status"] == "done" and p["steps"][0]["files"] == ["m.py"] and p["build"]["pr"]["number"] == 77,
      "the ended run is collected (done, its files) and the PR opened: testing", [p["status"], p["steps"][0].get("result")])
check(run("pipeline.switch")["settings"].get("sandboxGate") in (None, False), "the sandbox gate is switched off by default (the setting sandboxGate)")
check(run("pipeline.settings.set", {"key": "sandboxGate", "value": True}).get("ok") is True and run("pipeline.switch")["settings"]["sandboxGate"] is True,
      "(the sandbox gate is switched on in the settings for the drills that follow: on behaves as it always did)")
green(p0); pr_view(77, p0)
os.environ["AXF_PIPELINE_GATE"] = "on"   # the sandbox gate runs on this host, and has not shown this build yet (no status at all)
a_pass(); a_pass()
st = run("pipeline.status")
check(plan_of(p0)["status"] == "built" and "pr merge" not in (HD / "gh.log").read_text() and st["passes"]["live"]["parked"][0]["gate"] == "queued" and not st["passes"]["live"]["stuck"],
      "CI green: built. In line for the sandbox (the gate shows one build at a time): parked, no merge is even tried", st["passes"]["live"])
os.environ["AXF_PIPELINE_GATE"] = ""
gate_says("pending", "Waiting for Brett in the sandbox (parked, no time cap)")
a_pass()
st = run("pipeline.status")
check(plan_of(p0)["status"] == "built" and "pr merge" not in (HD / "gh.log").read_text() and st["passes"]["live"]["parked"] and not st["passes"]["live"]["stuck"]
      and "waiting for Brett in the sandbox" in st["passes"]["live"]["note"],
      "shown in the sandbox: it waits for Brett's answer, parked, not stuck, and nothing is merged", st["passes"]["live"])
# a build that changes no screen: the gate passes it without asking him (Brett, Dec 28 2026), and the pipeline says so
gate_says("success", "No screen changed (notes, tests or server code only): not waiting for Brett, it merges once CI is green")
a_pass()
st = run("pipeline.status")
check(plan_of(p0)["status"] == "built" and "pr merge" not in (HD / "gh.log").read_text() and st["passes"]["live"]["parked"][0]["gate"] == "approved"
      and "changes no screen, so it did not wait for Brett" in json.dumps(st["passes"]["live"]) and "Brett approved" not in json.dumps(st["passes"]["live"]),
      "no screen changed: it is not said to be approved by Brett; the gate merges it once CI is green, the pipeline merges nothing itself", st["passes"]["live"])
gate_says("success", "Brett approved this exact commit in the sandbox")
a_pass()
check(plan_of(p0)["status"] == "built" and "pr merge" not in (HD / "gh.log").read_text() and run("pipeline.status")["passes"]["live"]["parked"][0]["gate"] == "approved",
      "approved: the sandbox gate merges that commit; the pipeline still merges nothing itself")
(HD / "landed-77").write_text("")   # the gate merged it
a_pass()
p = plan_of(p0)
check(p["status"] == "landed" and not (PV1 / "worktrees" / p0).exists() and not refs() and any(a["key"] == f"pipeline:landed:{p0}" for a in run("pipeline.alerts")["alerts"]),
      "merged by the gate: the next pass reports it landed, removes its worktree and every marker, and says so", [p["status"], refs()])
(HD / "gh-statuses").unlink()

# 3c. the sandbox gate is the only door to main (Dec 27 2026, Brett: "everything has to get approved through the
# sandbox. Everything."). Every status below is the fake GitHub's: nothing real is written and nothing is his answer.
def to_built(title: str, file: str, emergency: bool = False) -> tuple[str, int]:
    """A new build, queued (or sent as an emergency), built, its PR opened and its CI green: built, and one pass on."""
    os.environ.update(STUB_TOUCH=file, STUB_HOLD="")
    pid, _ = new_plan(title, [{"title": f"edit {file}", "files": [file]}])
    sent = bs("emergency" if emergency else "queue", {"id": pid})
    check(sent.get("ok") is True, f"({title}: sent to the queue{' as an emergency' if emergency else ''})", sent)
    passes_until(lambda: plan_of(pid)["status"] == "testing")
    n = plan_of(pid)["build"]["pr"]["number"]
    green(pid); pr_view(n, pid)
    passes_until(lambda: plan_of(pid)["status"] == "built", 4)
    a_pass()
    return pid, n


def parked_of(pid: str) -> dict:
    return next((x for x in run("pipeline.status")["passes"]["live"]["parked"] if x["id"] == pid), {})


def stuck_ids() -> list[str]:
    return [x["id"] for x in run("pipeline.status")["passes"]["live"]["stuck"]]


def merges(n: int) -> list[str]:
    return [ln for ln in (HD / "gh.log").read_text().splitlines() if ln.startswith(f"pr merge {n} ")]


os.environ["AXF_PIPELINE_GATE"] = "off"   # a host where the gate is not switched on: still no way round
ga, na = to_built("Gate A", "ga.py")
check(plan_of(ga)["status"] == "built" and not merges(na) and parked_of(ga).get("gate") == "off" and ga not in stuck_ids() and "not switched on" in parked_of(ga).get("why", ""),
      "green CI, no answer, and no gate on this host: nothing merges; the build is parked (not stuck, not failed) and says the gate has to be switched on", parked_of(ga))
os.environ["GATE_MERGE"] = "off"
a_pass()
check(plan_of(ga)["status"] == "built" and not merges(na), "nor when the pipeline is the one that merges (GATE_MERGE=off): no approval, no merge")
gate_says("success", "Brett approved this exact commit in the sandbox", by="amberx-server-token")
a_pass()
check(plan_of(ga)["status"] == "built" and not merges(na) and parked_of(ga).get("gate") == "off",
      "a status of the gate's name that GitHub Actions did not write is not his answer: nothing merges", parked_of(ga))
(HD / "gh-statuses").unlink()
os.environ["AXF_PIPELINE_GATE"] = "on"
(HD / "gh-api-fails").write_text("")
a_pass()
live = run("pipeline.status")["passes"]["live"]
check(plan_of(ga)["status"] == "built" and not merges(na) and parked_of(ga).get("gate") == "unread" and "could not be read" in parked_of(ga).get("why", "") and ga not in stuck_ids(),
      "the gate cannot be read (GitHub does not answer): nothing merges; it waits and says so, and is read again on the next pass", live)
(HD / "gh-api-fails").unlink()
ha = head_of(ga)
gate_says("success", "Brett approved this exact commit in the sandbox", sha=ha)
moved = "b" * 40   # a new commit on the branch after his approval (a fix, or main pulled in)
gh_set(f"pr-view-{na}", {**json.loads((HD / f"gh-pr-view-{na}").read_text()), "headRefOid": moved})
a_pass()
check(plan_of(ga)["status"] == "built" and not merges(na) and parked_of(ga).get("gate") == "queued",
      "a new commit after an approval is asked again: the approval was for the old commit, the new head has none, nothing merges", parked_of(ga))
os.environ["GATE_MERGE"] = "on"
pr_view(na, ga)   # the branch is back at the commit he approved
gb, nb = to_built("Gate B", "gb.py", emergency=True)
gate_says("pending", "Waiting for Brett in the sandbox (parked, no time cap)", sha=head_of(gb))
a_pass()
check(plan_of(gb)["status"] == "built" and not merges(nb) and parked_of(gb).get("gate") == "pending" and plan_of(gb).get("emergency") is True,
      "an emergency build is asked like any other: built, parked for his answer, not merged", [plan_of(gb).get("emergency"), parked_of(gb)])
check(plan_of(ga)["status"] == "built" and not merges(na) and parked_of(ga).get("gate") == "approved",
      "approved, and the gate does the merging (the default): the pipeline merges nothing itself", parked_of(ga))
os.environ.update(STUB_TOUCH="gc.py", STUB_HOLD="1")
gc, _ = new_plan("Gate C", [{"title": "edit gc.py", "files": ["gc.py"]}])
bs("queue", {"id": gc})
passes_until(lambda: plan_of(gc)["status"] == "building" and step_of(gc)["status"] == "running", 6)
live = run("pipeline.status")["passes"]["live"]
check(plan_of(gc)["status"] == "building" and step_of(gc)["status"] == "running" and {x["id"] for x in live["parked"]} >= {ga, gb} and not live["stuck"]
      and "2 waiting for Brett in the sandbox" in live["note"],
      "two builds wait at the gate while a third is taken from the queue and built: waiting holds nobody up", live)
os.environ["STUB_HOLD"] = ""
(HD / f"go-pv1-{gc}-{plan_of(gc)['steps'][0]['id']}"[:51]).write_text("")
os.environ["GATE_MERGE"] = "off"
a_pass()
p = plan_of(ga)
check(p["status"] == "landed" and merges(na) == [f"pr merge {na} --merge --match-head-commit {ha}"] and not merges(nb),
      "approve merges that commit only: the approved build's PR is merged at exactly the commit he approved; the build still waiting is not", [p["status"], merges(na), merges(nb)])
os.environ["GATE_MERGE"] = "on"
gate_says("failure", "Brett denied it in the sandbox: not as an emergency", sha=head_of(gb))
a_pass()
mine = [x for x in run("pipeline.status")["passes"]["live"]["stuck"] if x["id"] == gb]
check(plan_of(gb)["status"] == "built" and not merges(nb) and mine and mine[0]["reason"] == "sandbox-denied" and "not as an emergency" in mine[0]["why"],
      "deny: the build fails to land with his note and is never merged", mine)
# the test's clean-up: the fake GitHub now says both PRs are merged, so the builds end and leave nothing behind
passes_until(lambda: plan_of(gc)["status"] == "testing")
nc = plan_of(gc)["build"]["pr"]["number"]
green(gc); pr_view(nc, gc)
for n in (nb, nc):
    (HD / f"landed-{n}").write_text("")
check(passes_until(lambda: plan_of(gb)["status"] == "landed" and plan_of(gc)["status"] == "landed", 6) and not refs() and not merges(nb) and not merges(nc),
      "a PR the gate merged is found merged and reported landed; the pipeline itself merged neither", [plan_of(gb)["status"], plan_of(gc)["status"], refs()])
refs_before = set(refs())
gd, nd = to_built("Gate D", "gd.py")
gate_says("error", "It could not be put in the sandbox: main cannot be pulled into the branch (a conflict)", sha=head_of(gd))
os.environ["STUB_HOLD"] = "1"   # the fix run it starts stays running, so the build is seen where it went
a_pass()
p = plan_of(gd)
check("fix-pr" in [h.get("to") for h in p.get("history") or []] and p["status"] != "built" and not merges(nd) and gd not in stuck_ids() and not parked_of(gd),
      "the gate cannot pull main into the branch: nothing merges, and the build goes to a fix run that merges main in (its new commit is asked again), never stuck",
      [p["status"], [h.get("to") for h in p.get("history") or []], stuck_ids()])
os.environ["STUB_HOLD"] = ""
g = run("pipeline.give-up", {"id": gd, "confirm": True, "by": "test", "why": "gate conflict drill over"})
check(g.get("gaveUp") == gd, "(the drill's build is given up on)", g)
for ref in set(refs()) - refs_before:   # the drill's own markers (a given-up build keeps them for a look)
    sh("update-ref", "-d", ref, cwd=SCR)
for f in HD.glob("gh-statuses-*"):
    f.unlink()
os.environ.update(AXF_PIPELINE_GATE="", STUB_TOUCH="m.py")
os.environ.pop("GATE_MERGE", None)
src_new = (Path(__file__).resolve().parent / "host" / "__init__.py").read_text()
old_dir = Path(__file__).resolve().parents[3] / "console-web" / "plugins" / "pipeline-v1" / "server"
cut = lambda t, a, b: t[t.index(a):t.index(b, t.index(a))]  # noqa: E731
A, B = "    # the sandbox gate (deploy/sandbox-gate.mjs): nothing merges", '    if b["status"] == "built":'
G1, G2 = 'GATE_CONTEXT = "Sandbox approval (Brett)"', "\ndef _mine("
old_has_gate = old_dir.is_dir() and A in (old_dir / "__init__.py").read_text() and G1 in (old_dir / "prci.py").read_text()
if not old_has_gate:   # rule 24: the old console's half of the gate lands in a plan of its own, once Brett lets it past the rule
    print("  · not compared with the old console's Pipeline v1: it has no gate code yet (rule 24, new console only, keeps "
          "this build out of apps/console-web); the comparison runs again by itself as soon as it has")
else:   # read only: the old console's copy waits in the very same words
    check(cut(src_new, A, B) == cut((old_dir / "__init__.py").read_text(), A, B)
          and cut((Path(__file__).resolve().parent / "host" / "prci.py").read_text(), G1, G2) == cut((old_dir / "prci.py").read_text(), G1, G2),
          "both copies answer the same: the old console's Pipeline v1 reads the gate and waits with the very same code")
check("--admin" not in cut(src_new, A, B) and "AXF_PIPELINE_GATE" not in cut(src_new, A, B) and src_new.count("prci.land(") == 1 and src_new.index("prci.gate(") < src_new.index("prci.land(")
      and "if not SANDBOX_GATE:" in cut(src_new, A, B),
      "the one place that merges into main comes after the gate is read, and only the owner's setting sandboxGate turns the wait off")

# 3d. the sandbox gate switched off (Dec 30 2026, Brett: "I want the sandbox shut off. I don't want to use that as a
# gate."): a build lands once CI is green on its PR's head, with no approval asked, read or written
check(run("pipeline.settings.set", {"key": "sandboxGate", "value": False}).get("ok") is True, "the sandbox gate is switched off in the settings")
oa, noa = to_built("Off A", "oa.tsx")   # a screen file: it would have waited for Brett with the gate on
live = run("pipeline.status")["passes"]["live"]
check(plan_of(oa)["status"] == "landed" and len(merges(noa)) == 1 and "--match-head-commit" in merges(noa)[0] and not parked_of(oa) and oa not in stuck_ids()
      and "sandbox" not in json.dumps(live).lower() and not (HD / "gh-statuses").exists() and not list(HD.glob("gh-statuses-*")),
      "off: a green screen build lands with no approval (none is waited for or written), and nothing says it waits in the sandbox", [plan_of(oa)["status"], merges(noa), live.get("note")])
os.environ.update(STUB_TOUCH="ob.py", STUB_HOLD="")
ob, _ = new_plan("Off B", [{"title": "edit ob.py", "files": ["ob.py"]}])
bs("queue", {"id": ob})
passes_until(lambda: plan_of(ob)["status"] == "testing")
nob = plan_of(ob)["build"]["pr"]["number"]
moved = "c" * 40   # the PR's head is a newer commit than the one CI went green on
green(ob); pr_view(nob, ob)
gh_set(f"pr-view-{nob}", {**json.loads((HD / f"gh-pr-view-{nob}").read_text()), "headRefOid": moved})
passes_until(lambda: plan_of(ob)["status"] == "built", 4)
a_pass()
check(plan_of(ob)["status"] == "built" and not merges(nob) and not parked_of(ob) and ob not in stuck_ids(),
      "off: CI green on an older commit only: the PR's head has no run yet, nothing merges, it waits (not parked, not stuck)", parked_of(ob))
gh_set("runs", [{"databaseId": 2, "status": "in_progress", "conclusion": None, "headSha": moved, "url": "https://github.com/o/r/actions/runs/2"}])
a_pass()
live = run("pipeline.status")["passes"]["live"]
check(plan_of(ob)["status"] == "built" and not merges(nob) and not parked_of(ob) and ob not in stuck_ids() and "waiting for brett" not in json.dumps(live).lower(),
      "off: CI still running on the head: nothing merges, and nothing says it waits for Brett", live.get("note"))
gh_set("runs", [{"databaseId": 3, "status": "completed", "conclusion": "failure", "headSha": moved, "url": "https://github.com/o/r/actions/runs/3"}])
os.environ["STUB_HOLD"] = "1"   # the fix run it starts stays running, so the build is seen where it went
a_pass()
p = plan_of(ob)
check("fix-pr" in [h.get("to") for h in p.get("history") or []] and p["status"] != "landed" and not merges(nob),
      "off: CI red on the head: nothing merges, and the build goes to a fix run", [p["status"], [h.get("to") for h in p.get("history") or []]])
os.environ["STUB_HOLD"] = ""
run("pipeline.give-up", {"id": ob, "confirm": True, "by": "test", "why": "off drill over"})
gate_says("failure", "Brett denied it in the sandbox: the chips are too tight")
oc, noc = to_built("Off C", "oc.tsx")
mine = [x for x in run("pipeline.status")["passes"]["live"]["stuck"] if x["id"] == oc]
check(plan_of(oc)["status"] == "built" and not merges(noc) and mine and mine[0]["reason"] == "sandbox-denied" and "the chips are too tight" in mine[0]["why"],
      "off: a build Brett denied before stays denied: never merged, it holds the line with his note", mine)
(HD / "gh-statuses").unlink()
gh_set(f"statuses-{head_of(oc)}", [])
gh_set("statuses", {"contexts": ["Sandbox approval (Brett)"]})   # main's protection still requires the gate's status
a_pass()
mine = [x for x in run("pipeline.status")["passes"]["live"]["stuck"] if x["id"] == oc]
check(plan_of(oc)["status"] == "built" and not merges(noc) and mine and "stuck:" in mine[0]["why"] and "can never merge" in mine[0]["why"] and "Sandbox approval (Brett)" in mine[0]["why"],
      "off, but main still requires the gate's status: said plainly as stuck, never waited on silently, nothing merged", mine)
run("pipeline.give-up", {"id": oc, "confirm": True, "by": "test", "why": "off drill over"})
(HD / "gh-statuses").unlink()
for f in HD.glob("gh-statuses-*"):
    f.unlink()
for ref in set(refs()) - refs_before:   # the drills' own markers (a given-up build keeps them for a look)
    sh("update-ref", "-d", ref, cwd=SCR)
os.environ.update(STUB_TOUCH="m.py", STUB_HOLD="")

# 3b. the epoch ─────────────────────────────────────────────────────────────────────────────────────────────────────────
s = ST.ShellStudio(ST.Door())
s.driving()
e0 = s.epoch
s.epoch = e0 + 7
try:
    s.report({"id": p0, "note": "late"})
    check(False, "a report with another epoch is refused")
except ST.Refused as e:
    check("handed over" in e.detail, "a report that carries an epoch that is not the driver's now is refused by Build Studio", e.detail)
s.epoch = e0 - 1 if e0 else 99
try:
    s.status()
    check(False, "an answer with another epoch ends the pass")
except ST.DriverMoved:
    check(True, "an answer that carries another epoch than the pass began with ends the pass (nothing more is moved)")
sent = []


class _SpyDoor:
    how = "spy"

    def run(self, command, args=None, timeout=40):
        sent.append((command, args or {}))
        return {"ok": True, "driver": {"on": True, "holder": "new", "epoch": 5}, "build": {"status": "building"}}


spy = ST.ShellStudio(_SpyDoor(), [{"id": "r1", "title": "T", "text": "x", "why": "long", "appliesTo": ["all"]}])
spy.next(1); spy.running(); spy.report({"id": "p", "status": "building"}); spy.report({"id": "p", "steps": []})
reports = [a for c, a in sent if c == "build-studio.pipeline.report"]
check(len(reports) == 2 and all(r["report"]["epoch"] == 5 for r in reports), "every report carries the driver's epoch", reports)
check(all("rules" in a and a["rules"][0] == {"id": "r1", "title": "T", "text": "x", "appliesTo": ["all"]} for c, a in sent if c in ("build-studio.pipeline.next", "build-studio.pipeline.running")),
      "the rules go in with every ask for builds (pipeline.next, pipeline.running)")
try:
    ST.Door({"AXF_PIPELINE_DOOR": "https://console.amberxai.com"})
    check(False, "the door refuses a console that is not on this machine")
except ValueError:
    check(True, "the door asks a console on this machine or inside its container, never another host")
check("AMBERX_WALL_SECRET" in ST.SIGNED_CALL and "docker" not in ST.SIGNED_CALL and ST.Door({}).how == "the devconsole container", "by default the call is signed inside the console's own container (the secret never leaves it)")

# 4. THE JAM OF DEC 25 2026: retried twice, stopped, sent again ───────────────────────────────────────────────────────
pj, (sj,) = new_plan("Jammed", [{"title": "edit n", "files": ["n.py"]}])
namej = f"pv1-{pj}-{sj}"[:48]
os.environ.update(STUB_TOUCH="n.py", STUB_HOLD="1")   # every run is held and let go by hand
(HD / "exits").write_text("1\n1\n")
bs("queue", {"id": pj})
a_pass()
(HD / f"go-{namej}").write_text("")
check(ended(namej), "its first run ends (exit 1)")
a_pass()
(HD / f"go-{namej}-t2").write_text("")
check(ended(f"{namej}-t2"), "try 2 runs and ends (exit 1)")
a_pass()   # try 3 starts and is held: the build is stopped while it runs
have = refs("refs/pv1-jam")
check(sorted(have) == [f"refs/pv1-jam/{sj}/t2", f"refs/pv1-jam/{sj}/t3"] and step_of(pj)["status"] == "running" and "try 3 of 3" in step_of(pj)["result"] and f"{namej}-t3" in launches(),
      "the step was retried twice: its markers t2 and t3 are in the repo, try 3 is running", [have, step_of(pj).get("result")])
stopping = bs("recall", {"id": pj, "by": "Brett", "why": "wrong plan"})
check(stopping.get("stopping") is True, "the build is stopped while try 3 runs")
a_pass()
(HD / f"go-{namej}-t3").write_text("")   # no tmux here to end the stand-in: let it go
os.environ["STUB_HOLD"] = ""
p = plan_of(pj)
check(p["status"] == "planned" and not (PV1 / "worktrees" / pj).exists() and refs() == [],
      "stopped: back to planned, its worktree gone, AND its retry markers gone (removing a worktree leaves the repo's refs)", [p["status"], refs()])
_rn = importlib.util.spec_from_file_location("pipeline_runner", HERE / "host" / "runner.py")
RN = importlib.util.module_from_spec(_rn)
_rn.loader.exec_module(RN)
check(not RN.build_procs(f"pv1-{pj}-"), "and the recall ended the held run: no process of the build is left (Jan 2 2027: before, it lived on)",
      RN.build_procs(f"pv1-{pj}-"))
(HD / f"go-{namej}").unlink()
os.environ["STUB_HOLD"] = "1"
bs("queue", {"id": pj})
a_pass()
check(step_of(pj)["status"] == "running" and step_of(pj)["result"].startswith("try 1 of 3") and launches()[-1] == namej and not refs("refs/pv1-jam"),
      "sent again: the step starts on its first try, and the end line of its old run (a moment ago, same name) is not taken for this one's", [step_of(pj), launches()[-3:]])
# Ends of a re-used run name are read from the brief's time on (moved past the old end; end lines carry whole seconds).
# A real run takes minutes; the stand-in may end at once, so it is let go only once the clock is past that time.
_brief = Path((HD / f"{namej}.argv").read_text().splitlines()[3])
while time.time() < _brief.stat().st_mtime + 0.05:
    time.sleep(0.05)
(HD / f"go-{namej}").write_text("")
os.environ["STUB_HOLD"] = ""
check(ended(namej, 2), "its run ends (exit 0)")
a_pass()
p = plan_of(pj)
check(p["steps"][0]["status"] == "done" and p["steps"][0]["result"].startswith("try 1 of 3") and p["status"] in ("building", "testing"),
      "THE FINISHED RUN IS PICKED UP (before: it waited on a try 3 that was never started, for good)", p["steps"][0])

# 4b. each fix by itself: old markers already in the repo (329 of them on the VPS), and a run that is not there
pk, (sk,) = new_plan("Old markers", [{"title": "edit o", "files": ["o.py"]}])
namek = f"pv1-{pk}-{sk}"[:48]
base = sh("rev-parse", "origin/main", cwd=SCR)
for stage in ("t2", "t3"):
    sh("update-ref", f"refs/pv1-jam/{sk}/{stage}", base, cwd=SCR)   # what a stopped build left behind before this fix
os.environ.update(STUB_TOUCH="o.py", STUB_HOLD="1")
bs("queue", {"id": pk})
a_pass()
check(step_of(pk)["status"] == "running" and not refs("refs/pv1-jam") and launches()[-1] == namek, "a step's first try clears the markers an earlier trip left", refs("refs/pv1-jam"))
for stage in ("t2", "t3"):
    sh("update-ref", f"refs/pv1-jam/{sk}/{stage}", base, cwd=SCR)   # and should a marker ever be there without its run:
(HD / f"go-{namek}").write_text("")
os.environ["STUB_HOLD"] = ""
check(ended(namek), "its first run ends (exit 0)")
r = PV.collect(pk)
check(r["finished"] and r["finished"][0]["status"] == "done" and r["finished"][0]["stage"] == "t1" and r["finished"][0].get("dropped") == ["t3", "t2"] and not refs("refs/pv1-jam"),
      "markers with no run behind them (no brief, no log, no session) are taken back and the run that did end is picked up", r)
pm, (sm,) = new_plan("No run at all", [{"title": "edit a", "files": ["a.py"]}])
namem = f"pv1-{pm}-{sm}"[:48]
os.environ.update(STUB_TOUCH="a.py", STUB_HOLD="1")
bs("queue", {"id": pm})
a_pass()
check(step_of(pm)["status"] == "running" and launches()[-1] == namem, "a step is running")
(HD / f"go-{namem}").write_text("")
check(ended(namem), "(its stand-in ends)")
lines = (HD / "events.jsonl").read_text().splitlines()
(HD / "events.jsonl").write_text("\n".join(x for x in lines if f'"name":"{namem}"' not in x) + "\n")   # no end line,
(PV1 / "briefs" / f"{pm}-{sm}.md").unlink(); (PV1 / "worktrees" / pm / f"{namem}.log").unlink()            # no brief, no log, no session
check(PV.jam.quiet_s(PV1 / "worktrees" / pm, namem, start=0) == 0, "(such a run is never seen as hung: it has been quiet for 0 seconds)")
os.environ["STUB_HOLD"] = ""
r = PV.collect(pm)
rt = (r.get("retried") or [{}])[0]
check(not r["waiting"] and rt.get("next") == "t2" and "never started" in rt.get("why", "") and step_of(pm)["status"] == "running" and "try 2 of 3" in step_of(pm)["result"],
      "a running step whose run has no brief, no log and no session is read as a failed run (it takes the ladder), never waited on", r)
check(ended(f"{namem}-t2"), "try 2 ends")
passes_until(lambda: plan_of(pm)["status"] != "building")
for x in (pk, pm):   # these two have shown what they were for: they leave the line
    run("pipeline.give-up", {"id": x, "confirm": True, "why": "test over"})

# 4z. a folder in a plan's list is a scope, not a file (Dec 27 2026): split_scopes.py, kept word for word the same as Pipeline
# v1's copy, so both splitters answer the same on the same plan
_ss = importlib.util.spec_from_file_location("pipeline_split_scopes", HERE / "split_scopes.py")
SS = importlib.util.module_from_spec(_ss)
_ss.loader.exec_module(SS)
SS.run(PV.splitter, PV, check, TMP)

# the status and notes files every step writes no longer make steps wait (Dec 27 2026): notes_fold.py, kept word for word
# the same in both copies of the pipeline, so both do the same on the same builds
_nf = importlib.util.spec_from_file_location("pipeline_notes_fold", HERE / "notes_fold.py")
NF = importlib.util.module_from_spec(_nf)
_nf.loader.exec_module(NF)
NF.run(PV, check, TMP)

# the splitter picks the model of every step; a model set by hand wins; the word lists are only the fallback (Dec 29 2026)
_sm = importlib.util.spec_from_file_location("pipeline_split_models", HERE / "split_models.py")
SM = importlib.util.module_from_spec(_sm)
_sm.loader.exec_module(SM)
SM.run(PV.splitter, PV, check, TMP)

# a build that could use more slots than it does: said after the split, and when free slots stay empty (Dec 29 2026)
_sl = importlib.util.spec_from_file_location("pipeline_split_slots", HERE / "split_slots.py")
SL = importlib.util.module_from_spec(_sl)
_sl.loader.exec_module(SL)
SL.run(PV.splitter, PV, DRV, D, check)

# two steps that change the same file anyway are caught and nothing is lost (Dec 27 2026): clash.py, kept word for word
# the same in both copies of the pipeline
_cl = importlib.util.spec_from_file_location("pipeline_clash", HERE / "clash.py")
CL = importlib.util.module_from_spec(_cl)
_cl.loader.exec_module(CL)
CL.run(PV, check, TMP)

# the real Build Studio: pipeline.next {queued} lists the queued builds with their steps, and a real-file report on a
# queued build replaces its folder (what the hold between builds compares)
pq, (sq,) = new_plan("Folder plan", [{"title": "edit q", "text": "edit q.py", "files": ["qdir/"]}])
bs("queue", {"id": pq})
sq_ = ST.ShellStudio(ST.Door())
got = next((x for x in sq_.queued() if x["id"] == pq), {})
check(got.get("steps") and got["steps"][0]["files"] == ["qdir/"], "pipeline.next {queued: true}: every queued build of the lane, with its steps", got)
sq_.report({"id": pq, "steps": [{"id": sq, "status": "todo", "files": ["qdir/q.py"], "filesFrom": "splitter", "after": []}]}, "test")
check(step_of(pq)["files"] == ["qdir/q.py"] and step_of(pq)["filesFrom"] == "splitter" and plan_of(pq)["status"] == "queued",
      "a queued build's real files, worked out before the take, are kept by Build Studio (it stays queued)", step_of(pq))
bs("recall", {"id": pq, "by": "test", "why": "test over"})

# the real Build Studio and the real split: the model the splitter picked is what the step runs on, a model set by hand
# wins, the word lists decide only where the splitter could not answer, and the split log and the steps say who picked
pmo, (mo1, mo2, mo3) = new_plan("Model plan", [{"title": "Change the schema of the list", "text": "edit a.py", "files": ["a.py"]},
                                               {"title": "Fix a typo in the label", "text": "edit b.py", "files": ["b.py"]},
                                               {"title": "Tidy the list", "text": "edit c.py", "files": ["c.py"]}])
bs("model.set", {"id": pmo, "step": mo3, "model": "fable", "by": "test"})
bs("queue", {"id": pmo})
(TMP / "model-answer.json").write_text(json.dumps({"steps": [
    {"files": [], "dependsOn": [], "model": "Opus", "modelWhy": "one field renamed in one file"},
    {"files": [], "dependsOn": [], "model": "Haiku", "modelWhy": "tiny"},
    {"files": [], "dependsOn": [], "model": "Opus", "modelWhy": "a tidy-up"}]}))
os.environ["AXF_PIPELINE_SPLITTER"] = f"cat > '{TMP}/model-prompt.txt'; cat '{TMP}/model-answer.json'"
try:
    rmo = PV.split_next(by="test")
finally:
    os.environ["AXF_PIPELINE_SPLITTER"] = "off"
p = plan_of(pmo)
ron = [(x["runsOn"]["model"], x["runsOn"]["source"]) for x in p["steps"]]
lines = ((p.get("build") or {}).get("split") or {}).get("lines") or []
check(rmo.get("took") == pmo and ron[0] == ("opus", "splitter") and p["steps"][0]["runsOn"]["why"] == "one field renamed in one file" and ron[1][1] == "auto" and ron[2] == ("fable", "step"),
      "the splitter's own pick is what a step runs on (over the word lists, which read 'schema' as Fable); a model set by hand wins; a pick of Haiku is not taken and the word lists decide", [rmo, ron])
check(any(ln.startswith("step 1 model: Opus") and "(the splitter picked: one field renamed in one file)" in ln for ln in lines)
      and any(ln.startswith("step 2 model: ") and "(the word lists picked, the splitter could not answer: " in ln for ln in lines)
      and any(ln.startswith("step 3 model: Fable") and "(by hand: set by hand for this step; the word lists' pick was " in ln for ln in lines)
      and any(ln.startswith("models: the splitter picked 1 of 3; 1 set by hand (kept); 1 left to Build Studio's word lists") for ln in lines)
      and "[model set by hand: Fable, keep it]" in (TMP / "model-prompt.txt").read_text(),
      "the split log says who picked each step's model: the splitter, the word lists (the fallback) or by hand; the splitter was told what was set by hand", lines)
act = next((b for b in ST.ShellStudio(ST.Door()).running() if b["id"] == pmo), {})
check([(x["model"], x["modelFrom"], x["modelPick"]) for x in act.get("steps") or []][::2] == [("opus", "splitter", ""), ("fable", "step", "fable")],
      "the build as the pipeline takes it: each step's model is the one picked, with who picked it", act.get("steps"))
run("pipeline.give-up", {"id": pmo, "confirm": True, "why": "test over"})

# the design, end to end with the real Build Studio and real passes (Dec 29 2026): Fable's build steps are kept beside
# the plan's own steps and are what runs (the launches, the slots, the PR); the plan stays as it was written; a recall
# puts it back with no build step left over; and a fallback to the plan's own steps is said loudly, with an alert
os.environ.update(STUB_TOUCH="", STUB_HOLD="", STUB_CMD='echo "by $name" > "made-${name##*-}.py"')
pdz, (dz1, dz2) = new_plan("Design plan", [{"title": "Make the list and its sorting", "text": "edit a.py and b.py"}, {"title": "Write the notes of the list", "text": "edit c.py"}])
plan_before = [(x["id"], x["title"], x["text"], x["status"]) for x in plan_of(pdz)["steps"]]
bs("queue", {"id": pdz})
(TMP / "design-answer.json").write_text(json.dumps({"steps": [
    {"title": "The list", "text": "edit a.py", "files": ["a.py"], "dependsOn": [], "minutes": 10, "model": "Opus", "modelWhy": "one small file", "covers": ["p1"]},
    {"title": "The sorting", "text": "edit b.py", "files": ["b.py"], "dependsOn": [], "minutes": 10, "model": "Opus", "modelWhy": "one small file", "covers": ["p1"]},
    {"title": "The notes", "text": "edit c.py", "files": ["c.py"], "dependsOn": [1], "why": "it describes the list", "minutes": 5, "model": "Opus", "modelWhy": "words only", "covers": ["p2"]}]}))
os.environ["AXF_PIPELINE_SPLITTER"] = f"tee -a '{TMP}/design-prompts.log' > '{TMP}/design-prompt.txt'; cat '{TMP}/design-answer.json'"   # the log: every ask of this take
try:
    rdz = PV.split_next(by="test")
finally:
    os.environ["AXF_PIPELINE_SPLITTER"] = "off"
p = plan_of(pdz)
made = p.get("buildSteps") or []
mids = [x["id"] for x in made]
lines = ((p.get("build") or {}).get("split") or {}).get("lines") or []
check(rdz.get("took") == pdz and rdz.get("ok") and (rdz.get("design") or {}).get("by") == "fable" and not rdz.get("loud") and p["status"] == "building" and len(made) == 3
      and [(x["id"], x["title"], x["text"], x["status"]) for x in p["steps"]] == plan_before and not set(mids) & {dz1, dz2},
      "the splitter's build steps are kept by Build Studio beside the plan's own steps, which stay as they were written", [rdz, made])
check([x["covers"] for x in made] == [[dz1], [dz1], [dz2]] and made[2]["after"] == [mids[0]] and [x["files"] for x in made] == [["a.py"], ["b.py"], ["c.py"]]
      and rdz.get("groups") == [[mids[0], mids[1]], [mids[2]]] and p["groups"] == rdz["groups"],
      "each build step is linked to the planning steps it covers; the groups are made of the build steps (two start at once, the third waits for the first)", [made, rdz.get("groups")])
check((p.get("design") or {}).get("said") == "3 build steps from 2, 2 start at once" and (p["design"].get("slots") or 0) >= 1
      and any(ln.startswith("design: Fable made 3 build steps from the plan's 2 planning steps") for ln in lines) and any(ln.startswith("plan step 1 ") and "build step 1, 2" in ln for ln in lines)
      and sum(1 for ln in lines if ln.startswith("step ") and " model: Opus" in ln and "(the splitter picked: " in ln) == 3
      and "3 build steps from the plan's 2, 2 start at once" in (rdz.get("note") or ""),
      "the build's row says how many steps the splitter made from how many and how many start at once, and the split log tells the design", [p.get("design"), lines, rdz.get("note")])
act = next((b for b in ST.ShellStudio(ST.Door()).running() if b["id"] == pdz), {})
check([x["id"] for x in act.get("steps") or []] == mids and all("Step: " + x["title"] in x["brief"] for x in act.get("steps") or []) and [x["id"] for x in act.get("planSteps") or []] == [dz1, dz2],
      "the pipeline is handed the build steps as the build's steps, each with its brief, and the plan's own beside them", act.get("steps"))
n0 = len(launches())
passes_until(lambda: all(x["status"] == "done" for x in plan_of(pdz).get("buildSteps") or [{"status": ""}]), 24)
p = plan_of(pdz)
ran = launches()[n0:]
check(all(x["status"] == "done" for x in p["buildSteps"]) and all(any(m in r for r in ran) for m in mids) and not any(dz1 in r or dz2 in r for r in ran)
      and [(x["id"], x["title"], x["text"], x["status"]) for x in p["steps"]] == plan_before,
      "what runs is the build steps (one run each, under its own id); no run is started for a step of the plan, and the plan is not marked or changed", [ran, [x["status"] for x in p["buildSteps"]]])
passes_until(lambda: plan_of(pdz)["status"] == "testing", 8)
p = plan_of(pdz)
check(p["status"] == "testing" and (p.get("build") or {}).get("pr", {}).get("number"), "the build steps are brought together and the PR is opened as for any build", [p["status"], p.get("build")])
bs("recall", {"id": pdz, "by": "test", "why": "back to the plan"})
passes_until(lambda: plan_of(pdz)["status"] == "planned", 8)
p = plan_of(pdz)
check(p["status"] == "planned" and "buildSteps" not in p and "design" not in p and [(x["id"], x["title"], x["text"], x["status"]) for x in p["steps"]] == plan_before,
      "a recall puts the plan back as it was, with no build steps left over", p)
# the fallback: an answer that does not pass, twice → the plan's own steps are built, and that is said loudly
pfz, (fz1,) = new_plan("Fallback plan", [{"title": "Edit the footer", "text": "edit d.py", "files": ["d.py"]}])
bs("queue", {"id": pfz})
os.environ.update(STUB_HOLD="1")
os.environ["AXF_PIPELINE_SPLITTER"] = "echo 'I cannot do that'"
try:
    a_pass()
finally:
    os.environ["AXF_PIPELINE_SPLITTER"] = "off"
p = plan_of(pfz)
loud = [a for a in run("pipeline.alerts", {"open": True})["alerts"] if a["key"] == f"pipeline:splitter-fallback:{pfz}"]
check(p["status"] == "building" and "buildSteps" not in p and "SPLITTER FELL BACK" in ((p.get("build") or {}).get("pipeline") or {}).get("note", "")
      and any(ln.startswith("SPLITTER FELL BACK: Fable did not design this build's steps") for ln in ((p.get("build") or {}).get("split") or {}).get("lines") or []),
      "when Fable cannot design the steps the plan's own steps are built the way of before, and the build's note and split log say so loudly", [(p.get("build") or {}).get("pipeline"), (p.get("build") or {}).get("split")])
check(len(loud) == 1 and loud[0]["severity"] == "error" and "SPLITTER FELL BACK" in loud[0]["body"], "and an alert tells Brett the splitter fell back on that build", loud)
(HD / f"go-pv1-{pfz}-{fz1}"[:51]).write_text("")
os.environ.update(STUB_HOLD="", STUB_CMD="")
run("pipeline.give-up", {"id": pfz, "confirm": True, "why": "test over"})

# the splitter is never again told to keep the plan's steps as they are, and the dry run that shows the old way and the
# new way side by side (Dec 29 2026): split_proven.py. Then the same on what the real host asked at the take above
_sv = importlib.util.spec_from_file_location("pipeline_split_proven", HERE / "split_proven.py")
SV = importlib.util.module_from_spec(_sv)
_sv.loader.exec_module(SV)
_dsp = importlib.util.spec_from_file_location("pipeline_dry_split", HERE / "dry_split.py")
DSP = importlib.util.module_from_spec(_dsp)
_dsp.loader.exec_module(DSP)
SV.run(PV.splitter, PV, DSP, check, TMP, D)
# the pass after the design adds no waits the design did not give, and a file a step's text only mentions is not a file
# it changes (Dec 30 2026): host/test_splitter_waits.py
_sw = importlib.util.spec_from_file_location("pipeline_splitter_waits", HERE / "host" / "test_splitter_waits.py")
SW = importlib.util.module_from_spec(_sw)
_sw.loader.exec_module(SW)
SW.run(PV.splitter, check, TMP)
# no rounds (Dec 30 2026): the runner plan fills every step slot, and on the host every step of a build with more than
# one step works in a worktree of its own, started as soon as the plan says it can (each file has its own scratch repo)
for _side in ("test_runner_slots.py", "test_own_worktree.py", "test_fill_slots.py"):
    _r = subprocess.run([sys.executable, str(HERE / "host" / _side)], capture_output=True, text=True, timeout=600)
    check(_r.returncode == 0, f"no rounds: host/{_side} passes", (_r.stdout + _r.stderr)[-900:])
# a step's end ends every process it started (Jan 2 2027): real processes on a private tmux server, each way a step ends
_r = subprocess.run([sys.executable, str(HERE / "host" / "test_step_cleanup.py")], capture_output=True, text=True, timeout=600)
check(_r.returncode == 0, "step cleanup: host/test_step_cleanup.py passes", (_r.stdout + _r.stderr)[-900:])
asked_at_take = (TMP / "design-prompts.log").read_text()
check(asked_at_take.count("You are the AmberX AXF build pipeline's splitting stage.") == 1 and "Design the build steps for the plan below" in asked_at_take
      and "p1. Make the list and its sorting" in asked_at_take and not SV.KEEP_RE.search(asked_at_take),
      "never keep, end to end: the one thing the real host asked the splitter at the take was the design brief, with the plan's steps as planning notes and no word of keeping them",
      [asked_at_take.count("splitting stage"), [m.group(0) for m in SV.KEEP_RE.finditer(asked_at_take)]])

# a build that could use more slots than it does, with the real Build Studio and real passes: three steps that all
# change one file never run two side by side, so the build says so with the reason and Brett is told once
os.environ.update(STUB_TOUCH="a.py", STUB_HOLD="1", STUB_CMD="")
slots_total = (bs("pipeline.slots").get("slots") or {}).get("total") or 0
pns, (ns1, ns2, ns3) = new_plan("Serial plan", [{"title": "Add the list", "text": "edit a.py"}, {"title": "Sort the list", "text": "edit a.py"}, {"title": "Count the list", "text": "edit a.py"}])
bs("queue", {"id": pns})
a_pass()
p = plan_of(pns)
lines = ((p.get("build") or {}).get("split") or {}).get("lines") or []
key = f"pipeline:more-slots:{pns}"
told = [a for a in run("pipeline.alerts", {"open": True})["alerts"] if a["key"] == key]
check(slots_total >= 2 and p["status"] == "building" and any(ln.startswith(f"COULD USE MORE SLOTS: 3 steps and never two side by side, with {slots_total} step slots") for ln in lines)
      and "what ties the steps together: every step changes a.py" in lines and [ln for ln in lines if ln.startswith("round ")] == ["round 1: step 1", "round 2: step 2", "round 3: step 3"],
      "three steps that never run two side by side: the build's split log says it could use more slots, and what ties the steps together", [slots_total, p["status"], lines])
check(len(told) == 1 and told[0]["severity"] == "warning" and told[0].get("phone") is True and "every step changes a.py" in told[0]["body"] and told[0]["title"] == "Could use more slots: Serial plan",
      "and Brett is told once: one warning, marked for the phone, with the reason", told)
first_at = told[0]["firstAt"] if told else 0
a_pass()
told = [a for a in run("pipeline.alerts", {"open": True})["alerts"] if a["key"] == key]
check(len(told) == 1 and told[0]["firstAt"] == first_at, "a later pass does not tell it again", told)
(HD / f"go-pv1-{pns}-{ns1}"[:51]).write_text("")
run("pipeline.give-up", {"id": pns, "confirm": True, "why": "test over"})
a_pass()

# no rounds (Dec 30 2026), with the real Build Studio and real passes: step 3 needs step 1's work (both change a.py),
# step 2 needs nothing. Once step 1 is done step 3 starts while step 2 still runs: no step waits for a round, so no
# slot stays empty and the idle-slots alert never opens. (A build still in rounds is told as before: below.)
pis, (is1, is2, is3) = new_plan("Idle plan", [{"title": "Add the table", "text": "edit a.py"}, {"title": "Add the chart", "text": "edit b.py"}, {"title": "Sort the table", "text": "edit a.py"}])
ni = {k: f"pv1-{pis}-{k}"[:48] for k in (is1, is2, is3)}
os.environ.update(STUB_TOUCH="", STUB_HOLD="1", I2=is2, STUB_CMD='case "$name" in *"$I2"*) echo "by $name" >> b.py;; *) echo "by $name" >> a.py;; esac')
bs("queue", {"id": pis})
passes_until(lambda: ni[is1] in launches() and ni[is2] in launches(), 6)
key = f"pipeline:idle-slots:{pis}"
check(ni[is3] not in launches() and (plan_of(pis).get("build") or {}).get("noRounds") is True and not PV.idle_slots(pis)
      and not [a for a in run("pipeline.alerts", {"open": True})["alerts"] if a["key"] == key],
      "no rounds: Build Studio keeps the build's noRounds mark; the step that needs step 1's work waits for it, nothing is claimed idle",
      [launches(), (plan_of(pis).get("build") or {}).get("noRounds"), PV.idle_slots(pis)])
(HD / f"go-{ni[is1]}").write_text("")
ended(ni[is1])
passes_until(lambda: plan_of(pis)["steps"][2]["status"] == "running", 6)
p = plan_of(pis)
check([x["status"] for x in p["steps"]] == ["done", "running", "running"] and PV.idle_slots(pis) is None
      and not [a for a in run("pipeline.alerts", {"open": True})["alerts"] if a["key"] == key],
      "no rounds: step 1 is done and step 3 starts while step 2 still runs; no slot stays empty, no idle-slots alert", [[x["status"] for x in p["steps"]], PV.idle_slots(pis)])
# a build still in rounds (what idle_slots answers for one): quiet when first seen; after ten minutes Brett is told once
# and the split log says it; it closes once the step started
idle_now = {"id": pis, "title": "Idle plan", "free": 1, "total": 6, "steps": [{"id": is3, "n": 3, "title": "Sort the table", "round": 2}], "round": 1, "running": [2],
            "why": "1 step slot is free and step 3 ('Sort the table') could start, but it waits for round 2 while step 2 still runs."}
t = D.Teller(ST.Door(), ST.Refused)
D.tell_slots(t, {"idle": [idle_now]}, t.open(), time.time(), log=lambda bid, ls: PV.split_log_add(bid, ls, "test"))
quiet = [a for a in run("pipeline.alerts", {"open": True})["alerts"] if a["key"] == key]
check(len(quiet) == 1 and quiet[0]["severity"] == "info" and not quiet[0].get("phone"), "idle slots (a build in rounds): first seen, one quiet alert", quiet)
D.tell_slots(t, {"idle": [idle_now]}, t.open(), time.time() + 11 * 60, log=lambda bid, ls: PV.split_log_add(bid, ls, "test"))
D.tell_slots(t, {"idle": [idle_now]}, t.open(), time.time() + 14 * 60, log=lambda bid, ls: PV.split_log_add(bid, ls, "test"))
p = plan_of(pis)
lines = ((p.get("build") or {}).get("split") or {}).get("lines") or []
loud = [a for a in run("pipeline.alerts", {"open": True})["alerts"] if a["key"] == key]
check(len(loud) == 1 and loud[0]["severity"] == "warning" and loud[0].get("phone") is True and "Free for 1" in loud[0]["body"] and loud[0]["firstAt"] == quiet[0]["firstAt"],
      "idle slots: after ten minutes the same alert is told once: a warning, marked for the phone", loud)
check(len([ln for ln in lines if "step slots stayed empty for 1" in ln and "step 3 ('Sort the table') could start" in ln]) == 1
      and any(ln.startswith("step 1 model: ") for ln in lines) and p["status"] == "building",
      "idle slots: the build's split log has the line, once, after the lines of the split; nothing else of the build moved", lines)
D.tell_slots(t, {"idle": []}, t.open(), time.time() + 15 * 60)
check(not [a for a in run("pipeline.alerts", {"open": True})["alerts"] if a["key"] == key], "idle slots: once the step started the alert closes")
for k in (is2, is3):
    (HD / f"go-{ni[k]}").write_text("")
run("pipeline.give-up", {"id": pis, "confirm": True, "why": "test over"})
a_pass()
os.environ.update(STUB_TOUCH="", STUB_HOLD="", STUB_CMD="")

# two steps side by side change a file neither named, with the real Build Studio and real passes: the first is kept,
# the other runs again on top of it, the build's history says so, and the next split of a like step knows the file
os.environ.update(STUB_TOUCH="", STUB_HOLD="", STUB_CMD='f=e.py; case "$name" in *"$CLASH_B"*) f=f.py;; esac; echo "by $name" > "$f"; echo "by $name" > a.py')
pc, (ca, cb) = new_plan("Clash plan", [{"title": "Add the export button", "text": "edit e.py"}, {"title": "Tidy the footer links", "text": "edit f.py"}])
os.environ["CLASH_B"] = cb
bs("queue", {"id": pc})
passes_until(lambda: all(x["status"] == "done" for x in plan_of(pc)["steps"]), 24)
p = plan_of(pc)
whys = [h.get("why") or "" for h in p.get("history") or []]
check(all(x["status"] == "done" for x in p["steps"]) and any(w.startswith("Clash in a.py: step 2 runs again on top of step 1, which finished first and is kept. Cost:") for w in whys)
      and any(w.startswith("Clash settled: step 2 ran again and is in.") for w in whys),
      "a real clash, end to end: both steps end done and the build's history says what clashed, which step ran again and what it cost", [[x["status"] for x in p["steps"]], whys[-6:]])
check([c.get("state") for c in (p.get("build") or {}).get("clashes") or []] == ["again", "in"] and "re-run after a clash" in p["steps"][1]["result"]
      and f"pv1-{pc}-{cb}-c1" in launches() and not refs(f"refs/pv1-jam/{cb}"),
      "the build keeps the clash with the pipeline's own words; the re-run is a run of its own name and no normal try was used", [(p.get("build") or {}).get("clashes"), p["steps"][1]["result"]])
check(p["steps"][0].get("beyond") == ["a.py"] and p["steps"][1].get("beyond") == ["a.py"], "what each step changed beyond its forecast is kept by Build Studio", p["steps"])
run("pipeline.give-up", {"id": pc, "confirm": True, "why": "test over"})
os.environ.update(STUB_TOUCH="m.py", STUB_CMD="", STUB_HOLD="1")
pl, (la, lb) = new_plan("Like plan", [{"title": "Add an export button", "text": "edit e.py"}, {"title": "Change the sort order", "text": "edit n.py"}])
bs("queue", {"id": pl})
known = {x["id"]: x.get("forecast") for x in next((b for b in ST.ShellStudio(ST.Door()).queued() if b["id"] == pl), {}).get("steps") or []}
check(known.get(la, {}).get("files") == ["a.py"] and known.get(lb) is None, "a step like one seen before is handed out with the file that one changed beyond its forecast; another step is not", known)
passes_until(lambda: plan_of(pl)["status"] == "building", 6)
p = plan_of(pl)
check(p["steps"][0]["files"] == ["e.py", "a.py"] and p["steps"][1]["files"] == ["n.py"] and any("also a.py" in ln and "beyond its forecast before" in ln for ln in ((p.get("build") or {}).get("split") or {}).get("lines") or []),
      "the next split of a similar step knows better: the file is in its forecast, and the split log says where it came from", [p["steps"][0]["files"], ((p.get("build") or {}).get("split") or {}).get("lines")])
for x in p["steps"]:
    (HD / f"go-pv1-{pl}-{x['id']}"[:51]).write_text("")
os.environ.update(STUB_HOLD="")
run("pipeline.give-up", {"id": pl, "confirm": True, "why": "test over"})

# 5. the file list is a hard fence; a merged branch's files are not the step's ───────────────────────────────────────────
LN = PV.launcher
W = TMP / "fence"
sh("worktree", "add", "-q", "-b", "claude/pv1-p-fence", str(W), "origin/main", cwd=SCR)
since = sh("rev-parse", "HEAD", cwd=W)
other = TMP / "other"
sh("clone", "-q", str(ORIGIN), str(other))
(other / "from-main.py").write_text("main moved\n"); (other / "o.py").write_text("main changed o\n")
sh("add", "-A", cwd=other); sh("commit", "-qm", "main moves on", cwd=other); sh("push", "-q", "origin", "HEAD:main", cwd=other)
item = {"id": "p-fence", "steps": [{"id": "s-f", "title": "edit m", "files": ["m.py"], "brief": "b"}]}
(W / "m.py").write_text("the step's work\n"); sh("add", "-A", cwd=W); sh("commit", "-qm", "step work", cwd=W)
sh("fetch", "-q", "origin", cwd=W); sh("merge", "-q", "--no-edit", "origin/main", cwd=W)
r = LN.finish_step(item, "s-f", W, since)
check(r["steps"][0]["status"] == "done" and r["steps"][0]["files"] == ["m.py"] and r["merged"] == ["from-main.py", "o.py"] and r["outside"] == [] and "came in with a merged branch" in r["steps"][0]["result"],
      "a step that merged main: the files the merge brought are not counted against its list (before: the step failed for them)", r)
(W / "stray.py").write_text("not on the list\n")
r = LN.finish_step(item, "s-f", W, since)
check(r["steps"][0]["status"] == "failed" and r["outside"] == ["stray.py"] and "stray.py" in r["steps"][0]["result"] and "from-main.py" not in r["steps"][0]["result"],
      "a file the step itself added outside its list still fails it, and only that file is named", r)
(W / "stray.py").unlink()
(W / "o.py").write_text("main changed o\nand the step changed it too\n"); sh("add", "-A", cwd=W); sh("commit", "-qm", "edit a merged file", cwd=W)
r = LN.finish_step(item, "s-f", W, since)
check(r["steps"][0]["status"] == "failed" and r["outside"] == ["o.py"], "a file the merge brought and the step then changed itself is the step's doing", r)
W2 = TMP / "fence-ff"
sh("worktree", "add", "-q", "-b", "claude/pv1-p-ff", str(W2), since, cwd=SCR)
sh("merge", "-q", "--ff-only", "origin/main", cwd=W2)
(W2 / "m.py").write_text("work after a fast-forward\n")
r = LN.finish_step({**item, "id": "p-ff"}, "s-f", W2, since)
check(r["steps"][0]["status"] == "done" and r["merged"] == ["from-main.py", "o.py"] and r["steps"][0]["files"] == ["m.py"], "the same when main came in by a fast-forward (no merge commit to tell by)", r)
check(LN.with_fence({"brief": "x", "files": ["a"]}).endswith(LN.FENCE + "\n") and LN.with_fence({"brief": "x", "files": ["a"], "filesFrom": "splitter"}) == "x" and LN.with_fence({"brief": "x", "files": []}) == "x",
      "the fence line goes on a step whose list is the plan's own; not on the splitter's guess, not on a step with no list")

# 6. a step asked to stop ────────────────────────────────────────────────────────────────────────────────────────────────
pkill, (skill,) = new_plan("Stop me", [{"title": "edit b", "files": ["b.py"]}])
namekill = f"pv1-{pkill}-{skill}"[:48]
os.environ.update(STUB_TOUCH="b.py", STUB_HOLD="1")
bs("queue", {"id": pkill})
a_pass()
check(step_of(pkill)["status"] == "running", "a step is running")
k = bs("step.kill", {"id": pkill, "step": skill, "by": "Brett", "why": "it is going in circles"})
check(k.get("ok") is True and len(bs("pipeline.kills")["kills"]) == 1, "Build Studio asks the pipeline to stop it (pipeline.kills)", k)
a_pass()
(HD / f"go-{namekill}").write_text("")
os.environ["STUB_HOLD"] = ""
p = plan_of(pkill)
check(p["steps"][0]["status"] == "failed" and "stopped by hand by Brett" in p["steps"][0]["result"] and p["status"] == "failed" and not bs("pipeline.kills")["kills"],
      "the pass stops the run and reports the step failed with who asked; the build fails and frees the line", [p["status"], p["steps"][0].get("result")])
check(any(a["key"] == f"pipeline:failed:{pkill}" and a["severity"] == "error" for a in run("pipeline.alerts")["alerts"]), "and Brett is told the build was given up on")
ended(namekill)

# 7. a restart in the middle of a step ───────────────────────────────────────────────────────────────────────────────────
pr_, (sr, _sr2) = new_plan("Restart me", [{"title": "edit c", "files": ["c.py"]}, {"title": "edit d", "files": ["d.py"]}])
namer = f"pv1-{pr_}-{sr}"[:48]
os.environ.update(STUB_TOUCH="c.py d.py", STUB_HOLD="1")
bs("queue", {"id": pr_})
a_pass()
check(step_of(pr_)["status"] == "running", "a step is running when the host process goes away")
D, PV, DRV, ST = load_drive()   # a new process: nothing of the old one is left
check(a_pass() == 0 and step_of(pr_)["status"] == "running", "the new process finds the step still running and leaves it alone")
for f in (f"go-{namer}", f"go-pv1-{pr_}-{step_of(pr_, 1)['id']}"[:51]):
    (HD / f).write_text("")
os.environ["STUB_HOLD"] = ""
check(ended(namer), "the run ends while nobody watched")
passes_until(lambda: step_of(pr_)["status"] == "done")
check(step_of(pr_)["status"] == "done", "and its end is collected by the pass after the restart")
# a pass cut off between "reported running" and the launch: the step is running in Build Studio, and nothing of a run exists
pc, (sc_,) = new_plan("Cut off", [{"title": "edit e", "files": ["e.py"]}])
namec = f"pv1-{pc}-{sc_}"[:48]
bs("queue", {"id": pc})
os.environ.update(STUB_TOUCH="e.py", AXF_PIPELINE_HEADLESS=str(TMP / "not-there.sh"))
a_pass()   # host not ready: nothing starts, but the build may be split
os.environ["AXF_PIPELINE_HEADLESS"] = str(stub)
s = ST.ShellStudio(ST.Door()); s.driving()
if plan_of(pc)["status"] == "queued":
    s.report({"id": pc, "status": "building", "note": "split"})
s.report({"id": pc, "steps": [{"id": sc_, "status": "running", "result": "try 1 of 3: started"}]})   # … and here the process died
check(step_of(pc)["status"] == "running" and namec not in launches(), "a step reported running whose launch never happened")
passes_until(lambda: namec in launches())
check(namec in launches() and ended(namec), "is put back and started by the next pass (before: left alone for good)", step_of(pc))
passes_until(lambda: step_of(pc)["status"] == "done")
check(step_of(pc)["status"] == "done", "and finishes")

# 8. a console that does not answer; two passes at once ─────────────────────────────────────────────────────────────────
import contextlib  # noqa: E402
import io  # noqa: E402

os.environ["AXF_PIPELINE_DOOR"] = "http://127.0.0.1:9"
out = io.StringIO()
with contextlib.redirect_stdout(out):
    code = D.main(["pass"])
check(code == 0 and "trying again on the next pass" in out.getvalue(), "a console that does not answer: the pass ends quietly and is made again later (the old console is never asked)", out.getvalue())
os.environ["AXF_PIPELINE_DOOR"] = URL
held = D.lock()
out = io.StringIO()
with contextlib.redirect_stdout(out):
    code = D.main(["pass"])
check(held is not None and code == 0 and "another pass is running" in out.getvalue(), "a pass while another holds the lock does nothing (the lock is the old pipeline's own file on the VPS)", out.getvalue())
os.close(held.fd)
check(D.LOCK == "/run/axf-pipeline-v1.lock", "the lock file is the one the old pipeline's cron line takes (its host part's `flock -n /run/axf-pipeline-v1.lock`)")

# 9. a build he denied; the alert turns loud; giving up ─────────────────────────────────────────────────────────────────
pd = pj
passes_until(lambda: plan_of(pd)["status"] == "testing")
n = plan_of(pd)["build"]["pr"]["number"]
gate_says("failure", "Brett denied it in the sandbox: the button is too small")
green(pd); pr_view(n, pd)
passes_until(lambda: plan_of(pd)["status"] == "built", 4)
a_pass()
live = run("pipeline.status")["passes"]["live"]
mine = [x for x in live["stuck"] if x["id"] == pd]
check(plan_of(pd)["status"] == "built" and mine and mine[0]["reason"] == "sandbox-denied" and "the button is too small" in mine[0]["why"] and "re-plan" in mine[0]["doing"],
      "a build Brett denied does not merge: it holds the line with his note and what to do", live["stuck"])
key = f"pipeline:stuck:{pd}:sandbox-denied"
a0 = [a for a in run("pipeline.alerts", {"open": True})["alerts"] if a["key"] == key]
check(len(a0) == 1 and a0[0]["severity"] == "info", "one quiet alert for it", a0)
t = D.Teller(ST.Door(), ST.Refused)
D.tell(t, {"stuck": [{"id": pd, "title": "Jammed", "reason": "sandbox-denied", "why": mine[0]["why"], "doing": mine[0]["doing"]}]}, now=time.time() + 16 * 60, back=None)
a1 = [a for a in run("pipeline.alerts", {"open": True})["alerts"] if a["key"] == key]
check(len(a1) == 1 and a1[0]["severity"] == "error" and "Stuck for 1" in a1[0]["body"] and a1[0]["firstAt"] == a0[0]["firstAt"] and a1[0]["meta"]["otherWay"] == "by Phone Connect",
      "after 15 minutes the same alert turns loud, once, and says it goes to the phone through Phone Connect", a1)
g = run("pipeline.give-up", {"id": pd, "confirm": True, "by": "Brett", "why": "denied"})
(HD / "gh-statuses").unlink()
a_pass()
check(g.get("gaveUp") == pd and plan_of(pd)["status"] == "failed" and not [a for a in run("pipeline.alerts", {"open": True})["alerts"] if a["key"] == key],
      "given up on from the Pipeline plugin: Build Studio shows it failed and the alert closes on the next pass", g)

# 9b. a made-up build in the test lane (Dec 27 2026): three steps on different files and one that changes another
# step's file anyway. The four run at once, each in a worktree of its own; the clash is caught, the step that finished
# first is kept and the other runs again on top of it; all the work is in ONE pull request; nothing lands on main
main_before = sh("ls-remote", str(ORIGIN), "refs/heads/main").split()[0]
gh_before = (HD / "gh.log").read_text()
pm, (m1, m2, m3, m4) = new_plan("Made-up build", [{"title": "Alpha", "text": "edit a.py"}, {"title": "Bravo", "text": "edit b.py"},
                                                   {"title": "Charlie", "text": "edit c.py"}, {"title": "Delta", "text": "edit d.py"}])
nm = {k: f"pv1-{pm}-{k}"[:48] for k in (m1, m2, m3, m4)}
os.environ.update(STUB_TOUCH="", STUB_HOLD="1", M1=m1, M2=m2, M3=m3, M4=m4, STUB_CMD='pwd > "$AXF_HEADLESS_DIR/$name.cwd"; case "$name" in '
                  '*"$M1"*) echo "alpha was here" >> a.py;; *"$M2"*) echo "bravo was here" >> b.py;; *"$M3"*) echo "charlie was here" >> c.py;; '
                  '*"$M4"*-c1) echo "delta was here" >> d.py; echo "delta too" >> a.py;; *"$M4"*) echo "delta was here" >> d.py; echo "delta first" >> a.py;; esac')
check(bs("test-lane", {"id": pm}).get("ok") is True, "made-up build: sent to the test lane")
passes_until(lambda: all(n in launches() for n in nm.values()), 6)
p = plan_of(pm)
cwds = {k: (HD / f"{n}.cwd").read_text().strip() if (HD / f"{n}.cwd").exists() else "" for k, n in nm.items()}
check(p.get("lane", "test") == "test" and [x["status"] for x in p["steps"]] == ["running"] * 4 and len(set(cwds.values())) == 4
      and all(c.endswith(f"{pm}-step-{k}") for k, c in cwds.items()) and not any(f'"name":"{n}"' in (HD / "events.jsonl").read_text() for n in nm.values()),
      "made-up build: the three steps on different files and the fourth all run at once, each in a worktree of its own", [[x["status"] for x in p["steps"]], cwds])
check([x["files"] for x in p["steps"]] == [["a.py"], ["b.py"], ["c.py"], ["d.py"]] and not any(M_.get("after") for M_ in p["steps"]),
      "made-up build: the forecast put no two of them on the same file (the fourth changes a.py without saying so)", [x["files"] for x in p["steps"]])
(HD / f"go-{nm[m4]}-c1").write_text("")   # the re-run, when it comes, ends at once
for k in (m1, m2, m3, m4):                # Alpha ends first, Delta last
    (HD / f"go-{nm[k]}").write_text("")
    ended(nm[k])
    time.sleep(1.1)                       # the order the runs ended in is read to the second
os.environ["STUB_HOLD"] = ""
passes_until(lambda: plan_of(pm)["status"] in ("testing", "built", "failed"), 24)
p = plan_of(pm)
whys = [h.get("why") or "" for h in p.get("history") or []]
check(all(x["status"] == "done" for x in p["steps"]) and any(w.startswith("Clash in a.py: step 4 runs again on top of step 1, which finished first and is kept.") for w in whys)
      and any(w.startswith("Clash settled: step 4 ran again and is in.") for w in whys) and f"{nm[m4]}-c1" in launches()
      and [n for n in launches() if n.startswith(f"pv1-{pm}-")].count(nm[m1]) == 1,
      "made-up build: the clash in a.py is caught; the step that finished first is kept and not run again, the other runs again on top of it", [[x["status"] for x in p["steps"]], whys[-6:]])
check(p["steps"][3].get("beyond") == ["a.py"], "made-up build: the file the fourth step changed beyond its forecast is kept for the next split", p["steps"][3])
made = [ln for ln in (HD / "gh.log").read_text()[len(gh_before):].splitlines() if ln.startswith("pr create") and f"claude/pv1-{pm}" in ln]
branch = f"refs/heads/claude/pv1-{pm}"
tip = (sh("ls-remote", str(ORIGIN), branch).split() or [""])[0]
sh("fetch", "-q", "origin", branch, cwd=SCR)
changed = sorted(sh("diff", "--name-only", f"{main_before}..{tip}", cwd=SCR).split())
a_now = sh("show", f"{tip}:a.py", cwd=SCR).splitlines()
check(p["status"] == "testing" and len(made) == 1 and (p.get("build") or {}).get("pr", {}).get("number") and changed == ["a.py", "b.py", "c.py", "d.py"]
      and a_now == ["a.py", "alpha was here", "delta too"] and sh("show", f"{tip}:d.py", cwd=SCR).splitlines()[-1] == "delta was here",
      "made-up build: all four steps' work is in ONE pull request (one branch, one `pr create`), the clashing file with both steps' lines", [p["status"], made, changed, a_now])
n_pr = p["build"]["pr"]["number"]
green(pm); pr_view(n_pr, pm)
passes_until(lambda: plan_of(pm)["status"] == "built", 8)
for _ in range(3):
    a_pass()
log_now = (HD / "gh.log").read_text()[len(gh_before):]
check(plan_of(pm)["status"] == "built" and sh("ls-remote", str(ORIGIN), "refs/heads/main").split()[0] == main_before and f"pr merge {n_pr}" not in log_now
      and not (HD / f"landed-{n_pr}").exists(),
      "made-up build: CI green and it is over at built; nothing landed on main (main is the commit it was, no merge was asked)", [plan_of(pm)["status"], [ln for ln in log_now.splitlines() if "merge" in ln]])
tl = run("pipeline.status")["passes"]["test"]
left = [x.name for x in (PV1 / "worktrees").iterdir() if x.name.startswith(f"{pm}-step-")]
check(tl["state"] != "stuck" and not tl["stuck"] and not left and not any(x["id"] == pm for x in ST.ShellStudio(ST.Door()).running("test")),
      "made-up build: over at built it is no longer the pipeline's to move (the test lane is free, not stuck), and no step worktree is left", [tl.get("note"), tl.get("stuck"), left])
os.environ.update(STUB_TOUCH="m.py", STUB_CMD="", STUB_HOLD="1")

# 10. the test lane; off; the driver handed back ────────────────────────────────────────────────────────────────────────
pt, (st_,) = new_plan("Drill", [{"title": "edit f", "files": ["f.py"]}])
os.environ.update(STUB_TOUCH="f.py")
check(bs("test-lane", {"id": pt}).get("ok") is True, "a plan is sent to the test lane")
a_pass()
tp = run("pipeline.status")["passes"]["test"]
check(tp and tp["lane"] == "test" and any("Drill: taken from the queue" in d for d in tp["did"]) and plan_of(pt)["status"] in ("building", "testing")
      and not any("Drill" in d for d in run("pipeline.status")["passes"]["live"]["did"]), "the test lane's pass takes it, in its own lane, and is recorded apart", tp)
ended(f"pv1-{pt}-{st_}"[:48])
check(run("pipeline.settings.set", {"key": "testLane", "value": False}).get("ok") is True, "the test lane is switched off in the settings")
before = run("pipeline.status")["passes"]["test"]["seenAt"]
a_pass(); a_pass()
check(run("pipeline.status")["passes"]["test"]["seenAt"] == before, "and the host no longer makes the test lane's pass")
check(run("pipeline.off", {"confirm": True, "by": "Brett"}).get("switched") is True, "the pipeline is switched off")
refused = bs("driver.release", {"confirm": True})
check(refused.get("ok") is False and "still on" in refused.get("message", ""), "the driver cannot be handed back while Build Studio still hears the pipeline", refused)
n_launch = len(launches())
a_pass()
check(bs("pipeline.status")["pipeline"]["state"] == "off" and len(launches()) == n_launch, "the next pass tells Build Studio the pipeline is off, and moves nothing")
back = bs("driver.release", {"confirm": True, "by": "Brett"})
check(back.get("switched") is True, "now the driver can be handed back", back)
run("pipeline.on", {"confirm": True})   # refused: the driver is off here again
check(run("pipeline.switch")["on"] is False and run("pipeline.on", {"confirm": True}).get("ok") is False, "and with the driver off here the pipeline cannot be switched on: never two pipelines")
out = io.StringIO()
with contextlib.redirect_stdout(out):
    code = D.main(["status"])
said = json.loads(out.getvalue())
check(code == 0 and said["switch"]["on"] is False and said["driver"]["on"] is False and said["host"] == "ready" and "door" in said, "`drive.py status` says the switch, who drives and whether the host can run builds", out.getvalue()[:400])
keys = http("GET", "/test/keys")["keys"]
check(keys and all(k == "settings.json" or re.match(r"tables/(state|passes|alerts)/", k) for k in keys), "everything the plugin kept is in its own tables and settings on axHub", keys)
check(not list(HERE.glob("*.json.tmp")) and sorted(x.name for x in PV1.iterdir()) == ["briefs", "worktrees"], "the host keeps only build workspace (worktrees, briefs): no data file of its own", [x.name for x in PV1.iterdir()])

http("POST", "/test/stop")
try:
    console.wait(timeout=10)
except subprocess.TimeoutExpired:
    pass   # ended with its whole group at exit (_end_console)
import shutil  # noqa: E402

# 11. each step goes where the switch says: RunPod or the VPS ─────────────────────────────────────────────────────────
# A console of its own: the real shell with the real Build Studio, the real RunPod app and the Pipeline plugin, loaded
# from their folders. Made up: RunPod itself (api.runpod.io) and the runner on each build pod, behind fetch. A made-up
# pod really does its step: it clones the step's branch from the scratch origin, changes the step's files, commits
# and pushes, so what comes back to the host is real git. Everything is driven by `drive.one_pass`, as the timer runs it.
POD_CONSOLE = r"""
import * as http from 'node:http';
import * as path from 'node:path';
import * as url from 'node:url';
import * as fs from 'node:fs';
import * as cp from 'node:child_process';

const [repo, origin, work] = process.argv.slice(2);
const imp = (p: string) => import(url.pathToFileURL(path.join(repo, p)).href);
const { createAmberxShell } = await imp('framework/core/amberx-shell.ts');
const { createPluginLoader } = await imp('framework/core/amberx-plugin-loader.ts');
const { createAppRegistry } = await imp('framework/core/amberx-apps.ts');
const { readPluginFolders } = await imp('apps/devconsole/server/files.ts');
const { pluginSource } = await imp('apps/devconsole/server/plugins.ts');
const { createDataStore, memoryBackend, ownerStore } = await imp('framework/core/data-store.mjs');

const RP_KEY = 'made-up-runpod-key-0123456789';
const rp: any = { pods: [], made: [], balance: 40, down: false, hold: false, n: 0, doorDown: false };
const runners = new Map<string, any>();
const starts: any[] = [];   // every step a made-up pod was sent, in order
const runnerOf = (pod: string) => { if (!runners.has(pod)) runners.set(pod, { bootId: `boot-${pod}`, steps: new Map(), starts: [], usage: { cpuCores: 0.3, cpuPeak: 0.6, memGb: 0.4, seconds: 12.4, gpu: false, machine: { cores: 8, memGb: 16 }, samples: 3 } }); return runners.get(pod); };
const stopped: string[] = [];   // every step a made-up pod was told to stop
const res = (status: number, body?: unknown) => ({ status, ok: status < 400, text: async () => (body === undefined ? '' : JSON.stringify(body)), json: async () => body, body: null });
const CPUS = [{ id: 'cpu5c', name: 'Compute', group: 'cpu5', vcpu: { min: 2, max: 64 }, ramGbPerVcpu: 2, price: { securePerVcpu: 0.03 }, availability: 'HIGH' }];
const onOrigin = (branch: string): string => { try { return cp.execFileSync('git', ['--git-dir', origin, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`], { encoding: 'utf8' }).trim(); } catch { return ''; } };

/** A made-up pod does its step for real: the step's branch from the origin, its files changed, committed and pushed. */
function finish(r: any, st: any, how = 'done') {
  if (st.ended) return;
  if (how !== 'done') { Object.assign(st, { state: 'failed', ended: true, why: 'The run ended with code 1.', exitCode: 1, usage: r.usage }); return; }
  const dir = fs.mkdtempSync(path.join(work, 'pod-'));
  const git = (...a: string[]) => cp.execFileSync('git', ['-c', 'user.name=pod', '-c', 'user.email=pod@pod', ...a], { cwd: dir, encoding: 'utf8' }).trim();
  try {
    cp.execFileSync('git', ['clone', '-q', '--branch', st.branch, origin, dir]);
    // a step changes its own files; a run that settles a clash with main resolves the files git could not merge
    const m = /(?:Files this step may touch|Files git could not merge \(they hold conflict markers\)):\n((?:- .+\n?)+)/.exec(st.brief);
    const files = m ? m[1].split('\n').map((x: string) => x.replace(/^- /, '').trim()).filter((x: string) => x && !x.endsWith('/')) : ['pod.txt'];
    for (const f of files) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), `changed on a pod by ${st.id}\n`); }
    git('add', '-A'); git('commit', '-qm', st.commitMessage || 'a step on a pod'); git('push', '-q', 'origin', `HEAD:refs/heads/${st.branch}`);
    Object.assign(st, { state: 'done', ended: true, commit: git('rev-parse', 'HEAD'), exitCode: 0, usage: r.usage });
    st.log.push('committed and pushed');
  } catch (e: any) {
    Object.assign(st, { state: 'failed', ended: true, why: `the made-up pod could not do its step: ${String(e?.message ?? e).slice(0, 300)}`, exitCode: 1 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

(globalThis as any).fetch = async (u: string, init: any = {}) => {
  const at = new URL(String(u));
  const m = String(init.method ?? 'GET');
  const body = typeof init.body === 'string' && init.body ? JSON.parse(init.body) : null;
  const bearer = String(init.headers?.authorization ?? init.headers?.Authorization ?? '');
  const onPod = at.hostname.match(/^([a-z0-9]+)-7300\.proxy\.runpod\.net$/);
  if (onPod) {
    const pod = rp.pods.find((x: any) => x.id === onPod[1]);
    if (!pod || pod.status !== 'RUNNING') throw new Error('the pod is not there');
    const r = runnerOf(onPod[1]!);
    const route = at.pathname;
    if (route === '/health') return res(200, { ok: true, $axf: 'runpod-step-runner@1', bootId: r.bootId, slots: 16, machine: { cores: 64, memGb: 128 } });
    if (bearer !== `Bearer ${pod.env?.AXF_POD_TOKEN}`) return res(401, { error: 'unauthorized' });
    const tell = (st: any) => ({ $axf: 'runpod-step-runner@1', id: st.id, state: st.state, ended: st.ended, why: st.why ?? '', exitCode: st.ended ? (st.exitCode ?? 0) : null, branch: st.branch, commit: st.commit ?? '', pushed: !!st.commit, left: 0, bootId: r.bootId, usage: st.usage ?? null });
    if (route === '/steps' && m === 'GET') return res(200, { steps: [...r.steps.values()].map(tell) });
    if (route === '/steps' && m === 'POST') {
      if (r.steps.has(body.id)) return res(409, { error: 'exists', bootId: r.bootId });
      const st: any = { id: body.id, state: 'running', ended: false, branch: body.branch, brief: String(body.step ?? body.brief ?? ''), commitMessage: body.commitMessage, usage: null,
        log: ['::axf-phase run', `the step said its key: ${body.secrets?.GITHUB_TOKEN ?? ''}`, 'working'] };
      starts.push({ pod: onPod[1], id: body.id, repo: body.repo, branch: body.branch, model: body.model, brief: st.brief.length, keys: Object.keys(body.secrets ?? {}).sort(), claude: body.secrets?.CLAUDE_CODE_OAUTH_TOKEN ?? '',
        startPoint: onOrigin(body.branch) });
      r.steps.set(body.id, st);
      if (!rp.hold) setTimeout(() => finish(r, st), 40);
      return res(202, tell(st));
    }
    const one = route.match(/^\/steps\/([^/]+)(\/log|\/stop)?$/);
    const st = one ? r.steps.get(decodeURIComponent(one[1]!)) : null;
    if (!one || !st) return res(404, { error: 'unknown', bootId: r.bootId });
    if (one[2] === '/log') { const from = Number(at.searchParams.get('from')) || 0; return res(200, { from, next: st.log.length, dropped: 0, lines: st.log.slice(from), ended: st.ended, state: st.state }); }
    if (one[2] === '/stop') { if (!st.ended) { st.state = 'stopped'; st.ended = true; st.usage = r.usage; stopped.push(st.id); } return res(200, tell(st)); }
    if (m === 'DELETE') { r.steps.delete(st.id); return res(200, { ok: true }); }
    return res(200, tell(st));
  }
  if (at.hostname !== 'api.runpod.io') return res(404, { error: 'not made up' });
  if (rp.down) throw new Error('connect ECONNREFUSED');
  const route = at.pathname;
  if (bearer !== `Bearer ${RP_KEY}`) return res(401, { error: 'unauthorized' });
  if (m === 'GET' && route === '/v2/pods') return res(200, { pods: rp.pods });
  if (m === 'POST' && route === '/v2/pods') {
    rp.made.push(body.name);
    // a made-up build pod is a big one (64 cores, 128 GB): the slot limit worked out from its power is more than 12
    const pod = { id: `bp${++rp.n}x`, name: body.name, status: 'RUNNING', cost: 0.24, cpu: { ...body.cpu, vcpuCount: 64 }, image: body.image, env: body.env, ports: body.ports, memoryInGb: 128 };
    rp.pods.push(pod);
    return res(200, pod);
  }
  const one = route.match(/^\/v2\/pods\/([^/]+)(\/action)?$/);
  if (one) {
    const pod = rp.pods.find((x: any) => x.id === one[1]);
    if (!pod) return res(404, { error: 'not found' });
    if (one[2]) pod.status = body?.action === 'stop' ? 'EXITED' : 'RUNNING';
    return res(200, pod);
  }
  if (route === '/v2/catalog/cpus') return res(200, { cpus: CPUS });
  if (route === '/v2/catalog/gpus') return res(200, { gpus: [] });
  if (route === '/v2/billing/balance') return res(200, { balanceAmount: rp.balance, billingMode: 'PREPAID' });
  if (route === '/v2/account/limits') return res(200, { spendRate: { limit: null, current: 0 } });
  if (route === '/v2/registries' && m === 'GET') return res(200, { registries: [] });
  return res(404, { error: 'not made up' });
};

const pluginsDir = path.join(repo, 'apps/devconsole/plugins');
const appManifest = JSON.parse(fs.readFileSync(path.join(repo, 'apps/devconsole/app.manifest.json'), 'utf8'));
const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
const store = (owner: string) => ownerStore(data, owner);
const boot = async () => {
  const shell = createAmberxShell({ store });
  const loader = createPluginLoader({ shell, source: pluginSource(readPluginFolders(pluginsDir)), store });
  const rpApp = await loader.load('runpod');
  const apps = createAppRegistry({ shell, catalog: [appManifest], loader, store });
  await apps.restore();
  const pipe = await loader.load('pipeline');
  return { shell, loader, rpApp, pipe };
};
// the look interval is read once, when Build Studio's parts are made: it is set first, then the console is started again
const first = await boot();
await first.shell.run('build-studio.settings.set', { key: 'pods.pollSeconds', value: 0.05 });
for (const id of ['pipeline', 'build-studio', 'runpod']) await first.loader.unload(id).catch(() => undefined);
const { shell, rpApp, pipe } = await boot();
const run = (command: string, args: Record<string, unknown> = {}) => shell.run(command, args) as Promise<any>;

const state = () => ({
  pods: rp.pods.map((p: any) => ({ id: p.id, status: p.status })), made: rp.made.length,
  starts, stopped,
  steps: [...runners.entries()].flatMap(([pod, r]: any) => [...r.steps.values()].map((s: any) => ({ pod, id: s.id, state: s.state, ended: s.ended, branch: s.branch }))),
});
const server = http.createServer((req: any, res2: any) => {
  let body = '';
  req.on('data', (d: any) => { body += d; });
  req.on('end', async () => {
    const send = (status: number, d: unknown) => { res2.writeHead(status, { 'content-type': 'application/json' }); res2.end(JSON.stringify(d)); };
    try {
      const args = body.trim() ? JSON.parse(body) : {};
      if (req.method === 'POST' && req.url === '/api/shell/run') {
        if (rp.doorDown && String(args.command) === 'build-studio.pipeline.step') return send(500, { ok: false, code: 'failed', message: 'made up: Build Studio does not answer for the step' });
        const r = await run(String(args.command), args.args ?? {});
        return send(r.ok ? 200 : r.code === 'not_available' ? 404 : r.code === 'invalid' ? 400 : 500, r);
      }
      if (req.method === 'POST' && req.url === '/test/hand-over') {
        const st = { ok: true, rev: 1, items: [], queue: [], control: { paused: false }, pipeline: { id: 'none', label: 'No pipeline', built: false, state: 'off', note: '' }, apps: [] };
        const read = await run('build-studio.driver.sync', { state: st, by: 'test' });
        return send(200, { read, took: await run('build-studio.driver.take', { confirm: true, by: 'test' }), loaded: [rpApp.ok, pipe.ok] });
      }
      if (req.method === 'POST' && req.url === '/test/rp') { for (const k of ['hold', 'down', 'balance', 'doorDown']) if (k in args) rp[k] = args[k]; return send(200, state()); }
      if (req.method === 'POST' && req.url === '/test/finish') {
        for (const r of runners.values()) for (const st of r.steps.values()) if (!st.ended && (!args.id || String(st.id).includes(args.id) || String(st.branch).includes(args.id))) finish(r, st, args.how ?? 'done');
        return send(200, state());
      }
      if (req.method === 'POST' && req.url === '/test/kill-pods') { rp.pods.splice(0, rp.pods.length); runners.clear(); return send(200, state()); }   // RunPod no longer has them, and what ran on them is gone
      if (req.method === 'GET' && req.url === '/test/key') return send(200, { key: RP_KEY });
      if (req.method === 'POST' && req.url === '/test/stop') { send(200, { ok: true }); server.close(); setTimeout(() => process.exit(0), 50); return; }
      return send(404, { ok: false, code: 'not_available', message: 'no such path' });
    } catch (e) { send(500, { ok: false, code: 'failed', message: e instanceof Error ? e.message : String(e) }); }
  });
});
await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
console.log(`pipeline test console: http://127.0.0.1:${(server.address() as any).port}`);
"""
print("\nWhere a step runs: RunPod or the VPS (real Build Studio and RunPod app, a made-up RunPod, real git)")
T2 = TMP / "pods"
T2.mkdir()
ORIGIN, SCR, HD, PV1 = T2 / "origin.git", T2 / "scratch", T2 / "headless", T2 / "pv1"
sh("init", "-q", "--bare", "-b", "main", str(ORIGIN))
sh("clone", "-q", str(ORIGIN), str(SCR))
for f in ("m.py", "n.py", "o.py", "x.py", *(f"f{i}.py" for i in range(1, 15))):
    (SCR / f).write_text(f"{f}\n")
sh("add", "-A", cwd=SCR); sh("commit", "-qm", "base", cwd=SCR); sh("push", "-q", "origin", "HEAD:main", cwd=SCR)
HD.mkdir()
shutil.copy(stub, HD / "stub.sh"); shutil.copy(ghs, HD / "gh.sh")
(T2 / "console.mts").write_text(POD_CONSOLE)
(T2 / "podwork").mkdir()
CLAUDE_KEY, GH_KEY = "worker-sign-in-7Q2x9LmN4pR8sT1vZZ", "app-token-5Yh3KdW8zB6cF0aEQQ"
keys_sh = T2 / "keys.sh"
keys_sh.write_text(f"#!/usr/bin/env bash\n[ -f \"{T2}/no-keys\" ] && exit 0\necho CLAUDE_CODE_OAUTH_TOKEN={CLAUDE_KEY}\necho GITHUB_TOKEN={GH_KEY}\n")
keys_sh.chmod(0o755)
console = subprocess.Popen(["npx", "-y", "tsx", str(T2 / "console.mts"), str(REPO), str(ORIGIN), str(T2 / "podwork")], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                           cwd=str(REPO), start_new_session=True)
line = ""
for _ in range(600):
    line = console.stdout.readline()
    if "pipeline test console:" in line or console.poll() is not None:
        break
m = re.search(r"http://127\.0\.0\.1:(\d+)", line)
if not m:
    print(f"the console with the made-up RunPod did not start: {line}{console.stdout.read() if console.poll() is not None else ''}")
    sys.exit(1)
URL = f"http://127.0.0.1:{m.group(1)}"
os.environ.update(
    AXF_PIPELINE_DOOR=URL, AXF_PIPELINE_OLD="off", AXF_PIPELINE_V1_DIR=str(PV1), AXF_PIPELINE_REPO=str(SCR), AXF_PIPELINE_HEADLESS=str(HD / "stub.sh"),
    AXF_HEADLESS_DIR=str(HD), AXF_PIPELINE_GH=str(HD / "gh.sh"), AXF_PIPELINE_GATE="", AXF_PIPELINE_STEP_KEYS=str(keys_sh),
    AXF_PIPELINE_POD_REPO="https://made-up.example/scratch.git", STUB_TOUCH="m.py", STUB_EXIT="0", STUB_HOLD="", STUB_CMD="")
D, PV, DRV, ST = load_drive()
L = PV.launcher


def rp(**set_) -> dict:
    return http("POST", "/test/rp", set_)


def step_do(what: str, **args) -> dict:
    return bs("pipeline.step", {"do": what, **args})


def runs_going() -> list[str]:
    return [f"{r['id']} ({r['state']} on {r['where']})" for r in step_do("list").get("runs") or [] if not r.get("over")]


def live_pass() -> dict:
    return run("pipeline.status")["passes"]["live"]


def until(cond, n: int = 200, gap: float = 0.05) -> bool:
    for _ in range(n):
        if cond():
            return True
        time.sleep(gap)
    return False


def pod_steps(part: str = "") -> list[dict]:
    return [s for s in rp()["steps"] if part in s["id"] or part in s["branch"]]


def origin_heads() -> list[str]:
    return [ln.split("refs/heads/")[-1] for ln in sh("ls-remote", "--heads", str(ORIGIN)).splitlines()]


def run_refs() -> list[str]:
    return sh("for-each-ref", "--format=%(refname)", "refs/pv1-run", "refs/pv1-end", "refs/pv1-pushed", "refs/pv1-pod", cwd=SCR).split()


def name_of(pid: str, sid: str) -> str:
    return f"pv1-{pid}-{sid}"[:48]


over = http("POST", "/test/hand-over")
check(over["took"].get("switched") is True and over["loaded"] == [True, True], "Build Studio, the RunPod app and the Pipeline plugin load into one shell, and the driver is here", over)
check(run("pipeline.on", {"confirm": True, "by": "Brett"}).get("switched") is True and bs("builds-at-once", {"value": 5}).get("ok") is True, "the pipeline is switched on")

# 11a. the switch on VPS: nothing changes, and Build Studio counts and measures the step
pa, (sa,) = new_plan("On the VPS", [{"title": "edit m", "files": ["m.py"]}])
bs("queue", {"id": pa})
os.environ["STUB_HOLD"] = "1"
a_pass()
row = next((r for r in step_do("list").get("runs") or [] if r["id"] == f"{pa}/{sa}"), {})
check(step_of(pa)["status"] == "running" and launches() == [name_of(pa, sa)] and rp()["made"] == 0 and not rp()["starts"],
      "VPS slots on: the step is started by the host's own launcher, as before, and no pod is made", [step_of(pa).get("status"), launches(), rp()])
check(row.get("where") == "vps" and row.get("runBy") == "host" and row.get("state") == "running" and (step_of(pa).get("place") or {}).get("where") == "vps",
      "and Build Studio was asked first: it placed the step on the VPS and holds its slot", row)
(HD / f"go-{name_of(pa, sa)}").write_text("")
os.environ["STUB_HOLD"] = ""
check(ended(name_of(pa, sa)), "(the run ends)")
time.sleep(0.3)   # the keeper's last look: what the run used is kept under its name
a_pass()
row = next((r for r in step_do("list").get("runs") or [] if r["id"] == f"{pa}/{sa}"), {})
check(plan_of(pa)["status"] == "testing" and step_of(pa)["status"] == "done" and step_of(pa)["files"] == ["m.py"] and row.get("state") == "done" and row.get("over") is True,
      "the ended run is collected as before (done, its files, the PR), and Build Studio is told it is over: its slot is free", [plan_of(pa)["status"], row])
hist = run("runpod.power.sources").get("history") or {}
mine = [x for x in [*(hist.get("measurements") or []), *(hist.get("timeOnly") or [])] if x.get("step") == sa]
check(until(lambda: any(x.get("step") == sa for x in [*((run("runpod.power.sources").get("history") or {}).get("measurements") or []), *((run("runpod.power.sources").get("history") or {}).get("timeOnly") or [])]), 40),
      "its measurement reaches the RunPod app's usage table, like a step on a pod", mine)
check(not run_refs() and not runs_going(), "nothing is kept of the run once it is settled", [run_refs(), runs_going()])
na = plan_of(pa)["build"]["pr"]["number"]
green(pa); pr_view(na, pa)
check(passes_until(lambda: plan_of(pa)["status"] == "landed", 6), "and the build lands as before", plan_of(pa)["status"])

kept = D.report_power(PV, ST.Door(), ST.Refused)
src = run("runpod.power.sources")
check(kept.get("vps") is True and (src.get("vps") or {}).get("cores") == os.cpu_count() and "vps" not in (src.get("unknown") or []),
      "every pass tells the RunPod app the VPS as the host reads it, for the slot limit (the Claude accounts too, where the routing is read)", [kept, src.get("vps"), src.get("unknown")])
ROUTING = {"buildAccount": "", "config": {"excluded": ["keep-out"], "limits": {"building": 5}, "perAccount": {"sub-a": {"label": "A", "building": 3}}},
           "accounts": [{"name": "sub-a", "kind": "subscription", "usageLeft": 0.48}, {"name": "sub-b", "kind": "subscription", "usageLeft": 1, "limited": {"until": "x"}},
                        {"name": "key-a", "kind": "api", "usageLeft": 1}, {"name": "keep-out", "kind": "subscription", "usageLeft": 1}]}


class _Routed:   # the pieces with a made-up account routing (deploy/claude-workers.mjs status)
    class jam:
        @staticmethod
        def _json(*_a):
            return ROUTING


pw_ = D.host_power(_Routed)
check(pw_.get("accounts") == [{"id": "sub-a", "name": "A", "atOnce": 3, "left": 0.48}, {"id": "sub-b", "name": "sub-b", "atOnce": 5, "left": 0.0}],
      "the accounts told are the subscription accounts builds may run on, each with how many runs it carries and what is left: never an API key, never one kept out of builds", pw_.get("accounts"))

# 11b. RunPod slots on, and what is in the way says so: the step waits, is not failed, and never goes to the VPS
check(bs("slots.runpod", {"confirm": True, "by": "Brett"}).get("ok") is True and bs("slots.which")["switch"]["where"] == "runpod", "the switch is turned to RunPod slots")
pw, (sw1,) = new_plan("Waits for RunPod", [{"title": "edit n", "files": ["n.py"]}])
bs("queue", {"id": pw})
n_launch = len(launches())
a_pass(); a_pass()
stp, lp_ = step_of(pw), live_pass()
check(plan_of(pw)["status"] == "building" and stp["status"] == "todo" and "most-per-day" in (stp.get("result") or "") and stp["result"].startswith("waiting, not failed")
      and len(launches()) == n_launch and rp()["made"] == 0 and not lp_["stuck"] and "wait" in lp_["note"] and "most-per-day" in lp_["note"],
      "no most-per-day limit: the step waits and says why on its row and in the pass; it is not started, not failed, not stuck, and does not go to the VPS", [stp, lp_.get("note"), lp_.get("stuck")])
check(not sh("for-each-ref", "--format=%(refname)", "refs/pv1-jam", cwd=SCR) and "try" not in (stp.get("result") or "").lower().replace("not counted as a try", ""),
      "a wait uses no try")
bs("slots.day-limit", {"value": 5, "by": "Brett"})
check(run("runpod.connect.save", {"key": http("GET", "/test/key")["key"]}).get("ok") is True and run("runpod.connect.limit", {"value": 2}).get("ok") is True,
      "(the most per day, the RunPod key and the most per hour are set)")
rp(down=True)
a_pass()
check(step_of(pw)["status"] == "todo" and "not answering" in (step_of(pw).get("result") or "").lower() and len(launches()) == n_launch, "RunPod not answering: it waits and says so", step_of(pw))
(T2 / "no-keys").write_text("")
rp(down=False, hold=True)
a_pass(); a_pass()
stp = step_of(pw)
check(stp["status"] == "todo" and "keys" in (stp.get("result") or "") and not rp()["starts"] and len(launches()) == n_launch and not live_pass()["stuck"],
      "no keys for a pod on this host: the step waits with the reason, nothing is sent to a pod and nothing fails", [stp, live_pass().get("note")])
(T2 / "no-keys").unlink()

# 11c. Build Studio cannot be asked: the step waits; it goes to the VPS only with the fallback on
rp(doorDown=True)
a_pass()
lp_ = live_pass()
check(step_of(pw)["status"] == "todo" and len(launches()) == n_launch and not rp()["starts"] and any(x["reason"] == f"switch-{sw1}" for x in lp_["stuck"]),
      "Build Studio does not answer where the step goes: the step waits (the build is held and Brett is told), and nothing goes to the VPS by itself", lp_)
check(bs("slots.fallback", {"on": True, "by": "Brett"}).get("ok") is True, "(the fallback is switched on)")
os.environ.update(STUB_TOUCH="n.py", STUB_HOLD="")
a_pass()
check(launches()[n_launch:] == [name_of(pw, sw1)] and not rp()["starts"], "with the fallback on it runs on the VPS", [launches()[n_launch:], step_of(pw)])
rp(doorDown=False)
bs("slots.fallback", {"on": False, "by": "Brett"})
check(ended(name_of(pw, sw1)) and passes_until(lambda: plan_of(pw)["status"] == "testing", 4), "(and is collected as any run)", plan_of(pw)["status"])
bs("recall", {"id": pw, "by": "test", "why": "drill over"})
check(passes_until(lambda: plan_of(pw)["status"] in ("planned", "queued"), 4), "(the drill's build is recalled)", plan_of(pw)["status"])

# 11d. a whole build of several steps on pods, to its PR and to main
pb, sb = new_plan("Three steps on pods", [{"title": "edit f1", "files": ["f1.py"]}, {"title": "edit f2", "files": ["f2.py"]}, {"title": "edit f3", "files": ["f3.py"]}])
bs("queue", {"id": pb})
n_launch = len(launches())
check(passes_until(lambda: all(s["status"] == "running" for s in plan_of(pb)["steps"]) and len(pod_steps(pb)) == 3, 6),
      "RunPod slots on: the three steps of a build are sent to build pods side by side", [[s["status"] + ": " + str(s.get("result"))[:120] for s in plan_of(pb)["steps"]], rp(), live_pass().get("note")])
starts = [x for x in rp()["starts"] if pb in x["id"] or pb in x["branch"]]
check(len(launches()) == n_launch and rp()["made"] >= 1, "nothing of them is started on the VPS, and a build pod was made", [launches()[n_launch:], rp()["made"]])
check(len(starts) == 3 and all(x["startPoint"] for x in starts) and {x["branch"] for x in starts} == {f"claude/pv1-{pb}-step-{s}" for s in sb},
      "each step's start point was on GitHub before its pod started it: the step's own branch, pushed first", starts)
check(all(x["repo"] == "https://made-up.example/scratch.git" and x["keys"] == ["CLAUDE_CODE_OAUTH_TOKEN", "GITHUB_TOKEN"] and x["claude"] == CLAUDE_KEY and x["model"] in ("opus", "fable") and x["brief"] > 200 for x in starts),
      "each is sent its repo, its branch, its whole brief, its model and its own keys", [{**x, "claude": "…"} for x in starts])
check(all((s.get("place") or {}).get("where") == "runpod" for s in plan_of(pb)["steps"]) and len(runs_going()) == 3, "Build Studio shows each step on its pod", runs_going())
everything = json.dumps([plan_of(pb), live_pass(), run("pipeline.alerts")]) + "".join(f.read_text(errors="replace") for f in PV1.rglob("*") if f.is_file() and f.suffix in (".log", ".md", ".json"))
every_ref = "".join(sh("cat-file", "-p", r, cwd=SCR) for r in run_refs() if r.startswith(("refs/pv1-run", "refs/pv1-end")))
check(CLAUDE_KEY not in everything + every_ref and GH_KEY not in everything + every_ref, "a step's keys are in no log, brief, ref, row or answer on the host")
a_pass()
logs = [f.read_text() for f in (PV1 / "worktrees").glob(f"{pb}-step-*/pv1-*.log") if not f.name.endswith(".pod.log")]
check(len(logs) == 3 and all("working" in x and "[hidden]" in x and GH_KEY not in x for x in logs), "the pod's log lines are followed into the run's log here, keys blacked out", [x[:200] for x in logs])
check(all(s["status"] == "running" for s in plan_of(pb)["steps"]), "while its pod works a step stays running: nothing is read as missing, hung or done")
http("POST", "/test/finish", {"id": sb[0]})
check(until(lambda: step_do("follow", build=pb, step=sb[0]).get("run", {}).get("over") is True), "(the first step ends on its pod)")
a_pass()
p = plan_of(pb)
check(p["steps"][0]["status"] == "done" and p["steps"][0]["files"] == ["f1.py"] and p["steps"][1]["status"] == "running" and p["status"] == "building"
      and (PV1 / "worktrees" / pb / "f1.py").read_text().startswith("changed on a pod"),
      "a finished pod step's branch is brought back and into the build: done with its files, like a step that ran here", [p["steps"][0], p["status"]])
http("POST", "/test/finish", {})
check(until(lambda: not runs_going()), "(the other two end on their pods)", runs_going())
check(passes_until(lambda: plan_of(pb)["status"] == "testing", 4), "every step done: the PR is opened and CI is awaited, as for any build", plan_of(pb)["status"])
p = plan_of(pb)
wtb = PV1 / "worktrees" / pb
check(all(s["status"] == "done" for s in p["steps"]) and [s["files"] for s in p["steps"]] == [["f1.py"], ["f2.py"], ["f3.py"]] and isinstance(p["build"]["pr"]["number"], int)
      and all((wtb / f).read_text().startswith("changed on a pod") for f in ("f1.py", "f2.py", "f3.py")) and sh("status", "--porcelain", cwd=wtb) == "",
      "the build's branch holds all three steps' work, and the PR is open", [[s.get("result") for s in p["steps"]], p["build"].get("pr")])
check(f"claude/pv1-{pb}" in origin_heads() and not [h for h in origin_heads() if h.startswith(f"claude/pv1-{pb}-step-")] and not [r for r in run_refs() if r.startswith(("refs/pv1-run", "refs/pv1-pod"))],
      "the build's branch is pushed for its PR; the steps' own branches are gone from GitHub, and no run is still followed", [origin_heads(), run_refs()])
check(len(launches()) == n_launch and not sh("for-each-ref", "--format=%(refname)", "refs/pv1-jam", cwd=SCR), "no step of it ran on the VPS, and none used a try")
nb_ = p["build"]["pr"]["number"]
green(pb); pr_view(nb_, pb)
check(passes_until(lambda: plan_of(pb)["status"] == "landed", 6) and not run_refs() and not (PV1 / "worktrees" / pb).exists(), "CI green: it lands, and nothing of it is left on the host", [plan_of(pb)["status"], run_refs()])

# 11e. a pod dying in the middle: the step goes back in line, not as a try and never as done
pd_, (sd1, sd2) = new_plan("A pod dies", [{"title": "edit x first", "files": ["x.py"]}, {"title": "edit x again", "files": ["x.py"]}])
bs("queue", {"id": pd_})
check(passes_until(lambda: step_of(pd_)["status"] == "running" and len(pod_steps(pd_)) == 1, 6), "(a step of a new build runs on a pod: the build's own branch this time, one step at a time)", [step_of(pd_), rp()])
made = rp()["made"]
http("POST", "/test/kill-pods")
check(until(lambda: step_do("follow", build=pd_, step=sd1).get("run", {}).get("backInLine") is True, 400), "(RunPod no longer has the pod: Build Studio puts its step back in line)", step_do("follow", build=pd_, step=sd1).get("run"))
a_pass()
p, lp_ = plan_of(pd_), live_pass()
hist = [h for h in p.get("history") or []]
check(p["status"] == "building" and p["steps"][0]["status"] in ("todo", "running") and any("back in line" in d for d in lp_["did"]) and not lp_["stuck"] and not lp_["fixing"]
      and not sh("for-each-ref", "--format=%(refname)", "refs/pv1-jam", cwd=SCR),
      "a pod that dies: its step is back in line (to do), said in the pass, never done, never failed and not a try", [p["steps"][0], lp_["did"], lp_.get("fixing")])
check(passes_until(lambda: step_of(pd_)["status"] == "running" and rp()["made"] > made and len([s for s in pod_steps(pd_) if not s["ended"]]) == 1, 6),
      "and it is sent again, to a new pod", [step_of(pd_), rp()["made"], pod_steps(pd_)])
check("try 2" not in (step_of(pd_).get("result") or "") and (step_of(pd_).get("result") or "").startswith("try 1"), "as a first try", step_of(pd_).get("result"))

# 11f. both ways in the middle of a build: flipping the switch never stops a running step
check(bs("slots.vps", {"by": "Brett"}).get("ok") is True and bs("slots.which")["switch"]["where"] == "vps", "the switch is flipped to VPS slots while the step runs on its pod")
a_pass()
check(step_of(pd_)["status"] == "running" and len([s for s in pod_steps(pd_) if not s["ended"]]) == 1 and len(runs_going()) == 1,
      "the step on the pod is not stopped and not moved by the flip", [step_of(pd_), pod_steps(pd_), runs_going()])
n_launch = len(launches())
os.environ.update(STUB_TOUCH="x.py", STUB_CMD="echo second >> x.py", STUB_HOLD="1")
http("POST", "/test/finish", {"id": pd_})
check(until(lambda: not runs_going()), "(it finishes on its pod)")
check(passes_until(lambda: plan_of(pd_)["steps"][0]["status"] == "done" and plan_of(pd_)["steps"][1]["status"] == "running", 4) and launches()[n_launch:] == [name_of(pd_, sd2)],
      "it is brought back (done), and the next step of the same build starts on the VPS", [[s["status"] for s in plan_of(pd_)["steps"]], launches()[n_launch:]])
check((PV1 / "worktrees" / pd_ / "x.py").read_text().startswith("changed on a pod"), "the VPS step works on top of what the pod step pushed")
starts_before = len(rp()["starts"])
check(bs("slots.runpod", {"confirm": True, "by": "Brett"}).get("ok") is True, "the switch is flipped back to RunPod slots while the second step runs on the VPS")
a_pass()
check(plan_of(pd_)["steps"][1]["status"] == "running" and len(rp()["starts"]) == starts_before and f'"name":"{name_of(pd_, sd2)}"' not in (HD / "events.jsonl").read_text(),
      "the step on the VPS is not stopped and not sent to a pod by the flip", [plan_of(pd_)["steps"][1], rp()["starts"][starts_before:]])
(HD / f"go-{name_of(pd_, sd2)}").write_text("")
os.environ.update(STUB_HOLD="", STUB_CMD="")
check(ended(name_of(pd_, sd2)) and passes_until(lambda: plan_of(pd_)["status"] == "testing", 4) and "second" in (PV1 / "worktrees" / pd_ / "x.py").read_text(),
      "the build that ran on both sides reaches its PR with both steps' work", [plan_of(pd_)["status"], [s.get("result") for s in plan_of(pd_)["steps"]]])
bs("recall", {"id": pd_, "by": "test", "why": "drill over"})
check(passes_until(lambda: plan_of(pd_)["status"] in ("planned", "queued"), 4), "(the drill's build is recalled)")

# 11g. pause, the time cap's Stop and the loop check, a person's Stop, recall: all work on a pod step
pp, (sp1, sp2) = new_plan("Pause and stop on pods", [{"title": "edit o first", "files": ["o.py"]}, {"title": "edit o again", "files": ["o.py"]}])
bs("queue", {"id": pp})
check(passes_until(lambda: step_of(pp)["status"] == "running" and len([s for s in pod_steps(pp) if not s["ended"]]) == 1, 6), "(a step runs on a pod)", [step_of(pp), rp()])
check(bs("pause", {"by": "Brett", "why": "a look"}).get("ok") is True, "the pipeline is paused")
a_pass()
check(step_of(pp)["status"] == "running" and len([s for s in pod_steps(pp) if not s["ended"]]) == 1, "pause: the step on the pod goes on (pause ends nothing)")
http("POST", "/test/finish", {"id": pp})
check(until(lambda: not runs_going()), "(it finishes on its pod)")
starts_before = len(rp()["starts"])
a_pass(); a_pass()
p = plan_of(pp)
check(p["steps"][0]["status"] == "done" and p["steps"][1]["status"] == "todo" and len(rp()["starts"]) == starts_before,
      "pause: the finished pod step is still collected (done), and the next step is not sent to a pod while paused", [[s["status"] for s in p["steps"]], rp()["starts"][starts_before:]])
bs("resume", {"by": "Brett"})
check(passes_until(lambda: plan_of(pp)["steps"][1]["status"] == "running" and len(rp()["starts"]) == starts_before + 1, 4), "resumed: the next step goes to a pod")
k = bs("step.kill", {"id": pp, "step": sp2, "by": "Brett", "why": "it is going in circles"})
check(k.get("ok") is True, "the running pod step is asked to stop (the time cap's Stop and the loop check set the same mark)", k)
a_pass()
p = plan_of(pp)
was = step_do("follow", build=pp, step=sp2).get("run") or {}
check(p["steps"][1]["status"] == "failed" and "going in circles" in (p["steps"][1].get("result") or "") and any(sp2 in x for x in rp()["stopped"]) and was.get("state") == "stopped"
      and not [s for s in pod_steps(pp) if not s["ended"]] and not runs_going(),
      "the step is stopped on its pod and reported failed with who asked and why; nothing of it is left running", [p["steps"][1], rp()["stopped"], was, runs_going()])
passes_until(lambda: plan_of(pp)["status"] == "failed", 3)
pr_, (sr1,) = new_plan("Recalled on a pod", [{"title": "edit n", "files": ["n.py"]}])
bs("queue", {"id": pr_})
check(passes_until(lambda: step_of(pr_)["status"] == "running" and len([s for s in pod_steps(pr_) if not s["ended"]]) == 1, 6), "(another build's step runs on a pod)", [plan_of(pr_)["status"], step_of(pr_)])
check(f"claude/pv1-{pr_}" in origin_heads(), "(its start point is on GitHub)")
bs("recall", {"id": pr_, "by": "Brett", "why": "wrong plan"})
check(passes_until(lambda: plan_of(pr_)["status"] in ("planned", "queued"), 4), "a build with a step on a pod is recalled", plan_of(pr_)["status"])
check(any(sr1 in x for x in rp()["stopped"]) and not [s for s in pod_steps(pr_) if not s["ended"]] and not runs_going() and not [r for r in run_refs() if pr_ in r]
      and not (PV1 / "worktrees" / pr_).exists() and not [h for h in origin_heads() if pr_ in h] and not L.leftovers(pr_),
      "recall: its step is stopped on the pod, and nothing of the build is left: no run, no worktree, no branch here or on GitHub", [rp()["stopped"], runs_going(), run_refs(), origin_heads(), L.leftovers(pr_)])

pf, (sf1,) = new_plan("Fails on a pod", [{"title": "edit m", "files": ["m.py"]}])
bs("queue", {"id": pf})
check(passes_until(lambda: step_of(pf)["status"] == "running" and len([s for s in pod_steps(pf) if not s["ended"]]) == 1, 6), "(a step of one more build runs on a pod)", [plan_of(pf)["status"], step_of(pf)])
n_st, n_launch = len([x for x in rp()["starts"] if pf in x["id"]]), len(launches())
http("POST", "/test/finish", {"id": pf, "how": "failed"})
check(until(lambda: not runs_going()), "(its run fails on the pod)")
a_pass()
stp = step_of(pf)
check(stp["status"] == "running" and (stp.get("result") or "").startswith("try 2 of 3") and "ended with code 1" in stp["result"]
      and len([x for x in rp()["starts"] if pf in x["id"]]) == n_st + 1 and len(launches()) == n_launch,
      "a run that fails on its pod is a failed run like any other: the jam fix runs the step again (try 2), on a pod again, with the pod's reason", [stp, rp()["starts"][-1:]])
http("POST", "/test/finish", {"id": pf})
check(until(lambda: not runs_going()) and passes_until(lambda: plan_of(pf)["status"] == "testing", 4) and step_of(pf)["status"] == "done" and step_of(pf)["files"] == ["m.py"],
      "and the second try, done on its pod, is brought back and finishes the step", [plan_of(pf)["status"], step_of(pf)])
bs("recall", {"id": pf, "by": "test", "why": "drill over"})
check(passes_until(lambda: plan_of(pf)["status"] in ("planned", "queued"), 4), "(the drill's build is recalled)")

# 11h. the number of steps at once is the slot limit: more than 12 on RunPod when it says so
now_ = step_do("slots")
check(now_.get("atOnce", 0) >= 14 and now_.get("top") is None and now_.get("on") == "runpod" and now_.get("from") == "power" and bs("pipeline.slots")["slots"]["total"] == now_["atOnce"]
      and bs("step-slots", {"value": 14}).get("ok") is False,
      "on RunPod the slot limit is worked out from the pods' power and is more than 12 (a big made-up pod); the step slots set by hand still stop at 12",
      [{k: now_.get(k) for k in ("atOnce", "top", "from", "mode", "limitWhy")}, bs("pipeline.slots").get("slots", {}).get("total")])
pm_, sm = new_plan("Fourteen at once", [{"title": f"edit f{i}", "files": [f"f{i}.py"]} for i in range(1, 15)])
bs("queue", {"id": pm_})
check(passes_until(lambda: all(s["status"] == "running" for s in plan_of(pm_)["steps"]) and len([s for s in pod_steps(pm_) if not s["ended"]]) == 14, 6),
      "fourteen steps run at once on build pods: more than 12, because the slot limit says so", [[s["status"] + ": " + str(s.get("result"))[:100] for s in plan_of(pm_)["steps"]], len(pod_steps(pm_)), live_pass().get("note")])
check(len(runs_going()) == 14 and live_pass().get("stepSlots", {}).get("used") == 14 and live_pass().get("stepSlots", {}).get("total", 0) >= 14,
      "Build Studio counts fourteen running, inside the limit", [len(runs_going()), live_pass().get("stepSlots")])
rp(hold=False)
http("POST", "/test/finish", {})
check(until(lambda: not runs_going(), 400), "(they all finish on their pods)", runs_going())
check(passes_until(lambda: plan_of(pm_)["status"] == "testing", 6) and all(s["status"] == "done" for s in plan_of(pm_)["steps"])
      and all((PV1 / "worktrees" / pm_ / f"f{i}.py").read_text().startswith("changed on a pod") for i in range(1, 15)),
      "and the build of fourteen pod steps is brought together and reaches its PR", [plan_of(pm_)["status"], [s["status"] for s in plan_of(pm_)["steps"]]])
bs("recall", {"id": pm_, "by": "test", "why": "drill over"})
check(passes_until(lambda: plan_of(pm_)["status"] in ("planned", "queued"), 4), "(the drill's build is recalled)")

# 11i. CI fix runs and runs that settle a clash with main go through the same switch
def fix_of(bid: str, n: int = 1) -> str:
    return f"claude/pv1-{bid}-fix{n}"


def red(bid: str, n: int) -> None:   # the fake GitHub: CI went red on the build's head
    gh_set("runs", [{"databaseId": 70 + n, "status": "completed", "conclusion": "failure", "headSha": head_of(bid), "url": f"https://github.com/o/r/actions/runs/{70 + n}", "createdAt": "2026-12-26T00:00:00Z"}])


def to_testing(title: str, file: str, on_pod: bool = True) -> tuple[str, str, int]:
    """A build of one step to its PR: the step on a pod (or on the VPS), brought back, the PR opened."""
    bid, (sid,) = new_plan(title, [{"title": f"edit {file}", "files": [file]}])
    bs("queue", {"id": bid})
    if on_pod:
        passes_until(lambda: step_of(bid)["status"] == "running" and len([s for s in pod_steps(bid) if not s["ended"]]) == 1, 6)
        http("POST", "/test/finish", {"id": bid})
        until(lambda: not runs_going())
    passes_until(lambda: plan_of(bid)["status"] == "testing", 6)
    return bid, sid, (plan_of(bid).get("build") or {}).get("pr", {}).get("number") or 0


def fix_pod(bid: str, n: int = 1) -> list[dict]:
    return [s for s in pod_steps(f"{bid}-fix{n}") if not s["ended"]]


def fix_starts(bid: str, n: int = 1) -> list[dict]:
    return [x for x in rp()["starts"] if x["branch"] == fix_of(bid, n)]


rp(hold=True)
check(bs("slots.which")["switch"]["where"] == "runpod", "(RunPod slots are on)")
pfx, sfx, nfx = to_testing("A fix run on a pod", "f5.py")
check(plan_of(pfx)["status"] == "testing" and nfx, "(a build is at its PR)", plan_of(pfx)["status"])
n_launch = len(launches())
red(pfx, 1)
check(passes_until(lambda: plan_of(pfx)["status"] == "fix-pr" and len(fix_pod(pfx)) == 1, 6),
      "CI red: the fix run is sent to a build pod, as a step is", [plan_of(pfx)["status"], (plan_of(pfx).get("build") or {}).get("pipeline"), pod_steps(pfx)])
fs_ = fix_starts(pfx)
check(len(launches()) == n_launch and len(fs_) == 1 and fs_[0]["startPoint"] and fs_[0]["keys"] == ["CLAUDE_CODE_OAUTH_TOKEN", "GITHUB_TOKEN"] and fs_[0]["brief"] > 200
      and fs_[0]["startPoint"] == head_of(pfx),
      "nothing of it runs on the VPS; its start point (the build's head, on the fix's own branch) was on GitHub before the pod started, and it was sent its brief and its own keys",
      [launches()[n_launch:], [{**x, "claude": "…"} for x in fs_]])
check(any(r["id"] == f"{pfx}/{sfx}" and r["where"] == "runpod" for r in step_do("list").get("runs") or [] if not r.get("over")),
      "Build Studio holds its slot and shows it on its pod", runs_going())
# a pod dying in the middle of a fix run: back in line, not a try, never done
made = rp()["made"]
http("POST", "/test/kill-pods")
check(until(lambda: step_do("follow", build=pfx, step=sfx).get("run", {}).get("backInLine") is True, 400), "(RunPod no longer has the fix run's pod)")
check(passes_until(lambda: len(fix_starts(pfx)) == 2 and len(fix_pod(pfx)) == 1, 6),
      "a pod that dies in the middle of a fix run: the run goes back in line and is sent again, to a new pod", [rp()["made"], fix_starts(pfx), (plan_of(pfx).get("build") or {}).get("pipeline")])
b_ = plan_of(pfx).get("build") or {}
brief_ = (PV1 / "briefs" / f"{pfx}-fix1.md").read_text() if (PV1 / "briefs" / f"{pfx}-fix1.md").exists() else ""
check(plan_of(pfx)["status"] == "fix-pr" and not b_.get("fixPrs") and rp()["made"] > made and len(launches()) == n_launch and "This is fix attempt 1 of" in brief_,
      "not counted as a try and never as done: no fix attempt is used up, it is still fix 1", [plan_of(pfx)["status"], b_.get("fixPrs"), rp()["made"], made, brief_[:200]])
http("POST", "/test/finish", {"id": f"{pfx}-fix1"})
check(until(lambda: not runs_going()), "(the fix run finishes on its pod)")
check(passes_until(lambda: plan_of(pfx)["status"] == "testing", 4), "the fix run's work is brought back and its fix PR is opened, as for a fix run on the VPS", [plan_of(pfx)["status"], (plan_of(pfx).get("build") or {}).get("pipeline")])
fx_ = ((plan_of(pfx).get("build") or {}).get("fixPrs") or [{}])[-1]
wtf = PV1 / "worktrees" / f"{pfx}-fix1"
check(fx_.get("state") == "open" and isinstance(fx_.get("number"), int) and fx_.get("touches") == ["pod.txt"] and (wtf / "pod.txt").read_text().startswith("changed on a pod")
      and fix_of(pfx) in origin_heads() and len(launches()) == n_launch and not [r for r in run_refs() if r.startswith(("refs/pv1-run", "refs/pv1-pod"))],
      "the fix PR holds what the pod did (fix 1, one attempt), its branch is on GitHub, and no run is still followed", [fx_, origin_heads(), run_refs()])
bs("recall", {"id": pfx, "by": "test", "why": "drill over"})
check(passes_until(lambda: plan_of(pfx)["status"] in ("planned", "queued"), 4) and not wtf.exists() and fix_of(pfx) not in origin_heads(),
      "(the drill's build is recalled: its fix worktree and fix branch go too)", [plan_of(pfx)["status"], origin_heads()])

# a run that settles a clash with main, on a pod: main changed the build's file while it ran
pcx, scx, ncx = to_testing("A clash with main on a pod", "f6.py")
other = T2 / "other"
sh("clone", "-q", str(ORIGIN), str(other))
(other / "f6.py").write_text("main's own f6\n")
sh("commit", "-qam", "main moves on f6.py", cwd=other); sh("push", "-q", "origin", "HEAD:main", cwd=other)
main_now = sh("rev-parse", "HEAD", cwd=other)
green(pcx); pr_view(ncx, pcx)
gh_set(f"pr-view-{ncx}", {**json.loads((HD / f"gh-pr-view-{ncx}").read_text()), "mergeable": "CONFLICTING"})
n_launch = len(launches())
check(passes_until(lambda: plan_of(pcx)["status"] == "fix-pr" and len(fix_pod(pcx)) == 1, 8),
      "the PR conflicts with main: the run that settles it is sent to a build pod", [plan_of(pcx)["status"], (plan_of(pcx).get("build") or {}).get("ci"), (plan_of(pcx).get("build") or {}).get("pipeline")])
cs_ = fix_starts(pcx)
sealed = sh("cat-file", "-p", cs_[0]["startPoint"], cwd=SCR) if cs_ and cs_[0]["startPoint"] else ""
check(len(cs_) == 1 and len(launches()) == n_launch and sealed.count("\nparent ") == 2 and main_now in sealed,
      "its start point on GitHub is the merge of main, committed with the conflict in the file, for the pod to resolve (a merge in progress cannot be pushed)", [cs_, sealed[:300]])
http("POST", "/test/finish", {"id": f"{pcx}-fix1"})
check(until(lambda: not runs_going()), "(the pod resolves the clash and pushes)")
check(passes_until(lambda: plan_of(pcx)["status"] == "testing", 4), "the clash is settled on the pod: brought back, main is merged in and no marker is left, so its fix PR is opened",
      [plan_of(pcx)["status"], (plan_of(pcx).get("build") or {}).get("pipeline"), (plan_of(pcx).get("build") or {}).get("fixPrs")])
wtc = PV1 / "worktrees" / f"{pcx}-fix1"
fx_ = ((plan_of(pcx).get("build") or {}).get("fixPrs") or [{}])[-1]
check(fx_.get("state") == "open" and "<<<<<<<" not in (wtc / "f6.py").read_text() and sh("merge-base", "--is-ancestor", main_now, "HEAD", cwd=wtc) == "" and len(launches()) == n_launch,
      "the fix PR has main in it and the file resolved, and nothing of it ran on the VPS", [fx_, (wtc / "f6.py").read_text()])
bs("recall", {"id": pcx, "by": "test", "why": "drill over"})
check(passes_until(lambda: plan_of(pcx)["status"] in ("planned", "queued"), 4), "(the drill's build is recalled)")

# stop on a fix run: recalled while its fix run works on a pod
pst, sst, nst = to_testing("Stopped in its fix run", "f7.py")
red(pst, 2)
rp(doorDown=True)
a_pass(); a_pass()
b_ = plan_of(pst).get("build") or {}
check(plan_of(pst)["status"] == "fix-pr" and not fix_starts(pst) and not b_.get("fixPrs") and not (PV1 / "briefs" / f"{pst}-fix1.md").exists()
      and str((b_.get("pipeline") or {}).get("note") or "").startswith("fix 1 waits, not failed: Build Studio could not be asked"),
      "Build Studio cannot be asked where a fix run goes: it waits and says why; nothing is started, no attempt is used, and it does not go to the VPS by itself",
      [plan_of(pst)["status"], b_.get("pipeline"), b_.get("fixPrs")])
rp(doorDown=False)
check(passes_until(lambda: plan_of(pst)["status"] == "fix-pr" and len(fix_pod(pst)) == 1, 6), "(a fix run works on a pod)", [plan_of(pst)["status"], pod_steps(pst)])
bs("recall", {"id": pst, "by": "Brett", "why": "not this one"})
check(passes_until(lambda: plan_of(pst)["status"] in ("planned", "queued"), 4), "a build whose fix run is on a pod is recalled", plan_of(pst)["status"])
check(not fix_pod(pst) and any(f"{pst}-{sst}" in x or sst in x for x in rp()["stopped"]) and not runs_going() and not [r for r in run_refs() if pst in r]
      and not (PV1 / "worktrees" / f"{pst}-fix1").exists() and not [h for h in origin_heads() if pst in h] and not L.leftovers(pst),
      "stop: the fix run is stopped on its pod, and nothing of it is left: no run, no worktree, no branch here or on GitHub", [rp()["stopped"], runs_going(), run_refs(), origin_heads()])

# with the switch on VPS nothing changes: the fix run starts under the host's own launcher
check(bs("slots.vps", {"by": "Brett"}).get("ok") is True, "the switch is turned to VPS slots")
os.environ.update(STUB_TOUCH="f8.py", STUB_HOLD="")
pvx, svx, nvx = to_testing("A fix run on the VPS", "f8.py", on_pod=False)
n_launch, n_starts = len(launches()), len(rp()["starts"])
os.environ.update(STUB_TOUCH="vfix.py", STUB_HOLD="1")
red(pvx, 3)
check(passes_until(lambda: plan_of(pvx)["status"] == "fix-pr" and name_of(pvx, "fix1") in launches(), 6) and len(rp()["starts"]) == n_starts,
      "VPS slots on: the fix run is started by the host's launcher, as before, and nothing goes to a pod", [plan_of(pvx)["status"], launches()[n_launch:], rp()["starts"][n_starts:]])
row = next((r for r in step_do("list").get("runs") or [] if r["id"] == f"{pvx}/{svx}" and not r.get("over")), {})
check(row.get("where") == "vps" and row.get("runBy") == "host", "and Build Studio was asked first and holds its slot on the VPS", row)
(HD / f"go-{name_of(pvx, 'fix1')}").write_text("")
os.environ.update(STUB_HOLD="")
check(ended(name_of(pvx, "fix1")) and passes_until(lambda: plan_of(pvx)["status"] == "testing", 4), "the fix run ends and its fix PR is opened, as before", [plan_of(pvx)["status"], (plan_of(pvx).get("build") or {}).get("pipeline")])
fx_ = ((plan_of(pvx).get("build") or {}).get("fixPrs") or [{}])[-1]
check(fx_.get("touches") == ["vfix.py"] and not runs_going() and not L.kept_runs(pvx) and not PV.runner.build_procs(L.run_prefix(pvx)),
      "its work is in the fix PR, Build Studio is told it is over, and every process it started is ended", [fx_, runs_going(), PV.runner.build_procs(L.run_prefix(pvx))])
bs("recall", {"id": pvx, "by": "test", "why": "drill over"})
check(passes_until(lambda: plan_of(pvx)["status"] in ("planned", "queued"), 4), "(the drill's build is recalled)")
bs("slots.runpod", {"confirm": True, "by": "Brett"})

# 11j. nothing left running, anywhere
left_procs = [p_ for b_ in (pa, pw, pb, pd_, pp, pr_, pf, pm_, pfx, pcx, pst, pvx) for p_ in PV.runner.build_procs(L.run_prefix(b_))]
check(not runs_going() and not [s for s in rp()["steps"] if not s["ended"]] and not left_procs and not L.kept_runs(),
      "nothing is left running: no step on a pod, no run Build Studio still waits for, no process of a step on this host", [runs_going(), [s for s in rp()["steps"] if not s["ended"]], left_procs])
gone = [b_ for b_ in (pa, pw, pb, pd_, pr_, pf, pm_, pfx, pcx, pst, pvx)]   # landed or recalled: nothing of them is kept (a failed build keeps its marks for a look, as its worktree)
check(sorted(x.name for x in PV1.iterdir()) == ["briefs", "worktrees"] and not [r for r in run_refs() if r.startswith("refs/pv1-run") or any(b_ in r for b_ in gone)],
      "and the host keeps only build workspace: no data file, no run still followed, no mark of a build that landed or was recalled", [[x.name for x in PV1.iterdir()], run_refs()])

http("POST", "/test/stop")
try:
    console.wait(timeout=10)
except subprocess.TimeoutExpired:
    pass
shutil.rmtree(TMP, ignore_errors=True)
print(f"pipeline host: {passed} passed, {fails} failed")
sys.exit(1 if fails else 0)
