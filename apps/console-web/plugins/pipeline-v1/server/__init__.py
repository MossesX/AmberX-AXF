"""Pipeline v1 (server part): the real pipeline adapter for Build Studio (build-pipeline@1), built one piece at a time.

Contract: Build Studio's PIPELINE.md. This plugin provides `build-pipeline@1` (status / accept / recall) and, so far,
only the **splitter**: `split_next()` takes the head of the queue from `build-studio@1.next(1)` (Build Studio's brake
decides: nothing while paused, nothing past the cap), asks `build-studio@1.parallel_groups(id)` for the groups (steps
that share a file never share a group, order kept, a step with no files runs alone) and reports
`queued -> splitting -> building` with the groups in the note. `next_steps()` is the runner's plan (server/runner.py):
for a building build (read through `build-studio@1.running()`), which steps run now; it answers and starts nothing.
`launch_plan()` (server/launcher.py) says exactly what launching a step would run (worktree per build off main, the
step's brief, deploy/claude-headless.sh on Opus or Fable only) and starts nothing; `finish_step()` reports a step
done | failed with the files from its worktree's diff, failing a step that touched files outside its list.
`run_step()` launches one step the runner plan says runs now (exactly the launch plan, refused while the brake is on),
reports it running, and `collect()` reports every running step whose headless run has ended (finish_step), and re-runs the ones that crashed or
failed instead of reporting them failed (server/jam.py, the jam fix: three tries, a Fable fix run, one more run);
`fail_blocked()` reports a build failed once a step of it is failed for good, which frees the line.
A dead login is not a crash: a run that ended on a sign-in failure uses no try; it runs again on the next account the
routing allows for the same model, or the build waits (its note says which account needs a sign-in) and runs again by
itself when the account is back (`_login_dead`, server/jam.py); nothing behind it is failed.

What it never does: write Build Studio's store (it only reports, through `build-studio@1.report`), read the rules table
(every build arrives with its rules and step briefs), name Build Studio's folder, or start anything by itself. There is
no runner, timer, cron or watchdog: a split happens only when someone calls `POST split-next` (or `split_next()`), and
the plugin is off until Brett turns it on; a step launches only from `POST run-step` and a finished one is reported only
from `POST collect`. `open_pr()` (server/prci.py) opens one PR when every step is done (commit, push, gh pr create,
CI dispatched once) and reports building -> testing; `check_ci()` reads that PR's CI and reports testing -> built
(green) or fix-pr (red, naming the failing jobs). `fix_pr()` (server/fixer.py) launches one fix run for a build in
fix-pr on its own branch (attempt n of Build Studio's fixCap; past it the build is reported failed); `collect_fix()`
opens that attempt's own PR stacked on the build's branch and reports it (or the attempt abandoned), and while a fix PR
is open `check_ci()` reads the fix branch's CI; `merge_fix()` merges a green fix PR into the build's branch (gh pr merge
--merge, the build's worktree fast-forwarded, CI dispatched once) and reports it merged, so check_ci reads the build
branch again. `land()` merges a built build's PR into main (built -> landing -> landed, gh pr merge --merge
--match-head-commit, never admin) and removes its worktrees and branches; `give_up()` reports a stuck build failed
when Brett says so (it frees the line; he re-plans it).

The pieces still only run when called. The **driver** (server/driver.py, run on the VPS host by drive.py from a cron
line that deploy/host.sh installs) calls them in order every two minutes, so a queued build moves on its own; it posts
what each pass did to `POST driver` (kept in memory here) and Build Studio's pipeline status shows it (what is
stuck, what is fixing itself). The hands (git,
gh, headless runs) need the host: in the console container they answer refused with why (launcher.host_ready).
"""
from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

import plugin_services
from fastapi import APIRouter, HTTPException, Request

import time

from . import fixer, jam, launcher, prci
from .runner import plan_steps

router = APIRouter()
FOLDER = "pipeline-v1"
CAPABILITY = "build-pipeline@1"
STUDIO = "build-studio@1"


def studio() -> Any:
    s = plugin_services.get(STUDIO)
    if s is None or not all(hasattr(s, m) for m in ("next", "running", "report", "parallel_groups", "control")):
        raise RuntimeError("build-studio@1 is not available (Build Studio is off or not installed)")
    return s


def _refusal(e: Exception) -> str:
    return str(getattr(e, "detail", "") or e)[:300]


def _no_hands(bid: str | None) -> dict[str, Any] | None:
    """A refusal when this process can't do git / gh / headless work (the console container), else None."""
    why = launcher.host_ready()
    return {"ok": False, "id": bid, "state": "refused", "note": why} if why else None


def groups_note(groups: list[list[str]], steps: list[dict]) -> str:
    """'split into 2 groups: [1, 2] then [3]' with step numbers (1-based, the plan's order)."""
    num = {s["id"]: i for i, s in enumerate(steps, 1)}
    parts = ["[" + ", ".join(str(num.get(x, x)) for x in g) + "]" for g in groups]
    return f"split into {len(groups)} group{'' if len(groups) == 1 else 's'}: " + " then ".join(parts) if groups else "no steps to split"


def split_next(dry_run: bool = False, by: str = "pipeline-v1") -> dict[str, Any]:
    """Take the head of the queue (if the brake allows one) and split it: report splitting, then building with the
    groups. dry_run: work out the groups and report nothing. Returns {ok, took, groups, note, reports}."""
    s = studio()
    nxt = s.next(1)
    if not nxt:
        c = s.control()
        why = f"paused{': ' + c['why'] if c.get('why') else ''}" if c.get("paused") else ("full (cap reached)" if not c.get("room") else "the queue is empty")
        return {"ok": True, "took": None, "note": f"nothing to take: {why}", "control": c}
    item = nxt[0]
    groups = s.parallel_groups(item["id"])
    note = groups_note(groups, item.get("steps") or [])
    out: dict[str, Any] = {"ok": True, "took": item["id"], "title": item.get("title", ""), "groups": groups, "note": note,
                           "rules": [r["id"] for r in item.get("rules") or []], "dryRun": dry_run, "reports": []}
    if dry_run:
        return out
    n = len(item.get("steps") or [])
    for rep in ({"id": item["id"], "status": "splitting", "note": f"splitting {n} step{'' if n == 1 else 's'} by the files they touch"},
                {"id": item["id"], "status": "building", "note": note}):
        try:
            r = s.report(rep, by)
        except Exception as e:  # noqa: BLE001 — a refused report (409: paused, full, a bad move) stops the split here
            out.update(ok=False, refused=_refusal(e))
            return out
        out["reports"].append({"status": rep["status"], "now": (r.get("item") or {}).get("status")})
    return out


def next_steps(item_id: str = "") -> dict[str, Any]:
    """The runner's plan for one building build (by id, else the first one building): which steps run now, which are
    running or failed, or whether every step is done (runner.plan_steps). Answers only: starts and reports nothing."""
    s = studio()
    b = _building(s, item_id)
    if b is None:
        return {"ok": True, "id": item_id or None, "state": "none",
                "note": f"{item_id} is not building" if item_id else "no build is building"}
    steps = b.get("steps") or []
    plan = plan_steps(s.parallel_groups(b["id"]), steps)
    briefs = {x["id"]: x.get("brief", "") for x in steps}
    return {"ok": True, "id": b["id"], "title": b.get("title", ""), **plan,
            "briefs": {x: briefs[x] for x in plan["run"]}}


def _building(s: Any, item_id: str) -> dict[str, Any] | None:
    builds = [b for b in s.running() if b.get("status") == "building"]
    return next((x for x in builds if x["id"] == item_id), None) if item_id else (builds[0] if builds else None)


def launch_plan(item_id: str = "", step_id: str = "") -> dict[str, Any]:
    """What launching one step would run (launcher.launch_plan): the build (default the first building), the step
    (default the first the runner plan says runs now). Answers only: no worktree, brief file or process is made."""
    s = studio()
    b = _building(s, item_id)
    if b is None:
        return {"ok": True, "state": "none", "note": f"{item_id} is not building" if item_id else "no build is building"}
    if not step_id:
        plan = plan_steps(s.parallel_groups(b["id"]), b.get("steps") or [])
        if not plan["run"]:
            return {"ok": True, "id": b["id"], "state": plan["state"], "note": plan["note"]}
        step_id = plan["run"][0]
    try:
        return {"ok": True, "id": b["id"], "state": "plan", **launcher.launch_plan(b, step_id)}
    except ValueError as e:
        return {"ok": False, "id": b["id"], "state": "refused", "note": str(e)}


def finish_step(item_id: str, step_id: str, since: str, ok: bool = True, result: str = "", dry_run: bool = False,
                by: str = "pipeline-v1") -> dict[str, Any]:
    """Report one finished step from its build's worktree (launcher.finish_step: done | failed, result, files; files
    outside its list fail it). The worktree is always the build's own (never taken from the caller)."""
    s = studio()
    b = _building(s, item_id) if item_id else None
    if b is None:
        return {"ok": False, "state": "none", "note": f"{item_id or '(no id)'} is not building"}
    group = next((g for g in s.parallel_groups(b["id"]) if step_id in g), [])
    wt = launcher.data_dir() / "worktrees" / b["id"]
    if not wt.is_dir():
        return {"ok": False, "id": b["id"], "state": "none", "note": f"{b['id']} has no worktree yet"}
    try:
        rep = launcher.finish_step(b, step_id, wt, since, ok=ok, result=result, siblings=[x for x in group if x != step_id])
    except (ValueError, RuntimeError) as e:
        return {"ok": False, "id": b["id"], "state": "refused", "note": str(e)}
    outside = rep.pop("outside")
    out = {"ok": True, "id": b["id"], "report": rep, "outside": outside, "dryRun": dry_run}
    if not dry_run:
        try:
            s.report(rep, by)
        except Exception as e:  # noqa: BLE001 — a refused report is answered, not raised
            out.update(ok=False, refused=_refusal(e))
    return out


def _needs(accounts: list[str]) -> str:
    return " and ".join(f"{a} needs a sign-in" for a in accounts)


def _login_dead(wt: Path, plan: dict[str, Any], end: dict[str, Any], paused: bool) -> dict[str, Any] | None:
    """A run that ended on a dead login (jam.dead_login), handled: the account is marked out, no try is counted, and
    the same run starts again on the next account the routing allows for its model, or it waits. None = the run ended
    on something else. Returns {state: again | wait | paused | held, account, accounts: [who needs a sign-in], note,
    on?: the account it runs on now, kind?: moved (another account) | probe (the same one, its time out being over)}."""
    acct = jam.dead_login(wt, plan["name"], end)
    if not acct:
        return None
    g = jam.account_for(plan["modelId"])
    if acct not in g["needs"] and jam.mark_out(acct, end, wt / f"{plan['name']}.log"):
        g = jam.account_for(plan["modelId"])
    out = {"account": acct, "accounts": [acct] if g["go"] else (g["needs"] or [acct])}
    if not g["go"]:
        return {**out, "state": "wait", "note": f"waiting for an account: {_needs(out['accounts'])} (its login ended and can't renew itself; {g['why']}). "
                                                "No try was used; it runs again by itself when the account is back"}
    if paused:
        return {**out, "state": "paused", "note": f"{_needs([acct])}; it runs again on another account once the pipeline is resumed"}
    try:
        jam.again(plan, end)
    except (RuntimeError, OSError, ValueError) as e:
        return {**out, "state": "held", "note": f"{_needs([acct])}; the run could not start again, trying on the next pass: {str(e)[:200]}"}
    on = g["account"]
    return {**out, "state": "again", "on": on, "kind": "probe" if on in ("", acct) else "moved", "note": (f"trying {acct} again, its login was dead" if on in ("", acct) else f"running again on {on}: {_needs([acct])}") + " (no try was used)"}


def run_step(item_id: str = "", step_id: str = "", by: str = "pipeline-v1") -> dict[str, Any]:
    """Launch one step: only one the runner plan says runs now (default its first), never while the brake is on. Reports
    the step running first (a refused report starts nothing), then runs the launch plan; a launch that fails is reported
    failed. Returns {ok, id, step, state: started | refused | none | <plan state>, since, name, model}."""
    s = studio()
    b = _building(s, item_id)
    if b is None:
        return {"ok": True, "state": "none", "note": f"{item_id} is not building" if item_id else "no build is building"}
    c = s.control()
    if c.get("paused"):
        return {"ok": False, "id": b["id"], "state": "refused", "note": f"paused{': ' + c['why'] if c.get('why') else ''}: no step starts"}
    if (nh := _no_hands(b["id"])):
        return nh
    plan = plan_steps(s.parallel_groups(b["id"]), b.get("steps") or [])
    if not plan["run"]:
        return {"ok": True, "id": b["id"], "state": plan["state"], "note": plan["note"]}
    step_id = step_id or plan["run"][0]
    if step_id not in plan["run"]:
        return {"ok": False, "id": b["id"], "state": "refused", "note": f"{step_id} does not run now ({plan['note']})"}
    try:
        lp = launcher.launch_plan(b, step_id)
    except ValueError as e:
        return {"ok": False, "id": b["id"], "state": "refused", "note": str(e)}
    g = jam.account_for(lp["modelId"])
    if not g["go"]:  # the account it would land on needs a sign-in: nothing starts, nothing fails, it waits
        note = f"waiting for an account: {_needs(g['needs'])} ({g['why']}). It starts by itself when the account is back"
        if next((x.get("result") or "" for x in b.get("steps") or [] if x["id"] == step_id), "") != note[:500]:
            try:
                s.report({"id": b["id"], "note": note, "steps": [{"id": step_id, "status": "todo", "result": note[:500]}]}, by)
            except Exception:  # noqa: BLE001 — the answer says it either way
                pass
        return {"ok": True, "id": b["id"], "step": step_id, "state": "account", "accounts": g["needs"], "note": note}
    try:
        s.report({"id": b["id"], "steps": [{"id": step_id, "status": "running", "result": f"{jam.label('t1')}: started on {lp['model']} as {lp['name']}"}]}, by)
    except Exception as e:  # noqa: BLE001 — refused: nothing starts
        return {"ok": False, "id": b["id"], "state": "refused", "note": _refusal(e)}
    try:
        run = launcher.start_step(lp)
    except (RuntimeError, OSError) as e:
        # jam fix: a launch that failed is tried again on the next pass, and reported failed only after the third
        n = jam.launch_try(next((x.get("result") or "" for x in b.get("steps") or [] if x["id"] == step_id), ""))
        last = n >= jam.TRIES
        note = f"launch failed (try {n} of {jam.TRIES}){'' if last else ', trying again on the next pass'}: {e}"
        s.report({"id": b["id"], "steps": [{"id": step_id, "status": "failed" if last else "todo", "result": note[:500]}]}, by)
        return {"ok": True, "id": b["id"], "step": step_id, "state": "failed" if last else "retry", "try": n, "note": note}
    return {"ok": True, "id": b["id"], "step": step_id, "state": "started", "model": lp["model"], "branch": lp["branch"],
            "since": run["since"], "name": run["name"], "note": f"started {lp['name']} on {lp['model']} in {lp['worktree']}"}


def collect(item_id: str = "", by: str = "pipeline-v1") -> dict[str, Any]:
    """Report every running step (of one build, else every building build) whose headless run has ended, and re-run
    the ones that did not make it (server/jam.py, the jam fix). A run that ended 0 with a clean diff is reported done
    (finish_step). One that crashed or failed is not reported failed: the step re-runs in a fresh session on Fable with
    the failure and the last log tail (tries 2 and 3), then a Fable fix run, then one more run; only when that one fails
    too is the step reported failed. While it is being re-run the step stays running and its result says the try.
    While paused nothing is re-run (the step waits). A run that ended on a dead login uses no try: the same stage runs
    again on another account, or waits for one (`accounts` / `account` on its entry say who needs a sign-in). A running step with no start ref here was not launched by this
    plugin and is left alone. Returns {ok, finished: [...], retried: [...], waiting: [...]}."""
    s = studio()
    builds = [b for b in s.running() if b.get("status") == "building" and (not item_id or b["id"] == item_id)]
    finished, retried, waiting = [], [], []
    paused = bool(s.control().get("paused")) if builds else False
    for b in builds:
        wt = launcher.data_dir() / "worktrees" / b["id"]
        for st in b.get("steps") or []:
            if st.get("status") != "running" or not wt.is_dir():
                continue
            since = launcher.started(wt, st["id"])
            if not since:
                continue
            lp = launcher.launch_plan(b, st["id"])
            stage = jam.stage_of(wt, st["id"])
            name, brief = jam.run_name(lp["name"], stage), jam.brief_file(lp["briefFile"], stage)
            here = {"id": b["id"], "step": st["id"], "name": name, "stage": stage, "try": jam.label(stage)}
            end = launcher.run_end(name, brief.stat().st_mtime if brief.exists() else 0)
            if end is None:
                on = jam.waits_on(st.get("result") or "", brief.stat().st_mtime if brief.exists() else 0)
                waiting.append({**here, "quietS": int(jam.quiet_s(wt, name)), "why": st.get("result") or "",
                                **({"accounts": [on["account"]], "account": on["state"]} if on else {})})
                continue
            code = end.get("exit")
            dl = _login_dead(wt, jam.stage_plan(b, st["id"], stage, since), end, paused) if code else None
            if dl:  # a dead login is not a crash: no try is counted, the same stage runs again or waits for an account
                acc = {"accounts": dl["accounts"], "account": dl.get("kind") or dl["state"]}
                if dl["state"] == "again":
                    note = f"{jam.label(stage)}{'' if stage == 't1' else ' on ' + jam.MODEL}: {dl['note']}"
                    out = {**here, **acc, "exit": code, "why": note, "note": note}
                    try:
                        s.report({"id": b["id"], "note": note[:400], "steps": [{"id": st["id"], "status": "running", "result": note[:500]}]}, by)
                    except Exception as e:  # noqa: BLE001
                        out.update(refused=_refusal(e))
                    retried.append(out)
                    continue
                if dl["state"] == "wait" and (st.get("result") or "") != dl["note"][:500]:
                    try:
                        s.report({"id": b["id"], "note": dl["note"][:400], "steps": [{"id": st["id"], "status": "running", "result": dl["note"][:500]}]}, by)
                    except Exception:  # noqa: BLE001 — said again on the next pass
                        pass
                waiting.append({**here, **acc, "why": dl["note"], **({"held": "paused" if dl["state"] == "paused" else dl["note"]} if dl["state"] != "wait" else {})})
                continue
            why = ""  # why this run did not finish the step ('' = it did, or it was the fix run: the step runs next)
            if stage != "fix":
                r = finish_step(b["id"], st["id"], since, ok=code == 0, result="" if code == 0 else f"the run ended with exit {code} ({end.get('kind') or 'crash'})", dry_run=True, by=by)
                rep = r.get("report") or {"id": b["id"], "steps": [{"id": st["id"], "status": "failed", "result": r.get("note") or "the step could not be read"}]}
                sr = rep["steps"][0]
                nxt = jam.next_stage(stage)
                if sr["status"] == "done" or nxt is None:
                    sr["result"] = ((f"{jam.label(stage)}: " if sr["status"] == "done" or stage == "t1" else
                                     f"failed after {jam.TRIES} tries, a fix run and a re-run: ") + sr["result"])[:500]
                    out = {**here, "exit": code, "status": sr["status"], "ok": True}
                    try:
                        s.report(rep, by)
                    except Exception as e:  # noqa: BLE001 — a refused report is answered, not raised
                        out.update(ok=False, refused=_refusal(e))
                    finished.append(out)
                    continue
                why = sr["result"]
            nxt = jam.next_stage(stage)
            if paused:
                waiting.append({**here, "held": "paused", "why": why or "the fix run ended"})
                continue
            what = f"{jam.label(nxt)} on {jam.MODEL}"
            try:
                run = jam.start(b, st["id"], nxt, why or f"the fix run ended with exit {code}", since)
            except (RuntimeError, OSError, ValueError) as e:
                waiting.append({**here, "held": f"{what} could not start, trying again on the next pass: {str(e)[:200]}", "why": why})
                continue
            note = f"{what}: {'the fix run ended' if stage == 'fix' else '' + jam.label(stage) + ' failed'}" + (f" ({why})" if why else "")
            out = {**here, "exit": code, "next": nxt, "try": jam.label(nxt), "name": run["name"], "why": why, "note": note}
            try:
                s.report({"id": b["id"], "steps": [{"id": st["id"], "status": "running", "result": note[:500]}]}, by)
            except Exception as e:  # noqa: BLE001
                out.update(refused=_refusal(e))
            retried.append(out)
    return {"ok": True, "finished": finished, "retried": retried, "waiting": waiting,
            "note": f"{len(finished)} finished, {len(retried)} re-run, {len(waiting)} still running" if finished or retried or waiting else "no launched step is running"}


def fail_blocked(item_id: str, by: str = "pipeline-v1") -> dict[str, Any]:
    """Report a building build failed when a step of it is failed (the runner plan says blocked). A step is only
    reported failed after the whole jam-fix ladder (collect), so there is nothing left to try: failed frees the line
    and the next queued build starts. Refused while paused. Returns {ok, id, state: failed | none | refused, note}."""
    s = studio()
    b = _building(s, item_id) if item_id else None
    if b is None:
        return {"ok": True, "state": "none", "note": f"{item_id or '(no id)'} is not building"}
    plan = plan_steps(s.parallel_groups(b["id"]), b.get("steps") or [])
    if plan["state"] != "blocked":
        return {"ok": True, "id": b["id"], "state": "none", "note": f"no step of {b['id']} is failed ({plan['note']})"}
    c = s.control()
    if c.get("paused"):
        return {"ok": False, "id": b["id"], "state": "refused", "note": f"paused{': ' + c['why'] if c.get('why') else ''}: nothing is reported failed"}
    failed = [x for x in b.get("steps") or [] if x["id"] in plan["failed"]]
    note = "; ".join(f"step {x.get('title') or x['id']}: {x.get('result') or 'failed'}" for x in failed)[:400]
    try:
        s.report({"id": b["id"], "status": "failed", "note": note}, by)
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "id": b["id"], "state": "refused", "note": _refusal(e)}
    return {"ok": True, "id": b["id"], "state": "failed", "note": note}


def _in(s: Any, status: str, item_id: str) -> dict[str, Any] | None:
    builds = [b for b in s.running() if b.get("status") == status]
    return next((x for x in builds if x["id"] == item_id), None) if item_id else (builds[0] if builds else None)


def open_pr(item_id: str = "", dry_run: bool = False, by: str = "pipeline-v1") -> dict[str, Any]:
    """Open the PR for a building build whose steps are all done (runner plan state all-done): commit the worktree,
    push claude/pv1-<id>, open one PR (or keep the one it has), dispatch CI once, report building -> testing with the PR.
    Refused while paused, before every step is done, or with nothing on top of main. dry_run: say what would happen."""
    s = studio()
    b = _building(s, item_id)
    if b is None:
        return {"ok": True, "state": "none", "note": f"{item_id} is not building" if item_id else "no build is building"}
    c = s.control()
    if c.get("paused"):
        return {"ok": False, "id": b["id"], "state": "refused", "note": f"paused{': ' + c['why'] if c.get('why') else ''}: no PR is opened"}
    if (nh := _no_hands(b["id"])):
        return nh
    plan = plan_steps(s.parallel_groups(b["id"]), b.get("steps") or [])
    if plan["state"] != "all-done":
        return {"ok": False, "id": b["id"], "state": "refused", "note": f"not every step is done ({plan['note']})"}
    wt = launcher.data_dir() / "worktrees" / b["id"]
    if not wt.is_dir():
        return {"ok": False, "id": b["id"], "state": "refused", "note": f"{b['id']} has no worktree"}
    if dry_run:
        return {"ok": True, "id": b["id"], "state": "plan", "branch": f"claude/pv1-{b['id']}", "dryRun": True,
                "note": f"would commit, push claude/pv1-{b['id']}, open one PR against main and dispatch CI once"}
    try:
        pr = prci.open_pr(b, wt, launcher.data_dir() / "briefs" / f"{b['id']}-pr.md")
    except ValueError as e:
        return {"ok": False, "id": b["id"], "state": "refused", "note": str(e)}
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as e:
        return {"ok": False, "id": b["id"], "state": "failed", "note": str(e)[:300]}
    rep = {"id": b["id"], "status": "testing", "branch": pr["branch"], "note": pr["note"],
           "pr": {"number": pr["number"], "url": pr["url"], "base": prci.BASE}, "ci": {"state": "pending"}}
    out = {"ok": True, "id": b["id"], "state": "opened", **pr}
    try:
        s.report(rep, by)
    except Exception as e:  # noqa: BLE001 — refused report: the PR exists, the move is answered
        out.update(ok=False, refused=_refusal(e))
    return out


def check_ci(item_id: str = "", by: str = "pipeline-v1") -> dict[str, Any]:
    """Read the CI of a testing build's PR (its branch's latest android.yml run, for the worktree's head): green =
    testing -> built, red = testing -> fix-pr naming the failing jobs, anything else waits and reports nothing."""
    s = studio()
    b = _in(s, "testing", item_id)
    if b is None:
        return {"ok": True, "state": "none", "note": f"{item_id} is not testing" if item_id else "no build is testing"}
    if (nh := _no_hands(b["id"])):
        return nh
    fix = open_fix(b)
    if fix and fix[1].get("state") == "green":
        return {"ok": True, "id": b["id"], "state": "waiting", "fix": fix[0],
                "note": f"fix PR #{fix[1]['number']} is green; it waits to be merged into the build's branch"}
    branch = (b.get("build") or {}).get("branch") or f"claude/pv1-{b['id']}"
    wt = launcher.data_dir() / "worktrees" / b["id"]
    if fix:  # a fix PR is open: its own branch's run is the news, never the build branch's old red run
        branch = f"claude/pv1-{b['id']}-fix{fix[0]}"
        wt = launcher.data_dir() / "worktrees" / f"{b['id']}-fix{fix[0]}"
    cwd = wt if wt.is_dir() else launcher.root()
    try:
        head = launcher._git(wt, "rev-parse", "HEAD")[0] if wt.is_dir() else ""
        ci = prci.ci_state(branch, head, cwd)
    except (RuntimeError, OSError, ValueError, subprocess.TimeoutExpired) as e:
        return {"ok": False, "id": b["id"], "state": "failed", "note": f"could not read CI: {str(e)[:300]}"}
    out = {"ok": True, "id": b["id"], **ci}
    if ci["state"] == "waiting":
        return out
    pr = (b.get("build") or {}).get("pr") or {}
    tag = f"PR #{pr['number']} " if pr.get("number") else ""
    rep = {"id": b["id"], "status": "built" if ci["state"] == "green" else "fix-pr", "note": tag + ci["note"],
           "ci": {"state": "success" if ci["state"] == "green" else "failure", "url": ci.get("url") or ""}}
    if fix:
        fx = fix[1]
        rep = {"id": b["id"], "note": f"fix PR #{fx['number']} " + ci["note"],
               "fixPr": {"number": fx["number"], "url": fx.get("url") or "", "touches": fx.get("touches") or [], "state": "green" if ci["state"] == "green" else "red"}}
        if ci["state"] == "red":
            rep.update(status="fix-pr", ci={"state": "failure", "url": ci.get("url") or ""})
        out["fix"] = fix[0]
    try:
        s.report(rep, by)
        out["reported"] = rep.get("status") or f"fix PR {rep['fixPr']['state']}"
    except Exception as e:  # noqa: BLE001
        out.update(ok=False, refused=_refusal(e))
    return out


def fix_pr(item_id: str = "", dry_run: bool = False, by: str = "pipeline-v1") -> dict[str, Any]:
    """Launch ONE fix run for a build in fix-pr (server/fixer.py): attempt n = its fix PRs + 1 on its own branch and
    worktree off the build's branch, the fix brief (rules, failing jobs, log tail, Done means) as the only hand-over.
    Refused while paused; an attempt already launched is answered, never launched twice; past Build Studio's fixCap the
    build is reported failed. dry_run: the plan and the brief, nothing run or reported."""
    s = studio()
    b = _in(s, "fix-pr", item_id)
    if b is None:
        return {"ok": True, "state": "none", "note": f"{item_id} is not in fix-pr" if item_id else "no build is in fix-pr"}
    c = s.control()
    if c.get("paused"):
        return {"ok": False, "id": b["id"], "state": "refused", "note": f"paused{': ' + c['why'] if c.get('why') else ''}: no fix starts"}
    cap = int(c.get("fixCap") or 3)
    n = len((b.get("build") or {}).get("fixPrs") or []) + 1
    if n > cap:
        note = f"fix cap reached: {n - 1} fix PRs (cap {cap}), CI still red"
        out = {"ok": True, "id": b["id"], "state": "failed", "attempt": n, "cap": cap, "note": note, "dryRun": dry_run}
        if not dry_run:
            try:
                s.report({"id": b["id"], "status": "failed", "note": note}, by)
            except Exception as e:  # noqa: BLE001
                out.update(ok=False, refused=_refusal(e))
        return out
    if not dry_run and (nh := _no_hands(b["id"])):
        return nh
    try:
        plan = fixer.fix_plan(b, n)
    except ValueError as e:
        return {"ok": False, "id": b["id"], "state": "refused", "note": str(e)}
    since = fixer.launched(plan)
    if since:
        end = launcher.run_end(plan["name"], Path(plan["briefFile"]).stat().st_mtime if Path(plan["briefFile"]).exists() else 0)
        return {"ok": True, "id": b["id"], "state": "ended" if end else "running", "attempt": n, "name": plan["name"], "since": since,
                "branch": plan["branch"], "note": f"fix {n} was launched as {plan['name']}" + (f" and ended (exit {end.get('exit')})" if end else " and is still running")}
    run, failing, log = fixer.run_id(((b.get("build") or {}).get("ci") or {}).get("url") or ""), [], ""
    if run:
        try:
            failing = prci.failing_jobs(run, launcher.root())
            log = prci.failed_log(run, launcher.root())
        except (RuntimeError, OSError, ValueError, subprocess.TimeoutExpired) as e:
            log = f"(could not read the CI log: {str(e)[:200]})"
    plan["brief"] = fixer.fix_brief(b, n, cap, failing, log)
    view = {k: plan[k] for k in ("attempt", "model", "branch", "base", "worktree", "briefFile", "name", "argv")}
    if dry_run:
        return {"ok": True, "id": b["id"], "state": "plan", "dryRun": True, **view, "failing": failing, "brief": plan["brief"],
                "note": f"would launch fix {n} of {cap} on {plan['model']} on {plan['branch']}"}
    g = jam.account_for(plan["modelId"])
    if not g["go"]:  # the account the fix would land on needs a sign-in: no attempt is used, it waits
        return {"ok": True, "id": b["id"], "state": "account", "attempt": n, "accounts": g["needs"], "account": "wait",
                "note": f"fix {n}: waiting for an account: {_needs(g['needs'])} ({g['why']}). It starts by itself when the account is back"}
    try:
        started = launcher.start_step(plan)
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as e:
        return {"ok": False, "id": b["id"], "state": "failed", "attempt": n, "note": f"fix launch failed: {str(e)[:300]}"}
    note = f"fix {n} of {cap} started on {plan['model']} as {plan['name']} (branch {plan['branch']})"
    out = {"ok": True, "id": b["id"], "state": "started", **view, "failing": failing, "since": started["since"], "note": note}
    try:
        s.report({"id": b["id"], "note": note}, by)
    except Exception as e:  # noqa: BLE001
        out.update(refused=_refusal(e))
    return out


def collect_fix(item_id: str = "", dry_run: bool = False, by: str = "pipeline-v1") -> dict[str, Any]:
    """Report a build's fix run once it has ended (fix attempt n = its fix PRs + 1, launched by fix_pr): exit 0 with
    changes -> commit, push claude/pv1-<id>-fix<n>, open its own PR stacked on the build's branch, dispatch CI once,
    report the fixPr (Build Studio works out what it retests) and fix-pr -> testing; a run that failed or changed nothing
    -> report the attempt abandoned (a fixPr with no number, it counts toward the cap; the next fix-pr is attempt n+1).
    Refused while paused; a run still going waits. dry_run: say what would happen, run no git push / gh, report nothing."""
    s = studio()
    b = _in(s, "fix-pr", item_id)
    if b is None:
        return {"ok": True, "state": "none", "note": f"{item_id} is not in fix-pr" if item_id else "no build is in fix-pr"}
    c = s.control()
    if c.get("paused"):
        return {"ok": False, "id": b["id"], "state": "refused", "note": f"paused{': ' + c['why'] if c.get('why') else ''}: no fix PR is opened"}
    if (nh := _no_hands(b["id"])):
        return nh
    n = len((b.get("build") or {}).get("fixPrs") or []) + 1
    try:
        plan = fixer.fix_plan(b, n)
    except ValueError as e:
        return {"ok": False, "id": b["id"], "state": "refused", "note": str(e)}
    since = fixer.launched(plan)
    if not since:
        return {"ok": True, "id": b["id"], "state": "none", "attempt": n, "note": f"fix {n} was not launched here (fix-pr launches it)"}
    brief = Path(plan["briefFile"])
    end = launcher.run_end(plan["name"], brief.stat().st_mtime if brief.exists() else 0)
    if end is None:
        return {"ok": True, "id": b["id"], "state": "waiting", "attempt": n, "name": plan["name"], "note": f"fix {n} ({plan['name']}) is still running"}
    code = end.get("exit")
    wt = Path(plan["worktree"])
    out: dict[str, Any] = {"ok": True, "id": b["id"], "attempt": n, "exit": code, "branch": plan["branch"], "dryRun": dry_run}
    dl = None if dry_run or not code else _login_dead(wt, {**plan, "since": since}, end, False)
    if dl:  # a dead login is not an abandoned attempt: the same fix runs again on another account, or waits for one
        note = f"fix {n}: {dl['note']}"
        if dl["state"] == "again":
            try:
                s.report({"id": b["id"], "note": note[:400]}, by)
            except Exception:  # noqa: BLE001
                pass
        return {**out, "state": "started" if dl["state"] == "again" else "account", "accounts": dl["accounts"], "account": dl.get("kind") or dl["state"], "note": note}
    why = f"the fix run ended with exit {code} ({end.get('kind') or 'crash'})" if code != 0 else ""
    if not why:
        try:
            if not launcher.changed_files(wt, since):
                why = "the fix run changed nothing"
        except (RuntimeError, ValueError) as e:
            return {**out, "ok": False, "state": "failed", "note": f"could not read fix {n}'s worktree: {str(e)[:300]}"}
    if why:
        note = f"fix {n} abandoned: {why}"
        out.update(state="abandoned", note=note)
        if not dry_run:
            try:
                s.report({"id": b["id"], "note": note, "fixPr": {"state": "abandoned", "touches": []}}, by)
            except Exception as e:  # noqa: BLE001 — refused (the cap): the next fix-pr reports the build failed
                out.update(ok=False, refused=_refusal(e))
        return out
    if dry_run:
        return {**out, "state": "plan", "note": f"would commit fix {n}, push {plan['branch']}, open its PR stacked on claude/pv1-{b['id']} and dispatch CI once"}
    try:
        pr = prci.open_fix_pr(b, n, wt, since, launcher.data_dir() / "briefs" / f"{b['id']}-fix{n}-pr.md")
    except ValueError as e:
        return {**out, "ok": False, "state": "refused", "note": str(e)}
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as e:
        return {**out, "ok": False, "state": "failed", "note": str(e)[:300]}
    out.update(state="opened", **pr)
    try:
        s.report({"id": b["id"], "status": "testing", "note": pr["note"],
                  "fixPr": {"number": pr["number"], "url": pr["url"], "touches": pr["touches"], "state": "open"}}, by)
    except Exception as e:  # noqa: BLE001 — refused report: the fix PR exists, the move is answered
        out.update(ok=False, refused=_refusal(e))
    return out


def merge_fix(item_id: str = "", dry_run: bool = False, by: str = "pipeline-v1") -> dict[str, Any]:
    """Merge a testing build's green fix PR into the build's branch (prci.merge_fix: gh pr merge --merge, the build's
    worktree fast-forwarded, CI dispatched once on the build's branch) and report the fix PR merged; the build stays
    testing and check-ci then reads the build branch's run at the new head. Only the latest fix PR, only when green;
    refused while paused. dry_run: say what would happen, run no gh, report nothing."""
    s = studio()
    b = _in(s, "testing", item_id)
    if b is None:
        return {"ok": True, "state": "none", "note": f"{item_id} is not testing" if item_id else "no build is testing"}
    fix = open_fix(b)
    if not fix or fix[1].get("state") != "green":
        return {"ok": True, "id": b["id"], "state": "none",
                "note": f"fix PR #{fix[1]['number']} is {fix[1].get('state')}, not green: nothing to merge" if fix else "no fix PR is waiting to be merged"}
    c = s.control()
    if c.get("paused"):
        return {"ok": False, "id": b["id"], "state": "refused", "note": f"paused{': ' + c['why'] if c.get('why') else ''}: no fix PR is merged"}
    if (nh := _no_hands(b["id"])):
        return nh
    n, fx = fix
    wt = launcher.data_dir() / "worktrees" / b["id"]
    if not wt.is_dir():
        return {"ok": False, "id": b["id"], "state": "refused", "fix": n, "note": f"{b['id']} has no worktree"}
    if dry_run:
        return {"ok": True, "id": b["id"], "state": "plan", "fix": n, "dryRun": True,
                "note": f"would merge fix PR #{fx['number']} into claude/pv1-{b['id']}, fast-forward the build's worktree and dispatch CI once"}
    try:
        m = prci.merge_fix(b, n, fx, wt)
    except ValueError as e:
        return {"ok": False, "id": b["id"], "state": "refused", "fix": n, "note": str(e)[:300]}
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as e:
        return {"ok": False, "id": b["id"], "state": "failed", "fix": n, "note": str(e)[:300]}
    out = {"ok": True, "id": b["id"], "state": "merged", "fix": n, **m}
    try:
        s.report({"id": b["id"], "note": m["note"], "ci": {"state": "pending", "url": ""},
                  "fixPr": {"number": fx["number"], "url": fx.get("url") or "", "touches": fx.get("touches") or [], "state": "merged"}}, by)
    except Exception as e:  # noqa: BLE001 — refused report: the merge happened, the answer says so
        out.update(ok=False, refused=_refusal(e))
    return out


def land(item_id: str = "", dry_run: bool = False, by: str = "pipeline-v1") -> dict[str, Any]:
    """Land a built build: report built -> landing, merge its PR into main (prci.land: gh pr merge --merge
    --match-head-commit at the head whose CI went green, never admin), report landing -> landed with the merge commit,
    then remove its worktrees and branches. A build already landing (a pass cut off half way) carries on. A merge gh
    refuses (a conflict with main, the PR moved) reports landing -> built with why, and the build holds the line until
    Brett looks. Refused while paused. dry_run: say what would happen."""
    s = studio()
    b = _in(s, "landing", item_id) or _in(s, "built", item_id)
    if b is None:
        return {"ok": True, "state": "none", "note": f"{item_id} is not built" if item_id else "no build is built"}
    c = s.control()
    if c.get("paused"):
        return {"ok": False, "id": b["id"], "state": "refused", "note": f"paused{': ' + c['why'] if c.get('why') else ''}: nothing lands"}
    pr = (b.get("build") or {}).get("pr") or {}
    if not isinstance(pr.get("number"), int):
        return {"ok": False, "id": b["id"], "state": "refused", "note": f"{b['id']} has no PR to land"}
    if dry_run:
        return {"ok": True, "id": b["id"], "state": "plan", "dryRun": True, "note": f"would merge PR #{pr['number']} into main and clean up"}
    if (nh := _no_hands(b["id"])):
        return nh
    wt = launcher.data_dir() / "worktrees" / b["id"]
    try:
        head = launcher._git(wt, "rev-parse", "HEAD")[0] if wt.is_dir() else ""
    except RuntimeError:
        head = ""
    cwd = wt if wt.is_dir() else launcher.root()
    if b["status"] == "built":
        try:
            s.report({"id": b["id"], "status": "landing", "note": f"merging PR #{pr['number']} into main"}, by)
        except Exception as e:  # noqa: BLE001
            return {"ok": False, "id": b["id"], "state": "refused", "note": _refusal(e)}
    try:
        m = prci.land(b, pr["number"], head, cwd)
    except (ValueError, RuntimeError, OSError, subprocess.TimeoutExpired) as e:
        why = f"PR #{pr['number']} did not land: {str(e)[:300]}"
        try:
            s.report({"id": b["id"], "status": "built", "note": why}, by)
        except Exception:  # noqa: BLE001
            pass
        return {"ok": False, "id": b["id"], "state": "failed", "note": why}
    out: dict[str, Any] = {"ok": True, "id": b["id"], "state": "landed", **m}
    try:
        s.report({"id": b["id"], "status": "landed", "note": m["note"], "merged": {"sha": m["sha"]},
                  "pr": {**{k: v for k, v in pr.items() if k in ("number", "url", "base", "stackedOn")}, "state": "merged"}}, by)
    except Exception as e:  # noqa: BLE001 — refused report: the merge happened, the answer says so
        out.update(ok=False, refused=_refusal(e))
    try:
        out["removed"] = launcher.cleanup(b["id"]) + prci.delete_branches(b, launcher.root())
    except (ValueError, RuntimeError, OSError, subprocess.TimeoutExpired) as e:
        out["removed"] = [f"clean-up failed: {str(e)[:200]}"]
    return out


def give_up(item_id: str, why: str = "", by: str = "pipeline-v1") -> dict[str, Any]:
    """Report a build in the pipeline failed, by hand (Brett: a stuck build holds the line until he says so). It frees
    the line; Build Studio lets him re-plan it. Its worktrees stay for a look until it is re-planned and lands."""
    s = studio()
    b = next((x for x in s.running() if x["id"] == item_id), None) if item_id else None
    if b is None:
        return {"ok": False, "state": "none", "note": f"{item_id or '(no id)'} is not in the pipeline"}
    note = f"given up: {why}" if why else "given up by hand"
    try:
        s.report({"id": b["id"], "status": "failed", "note": note[:500]}, by)
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "id": b["id"], "state": "refused", "note": _refusal(e)}
    return {"ok": True, "id": b["id"], "state": "failed", "note": note}


# What the driver's last pass did (posted by drive.py on the host; memory only, never a file: the moves themselves are
# in Build Studio's store).
DRIVER: dict[str, Any] = {}
DRIVER_SILENT_S = 10 * 60


def driver_seen(p: dict[str, Any]) -> dict[str, Any]:
    keep = {k: p.get(k) for k in ("at", "did", "stuck", "fixing", "signin", "note", "paused", "host") if k in p}
    keep["did"] = [str(x)[:300] for x in (keep.get("did") or [])][:20]
    keep["stuck"] = [{k: str(v)[:300] for k, v in x.items() if k in ("id", "title", "why", "doing")} for x in (keep.get("stuck") or []) if isinstance(x, dict)][:10]
    keep["fixing"] = [{k: str(v)[:300] for k, v in x.items() if k in ("id", "title", "why", "doing")} for x in (keep.get("fixing") or []) if isinstance(x, dict)][:10]
    keep["signin"] = [{k: str(v)[:300] for k, v in x.items() if k in ("id", "title", "account", "state", "why", "doing")} for x in (keep.get("signin") or []) if isinstance(x, dict)][:10]
    keep["seenAt"] = time.time()
    DRIVER.clear()
    DRIVER.update(keep)
    return dict(DRIVER)


def open_fix(b: dict[str, Any]) -> tuple[int, dict[str, Any]] | None:
    """The build's latest fix PR when it is still open or green (attempt number = its place in fixPrs), else None."""
    fx = (b.get("build") or {}).get("fixPrs") or []
    if fx and isinstance(fx[-1].get("number"), int) and fx[-1].get("state") in ("open", "green"):
        return len(fx), fx[-1]
    return None


class Adapter:
    """build-pipeline@1, the live adapter. accept/recall only answer; the driver on the host moves the builds."""

    id = "pipeline-v1"
    label = "Pipeline v1"
    built = True
    PARTS = ["splitter", "runner plan", "step launch", "step finish", "jam fix", "pr", "ci watch", "fix run", "fix pr", "fix merge", "lander", "driver"]

    def status(self) -> dict[str, Any]:
        try:
            c = studio().control()
        except RuntimeError as e:
            return {"id": self.id, "label": self.label, "built": True, "state": "error", "note": str(e)}
        brake = f"{c.get('active', 0)} of {c.get('cap')} running, fix cap {c.get('fixCap')}" + (f"; paused{': ' + c['why'] if c.get('why') else ''}" if c.get("paused") else "")
        d = dict(DRIVER)
        if not d:
            drv, state = "the driver on the VPS has not reported a pass since the console started", "ready"
        else:
            ago = int(time.time() - float(d.get("seenAt") or 0))
            did = "; ".join(d.get("did") or []) or "nothing to do"
            drv = f"driver's last pass {ago // 60} min ago: {did}"
            state = "stuck" if ago > DRIVER_SILENT_S else ("stuck" if d.get("stuck") else ("working" if c.get("active") else "ready"))
            if ago > DRIVER_SILENT_S:
                drv = f"the driver has been silent for {ago // 60} min (cron on the VPS: deploy/host.sh)"
            elif d.get("stuck"):
                drv += ". Stuck, holding the line: " + "; ".join(f"{x.get('title') or x.get('id')}: {x.get('why')}" for x in d["stuck"])
            held = [x for x in d.get("signin") or [] if x.get("state") == "wait"]
            if held and ago <= DRIVER_SILENT_S:  # the line waits for a sign-in: nothing is failed, nothing else starts
                state = "stuck"
                drv += ". Waiting for an account: " + "; ".join(f"{x.get('title') or x.get('id')}: {x.get('why')}" for x in held)
            if d.get("fixing") and ago <= DRIVER_SILENT_S:
                drv += ". Fixing itself: " + "; ".join(f"{x.get('title') or x.get('id')}: {x.get('doing')}" for x in d["fixing"])
        if c.get("paused"):
            state = "paused"
        return {"id": self.id, "label": self.label, "built": True, "state": state, "parts": self.PARTS, "driver": d,
                "control": c, "note": f"{drv}. Brake: {brake}."}

    def accept(self, item: dict[str, Any]) -> dict[str, Any]:
        rules = item.get("rules") or []
        return {"ok": True, "state": "accepted", "rules": [r["id"] for r in rules],
                "note": f"Accepted ({len(item.get('steps') or [])} steps, {len(rules)} rules); the driver takes it when the brake allows."}

    def recall(self, item: dict[str, Any]) -> dict[str, Any]:
        return {"ok": True, "state": "recalled", "note": "Recalled before it was split"}


ADAPTER = Adapter()


async def _body(request: Request) -> dict[str, Any]:
    raw = await request.body()
    if len(raw) > 4096:
        raise HTTPException(413, "body too large")
    if not raw.strip():
        return {}
    try:
        import json
        b = json.loads(raw)
    except ValueError:
        raise HTTPException(400, "the body must be JSON") from None
    if not isinstance(b, dict):
        raise HTTPException(400, "the body must be a JSON object")
    return b


@router.get("/status")
def route_status() -> dict[str, Any]:
    return {"ok": True, **ADAPTER.status()}


@router.post("/split-next")
async def route_split_next(request: Request) -> dict[str, Any]:
    b = await _body(request)
    u = getattr(request.state, "axf_user", None)
    try:
        return split_next(bool(b.get("dryRun")), by=f"pipeline-v1 ({getattr(u, 'name', '') or 'console'})")
    except RuntimeError as e:
        raise HTTPException(503, str(e)) from None


@router.post("/launch-plan")
async def route_launch_plan(request: Request) -> dict[str, Any]:
    b = await _body(request)
    try:
        return launch_plan(str(b.get("id") or "")[:80], str(b.get("step") or "")[:80])
    except RuntimeError as e:
        raise HTTPException(503, str(e)) from None


@router.post("/finish-step")
async def route_finish_step(request: Request) -> dict[str, Any]:
    b = await _body(request)
    u = getattr(request.state, "axf_user", None)
    try:
        return finish_step(str(b.get("id") or "")[:80], str(b.get("step") or "")[:80], str(b.get("since") or "")[:40],
                           ok=b.get("ok", True) is not False, result=str(b.get("result") or "")[:500],
                           dry_run=bool(b.get("dryRun")), by=f"pipeline-v1 ({getattr(u, 'name', '') or 'console'})")
    except RuntimeError as e:
        raise HTTPException(503, str(e)) from None


@router.post("/run-step")
async def route_run_step(request: Request) -> dict[str, Any]:
    b = await _body(request)
    u = getattr(request.state, "axf_user", None)
    try:
        return run_step(str(b.get("id") or "")[:80], str(b.get("step") or "")[:80], by=f"pipeline-v1 ({getattr(u, 'name', '') or 'console'})")
    except RuntimeError as e:
        raise HTTPException(503, str(e)) from None


@router.post("/collect")
async def route_collect(request: Request) -> dict[str, Any]:
    b = await _body(request)
    u = getattr(request.state, "axf_user", None)
    try:
        return collect(str(b.get("id") or "")[:80], by=f"pipeline-v1 ({getattr(u, 'name', '') or 'console'})")
    except RuntimeError as e:
        raise HTTPException(503, str(e)) from None


@router.post("/open-pr")
async def route_open_pr(request: Request) -> dict[str, Any]:
    b = await _body(request)
    u = getattr(request.state, "axf_user", None)
    try:
        return open_pr(str(b.get("id") or "")[:80], bool(b.get("dryRun")), by=f"pipeline-v1 ({getattr(u, 'name', '') or 'console'})")
    except RuntimeError as e:
        raise HTTPException(503, str(e)) from None


@router.post("/check-ci")
async def route_check_ci(request: Request) -> dict[str, Any]:
    b = await _body(request)
    u = getattr(request.state, "axf_user", None)
    try:
        return check_ci(str(b.get("id") or "")[:80], by=f"pipeline-v1 ({getattr(u, 'name', '') or 'console'})")
    except RuntimeError as e:
        raise HTTPException(503, str(e)) from None


@router.post("/fix-pr")
async def route_fix_pr(request: Request) -> dict[str, Any]:
    b = await _body(request)
    u = getattr(request.state, "axf_user", None)
    try:
        return fix_pr(str(b.get("id") or "")[:80], bool(b.get("dryRun")), by=f"pipeline-v1 ({getattr(u, 'name', '') or 'console'})")
    except RuntimeError as e:
        raise HTTPException(503, str(e)) from None


@router.post("/collect-fix")
async def route_collect_fix(request: Request) -> dict[str, Any]:
    b = await _body(request)
    u = getattr(request.state, "axf_user", None)
    try:
        return collect_fix(str(b.get("id") or "")[:80], bool(b.get("dryRun")), by=f"pipeline-v1 ({getattr(u, 'name', '') or 'console'})")
    except RuntimeError as e:
        raise HTTPException(503, str(e)) from None


@router.post("/merge-fix")
async def route_merge_fix(request: Request) -> dict[str, Any]:
    b = await _body(request)
    u = getattr(request.state, "axf_user", None)
    try:
        return merge_fix(str(b.get("id") or "")[:80], bool(b.get("dryRun")), by=f"pipeline-v1 ({getattr(u, 'name', '') or 'console'})")
    except RuntimeError as e:
        raise HTTPException(503, str(e)) from None


@router.post("/land")
async def route_land(request: Request) -> dict[str, Any]:
    b = await _body(request)
    u = getattr(request.state, "axf_user", None)
    try:
        return land(str(b.get("id") or "")[:80], bool(b.get("dryRun")), by=f"pipeline-v1 ({getattr(u, 'name', '') or 'console'})")
    except RuntimeError as e:
        raise HTTPException(503, str(e)) from None


@router.post("/give-up")
async def route_give_up(request: Request) -> dict[str, Any]:
    b = await _body(request)
    u = getattr(request.state, "axf_user", None)
    try:
        return give_up(str(b.get("id") or "")[:80], str(b.get("why") or "")[:300], by=f"pipeline-v1 ({getattr(u, 'name', '') or 'console'})")
    except RuntimeError as e:
        raise HTTPException(503, str(e)) from None


@router.post("/driver")
async def route_driver(request: Request) -> dict[str, Any]:
    """What the driver's last pass on the host did: {at, did: [..], stuck: [{id, title, why}], fixing?, signin?, note?, paused?, host?}."""
    return {"ok": True, "driver": driver_seen(await _body(request))}


@router.post("/next-steps")
async def route_next_steps(request: Request) -> dict[str, Any]:
    b = await _body(request)
    try:
        return next_steps(str(b.get("id") or "")[:80])
    except RuntimeError as e:
        raise HTTPException(503, str(e)) from None


plugin_services.provide(CAPABILITY, ADAPTER, FOLDER)
