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
"""
from __future__ import annotations

import atexit
import importlib.util
import json
import os
import re
import signal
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
# Its own process group, ended with the test however the test ends (_leave); the shell at its head also ends the group
# by itself once the console, this test process or its folder is gone (a test killed outright, Jan 1 2027).
console = subprocess.Popen(["bash", "-c", 'npx -y tsx "$1" serve 0 & c=$!; while kill -0 "$c" 2>/dev/null && kill -0 "$2" 2>/dev/null && [ -d "$3" ]; do sleep 1; done; kill -- -$$', "console",
                            str(HERE / "pipeline.test.ts"), str(os.getpid()), str(TMP)],
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, cwd=str(REPO), start_new_session=True)


def _end_console() -> None:
    try:
        os.killpg(console.pid, signal.SIGTERM)
    except (ProcessLookupError, PermissionError):
        pass


# ── this test's own stand-ins, and only those ──────────────────────────────────────────────────────────────────────
# The launcher starts each stand-in in a session of its own, so it outlives the test unless something ends it (Jan 1
# 2027: 108 stand-ins of ended runs were still looping). Every process this test starts carries OWN in its environment
# (TMP is this run's own mkdtemp folder), so a scan of /proc finds exactly this run's stand-ins and their children:
# never a real build, a session, an app or another test's. They are ended on the way out, however the test ends; a
# stand-in also ends by itself when this process or its folder is gone, or after 15 minutes (the stub's loop), for when
# the test is killed outright.
OWN = f"AXF_TEST_STANDIN_OF={TMP}"
os.environ["AXF_TEST_STANDIN_OF"] = str(TMP)


def own_standins() -> list[int]:
    mark, found = OWN.encode(), []
    for p in Path("/proc").glob("[0-9]*"):
        if int(p.name) == os.getpid():
            continue
        try:
            if mark in (p / "environ").read_bytes().split(b"\0"):
                found.append(int(p.name))
        except OSError:
            continue   # gone, or not ours to read
    return found


def end_standins() -> int:
    ended_n = 0
    for _ in range(20):   # a stand-in may start a child between the scan and the kill: scan again until none is left
        pids = own_standins()
        if not pids:
            break
        for pid in pids:
            try:
                os.kill(pid, signal.SIGKILL)
                ended_n += 1
            except ProcessLookupError:
                pass
        time.sleep(0.05)
    return ended_n


def _leave() -> None:
    end_standins()
    _end_console()
    import shutil
    shutil.rmtree(TMP, ignore_errors=True)


def _on_signal(n, _frame) -> None:
    sys.exit(128 + n)   # SystemExit: the atexit handlers run (Ctrl-C raises KeyboardInterrupt, which runs them too)


for _s in (signal.SIGTERM, signal.SIGHUP):
    signal.signal(_s, _on_signal)
atexit.register(_leave)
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
t0=$SECONDS   # held until the test lets it end; ends by itself when its test or its folder is gone, or after 15 minutes
while [ -n "$STUB_HOLD" ] && [ ! -f "$AXF_HEADLESS_DIR/go-$name" ]; do
  { [ -d "$AXF_HEADLESS_DIR" ] && kill -0 "${STUB_OWNER_PID:-$$}" 2>/dev/null && [ $((SECONDS - t0)) -lt "${STUB_MAX_S:-900}" ]; } || exit 0
  sleep 0.05
done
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
    STUB_TOUCH="m.py", STUB_EXIT="0", STUB_HOLD="", STUB_CMD="", STUB_OWNER_PID=str(os.getpid()),
    GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@t")


def stub_alone(gone: str = "", **env: str) -> bool:
    """One held stand-in on its own, in a folder of its own under TMP: True when it ended by itself within 5 s of `gone`
    (folder = its folder is removed; otherwise the env alone must end it)."""
    d = Path(tempfile.mkdtemp(prefix="alone-", dir=TMP))
    (d / "b").write_text("")
    p = subprocess.Popen([str(stub), "-", "alone", "-", str(d / "b"), "-", str(d / "log")], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         env={**os.environ, "AXF_HEADLESS_DIR": str(d), "STUB_HOLD": "1", "STUB_TOUCH": "", **env}, start_new_session=True)
    for _ in range(100):
        if (d / "log").exists():
            break
        time.sleep(0.05)
    if gone == "folder":
        import shutil
        shutil.rmtree(d, ignore_errors=True)
    try:
        p.wait(timeout=5)
        return True
    except subprocess.TimeoutExpired:
        p.kill()
        p.wait()
        time.sleep(0.2)   # its last `sleep 0.05` ends by itself
        return False


_dead = subprocess.Popen(["true"])
_dead.wait()
check(stub_alone(STUB_OWNER_PID=str(_dead.pid)), "a held stand-in ends by itself when its test process is gone")
check(stub_alone("folder"), "a held stand-in ends by itself when its test's folder is gone")
check(stub_alone(STUB_MAX_S="1"), "a held stand-in ends by itself after its time limit (15 minutes; 1 s here)")
check(not stub_alone(STUB_MAX_S="900") and not own_standins(), "while its test and folder are there it stays held (until the test ends it)")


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
check(ended(f"{namej}-t3"), "(the held stand-in ends)")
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
# one failed try moves a step to a sub build, and the rest lands (Dec 31 2026): the move itself on a scratch repo
# (host/test_subbuild.py) and its wiring through the pipeline's own passes (host/test_subbuild_move.py). Each ends its
# own stand-ins however it ends; the real Build Studio's side of it is section 9c below
for _side in ("test_subbuild.py", "test_subbuild_move.py"):
    _r = subprocess.run([sys.executable, str(HERE / "host" / _side)], capture_output=True, text=True, timeout=900)
    check(_r.returncode == 0, f"sub builds: host/{_side} passes", (_r.stdout + _r.stderr)[-900:])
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

# 9c. one failed try moves the step to a sub build, and the rest lands (Dec 31 2026, Brett: "If a step fails, I want the
# rest to still land, and if other steps depend on it, they can move to the new build too." "if it fails once, it's
# going to its own build."), with the real Build Studio and real passes. Four steps: the second fails once and the
# third needs it (the same file). Those two leave at once; the other two go through CI and land without waiting. The
# sub build waits for Brett's word; given, it starts from main with the unfinished work and the failed step on try 2.
psb, (sb1, sb2, sb3, sb4) = new_plan("Sub build plan", [{"title": "Add the header", "files": ["sx.py"]}, {"title": "Add the grid", "files": ["sy.py"]},
                                                         {"title": "Sort the grid", "files": ["sy.py"]}, {"title": "Add the footer", "files": ["sz.py"]}])
nsb = {k: f"pv1-{psb}-{k}"[:48] for k in (sb1, sb2, sb3, sb4)}
subid = f"sub1-{psb}"
os.environ.update(STUB_TOUCH="", STUB_HOLD="1", SB1=sb1, SB2=sb2, SB4=sb4, SG1="not made yet", SG2="not made yet", STUB_CMD='case "$name" in '
                  '*"$SG1"*-t2) echo "grid, whole" > sy.py;; *"$SG1"*) echo "a first try, which must never run" > sy.py;; *"$SG2"*) echo "sorted" >> sy.py;; '
                  '*"$SB1"*) echo header > sx.py;; *"$SB2"*) echo "grid, half" > sy.py; ex=1;; *"$SB4"*) echo footer > sz.py;; esac')
gh_before = (HD / "gh.log").read_text()
check(bs("queue", {"id": psb}).get("ok") is True, "sub build: a plan of four steps is queued")
passes_until(lambda: all(nsb[k] in launches() for k in (sb1, sb2, sb4)), 6)
p = plan_of(psb)
check([x["status"] for x in p["steps"]] == ["running", "running", "todo", "running"] and p["steps"][2].get("after") == [sb2],
      "sub build: three steps start side by side; the third waits for the second (the same file)", [[x["status"] for x in p["steps"]], p["steps"][2].get("after")])
(HD / f"go-{nsb[sb2]}").write_text("")
check(ended(nsb[sb2]), "sub build: the second step's run ends with exit 1")
a_pass()
p, sub = plan_of(psb), plan_of(subid)
check([x.get("movedTo") for x in p["steps"]] == [None, subid, subid, None] and p["status"] == "building" and [p["steps"][i]["status"] for i in (0, 3)] == ["running", "running"]
      and "failed" not in [x["status"] for x in p["steps"]],
      "sub build: after ONE failed try the step and the step that needs it leave the build; it goes on with the other two and is not failed", [[(x["status"], x.get("movedTo")) for x in p["steps"]], p["status"]])
check(sub.get("parentId") == psb and sub.get("status") == "planned" and sub.get("subWaiting") is True and [x["title"] for x in sub.get("steps") or []] == ["Add the grid", "Sort the grid"]
      and (sub.get("origin") or {}).get("failedStep") == sb2 and (sub.get("origin") or {}).get("branch") == f"claude/pv1-{subid}-kept"
      and [sorted(t) for t in (sub.get("origin") or {}).get("tries") or []] == [["did", "n", "next", "stopped"]] and "exit 1" in (sub.get("origin") or {}).get("why", ""),
      "sub build: the real Build Studio made the sub build from the host's record: both steps, the failure, the tries, the kept branch; planned, waiting", sub)
check(f"{nsb[sb2]}-t2" not in launches() and nsb[sb3] not in launches() and not [r for r in refs("refs/pv1-jam") if sb2 in r] and sh("show", f"claude/pv1-{subid}-kept:sy.py", cwd=SCR) == "grid, half"
      and not (PV1 / "worktrees" / f"{psb}-step-{sb2}").exists(),
      "sub build: no second try starts in the build, the step behind it is never started, and the unfinished work is kept on its own branch", [launches()[-4:], [r for r in refs("refs/pv1-jam") if sb2 in r]])
mkey = f"pipeline:moved:{subid}"
told = [a for a in run("pipeline.alerts", {"open": True})["alerts"] if a["key"] == mkey]
live_now = run("pipeline.status")["passes"]["live"]
check(len(told) == 1 and told[0]["severity"] == "warning" and told[0].get("phone") is True and "Goes on: 2 steps (Add the header; Add the footer)" in told[0]["body"]
      and "Add the grid, which failed, and 1 step that needs it (Sort the grid)" in told[0]["body"] and "Why it failed:" in told[0]["body"] and "waits for your word" in told[0]["body"]
      and not any(a["key"] == f"pipeline:failed:{psb}" for a in run("pipeline.alerts")["alerts"]) and psb not in [x["id"] for x in live_now["stuck"]],
      "sub build: Brett is told once (one warning, marked for the phone): what goes on, what moved and why it failed; the build is not stuck and not given up on", told or live_now)
first_at = told[0]["firstAt"] if told else 0
a_pass(); a_pass()
told = [a for a in run("pipeline.alerts", {"open": True})["alerts"] if a["key"] == mkey]
check(len(told) == 1 and told[0]["firstAt"] == first_at and plan_of(subid).get("status") == "planned" and not any(subid in n_ for n_ in launches()),
      "sub build: later passes do not tell it again, and the host never queues or starts the sub build: it waits for his word", [told, plan_of(subid).get("status")])
for k in (sb1, sb4):
    (HD / f"go-{nsb[k]}").write_text("")
    ended(nsb[k])
os.environ["STUB_HOLD"] = ""
passes_until(lambda: plan_of(psb)["status"] == "testing", 8)
p = plan_of(psb)
n_pr = ((p.get("build") or {}).get("pr") or {}).get("number")
tip = (sh("ls-remote", str(ORIGIN), f"refs/heads/claude/pv1-{psb}").split() or [""])[0]
sh("fetch", "-q", "origin", f"refs/heads/claude/pv1-{psb}", cwd=SCR)
changed = sorted(sh("diff", "--name-only", f"origin/main...{tip}", cwd=SCR).split()) if tip else []
check(p["status"] == "testing" and n_pr and changed == ["sx.py", "sz.py"] and plan_of(subid).get("status") == "planned",
      "sub build: the rest goes to its PR without waiting: the PR holds the two steps that stayed and nothing half done, while the sub build is not even queued", [p["status"], changed])
green(psb); pr_view(n_pr, psb)
passes_until(lambda: plan_of(psb)["status"] == "built", 8)
gate_says("success", "No screen changed (notes, tests or server code only): not waiting for Brett, it merges once CI is green")
a_pass()
(HD / f"landed-{n_pr}").write_text("")   # the gate merged it
(TMP / "design-answer.json").write_text(json.dumps({"steps": [
    {"title": "Finish the grid", "text": "edit sy.py", "files": ["sy.py"], "dependsOn": [], "minutes": 10, "model": "Opus", "modelWhy": "one small file", "covers": ["p1"]},
    {"title": "Sort the finished grid", "text": "edit sy.py", "files": ["sy.py"], "dependsOn": [1], "why": "it sorts what the first one makes", "minutes": 5, "model": "Opus", "modelWhy": "one small file", "covers": ["p2"]}]}))
passes_until(lambda: plan_of(psb)["status"] == "landed", 4)
(HD / "gh-statuses").unlink()
a_pass(); a_pass()
p = plan_of(psb)
check(p["status"] == "landed" and any(a["key"] == f"pipeline:landed:{psb}" for a in run("pipeline.alerts")["alerts"]) and not refs("refs/pv1-moved") and not refs("refs/pv1-move/")
      and sh("show", f"claude/pv1-{subid}-kept:sy.py", cwd=SCR) == "grid, half",
      "sub build: the rest LANDED while the failed step was still not fixed; the build's own markers are gone, the kept branch is not", [p["status"], refs("refs/pv1-moved")])
check(plan_of(subid).get("status") == "planned" and not any(subid in n_ for n_ in launches()),
      "sub build: the build it came from has landed and passes went by: the sub build still waits for his word (nothing queues or starts it)", plan_of(subid).get("status"))
word = bs("sub-build.queue", {"id": psb})
check(word.get("queued") is True and plan_of(subid).get("status") == "queued" and bs("sub-build.queue", {"id": psb, "by": "pipeline"}).get("ok") is False,
      "sub build: Brett's word queues it (Build Studio's sub-build.queue, his only); nobody else's does", word)
os.environ["AXF_PIPELINE_SPLITTER"] = f"cat > /dev/null; cat '{TMP}/design-answer.json'"   # the sub build's steps are designed again at its split: ids of their own
try:
    rsub = PV.split_next(by="test")
finally:
    os.environ["AXF_PIPELINE_SPLITTER"] = "off"
sub = plan_of(subid)
made = sub.get("buildSteps") or []
check(rsub.get("took") == subid and sub["status"] == "building" and len(made) == 2 and [x.get("covers") for x in made] == [[sb2], [sb3]] and not {x["id"] for x in made} & {sb2, sb3},
      "sub build: with his word, and the build it came from landed, it is taken from the queue and split like any build (its steps designed again)", [rsub, sub["status"], made])
g1, g2 = (made[0]["id"], made[1]["id"]) if len(made) == 2 else ("not made", "not made")
os.environ.update(SG1=g1, SG2=g2)
base1 = f"pv1-{subid}-{g1}"[:48]
t2 = PV.jam.run_name(base1, "t2")
passes_until(lambda: plan_of(subid).get("status") == "testing", 16)
sub = plan_of(subid)
ran = [n_ for n_ in launches() if subid in n_]
brief2 = (HD / f"{t2}.brief").read_text() if (HD / f"{t2}.brief").exists() else ""
check(ran[:1] == [t2] and base1 not in ran and ran[1:] == [f"pv1-{subid}-{g2}"[:48]] and (sub.get("buildSteps") or [{}])[0].get("result", "").startswith("try 2 of 3"),
      "sub build: the step that failed starts there on try 2 (never on a first try again), then the step that needs it runs", [ran, [x.get("result") for x in sub.get("buildSteps") or []]])
check(brief2.startswith("Try 2. Why the last try (try 1) failed") and "exit 1" in brief2 and "This build is a sub build" in brief2 and f"claude/pv1-{subid}-kept" in brief2 and "--model" in (HD / f"{t2}.argv").read_text(),
      "sub build: its brief starts with why the first try failed and says where the unfinished work is", brief2[:600])
n_sub = ((sub.get("build") or {}).get("pr") or {}).get("number")
tip = (sh("ls-remote", str(ORIGIN), f"refs/heads/claude/pv1-{subid}").split() or [""])[0]
sh("fetch", "-q", "origin", f"refs/heads/claude/pv1-{subid}", cwd=SCR)
check(sub["status"] == "testing" and n_sub and n_sub != n_pr and tip and sh("show", f"{tip}:sy.py", cwd=SCR).splitlines() == ["grid, whole", "sorted"]
      and not any(x.get("movedTo") for x in sub.get("buildSteps") or []) and not [k for k in (x["id"] for x in bs("plans").get("plans") or []) if k.endswith(subid) and k != subid],
      "sub build: fixed, it goes to a PR of its own, with the finished work of both steps; it made no sub build of its own", [sub["status"], n_sub, tip])
green(subid); pr_view(n_sub, subid)
passes_until(lambda: plan_of(subid).get("status") == "built", 8)
gate_says("success", "No screen changed (notes, tests or server code only): not waiting for Brett, it merges once CI is green")
a_pass()
(HD / f"landed-{n_sub}").write_text("")
passes_until(lambda: plan_of(subid).get("status") == "landed", 4)
(HD / "gh-statuses").unlink()
kept_left = sh("branch", "--list", f"claude/pv1-{subid}-kept", cwd=SCR)
own_refs = [r for r in refs() if any(k in r for k in (psb, sb1, sb2, sb3, sb4, g1, g2))]
check(plan_of(subid).get("status") == "landed" and not kept_left and not own_refs and not (PV1 / "worktrees" / subid).exists(),
      "sub build: it lands by itself when it is fixed, and then its kept branch and every marker are gone", [plan_of(subid).get("status"), kept_left, own_refs])
os.environ.update(STUB_TOUCH="m.py", STUB_CMD="", STUB_HOLD="1")

# 9c. the wake-up (Jan 1 2027): a run that ends wakes the pipeline at once; the sweep every minute is the backup ──────────
# The host's own passes here are processes of their own (`drive.py pass`, what cron runs), with the real one-pass lock;
# the runs they start get their wakers, which make `drive.py wake` passes by themselves. Everything goes to one log.
check(run("pipeline.settings.set", {"key": "throttle", "value": False}).get("ok") is True,
      "(the throttle is switched off for the host's own passes that follow: they never renice this host's real runs)")
os.environ.update(AXF_PIPELINE_WAKE_MAX_S="900", AXF_PIPELINE_WAKE_WAIT_S="120", AXF_PIPELINE_WAKE_OWNER=str(os.getpid()), STUB_TOUCH="", STUB_HOLD="1",
                  STUB_CMD='f="$AXF_HEADLESS_DIR/touch-$name"; [ -f "$f" ] && for x in $(cat "$f"); do echo "by $name" >> "$x"; done')
WLOG = TMP / "host-passes.log"


def host(*argv: str) -> int:
    """One pass the way cron makes it: `drive.py pass`, a process of its own. Its wakers write to the same log."""
    with WLOG.open("a") as f:
        return subprocess.run([sys.executable, str(HERE / "drive.py"), *(argv or ("pass",))], stdout=f, stderr=subprocess.STDOUT, timeout=300).returncode


def said_n(words: str) -> int:
    return WLOG.read_text().count(words) if WLOG.exists() else 0


def wait_for(cond, secs: float = 30) -> bool:
    until = time.time() + secs
    while time.time() < until:
        if cond():
            return True
        time.sleep(0.1)
    return bool(cond())


def wakers() -> list[int]:
    out = []
    for pid in own_standins():
        try:
            if b"wake-after" in Path(f"/proc/{pid}/cmdline").read_bytes():
                out.append(pid)
        except OSError:
            pass
    return out


def quiet(secs: float = 60) -> bool:
    """No pass is going and no wake-up is in line (the one-pass lock and the wake-up's own are both free)."""
    def free() -> bool:
        for path in (os.environ["AXF_PIPELINE_LOCK"], os.environ["AXF_PIPELINE_LOCK"] + ".wake"):
            h = D.lock(path)
            if h is None:
                return False
            D.unlock(h)
        return True
    return wait_for(lambda: free() and free(), secs)


def wake_build(title: str, files: list[list[str]], after_last: bool = True) -> tuple[str, list[str], dict[str, str]]:
    """A build of len(files) steps, each changing its own files; the last one waits for all the others."""
    pid_, ids_ = new_plan(title, [{"title": f"edit {' and '.join(fs)}", "files": fs} for fs in files])
    names_ = {k: f"pv1-{pid_}-{k}"[:48] for k in ids_}
    for k, fs in zip(ids_, files):
        (HD / f"touch-{names_[k]}").write_text(" ".join(fs[:1] if k == ids_[-1] else fs))
    return pid_, ids_, names_


def wait_all(pid_: str, ids_: list[str]) -> None:
    """The last step waits for every other one (Build Studio's own `after` names only the nearest step on a shared file)."""
    s_ = ST.ShellStudio(ST.Door())
    s_.driving()
    s_.report({"id": pid_, "steps": [{"id": ids_[-1], "status": "todo", "after": ids_[:-1]}]}, "test")


def let_end(*names_: str) -> None:
    for n_ in names_:
        (HD / f"go-{n_}").write_text("")


def give_up(pid_: str) -> None:
    run("pipeline.give-up", {"id": pid_, "confirm": True, "by": "Brett", "why": "wake-up drill done"})


def statuses(pid_: str) -> list[str]:
    return [x["status"] for x in plan_of(pid_)["steps"]]


slots0 = (bs("pipeline.slots").get("slots") or {}).get("total") or 0
bs("step-slots", {"value": max(slots0, 6), "by": "test"})
# a step that waits for two others starts within seconds of the second one's end, not of the first's
pw, (wa, wb, wc), nw = wake_build("Wake me", [["wa.py"], ["wb.py"], ["wa.py", "wb.py"]])
bs("queue", {"id": pw})
host()
wait_all(pw, [wa, wb, wc])
after_c = next((x.get("after") for x in plan_of(pw)["steps"] if x["id"] == wc), None)
check(nw[wa] in launches() and nw[wb] in launches() and nw[wc] not in launches() and sorted(after_c or []) == sorted([wa, wb]) and len(wakers()) == 2,
      "wake-up: the host's pass starts the two steps that wait for nothing, each with a waker; the third waits for both", [launches()[-3:], after_c, wakers()])
n0 = said_n("drive: woken (")
let_end(nw[wa])
check(ended(nw[wa]) and wait_for(lambda: statuses(pw)[0] == "done", 30) and quiet(),
      "wake-up: the first one ends and its waker makes a pass at once, which checks it off", [statuses(pw), said_n("drive: woken (") - n0])
check(nw[wc] not in launches() and statuses(pw)[2] == "todo" and said_n("drive: woken (") - n0 == 1,
      "wake-up: the step that waits for both does not start after the first", [statuses(pw), WLOG.read_text()[-600:]])
let_end(nw[wb])
ended(nw[wb])
t_end = time.time()
started_c = wait_for(lambda: nw[wc] in launches(), 30)
took_c = time.time() - t_end
check(started_c and took_c < 15, f"wake-up: it starts within seconds of the second one's end ({took_c:.1f} s; before: up to two minutes)", [statuses(pw), WLOG.read_text()[-800:]])
quiet()
check(re.search(rf"run-step started \({re.escape(wc)}\)[^\"]*; ready \d+ s before it started", WLOG.read_text()) is not None,
      "wake-up: the step's line in the pipeline's log says how long it was ready before it started", WLOG.read_text()[-900:])

# two that end at the same moment: one pass, and the step that needs both starts
pw2, (wd, we, wf), nw2 = wake_build("Wake both", [["wd.py"], ["we.py"], ["wd.py", "we.py"]])
bs("queue", {"id": pw2})
host()
wait_all(pw2, [wd, we, wf])
check(nw2[wd] in launches() and nw2[we] in launches(), "wake-up: two more steps run", launches()[-3:])
n0, q0 = said_n("drive: woken ("), said_n("one is already in line")
let_end(nw2[wd], nw2[we])
check(wait_for(lambda: nw2[wf] in launches(), 30) and quiet(), "wake-up: two that end at the same moment: the step that needs both starts", [statuses(pw2)])
check(said_n("drive: woken (") - n0 == 1 and said_n("one is already in line") - q0 == 1,
      "wake-up: two ends at the same moment make one pass, not one each", [said_n("drive: woken (") - n0, said_n("one is already in line") - q0])

# ends during a pass: not lost, one more pass right after it, never two at once
pw3, (wg, wh, wi), nw3 = wake_build("Wake later", [["wg.py"], ["wh.py"], ["wg.py", "wh.py"]])
bs("queue", {"id": pw3})
host()
wait_all(pw3, [wg, wh, wi])
check(nw3[wg] in launches() and nw3[wh] in launches(), "wake-up: two more steps run", launches()[-3:])
busy = D.lock()   # a pass is going (this test holds the one-pass lock for it)
n0, q0 = said_n("drive: woken ("), said_n("one is already in line")
let_end(nw3[wg])
ended(nw3[wg])
time.sleep(2.5)
let_end(nw3[wh])
ended(nw3[wh])
time.sleep(3)
check(busy is not None and nw3[wi] not in launches() and said_n("drive: woken (") == n0 and said_n("one is already in line") - q0 == 1,
      "wake-up: two ends while a pass is going: no second pass starts beside it, one wake-up waits in line, the other leaves it to that one",
      [said_n("drive: woken (") - n0, said_n("one is already in line") - q0, WLOG.read_text()[-600:]])
D.unlock(busy)
check(wait_for(lambda: nw3[wi] in launches(), 30) and quiet() and said_n("drive: woken (") - n0 == 1 and statuses(pw3)[:2] == ["done", "done"],
      "wake-up: the moment that pass ends one more pass runs: both are checked off and the step that needs them starts", [statuses(pw3), said_n("drive: woken (") - n0])

let_end(nw[wc], nw2[wf], nw3[wi])
check(quiet() and wait_for(lambda: not wakers(), 30) and all(statuses(x)[2] == "done" for x in (pw, pw2, pw3)),
      "wake-up: the last steps end and are checked off; every waker has ended by itself", [[statuses(x) for x in (pw, pw2, pw3)], wakers()])
for x in (pw, pw2, pw3):
    give_up(x)
host(); quiet()

# no free slot, then one comes free
used = (bs("pipeline.slots").get("slots") or {}).get("used") or 0
bs("step-slots", {"value": used + 1, "by": "test"})
pw4, (wj, wk), nw4 = wake_build("Wake for a slot", [["wj.py"], ["wk.py"]])
(HD / f"touch-{nw4[wk]}").write_text("wk.py")
bs("queue", {"id": pw4})
host()
check(nw4[wj] in launches() and nw4[wk] not in launches() and statuses(pw4) == ["running", "todo"], "wake-up: one slot free: one step runs, the other waits for a slot",
      [statuses(pw4), bs("pipeline.slots").get("slots")])
let_end(nw4[wj])
ended(nw4[wj])
t_end = time.time()
check(wait_for(lambda: nw4[wk] in launches(), 30) and time.time() - t_end < 15, "wake-up: the run ends, its slot comes free, and the waiting step starts at once", statuses(pw4))
let_end(nw4[wk])
quiet(); wait_for(lambda: not wakers(), 30); give_up(pw4)
bs("step-slots", {"value": max(slots0, 6), "by": "test"})
host(); quiet()

# a lost wake-up (the waker died: a crash, a restart) is picked up by the sweep; runs with no waker are collected as usual
pw5, (wl, wm), nw5 = wake_build("Wake lost", [["wl.py"], ["wl.py", "wm.py"]])
bs("queue", {"id": pw5})
host()
for w in wakers():
    os.kill(w, signal.SIGKILL)
let_end(nw5[wl])
ended(nw5[wl])
time.sleep(3)
check(nw5[wm] not in launches() and statuses(pw5)[0] == "running", "wake-up: a waker that died wakes nothing (the run's end waits)", statuses(pw5))
host()   # the sweep: cron's pass every minute
check(nw5[wm] in launches() and statuses(pw5) == ["done", "running"], "wake-up: the next sweep checks it off and starts the step that waited", statuses(pw5))
let_end(nw5[wm])
quiet(); wait_for(lambda: not wakers(), 30); give_up(pw5)
host(); quiet()

# paused, and switched off: the wake-up's pass starts nothing
pw6, (wn, wo), nw6 = wake_build("Wake paused", [["wn.py"], ["wn.py", "wo.py"]])
bs("queue", {"id": pw6})
host()
check(nw6[wn] in launches(), "wake-up: a step runs", statuses(pw6))
bs("pause", {"by": "test", "why": "wake-up drill"})
n0 = said_n("drive: woken (")
let_end(nw6[wn])
ended(nw6[wn])
check(wait_for(lambda: said_n("drive: woken (") > n0, 30) and quiet() and nw6[wo] not in launches() and statuses(pw6) == ["done", "todo"],
      "wake-up: paused: the wake-up's pass checks the step off and starts nothing", statuses(pw6))
bs("resume", {"by": "test"})
host()
check(nw6[wo] in launches(), "wake-up: resumed: the next pass starts it", statuses(pw6))
check(run("pipeline.off", {"confirm": True, "by": "Brett"}).get("switched") is True, "wake-up: the pipeline is switched off with a run going")
n0 = said_n("drive: woken (")
let_end(nw6[wo])
ended(nw6[wo])
check(wait_for(lambda: said_n("drive: woken (") > n0, 30) and quiet() and statuses(pw6)[1] == "running" and "the pipeline is switched off" in WLOG.read_text().split("drive: woken (")[-1],
      "wake-up: switched off: the wake-up's pass does nothing at all (the run's end is not even collected)", statuses(pw6))
check(run("pipeline.on", {"confirm": True, "by": "Brett"}).get("switched") is True, "wake-up: switched on again")
host()
check(statuses(pw6) == ["done", "done"] and wait_for(lambda: not wakers(), 30), "wake-up: the next pass collects it; no waker is left", [statuses(pw6), wakers()])
give_up(pw6)
host(); quiet()

# a pass whose output is a pipe (the proof drill, a console that reads it to its end) is seen to finish when its own
# work is done, while the run it started and that run's waker go on: the waker never holds the caller's pipe open
pw7, (wp,), nw7 = wake_build("Wake piped", [["wp.py"]], after_last=False)
bs("queue", {"id": pw7})
import select as _select
_p = subprocess.Popen([sys.executable, str(HERE / "drive.py"), "pass"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
_eof, _until = False, time.time() + 120
while time.time() < _until and not _eof:
    if _select.select([_p.stdout], [], [], 0.5)[0] and not _p.stdout.read1(65536):
        _eof = True
_p.wait(timeout=60) if _eof else _p.kill()
_p.stdout.close()
check(_eof and nw7[wp] in launches() and len(wakers()) == 1,
      "wake-up: a pass with its output on a pipe ends (the pipe closes) while its run and that run's waker go on", [_eof, statuses(pw7), wakers()])
let_end(nw7[wp])
ended(nw7[wp])
check(wait_for(lambda: not wakers(), 30) and quiet() and statuses(pw7) == ["done"],
      "wake-up: that run ends and its waker checks it off, with nobody reading its output", [statuses(pw7), wakers()])
give_up(pw7)
host(); quiet()

# the waker ends by itself: its folder gone, its time up, its test process gone; and only this pipeline's runs count
_wd = Path(tempfile.mkdtemp(prefix="waker-", dir=TMP))
_keep = os.environ["AXF_HEADLESS_DIR"]
try:
    os.environ["AXF_HEADLESS_DIR"] = str(_wd)
    t0 = time.time()
    check(PV.launcher.wait_end("pv1-none-s", 0, max_s=1) is None and time.time() - t0 < 3, "a waker ends by itself after its time limit (15 minutes in these tests; 1 s here)")
    import threading  # noqa: E402
    threading.Timer(0.5, lambda: __import__("shutil").rmtree(_wd, ignore_errors=True)).start()
    t0 = time.time()
    check(PV.launcher.wait_end("pv1-none-s", 0, max_s=30) is None and time.time() - t0 < 3, "a waker ends by itself when its test's folder is gone")
    _wd.mkdir()
    os.environ["AXF_PIPELINE_WAKE_OWNER"] = str(_dead.pid)
    t0 = time.time()
    check(PV.launcher.wait_end("pv1-none-s", 0, max_s=30) is None and time.time() - t0 < 3, "a waker ends by itself when its test process is gone")
    os.environ["AXF_PIPELINE_WAKE_OWNER"] = str(os.getpid())
    # a slow split does not hold back a ready step: a pipeline run's end is seen while split_next still runs
    ev = _wd / "events.jsonl"
    ev.write_text("")
    seen: list = []
    t_line = [0.0]

    def _slow_split() -> dict:
        time.sleep(1)
        with ev.open("a") as f:   # another Claude run on this server ends: not this pipeline's, nothing moves
            f.write(json.dumps({"event": "session-end", "name": "some-other-session", "exit": 0, "at": "2027-01-01T00:00:00Z"}) + "\n")
        time.sleep(3)
        t_line[0] = time.time()
        with ev.open("a") as f:
            f.write(json.dumps({"event": "session-end", "name": "pv1-p-x-s-y", "exit": 0, "at": "2027-01-01T00:00:00Z"}) + "\n")
        time.sleep(6)
        return {"took": "p-new", "ok": True}

    import types as _types  # noqa: E402
    fake = _types.SimpleNamespace(launcher=PV.launcher, split_next=_slow_split)
    got = DRV._split(fake, PV.launcher.ends_since, PV.launcher.ends_since(-1)[0], lambda names_: seen.append((time.time(), names_)))
    check(got == {"took": "p-new", "ok": True} and len(seen) == 1 and seen[0][1] == ["pv1-p-x-s-y"] and seen[0][0] - t_line[0] < 3.5,
          "a split that takes long: a pipeline run's end is seen within seconds while it still runs, and the ready steps start then (another session's end moves nothing)",
          [got, seen, t_line])
    check(DRV._split(_types.SimpleNamespace(split_next=lambda: {"took": ""}), None, -1, None) == {"took": ""}, "a pipeline with no launcher look splits as before")
finally:
    os.environ["AXF_HEADLESS_DIR"] = _keep
    import shutil as _sh  # noqa: E402
    _sh.rmtree(_wd, ignore_errors=True)
check(not wakers(), "wake-up: no waker is left behind", wakers())
check(run("pipeline.settings.set", {"key": "throttle", "value": True}).get("ok") is True, "(the throttle is switched back on)")
bs("step-slots", {"value": slots0 or 4, "by": "test"})
os.environ.update(STUB_TOUCH="m.py", STUB_CMD="", STUB_HOLD="1")
for k in ("AXF_PIPELINE_WAKE_MAX_S", "AXF_PIPELINE_WAKE_WAIT_S", "AXF_PIPELINE_WAKE_OWNER"):
    os.environ.pop(k, None)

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
end_standins()   # the ones still held (a stopped step: no tmux here to end it) and any a failed check left
check(not own_standins(), "every stand-in this test started is ended when it is done", own_standins())
import shutil  # noqa: E402

shutil.rmtree(TMP, ignore_errors=True)
print(f"pipeline host: {passed} passed, {fails} failed")
sys.exit(1 if fails else 0)
