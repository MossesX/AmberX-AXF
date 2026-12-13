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

**Never skip a queued build.** Nothing here passes a build over: a build that can't move holds the line (the cap keeps
the queue waiting behind it) and is listed in `stuck` with why; drive.py tells Brett (one alert per stuck reason).
Stuck = a step failed (the build is blocked), a step has run longer than STEP_MAX_S, CI has been waiting longer than
CI_MAX_S, or a piece refused or failed (anything but a brake refusal). While paused only the reads run: ended step runs
are collected and CI is read; nothing starts, merges or lands.

**The Tester lane, apart.** After the live passes, one Tester pass (server/tester.py, `tester_pass`) moves Build
Studio's Tester runs: lane builds only, the lane's own slots, its own worktrees, branches and run names, never a PR or
a landing. The live pause, cap and stuck line don't hold it, and a Tester run can never hold the live line: its lines
go in `tester.did` (and `did`, marked "Tester"), its ends in `events` as `tester-passed` / `tester-failed`.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Callable

PASSES = 8
STEP_MAX_S = 3 * 3600
CI_MAX_S = 2 * 3600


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


def advance(pv: Any, b: dict[str, Any], paused: bool, now: float, did: list[str], stuck: dict[str, dict],
            events: list[dict] | None = None) -> bool:
    """Move one build one notch (or several). Returns True when something was reported or started."""
    bid, st, title = b["id"], b.get("status"), b.get("title") or b["id"]
    moved = False

    def call(name: str, fn: Callable[..., dict], *a: Any, **k: Any) -> dict[str, Any]:
        nonlocal moved
        r = fn(*a, **k) or {}
        state = r.get("state")
        if _bad(r):
            stuck[bid] = {"id": bid, "title": title, "why": f"{name}: {r.get('refused') or r.get('note') or state}"}
        elif state in ("started", "opened", "merged", "landed", "abandoned") or r.get("reported") or (name == "fix-pr" and state == "failed"):
            moved = True
            did.append(f"{title}: {name} {state or r.get('reported')}" + (f" ({r.get('step') or r.get('note') or ''})"[:160] if r.get("step") or r.get("note") else ""))
            if events is not None and ((name == "land" and state == "landed") or (name == "fix-pr" and state == "failed")):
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
            stuck[bid] = {"id": bid, "title": title, "why": f"split: {str(getattr(e, 'detail', '') or e)[:200]}"}
            return False

    if st == "building":
        r = pv.collect(bid)
        for f in r.get("finished") or []:
            moved = True
            did.append(f"{title}: step {f.get('step')} {f.get('status') or 'ended'} (exit {f.get('exit')})")
        plan = pv.next_steps(bid)
        if plan.get("state") == "blocked":
            failed = [x for x in b.get("steps") or [] if x["id"] in (plan.get("failed") or [])]
            why = "; ".join(f"step {x.get('title') or x['id']} failed: {x.get('result') or ''}"[:200] for x in failed) or plan.get("note")
            stuck[bid] = {"id": bid, "title": title, "why": why}
            return moved
        if plan.get("state") == "unsplit":
            stuck[bid] = {"id": bid, "title": title, "why": plan.get("note")}
            return moved
        for x in b.get("steps") or []:
            if x.get("status") == "running" and _age(x.get("updatedAt") or "", now) > STEP_MAX_S:
                stuck[bid] = {"id": bid, "title": title, "why": f"step {x.get('title') or x['id']} has run for over {STEP_MAX_S // 3600} h"}
        if paused:
            return moved
        if plan.get("state") == "run":
            for sid in plan.get("run") or []:
                call("run-step", pv.run_step, bid, sid)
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
            stuck[bid] = {"id": bid, "title": title, "why": f"CI has not answered for over {CI_MAX_S // 3600} h ({r.get('note')})"}
        return moved

    if st == "fix-pr":
        if paused:
            return False
        r = call("collect-fix", pv.collect_fix, bid)
        if r.get("state") == "none":
            call("fix-pr", pv.fix_pr, bid)
        return moved

    if st in ("built", "landing"):
        if not paused:
            call("land", pv.land, bid)
        return moved
    return False


def drive(pv: Any, now: float | None = None) -> dict[str, Any]:
    """One pass. Returns {at, did: [lines], stuck: [{id, title, why}], events: [{kind: landed | failed | tester-passed |
    tester-failed, id, title, note}], paused, note, tester: {did, note}} (stuck is the live line only)."""
    import time
    now = time.time() if now is None else now
    s = pv.studio()
    did: list[str] = []
    events: list[dict] = []
    stuck: dict[str, dict] = {}
    paused = False
    for _ in range(PASSES):
        c = s.control()
        paused = bool(c.get("paused"))
        moved = False
        for b in s.running():
            moved = advance(pv, b, paused, now, did, stuck, events) or moved
        if not paused and c.get("room", 0) > 0 and not stuck:
            r = pv.split_next()
            if r.get("took") and r.get("ok"):
                moved = True
                did.append(f"{r.get('title') or r['took']}: taken from the queue, {r.get('note')}")
            elif r.get("refused"):
                stuck[r.get("took") or "queue"] = {"id": r.get("took") or "", "title": r.get("title") or "the queue", "why": f"split: {r['refused']}"}
        if not moved:
            break
    try:
        t = pv.tester.tester_pass(s, now, STEP_MAX_S)
    except Exception as e:  # noqa: BLE001 — the Tester lane never breaks the live pass
        t = {"did": [], "events": [], "note": f"Tester pass failed: {str(e)[:200]}"}
    did += t["did"]
    events += t["events"]
    c = s.control()
    note = ("paused" + (f": {c['why']}" if c.get("why") else "")) if c.get("paused") else (
        f"{len(stuck)} stuck, holding the line" if stuck else (f"{c.get('active', 0)} of {c.get('cap')} running" if c.get("active") else "idle"))
    return {"at": datetime.fromtimestamp(now, timezone.utc).isoformat().replace("+00:00", "Z"), "did": did,
            "stuck": list(stuck.values()), "events": events, "paused": bool(c.get("paused")), "note": note,
            "tester": {"did": t["did"], "note": t["note"]}}
