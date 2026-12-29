#!/usr/bin/env python3
"""One real small build in the test lane, with the splitter of this checkout (build p-6b7a96df, step s-9bff7565).

    python3 real_lane.py <checkout> <work folder>      prints one JSON line per thing seen (redirect it to keep it)

Real: this checkout's Build Studio and Pipeline plugin (the shell's own loader, `pipeline.test.ts serve`), the host's
passes (`drive.one_pass`), the splitter's design asked of Fable through the Claude CLI on this host, git worktrees off
a scratch clone of this checkout's commit, and every step a headless Claude run through deploy/claude-headless.sh on a
worker login. Stood in: `gh` (the clone's origin is a folder on this host, so there is no GitHub to open a PR on or run
CI), and the console's store is in memory. Nothing of the live console is asked or changed; the pass lock is its own.
"""
import importlib.util, json, os, re, subprocess, sys, time
from datetime import datetime, timezone
from pathlib import Path

CHECKOUT, WORK = Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve()
HERE = CHECKOUT / "apps/devconsole/plugins/pipeline"
now = lambda: datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
def say(kind, **kw):
    print(json.dumps({"at": now(), "kind": kind, **kw}), flush=True)
git = lambda *xs, cwd=None: subprocess.run(["git", *xs], cwd=cwd, capture_output=True, text=True, check=True).stdout.strip()

# the scratch clone: origin/main = this checkout's commit
ORIGIN, SCR, HD, PV1 = WORK / "origin.git", WORK / "scratch", WORK / "headless", WORK / "pv1"
head = git("rev-parse", "HEAD", cwd=CHECKOUT)
if not ORIGIN.exists():
    common = git("rev-parse", "--path-format=absolute", "--git-common-dir", cwd=CHECKOUT)
    git("init", "-q", "--bare", "-b", "main", str(ORIGIN))
    (ORIGIN / "objects/info").mkdir(parents=True, exist_ok=True)
    (ORIGIN / "objects/info/alternates").write_text(common + "/objects\n")
    git("update-ref", "refs/heads/main", head, cwd=ORIGIN)
    git("clone", "-q", "--shared", str(ORIGIN), str(SCR))
HD.mkdir(exist_ok=True)
ghs = HD / "gh.sh"
ghs.write_text("""#!/usr/bin/env bash
# stand-in for gh (there is no GitHub behind a scratch origin): logs its argv, answers from files beside it
echo "$(date -u +%FT%TZ) $*" >> "$AXF_HEADLESS_DIR/gh.log"
f() { cat "$AXF_HEADLESS_DIR/gh-$1" 2>/dev/null || echo "$2"; }
case "$1 $2" in
  "pr create") n="$(cat "$AXF_HEADLESS_DIR/gh-pr-n" 2>/dev/null || echo 0)"; n=$((n + 1)); echo "$n" > "$AXF_HEADLESS_DIR/gh-pr-n"; echo "https://github.com/o/r/pull/$n" ;;
  "pr list") f pr-list "[]" ;;
  "workflow run") exit 0 ;;
  "pr view") f "pr-view-$3" '{}' ;;
  "pr close") exit 0 ;;
  "run list") f runs "[]" ;;
  "api "*) f statuses "[]" ;;
  *) exit 2 ;;
esac
""")
ghs.chmod(0o755)

console = subprocess.Popen(["npx", "-y", "tsx", str(HERE / "pipeline.test.ts"), "serve", "0"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, cwd=str(CHECKOUT), start_new_session=True)
import atexit, signal
atexit.register(lambda: os.killpg(console.pid, signal.SIGTERM))
line = ""
for _ in range(600):
    line = console.stdout.readline()
    if "pipeline test console:" in line or console.poll() is not None:
        break
URL = "http://127.0.0.1:" + re.search(r"http://127\.0\.0\.1:(\d+)", line).group(1)
import urllib.request, urllib.error
def http(method, path, body=None):
    req = urllib.request.Request(f"{URL}{path}", method=method, data=json.dumps(body).encode() if body is not None else None, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return json.loads(e.read() or b"{}")
run = lambda c, a=None: http("POST", "/api/shell/run", {"command": c, "args": a or {}})
bs = lambda c, a=None: run(f"build-studio.{c}", {"by": "real-lane", **(a or {})})

for k in ("AXF_PIPELINE_SPLITTER", "AXF_PIPELINE_HEADLESS", "AXF_PIPELINE_WORKERS"):
    os.environ.pop(k, None)   # the real splitter (Fable), the real launcher, the real worker accounts
os.environ.update(AXF_PIPELINE_DOOR=URL, AXF_PIPELINE_OLD="off", AXF_PIPELINE_ENV=str(WORK / "no.env"), AXF_PIPELINE_LOCK=str(WORK / "pass.lock"),
                  AXF_PIPELINE_V1_DIR=str(PV1), AXF_PIPELINE_REPO=str(SCR), AXF_HEADLESS_DIR=str(HD), AXF_PIPELINE_GH=str(ghs),
                  AXF_RULES_URL="off", AXF_PIPELINE_ALERT_TOOL="", AXHUB_TOKEN="", AXF_GITHUB_KEY="off", AXF_WATCH_LIVE="off", AXF_AGENT_BOOK="off",
                  AXF_SWARM_DIR=str(WORK / "swarm"))
spec = importlib.util.spec_from_file_location("pipeline_drive", HERE / "drive.py")
D = importlib.util.module_from_spec(spec); sys.modules["pipeline_drive"] = D; spec.loader.exec_module(D)
PV, DRV, ST = D.load_pipeline()
PV.throttle.check = lambda *a, **k: {"on": False, "runs": 0, "note": "not looked at (a scratch pass never renices this host's real runs)"}

say("console", url=URL, commit=head)
say("hand-over", took=http("POST", "/test/hand-over").get("took"))
say("on", r=run("pipeline.on", {"confirm": True, "by": "real-lane"}).get("switched"))
plan = json.loads((WORK / "plan.json").read_text())
p = bs("plan.add", plan)["plan"]
pid = p["id"]
say("plan", id=pid, title=p["title"], steps=[s["title"] for s in p["steps"]], slots=bs("slots").get("slots"))
say("sent", r=bs("test-lane", {"id": pid}).get("ok"))

def plan_of():
    return bs("plan", {"id": pid}).get("plan") or {}
seen, t0, green = {}, time.time(), False
while time.time() - t0 < float(os.environ.get("REAL_LANE_MAX_S", "5400")):
    a = time.time()
    rc = D.one_pass()
    p = plan_of()
    steps = p.get("buildSteps") or p.get("steps") or []
    sl = bs("slots").get("slots") or {}
    state = {"status": p.get("status"), "steps": {s["id"]: s.get("status") for s in steps}}
    if state != seen:
        say("state", passSeconds=round(time.time() - a), rc=rc, status=p.get("status"), designed=bool(p.get("buildSteps")), design=(p.get("design") or {}).get("said"),
            steps=[{"n": i, "id": s["id"], "status": s.get("status"), "title": s.get("title", "")[:70]} for i, s in enumerate(steps, 1)],
            slotsUsed=sl.get("used"), slotsTotal=sl.get("total"), note=((p.get("build") or {}).get("pipeline") or {}).get("note", "")[:300])
        seen = state
    else:
        say("pass", passSeconds=round(time.time() - a), slotsUsed=sl.get("used"), running=[i for i, s in enumerate(steps, 1) if s.get("status") == "running"])
    if p.get("status") == "testing" and not green:   # the stand-in CI says green for the PR's head
        tip = (git("ls-remote", str(ORIGIN), f"refs/heads/claude/pv1-{pid}").split() or [""])[0]
        n = ((p.get("build") or {}).get("pr") or {}).get("number")
        (HD / "gh-runs").write_text(json.dumps([{"databaseId": 1, "status": "completed", "conclusion": "success", "headSha": tip, "url": "https://github.com/o/r/actions/runs/1", "createdAt": now()}]))
        (HD / f"gh-pr-view-{n}").write_text(json.dumps({"number": n, "state": "OPEN", "headRefOid": tip, "headRefName": f"claude/pv1-{pid}", "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN", "url": f"https://github.com/o/r/pull/{n}"}))
        green = True
        say("pr", number=n, head=tip, files=git("diff", "--name-only", f"{head}..{tip}", cwd=ORIGIN).split())
    if p.get("status") in ("built", "failed", "planned", "landed"):
        break
    time.sleep(20)
p = plan_of()
say("end", status=p.get("status"), splitLog=((p.get("build") or {}).get("split") or {}).get("lines"), design=p.get("design"),
    buildSteps=[{k: s.get(k) for k in ("id", "title", "status", "files", "after", "why", "minutes", "covers", "model", "modelPick", "splitModel", "splitModelWhy", "startedAt", "finishedAt", "result")} for s in p.get("buildSteps") or []],
    planSteps=[{k: s.get(k) for k in ("id", "title", "status")} for s in p.get("steps") or []], history=(p.get("history") or [])[-40:],
    alerts=[{k: a.get(k) for k in ("key", "severity", "title")} for a in run("pipeline.alerts").get("alerts") or []])
ev = HD / "events.jsonl"
say("events", lines=[json.loads(x) for x in ev.read_text().splitlines() if x.strip()] if ev.exists() else [])
