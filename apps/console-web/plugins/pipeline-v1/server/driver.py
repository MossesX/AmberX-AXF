"""Pipeline v1's driver: one pass that moves every build as far as it can go now, by calling the pieces in order.

`drive(pv, s)` is one pass. `pv` is the pipeline's own module (split_next, next_steps, run_step, collect, open_pr,
check_ci, fix_pr, collect_fix, merge_fix, land), `s` is build-studio@1 (in process, or drive.py's REST client on the
host). It never writes Build Studio's store and never decides anything the pieces don't: every move is a piece's report.

Order, per build already in the pipeline (Build Studio's cap is 1, so normally one):

    splitting  -> report building with its groups (a split cut off half way)
    building   -> collect ended step runs; then the runner plan: run the current group's todo steps, or open the PR
                  when every step is done
    testing    -> a green fix PR is merged in (merge_fix), else the CI is read (check_ci: green -> built, red -> fix-pr)
    fix-pr     -> an ended fix run becomes its own PR (collect_fix), else the next fix run starts (fix_pr; past the
                  fix cap the build is reported failed)
    built      -> land: merge the PR into main (landing -> landed)
    landing    -> land carries on

then, when the brake has room (not paused, under the cap), the head of the queue is split (split_next) and the pass
goes round again (at most PASSES times) so a new build starts its first steps in the same pass.

**Jam fix: a crashed step never holds the line.** `collect` re-runs a step whose run crashed or failed (server/jam.py:
three tries, the second and third on Fable with the failure and the last log tail, then a Fable fix run, then one more
run); while that goes on the build is listed in `fixing` with what the driver is doing. Only when the last run fails
too is the step failed, and the driver then reports the **build failed** (`fail_blocked`), which frees the line: the
next queued build is taken in the same pass.

**Never skip a queued build, never silent.** Anything else that can't move holds the line (the cap keeps the queue
waiting behind it) and is listed in `stuck`: a step that has run longer than STEP_MAX_S, a run that has written nothing
for QUIET_MAX_S, a re-run that could not start, CI waiting longer than CI_MAX_S, or a piece that refused or failed
(anything but a brake refusal). Every `stuck` and `fixing` entry is {id, title, why, reason, doing, since?}: `reason`
is a short stable word for the cause (one alert per build and reason), `doing` says what the driver is already doing
about it, `since` (epoch seconds) is when it began when the driver knows. drive.py tells Brett (STUCK_ALERT_S there).
**A dead login is not a crash.** A run that ended on a sign-in failure uses no try (`collect`, `collect_fix`): it runs
again on the next account the routing allows for the same model, or the build waits for one. Either way the build is
listed in `signin` as {id, title, account, state: wait | moved | probe, why, doing}: `wait` holds the line (nothing
behind it is taken, nothing is failed), `moved` runs on another account, `probe` is the first minutes of a run that
tries the account again. drive.py tells Brett once per account which one needs a sign-in.

While paused only the reads run: ended step runs are collected and CI is read; nothing starts, merges or lands.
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


BACK = "it runs again by itself when the account is back; nothing is failed and no try is used"


def advance(pv: Any, b: dict[str, Any], paused: bool, now: float, did: list[str], stuck: dict[str, dict],
            events: list[dict] | None = None, fixing: dict[str, dict] | None = None, signin: dict[str, dict] | None = None) -> bool:
    """Move one build one notch (or several). Returns True when something was reported or started."""
    bid, st, title = b["id"], b.get("status"), b.get("title") or b["id"]
    moved = False
    fixing = {} if fixing is None else fixing
    signin = {} if signin is None else signin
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
            signin[f"{bid}:{a}"] = {"id": bid, "title": title, "account": a, "state": state, "why": f"{what}: {x.get('why') or x.get('note') or ''}"[:300], "doing": doing}
        return True

    def call(name: str, fn: Callable[..., dict], *a: Any, **k: Any) -> dict[str, Any]:
        nonlocal moved
        r = fn(*a, **k) or {}
        state = r.get("state")
        if _bad(r):
            hold(name, f"{name}: {r.get('refused') or r.get('note') or state}", "it tries again every pass; " + WAITS)
        elif state in ("started", "opened", "merged", "landed", "abandoned") or r.get("reported") or (name in ("fix-pr", "fail", "run-step") and state == "failed"):
            moved = True
            did.append(f"{title}: {name} {state or r.get('reported')}" + (f" ({r.get('step') or r.get('note') or ''})"[:160] if r.get("step") or r.get("note") else ""))
            if events is not None and ((name == "land" and state == "landed") or (name in ("fix-pr", "fail") and state == "failed")):
                events.append({"kind": state, "id": bid, "title": title, "note": str(r.get("note") or "")[:300]})
        return r

    if st == "splitting":
        if paused:
            return False
        groups = pv.studio().parallel_groups(bid)
        try:
            pv.studio().report({"id": bid, "status": "building", "note": pv.groups_note(groups, b.get("steps") or [])}, "pipeline-v1 driver")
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
        waits = set()  # steps that wait for an account: not long-running, not quiet, not stuck
        for f in r.get("retried") or []:  # the jam fix: the step is being re-run or fixed, nothing is stuck
            moved = True
            did.append(f"{title}: step {f.get('step')} {f.get('note')}"[:300])
            if account(f, f"step {names.get(f.get('step'), f.get('step'))}"):
                continue
            fixing[bid] = {"id": bid, "title": title, "reason": f"step-{f.get('step')}", "why": f"step {names.get(f.get('step'), f.get('step'))}: {f.get('why') or 'the fix run ended'}"[:300],
                           "doing": _doing(f.get("try"))}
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
            if not w.get("held") and (w.get("quietS") or 0) > QUIET_MAX_S:
                hold(f"quiet-{w.get('step')}", f"step {step}: its run ({w.get('name')}) has written nothing for {int(w['quietS']) // 60} min",
                     "nothing yet: the run may be waiting for a Claude account or may have died without a word; look at it in the Terminal, or give up on the build",
                     now - float(w["quietS"]))
        plan = pv.next_steps(bid)
        if plan.get("state") == "blocked":
            # a step is only failed after every try, the fix run and the re-run: the build fails, the line is free
            if paused:
                hold("blocked", plan.get("note"), "nothing while the pipeline is paused; once resumed the build is reported failed and the next one starts")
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


def drive(pv: Any, now: float | None = None) -> dict[str, Any]:
    """One pass. Returns {at, did: [lines], stuck: [{id, title, why, reason, doing, since?}], fixing: [the same, for
    builds the jam fix is working on], signin: [{id, title, account, state, why, doing}: accounts that need a sign-in],
    events: [{kind: landed | failed, id, title, note}], paused, note}."""
    import time
    now = time.time() if now is None else now
    s = pv.studio()
    did: list[str] = []
    events: list[dict] = []
    stuck: dict[str, dict] = {}
    fixing: dict[str, dict] = {}
    signin: dict[str, dict] = {}
    paused = False
    for _ in range(PASSES):
        c = s.control()
        paused = bool(c.get("paused"))
        moved = False
        running = s.running()
        for gone in [k for k in (*stuck, *fixing) if k not in {b["id"] for b in running}]:  # it failed or landed in this pass
            stuck.pop(gone, None), fixing.pop(gone, None)
        signin.clear()  # each round says afresh who needs a sign-in
        for b in running:
            stuck.pop(b["id"], None), fixing.pop(b["id"], None)  # each round says afresh what holds this build
            moved = advance(pv, b, paused, now, did, stuck, events, fixing, signin) or moved
        waiting = sorted({x["account"] for x in signin.values() if x["state"] == "wait"})
        if not paused and c.get("room", 0) > 0 and not stuck and not waiting:
            r = pv.split_next()
            if r.get("took") and r.get("ok"):
                moved = True
                did.append(f"{r.get('title') or r['took']}: taken from the queue, {r.get('note')}")
            elif r.get("refused"):
                stuck[r.get("took") or "queue"] = {"id": r.get("took") or "", "title": r.get("title") or "the queue", "why": f"split: {r['refused']}",
                                                   "reason": "split", "doing": "it tries again every pass; " + WAITS}
        if not moved:
            break
    c = s.control()
    note = ("paused" + (f": {c['why']}" if c.get("why") else "")) if c.get("paused") else (
        f"{len(stuck)} stuck, holding the line" if stuck else f"waiting for an account ({', '.join(f'{a} needs a sign-in' for a in waiting)})" if waiting else (f"{len(fixing)} fixing itself" if fixing else (f"{c.get('active', 0)} of {c.get('cap')} running" if c.get("active") else "idle")))
    return {"at": datetime.fromtimestamp(now, timezone.utc).isoformat().replace("+00:00", "Z"), "did": did,
            "stuck": list(stuck.values()), "fixing": list(fixing.values()), "signin": list(signin.values()), "events": events, "paused": bool(c.get("paused")), "note": note}
