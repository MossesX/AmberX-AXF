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
                  open the PR when every step is done. A step that failed once has left for a sub build by then
                  (below) and the rest goes on; a failed step that could not leave (everything left needs it, it was
                  the only one, or the build is a sub build) starts nothing new, and the build is reported failed
                  once its running steps have ended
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

**One failed try moves the step to a sub build, and the rest lands** (host/subbuild.py, Dec 31 2026). `collect`
answers `moved`: the steps that left the build after one failed try (the step and every step that needs it), each
entry with what goes on. The pass says so in `did`, and Brett is told once per move: the event `moved` carries the
sub build's id (`sub`) and the text for him (what goes on, what moved, why it failed); drive.py keeps one alert per sub
build, so a move told again after a restart is never said twice. The build is not stuck and not failed: its runner
plan reads the steps that left as no longer its own, so the rest starts, goes through CI and lands without waiting
for the sub build, which waits for Brett's word in Build Studio (the driver never queues it). A step that failed
without a run of its own being read (a launch that failed three times, a step stopped by hand) leaves the same way
(`move_failed`, asked before the build is ever reported failed). Before the PR is opened the tests run on what is
left (`open_pr`'s second look): a finished step that turns out to need the failed one moves too, and a build with
nothing left to land is reported failed. A move that git could not finish is held under reason `move` and finished
on the next pass (never left half).

**A ready step never waits behind something slow** (Jan 1 2027). In every round the building builds move first
(collect, then start what is ready), before builds that wait on GitHub or a merge. A split of a new build can take
many minutes (the splitter's model call): it runs on a thread of its own (`_split`) while the pass looks every
SPLIT_LOOK_S whether a run of the pipeline ended (launcher.ends_since), and when one did the builds that were building
move at once, in the same pass. A step that starts says in its `did` line how long it was ready before it started
(since the last step of its wait list ended: that run's own end line when it was collected now).

**Never skip a queued build, never silent.** Anything else that can't move holds the line (the cap keeps the queue
waiting behind it) and is listed in `stuck`: a step that has run longer than STEP_MAX_S, a run still reported quiet for
over QUIET_MAX_S (a fallback: `collect` stops a run that shows no sign of work for jam.HANG_S, host/hang.py, and re-runs it like a crash,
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
"""
from __future__ import annotations

import contextvars
import threading
import time
from datetime import datetime, timezone
from typing import Any, Callable

PASSES = 8
SPLIT_LOOK_S = 2.0   # while a split runs, the pass looks this often whether a run of the pipeline ended (a stat of the launcher's events file)
STEP_MAX_S = 3 * 3600
CI_MAX_S = 2 * 3600
QUIET_MAX_S = 15 * 60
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
            parked: dict[str, dict] | None = None) -> bool:
    """Move one build one notch (or several). Returns True when something was reported or started."""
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
            if events is not None and ((name == "land" and state == "landed") or (name in ("fix-pr", "fail") and state == "failed")
                                       or (name == "open-pr" and state == "failed" and r.get("reported") == "failed")):
                events.append({"kind": state, "id": bid, "title": title, "note": str(r.get("note") or "")[:300]})
        return r

    def left(entries: Any) -> bool:
        """Steps that left the build for a sub build (collect's, move_failed's and open_pr's `moved`): a line each,
        and Brett is told once per move (the event carries the sub build's id: one alert per sub build). A move that
        could not be finished yet, or that Build Studio refused, is held: it is finished, or told again, next pass."""
        nonlocal moved
        any_held = False
        for m in entries or []:
            if m.get("held"):
                hold("move", m["held"], "the move is finished (or undone) on the next pass, never left half; the rest of the build goes on after it")
                any_held = True
                continue
            moved = True
            n = len(m.get("steps") or [])
            did.append(f"{title}: step {names.get(m.get('failedStep'), m.get('failedStep'))} failed once and moved to the sub build {m.get('sub')}"
                       f"{f' with {n - 1} more' if n > 1 else ''}; {len(m.get('left') or [])} step{'' if len(m.get('left') or []) == 1 else 's'} go on"[:300])
            if m.get("refused"):
                hold("move", f"Build Studio did not take the move to the sub build {m.get('sub')}: {m['refused']}",
                     "it is told again every pass; the steps that left are not started or waited for meanwhile")
            if events is not None and m.get("tell"):
                events.append({"kind": "moved", "id": bid, "title": title, "sub": str(m.get("sub") or ""), "note": str(m["tell"])[:1400]})
        return any_held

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
            did.append(f"{title}: step {f.get('step')} {f.get('status') or 'ended'} (exit {f.get('exit')})")
        for f in r.get("requeued") or []:  # a restart cut the launch off: the step starts again
            moved = True
            did.append(f"{title}: step {f.get('step')} {f.get('note')}"[:300])
        left(r.get("moved"))   # one failed try: the step and what needs it left for a sub build, the rest goes on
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
                hold(f"quiet-{w.get('step')}", f"step {step}: its run ({w.get('name')}) has shown no sign of work for {int(w['quietS']) // 60} min",
                     "nothing yet: the run may be waiting for a Claude account or may have died without a word; look at it in the Terminal, or give up on the build",
                     now - float(w["quietS"]))
        plan = pv.next_steps(bid)
        if plan.get("state") == "blocked":
            # a failed step leaves for a sub build at once when something is left to land, and the build goes on. One
            # that cannot leave is only failed after every try, the fix run and the re-run: the build fails, the line is free
            if paused:
                hold("blocked", plan.get("note"), "nothing while the pipeline is paused; once resumed the failed step moves to a sub build and the rest goes on, "
                                                  "or, when nothing would be left to land, the build is reported failed and the next one starts")
                return moved
            mv = (pv.move_failed(bid) or {}) if hasattr(pv, "move_failed") else {}
            if left(mv.get("moved")) or mv.get("state") == "held":
                if mv.get("state") == "held" and bid not in stuck:
                    hold("move", mv.get("note"), "the move is finished (or undone) on the next pass, never left half")
                return moved
            if mv.get("state") == "moved":
                return True   # the rest goes on in the next round of this pass
            if plan.get("noRounds") and plan.get("running"):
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
        if plan.get("state") == "run":
            ended = _ended_at(pv, r.get("finished") or [])
            for sid in plan.get("run") or []:
                got = call("run-step", pv.run_step, bid, sid)
                account(got, f"step {names.get(sid, sid)}")
                if got.get("state") == "started" and did:   # the step's log line says how long it was ready before it started
                    waited = _ready_for(b, sid, ended, time.time())
                    if waited is not None:
                        did[-1] = f"{did[-1]}; ready {_took(waited)} before it started"
        elif plan.get("state") == "all-done":
            left(call("open-pr", pv.open_pr, bid).get("moved"))   # the tests ran on what is left: a finished step that needs the failed one moved too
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
    need a sign-in], events: [{kind: landed | failed | moved | splitter-fallback | more-slots, id, title, note; a
    `moved` one also `sub`, the sub build's id}], idle: [{id,
    title, free, total, steps, round, running, why}: step slots free while a step that could start waits], paused, note}."""
    # the hang check's own timer (pv.hang_timer, host/hang.py): while this pass is busy with something slow (a split,
    # a merge, GitHub) every run it left going is still looked at, and a dead one stopped, at least every two minutes
    timer = getattr(pv, "hang_timer", None)
    end = timer() if timer is not None else None
    try:
        use = getattr(pv, "use_lane", None)
        if use is None:
            if lane != "live":
                raise ValueError("this pipeline has no lanes")
            return _drive(pv, now, lane)
        with use(lane):
            return _drive(pv, now, lane)
    finally:
        if end is not None:
            end()


def _emergency_head(s: Any) -> bool:
    """Whether the build the brake hands out next is an emergency send (it never waits behind a stuck build)."""
    nxt = s.next(1)
    return bool(nxt and nxt[0].get("emergency"))


def _drive(pv: Any, now: float | None, lane: str) -> dict[str, Any]:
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
    thr = _throttle(pv, did)
    _kills(pv, did)   # steps Build Studio asks to stop (the time cap's Stop, the loop check): stopped first
    look = getattr(getattr(pv, "launcher", None), "ends_since", None)
    for _ in range(PASSES):
        mark = _mark(look)   # where the launcher's events file ends now: a run that ends from here on is seen during a split
        c = s.control()
        paused = bool(c.get("paused"))
        moved = False
        # building builds first: starting a step that is ready is quick, and never waits behind a slow merge or GitHub
        running = sorted(s.running(), key=lambda b: b.get("status") != "building")
        for gone in [k for k in (*stuck, *fixing) if k not in {b["id"] for b in running}]:  # it failed or landed in this pass
            stuck.pop(gone, None), fixing.pop(gone, None)
        signin.clear()  # each round says afresh who needs a sign-in
        parked.clear()
        for b in running:
            stuck.pop(b["id"], None), fixing.pop(b["id"], None)  # each round says afresh what holds this build
            moved = advance(pv, b, paused, now, did, stuck, events, fixing, signin, parked) or moved
        waiting = sorted({x["account"] for x in signin.values() if x["state"] == "wait"})
        limited = {x["account"] for x in signin.values() if x.get("kind") == "usage"}
        # every slot full (or the line held by a stuck build): an emergency send at the head still starts at once, in
        # the emergency lane (Build Studio's model.take; `startable` counts it)
        if not paused and c.get("startable", c.get("room", 0)) > 0 and not waiting and (not stuck or _emergency_head(s)):
            building = {b["id"] for b in running if b.get("status") == "building"}

            def quick(ended: list[str]) -> None:
                """A run ended while the split runs: the building builds move at once (collect, then start what is ready)."""
                for b in s.running():
                    if b["id"] in building:
                        stuck.pop(b["id"], None), fixing.pop(b["id"], None)
                        advance(pv, b, bool(s.control().get("paused")), time.time(), did, stuck, events, fixing, signin, parked)

            r = _split(pv, look, mark, quick if building else None)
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
        if not moved:
            break
    idle = [] if paused else _idle(pv, s, {*stuck, *(x["id"] for x in signin.values())})
    c = s.control()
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
            **({"throttle": thr} if thr else {}),
            **({"stepSlots": {k: sl.get(k) for k in ("total", "used", "free")}} if sl else {})}


def _mark(look: Callable[[int], tuple[int, list[str]]] | None) -> int:
    if look is None:
        return -1
    try:
        return look(-1)[0]
    except Exception:  # noqa: BLE001 — no look during the split: the next round collects, as before
        return -1


def _split(pv: Any, look: Callable[[int], tuple[int, list[str]]] | None, mark: int, quick: Callable[[list[str]], None] | None) -> dict[str, Any]:
    """split_next, without holding back a step that is ready. A split can take many minutes (the splitter's model
    call); when a run of the pipeline ends meanwhile (launcher.ends_since, looked at every SPLIT_LOOK_S from where the
    round began), `quick` moves the builds that were building at once: the step is checked off and every step that
    waited for it starts, in this same pass. The split runs on a thread of its own in the lane it was asked in; the
    pass waits for it before it goes on. With no look (a pipeline without the launcher's) it is a plain call."""
    if look is None or quick is None or mark < 0:
        return pv.split_next()
    box: dict[str, Any] = {}
    ctx = contextvars.copy_context()   # the lane (use_lane) goes with it

    def work() -> None:
        try:
            box["r"] = ctx.run(pv.split_next)
        except BaseException as e:  # noqa: BLE001 — raised again in the pass
            box["e"] = e

    t = threading.Thread(target=work, name="axf-pipeline-split", daemon=True)
    t.start()
    try:
        while True:
            t.join(SPLIT_LOOK_S)
            try:
                mark, ended = look(mark)
            except Exception:  # noqa: BLE001 — looked at again in a moment
                ended = []
            if ended:
                quick(ended)
            if not t.is_alive():
                break
    finally:
        t.join()
    if "e" in box:
        raise box["e"]
    return box.get("r") or {}


def _ended_at(pv: Any, finished: list[dict[str, Any]]) -> dict[str, float]:
    """When the runs of the steps collected now really ended (their session-end line): step id -> epoch seconds."""
    end = getattr(getattr(pv, "launcher", None), "run_end", None)
    out: dict[str, float] = {}
    for f in finished:
        if f.get("status") == "done" and f.get("name") and end is not None:
            try:
                e = end(f["name"], 0)
                if e:
                    out[str(f.get("step"))] = datetime.fromisoformat(str(e.get("at")).replace("Z", "+00:00")).timestamp()
            except (ValueError, OSError, TypeError):
                continue
    return out


def _ready_for(b: dict[str, Any], sid: str, ended: dict[str, float], now: float) -> float | None:
    """How long a step was ready before it started: since the last step of its wait list ended (the run's own end
    when it was collected in this round, else when Build Studio took it as done), or, with no wait list, since the
    build went building. None when it cannot be told."""
    steps = {x["id"]: x for x in b.get("steps") or []}
    st = steps.get(sid) or {}
    times = []
    for a in st.get("after") or []:
        if a in ended:
            times.append(ended[a])
        elif a in steps:
            t = steps[a].get("updatedAt") or ""
            if t:
                times.append(now - _age(t, now))
    if not times and not st.get("after"):
        t = b.get("statusAt") or ""
        if t:
            times.append(now - _age(t, now))
    return max(0.0, now - max(times)) if times else None


def _took(secs: float) -> str:
    secs = int(round(secs))
    if secs < 60:
        return f"{secs} s"
    m, sec = divmod(secs, 60)
    return f"{m} min" + (f" {sec} s" if sec else "") if m < 60 else f"{m // 60} h {m % 60} min"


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
