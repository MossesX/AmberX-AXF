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

**Where a step runs: the switch (Jan 2 2027).** A step goes where Build Studio's switch says, RunPod slots or VPS
slots, and the driver never decides it: before a step is started it asks (`launcher.place`), and a step that has to
wait (RunPod slots on with no most-per-day limit, the limit reached, no key, no credit, RunPod not answering, every
slot taken, no keys for a pod) is **not started and not failed**: it stays to do with the reason as its result (the
slot's row says why), is listed in the pass's `waits` ({id, title, step, why, code}) and is asked again on the next
pass; no try is used and the build is not stuck. Build Studio not answering the question at all holds the build
(`stuck`, reason `switch-<step>`): the step never goes to the VPS by itself unless "Use the VPS when RunPod is down"
is on. Each round starts with `launcher.settle`: the steps on build pods are followed (their log lines, and when one
is over its branch is brought back from GitHub so `collect` reads it like a run that ended here), a step whose pod
died goes back in line (to do, never a try, never done), Build Studio is told the end of every step the host ran,
and a run nobody waits for any more is ended where it runs. A recall, a person's Stop, the time cap and the loop
check end a step on a pod the same way they end one here (`launcher.stop_runs_of`); pause starts nothing new on
either side and ends nothing; flipping the switch never stops a running step. How many steps run at once is Build
Studio's number (the slot limit worked out from the power, with no top of 12 on RunPod): the driver only reads it.

**Lanes.** `drive(pv, lane=...)` is one pass over one lane (live, the default, or test), every piece working through
`pv.use_lane(lane)`: that lane's queue, running builds and brake only. drive.py runs the live pass, then the test
lane's. A test build is over at built (Build Studio stops listing it as running, so it frees the test lane's slot by
itself and is never landed), unless it was sent with land: true: then it is landed like a live one; the live line never
waits on the test lane, and the other way round.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Callable

PASSES = 8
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
            parked: dict[str, dict] | None = None, sw_waits: dict[str, dict] | None = None) -> bool:
    """Move one build one notch (or several). Returns True when something was reported or started."""
    bid, st, title = b["id"], b.get("status"), b.get("title") or b["id"]
    moved = False
    fixing = {} if fixing is None else fixing
    signin = {} if signin is None else signin
    parked = {} if parked is None else parked
    sw_waits = {} if sw_waits is None else sw_waits   # steps that wait for where the switch sends them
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
        for gone in _stop_runs(pv, bid):   # its steps on build pods are ended there, its steps here are told over
            did.append(f"{title}: ended {gone}"[:300])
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
        if plan.get("state") == "run":
            for sid in plan.get("run") or []:
                if f"{bid}/{sid}" in sw_waits:   # it waited on this pass already: the reason is said on the step, and it is not tried twice
                    w = sw_waits[f"{bid}/{sid}"]
                    _wait_entry(pv, b, sid, w["why"], w["code"], sw_waits)
                    continue
                if _waits(pv, b, sid, sw_waits, hold):   # it waits where the switch says: not started, not failed
                    continue
                account(call("run-step", pv.run_step, bid, sid), f"step {names.get(sid, sid)}")
                _waited(pv, b, sid, sw_waits)   # placed a moment ago and refused after all: it waits, it was not started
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


WAIT_DOING = "nothing is started and nothing fails: the step is asked again on every pass and starts by itself once there is room"


def _switch(pv: Any) -> Any:
    """The launcher's switch pieces, when this pipeline has them and its Build Studio can be asked (else None)."""
    la = getattr(pv, "launcher", None)
    return la if la is not None and hasattr(la, "settle") and la.has_switch() else None


def _wait_entry(pv: Any, b: dict[str, Any], sid: str, why: str, code: str, waits: dict[str, dict]) -> None:
    """List a step that waits for where the switch sends it, and say why on the step (its result: what the slot's row
    shows). The step stays to do; no try is used."""
    bid = b["id"]
    st = next((x for x in b.get("steps") or [] if x.get("id") == sid), {})
    note = f"waiting, not failed: {why}"[:500]
    waits[f"{bid}/{sid}"] = {"id": bid, "title": b.get("title") or bid, "step": sid, "stepTitle": st.get("title") or sid, "why": str(why)[:300], "code": code, "doing": WAIT_DOING}
    if (st.get("status") or "todo") == "todo" and (st.get("result") or "") != note:
        try:
            pv.studio().report({"id": bid, "steps": [{"id": sid, "status": "todo", "result": note}]}, "pipeline driver")
        except Exception:  # noqa: BLE001 — said again on the next pass
            pass


def _waits(pv: Any, b: dict[str, Any], sid: str, waits: dict[str, dict], hold: Callable[..., None]) -> bool:
    """Whether a step that is due has to wait where the switch would send it (launcher.place, nothing started). True =
    it is not started on this pass. Build Studio not answering the question holds the build (it is trouble, and
    Brett is told); every other reason is a wait."""
    la = _switch(pv)
    if la is None:
        return False
    p = la.place(b["id"], sid)
    if not p or not p.get("waits") or not p.get("firm"):   # not firm = what was last seen of RunPod: the step is sent, and the try says
        return False
    if p.get("code") == la.CANNOT:
        name = next((x.get("title") for x in b.get("steps") or [] if x.get("id") == sid), sid)
        hold(f"switch-{sid}", f"step {name}: {p.get('why')}", "it asks again on every pass and starts the step once Build Studio answers; nothing goes to the VPS by itself")
    _wait_entry(pv, b, sid, str(p.get("why") or "it waits for a slot"), str(p.get("code") or ""), waits)
    return True


def _waited(pv: Any, b: dict[str, Any], sid: str, waits: dict[str, dict]) -> None:
    """A step the launcher could not place after all (launcher.WAITED): listed as waiting, and not tried again on
    this pass (its report of running is taken back by `collect` on the next round: it was never started)."""
    la = _switch(pv)
    w = la.WAITED.pop(f"{b['id']}/{sid}", None) if la is not None else None
    if w:
        _wait_entry(pv, b, sid, str(w.get("why") or ""), str(w.get("code") or ""), waits)


def _stop_runs(pv: Any, bid: str, steps: list[str] | None = None) -> list[str]:
    """End where they run the runs of a build (or of some of its steps) that were sent through the switch."""
    la = _switch(pv)
    if la is None:
        return []
    try:
        return list(la.stop_runs_of(bid, steps))
    except Exception:  # noqa: BLE001 — `settle` ends a run nobody waits for on the next pass
        return []


def _settle(pv: Any, did: list[str]) -> dict[str, Any]:
    """Follow the runs that were sent through the switch (launcher.settle): pod steps that ended are brought back,
    dead pods' steps go back in line, Build Studio is told the end of the host's own runs. A line in `did` for each."""
    la = _switch(pv)
    if la is None or not la.kept_runs():
        return {}
    raw = pv.raw_studio()
    running = [b for lane in getattr(pv, "LANES", ("live",)) for b in raw.running(lane=lane)]
    try:
        r = la.settle(running) or {}
    except Exception as e:  # noqa: BLE001 — followed again on the next pass
        did.append(f"the steps on build pods were not followed ({str(e)[:160]})")
        return {}
    did.extend(str(x)[:300] for x in r.get("did") or [])
    return r


def drive(pv: Any, now: float | None = None, lane: str = "live") -> dict[str, Any]:
    """One pass over one lane. Returns {at, lane, did: [lines], stuck: [{id, title, why, reason, doing, since?}], fixing:
    [the same, for builds the jam fix is working on], signin: [{id, title, account, state, why, doing}: accounts that
    need a sign-in], events: [{kind: landed | failed | splitter-fallback | more-slots, id, title, note}], idle: [{id,
    title, free, total, steps, round, running, why}: step slots free while a step that could start waits], waits: [{id,
    title, step, stepTitle, why, code, doing}: steps that wait for where the switch sends them (RunPod or the VPS):
    not started, not failed], paused, note}."""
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
    waits: dict[str, dict] = {}
    paused = False
    thr = _throttle(pv, did)
    for k in _kills(pv, did):   # steps Build Studio asks to stop (the time cap's Stop, the loop check): stopped first
        for gone in _stop_runs(pv, str(k.get("id")), [str(k.get("step"))]):   # on a build pod too, or told over here
            did.append(f"{k.get('id')}: ended {gone}"[:300])
    if _switch(pv) is not None:
        _switch(pv).WAITED.clear()
    for _ in range(PASSES):
        _settle(pv, did)   # the steps on build pods, and the ends Build Studio waits for: before anything is collected
        c = s.control()
        paused = bool(c.get("paused"))
        moved = False
        running = s.running()
        for gone in [k for k in (*stuck, *fixing) if k not in {b["id"] for b in running}]:  # it failed or landed in this pass
            stuck.pop(gone, None), fixing.pop(gone, None)
        signin.clear()  # each round says afresh who needs a sign-in
        parked.clear()
        for b in running:
            stuck.pop(b["id"], None), fixing.pop(b["id"], None)  # each round says afresh what holds this build
            moved = advance(pv, b, paused, now, did, stuck, events, fixing, signin, parked, waits) or moved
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
        if not moved:
            break
    idle = [] if paused else _idle(pv, s, {*stuck, *(x["id"] for x in signin.values())})
    c = s.control()
    note = ("paused" + (f": {c['why']}" if c.get("why") else "")) if c.get("paused") else (
        f"{len(stuck)} stuck, holding the line" if stuck else f"waiting for an account ({', '.join(f'{a} is out on its usage limit' if a in limited else f'{a} needs a sign-in' for a in waiting)})" if waiting else (f"{len(fixing)} fixing itself" if fixing else (f"{c.get('active', 0)} of {c.get('cap')} running" if c.get("active") else "idle")))
    if parked:
        note += f"; {len(parked)} waiting for Brett in the sandbox"
    live_waits = [w for w in waits.values() if w["id"] not in stuck]
    if live_waits:   # a wait for RunPod (or for a slot there) is said, and is not a failure
        note += f"; {len(live_waits)} step{'' if len(live_waits) == 1 else 's'} wait{'s' if len(live_waits) == 1 else ''}, not failed: {live_waits[0]['why'][:200]}"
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
            "stuck": list(stuck.values()), "fixing": list(fixing.values()), "signin": list(signin.values()), "parked": list(parked.values()), "waits": list(waits.values()), "events": events, "idle": idle, "paused": bool(c.get("paused")), "note": note,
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
