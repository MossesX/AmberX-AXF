"""Pipeline v1's Tester runs: Build Studio's Tester lane built on the live pipeline's own hands, in a lane of its own.

The Tester is what the retired Pipeline Autofixer became (kept, renamed): it picks up the plans sent to the lane and
runs each step as a real build. Its step runs carry job kind `tester` (AXF_JOB_KIND, account-switch@1) where the
Autofixer's carried `autofixer`.

A Tester run takes a build from the lane (`build-studio@1.tester_next(n)`: lane builds with no run going, at most the
lane's own free slots, contract.json → pipelineControl.testerCap) and builds its steps exactly like a live build does
(the same parallel groups, runner plan, brief, model policy and headless launcher, and the same files check on each
step), but apart from the live pipeline in every way that matters:

- **its own queue and slots**: it reads the lane only, never `next()` or the queue; a run takes a tester slot through
  `tester_report(running)`, never a live one; the live brake's pause and cap don't apply (contract: PIPELINE.md 2b);
- **its own worktree and branch**: `<data>/tester/worktrees/<build id>` on `claude/pv1t-<build id>` off origin/main, made
  fresh for every run; run names `pv1t-<build>-<step>`, briefs `<data>/tester/briefs/`, step marks under
  `refs/pv1t/<build id>/` (start / done / failed), so nothing ever meets a live build's worktree, branch, refs or runs;
- **never live**: it never pushes, opens a PR, dispatches CI, merges or lands, and it never moves the build's status
  (contract.json gives the pipeline no move into or out of `tester`). It reports only the run: `running`, then
  `passed` (every step done; the branch is kept on the host to look at, the worktree removed) or `failed` (a step
  failed, ran too long or could not launch), through `build-studio@1.tester_report`.

Step progress lives in git (the refs above) and the launcher's own session-end lines, never in a data file. Like the
rest of the plugin it starts nothing by itself: `tester_pass()` is called by the driver's pass (server/driver.py), and
a step launches through `launcher.start_step` (the one Popen).
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from . import launcher
from .runner import plan_steps

BY = "pipeline-v1 tester"
NEEDS = ("tester", "tester_next", "tester_report")


def has_lane(s: Any) -> bool:
    """Build Studio answers the Tester lane (an older one without it means no Tester runs, never an error)."""
    return all(hasattr(s, m) for m in NEEDS)


def home() -> Path:
    return launcher.data_dir() / "tester"


def worktree(bid: str) -> Path:
    return home() / "worktrees" / bid


def branch(bid: str) -> str:
    return f"claude/pv1t-{bid}"


def ref(bid: str, kind: str, step_id: str) -> str:
    """refs/pv1t/<build>/<start | done | failed>/<step>: where a Tester run keeps each step's progress."""
    return f"refs/pv1t/{bid}/{kind}/{step_id}"


def run_name(bid: str, step_id: str) -> str:
    return f"pv1t-{bid}-{step_id}"[:launcher.NAME_MAX]


def launch_plan(item: dict[str, Any], step_id: str) -> dict[str, Any]:
    """What running one step of a Tester run does: the live launch plan's model check and argv, on the Tester run's own
    worktree, brief file, run name and start ref. `prepare` is empty: the run's worktree is made when the run starts."""
    lp = launcher.launch_plan(item, step_id)  # model policy + the step's brief; raises ValueError like the live one
    bid = lp["build"]
    name = run_name(bid, step_id)
    brief = home() / "briefs" / f"{bid}-{step_id}.md"
    argv = ["bash", str(launcher.headless()), "--name", name, "--brief", str(brief), "--log", f"{name}.log",
            "--", "--model", lp["modelId"], *launcher.CLAUDE_ARGS]
    return {**lp, "branch": branch(bid), "worktree": str(worktree(bid)), "briefFile": str(brief), "name": name,
            "prepare": [], "argv": argv, "cwd": str(worktree(bid)), "startRef": ref(bid, "start", step_id), "lane": "tester",
            "jobKind": "tester"}


def _sha(wt: Path, r: str) -> str:
    try:
        return launcher._git(wt, "rev-parse", "--verify", "-q", r)[0]
    except (RuntimeError, IndexError):
        return ""


def _drop_refs(bid: str) -> None:
    r = launcher.root()
    for x in launcher._git(r, "for-each-ref", "--format=%(refname)", f"refs/pv1t/{bid}/"):
        launcher._git(r, "update-ref", "-d", x)


def _remove_worktree(bid: str, keep_branch: bool) -> None:
    r, wt = launcher.root(), worktree(bid)
    if wt.is_dir():
        try:
            launcher._git(r, "worktree", "remove", "--force", str(wt))
        except RuntimeError:
            pass
    launcher._git(r, "worktree", "prune")
    if not keep_branch and launcher._git(r, "branch", "--list", branch(bid)):
        launcher._git(r, "branch", "-D", branch(bid))


def prepare(bid: str) -> Path:
    """A fresh worktree for a new run: the last run's worktree, branch and step marks go, then origin/main again."""
    if not launcher.ID_RE.match(bid or ""):
        raise ValueError("a build id is required")
    r, wt = launcher.root(), worktree(bid)
    _remove_worktree(bid, keep_branch=False)
    _drop_refs(bid)
    wt.parent.mkdir(parents=True, exist_ok=True)
    launcher._git(r, "fetch", "-q", "origin", "main")
    launcher._git(r, "worktree", "add", "-q", "-b", branch(bid), str(wt), launcher.BASE)
    launcher.exclude_own_files(wt)
    return wt


def step_states(item: dict[str, Any]) -> list[dict[str, Any]]:
    """The build's steps with the Tester run's own status (todo | running | done | failed, from its refs), never the
    live statuses the store keeps for the build."""
    bid, wt = item["id"], worktree(item["id"])
    out = []
    for st in item.get("steps") or []:
        sid = st["id"]
        if not wt.is_dir():
            status = "todo"
        elif _sha(wt, ref(bid, "failed", sid)):
            status = "failed"
        elif _sha(wt, ref(bid, "done", sid)):
            status = "done"
        elif _sha(wt, ref(bid, "start", sid)):
            status = "running"
        else:
            status = "todo"
        out.append({**st, "status": status})
    return out


def _end(s: Any, bid: str, state: str, note: str, did: list[str], events: list[dict], title: str) -> None:
    s.tester_report({"id": bid, "state": state, "note": note[:400]}, BY)
    did.append(f"Tester {title}: {state} ({note})"[:240])
    events.append({"kind": f"tester-{state}", "id": bid, "title": title, "note": note[:300]})
    _remove_worktree(bid, keep_branch=state == "passed")
    if state != "passed":
        _drop_refs(bid)


def advance(s: Any, b: dict[str, Any], now: float, did: list[str], events: list[dict], step_max_s: float) -> None:
    """Move one running Tester run as far as it goes now: collect ended step runs, then fail it, pass it or launch the
    current group's todo steps."""
    bid, title = b["id"], b.get("title") or b["id"]
    wt = worktree(bid)
    if not wt.is_dir():
        _end(s, bid, "failed", "its worktree is gone (the host was cleaned up mid-run)", did, events, title)
        return
    groups = s.parallel_groups(bid)
    results: dict[str, str] = {}
    for st in step_states(b):
        if st["status"] != "running":
            continue
        lp = launch_plan(b, st["id"])
        brief = Path(lp["briefFile"])
        started = brief.stat().st_mtime if brief.exists() else 0
        end = launcher.run_end(lp["name"], started)
        since = _sha(wt, lp["startRef"])
        if end is None:
            if started and now - started > step_max_s:
                launcher._git(wt, "update-ref", ref(bid, "failed", st["id"]), since)
                results[st["id"]] = f"ran for over {int(step_max_s // 3600)} h"
            continue
        code = end.get("exit")
        group = next((g for g in groups if st["id"] in g), [])
        rep = launcher.finish_step(b, st["id"], wt, since, ok=code == 0, siblings=[x for x in group if x != st["id"]],
                                   result="" if code == 0 else f"the run ended with exit {code} ({end.get('kind') or 'crash'})")
        res = rep["steps"][0]
        launcher._git(wt, "update-ref", ref(bid, "done" if res["status"] == "done" else "failed", st["id"]), since)
        results[st["id"]] = res["result"]
        did.append(f"Tester {title}: step {st.get('title') or st['id']} {res['status']}"[:240])
    steps = step_states(b)
    plan = plan_steps(groups, steps)
    num = {x["id"]: i for i, x in enumerate(steps, 1)}
    if plan["state"] in ("blocked", "unsplit"):
        why = "; ".join(f"step {num[x]} failed: {results.get(x) or 'see its run log'}" for x in plan["failed"]) or plan["note"]
        _end(s, bid, "failed", why, did, events, title)
        return
    if plan["state"] == "all-done":
        ahead = launcher._git(wt, "rev-list", "--count", f"{launcher.BASE}..HEAD")[0]
        dirty = len(launcher._git(wt, "status", "--porcelain"))
        note = (f"every step done on {branch(bid)} ({ahead} commit{'' if ahead == '1' else 's'} ahead of main"
                + (f", {dirty} uncommitted file{'' if dirty == 1 else 's'}" if dirty else "") + "); nothing pushed, no PR")
        _end(s, bid, "passed", note, did, events, title)
        return
    for sid in plan["run"]:
        try:
            lp = launch_plan(b, sid)
            run = launcher.start_step(lp)
            did.append(f"Tester {title}: step {num[sid]} started on {lp['model']} as {run['name']}"[:240])
        except (ValueError, RuntimeError, OSError) as e:
            _end(s, bid, "failed", f"step {num[sid]} could not launch: {e}", did, events, title)
            return


def tester_pass(s: Any, now: float, step_max_s: float) -> dict[str, Any]:
    """One Tester pass: every running Tester run moves on, then lane builds start while tester slots are free. Never
    touches the live queue, cap or pause. Returns {did, events, note}."""
    did: list[str] = []
    events: list[dict] = []
    if not has_lane(s):
        return {"did": did, "events": events, "note": "Build Studio has no Tester lane"}
    why = launcher.host_ready()
    if why:
        return {"did": did, "events": events, "note": f"Tester runs need the host: {why}"}
    for b in s.tester():
        if ((b.get("build") or {}).get("tester") or {}).get("state") == "running":
            try:
                advance(s, b, now, did, events, step_max_s)
            except Exception as e:  # noqa: BLE001 — one run's failure never stops the live pipeline or another run
                try:
                    _end(s, b["id"], "failed", f"the Tester run broke: {str(e)[:200]}", did, events, b.get("title") or b["id"])
                except Exception:  # noqa: BLE001
                    did.append(f"Tester {b.get('title') or b['id']}: could not be moved ({str(e)[:160]})")
    for b in s.tester_next(int((s.control().get("tester") or {}).get("room", 0) or 0)):
        title = b.get("title") or b["id"]
        try:
            s.tester_report({"id": b["id"], "state": "running", "note": f"Tester run on Pipeline v1 ({branch(b['id'])}, nothing pushed)"}, BY)
        except Exception as e:  # noqa: BLE001 — refused (the lane filled up, a run already going): it waits
            did.append(f"Tester {title}: waits ({str(getattr(e, 'detail', '') or e)[:160]})")
            continue
        did.append(f"Tester {title}: run started")
        try:
            prepare(b["id"])
            b = {**b, "build": {**(b.get("build") or {}), "tester": {"state": "running"}}}
            advance(s, b, now, did, events, step_max_s)
        except Exception as e:  # noqa: BLE001
            _end(s, b["id"], "failed", f"the run could not start: {str(e)[:200]}", did, events, title)
    going = sum(1 for b in s.tester() if ((b.get("build") or {}).get("tester") or {}).get("state") == "running")
    return {"did": did, "events": events, "note": f"{going} Tester run{'' if going == 1 else 's'} going" if going else "no Tester run going"}
