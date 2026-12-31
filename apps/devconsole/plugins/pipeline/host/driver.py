"""The pipeline's driver (brought over from Pipeline v1): one pass that moves every build as far as it can go now, by calling the pieces in order.

`drive(pv, s)` is one pass. `pv` is the pipeline's own module (split_next, next_steps, run_step, collect, open_pr,
check_ci, fix_pr, collect_fix, merge_fix, land), `s` is build-studio@1 (in process, or drive.py's REST client on the
host). It never writes Build Studio's store and never decides anything the pieces don't: every move is a piece's report.

Order, per build already in the pipeline (Build Studio's cap is 1, so normally one):

    splitting  -> report building with its groups (a split cut off half way)
    building   -> collect ended step runs; then the runner plan: start every step it says runs now (no rounds: each
                  step whose `after` steps are finished, never waiting for a group to end; a build that was already
                  running without `noRounds: true` still gets its current group's todo steps), each only in a
                  free step slot (Build Studio's stepSlots, across every build; with none free it waits its turn), or
                  open the PR when every step is done. A failed step of a no-rounds build starts nothing new and the
                  build is reported failed once its running steps have ended
    testing    -> a green fix PR is merged in (merge_fix), else the CI is read (check_ci: green -> built, red -> fix-pr)
    fix-pr     -> an ended fix run becomes its own PR (collect_fix), else the next fix run starts (fix_pr; past the
                  fix cap the build is reported failed)
    built      -> land: merge the PR into main (landing -> landed); a PR that conflicts with main (main moved while
                  the build ran) goes to fix-pr instead, where the fix run merges main in and resolves it
    landing    -> land carries on

then, when the brake has room (not paused, under the cap), the head of the queue is split (split_next) and the pass
goes round again (at most PASSES times) so a new build starts its first steps in the same pass.

**Jam fix: a crashed step never holds the line.** `collect` re-runs a step whose run crashed or failed (host/jam.py:
three tries, the second and third on Fable with the failure and the last log tail, then a Fable fix run, then one more
run); while that goes on the build is listed in `fixing` with what the driver is doing. Only when the last run fails
too is the step failed, and the driver then reports the **build failed** (`fail_blocked`), which frees the line: the
next queued build is taken in the same pass.

**Never skip a queued build, never silent.** Anything else that can't move holds the line (the cap keeps the queue
waiting behind it) and is listed in `stuck`: a step that has run longer than STEP_MAX_S, a run still reported quiet for
over QUIET_MAX_S (a fallback: `collect` stops a run that has written nothing for jam.HANG_S and re-runs it like a crash,
so it is listed in `fixing`, never left waiting), a re-run that could not start, CI waiting longer than CI_MAX_S, or a piece that refused or failed
(anything but a brake refusal). Every `stuck` and `fixing` entry is {id, title, why, reason, doing, since?}: `reason`
is a short stable word for the cause (one alert per build and reason), `doing` says what the driver is already doing
about it, `since` (epoch seconds) is when it began when the driver knows. drive.py tells Brett (STUCK_ALERT_S there).
**A dead login is not a crash.** A run that ended on a sign-in failure uses no try (`collect`, `collect_fix`): it runs
again on the next account the routing allows for the same model, or the build waits for one. Either way the build is
listed in `signin` as {id, title, account, state: wait | moved | probe, why, doing}: `wait` holds the line (nothing
behind it is taken, nothing is failed), `moved` runs on another account, `probe` is the first minutes of a run that
tries the account again. drive.py tells Brett once per account which one needs a sign-in.
**An account at its usage limit (5-hour, weekly, a model's own, out of credit) is handled the same way, and never
spins:** no try is used, the run moves to another account free for its model or the build waits until the limit
resets (jam.too_soon: never relaunched on the account that just hit it); its `signin` entries carry `kind: usage`, and
drive.py tells Brett once per account that it is out and until when (a warning: nothing needs his hands).

**GitHub trouble never fails a build and never forces anything.** A piece that failed on GitHub answers `github` =
auth | rate | net | refused | gh | ci-none (host/prci.py classify; ci-none = check_ci dispatched CI again and still no
run started). The build holds the line under reason `github-<kind>` (one alert per build and kind) with GITHUB[kind]
saying what is being done and what Brett can do; every pass tries the same piece again from where it stopped (a pushed
branch pushes as a no-op, a PR GitHub already made is found, never a second one), so it moves on by itself once GitHub
answers.

While paused only the reads run: ended step runs are collected and CI is read; nothing starts, merges or lands.

**VPS under heavy load: the throttle slows every build evenly, nothing gets killed.** Each pass starts with
`pv.throttle.check()` (host/throttle.py): when the load per CPU or the free memory crosses its line, every pipeline
run (steps, jam-fix tries and fix runs, both lanes) is reniced to the same value, so they share what is left evenly and
the console and apps come first; when it clears they are put back. While it is on, no run is stopped as hung and no
"quiet" stuck alert is raised (a slowed run is expected to be quiet); nothing is paused, failed or held back. The pass
carries `throttle` ({on, perCpu, memAvailPct, runs, note}) and says it in its note.

**Lanes.** `drive(pv, lane=...)` is one pass over one lane (live, the default, or test), every piece working through
`pv.use_lane(lane)`: that lane's queue, running builds and brake only. drive.py runs the live pass, then the test
lane's. A test build is over at built (Build Studio stops listing it as running, so it frees the test lane's slot by
itself and is never landed), unless it was sent with land: true: then it is landed like a live one; the live line never
waits on the test lane, and the other way round.

**A slot is never empty while there is work** (Dec 31 2026, build p-a22af5e9). Which step starts is host/sched.py's
answer, for every building build of the lane at once, not each build's plan order:

- the step with the longest chain of steps behind it goes first; the front build gets a free slot first whenever it has
  a step ready; the next builds fill the slots the front one cannot, with steps whose files do not meet the files of a
  step of another build that runs or was just picked. Inside one build a shared file holds nothing: each step works in
  its own copy. Never more builds at once than Build Studio's own number (`control().cap`, handed to pick as
  max_builds).
- a pass starts steps **first**, from what is known; each round then collects ended runs (which brings their work
  in), starts what that freed, and only after that opens PRs, reads CI and lands. So no step that could start waits
  behind a PR or a check, and none that was ready when the pass began waits behind a bring-in.
- **the next step starts within seconds of one ending.** A step's end is a `session-end` line in the launcher's log,
  and `wake(why)` touches a signal file for anything else that ends (a put-in). `watch()` runs a pass as soon as
  either changes; the two-minute cron pass stays as the safety net and starts the watcher when none runs
  (`ensure_watcher`, `python3 host/driver.py watch`: one per host, it runs `drive.py pass` like the cron line does,
  and ends by itself when the pipeline is off or this file changed).
- the pass carries `slotLine` (one line saying why a slot is empty while something is queued, else None), `speed`
  ({build id: host/build_stats.py speed}), `builds` ([{id, title, status, speed}]), `speedHistory` (the last 20 builds)
  and `waits` (a step that was ready before it started, a slot empty with work ready: {id, step?, kind, since,
  seconds, why}), all worked out from the builds' own times, so nothing is kept here between passes. A Build Studio
  that says `keeps_speed` gets `speed` and `waits` on the build's record too, when a step ends and when the build
  lands (and once for the builds that have none yet).
- **after a restart** the builds are read again and it goes on: a running step is a step Build Studio says is running
  (never started again), an ended one is collected.
"""
from __future__ import annotations

import os
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

try:
    from . import build_stats, sched
except ImportError:   # run as a script (`driver.py watch`): the watcher needs neither
    build_stats = sched = None  # type: ignore[assignment]

PASSES = 8
STEP_MAX_S = 3 * 3600
CI_MAX_S = 2 * 3600
QUIET_MAX_S = 15 * 60
SAFETY_S = 120          # the cron pass: only the safety net once the watcher runs
POLL_S = 1.0            # how often the watcher looks at its two signals (two stat calls)
WAIT_NOTE_S = 60        # a step ready this long before it started, or a slot empty this long with work ready, is kept in `waits`
STEP_MINUTES = 10       # a step with no minutes of its own counts as this in the chain behind it
HISTORY = 20
WAITS = "it holds the line until it moves, or until you give up on it in Build Studio"


def _age(iso: str, now: float) -> float:
    try:
        return now - datetime.fromisoformat(str(iso).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def _bad(r: dict[str, Any]) -> bool:
    """A piece's answer that means the build can't move (not a brake refusal, not a wait)."""
    if r.get("refused") and "paused" not in str(r.get("refused")):
        return True
    return r.get("ok") is False and r.get("state") in ("refused", "failed") and not str(r.get("note", "")).startswith("paused")


def _doing(label: Any) -> str:
    return (f"{label} is running on Fable in a fresh session, with the failure and the last log; if every try, the fix run and the "
            "re-run fail, the build is reported failed and the next queued build starts")


GITHUB = {
    "net": "GitHub did not answer (a timeout, DNS or a GitHub outage); it tries again every pass and moves on by itself once GitHub answers",
    "rate": "GitHub's shared API limit is spent; it tries again every pass and moves on by itself once the limit resets",
    "auth": ("GitHub refused the login (the GitHub App token on the host is dead, expired or under-scoped); it tries again every pass. "
             "The systems check's GitHub key check refreshes it, or reconnect it in Settings → Plugins → GitHub"),
    "refused": ("GitHub refused the push (a protected branch, a pre-receive hook such as a file over the size limit, or the branch moved "
                "on GitHub); nothing is force-pushed. It tries again every pass; look at the branch, or give up on the build in Build Studio"),
    "ci-none": ("no CI run started for the PR's head even after CI was dispatched again; GitHub Actions may be off, the workflow "
                "disabled or its runs refused at start. It reads CI every pass and moves on by itself once a run starts"),
    "gh": "gh failed; it tries again every pass. " + WAITS,
}


BACK = "it runs again by itself when the account is back; nothing is failed and no try is used"
LIMIT_BACK = "nothing is relaunched on it before then (no spin), nothing is failed and no try is used"


SANDBOX = {
    "denied": ("Brett denied it in the sandbox, so it does not merge. Nothing is rebuilt by itself: re-plan it in Build Studio with his "
               "note (recall it, change the plan, send it again), or give up on it; a new commit on its branch goes back to the sandbox"),
    "failed": "the sandbox gate could not put it in the sandbox; the gate tries again on its own tick. " + WAITS,
}


def advance(pv: Any, b: dict[str, Any], paused: bool, now: float, did: list[str], stuck: dict[str, dict],
            events: list[dict] | None = None, fixing: dict[str, dict] | None = None, signin: dict[str, dict] | None = None,
            parked: dict[str, dict] | None = None, plans: dict[str, dict] | None = None, start: list[str] | None = None,
            got: list[dict] | None = None, ended: set[str] | None = None, open_pr: bool = False) -> bool:
    """Move one build one notch (or several). Returns True when something was reported or started.

    The pass (`_drive`) hands in `plans`: a building build's runner plan is then kept there and **no step is started
    here** (the pass starts them itself, across every build, in host/sched.py's order). With `start` (step ids) only
    those steps are started, their answers added to `got`; with `open_pr` only the build's PR is opened (the pass does
    it after its starts). `ended` gets the build's id when a step run ended. Without `plans` and `start` (a caller of
    its own) the plan's steps start here, in the plan's order, and the PR is opened here, as before."""
    bid, st, title = b["id"], b.get("status"), b.get("title") or b["id"]
    moved = False
    fixing = {} if fixing is None else fixing
    signin = {} if signin is None else signin
    parked = {} if parked is None else parked
    names = {x["id"]: x.get("title") or x["id"] for x in b.get("steps") or []}

    def hold(reason: str, why: Any, doing: str = WAITS, since: float | None = None) -> None:
        stuck[bid] = {"id": bid, "title": title, "why": str(why or "")[:300], "reason": reason, "doing": doing, **({"since": since} if since else {})}

    def account(x: dict[str, Any], what: str) -> bool:
        """A piece's answer that says an account needs a sign-in: list it (one entry per build and account)."""
        if not x.get("accounts"):
            return False
        state = x.get("account") if x.get("account") in ("moved", "probe") else "wait"
        doing = {"wait": "the build waits for the account; " + BACK, "moved": "the run moved to another account on the same model; no try is used",
                 "probe": "the account is being tried again; no try is used"}[state]
        for a in x["accounts"]:
            limit = (x.get("kinds") or {}).get(a) == "usage"
            do = {"wait": "the build waits for the account's limit to reset or another account to be free for its model; " + LIMIT_BACK,
                  "moved": "the run moved to another account on the same model, away from the account at its limit; no try is used",
                  "probe": "the account's limit has reset and it is being tried again; no try is used"}[state] if limit else doing
            signin[f"{bid}:{a}"] = {"id": bid, "title": title, "account": a, "state": state, "why": f"{what}: {x.get('why') or x.get('note') or ''}"[:300], "doing": do,
                                    **({"kind": "usage"} if limit else {})}
        return True

    def call(name: str, fn: Callable[..., dict], *a: Any, **k: Any) -> dict[str, Any]:
        nonlocal moved
        r = fn(*a, **k) or {}
        state = r.get("state")
        if state == "approval":   # the sandbox gate: parked until Brett answers, never stuck
            parked[bid] = {"id": bid, "title": title, "why": str(r.get("note") or "")[:300], "gate": r.get("gate") or "pending"}
        elif _bad(r) and r.get("gate") in SANDBOX:
            hold(f"sandbox-{r['gate']}", r.get("note"), SANDBOX[r["gate"]])
        elif _bad(r) and r.get("github") and not r.get("refused"):
            kind = str(r["github"]) if r["github"] in GITHUB else "gh"
            hold(f"github-{kind}", f"{name}: {r.get('note') or state}", GITHUB[kind])
        elif _bad(r):
            hold(name, f"{name}: {r.get('refused') or r.get('note') or state}", "it tries again every pass; " + WAITS)
        elif state in ("started", "opened", "merged", "landed", "abandoned") or r.get("reported") or (name in ("fix-pr", "fail", "run-step") and state == "failed"):
            moved = True
            did.append(f"{title}: {name} {state or r.get('reported')}" + (f" ({r.get('step') or r.get('note') or ''})"[:160] if r.get("step") or r.get("note") else ""))
            if events is not None and ((name == "land" and state == "landed") or (name in ("fix-pr", "fail") and state == "failed")):
                events.append({"kind": state, "id": bid, "title": title, "note": str(r.get("note") or "")[:300]})
        return r

    if b.get("stop") and hasattr(pv, "stop"):   # recalled while running: stop and clear it, even while paused; nothing else
        r = pv.stop(bid)
        if r.get("state") == "stopped":
            did.append(f"{title}: {r.get('note')}"[:300])
            return True
        if r.get("github") and not r.get("refused"):
            kind = str(r["github"]) if r["github"] in GITHUB else "gh"
            hold(f"github-{kind}", f"stop: {r.get('note')}", GITHUB[kind])
        else:
            hold("stop", f"stop: {r.get('refused') or r.get('note') or r.get('state')}", "it tries again every pass until nothing is left")
        if r.get("stoppedRuns") or r.get("closed") or r.get("removed"):
            did.append(f"{title}: stopping, part done ({r.get('note')})"[:300])
        return False   # the rest waits for the next pass (another round now would only hit the same trouble)

    if start is not None:   # the pass's own starts: these steps, in this order, nothing else
        for sid in start:
            r = call("run-step", pv.run_step, bid, sid)
            account(r, f"step {names.get(sid, sid)}")
            if got is not None:
                got.append({**r, "id": bid, "step": sid})
        return moved
    if open_pr:
        call("open-pr", pv.open_pr, bid)
        return moved

    if st == "splitting":
        if paused:
            return False
        groups = pv.studio().parallel_groups(bid)
        try:
            pv.studio().report({"id": bid, "status": "building", "note": pv.groups_note(groups, b.get("steps") or [])}, "pipeline driver")
            did.append(f"{title}: split finished, building")
            return True
        except Exception as e:  # noqa: BLE001
            hold("split", f"split: {str(getattr(e, 'detail', '') or e)[:200]}", "it tries again every pass; " + WAITS)
            return False

    if st == "building":
        r = pv.collect(bid)
        for f in r.get("finished") or []:
            moved = True
            if ended is not None:
                ended.add(bid)
            did.append(f"{title}: step {f.get('step')} {f.get('status') or 'ended'} (exit {f.get('exit')})")
        for f in r.get("requeued") or []:  # a restart cut the launch off: the step starts again
            moved = True
            did.append(f"{title}: step {f.get('step')} {f.get('note')}"[:300])
        waits = set()  # steps that wait for an account: not long-running, not quiet, not stuck
        for f in r.get("retried") or []:  # the jam fix: the step is being re-run or fixed, nothing is stuck
            moved = True
            did.append(f"{title}: step {f.get('step')} {f.get('note')}"[:300])
            if account(f, f"step {names.get(f.get('step'), f.get('step'))}"):
                continue
            fixing[bid] = {"id": bid, "title": title, "reason": f"step-{f.get('step')}", "why": f"step {names.get(f.get('step'), f.get('step'))}: {f.get('why') or 'the fix run ended'}"[:300],
                           "doing": ("it runs again on top of the step that finished first, with what clashed in its brief; the first step's work is kept as it is "
                                     "and this step's first work is kept too. Not counted as a try") if f.get("clash") else _doing(f.get("try"))}
        for w in r.get("waiting") or []:
            step = names.get(w.get("step"), w.get("step"))
            if account(w, f"step {step}") and w.get("account") in ("wait", "paused"):
                waits.add(w.get("step"))
                continue
            if w.get("held") and w["held"] != "paused":
                hold(f"step-{w.get('step')}", f"step {step}: {w['held']}", "it tries again every pass; " + WAITS)
            elif w.get("stage") not in (None, "t1"):
                fixing[bid] = {"id": bid, "title": title, "reason": f"step-{w.get('step')}", "why": f"step {step}: {w.get('why') or ''}"[:300],
                               "doing": "waiting to re-run it: the pipeline is paused" if w.get("held") else _doing(w.get("try"))}
            if not w.get("held") and not w.get("throttled") and (w.get("quietS") or 0) > QUIET_MAX_S:
                hold(f"quiet-{w.get('step')}", f"step {step}: its run ({w.get('name')}) has written nothing for {int(w['quietS']) // 60} min",
                     "nothing yet: the run may be waiting for a Claude account or may have died without a word; look at it in the Terminal, or give up on the build",
                     now - float(w["quietS"]))
        plan = pv.next_steps(bid)
        if plans is not None:   # the pass starts the steps: across every build, the longest chain first (_starts)
            plans[bid] = plan
        if plan.get("state") == "blocked":
            # a step is only failed after every try, the fix run and the re-run: the build fails, the line is free
            if paused:
                hold("blocked", plan.get("note"), "nothing while the pipeline is paused; once resumed the build is reported failed and the next one starts")
            elif plan.get("noRounds") and plan.get("running"):
                pass   # no rounds: no new step starts, the running ones finish (collect, next pass) before the build is failed
            else:
                call("fail", pv.fail_blocked, bid)
            return moved
        if plan.get("state") == "unsplit":
            hold("unsplit", plan.get("note"))
            return moved
        for x in b.get("steps") or []:
            if x.get("status") == "running" and x["id"] not in waits and _age(x.get("updatedAt") or "", now) > STEP_MAX_S:
                hold(f"long-{x['id']}", f"step {x.get('title') or x['id']} has run for over {STEP_MAX_S // 3600} h", "nothing: the run is left alone; " + WAITS)
        if paused:
            return moved
        if plans is not None:   # nothing starts here, and the PR is opened after this round's starts, never before them
            return moved
        if plan.get("state") == "run":
            for sid in plan.get("run") or []:
                account(call("run-step", pv.run_step, bid, sid), f"step {names.get(sid, sid)}")
        elif plan.get("state") == "all-done":
            call("open-pr", pv.open_pr, bid)
        return moved

    if st == "testing":
        fx = pv.open_fix(b)
        if fx and fx[1].get("state") == "green":
            if not paused:
                call("merge-fix", pv.merge_fix, bid)
            return moved
        r = call("check-ci", pv.check_ci, bid)
        if r.get("state") == "waiting" and _age(b.get("statusAt") or "", now) > CI_MAX_S:
            hold("ci", f"CI has not answered for over {CI_MAX_S // 3600} h ({r.get('note')})", "reading CI every pass; " + WAITS)
        return moved

    if st == "fix-pr":
        if paused:
            return False
        r = call("collect-fix", pv.collect_fix, bid)
        account(r, "the fix run")
        if r.get("state") == "none":
            account(call("fix-pr", pv.fix_pr, bid), "the fix run")
        return moved

    if st in ("built", "landing"):
        if not paused:
            call("land", pv.land, bid)
        return moved
    return False


def drive(pv: Any, now: float | None = None, lane: str = "live") -> dict[str, Any]:
    """One pass over one lane. Returns {at, lane, did: [lines], stuck: [{id, title, why, reason, doing, since?}], fixing:
    [the same, for builds the jam fix is working on], signin: [{id, title, account, state, why, doing}: accounts that
    need a sign-in], slotLine: one line why a slot is empty while something is queued, or None, speed: {build id: its
    speed numbers}, builds: [{id, title, status, speed}], speedHistory: [the last 20 builds], waits: [{id, step?, kind,
    since, seconds, why}], events: [{kind: landed | failed | splitter-fallback | more-slots, id, title, note}], idle: [{id,
    title, free, total, steps, round, running, why}: step slots free while a step that could start waits], paused, note}."""
    use = getattr(pv, "use_lane", None)
    if use is None:
        if lane != "live":
            raise ValueError("this pipeline has no lanes")
        return _drive(pv, now, lane)
    with use(lane):
        return _drive(pv, now, lane)


def _emergency_head(s: Any) -> bool:
    """Whether the build the brake hands out next is an emergency send (it never waits behind a stuck build)."""
    nxt = s.next(1)
    return bool(nxt and nxt[0].get("emergency"))


def _drive(pv: Any, now: float | None, lane: str) -> dict[str, Any]:
    import time
    now = time.time() if now is None else now
    s = pv.studio()
    did: list[str] = []
    events: list[dict] = []
    stuck: dict[str, dict] = {}
    fixing: dict[str, dict] = {}
    signin: dict[str, dict] = {}
    limited: set[str] = set()
    parked: dict[str, dict] = {}
    paused = False
    plans: dict[str, dict] | None = None   # each building build's runner plan as the last round left it (None: not read yet)
    refused: dict[str, str] = {}          # "build:step" -> why a step that was picked did not start (the slot line says it)
    waits: list[dict] = []                # steps that were ready a while before they started
    ended: set[str] = set()               # builds a step run of which ended in this pass
    seen: dict[str, dict] = {}            # every build this pass saw, as last handed out
    more = False
    thr = _throttle(pv, did)
    _kills(pv, did)   # steps Build Studio asks to stop (the time cap's Stop, the loop check): stopped first
    if lane == "live":
        ensure_watcher()
    for _ in range(PASSES):
        c = s.control()
        paused = bool(c.get("paused"))
        moved = False
        running = s.running()
        seen.update({b["id"]: b for b in running})
        for gone in [k for k in (*stuck, *fixing) if k not in {b["id"] for b in running}]:  # it failed or landed in this pass
            stuck.pop(gone, None), fixing.pop(gone, None)
        signin.clear()  # each round says afresh who needs a sign-in
        parked.clear()
        for b in running:
            stuck.pop(b["id"], None), fixing.pop(b["id"], None)  # each round says afresh what holds this build
        # starts first, from what is known: no step that could start waits behind a bring-in, a PR or a check
        if not paused and plans is None:
            moved = _starts(pv, running, c, None, now, did, stuck, events, fixing, signin, parked, refused, waits)
        plans = {}
        building = [b for b in running if b.get("status") == "building" and not b.get("stop")]
        for b in building:   # ended step runs are collected (their work brought in); nothing starts in there
            moved = advance(pv, b, paused, now, did, stuck, events, fixing, signin, parked, plans=plans, ended=ended) or moved
        if not paused and building:   # what that freed starts now, before any PR, check or landing
            moved = _starts(pv, s.running(), s.control(), plans, now, did, stuck, events, fixing, signin, parked, refused, waits) or moved
        for b in running:
            if b in building:
                if not paused and (plans.get(b["id"]) or {}).get("state") == "all-done":
                    moved = advance(pv, b, paused, now, did, stuck, events, fixing, signin, parked, open_pr=True) or moved
                continue
            moved = advance(pv, b, paused, now, did, stuck, events, fixing, signin, parked, ended=ended) or moved
        waiting = sorted({x["account"] for x in signin.values() if x["state"] == "wait"})
        limited = {x["account"] for x in signin.values() if x.get("kind") == "usage"}
        # every slot full (or the line held by a stuck build): an emergency send at the head still starts at once, in
        # the emergency lane (Build Studio's model.take; `startable` counts it)
        if not paused and c.get("startable", c.get("room", 0)) > 0 and not waiting and (not stuck or _emergency_head(s)):
            r = pv.split_next()
            if r.get("took") and r.get("ok") and r.get("state") == "failed":   # an empty plan: failed at once, the line moves on
                moved = True
                did.append(f"{r.get('title') or r['took']}: failed from the queue, {r.get('note')}")
                events.append({"kind": "failed", "id": r["took"], "title": r.get("title") or r["took"], "note": str(r.get("note") or "")[:300]})
            elif r.get("took") and r.get("ok"):
                moved = True
                did.append(f"{r.get('title') or r['took']}: taken from the queue, {r.get('note')}")
            if r.get("took") and isinstance(r.get("loud"), dict):   # the splitter fell back to the plan's own steps: never silent
                events.append({"kind": "splitter-fallback", "id": r["took"], "title": r.get("title") or r["took"], "note": str(r["loud"].get("note") or "")[:600]})
            if r.get("took") and r.get("ok") and isinstance(r.get("narrow"), dict):   # three or more steps, never two side by side: told once
                events.append({"kind": "more-slots", "id": r["took"], "title": r.get("title") or r["took"], "note": str(r["narrow"].get("note") or "")[:900]})
            if r.get("refused") and not isinstance(r.get("loud"), dict):
                stuck[r.get("took") or "queue"] = {"id": r.get("took") or "", "title": r.get("title") or "the queue", "why": f"split: {r['refused']}",
                                                   "reason": "split", "doing": "it tries again every pass; " + WAITS}
        more = moved
        if not moved:
            break
    if more:   # the rounds ran out while builds still moved: the next pass comes at once, not at the next safety net
        wake("more to do after a full pass")
    idle = [] if paused else _idle(pv, s, {*stuck, *(x["id"] for x in signin.values())})
    c = s.control()
    try:
        numbers = _numbers(pv, s, c, now, plans or {}, seen, ended, events, refused, waits, stuck, signin)
    except Exception as e:  # noqa: BLE001 — the numbers are for the page: they never fail a pass
        numbers = {"slotLine": None, "speed": {}, "builds": [], "speedHistory": [], "waits": waits, "numbersError": str(e)[:200]}
    note = ("paused" + (f": {c['why']}" if c.get("why") else "")) if c.get("paused") else (
        f"{len(stuck)} stuck, holding the line" if stuck else f"waiting for an account ({', '.join(f'{a} is out on its usage limit' if a in limited else f'{a} needs a sign-in' for a in waiting)})" if waiting else (f"{len(fixing)} fixing itself" if fixing else (f"{c.get('active', 0)} of {c.get('cap')} running" if c.get("active") else "idle")))
    if parked:
        note += f"; {len(parked)} waiting for Brett in the sandbox"
    if c.get("held") and not c.get("paused"):
        note += "; " + "; ".join(f"{h['title']} held: {h['why']}" for h in c["held"][:3])
    sl = c.get("stepSlots") if isinstance(c.get("stepSlots"), dict) else None
    if sl and not sl.get("free"):   # step slots: step runs at once across every build; full = steps wait their turn
        note += f"; step slots full ({sl.get('used')} of {sl.get('total')}): steps wait their turn"
    if idle:
        note += f"; step slots free while {sum(len(x['steps']) for x in idle)} step{'' if sum(len(x['steps']) for x in idle) == 1 else 's'} that could start wait{'s' if sum(len(x['steps']) for x in idle) == 1 else ''} for a round"
    if thr.get("on"):
        note += f"; throttled: {thr.get('runs', 0)} run{'' if thr.get('runs') == 1 else 's'} slowed evenly (load {thr.get('perCpu')} per CPU), nothing killed"
    return {"at": datetime.fromtimestamp(now, timezone.utc).isoformat().replace("+00:00", "Z"), "lane": lane, "did": did,
            "stuck": list(stuck.values()), "fixing": list(fixing.values()), "signin": list(signin.values()), "parked": list(parked.values()), "events": events, "idle": idle, "paused": bool(c.get("paused")), "note": note,
            **numbers,
            **({"throttle": thr} if thr else {}),
            **({"stepSlots": {k: sl.get(k) for k in ("total", "used", "free")}} if sl else {})}


def _idle(pv: Any, s: Any, skip: set[str]) -> list[dict[str, Any]]:
    """The building builds with step slots free while a step that could start waits for its round (pv.idle_slots), as
    the pass leaves them. Not for a build that is stuck or waits for an account (it has its own alert). A pipeline
    without the piece, or a read that failed, lists nothing."""
    fn = getattr(pv, "idle_slots", None)
    if fn is None:
        return []
    out = []
    try:
        for b in s.running():
            if b.get("status") == "building" and b["id"] not in skip and not b.get("stop"):
                r = fn(b["id"])
                if r:
                    out.append(r)
    except Exception:  # noqa: BLE001 — asked again on the next pass
        return out
    return out


def _kills(pv: Any, did: list[str]) -> list[dict[str, Any]]:
    """Stop the running steps Build Studio asks to stop (pv.kill_steps). A line in `did` per step; returns the ones
    stopped. A pipeline without the piece, or a read that failed, stops nothing."""
    fn = getattr(pv, "kill_steps", None)
    if fn is None:
        return []
    try:
        r = fn() or {}
    except Exception as e:  # noqa: BLE001 — asked again on the next pass
        did.append(f"steps asked to stop were not read ({str(e)[:120]})")
        return []
    for k in r.get("killed") or []:
        did.append(f"{k.get('id')}: step {k.get('step')} stopped ({k.get('note')})"[:300])
    return list(r.get("killed") or [])


def _throttle(pv: Any, did: list[str]) -> dict[str, Any]:
    """The heavy-load throttle's look for this pass (host/throttle.py), {} when the pipeline has none or it could not
    read the host. A change (slowed or put back) is a line in `did`."""
    t = getattr(pv, "throttle", None)
    if t is None:
        return {}
    try:
        r = t.check()
    except Exception as e:  # noqa: BLE001 — never holds a pass: the runs just keep their speed
        return {"on": False, "note": f"load not read ({str(e)[:120]})"}
    if r.get("slowed") or r.get("restored"):
        did.append(str(r.get("note") or "")[:240])
    return r


# ── which step starts: host/sched.py over every building build of the lane ─────────────────────────────────────────────

def _ts(iso: Any) -> float | None:
    try:
        return datetime.fromisoformat(str(iso).replace("Z", "+00:00")).timestamp() if iso else None
    except ValueError:
        return None


def _iso(t: float) -> str:
    return datetime.fromtimestamp(t, timezone.utc).isoformat().replace("+00:00", "Z")


def _sched_build(pv: Any, b: dict[str, Any], plan: dict[str, Any]) -> dict[str, Any]:
    """A building build as host/sched.py reads it. The runner plan stays the judge of what is due (rounds, "Prove
    it" steps, a failed step): a step in its `run` is ready, any other step still to do waits on what holds it.
    A file two steps of the build both name holds neither (sched never compares files inside one build); the notes
    file every step writes is not a file two builds can meet on."""
    is_notes = getattr(getattr(pv, "notes", None), "is_notes", None) or (lambda f: False)
    steps = [x for x in b.get("steps") or [] if isinstance(x, dict) and x.get("id")]
    ids = {x["id"] for x in steps}
    status = {x["id"]: x.get("status") or "todo" for x in steps}
    run = set(plan.get("run") or [])
    holders = [h for h in [*(plan.get("running") or []), *(plan.get("failed") or [])] if h in ids]
    out = []
    for i, x in enumerate(steps):
        st = status[x["id"]]
        state = sched.DONE if st in ("done", "skipped") else sched.RUNNING if st == "running" else sched.FAILED if st == "failed" else sched.WAITING
        deps = [a for a in x.get("after") or [] if a in ids and a != x["id"]]
        if state == sched.WAITING and x["id"] in run:
            deps = []
        elif state == sched.WAITING and all(status[d] in ("done", "skipped") for d in deps):
            before = [o["id"] for o in steps[:i] if status[o["id"]] not in ("done", "skipped")]
            deps = [*deps, *[h for h in (before or holders or ["its turn"]) if h not in deps]]
        try:
            minutes = float(x.get("minutes") or 0)
        except (TypeError, ValueError):
            minutes = 0.0
        out.append({"id": x["id"], "state": state, "dependsOn": deps, "minutes": minutes if minutes > 0 else STEP_MINUTES,
                    "files": [f for f in x.get("files") or [] if isinstance(f, str) and not is_notes(f)]})
    return {"id": b["id"], "title": b.get("title") or b["id"], "steps": out}


def _slots(c: dict[str, Any], builds: list[dict[str, Any]]) -> tuple[int | None, int | None]:
    """(the step slots these builds may fill, Brett's own number of builds at once). The slots are Build Studio's
    (`stepSlots`: step runs at once across every build, both lanes), less the runs that are not these builds' (the
    other lane's, a fix run). None when this Build Studio has no step slots: then nothing is held back for a slot."""
    try:
        cap = int(c.get("cap") or 0) or None
    except (TypeError, ValueError):
        cap = None
    sl = c.get("stepSlots")
    if not isinstance(sl, dict):
        return None, cap
    own = sum(1 for b in builds for x in b["steps"] if x["state"] == sched.RUNNING)
    try:
        total, used = int(sl.get("total") or 0), int(sl.get("used") or 0)
    except (TypeError, ValueError):
        return None, cap
    return max(0, total - max(0, used - own)), cap


def _ready_since(b: dict[str, Any], sid: str) -> float | None:
    """Since when a step could have started, from the build's own times: the last end of the steps it waits on, the
    build's move to building, the step's own last report (a re-run), whichever is latest."""
    steps = {x["id"]: x for x in b.get("steps") or [] if isinstance(x, dict) and x.get("id")}
    x = steps.get(sid) or {}
    ts = [_ts(steps[a].get("updatedAt")) for a in x.get("after") or [] if a in steps]
    ts += [_ts(b.get("statusAt") or b.get("startedAt")), _ts(x.get("updatedAt"))]
    ts = [t for t in ts if t is not None]
    return max(ts) if ts else None


def _building(pv: Any, running: list[dict[str, Any]], plans: dict[str, dict] | None) -> tuple[list[dict], dict[str, dict]]:
    """The lane's building builds as sched reads them, front build first, and their records by id. A build whose plan
    is not there yet (the first round of a pass, a build that was split in the last round) is asked for it."""
    out, by = [], {}
    for b in running:
        if b.get("status") != "building" or b.get("stop"):
            continue
        plan = (plans or {}).get(b["id"]) or pv.next_steps(b["id"])
        if plan.get("state") in ("run", "wait"):
            out.append(_sched_build(pv, b, plan))
            by[b["id"]] = b
    return out, by


def _starts(pv: Any, running: list[dict[str, Any]], c: dict[str, Any], plans: dict[str, dict] | None, now: float, did: list[str],
            stuck: dict[str, dict], events: list[dict], fixing: dict[str, dict], signin: dict[str, dict], parked: dict[str, dict],
            refused: dict[str, str], waits: list[dict]) -> bool:
    """Start every step that can start now, across every building build: sched.pick's list, in its order (the front
    build first, the longest chain behind first, the next builds in the slots left, never two builds on one file).
    A step the piece does not start (no slot after all, an account that is out) keeps its reason in `refused`."""
    builds, by = _building(pv, running, plans)
    if not builds:
        return False
    slots, cap = _slots(c, builds)
    if slots is None:   # no step slots in this Build Studio: every due step may start
        slots = sum(1 for b in builds for x in b["steps"] if x["state"] in (sched.RUNNING, sched.WAITING))
    moved = False
    full = ""
    for bid, sid in sched.pick(builds, slots, cap):
        key = f"{bid}:{sid}"
        if full:
            refused[key] = full
            continue
        got: list[dict] = []
        moved = advance(pv, by[bid], False, now, did, stuck, events, fixing, signin, parked, start=[sid], got=got) or moved
        r = got[0] if got else {}
        if r.get("state") == "started":
            why = refused.pop(key, None)
            since = _ready_since(by[bid], sid)
            if since is not None and now - since >= WAIT_NOTE_S:
                waits.append({"id": bid, "step": sid, "kind": "step-waited", "since": _iso(since), "seconds": int(now - since),
                              "why": why or "no slot was free for it, or no pass came sooner"})
            continue
        refused[key] = str(r.get("note") or r.get("refused") or r.get("state") or "it did not start")[:240]
        if r.get("state") == "slots" and not r.get("ahead"):
            full = refused[key]   # Build Studio says every slot is taken: nothing else is asked in this round
    return moved


# ── the numbers and the slot line the page shows ──────────────────────────────────────────────────────────────────────

def _all_builds(s: Any, recs: dict[str, dict]) -> list[dict[str, Any]]:
    """Every build this Build Studio can list (its own list when it has one, else the running and the queued ones),
    with the records this pass saw laid over them."""
    out: dict[str, dict] = {}
    for get in (lambda: s.all_builds(), lambda: (s.state() or {}).get("items"), lambda: s.queued()):
        try:
            got = get()
        except Exception:  # noqa: BLE001 — this Build Studio has no such list
            continue
        for b in got or []:
            if isinstance(b, dict) and b.get("id"):
                out.setdefault(b["id"], b)
        if out:
            break
    out.update(recs)
    return list(out.values())


def _plain(line: str, builds: list[dict[str, Any]], recs: dict[str, dict]) -> str:
    """sched's line with titles for build ids and step numbers for step ids."""
    names: dict[str, str] = {}
    for b in builds:
        if b.get("title") and b["title"] != b["id"]:
            names[b["id"]] = str(b["title"])
        for n, x in enumerate((recs.get(b["id"]) or {}).get("steps") or [], 1):
            names[x["id"]] = str(n)
    for k in sorted(names, key=len, reverse=True):
        line = re.sub(rf"(?<![\w./-]){re.escape(k)}(?![\w./-])", lambda _m, v=names[k]: v, line)
    return line


def _slot_line(pv: Any, s: Any, c: dict[str, Any], running: list[dict], plans: dict[str, dict], refused: dict[str, str],
               stuck: dict[str, dict], signin: dict[str, dict], now: float, waits: list[dict]) -> str | None:
    """One line: why a step slot is empty while something is queued (sched.why_empty, and what only the driver knows:
    a step that was picked and did not start, the queue's next build not taken). None when no slot is empty or nothing
    waits."""
    builds, by = _building(pv, running, plans)
    slots, cap = _slots(c, builds)
    if slots is None:
        return None
    empty = slots - sum(1 for b in builds for x in b["steps"] if x["state"] == sched.RUNNING)
    if empty <= 0:
        return None
    head = f"{empty} slot{'s' if empty != 1 else ''} empty: "
    try:
        queue = [q for q in s.queued() or [] if isinstance(q, dict)]
    except Exception:  # noqa: BLE001 — this Build Studio cannot list its queue
        queue = []
    splitting = [b for b in running if b.get("status") == "splitting"]
    work = any(x["state"] == sched.WAITING for b in builds for x in b["steps"])
    if not (work or queue or splitting):
        return None
    if c.get("paused"):
        return head + "the pipeline is paused" + (f" ({c['why']})" if c.get("why") else "")
    picks = sched.pick(builds, slots, cap)
    line = sched.why_empty(builds, slots, cap)
    if picks:   # ready, picked, and still not running: the piece did not start it
        bid, sid = picks[0]
        n = next((i for i, x in enumerate(by[bid].get("steps") or [], 1) if x["id"] == sid), sid)
        line = head + f"step {n} of {by[bid].get('title') or bid} is ready but did not start: {refused.get(f'{bid}:{sid}') or 'it starts on the next pass'}"
        since = _ready_since(by[bid], sid)
        if since is not None and now - since >= WAIT_NOTE_S:
            waits.append({"id": bid, "step": sid, "kind": "empty-slot", "since": _iso(since), "seconds": int(now - since), "why": line[:300]})
    elif line:
        line = _plain(line, builds, by)
    elif splitting:
        line = head + f"{splitting[0].get('title') or splitting[0]['id']} is being split into steps"
    elif queue:
        nxt = queue[0].get("title") or queue[0].get("id")
        if stuck:
            line = head + f"{next(iter(stuck.values()))['title']} is stuck and holds the line, so {nxt} is not taken yet"
        elif any(x.get("state") == "wait" for x in signin.values()):
            line = head + f"a build waits for a Claude account, so {nxt} is not taken yet"
        elif int(c.get("startable", c.get("room", 0)) or 0) <= 0:
            n = cap or 0
            line = head + (f"Brett's limit of {n} build{'s' if n != 1 else ''} is reached" if n else f"Build Studio does not hand out {nxt} yet")
        else:
            line = head + f"{nxt} is taken from the queue on the next pass"
    return line


def _numbers(pv: Any, s: Any, c: dict[str, Any], now: float, plans: dict[str, dict], seen: dict[str, dict], ended: set[str],
             events: list[dict], refused: dict[str, str], waits: list[dict], stuck: dict[str, dict], signin: dict[str, dict]) -> dict[str, Any]:
    """What the pass carries for the page: slotLine, speed (per build), builds, speedHistory, waits. Worked out from
    the builds' own times; a Build Studio that says `keeps_speed` is also told a build's numbers (when a step of it
    ended, when it landed, and once when its record has none)."""
    out: dict[str, Any] = {"slotLine": None, "speed": {}, "builds": [], "speedHistory": [], "waits": waits}
    try:
        running = s.running()
    except Exception:  # noqa: BLE001 — asked again on the next pass
        return out
    seen.update({b["id"]: b for b in running})
    sl = c.get("stepSlots") if isinstance(c.get("stepSlots"), dict) else {}
    total = int(sl.get("total") or 0) or sched.DEFAULT_SLOTS
    landed = {e["id"] for e in events if e.get("kind") == "landed"}
    recs: dict[str, dict] = {}
    for bid, b in seen.items():
        if bid in landed and b.get("status") != "landed":
            b = {**b, "status": "landed", "finishedAt": b.get("finishedAt") or _iso(now)}
        elif bid not in landed and bid not in {x["id"] for x in running}:
            continue   # it failed or was given up on in this pass
        recs[bid] = {**b, "speed": build_stats.speed(b, slots=total, now=now)}
    every = _all_builds(s, recs)
    bare = [b for b in every if not isinstance(b.get("speed"), dict)]   # there already, no numbers yet: as far as their history has it
    filled = build_stats.fill_in(bare, slots=total, now=now)
    out["speed"] = {bid: r["speed"] for bid, r in recs.items()}
    out["builds"] = [{"id": bid, "title": r.get("title") or bid, "status": r.get("status"), "speed": r["speed"]} for bid, r in recs.items()]
    out["speedHistory"] = build_stats.history(every, HISTORY, now=now)
    try:
        out["slotLine"] = _slot_line(pv, s, c, running, plans, refused, stuck, signin, now, waits)
    except Exception as e:  # noqa: BLE001 — the line is advice: a read that failed never fails the pass
        out["slotLine"] = None
        out["slotLineError"] = str(e)[:200]
    if getattr(s, "keeps_speed", False):
        tell = {bid: recs[bid] for bid in (*ended, *landed) if bid in recs}
        tell.update({b["id"]: b for b in filled if b["id"] not in tell and isinstance(seen.get(b["id"]), dict) and not isinstance(seen[b["id"]].get("speed"), dict)})
        for bid, r in tell.items():
            try:
                s.report({"id": bid, "speed": r["speed"], "waits": [w for w in waits if w["id"] == bid]}, "pipeline driver")
            except Exception:  # noqa: BLE001 — a build that is gone, or a refusal: the pass still carries the numbers
                pass
    return out


# ── the next step starts within seconds: the wake signal and the watcher ──────────────────────────────────────────────

LOCK = "/run/axf-pipeline-v1.lock"   # drive.py's one-pass lock (AXF_PIPELINE_LOCK): the watcher waits for it, like the cron line
LOCK_WAIT_S = 45
PASS_CAP_S = 900                     # drive.py's own cap on a pass
_ENDS: dict[str, Any] = {"path": "", "at": 0, "ends": 0}


def state_dir() -> Path:
    return Path(os.environ.get("AXF_PIPELINE_STATE") or "/var/tmp/axf-pipeline")


def wake_file() -> Path:
    return Path(os.environ.get("AXF_PIPELINE_WAKE") or state_dir() / "wake")


def wake(why: str = "") -> bool:
    """Wake the driver now: a pass follows within a second or two instead of at the next safety-net pass. For anything
    that ends outside a step's own session (a put-in, a pass that ran out of rounds). Never raises."""
    f = wake_file()
    try:
        f.parent.mkdir(parents=True, exist_ok=True)
        big = f.is_file() and f.stat().st_size > 8192
        with f.open("w" if big else "a") as fh:   # axf-data: not data (a signal file: its change is the message)
            fh.write(f"{time.time():.3f} {str(why)[:120]}\n")
        return True
    except OSError:
        return False


def _ends() -> int:
    """How many step sessions have ended, counted from the launcher's log (`session-end` lines); only what was added
    since the last look is read."""
    f = Path(os.environ.get("AXF_HEADLESS_DIR") or "/var/tmp/axf-headless") / "events.jsonl"
    try:
        size = f.stat().st_size
    except OSError:
        return _ENDS["ends"]
    if _ENDS["path"] != str(f) or size < _ENDS["at"]:   # another log, or it was cut: count from its start
        _ENDS.update(path=str(f), at=0, ends=_ENDS["ends"] + 1 if _ENDS["path"] == str(f) else 0)
    if size > _ENDS["at"]:
        try:
            with f.open("rb") as fh:
                fh.seek(_ENDS["at"])
                chunk = fh.read(size - _ENDS["at"])
        except OSError:
            return _ENDS["ends"]
        whole = chunk[:chunk.rfind(b"\n") + 1]   # a line still being written is read next time
        _ENDS["at"] += len(whole)
        _ENDS["ends"] += whole.count(b'"session-end"')
    return _ENDS["ends"]


def signals() -> tuple[Any, ...]:
    """What the watcher looks at: step sessions ended, and the wake file's stamp. A change in either = a pass now."""
    try:
        st = wake_file().stat()
        stamp: Any = (st.st_mtime_ns, st.st_size)
    except OSError:
        stamp = None
    return (_ends(), stamp)


def watch(run_pass: Callable[[str], Any], signals: Callable[[], Any] = signals, every: float = SAFETY_S, poll: float = POLL_S,
          clock: Callable[[], float] = time.time, sleep: Callable[[float], Any] = time.sleep, until: Callable[[], bool] | None = None) -> int:
    """Run a pass as soon as a signal changes (a step ended, `wake()`), and every `every` seconds whatever happens
    (the safety net). `run_pass(why)` answers "busy" (another pass held the lock: this wake is kept and tried again)
    or "off" (the pipeline is off: the watcher ends), anything else = done. Returns how many passes it ran."""
    seen = signals()
    last = clock()
    n = 0
    while not (until and until()):
        cur = signals()
        if cur != seen:
            why = "woken"
        elif clock() - last >= every:
            why = "safety net"
        else:
            sleep(poll)
            continue
        seen = cur
        r = run_pass(why)
        n += 1
        last = clock()
        if r == "busy":
            seen = None
            sleep(poll)
        elif r == "off":
            break
    return n


def _flock(path: Path | str) -> int | None:
    """An exclusive lock on a file, not waited for: its fd, or None when another process holds it (or it can't be made)."""
    import fcntl
    try:
        fd = os.open(str(path), os.O_CREAT | os.O_RDWR, 0o644)
    except OSError:
        return None
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        os.close(fd)
        return None
    return fd


def ensure_watcher() -> bool:
    """Start the watcher when none runs on this host (called by every live pass, so the cron pass keeps it alive).
    Not in a test (AXF_HEADLESS_DIR names a scratch launcher log) unless AXF_PIPELINE_WATCH=on; never with
    AXF_PIPELINE_WATCH=off or the file `watch.off` in the state folder. True when it started one."""
    import subprocess
    v = os.environ.get("AXF_PIPELINE_WATCH", "")
    if v == "off" or (v != "on" and os.environ.get("AXF_HEADLESS_DIR")):
        return False
    try:
        d = state_dir()
        d.mkdir(parents=True, exist_ok=True)
        if (d / "watch.off").exists():
            return False
        fd = _flock(d / "watch.lock")
        if fd is None:
            return False   # one runs already
        os.close(fd)
        subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "watch"], stdin=subprocess.DEVNULL, start_new_session=True)
        return True
    except OSError:
        return False


def _watch_main() -> int:
    """`python3 host/driver.py watch`: the one watcher of this host. It runs `drive.py pass` (the cron line's own
    command, in a process of its own, under the same one-pass lock) whenever a step session ends or `wake()` is called.
    It ends when the pipeline is off, when `watch.off` is there, or when this file changed (a new version: the next
    cron pass starts the new one)."""
    import subprocess
    d = state_dir()
    d.mkdir(parents=True, exist_ok=True)
    if _flock(d / "watch.lock") is None:   # held until this process ends
        return 0
    me = Path(__file__).resolve()
    drive = me.parent.parent / "drive.py"
    born = me.stat().st_mtime_ns
    lock = os.environ.get("AXF_PIPELINE_LOCK") or LOCK

    def until() -> bool:
        try:
            return (d / "watch.off").exists() or not drive.is_file() or me.stat().st_mtime_ns != born
        except OSError:
            return True

    def run_pass(why: str) -> str:
        end = time.time() + LOCK_WAIT_S
        while time.time() < end:   # a pass that is still going lets the lock go first (the cron line's `flock -w`)
            fd = _flock(lock)
            if fd is not None:
                os.close(fd)
                break
            if not os.path.exists(lock):
                break   # nowhere to lock on this box: drive.py runs without one too
            time.sleep(0.5)
        try:
            p = subprocess.run([sys.executable, str(drive), "pass"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=PASS_CAP_S)
            said = p.stdout or ""
        except subprocess.TimeoutExpired as e:
            said = (e.stdout if isinstance(e.stdout, str) else "") + f"\ndrive: the pass was cut off after {PASS_CAP_S} s\n"
        if "another pass is running" in said:
            return "busy"
        sys.stdout.write(said)
        sys.stdout.flush()
        if "switched off" in said or "driver is off here" in said or "is not there in the console" in said:
            return "off"
        return "ok"

    print(f"drive: the watcher is on ({why_watch()})", flush=True)
    n = watch(run_pass, until=until)
    print(f"drive: the watcher ended after {n} pass{'' if n == 1 else 'es'}", flush=True)
    return 0


def why_watch() -> str:
    return f"a pass follows a step's end or a wake within about {POLL_S:g} s; the cron pass every {SAFETY_S} s is the safety net"


if __name__ == "__main__":
    sys.exit(_watch_main() if sys.argv[1:2] == ["watch"] else 2)
