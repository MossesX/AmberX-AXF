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
- **never live**: it never merges or lands, and it never moves the build's status (contract.json gives the pipeline no
  move into or out of `tester`). It reports only the run: `running`, then `passed` (every step done; its branch goes
  up as a PR against main, `{pr, prUrl}` on the report, the branch is kept on the host, the worktree removed) or
  `failed` (a step failed, ran too long or could not launch), through `build-studio@1.tester_report`.

**What a Tester run may do (PIPELINE.md 2c).** Every step's brief ends with TESTER_POWERS: it may add, edit and remove
Build Studio rules (saying why and which test caused it: `drive.py tester-rule`, build-studio@1.tester_rule), add CI
checks (`finish`: new check or test files and workflow additions pass the files check beyond the step's list), launch
fix builds into the Tester lane (`drive.py tester-fix`, build-studio@1.tester_fix) and open PRs (`prci.open_tester_pr`
on a passed run, never a merge). It **never weakens or deletes a test**: `weakened_tests` fails a step whose diff
deletes a test, check or workflow file, leaves a test with fewer checks, takes lines out of a workflow or raises a
baseline.

Every run is recorded in Build Studio (PIPELINE.md 2d): the start report names what was planted, each step's start and
end goes to `build-studio@1.tester_log` (`record`: what the pipeline did, step moves, the run log, the launcher's
`costUsd`), and the end report carries the PR and its CI dispatch.

Step progress lives in git (the refs above) and the launcher's own session-end lines, never in a data file. Like the
rest of the plugin it starts nothing by itself: `tester_pass()` is called by the driver's pass (server/driver.py), and
a step launches through `launcher.start_step` (the one Popen).
"""
from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from . import launcher, prci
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


# ── what a Tester run may do (PIPELINE.md 2c) ─────────────────────────────────────────────────────────────────────────

DRIVE = "apps/console-web/plugins/pipeline-v1/drive.py"
_TEST_NAME = r"(?:test\.(?:py|mts|mjs|ts)|test_[^/]+\.py|[^/]+_test\.py|[^/]+\.(?:test|spec)\.(?:ts|tsx|js|mjs|mts))"
CI_CHECK_RE = re.compile(rf"^(?:framework/(?:spec|cli)/check-[^/]+|(?:.*/)?{_TEST_NAME})$")   # a CI check or test file
TEST_RE = re.compile(rf"^(?:framework/(?:spec|cli)/check-[^/]+|(?:.*/)?{_TEST_NAME}|(?:.*/)?tests?/[^/]+\.(?:py|ts|tsx|js|mjs|mts))$")
WORKFLOW_RE = re.compile(r"^\.github/workflows/[^/]+\.ya?ml$")
BASELINE_RE = re.compile(r"(?:^|/)[^/]*baseline[^/]*\.json$")
CHECK_LINE_RE = re.compile(r"\b(?:assert\w*|check|expect|ok|equal|strictEqual|deepEqual|deepStrictEqual|fail)\s*\(|^\s*assert\b", re.M)


def powers(bid: str) -> str:
    """The part every Tester step's brief ends with: what the Tester may do and what it never does (PIPELINE.md 2c)."""
    return "\n".join([
        "As the Tester (Build Studio PIPELINE.md 2c) you may, for this build only:",
        f"- Add, edit or remove a Build Studio rule, always saying why and which test caused it: python3 {DRIVE} tester-rule "
        f"'{{\"build\":\"{bid}\",\"op\":\"add\",\"title\":\"...\",\"text\":\"...\",\"why\":\"...\",\"test\":\"<the test or check that caused it>\"}}' "
        "(op edit: \"rule\" and \"patch\"; op remove: \"rule\").",
        "- Add CI checks: new framework/spec/check-* or framework/cli/check-* files, new test files, and new jobs or steps in "
        ".github/workflows may go beyond the files this step lists.",
        f"- Launch a fix build into the Tester lane: python3 {DRIVE} tester-fix "
        f"'{{\"build\":\"{bid}\",\"title\":\"...\",\"steps\":[\"...\"],\"why\":\"...\",\"test\":\"...\"}}'.",
        "- Open a PR: commit your work on this branch; when every step passes, the Tester pushes it and opens the PR against main. "
        "Never merge or land it.",
        "Never weaken or delete a test: deleting a test, check or workflow file, removing checks from a test, taking lines out "
        "of a CI workflow or raising a baseline fails this step.",
    ])


def _diff(wt: Path, since: str) -> list[tuple[str, str]]:
    """(status, path) for every file changed since `since`, renames split into delete + add."""
    out = []
    for line in launcher._git(wt, "diff", "--no-renames", "--name-status", since):
        st, _, path = line.partition("\t")
        out.append((st[:1], path.strip()))
    return out


def _old(wt: Path, since: str, path: str) -> str:
    try:
        return "\n".join(launcher._git(wt, "show", f"{since}:{path}"))
    except RuntimeError:
        return ""


def _now(wt: Path, path: str) -> str:
    f = wt / path
    return f.read_text(errors="replace") if f.is_file() else ""


def weakened_tests(wt: Path, since: str) -> list[str]:
    """How a step's diff weakens or deletes a test, if it does: a deleted test, check, workflow or baseline file; a test
    file with fewer checks (assert / check / expect … lines) than it had; lines taken out of a CI workflow; a baseline
    whose counts went up. Empty = it doesn't."""
    out = []
    for st, path in _diff(Path(wt), since):
        guarded = TEST_RE.match(path) or WORKFLOW_RE.match(path) or BASELINE_RE.search(path)
        if not guarded:
            continue
        if st == "D":
            out.append(f"deletes {path}")
            continue
        if st != "M":
            continue
        old, new = _old(wt, since, path), _now(wt, path)
        if TEST_RE.match(path):
            a, b = len(CHECK_LINE_RE.findall(old)), len(CHECK_LINE_RE.findall(new))
            if b < a:
                out.append(f"{path} has {a - b} fewer check{'' if a - b == 1 else 's'} ({a} → {b})")
        elif WORKFLOW_RE.match(path):
            have = {x.strip() for x in new.splitlines()}
            gone = [x for x in old.splitlines() if x.strip() and x.strip() not in have]
            if gone:
                out.append(f"takes {len(gone)} line{'' if len(gone) == 1 else 's'} out of {path}")
        else:
            a, b = sum(map(int, re.findall(r"-?\d+", old))), sum(map(int, re.findall(r"-?\d+", new)))
            if b > a:
                out.append(f"raises {path} ({a} → {b})")
    return out


def ci_additions(wt: Path, since: str, files: list[str]) -> list[str]:
    """The files among `files` a Tester step may touch beyond its list because they add CI checks: new check or test
    files, and changes to a CI workflow (weakened_tests fails one that takes lines out)."""
    new = {p for st, p in _diff(Path(wt), since) if st == "A"} | set(launcher._git(Path(wt), "ls-files", "--others", "--exclude-standard"))
    return [f for f in files if (f in new and CI_CHECK_RE.match(f)) or (WORKFLOW_RE.match(f) and (Path(wt) / f).is_file())]


def finish(item: dict[str, Any], step_id: str, wt: Path, since: str, ok: bool, result: str, siblings: list[str]) -> dict[str, Any]:
    """A Tester step's report: the live files check (launcher.finish_step), where files that add CI checks may go
    beyond the step's list, then the test guard: a step that weakens or deletes a test fails, naming how."""
    rep = launcher.finish_step(item, step_id, wt, since, ok=ok, siblings=siblings, result=result)
    res = rep["steps"][0]
    if ok and rep["outside"]:
        added = ci_additions(wt, since, rep["outside"])
        rest = [f for f in rep["outside"] if f not in added]
        if rest:
            res["result"] = (f"touched files outside its list: {', '.join(rest[:10])}" + (" …" if len(rest) > 10 else ""))[:500]
        else:
            res["files"] = [*res["files"], *added]
            res["status"], res["result"] = "done", f"changed {len(res['files'])} files, CI checks added: {', '.join(added[:6])}"[:500]
        rep["outside"] = rest
    if res["status"] == "done":
        weak = weakened_tests(wt, since)
        if weak:
            res["status"], res["result"] = "failed", f"weakens or deletes a test: {'; '.join(weak[:6])}"[:500]
    return rep


def launch_plan(item: dict[str, Any], step_id: str) -> dict[str, Any]:
    """What running one step of a Tester run does: the live launch plan's model check and argv, on the Tester run's own
    worktree, brief file, run name and start ref. `prepare` is empty: the run's worktree is made when the run starts."""
    lp = launcher.launch_plan(item, step_id)  # model policy + the step's brief; raises ValueError like the live one
    bid = lp["build"]
    name = run_name(bid, step_id)
    brief = home() / "briefs" / f"{bid}-{step_id}.md"
    argv = ["bash", str(launcher.headless()), "--name", name, "--brief", str(brief), "--log", f"{name}.log",
            "--", "--model", lp["modelId"], *launcher.CLAUDE_ARGS]
    return {**lp, "brief": f"{lp['brief']}\n\n{powers(bid)}".lstrip(), "branch": branch(bid), "worktree": str(worktree(bid)), "briefFile": str(brief), "name": name,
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


def record(s: Any, bid: str, **what: Any) -> None:
    """Add to the record of the build's Tester run (build-studio@1.tester_log, PIPELINE.md 2d): what the pipeline did,
    step moves, run logs, CI, cost. Best effort: an older Build Studio without it, or a refusal, never stops a run."""
    if not hasattr(s, "tester_log"):
        return
    try:
        s.tester_log({"id": bid, **{k: v for k, v in what.items() if v not in (None, "", [], {})}}, BY)
    except Exception:  # noqa: BLE001 — the record is a log; the run goes on without it
        pass


def _end(s: Any, bid: str, state: str, note: str, did: list[str], events: list[dict], title: str, pr: dict | None = None,
         ci: dict | None = None) -> None:
    s.tester_report({"id": bid, "state": state, "note": note[:400], **({"pr": pr["number"], "prUrl": pr["url"]} if pr else {}),
                     **({"ci": ci} if ci else {})}, BY)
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
                record(s, bid, did=f"step {st.get('title') or st['id']} stopped: {results[st['id']]}", logs=[f"{lp['name']}.log"],
                       steps=[{"id": st["id"], "status": "failed", "result": results[st["id"]]}])
            continue
        code = end.get("exit")
        group = next((g for g in groups if st["id"] in g), [])
        rep = finish(b, st["id"], wt, since, ok=code == 0, siblings=[x for x in group if x != st["id"]],
                     result="" if code == 0 else f"the run ended with exit {code} ({end.get('kind') or 'crash'})")
        res = rep["steps"][0]
        launcher._git(wt, "update-ref", ref(bid, "done" if res["status"] == "done" else "failed", st["id"]), since)
        results[st["id"]] = res["result"]
        did.append(f"Tester {title}: step {st.get('title') or st['id']} {res['status']}"[:240])
        cost = end.get("costUsd")
        record(s, bid, did=f"step {st.get('title') or st['id']} {res['status']}: {res['result']}"[:300], logs=[f"{lp['name']}.log"],
               steps=[{"id": st["id"], "status": "done" if res["status"] == "done" else "failed", "result": res["result"]}],
               cost={"usd": cost} if isinstance(cost, (int, float)) and not isinstance(cost, bool) else None)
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
                + (f", {dirty} uncommitted file{'' if dirty == 1 else 's'}" if dirty else "") + ")")
        pr, ci = None, None
        try:
            pr = prci.open_tester_pr(b, wt, home() / "briefs" / f"{bid}-pr.md", note)
            note += f"; {pr['note']}, never merged by the Tester"
            ci = {"state": "dispatched" if pr.get("dispatched") else "not-dispatched", "note": f"CI on {pr.get('branch') or branch(bid)}"}
        except ValueError:
            note += "; nothing to open a PR for"
        except RuntimeError as e:
            note += f"; PR not opened: {str(e)[:160]}"
        _end(s, bid, "passed", note, did, events, title, pr, ci)
        return
    for sid in plan["run"]:
        try:
            lp = launch_plan(b, sid)
            run = launcher.start_step(lp)
            did.append(f"Tester {title}: step {num[sid]} started on {lp['model']} as {run['name']}"[:240])
            record(s, bid, did=f"step {num[sid]} started on {lp['model']} as {run['name']}", logs=[f"{lp['name']}.log"],
                   steps=[{"id": sid, "status": "running"}])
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
            s.tester_report({"id": b["id"], "state": "running", "note": f"Tester run on Pipeline v1 ({branch(b['id'])}, nothing pushed)",
                             "planted": f"{len(b.get('steps') or [])} step{'' if len(b.get('steps') or []) == 1 else 's'} on {branch(b['id'])} off origin/main, "
                                        f"in its own worktree (tester/worktrees/{b['id']})"}, BY)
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
