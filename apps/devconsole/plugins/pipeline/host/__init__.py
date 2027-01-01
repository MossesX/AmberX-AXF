"""The pipeline of the new console (build-pipeline@1), host part: the pieces that move a build.

Brought over from the old console's Pipeline v1 (the server part of its pipeline-v1 plugin, Dec 26 2026) as a copy
of its own: nothing here imports, reads or needs the old console. The pieces are the same and behave the same
(splitter, runner plan, step launch and finish, jam fix, PR, CI watch, fix runs, fix PR and merge, lander, stop, the
lanes); what changed is who they talk to and three faults that are fixed here:

- **Build Studio is reached through the shell only** (`door.ShellStudio`, handed in with `use_studio`): Build Studio's
  commands `build-studio.pipeline.next | running | groups | slots | waits | kills | report` of PIPELINE.md, every
  report carrying the driver's epoch. This module never writes a row and names no other plugin's folder.
- **The retry markers are cleared** (the jam of Dec 25 2026, build p-c13103b7): `stop()` and `land()` clear a build's
  step markers, and a step's first try (`run_step`) clears that step's own, so a stopped build that is sent again
  never reads an old `t3` and waits for a run that was never started (`jam.clear_step`, `jam.clear_build`).
- **A run that is not there is a failed run** (`jam.missing`): a running step whose expected run has no brief, no log
  and no session is read as a failed run and takes the ladder; it is never waited on.
- **A step's file list is a hard fence, and a merged branch is not the step's doing** (`launcher.own_changes`): files
  that changed only because the step merged another branch in (main, usually) are not counted against its list.
- **Steps asked to stop are stopped** (`kill_steps`: Build Studio's `pipeline.kills`, the time cap's Stop and the loop
  check): the run's session is ended and the step reported failed, which takes its normal retry path.
- **The sandbox gate is a switch, off by default** (`land`, the Pipeline setting `sandboxGate`; Brett, Dec 30 2026:
  "I want the sandbox shut off. I don't want to use that as a gate."). Off: a built build lands as soon as CI is green
  on its PR's head commit, with no approval asked, read or written; one he denied before stays denied, and a main that
  still requires the gate's status is said plainly as stuck. On: a built build whose PR waits for Brett's answer in
  the sandbox is parked, not stuck, and so is one whose turn has not come, one on a host where the gate is not
  switched on, and one whose gate cannot be read: a PR whose head commit carries no approval is never merged here.
  One he denied holds the line with his note.

Nothing here starts by itself: `drive.py` (cron on the VPS host, deploy/install-devconsole.sh) calls `driver.drive`
once per lane every two minutes, and only while the pipeline's switch is on (the plugin's `pipeline.switch`).

What each piece does (unchanged from Pipeline v1):

Contract: Build Studio's PIPELINE.md. This plugin provides `build-pipeline@1` (status / accept / recall) and, so far,
only the **splitter**: `split_next()` takes the head of the queue from `build-studio@1.next(1)` (Build Studio's brake
decides: nothing while paused, nothing past the cap), works out the actual files each step that lists none will
change and the steps whose work it needs first (host/splitter.py, the old orchestrator's splitter ported: the paths
its words name, then one quick model pass) and reports those as the steps' files (`filesFrom: "splitter"`) and `after`
with `queued -> splitting`, then asks `build-studio@1.parallel_groups(id)` for the groups (steps that share a file
never share a group, a step after the steps it needs, order kept, a step it still can't place runs alone) and reports
`building` with the groups in the note and the split log (each step's files, why steps run together or apart).
Before that, since Dec 29 2026, the design pass: `splitter.design` has Fable make the build steps from the whole plan,
cut for Build Studio's step slots, and `split_next` reports them with the move to `splitting` (`design`). Build Studio
keeps them beside the plan's own steps and hands them out as the build's steps from then on, so the runner, the
launcher, the jam fix, the PR and the notes files all work on them with no change. When Fable cannot answer, or Build
Studio does not take the steps, the plan's own steps are built as before and that is said loudly: the build's note,
the split log and the driver's event `splitter-fallback` (an alert, drive.py). A build of three or more steps that never
runs two side by side though there is more than one step slot says so the same way, with what ties its steps together
(`splitter.narrow`: the note, the split log, the event `more-slots`); and `idle_slots()` answers when step slots are
free while a step that could start waits for its round (drive.py tells Brett once that has lasted ten minutes and
`split_log_add()` writes it into the split log). `next_steps()` is the runner's plan (host/runner.py):
for a building build (read through `build-studio@1.running()`), which steps run now; it answers and starts nothing.
`launch_plan()` (host/launcher.py) says exactly what launching a step would run (worktree per build off main, the
step's brief, deploy/claude-headless.sh on Opus or Fable only) and starts nothing; `finish_step()` reports a step
done | failed with the files from its worktree's diff, failing a step that touched files outside its list.
`run_step()` launches one step the runner plan says runs now (exactly the launch plan, refused while the brake is on),
reports it running, and `collect()` reports every running step whose headless run has ended (finish_step), and re-runs the ones that crashed or
failed instead of reporting them failed (host/jam.py, the jam fix: three tries, a Fable fix run, one more run);
work a stopped or failed run left finished (committed, its own tests passing) is the step done, a run that died for a
reason that is not the step's is no failed try, and every later try is told why the last one failed, what every try
did, and to go another way or keep the work (host/tries.py, wired in `collect` and host/jam.py);
`fail_blocked()` reports a build failed once a step of it is failed for good, which frees the line.
**One failed try moves the step to a sub build, and the rest lands** (host/subbuild.py, wired in `collect`,
`move_failed`, `open_pr` and host/jam.py; Dec 31 2026): after one failed try the step and every step that needs it
leave the build at once when something is left to land (`_leave`): their runs are stopped with everything they
started, what they changed is taken out of the build and kept on its own branch, and the move is written on the
build's record as the list `moved` ({subId, steps, failedStep, why, branch, texts, tries}; Build Studio makes the sub
build from it, and only Brett queues it: the host never does). The build goes on with the rest through CI and lands
as soon as it is green; it never waits for the sub build. Before its PR is opened the tests of the finished steps
run on what is left (`_second_look`): a finished step whose tests are red without the failed one moves too. Brett
is told once per move (the driver's event `moved`). When everything left needs the failed step, or it was the only
one, the step keeps its tries in its build and only after the last one the build fails (`fail_blocked`, for this
case only). A build with `parentId` is a sub build: it starts from main once the build it came from has landed, with
the unfinished work from `origin.branch` (jam.sub_worktree), its failed step starts on its next try with every
failure so far (jam.start_sub), and it never makes a sub build of a sub build.
A dead login is not a crash: a run that ended on a sign-in failure uses no try; it runs again on the next account the
routing allows for the same model, or the build waits (its note says which account needs a sign-in) and runs again by
itself when the account is back (`_login_dead`, host/jam.py); nothing behind it is failed.

What it never does: write Build Studio's store (it only reports, through `build-studio@1.report`), read the rules table
(every build arrives with its rules and step briefs), name Build Studio's folder, or start anything by itself. There is
no runner, timer, cron or watchdog: a split happens only when someone calls `POST split-next` (or `split_next()`), and
the plugin is off until Brett turns it on; a step launches only from `POST run-step` and a finished one is reported only
from `POST collect`. `open_pr()` (host/prci.py) opens one PR when every step is done (commit, push, gh pr create,
CI dispatched once) and reports building -> testing; `check_ci()` reads that PR's CI and reports testing -> built
(green) or fix-pr (red, naming the failing jobs). `fix_pr()` (host/fixer.py) launches one fix run for a build in
fix-pr on its own branch (attempt n of Build Studio's fixCap; past it the build is reported failed); `collect_fix()`
opens that attempt's own PR stacked on the build's branch and reports it (or the attempt abandoned), and while a fix PR
is open `check_ci()` reads the fix branch's CI; `merge_fix()` merges a green fix PR into the build's branch (gh pr merge
--merge, the build's worktree fast-forwarded, CI dispatched once) and reports it merged, so check_ci reads the build
branch again. `land()` merges a built build's PR into main (built -> landing -> landed, gh pr merge --merge
--match-head-commit, never admin) and removes its worktrees and branches; `give_up()` reports a stuck build failed
when Brett says so (it frees the line; he re-plans it). `stop()` stops a running build Build Studio was asked to pull
back (recall: `stop` on it): its runs stopped, its PRs closed, its branches, worktrees and briefs removed, nothing left
behind, then it reports the build back to planned or pending.

The pieces still only run when called. The **driver** (host/driver.py, run on the VPS host by drive.py from a cron
line that deploy/host.sh installs) calls them in order every two minutes, so a queued build moves on its own; it posts
what each pass did to `POST driver` (kept in memory here) and Build Studio's pipeline status shows it (what is
stuck, what is fixing itself). The hands (git,
gh, headless runs) need the host: in the console container they answer refused with why (launcher.host_ready).

**Lanes** (Build Studio's contract.json → lanes): every piece works on one lane, `live` (the default) or `test`, read from
the body's `lane` (or `use_lane()` in process): `studio()` is build-studio@1 seen through that lane only (its queue,
its running builds, its brake). The test lane is the same real pipeline (real worktrees, headless runs, PRs and CI) in
its own queue, pause and slot, so test builds run while live builds hold the live line; a test build is over at built
(it frees its slot by itself and `land()` refuses it: it never lands on main), unless it was sent with `land: true`
(`testLand`, the happy-path drill): then it lands like a live one. The driver runs one pass per lane.

**GitHub trouble** (Dec 18 2026): a gh error or a refused push never fails a build and never forces anything. The piece
answers `failed` with `github` = the kind of trouble (prci.classify: auth | rate | net | refused | gh) and its own
words; nothing moves, and the next pass tries again from where it stopped (a pushed branch is pushed again as a no-op,
a PR GitHub already made is found and kept, never a second one). The driver holds the line on it with a reason per kind
and says what to do (driver.GITHUB). **A CI run that never starts** (the PR's push started no run and the dispatch was
lost or refused): once no run for the head has started CI_START_S after the PR opened (or after the last dispatch),
check_ci dispatches android.yml again, at most CI_DISPATCHES times, each recorded on the build as `ci.state`
`redispatched <n>` (so it survives passes and shows in the test log); after that it answers failed with `github:
ci-none` and the driver holds the line saying Actions may be off or the workflow disabled. A run that starts later is
read as usual.

**No rounds** (Dec 30 2026): a build that starts now is reported with `noRounds: true` (`split_next`, with the move
to `splitting`) and Build Studio hands it back on the build's record. For such a build `plan_steps` is given the
record (`_rule`): a step starts as soon as every step in its `after` list is finished and a step slot is free, no
group or round is waited for, and every step of a build with more than one step works in a worktree of its own
(`together.apart`), brought in when it ends. `idle_slots()` has nothing to say about it. A build without the mark (one
that was already running) finishes in rounds, with the worktree choice it had.

**Two steps that change the same file anyway** (Dec 27 2026, host/together.py): the splitter's file list is a
forecast, so a step sometimes changes a file it did not name. A step that runs side by side with others works in a
worktree of its own (`run_step`), and `collect` brings each one into the build's branch in the order the runs ended,
comparing what each really changed. Different files, or one file that merges cleanly and still passes the quick
checks: it goes on. A real conflict: the step that finished first is kept, the other runs again on top of it with what
clashed in its brief, counted apart from its tries (`_bring_in`). Nothing is overwritten and nothing dropped: the work
set aside is kept under a ref. The report says in plain words what clashed, which step ran again and what it cost in
time, and the files a step changed beyond the splitter's forecast are told with the step (`beyond`).
"""
from __future__ import annotations

import contextvars
import re
import subprocess
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from . import fixer, hang, jam, launcher, notes, prci, splitter, subbuild, throttle, together, tries
from .runner import left_out, no_rounds, plan_steps

FOLDER = "pipeline"
ADAPTER_ID = "pipeline"
LABEL = "Pipeline"
CAPABILITY = "build-pipeline@1"
_STUDIO: Any = None


def use_studio(s: Any) -> None:
    """Hand the pipeline its Build Studio (drive.py: door.ShellStudio, Build Studio's commands through the shell)."""
    global _STUDIO
    _STUDIO = s


LANES = ("live", "test")
LANE: contextvars.ContextVar[str] = contextvars.ContextVar("pipeline_lane", default="live")


@contextmanager
def use_lane(lane: str) -> Iterator[str]:
    """Every studio() call inside works on this lane (live or test)."""
    if lane not in LANES:
        raise ValueError(f"lane is one of {', '.join(LANES)}")
    tok = LANE.set(lane)
    try:
        yield lane
    finally:
        LANE.reset(tok)


class _Lane:
    """build-studio@1 seen through one lane: the queue, the running builds and the brake are that lane's only."""

    def __init__(self, s: Any, lane: str):
        self._s, self.lane = s, lane

    def next(self, limit: int = 1) -> list[dict]:
        return self._s.next(limit, lane=self.lane)

    def running(self) -> list[dict]:
        return self._s.running(lane=self.lane)

    def control(self) -> dict:
        return self._s.control(lane=self.lane)

    def queued(self) -> list[dict]:
        """The lane's queued builds in queue order, with their steps (their real files are worked out before one is
        taken). [] when this Build Studio can't list them."""
        s = self._s
        if hasattr(s, "queued"):
            return list(s.queued(lane=self.lane) or [])
        if hasattr(s, "state"):
            st = s.state() or {}
            by_id = {it.get("id"): it for it in st.get("items") or []}
            return [by_id[i] for i in st.get("testQueue" if self.lane == "test" else "queue") or [] if i in by_id]
        return []

    def __getattr__(self, name: str) -> Any:
        return getattr(self._s, name)


def raw_studio() -> Any:
    s = _STUDIO
    if s is None or not all(hasattr(s, m) for m in ("next", "running", "report", "parallel_groups", "control")):
        raise RuntimeError("Build Studio is not available (no console was handed to the pipeline)")
    return s


def studio() -> Any:
    """build-studio@1 through the current lane (use_lane; live by default)."""
    return _Lane(raw_studio(), LANE.get())


def _refusal(e: Exception) -> str:
    return str(getattr(e, "detail", "") or e)[:300]


def _no_hands(bid: str | None) -> dict[str, Any] | None:
    """A refusal when this process can't do git / gh / headless work (the console container), else None."""
    why = launcher.host_ready()
    return {"ok": False, "id": bid, "state": "refused", "note": why} if why else None


NO_ROUNDS = {"noRounds": True}   # reported with the move that starts a build: it runs with no rounds (host/runner.py)


def _rule(b: dict[str, Any]) -> dict[str, Any]:
    """The build as runner.plan_steps reads its rule: `noRounds: true` on the record Build Studio hands out, or on its
    `build` part (where Build Studio keeps what the pipeline reported), means no rounds. Any other build (one that was
    already running when the rule landed) finishes in rounds, in the worktrees it chose then. The build carries its
    `moved` list as the host knows it (jam.with_moves): the steps that left for a sub build are not waited for, not
    started and not counted as blocking."""
    b = jam.with_moves(b)
    if not no_rounds(b) and isinstance(b.get("build"), dict) and b["build"].get("noRounds") is True:
        return {**b, "noRounds": True}
    return b


def groups_note(groups: list[list[str]], steps: list[dict]) -> str:
    """'split into 2 groups: [1, 2] then [3]' with step numbers (1-based, the plan's order)."""
    num = {s["id"]: i for i, s in enumerate(steps, 1)}
    parts = ["[" + ", ".join(str(num.get(x, x)) for x in g) + "]" for g in groups]
    return f"split into {len(groups)} group{'' if len(groups) == 1 else 's'}: " + " then ".join(parts) if groups else "no steps to split"


PRESPLIT_MAX = 2   # queued builds whose real files are worked out per pass (each may take one model pass)
_PRESPLIT: dict[str, str] = {}   # build id → its signature after the last work-out left a step unplaced: not asked again until it changes


def work_out_queued(s: Any, by: str, but: str = "") -> list[dict[str, Any]]:
    """Before a build is taken: the real files of the queued builds whose steps list a folder or nothing
    (splitter.needs_files), worked out the same way as at the split and reported to Build Studio (filesFrom splitter),
    so its hold between builds (a queued build waiting on a running one for the same files) compares real files, not
    folders. A step it can't place keeps the plan's list (its folders still hold, to be safe) and the build is not asked
    again until it changes. `but` = the build about to be taken (its split works it out). Nothing while the lane is
    paused. → [{id, title, steps, by, error?, refused?}]"""
    out: list[dict[str, Any]] = []
    try:
        if s.control().get("paused"):
            return out
        queued = s.queued()
    except Exception:  # noqa: BLE001 — Build Studio can't list its queue: the split still works it out at the take
        return out
    repo = launcher.root()
    for it in queued:
        if len(out) >= PRESPLIT_MAX:
            break
        if it.get("id") == but or not it.get("steps") or not splitter.needs_files(it, repo) or _PRESPLIT.get(it.get("id")) == splitter.signature(it):
            continue
        res = splitter.split(it, repo)
        learned(s, it, res, repo)   # what steps like these changed beyond their forecast before
        status = {x["id"]: x.get("status") or "todo" for x in it["steps"]}
        # a list a person named that held a status or notes file is told again without it (still the plan's list)
        # with the splitter's model pick for the step, when it made one (kept at the take, so it is not asked twice)
        rep = [{"id": x["id"], "status": status[x["id"]], "files": x["files"], "filesFrom": "splitter" if x["filled"] else "plan", "after": x["after"], **_pick(x)}
               for x in res["steps"] if x["files"] and (x["filled"] or x.get("notes"))]
        entry: dict[str, Any] = {"id": it["id"], "title": it.get("title", ""), "steps": len(rep), "by": res["by"],
                                 **({"error": res["model"]["error"]} if res["model"].get("error") else {})}
        if rep:
            try:
                s.report({"id": it["id"], "steps": rep}, by)
            except Exception as e:  # noqa: BLE001 — refused: the split works it out again at the take
                entry["refused"] = _refusal(e)
        if sum(1 for r in rep if r["filesFrom"] == "splitter") < sum(1 for x in res["steps"] if x["filled"]) and "refused" not in entry:
            told = {r["id"]: r for r in rep}
            _PRESPLIT[it["id"]] = splitter.signature({**it, "steps": [{**st, **({"files": told[st["id"]]["files"], "filesFrom": told[st["id"]]["filesFrom"]} if st["id"] in told else {})} for st in it["steps"]]})
        out.append(entry)
    return out


def _pick(x: dict[str, Any]) -> dict[str, Any]:
    """The splitter's own model pick for a step, as it is told to Build Studio ({splitModel, splitModelWhy}); nothing
    when a person set the model by hand (it wins as it is) or the splitter could not answer (the word lists decide)."""
    return {"splitModel": x["model"], "splitModelWhy": x.get("modelWhy") or ""} if x.get("modelBy") == "splitter" and x.get("model") else {}


def learned(s: Any, item: dict[str, Any], res: dict[str, Any], repo: Path) -> list[str]:
    """The splitter's forecast, made better by what happened before: for every step the splitter filled, the files
    that steps like it changed beyond their forecast (Build Studio keeps them and hands them out on the step:
    `forecast`, PIPELINE.md §8) are added to its files, so two steps that would meet in such a file are not put side
    by side again. Only files that are in the checkout, never a status or notes file, never for a step whose list is
    the plan's own or still empty. Changes `res` in place. → the split log's lines about it ([] when nothing is known)."""
    got = {st.get("id"): st["forecast"] for st in item.get("steps") or [] if isinstance(st.get("forecast"), dict)}
    num = {st["id"]: i for i, st in enumerate(item.get("steps") or [], 1)}
    lines = []
    for x in res.get("steps") or []:
        k = got.get(x["id"])
        if not isinstance(k, dict) or not x.get("filled") or not x.get("files"):
            continue
        add = [f for f in k.get("files") or [] if isinstance(f, str) and f not in x["files"] and not notes.is_notes(f)
               and not f.startswith("/") and ".." not in f.split("/") and (repo / f).is_file()]
        if not add:
            continue
        x["files"] = [*x["files"], *add]
        like = next((m for m in k.get("like") or [] if isinstance(m, dict)), {})
        lines.append(f"step {num.get(x['id'], x['id'])}: also {', '.join(add[:5])}{' …' if len(add) > 5 else ''}: a step like it "
                     f"({str(like.get('title') or 'an earlier step')[:80]!r}) changed {'it' if len(add) == 1 else 'them'} beyond its forecast before")
    return lines


DESIGN_REFUSED = "were not taken"   # how Build Studio's refusal of a design reads (model.ts applyDesign); any other refusal is about the move


def step_slots(s: Any) -> int:
    """How many step slots there are (Build Studio's brake): what the splitter cuts a build's steps for. 1 when it can't be asked."""
    try:
        return max(1, int((s.step_slots() or {}).get("total") or 1))
    except Exception:  # noqa: BLE001 — a Build Studio that can't say: the design is cut for one slot
        return 1


def _designed(x: dict[str, Any]) -> dict[str, Any]:
    """One of the splitter's build steps as it is reported to Build Studio (report `design`)."""
    return {"id": x["id"], "title": x["title"], "text": x["text"], "files": x["files"], "after": x["after"], "why": x.get("why") or "",
            "minutes": x.get("minutes") or 0, "covers": x["covers"], "modelPick": x.get("modelPick") or "", **_pick(x)}


def split_next(dry_run: bool = False, by: str = "pipeline") -> dict[str, Any]:
    """Take the head of the queue (if the brake allows one) and split it: report splitting, then building with the
    groups. dry_run: work out the groups and report nothing. Returns {ok, took, groups, note, reports}."""
    s = studio()
    nxt = s.next(1)
    # the queued builds it would not take now get their real files first (a folder in a plan's list held them, or a
    # step listing nothing slipped past the hold); when that frees one ahead in line, the take is asked again
    worked = [] if dry_run else work_out_queued(s, by, but=nxt[0]["id"] if nxt else "")
    if any(w["steps"] and "refused" not in w for w in worked):
        nxt = s.next(1)
    if not nxt:
        c = s.control()
        held = c.get("held") or []
        why = f"paused{': ' + c['why'] if c.get('why') else ''}" if c.get("paused") else ("full (cap reached)" if not c.get("room") else
              "; ".join(f"{h['title']!r} held: {h['why']}" for h in held[:3]) if held else "the queue is empty")
        return {"ok": True, "took": None, "note": f"nothing to take: {why}", "control": c, **({"workedOut": worked} if worked else {})}
    item = nxt[0]
    if not item.get("steps"):
        # an empty plan: nothing to build. It is reported failed straight from the queue (never split, never held), so
        # the line moves on and Build Studio shows why
        note = "the plan has no steps: nothing to build (add steps in Build Studio and send it again)"
        out = {"ok": True, "took": item["id"], "title": item.get("title", ""), "state": "failed", "groups": [], "note": note,
               "dryRun": dry_run, "reports": []}
        if dry_run:
            return out
        try:
            r = s.report({"id": item["id"], "status": "failed", "note": note}, by)
        except Exception as e:  # noqa: BLE001
            out.update(ok=False, refused=_refusal(e))
            return out
        out["reports"].append({"status": "failed", "now": (r.get("item") or {}).get("status")})
        return out
    steps = item.get("steps") or []
    # the splitter (host/splitter.py, the old orchestrator's splitter ported): the actual files each step that lists
    # none will change (its words, then one quick model pass for the ones the words can't place) and the steps whose
    # work it needs first (`after`), reported with the splitting move so Build Studio groups the steps by them
    if dry_run:   # nothing reported, no model pass: what the words alone tell, and Build Studio's groups as they are now
        found = splitter.guesses(steps, launcher.root())
        groups = s.parallel_groups(item["id"])
        return {"ok": True, "took": item["id"], "title": item.get("title", ""), "files": {g["id"]: g["files"] for g in found},
                "rules": [r["id"] for r in item.get("rules") or []], "dryRun": True, "reports": [], "groups": groups,
                "note": groups_note(groups, steps)}
    # the design pass first (splitter.design): Fable makes the build steps from the whole plan, cut to fill the step
    # slots. Build Studio keeps them beside the plan's own steps (report `design`) and they are what runs from here on.
    # When Fable cannot answer, or Build Studio does not take the steps, the plan's own steps are built the way of
    # before, and that is said loudly: on the build's note, in the split log and in an alert (`loud`)
    repo = launcher.root()
    slots = step_slots(s)
    plan_n = len(steps)
    d = splitter.design(item, repo, slots, keep=True)
    loud, made, dlog, took_design = d.get("loud"), None, list(d.get("log") or []), False
    if d["by"] == "fable":
        n_made = len(d["steps"])
        at_once = sum(1 for x in d["steps"] if not x["after"])
        try:
            r = s.report({"id": item["id"], "status": "splitting", **NO_ROUNDS,
                          "design": {"slots": slots, "steps": [_designed(x) for x in d["steps"]]},
                          "note": f"the splitter made {n_made} build step{'' if n_made == 1 else 's'} from the plan's {plan_n} step{'' if plan_n == 1 else 's'}"
                                  f" for {slots} slot{'' if slots == 1 else 's'}; {at_once} can start at once"}, by)
            made = [x for x in (r.get("item") or {}).get("buildSteps") or [] if isinstance(x, dict) and x.get("id")]
            took_design = True
        except Exception as e:  # noqa: BLE001
            why = _refusal(e)
            if DESIGN_REFUSED not in why:   # paused, full, a bad move: nothing was taken, the split stops here as before
                return {"ok": False, "took": item["id"], "title": item.get("title", ""), "refused": why, "groups": [], "note": "", "dryRun": False, "reports": [],
                        **({"workedOut": worked} if worked else {})}
            loud = splitter.fallback_note(item, f"Build Studio did not take the build steps: {why}")
            dlog = [loud["note"]]
        if took_design and len(made or []) != n_made:   # an old Build Studio: it moved the build and kept no build steps
            loud = splitter.fallback_note(item, "this Build Studio keeps no build steps (it took the move and left the design out)")
            dlog, made = [loud["note"]], None
    if made:   # the build steps are the steps from here on: their files and waits are told as any step's are
        steps = made
        item = {**item, "steps": steps}
        res = splitter.split(item, repo, keep=True)   # a build step left with no real file is asked about once more
        knew = []
    else:
        res = d["split"] if d.get("split") else splitter.split(item, repo, keep=True)   # real files worked out before the take are kept
        knew = learned(s, item, res, repo)   # what steps like these changed beyond their forecast before
    status = {x["id"]: x.get("status") or "todo" for x in steps}
    filled = [x for x in res["steps"] if x["filled"]]
    # the model the splitter picked for each step goes with it (`splitModel`: it is what runs, unless a person set one
    # by hand); a step it could not answer for is left to Build Studio's word lists
    reported = [{"id": x["id"], "status": status[x["id"]], "after": x["after"], **_pick(x),
                 **({"files": x["files"], "filesFrom": "splitter"} if x["filled"] else
                    {"files": x["files"], "filesFrom": "plan"} if x.get("notes") else {})} for x in res["steps"]]
    out: dict[str, Any] = {"ok": True, "took": item["id"], "title": item.get("title", ""), "files": {x["id"]: x["files"] for x in filled},
                           "after": {x["id"]: x["after"] for x in res["steps"] if x["after"]}, "by": res["by"],
                           "models": {x["id"]: {"model": x.get("model") or "", "by": x.get("modelBy") or "words", "why": x.get("modelWhy") or ""} for x in res["steps"]},
                           "rules": [r["id"] for r in item.get("rules") or []], "dryRun": False, "reports": [],
                           "design": {"by": "fable" if made else "fallback", "steps": len(steps), "from": plan_n, "slots": slots, "asks": d.get("asks", 0),
                                      **({"why": (loud or {}).get("note", "")} if not made else {})},
                           **({"loud": loud} if loud and not made else {}), **({"workedOut": worked} if worked else {})}
    if took_design:
        out["reports"].append({"status": "splitting", "now": "splitting", "design": len(made or [])})
    n = len(steps)
    told = sum(1 for x in filled if x["files"])
    waits = sum(1 for x in res["steps"] if x["after"])
    first = {"id": item["id"], **({} if took_design else {"status": "splitting"}), **NO_ROUNDS, **({"steps": reported} if reported else {}),
             "note": ((loud["note"] + " ") if loud and not made else "")
                     + f"splitting {n} {'build ' if made else ''}step{'' if n == 1 else 's'} by the files they change"
                     + (f" (worked out the files of {told} of them)" if told else "")
                     + (f"; {waits} wait{'s' if waits == 1 else ''} for another step's work" if waits else "")
                     + ("; model pass not used: " + res["model"]["error"][:120] if res["model"].get("error") else "")}
    try:
        r = s.report(first, by)
    except Exception as e:  # noqa: BLE001 — a refused report (409: paused, full, a bad move) stops the split here
        out.update(ok=False, refused=_refusal(e), groups=[], note="")
        return out
    if not took_design:
        out["reports"].append({"status": "splitting", "now": (r.get("item") or {}).get("status")})
    groups = s.parallel_groups(item["id"])
    note = groups_note(groups, steps)
    if made:
        note = f"{len(steps)} build step{'' if len(steps) == 1 else 's'} from the plan's {plan_n}, {len(groups[0]) if groups else 0} start at once; " + note
    elif loud:
        note = f"{splitter.FALLBACK_LOUD}: the plan's own steps are built as they are. " + note
    now_steps = [{**st, **{k: x[k] for k in ("files", "after") if k in x}} for st, x in zip(steps, reported)]
    # three or more steps and never two side by side, with more than one step slot: the build says so with what ties
    # its steps together (its note, the split log) and Brett is told once (the driver's event `more-slots`, drive.py)
    nar = splitter.narrow(groups, [{**st, **({"why": x["why"]} if x.get("why") else {})} for st, x in zip(now_steps, res["steps"])], slots, res)
    if nar:
        note += ". " + nar["note"]
        out["narrow"] = nar
    log = dlog + (nar["lines"] if nar else []) + splitter.explain(groups, now_steps, res) + knew + list(res.get("models") or [])   # who picked the models: Build Studio adds each step's line
    out.update(groups=groups, note=note, log=log)
    try:
        r = s.report({"id": item["id"], "status": "building", "note": note, "split": {"how": "design" if made else res["by"], "lines": log}}, by)
    except Exception as e:  # noqa: BLE001 — the driver finishes a split cut off here on its next pass
        out.update(ok=False, refused=_refusal(e))
        return out
    out["reports"].append({"status": "building", "now": (r.get("item") or {}).get("status")})
    return out


def idle_slots(item_id: str = "") -> dict[str, Any] | None:
    """Free step slots that stay empty while a step that could start is waiting: for one building build, the steps
    still to do in a later round that nothing holds any more (every step whose work they need is finished, and they
    share no file with a step before them that is not finished, in this build or a run of another), while a step slot
    is free for this build beyond what its due round takes. Such a step waits only because rounds run one after
    another. → None, or {id, title, free, total, steps: [{id, n, title, round}], round, running: [n], why}. Answers
    only: nothing is started or reported (the driver lists it; drive.py tells Brett once it has lasted)."""
    s = studio()
    b = _building(s, item_id)
    if b is None:
        return None
    c = s.control()
    sl = c.get("stepSlots")
    if c.get("paused") or not isinstance(sl, dict):
        return None
    if no_rounds(_rule(b)):   # no rounds: a step that could start is in the plan's `run` already, none waits for a round
        return None
    steps = b.get("steps") or []
    groups = s.parallel_groups(b["id"])
    plan = plan_steps(groups, steps)
    if plan["state"] not in ("run", "wait"):
        return None
    mine = s.step_slots(b["id"]) if hasattr(s, "step_slots") else {}
    free = min(int(sl.get("free") or 0), int(mine.get("freeFor", sl.get("free") or 0)) if isinstance(mine, dict) else 0) - len(plan["run"])
    if free <= 0:   # no slot is left over once the due round's own steps have theirs
        return None
    where = {sid: n for n, g in enumerate(groups) for sid in g}
    num = {x["id"]: i for i, x in enumerate(steps, 1)}
    unfinished = [x for x in steps if (x.get("status") or "todo") not in ("done", "skipped")]
    open_ids = {x["id"] for x in unfinished}
    cur = plan["group"] - 1
    could = []
    for x in steps:
        g = where.get(x["id"], -1)
        files = [f for f in x.get("files") or [] if not notes.is_notes(f)]
        if (x.get("status") or "todo") != "todo" or g <= cur or not files or any(a in open_ids for a in x.get("after") or []):
            continue
        before = [o for o in unfinished if where.get(o["id"], -1) < g]
        if any(not [f for f in o.get("files") or [] if not notes.is_notes(f)] or splitter.shared(files, o.get("files")) for o in before):
            continue
        could.append(x)
    if could and hasattr(s, "step_waits"):   # a run on the same files in another build: it could not start either
        try:
            held = {w.get("step") for w in s.step_waits(b["id"], [x["id"] for x in could]) or []}
        except Exception:  # noqa: BLE001 — a Build Studio that can't tell: nothing is claimed
            return None
        could = [x for x in could if x["id"] not in held]
    if not could:
        return None
    running = [num[x] for x in plan["running"]] or [num[x] for x in plan["run"]]
    names = ", ".join(f"step {num[x['id']]} ({str(x.get('title') or x['id'])[:60]!r})" for x in could[:3]) + (f" and {len(could) - 3} more" if len(could) > 3 else "")
    why = (f"{free} of {sl.get('total')} step slot{'' if sl.get('total') == 1 else 's'} {'is' if free == 1 else 'are'} free and {names} could start: "
           f"every step whose work {'it needs' if len(could) == 1 else 'they need'} is finished and no unfinished step before {'it' if len(could) == 1 else 'them'} changes the same files. "
           f"{'It waits' if len(could) == 1 else 'They wait'} only because round {plan['group']} (step {', '.join(str(r) for r in running)}) is not over yet")
    return {"id": b["id"], "title": b.get("title", ""), "free": free, "total": sl.get("total"), "round": plan["group"], "running": running,
            "steps": [{"id": x["id"], "n": num[x["id"]], "title": x.get("title") or "", "round": where[x["id"]] + 1} for x in could], "why": why}


MODEL_LINE = re.compile(r"^(?:step \d+ model: |re-split )")   # the lines Build Studio writes into a split log itself (it writes them again)
SPLIT_LINES = 120                                                # what Build Studio keeps of a split log


def split_log_add(item_id: str, lines: list[str], by: str = "pipeline") -> dict[str, Any]:
    """Add lines to a build's split log after the split (what was found out later: slots that stayed empty). The log
    is Build Studio's (`build.split`): the lines it holds are read from the build as it is handed out and reported
    again with the new ones at the end; a line already there is not added twice. → {ok, id, added, refused?}"""
    s = studio()
    b = next((x for x in s.running() if x.get("id") == item_id), None)
    if b is None:
        return {"ok": False, "id": item_id, "added": 0, "note": f"{item_id} is not in the pipeline"}
    sp = (b.get("build") or {}).get("split") or {}
    old = [ln for ln in sp.get("lines") or [] if isinstance(ln, str) and not MODEL_LINE.match(ln)]
    new = [str(ln)[:300] for ln in lines if str(ln)[:300] not in old]
    if not new:
        return {"ok": True, "id": item_id, "added": 0}
    try:
        s.report({"id": item_id, "split": {"how": sp.get("how") or "", "lines": [*old[:max(0, SPLIT_LINES - len(new) - len(b.get("steps") or []))], *new]}}, by)
    except Exception as e:  # noqa: BLE001 — refused: answered, the alert still tells it
        return {"ok": False, "id": item_id, "added": 0, "refused": _refusal(e)}
    return {"ok": True, "id": item_id, "added": len(new)}


def next_steps(item_id: str = "") -> dict[str, Any]:
    """The runner's plan for one building build (by id, else the first one building): which steps run now, which are
    running or failed, or whether every step is done (runner.plan_steps). Answers only: starts and reports nothing."""
    s = studio()
    b = _building(s, item_id)
    if b is None:
        return {"ok": True, "id": item_id or None, "state": "none",
                "note": f"{item_id} is not building" if item_id else "no build is building"}
    steps = b.get("steps") or []
    plan = plan_steps(s.parallel_groups(b["id"]), steps, _rule(b))
    briefs = {x["id"]: x.get("brief", "") for x in steps}
    return {"ok": True, "id": b["id"], "title": b.get("title", ""), **plan, "noRounds": no_rounds(_rule(b)),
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
        plan = plan_steps(s.parallel_groups(b["id"]), b.get("steps") or [], _rule(b))
        if not plan["run"]:
            return {"ok": True, "id": b["id"], "state": plan["state"], "note": plan["note"]}
        step_id = plan["run"][0]
    try:
        return {"ok": True, "id": b["id"], "state": "plan", **launcher.launch_plan(b, step_id)}
    except ValueError as e:
        return {"ok": False, "id": b["id"], "state": "refused", "note": str(e)}


def finish_step(item_id: str, step_id: str, since: str, ok: bool = True, result: str = "", dry_run: bool = False,
                by: str = "pipeline") -> dict[str, Any]:
    """Report one finished step from its build's worktree (launcher.finish_step: done | failed, result, files; files
    outside its list fail it). The worktree is always the build's own (never taken from the caller)."""
    s = studio()
    b = _building(s, item_id) if item_id else None
    if b is None:
        return {"ok": False, "state": "none", "note": f"{item_id or '(no id)'} is not building"}
    group = next((g for g in s.parallel_groups(b["id"]) if step_id in g), [])
    wt = together.place(b["id"], step_id)   # its own worktree when it runs side by side, else the build's
    if not wt.is_dir():
        return {"ok": False, "id": b["id"], "state": "none", "note": f"{b['id']} has no worktree yet"}
    try:
        rep = launcher.finish_step(b, step_id, wt, since, ok=ok, result=result, siblings=[x for x in group if x != step_id])
    except (ValueError, RuntimeError) as e:
        return {"ok": False, "id": b["id"], "state": "refused", "note": str(e)}
    outside, merged, noted, beyond = rep.pop("outside"), rep.pop("merged", []), rep.pop(launcher.NOTES_TOO, []), rep.pop("beyond", [])
    if beyond and rep["steps"][0]["status"] == "done" and getattr(s, "keeps_clashes", False):
        rep["steps"][0]["beyond"] = beyond   # kept by Build Studio: the next split of a similar step knows better
    out = {"ok": True, "id": b["id"], "report": rep, "outside": outside, "merged": merged, "notes": noted, "beyond": beyond, "dryRun": dry_run}
    if not dry_run:
        try:
            s.report(rep, by)
        except Exception as e:  # noqa: BLE001 — a refused report is answered, not raised
            out.update(ok=False, refused=_refusal(e))
    return out


def _needs(accounts: list[str], out: dict[str, dict[str, str]] | None = None) -> str:
    return jam.say(accounts, out)


def _kinds(g: dict[str, Any]) -> dict[str, str]:
    """{account: auth | usage} for the accounts an account_for answer says are out."""
    return {a: (g.get("out") or {}).get(a, {}).get("kind") or "auth" for a in g.get("needs") or []}


def _login_dead(wt: Path, plan: dict[str, Any], end: dict[str, Any], paused: bool) -> dict[str, Any] | None:
    """A run that ended with its account out (jam.account_out): a dead login, or a usage limit (5-hour, weekly, a
    model's own, out of credit), handled: the account is marked out (a limit until its real reset), no try is counted,
    and the same run starts again on the next account the routing allows for its model, or it waits. Never a spin: a
    run is not started again on the account that just hit its limit (jam.too_soon). None = the run ended on something
    else. Returns {state: again | wait | paused | held, account, accounts: [who is out], kinds: {account: auth | usage},
    note, on?: the account it runs on now, kind?: moved (another account) | probe (the same one, its time out being over)}."""
    hit = jam.account_out(wt, plan["name"], end)
    if not hit:
        return None
    acct, kind = hit["account"], hit["kind"]
    g = jam.account_for(plan["modelId"])
    if acct not in g["needs"] and jam.mark_out(acct, end, wt / f"{plan['name']}.log", kind=kind):
        g = jam.account_for(plan["modelId"])
    outs = {**g.get("out", {})}
    outs.setdefault(acct, {"kind": kind, "until": "", "reason": ""})
    soon = g["go"] and jam.too_soon(acct, g["account"], end, kind)
    out = {"account": acct, "accounts": [acct] if g["go"] else (g["needs"] or [acct]), "kinds": {a: outs.get(a, {}).get("kind") or "auth" for a in ([acct] if g["go"] else (g["needs"] or [acct]))}}
    back = "it runs again by itself when the account is back" if kind == "auth" else "it runs again by itself on the first account free for its model, or when the limit resets"
    if not g["go"] or soon:
        why = "its login ended and can't renew itself" if kind == "auth" else "it hit its usage limit"
        tail = f"{g['why']}" + ("; the routing gave back the account that just hit its limit, so it is not started again yet" if soon else "")
        return {**out, "state": "wait", "note": f"waiting for an account: {_needs(out['accounts'], outs)} ({why}; {tail}). No try was used; {back}"}
    if paused:
        return {**out, "state": "paused", "note": f"{_needs([acct], outs)}; it runs again on another account once the pipeline is resumed"}
    try:
        jam.again(plan, end)
    except (RuntimeError, OSError, ValueError) as e:
        return {**out, "state": "held", "note": f"{_needs([acct], outs)}; the run could not start again, trying on the next pass: {str(e)[:200]}"}
    on = g["account"]
    again_note = f"trying {acct} again, its login was dead" if kind == "auth" else f"trying {acct} again, its limit has reset"
    return {**out, "state": "again", "on": on, "kind": "probe" if on in ("", acct) else "moved", "note": (again_note if on in ("", acct) else f"running again on {on}: {_needs([acct], outs)}") + " (no try was used)"}


SLOTS_TAKEN = "every step slot is taken"   # how Build Studio refuses a step start with no free step slot


FILES_TAKEN = "a step on the same files is running or due first"   # how Build Studio refuses a step start that shares files


def _files_busy(s: Any, bid: str, step_id: str) -> dict[str, Any] | None:
    """Never two step runs on the same file at once (Build Studio's step_waits): None when the step may start (or this
    Build Studio can't tell), else the answer that says it waits its turn: a run on the same files is going, or due
    first in a build ahead of it. Never a failure, no try used: it starts on a later pass, once that run is over."""
    if not hasattr(s, "step_waits"):
        return None
    w = s.step_waits(bid, [step_id])
    if not w:
        return None
    on = w[0].get("waitingOn") or []
    what = ", ".join(f"{x.get('stepTitle') or x.get('step')!r} of {x.get('title')!r} ({x.get('status')})" for x in on[:3])
    return {"ok": True, "id": bid, "step": step_id, "state": "files", "waitingOn": on,
            "note": f"{FILES_TAKEN}: waits for {what} on {', '.join(sorted({f for x in on for f in x.get('files') or []})[:3])}; it starts once that run is over"}


SLOTS_AHEAD = "the free step slots go to builds ahead in line first"   # how Build Studio refuses a later build's step past what is left


def _slots_full(c: dict[str, Any], bid: str, step_id: str, s: Any = None) -> dict[str, Any] | None:
    """The step slots (Build Studio's brake → stepSlots: step runs at once across every build, both lanes): None when
    a slot is free for this build (or this Build Studio has no step slots), else the answer that says the step waits
    its turn. The first build in line gets slots first: a later build takes only the slots left once the builds ahead
    of it have started their due steps (Build Studio's step_slots(id) → freeFor). Never a failure, never a stuck build:
    the step starts on a later pass, once a run anywhere ends or the builds ahead have theirs."""
    sl = c.get("stepSlots")
    if not isinstance(sl, dict):
        return None
    if int(sl.get("free", 1)) <= 0:
        return {"ok": True, "id": bid, "step": step_id, "state": "slots",
                "note": f"{SLOTS_TAKEN} ({sl.get('used')} of {sl.get('total')} step runs going); it starts once a slot is free"}
    mine = s.step_slots(bid) if s is not None and hasattr(s, "step_slots") else {}
    if not isinstance(mine, dict) or int(mine.get("freeFor", 1)) > 0:
        return None
    ahead = ", ".join(f"{a.get('title')!r} ({a.get('due')})" for a in (mine.get("ahead") or [])[:3])
    return {"ok": True, "id": bid, "step": step_id, "state": "slots", "ahead": mine.get("ahead") or [],
            "note": f"{SLOTS_AHEAD}: {mine.get('free')} free, kept for {ahead}; it starts once a slot is left over"}


def run_step(item_id: str = "", step_id: str = "", by: str = "pipeline") -> dict[str, Any]:
    """Launch one step: only one the runner plan says runs now (default its first), never while the brake is on. Reports
    the step running first (a refused report starts nothing), then runs the launch plan; a launch that fails is reported
    failed. A step starts only in a free step slot (Build Studio's stepSlots, across every build; the first build in line
    gets slots first, a later one takes what is left): with none free for it it answers state `slots` and starts
    nothing (no try used, nothing reported; it starts on a later pass). Never two runs on
    the same file at once: while a step on the same files runs (any build) or is due first in a build ahead (Build
    Studio's step_waits) it answers state `files` the same way. Returns {ok, id, step, state: started | slots | files |
    refused | none | <plan state>, since, name, model}."""
    s = studio()
    b = _building(s, item_id)
    if b is None:
        return {"ok": True, "state": "none", "note": f"{item_id} is not building" if item_id else "no build is building"}
    c = s.control()
    if c.get("paused"):
        return {"ok": False, "id": b["id"], "state": "refused", "note": f"paused{': ' + c['why'] if c.get('why') else ''}: no step starts"}
    if (nh := _no_hands(b["id"])):
        return nh
    plan = plan_steps(s.parallel_groups(b["id"]), b.get("steps") or [], _rule(b))
    if not plan["run"]:
        return {"ok": True, "id": b["id"], "state": plan["state"], "note": plan["note"]}
    step_id = step_id or plan["run"][0]
    if step_id not in plan["run"]:
        return {"ok": False, "id": b["id"], "state": "refused", "note": f"{step_id} does not run now ({plan['note']})"}
    if (full := _slots_full(c, b["id"], step_id, s)):
        return full
    if (busy := _files_busy(s, b["id"], step_id)):
        return busy
    sub = jam.is_sub(b)
    if sub:
        # a sub build starts from main once the build it came from has landed: while that one is still in the
        # pipeline nothing of this one starts. Then its worktree is made off main, with the unfinished work merged in
        if any(x.get("id") == b.get("parentId") for x in s.running()):
            return {"ok": True, "id": b["id"], "step": step_id, "state": "parent",
                    "note": f"a sub build starts from main once the build it came from ({b['parentId']}) has landed; it waits for that"}
        try:
            made = jam.sub_worktree(b)
        except (RuntimeError, OSError, ValueError, subprocess.TimeoutExpired) as e:
            return {"ok": False, "id": b["id"], "step": step_id, "state": "failed", "note": f"the sub build's worktree could not be made, trying again on the next pass: {str(e)[:200]}"}
        if made.get("note"):
            try:
                s.report({"id": b["id"], "note": made["note"][:400]}, by)
            except Exception:  # noqa: BLE001 — the step's brief says where the work is either way
                pass
    # a worktree of its own (host/together.py): every step of a no-rounds build with more than one step, since another
    # may start beside it at any moment; in rounds, a step whose round holds another step
    side = together.apart(b, next((g for g in s.parallel_groups(b["id"]) if step_id in g), []), no_rounds(_rule(b)))
    if together.clashes(step_id):   # a step that is to do starts from a first try: an earlier trip's clash re-runs are not this one's
        together.clear_step(b["id"], step_id)
    try:
        lp = launcher.launch_plan(b, step_id, apart=side)   # side by side: a worktree of its own (host/together.py)
        if sub:
            lp = {**lp, "brief": jam.with_origin(b, lp["brief"])}
    except ValueError as e:
        # bad input (a model the policy refuses, no brief): no run starts and no try is used; the step is failed with
        # the reason, so the next pass reports the build failed (fail_blocked) and the line moves on
        note = f"refused before it started: {e}. No run started, no try used"
        try:
            s.report({"id": b["id"], "steps": [{"id": step_id, "status": "failed", "result": note[:500]}]}, by)
        except Exception as e2:  # noqa: BLE001 — refused report: answered, tried again next pass
            return {"ok": False, "id": b["id"], "state": "refused", "note": f"{e}; {_refusal(e2)}"}
        return {"ok": True, "id": b["id"], "step": step_id, "state": "failed", "bad": True, "note": note}
    g = jam.account_for(lp["modelId"])
    if not g["go"]:  # the account it would land on needs a sign-in: nothing starts, nothing fails, it waits
        note = f"waiting for an account: {_needs(g['needs'], g.get('out'))} ({g['why']}). It starts by itself when the account is back"
        if next((x.get("result") or "" for x in b.get("steps") or [] if x["id"] == step_id), "") != note[:500]:
            try:
                s.report({"id": b["id"], "note": note, "steps": [{"id": step_id, "status": "todo", "result": note[:500]}]}, by)
            except Exception:  # noqa: BLE001 — the answer says it either way
                pass
        return {"ok": True, "id": b["id"], "step": step_id, "state": "account", "accounts": g["needs"], "kinds": _kinds(g), "note": note}
    # a sub build's failed step starts on its next try (tries 2 and 3 on Fable, the fix run and the run after it are
    # taken here), with every failure so far; every other step, and every step of any other build, on its first
    stage = jam.sub_stage(b, step_id) if sub else jam.STAGES[0]
    if stage is None:   # every try was used before it came here: the sub build fails and says why
        note = subbuild.last_word({"tries": jam.origin(b).get("tries") or [], "why": jam.origin(b).get("why")})
        try:
            s.report({"id": b["id"], "steps": [{"id": step_id, "status": "failed", "result": note[:500], "tries": jam.origin(b).get("tries") or []}]}, by)
        except Exception as e2:  # noqa: BLE001
            return {"ok": False, "id": b["id"], "state": "refused", "note": _refusal(e2)}
        return {"ok": True, "id": b["id"], "step": step_id, "state": "failed", "note": note}
    first = stage == jam.STAGES[0]
    model = lp["model"] if first else jam.MODEL
    if not first:
        g2 = jam.account_for(launcher.policy()["ids"][jam.MODEL])
        if not g2["go"]:
            return {"ok": True, "id": b["id"], "step": step_id, "state": "account", "accounts": g2["needs"], "kinds": _kinds(g2),
                    "note": f"waiting for an account: {_needs(g2['needs'], g2.get('out'))} ({g2['why']}). It starts by itself when the account is back"}
    started_as = lp["name"] if first else jam.run_name(lp["name"], stage)
    try:
        s.report({"id": b["id"], "steps": [{"id": step_id, "status": "running", "result": f"{jam.label(stage)}: started on {model} as {started_as}"
                                            + ("" if first else " (the first try failed in the build this sub build came from)")}]}, by)
    except Exception as e:  # noqa: BLE001 — refused: nothing starts
        if _refusal(e).startswith((SLOTS_TAKEN, SLOTS_AHEAD)):   # another run took the last slot first, or a build ahead gets it: the step waits its turn
            return {"ok": True, "id": b["id"], "step": step_id, "state": "slots", "note": _refusal(e)}
        if _refusal(e).startswith(FILES_TAKEN):   # another run started on the same files first: the step waits its turn
            return {"ok": True, "id": b["id"], "step": step_id, "state": "files", "note": _refusal(e)}
        return {"ok": False, "id": b["id"], "state": "refused", "note": _refusal(e)}
    jam.clear_step(step_id)   # a first try: whatever an earlier, stopped trip of this step left behind is not this run's
    jam.clear_tries(Path(lp["worktree"]), lp["name"])   # nor are the tries it wrote down
    lp = {**lp, "brief": jam.with_tests(lp["brief"])}   # every run is told: tests in the foreground with a time limit, never end on "still running"
    try:
        run = launcher.start_step(lp) if first else jam.start_sub(b, step_id, stage, apart=side, library=fix_library(b) if stage == "fix" else "")
    except (RuntimeError, OSError, ValueError) as e:
        # jam fix: a launch that failed is tried again on the next pass, and reported failed only after the third
        n = jam.launch_try(next((x.get("result") or "" for x in b.get("steps") or [] if x["id"] == step_id), ""))
        last = n >= jam.TRIES
        note = f"launch failed (try {n} of {jam.TRIES}){'' if last else ', trying again on the next pass'}: {e}"
        s.report({"id": b["id"], "steps": [{"id": step_id, "status": "failed" if last else "todo", "result": note[:500]}]}, by)
        return {"ok": True, "id": b["id"], "step": step_id, "state": "failed" if last else "retry", "try": n, "note": note}
    return {"ok": True, "id": b["id"], "step": step_id, "state": "started", "model": model, "branch": lp["branch"], **({} if first else {"stage": stage, "try": jam.label(stage)}),
            "since": run["since"], "name": run["name"], "note": f"started {run['name']} on {model} in {run.get('worktree') or lp['worktree']}"}


def collect(item_id: str = "", by: str = "pipeline") -> dict[str, Any]:
    """Report every running step (of one build, else every building build) whose headless run has ended, and re-run
    the ones that did not make it (host/jam.py, the jam fix). A run that ended 0 with a clean diff is reported done
    (finish_step). One that crashed or failed is not reported failed: the step re-runs in a fresh session on Fable with
    the failure and the last log tail (tries 2 and 3), then a Fable fix run, then one more run; only when that one fails
    too is the step reported failed. While it is being re-run the step stays running and its result says the try.
    While paused nothing is re-run (the step waits). A run that is dead (host/hang.py: no output, no file written in its
    worktree and no processor time used by it or anything it started, all three for jam.HANG_S; the time the pipeline
    is paused, the run waits for an account or the server is busy never counts) is stopped with everything it started
    and read as a failed run, so it takes the same ladder and never holds the line (its entry carries `hung` = what was
    stopped; the step's line says how long it was silent, what it was doing last and that it was stopped). The same
    look is made by the pass's own timer while the pass is busy (`watch_hangs`); a stop it made is read here from the
    run's log. A run that ended its turn well while its own tests go on is waited for (its entry carries `tests`), up
    to hang.TESTS_MAX_S; no try is counted, and what is still going then is stopped before the run is read.
    Before a run counts as a failed try, what it left is looked at (host/tries.py `left`): work that is committed and
    whose own tests pass is the step done (`took` on its entry says so) and nothing is built again. How it ended is
    sorted (`tries.sort_end`): a run stopped from outside (a server restart) runs the same stage again, no try counted
    (`restart` on its entry; jam.RESTARTS in a row at the most). Every try that stopped is written down in the step's
    worktree (jam.keep_try) and goes on the step's record as `tries`: [{"n", "did", "stopped", "next"}], with the
    step's line for each on the entry (`lines`); the next try's brief is built from them (jam.try_brief). A run that ended on a dead login uses no try: the same stage runs
    again on another account, or waits for one (`accounts` / `account` on its entry say who needs a sign-in). A running step with no start ref here was not launched by this
    plugin and is left alone. Returns {ok, finished: [...], retried: [...], waiting: [...]}."""
    s = studio()
    builds = [b for b in s.running() if b.get("status") == "building" and (not item_id or b["id"] == item_id)]
    finished, retried, waiting, requeued, moved_out = [], [], [], [], []
    paused = bool(s.control().get("paused")) if builds else False
    for b in builds:
        wt = launcher.data_dir() / "worktrees" / b["id"]
        # a move that was cut off in the middle (a stop, a restart) is finished or undone first, never left half, and
        # a move Build Studio does not have yet is told again; the steps that left are not collected and not waited for
        b, told_now = _settle(s, b, by)
        moved_out += told_now
        for st in _by_end(b, wt):   # in the order the runs ended: the step that finished first is brought in first
            if st["id"] in left_out(b.get("steps") or [], b):
                continue   # it left with a step that failed earlier in this pass
            since = launcher.started(wt, st["id"]) if wt.is_dir() else ""
            if not since:
                # reported running, but nothing of a run is here (the pass that started it was cut off between the
                # report and the launch: a restart): it goes back to todo and starts on the next round. A running
                # step that has anything of a run (a brief, a log, a session) and no start commit is left alone.
                try:
                    lp0 = launcher.launch_plan(b, st["id"])
                except ValueError:
                    continue
                if not paused and launcher.run_end(lp0["name"], 0) is None and jam.missing(Path(lp0["worktree"]), lp0["name"], Path(lp0["briefFile"])):
                    note = "its run was never started (the pass that reported it was cut off); it starts again"
                    try:
                        s.report({"id": b["id"], "steps": [{"id": st["id"], "status": "todo", "result": note}]}, by)
                        requeued.append({"id": b["id"], "step": st["id"], "note": note})
                    except Exception:  # noqa: BLE001 — asked again on the next pass
                        pass
                continue
            lp = launcher.launch_plan(b, st["id"])
            swt = Path(lp["worktree"])   # where its run works: its own worktree when it runs side by side, else the build's
            stage = jam.stage_of(wt, st["id"])
            name, brief = jam.run_name(lp["name"], stage), jam.brief_file(lp["briefFile"], stage)
            dropped = []
            # a marker for a run that was never started (no brief, no log, no session: a build stopped after a retry
            # and sent again) is taken back, and the stage before it is the one that is read
            while stage != jam.STAGES[0] and launcher.run_end(name, 0) is None and jam.missing(swt, name, brief):
                jam.drop_stage(wt, st["id"], stage)
                dropped.append(stage)
                stage = jam.STAGES[jam.STAGES.index(stage) - 1]
                name, brief = jam.run_name(lp["name"], stage), jam.brief_file(lp["briefFile"], stage)
            here = {"id": b["id"], "step": st["id"], "name": name, "stage": stage, "try": jam.label(stage), **({"dropped": dropped} if dropped else {})}
            launched = brief.stat().st_mtime if brief.exists() else 0
            end = launcher.run_end(name, launched)
            if end is None and jam.missing(swt, name, brief):
                # the step's own run is not there at all: read as a failed run (it takes the ladder), never waited on
                end = {"exit": jam.MISSING_EXIT, "kind": "missing",
                       "note": "the run this step was waiting on was never started (no brief, no log and no session)"}
            run = hang.Run(name, swt, launched)
            with _HANG_LOCK:   # the pass's timer (watch_hangs) never looks at, or stops, this run at the same moment
                hung = "" if end is not None and end.get("kind") == "missing" else jam.hung_note(swt, name, launched)
                if hung and not (end is not None and end.get("exit") == 0):
                    # the hang check stopped it (this pass's timer, or a pass before): read as a failed run
                    _WATCH.pop(name, None)
                    end = {"exit": jam.HUNG_EXIT, "kind": "hung", "stopped": "stopped by the hang check", "note": hung}
                elif end is None:
                    on = jam.waits_on(st.get("result") or "", launched)
                    held = "paused" if paused else "account" if on else "throttled" if throttle.ACTIVE else ""   # time that never counts
                    res = hang.check(run, jam.HANG_S, held)
                    if res["verdict"] != "stop":
                        _WATCH[name] = {"run": run, "held": "" if held == "throttled" else held}
                        waiting.append({**here, "quietS": int(res["silentS"]), "doing": res.get("doing") or "", "why": st.get("result") or "",
                                        **({"throttled": True} if throttle.ACTIVE else {}),
                                        **({"accounts": [on["account"]], "account": on["state"], "kinds": {on["account"]: on.get("kind") or "auth"}} if on else {})})
                        continue
                    # a dead run is stopped with everything it started, never waited on: it takes the jam-fix ladder
                    end = _hang_stop(run, res)
                elif end.get("kind") != "missing":
                    # the run ended its turn; what it left going (its own tests) is not a dead run and not a failed try
                    _WATCH.pop(name, None)
                    res = hang.check(run, jam.HANG_S, "paused" if paused else "throttled" if throttle.ACTIVE else "",
                                     ended_at=launcher._at(end.get("at")) or time.time(), tests_max=hang.TESTS_MAX_S)
                    if res["verdict"] == "tests" and end.get("exit") == 0:
                        waiting.append({**here, "quietS": 0, "tests": True, "doing": res.get("doing") or "", "why": res["why"]})
                        continue
                    if res["verdict"] in ("tests", "over"):   # past its limit, or the run itself failed: they are stopped, the run is read as it ended
                        left = hang.stop(run, only_loose=True)
                        here["left"] = hang.line(res, left) if res["verdict"] == "over" else f"the run ended with exit {end.get('exit')} and what it left going was stopped ({left['text']})"
                    hang.forget(run)
            code = end.get("exit")
            # how the run ended (host/tries.py): the step's own failure, or a reason that is not the step's
            srt = tries.sort_end(swt, name, end) if code else {"own": True, "kind": "step", "why": ""}
            dl = _login_dead(swt, jam.stage_plan(b, st["id"], stage, since), end, paused) if srt["kind"] in ("sign-in", "usage") else None
            if dl:  # a dead login is not a crash: no try is counted, the same stage runs again or waits for an account
                acc = {"accounts": dl["accounts"], "kinds": dl.get("kinds") or {}, "account": dl.get("kind") or dl["state"]}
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
            if end.get("kind") == "hung":
                here["hung"] = end["stopped"]
            # before a run counts as a failed try (it ended badly, the hang check stopped it, it ended with its tests
            # still going), what it left is looked at: work that is committed and whose own tests pass is the step
            # done, and nothing is built again. Not while paused (the look runs the tests: once, when it may go on)
            work, took = None, ""
            if code and stage != "fix" and not paused and end.get("kind") != "missing":
                work = tries.left(swt, since, files=(list(st.get("files") or []) or None) if swt == wt else None, timeout_s=jam.LEFT_TEST_S)
                if work["done"]:
                    took = (f"{'the hang check stopped the run' if end.get('kind') == 'hung' else f'the run ended with exit {code}'}, "
                            f"but {work['why']}: taken as done, nothing is built again")
                    here["took"] = took
            prev = jam.STAGES[jam.STAGES.index(stage) - 1] if stage != jam.STAGES[0] else ""
            if not took and srt["kind"] == "restart" and jam.restarts(st.get("result") or "") < jam.RESTARTS:
                # stopped from outside (a server or service restart): not the step's, no try is counted, the same
                # stage runs again; never a spin (after jam.RESTARTS in a row it is read as a failed try)
                if paused:
                    waiting.append({**here, "held": "paused", "why": srt["why"]})
                    continue
                n = jam.restarts(st.get("result") or "") + 1
                note = f"{jam.label(stage)}{'' if stage == 't1' else ' on ' + jam.MODEL}: {srt['why']}; started again, no try was used (restart {n} of {jam.RESTARTS})"
                try:
                    jam.again(jam.stage_plan(b, st["id"], stage, since), end)
                except (RuntimeError, OSError, ValueError) as e:
                    waiting.append({**here, "held": f"the run could not start again, trying on the next pass: {str(e)[:200]}", "why": srt["why"]})
                    continue
                out = {**here, "exit": code, "restart": n, "why": note, "note": note}
                try:
                    s.report({"id": b["id"], "note": note[:400], "steps": [{"id": st["id"], "status": "running", "result": note[:500], **_tries(swt, lp["name"], prev)}]}, by)
                except Exception as e:  # noqa: BLE001
                    out.update(refused=_refusal(e))
                retried.append(out)
                continue
            ok = code == 0 or bool(took)
            if stage != "fix":
                r = finish_step(b["id"], st["id"], since, ok=ok, result="" if ok else end.get("note") or f"the run ended with exit {code} ({end.get('kind') or 'crash'})", dry_run=True, by=by)
                rep = r.get("report") or {"id": b["id"], "steps": [{"id": st["id"], "status": "failed", "result": r.get("note") or "the step could not be read"}]}
                sr = rep["steps"][0]
                if took and sr["status"] == "done":
                    sr["result"] = f"{sr['result']} ({took})"
                if sr["status"] == "done" and swt != wt:
                    # a step that ran side by side: its work is brought into the build's branch, and what it really
                    # changed is compared with what is there (host/together.py). A real conflict keeps the step that
                    # finished first and runs this one again on top of it; nothing is overwritten, nothing dropped
                    got = _bring_in(s, b, st, since, end, here, rep, paused, by)
                    if got:
                        (retried if got[0] == "retried" else finished if got[0] == "finished" else waiting).append(got[1])
                        continue
                if sr["status"] != "done" and not paused:
                    # one failed try is enough: when something is left to land, the step and every step that needs it
                    # leave the build at once for a sub build, and the build goes on with the rest. When everything
                    # left needs it, or it was the only one (or this is a sub build), it keeps its tries here
                    jam.keep_try(swt, lp["name"], stage, sr["result"], srt if code else None, work)   # read by the move: its worktree goes
                    gone = _leave(s, b, st["id"], stage, sr["result"], by, _tries(swt, lp["name"], stage, sr["result"]).get("tries"))
                    if gone is not None:
                        if gone.get("held"):
                            waiting.append({**here, "held": gone["held"], "why": sr["result"]})
                        else:
                            moved_out.append({**here, "exit": code, **gone})
                            b = _gone(b, [gone["record"]])
                        continue
                nxt = jam.next_stage(stage)
                if sr["status"] == "done" or nxt is None:
                    if sr["status"] != "done":   # the last try failed too: it is written down with the others
                        jam.keep_try(swt, lp["name"], stage, sr["result"], srt if code else None, work)
                    kept = _tries(swt, lp["name"], prev if sr["status"] == "done" else stage, "" if sr["status"] == "done" else sr["result"])
                    sr.update(kept)   # the step's record: a line for each try that stopped
                    sr["result"] = ((f"{jam.label(stage)}: " if sr["status"] == "done" or stage == "t1" else
                                     f"failed after {jam.TRIES} tries, a fix run and a re-run: ") + sr["result"])[:500]
                    out = {**here, "exit": code, "status": sr["status"], "ok": True, **_lines(kept)}
                    try:
                        s.report(rep, by)
                    except Exception as e:  # noqa: BLE001 — a refused report is answered, not raised
                        out.update(ok=False, refused=_refusal(e))
                    if out["ok"] and sr["status"] == "done" and swt != wt:
                        together.drop(b["id"], st["id"])   # its work is in the build's branch: its own worktree goes
                    finished.append(out)
                    continue
                why = sr["result"]
            nxt = jam.next_stage(stage)
            # the try is written down before the next one starts (its try file, in the step's worktree: it lasts over
            # a restart): why it stopped, whether that was the step's own doing, what it left. The next brief reads it
            stopped = why or end.get("note") or (f"the fix run ended with exit {code}" if code else "the fix run ended: it looked for the cause, it does not do the step")
            jam.keep_try(swt, lp["name"], stage, stopped, srt if code else None, work, fine=True if stage == "fix" else None)
            kept = _tries(swt, lp["name"], stage, stopped)
            if paused:
                waiting.append({**here, "held": "paused", "why": why or "the fix run ended", **_lines(kept)})
                continue
            what = f"{jam.label(nxt)} on {jam.MODEL}"
            try:
                run = jam.start(b, st["id"], nxt, why or end.get("note") or f"the fix run ended with exit {code}", since,
                                library=fix_library(b) if nxt == "fix" else "")
            except (RuntimeError, OSError, ValueError) as e:
                waiting.append({**here, "held": f"{what} could not start, trying again on the next pass: {str(e)[:200]}", "why": why})
                continue
            note = f"{what}: {('the fix run hung' if end.get('kind') == 'hung' else 'the fix run ended') if stage == 'fix' else '' + jam.label(stage) + ' failed'}" + (f" ({why or end.get('note') or ''})" if why or end.get("note") else "")
            out = {**here, "exit": code, "next": nxt, "try": jam.label(nxt), "name": run["name"], "why": why, "note": note, **_lines(kept)}
            try:
                s.report({"id": b["id"], "steps": [{"id": st["id"], "status": "running", "result": note[:500], **kept}]}, by)
            except Exception as e:  # noqa: BLE001
                out.update(refused=_refusal(e))
            retried.append(out)
    return {"ok": True, "finished": finished, "retried": retried, "waiting": waiting, "requeued": requeued, "moved": moved_out,
            "note": f"{len(finished)} finished, {len(retried)} re-run, {len(waiting)} still running" + (f", {len(requeued)} put back to start again" if requeued else "")
                    + (f", {len(moved_out)} moved to a sub build" if moved_out else "")
            if finished or retried or waiting or requeued or moved_out else "no launched step is running"}


# ── one failed try: the step leaves for a sub build, and the rest lands (host/subbuild.py, host/jam.py) ────────────

def _gone(b: dict[str, Any], records: list[dict[str, Any]]) -> dict[str, Any]:
    """The build as it stands once these moves are made: their records in its `moved` list, and the steps that left
    read as no longer its own (Build Studio's next hand-out says the same once it has the report)."""
    ids = {str(x) for r in records for x in r.get("steps") or []}
    have = {str(m.get("subId")): m for m in b.get("moved") or [] if isinstance(m, dict)}
    for r in records:
        have[str(r["subId"])] = r
    sub_of = {str(x): str(r["subId"]) for r in records for x in r.get("steps") or []}
    return {**b, "moved": list(have.values()),
            "steps": [{**st, "status": "skipped", "movedTo": st.get("movedTo") or sub_of[str(st["id"])]} if str(st.get("id")) in ids else st for st in b.get("steps") or []]}


def _told(told: list[dict[str, str]], sub: str) -> dict[str, Any]:
    text = next((t["text"] for t in told if t["key"] == sub), "")
    return {"tell": text} if text else {}


def _report_move(s: Any, b: dict[str, Any], record: dict[str, Any], by: str, only: list[str] | None = None, why_too: str = "") -> dict[str, Any]:
    """Write a move on the build's record: the list `moved` (every move of the build, each entry exactly {subId,
    steps, failedStep, why, branch, texts, tries}; Build Studio takes each once and makes the sub build from it) and
    the steps that left, no longer running or due in this build. The host never queues the sub build: it waits for
    Brett's word. `only` = the steps to tell now (the second look's); `why_too` = why those moved.
    → {sub, steps, failedStep, left, branch, why, note, record, refused?}"""
    bid = str(b["id"])
    title = {str(x.get("id")): str(x.get("title") or x.get("id")).strip()[:80] for x in b.get("steps") or []}
    failed, sub = str(record["failedStep"]), str(record["subId"])
    left = subbuild.left_of(jam.with_moves(b), record["steps"])
    others = [x for x in record["steps"] if x != failed]
    note = (f"step {title.get(failed, failed)!r} failed once and moved to the sub build {sub}"
            + (f", with {len(others)} step{'' if len(others) == 1 else 's'} that need{'s' if len(others) == 1 else ''} it" if others else "")
            + f": {str(record['why'])[:160]}. " + (f"The other {len(left)} step{'' if len(left) == 1 else 's'} go{'es' if len(left) == 1 else ''} on and land{'s' if len(left) == 1 else ''} without waiting for it"
                                                   if left else "No step is left to land")
            + "; the sub build waits for Brett's word")
    def result(x: str) -> str:
        if x == failed:
            return f"moved to the sub build {sub} after one failed try: {record['why']}"
        if only and x in only:
            return f"moved to the sub build {sub}: {why_too or 'its tests are red without ' + repr(title.get(failed, failed))}"
        return f"moved to the sub build {sub}: it needs {title.get(failed, failed)!r}, which failed"
    recs = {str(m["subId"]): m for m in jam.moves(bid)}
    recs[sub] = record
    keys = ("subId", "steps", "failedStep", "why", "branch", "texts", "tries")
    rep = {"id": bid, "note": note[:400], "moved": [{k: m[k] for k in keys if k in m} for m in recs.values()],
           "steps": [{"id": x, "status": "skipped", "result": result(x)[:500]} for x in (only or record["steps"]) if x in title]}
    out = {"sub": sub, "steps": list(only or record["steps"]), "failedStep": failed, "left": left, "branch": record["branch"], "why": record["why"],
           "note": note, "record": record}
    for x in record["steps"]:   # their runs are over: the pass's hang timer has nothing of them to look at
        for base in together.names(bid, x):
            for stg in jam.STAGES:
                _WATCH.pop(jam.run_name(base, stg), None)
    try:
        s.report(rep, by)
    except Exception as e:  # noqa: BLE001 — refused: the host's record stays, and it is told again on the next pass
        out["refused"] = _refusal(e)
    return out


def _settle(s: Any, b: dict[str, Any], by: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Before a build's runs are read: a move that was begun and cut off in the middle (a stop, a restart) is finished,
    or undone when it can no longer go through (jam.settle: subbuild's journal; never half), and every move the host
    wrote down that Build Studio does not have yet (a step of it is still running, due or failed there) is told again.
    Brett is told once per move: the text goes out with the pass that made the move whole, never again.
    → (the build as it stands now, the entries for collect's `moved`)."""
    told: list[dict[str, str]] = []
    out: list[dict[str, Any]] = []
    try:
        got = jam.settle(b, tell=lambda text, key: told.append({"key": key, "text": text}))
    except (RuntimeError, OSError, ValueError, subprocess.TimeoutExpired) as e:
        return b, [{"id": b["id"], "held": f"a move to a sub build was cut off and could not be finished yet, trying again on the next pass: {str(e)[:200]}"}]
    recs = jam.moves(str(b["id"]))
    by_id = {str(x.get("id")): x for x in b.get("steps") or []}
    for r in recs:
        behind = [x for x in r["steps"] if x in by_id and (by_id[x].get("status") or "todo") != "skipped"]
        if behind or (got and got.get("state") == "moved" and got["record"]["subId"] == r["subId"]):
            # told again with its text: the alert is kept under the sub build's id, so he never hears it twice
            out.append({"id": b["id"], "step": r["failedStep"], **_report_move(s, b, r, by),
                        **(_told(told, r["subId"]) or {"tell": subbuild.message(jam.with_moves(b), r)})})
    return (_gone(b, recs) if recs else b), out


def _leave(s: Any, b: dict[str, Any], step_id: str, stage: str, why: str, by: str, tries_so_far: list[dict[str, Any]] | None = None) -> dict[str, Any] | None:
    """One failed try of a step: ask who leaves (jam.leave → host/subbuild.py) and, when something is left to land,
    move the step and every step that needs it out and write the move on the build's record.
    → None: no move (everything left needs it, it was the only step, this is a sub build, or its work can't be taken
      out cleanly): the step keeps its tries in the build it is in;
      {held}: git failed in the middle: the journal stays and the next pass finishes the move (nothing else is done);
      else the entry for collect's `moved`: {sub, steps, failedStep, left, branch, why, note, record, tell?, refused?}."""
    told: list[dict[str, str]] = []
    try:
        got = jam.leave(b, step_id, why, stage, tell=lambda text, key: told.append({"key": key, "text": text}), tries_so_far=tries_so_far)
    except (RuntimeError, OSError, ValueError, subprocess.TimeoutExpired) as e:
        return {"held": f"the move to a sub build could not be finished yet, trying again on the next pass: {str(e)[:200]}"}
    if got["state"] == "none":
        return None
    return {**_report_move(s, b, got["record"], by), **_told(told, got["record"]["subId"])}


def move_failed(item_id: str, by: str = "pipeline") -> dict[str, Any]:
    """A building build with a failed step (one that failed without a run of its own being read by collect: a launch
    that failed three times, a refusal before it started, a step stopped by hand or by the time cap, a clash past its
    cap): the step and every step that needs it leave for a sub build when something is left to land, and the build
    goes on. Nothing is ever reported failed from here. Not while paused.
    → {ok, id, state: moved | none | held, moved: [entries], note}"""
    s = studio()
    b = _building(s, item_id) if item_id else None
    if b is None:
        return {"ok": True, "state": "none", "moved": [], "note": f"{item_id or '(no id)'} is not building"}
    if s.control().get("paused") or _no_hands(b["id"]):
        return {"ok": True, "id": b["id"], "state": "none", "moved": [], "note": "nothing moves while paused, or without the host's hands"}
    plan = plan_steps(s.parallel_groups(b["id"]), b.get("steps") or [], _rule(b))
    wt = launcher.data_dir() / "worktrees" / b["id"]
    out, held = [], ""
    for x in [x for x in b.get("steps") or [] if x["id"] in (plan.get("failed") or [])]:
        stage, recs = jam.STAGES[0], None
        try:
            swt = together.place(b["id"], x["id"])
            if wt.is_dir() and launcher.started(wt, x["id"]):
                stage = jam.stage_of(wt, x["id"])
                recs = _tries(swt, launcher.launch_plan(b, x["id"])["name"], stage, x.get("result") or "").get("tries")
        except (ValueError, RuntimeError, OSError):
            pass
        got = _leave(s, b, x["id"], stage, x.get("result") or "it failed", by, recs)
        if got is None:
            continue
        if got.get("held"):
            held = got["held"]
            break
        out.append({"id": b["id"], "step": x["id"], **got})
        b = _gone(b, [got["record"]])
    if held:
        return {"ok": False, "id": b["id"], "state": "held", "moved": out, "note": held}
    return {"ok": True, "id": b["id"], "state": "moved" if out else "none", "moved": out, **({"reported": "moved"} if out else {}),
            "note": "; ".join(m["note"] for m in out)[:400] if out else f"no failed step of {b['id']} can leave: there would be nothing left to land"}


def _second_look(s: Any, b: dict[str, Any], wt: Path, by: str) -> dict[str, Any] | None:
    """After steps left a build, before its PR is opened: the build's tests run on what is left. The finished steps'
    own tests (the test files among the files each changed) run in the build's worktree, in the foreground with a time
    limit; a finished step whose tests are red without the failed one moves too, with every step that needs it, into
    the same move (subbuild.second_look: its work is taken out of the build and added to the kept branch).
    → None: nothing moved (no step left the build, the tests are green, or this head was looked at before): the PR
      is opened; else the answer open_pr gives instead: {state: moved} (the look runs again on what is left now) or
      {state: failed} (nothing is left to land: the build is reported failed, with why)."""
    bid = str(b["id"])
    recs = jam.moves(bid)
    if not recs:
        return None
    try:
        head = together.checkpoint(wt, "Work so far, before the tests run on what is left")
    except RuntimeError:
        return None
    if jam._rev(launcher.root(), jam.look_ref(bid)) == head:
        return None
    gone = set(left_out(b.get("steps") or [], jam.with_moves(b)))
    red: dict[str, str] = {}
    for st in b.get("steps") or []:
        if st["id"] in gone or (st.get("status") or "todo") != "done":
            continue
        tests = tries.own_tests([f for f in st.get("files") or [] if isinstance(f, str)], wt)
        if not tests:
            continue
        r = tries.run_tests(wt, tests, jam.LEFT_TEST_S)
        if not r["ok"]:
            red[st["id"]] = r["why"]
    seen = lambda: launcher._git(launcher.root(), "update-ref", jam.look_ref(bid), head)  # noqa: E731
    if not red:
        seen()
        return None
    rec = recs[-1]
    try:
        got = subbuild.second_look(jam.with_moves(b), rec, list(red), stop=jam.stop_whole)
    except (RuntimeError, OSError, ValueError, subprocess.TimeoutExpired) as e:
        return {"ok": False, "id": bid, "state": "failed", "note": f"a finished step's tests are red without the step that moved out, and it could not be moved yet (trying again on the next pass): {str(e)[:200]}"}
    if got["state"] != "moved":   # it can't be taken out cleanly (or is out already): the PR opens, and CI says what is red
        seen()
        return None
    jam.keep_move(bid, got["record"])
    subbuild.close(jam.with_moves(b))
    added = list(got.get("added") or [])
    title = {str(x.get("id")): str(x.get("title") or x.get("id")) for x in b.get("steps") or []}
    why = "; ".join(f"{title.get(x, x)!r}: {red[x]}" for x in red)[:300]
    m = _report_move(s, b, got["record"], by, only=added, why_too=f"its tests are red without {title.get(rec['failedStep'], rec['failedStep'])!r} ({why})"
                     if len(red) == len(added) else f"a finished step's tests are red without {title.get(rec['failedStep'], rec['failedStep'])!r}, or it needs one that is ({why})")
    note = (f"the tests ran on what is left: {len(added)} more step{'' if len(added) == 1 else 's'} moved to the sub build {rec['subId']} "
            f"({', '.join(repr(title.get(x, x)) for x in added)[:200]}): {why}")
    out = {"ok": "refused" not in m, "id": bid, "state": "moved", "reported": "moved", "note": note[:400],
           "moved": [{"id": bid, "step": rec["failedStep"], **m, "tell": subbuild.message(jam.with_moves(b), got["record"])}],
           **({"refused": m["refused"]} if "refused" in m else {})}
    if not got["left"] and "refused" not in m:
        why_failed = f"nothing is left to land: every step moved to the sub build {rec['subId']} ({note})"[:400]
        try:
            s.report({"id": bid, "status": "failed", "note": why_failed}, by)
        except Exception as e:  # noqa: BLE001
            return {**out, "ok": False, "refused": _refusal(e)}
        return {**out, "state": "failed", "reported": "failed", "note": why_failed}
    return out


def _tries(wt: Path, base: str, upto: str, why: str = "") -> dict[str, Any]:
    """What a step's report carries about its tries: {"tries": [{"n", "did", "stopped", "next"}]} for the tries that
    stopped, t1 up to `upto`, read back from their try files (jam.try_records); {} when none stopped."""
    recs = jam.try_records(wt, base, upto, why) if upto else []
    return {"tries": recs} if recs else {}


def _lines(kept: dict[str, Any]) -> dict[str, Any]:
    """The same tries on collect's own entry, with the step's line for each (what it did, why it stopped, what the
    next one does differently)."""
    return {**kept, "lines": tries.step_lines(kept["tries"])} if kept.get("tries") else {}


_HANG_LOCK = threading.RLock()            # one look or stop of a run at a time: the pass (collect) and its timer (watch_hangs)
_WATCH: dict[str, dict[str, Any]] = {}    # run name -> {run: hang.Run, held}: the runs collect left going in this pass, for the timer


def _hang_stop(run: hang.Run, res: dict[str, Any]) -> dict[str, Any]:
    """Stop a dead run with everything it started (hang.stop) and leave the step's line as the last line of its log
    (jam.hung_mark), so whoever reads the run next (this pass, or the next one) reads it as stopped. → the run's end."""
    stopped = hang.stop(run)
    note = jam.hung_line(res, stopped)
    jam.hung_mark(Path(run.worktree), run.name, note)
    _WATCH.pop(run.name, None)
    return {"exit": jam.HUNG_EXIT, "kind": "hung", "stopped": stopped["text"], "note": note, "silentS": res.get("silentS")}


def watch_hangs() -> list[dict[str, Any]]:
    """One look of the pass's timer at every run collect left going: the same verdict (hang.check, with what never
    counts: paused or waiting for an account as collect saw it, throttled as it is now), and a dead run is stopped on
    the spot. Nothing is reported from here and no try is started: the stop is left in the run's log, and collect
    (this pass or the next) reads it and takes the ladder. A run that ended by itself is collect's. → the runs stopped."""
    out = []
    for name in list(_WATCH):
        with _HANG_LOCK:
            w = _WATCH.get(name)
            if w is None:
                continue
            run = w["run"]
            if launcher.run_end(name, run.launched) is not None or jam.hung_note(Path(run.worktree), name, run.launched):
                _WATCH.pop(name, None)
                continue
            res = hang.check(run, jam.HANG_S, w["held"] or ("throttled" if throttle.ACTIVE else ""))
            if res["verdict"] == "stop":
                out.append({"name": name, **_hang_stop(run, res)})
    return out


def hang_timer(seconds: float | None = None) -> Any:
    """Start the pass's hang timer: `watch_hangs` on a thread of its own, hang.CHECK_S apart, so the check goes on
    while the pass is busy with something slow (a split, a merge, GitHub). Returns the function that ends it."""
    return hang.every(watch_hangs, hang.CHECK_S if seconds is None else seconds)


def _by_end(b: dict[str, Any], wt: Path) -> list[dict[str, Any]]:
    """A build's running steps in the order their runs ended (the first to finish is brought in first, and is the one
    kept in a clash); the ones still going come after them, in the plan's order."""
    def key(st: dict[str, Any]) -> tuple[int, float]:
        try:
            lp = launcher.launch_plan(b, st["id"])
            stage = jam.stage_of(wt, st["id"]) if wt.is_dir() else jam.STAGES[0]
            bf = jam.brief_file(lp["briefFile"], stage)
            end = launcher.run_end(jam.run_name(lp["name"], stage), bf.stat().st_mtime if bf.exists() else 0)
        except (ValueError, OSError):
            return (2, 0.0)
        return (0, launcher._at(end.get("at"))) if end else (1, 0.0)
    return sorted([st for st in b.get("steps") or [] if st.get("status") == "running"], key=key)


def _bring_in(s: Any, b: dict[str, Any], st: dict[str, Any], since: str, end: dict[str, Any], here: dict[str, Any],
              rep: dict[str, Any], paused: bool, by: str) -> tuple[str, dict[str, Any]] | None:
    """Bring a finished side-by-side step into the build's branch (together.bring). None = it is in: `rep` (its done
    report) says what merged and is reported by the caller. Else where its entry goes and the entry: `retried` (a real
    conflict: the step that finished first is kept, this one runs again on top of it, counted apart from its tries),
    `finished` (it clashed past the cap: failed, with the reason) or `waiting` (held: git trouble, paused, a launch
    that failed; the next pass does it again)."""
    sid, sr = st["id"], rep["steps"][0]
    try:
        c = together.bring(b, sid)
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as e:
        return "waiting", {**here, "held": f"its work could not be brought into the build yet, trying again on the next pass: {str(e)[:200]}", "why": sr["result"]}
    n = together.clashes(sid)
    if c["state"] == "in":
        if c.get("both"):
            sr["result"] += f" (merged cleanly with another step's changes to {', '.join(c['both'][:3])}{' …' if len(c['both']) > 3 else ''}; the quick checks pass)"
        if c.get("settled"):
            sr["result"] += f" (status and notes files settled: {', '.join(c['settled'][:3])})"
        if n:   # it ran again after a clash: the log says what the re-run cost
            took = together.took_s(b["id"], sid, end)
            note = together.in_note(b, sid, n, took)
            sr["result"] += f" ({n} re-run{'' if n == 1 else 's'} after a clash, not counted as a try)"
            rep["note"] = note[:400]
            if getattr(s, "keeps_clashes", False):   # a Build Studio that keeps the clash log
                rep["clash"] = {"step": sid, "state": "in", "again": n, "tookS": int(took), "text": note[:1000]}
        return None
    with_ = ", ".join(c.get("with") or []) or "work already in the build"
    if paused:
        return "waiting", {**here, "held": "paused", "why": f"it clashes with {with_} in {', '.join(c['files'][:3])}; it runs again once the pipeline is resumed"}
    cost = together.took_s(b["id"], sid, end)
    try:
        run = together.again(b, sid, c, since)
    except (RuntimeError, OSError, ValueError) as e:
        if not getattr(e, "limit", False):
            return "waiting", {**here, "held": f"the re-run after a clash could not start, trying again on the next pass: {str(e)[:200]}", "why": sr["result"]}
        note = (f"failed: {e} (the last one with {with_} in {', '.join(c['files'][:5])}). Nothing was overwritten: the build's branch holds the other "
                f"steps' work untouched, and this step's last work is kept at commit {c['kept'][:10]}")
        out = {**here, "status": "failed", "ok": True, "clash": n, "files": c["files"], "note": note}
        try:
            s.report({"id": b["id"], "note": note[:400], "steps": [{"id": sid, "status": "failed", "result": note[:500]}],
                      **({"clash": {"step": sid, "state": "failed", "again": n, "files": c["files"], "with": c.get("with") or [], "text": note[:1000]}} if getattr(s, "keeps_clashes", False) else {})}, by)
        except Exception as e2:  # noqa: BLE001
            out.update(ok=False, refused=_refusal(e2))
        return "finished", out
    note = together.clash_note(b, sid, c, run["n"], cost)
    out = {**here, "clash": run["n"], "files": c["files"], "with": c.get("with") or [], "kept": c["kept"], "name": run["name"],
           "try": f"re-run {run['n']} after a clash", "why": note, "note": note, "costS": int(cost)}
    try:
        s.report({"id": b["id"], "note": note[:400], "steps": [{"id": sid, "status": "running", "result": note[:500]}],
                  **({"clash": {"step": sid, "state": "again", "again": run["n"], "kind": c["kind"], "files": c["files"], "with": c.get("with") or [],
                                "kept": c["kept"], "costS": int(cost), "text": note[:1000]}} if getattr(s, "keeps_clashes", False) else {})}, by)
    except Exception as e:  # noqa: BLE001
        out.update(refused=_refusal(e))
    return "retried", out


def fail_blocked(item_id: str, by: str = "pipeline") -> dict[str, Any]:
    """Report a building build failed when a step of it is failed (the runner plan says blocked) and cannot leave for
    a sub build: everything left needs it, it was the only step, or the build is a sub build itself (`move_failed` is
    asked first; when a step left, the build goes on and the answer is state `moved`). Such a step is only reported
    failed after the whole jam-fix ladder (collect), so there is nothing left to try: failed frees the line and the
    next queued build starts. A sub build's note says why, with every try. Refused while paused. Returns {ok, id, state: failed | none | refused, note}."""
    s = studio()
    b = _building(s, item_id) if item_id else None
    if b is None:
        return {"ok": True, "state": "none", "note": f"{item_id or '(no id)'} is not building"}
    plan = plan_steps(s.parallel_groups(b["id"]), b.get("steps") or [], _rule(b))
    if plan["state"] != "blocked":
        return {"ok": True, "id": b["id"], "state": "none", "note": f"no step of {b['id']} is failed ({plan['note']})"}
    c = s.control()
    if c.get("paused"):
        return {"ok": False, "id": b["id"], "state": "refused", "note": f"paused{': ' + c['why'] if c.get('why') else ''}: nothing is reported failed"}
    # a failed step leaves for a sub build when something is left to land, and the build goes on: only when everything
    # left needs it, or it was the only one (or this is a sub build), is the build reported failed
    mv = move_failed(b["id"], by)
    if mv.get("state") in ("moved", "held"):
        return mv
    failed = [x for x in b.get("steps") or [] if x["id"] in plan["failed"]]
    note = "; ".join(f"step {x.get('title') or x['id']}: {x.get('result') or 'failed'}" for x in failed)[:400]
    if jam.is_sub(b):   # a sub build fails after the last try, and says why: every try, the first in the build it came from
        o = jam.origin(b)
        first = jam.failed_here(b)   # the step that failed in the build it came from, as this build holds it
        note = "; ".join(f"step {x.get('title') or x['id']}: " + (subbuild.last_word({"tries": x.get("tries") or (o.get("tries") if x["id"] == first else []) or [], "why": x.get("result")})
                                                                   if (x.get("tries") or x["id"] == first) else (x.get("result") or "failed")) for x in failed)[:400]
    try:
        s.report({"id": b["id"], "status": "failed", "note": note}, by)
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "id": b["id"], "state": "refused", "note": _refusal(e)}
    return {"ok": True, "id": b["id"], "state": "failed", "note": note}


CI_START_S = 10 * 60   # no run for the head this long after the PR opened (or the last dispatch): dispatch again
CI_DISPATCHES = 2      # re-dispatches before the driver is told CI never started
REDISPATCHED = "redispatched"


def _gh(e: BaseException) -> dict[str, Any]:
    """The GitHub-trouble kind of a failed piece's error, for its answer (driver.GITHUB)."""
    if isinstance(e, prci.GitHubTrouble):
        return {"github": e.kind}
    if isinstance(e, subprocess.TimeoutExpired):
        return {"github": "net"}
    return {}


def _since(iso: str) -> float:
    from datetime import datetime
    try:
        return time.time() - datetime.fromisoformat(str(iso).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def _ci_never(s: Any, b: dict[str, Any], branch: str, head: str, cwd: Path, ci: dict[str, Any], by: str) -> dict[str, Any]:
    """No CI run for the head has started: wait CI_START_S, then dispatch again (at most CI_DISPATCHES times, each one
    recorded on the build as ci.state `redispatched <n>`), then answer failed with github `ci-none`."""
    cur = (b.get("build") or {}).get("ci") or {}
    m = re.fullmatch(rf"{REDISPATCHED} (\d+)", str(cur.get("state") or ""))
    n = int(m.group(1)) if m else 0
    fx = ((b.get("build") or {}).get("fixPrs") or [{}])[-1]
    # since the newest of: testing began, the last dispatch, the last fix PR move (a merged fix moves the head)
    age = min(_since(x) for x in (b.get("statusAt"), cur.get("at") if m else None, fx.get("at")) if x) if (b.get("statusAt") or m or fx.get("at")) else 0.0
    out = {"ok": True, "id": b["id"], **ci}
    if age < CI_START_S:
        return out
    mins = int(age // 60)
    if n >= CI_DISPATCHES:
        return {**out, "ok": False, "state": "failed", "github": "ci-none", "dispatches": n,
                "note": (f"no CI run started on {branch} for {head[:8]}: CI was dispatched again {n} times after the PR opened, "
                         f"and nothing for {mins} min since the last; GitHub Actions may be off, the workflow disabled or every run refused at start")}
    try:
        prci.dispatch(branch, cwd)
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as e:
        return {**out, "ok": False, "state": "failed", **(_gh(e) or {"github": "gh"}), "note": f"no CI run started on {branch} in {mins} min and the dispatch failed: {str(e)[:300]}"}
    note = f"no CI run started on {branch} for {head[:8]} in {mins} min: CI dispatched again ({n + 1} of {CI_DISPATCHES})"
    try:
        s.report({"id": b["id"], "note": note, "ci": {"state": f"{REDISPATCHED} {n + 1}", "url": cur.get("url") or ""}}, by)
    except Exception as e:  # noqa: BLE001
        return {**out, "ok": False, "state": "failed", "note": f"{note}; the report was refused: {_refusal(e)}", "refused": _refusal(e)}
    return {**out, "state": "dispatched", "dispatches": n + 1, "reported": f"CI {REDISPATCHED} {n + 1}", "note": note}


def _in(s: Any, status: str, item_id: str) -> dict[str, Any] | None:
    builds = [b for b in s.running() if b.get("status") == status]
    return next((x for x in builds if x["id"] == item_id), None) if item_id else (builds[0] if builds else None)


def open_pr(item_id: str = "", dry_run: bool = False, by: str = "pipeline") -> dict[str, Any]:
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
    plan = plan_steps(s.parallel_groups(b["id"]), b.get("steps") or [], _rule(b))
    if plan["state"] != "all-done":
        return {"ok": False, "id": b["id"], "state": "refused", "note": f"not every step is done ({plan['note']})"}
    wt = launcher.data_dir() / "worktrees" / b["id"]
    if not wt.is_dir():
        return {"ok": False, "id": b["id"], "state": "refused", "note": f"{b['id']} has no worktree"}
    if dry_run:
        return {"ok": True, "id": b["id"], "state": "plan", "branch": f"claude/pv1-{b['id']}", "dryRun": True,
                "note": f"would commit, push claude/pv1-{b['id']}, open one PR against main and dispatch CI once"}
    # steps left this build for a sub build: its tests run on what is left first, and a finished step that turns out
    # to need the failed one (its tests are red without it) moves too. The PR is only for what stays
    look = _second_look(s, b, wt, by)
    if look is not None:
        return look
    gone = set(left_out(b.get("steps") or [], jam.with_moves(b)))
    if gone:
        b = {**b, "steps": [x for x in b.get("steps") or [] if x["id"] not in gone]}
    try:
        # the steps are brought together: each step's notes go into the shared status and notes files once, in step
        # order, before the PR's commit takes the worktree (notes.fold; a pass that runs it again finds nothing to add)
        folded = notes.fold(wt, b)
        pr = prci.open_pr(b, wt, launcher.data_dir() / "briefs" / f"{b['id']}-pr.md")
    except ValueError as e:
        return {"ok": False, "id": b["id"], "state": "refused", "note": str(e)}
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as e:
        return {"ok": False, "id": b["id"], "state": "failed", **_gh(e), "note": str(e)[:300]}
    pr["notes"] = folded
    if folded["added"] or folded["kept"]:
        pr["note"] = f"{pr['note']}; {folded['note']}"
    rep = {"id": b["id"], "status": "testing", "branch": pr["branch"], "note": pr["note"],
           "pr": {"number": pr["number"], "url": pr["url"], "base": prci.BASE}, "ci": {"state": "pending"}}
    out = {"ok": True, "id": b["id"], "state": "opened", **pr}
    try:
        s.report(rep, by)
    except Exception as e:  # noqa: BLE001 — refused report: the PR exists, the move is answered
        out.update(ok=False, refused=_refusal(e))
    return out


def check_ci(item_id: str = "", by: str = "pipeline") -> dict[str, Any]:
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
        return {"ok": False, "id": b["id"], "state": "failed", **_gh(e), "note": f"could not read CI: {str(e)[:300]}"}
    out = {"ok": True, "id": b["id"], **ci}
    if ci["state"] == "waiting":
        if ci.get("started") is False and head and not s.control().get("paused"):
            return _ci_never(s, b, branch, head, cwd, ci, by)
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


def cap_note(b: dict[str, Any], cap: int) -> str:
    """Why a build past the fix cap is reported failed, in words Brett can act on: every fix attempt and how it ended,
    the PR and branches left for a look (nothing is closed or deleted), how to try again, and the last red CI run."""
    bld = b.get("build") or {}
    fixes = [f"#{f['number']} {f.get('state') or 'red'}" if isinstance(f.get("number"), int) else f"fix {i} {f.get('state') or 'abandoned'}"
             for i, f in enumerate(bld.get("fixPrs") or [], 1)]
    pr = bld.get("pr") or {}
    url = (bld.get("ci") or {}).get("url") or ""
    still = f"still conflicts with {prci.BASE}" if fixer.is_conflict(b) else "CI still red"
    return (f"fix cap reached: {still} after {len(fixes)} fix attempts (cap {cap}): {', '.join(fixes) or 'none'}. No more fix runs; "
            f"{'PR #' + str(pr['number']) if isinstance(pr.get('number'), int) else 'its PR'} and its fix PRs stay open and its branches "
            f"and worktrees are kept for a look; re-plan it in Build Studio to try again." + (f" Last red CI: {url}" if url else ""))[:400]


def fix_pr(item_id: str = "", dry_run: bool = False, by: str = "pipeline") -> dict[str, Any]:
    """Launch ONE fix run for a build in fix-pr (host/fixer.py): attempt n = its fix PRs + 1 on its own branch and
    worktree off the build's branch, the fix brief (rules, failing jobs, log tail, Done means) as the only hand-over.
    Refused while paused; an attempt already launched is answered, never launched twice; past Build Studio's fixCap the
    build is reported failed. A build in fix-pr for a conflict with main (fixer.is_conflict) gets a conflict fix: main is
    merged into the fix worktree before the run starts (fixer.merge_main, conflicts left in the files) and the brief names
    the conflicted files (fixer.conflict_brief). dry_run: the plan and the brief, nothing run or reported."""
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
        note = cap_note(b, cap)
        out = {"ok": True, "id": b["id"], "state": "failed", "attempt": n, "cap": cap, "reason": "fix-cap", "note": note, "dryRun": dry_run}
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
    conflict = fixer.is_conflict(b)
    run, failing, log = ("" if conflict else fixer.run_id(((b.get("build") or {}).get("ci") or {}).get("url") or "")), [], ""
    if run:
        try:
            failing = prci.failing_jobs(run, launcher.root())
            log = prci.failed_log(run, launcher.root())
        except (RuntimeError, OSError, ValueError, subprocess.TimeoutExpired) as e:
            log = f"(could not read the CI log: {str(e)[:200]})"
    library = "" if dry_run else fix_library(b)
    plan["brief"] = fixer.conflict_brief(b, n, cap, ["(named once the merge runs)"], "") if conflict else fixer.with_library(fixer.fix_brief(b, n, cap, failing, log), library)
    view = {k: plan[k] for k in ("attempt", "model", "branch", "base", "worktree", "briefFile", "name", "argv")}
    if dry_run:
        return {"ok": True, "id": b["id"], "state": "plan", "dryRun": True, **view, "failing": failing, "brief": plan["brief"], "conflict": conflict,
                "note": f"would {'merge ' + prci.BASE + ' in and ' if conflict else ''}launch fix {n} of {cap} on {plan['model']} on {plan['branch']}"}
    g = jam.account_for(plan["modelId"])
    if not g["go"]:  # the account the fix would land on needs a sign-in: no attempt is used, it waits
        return {"ok": True, "id": b["id"], "state": "account", "attempt": n, "accounts": g["needs"], "kinds": _kinds(g), "account": "wait",
                "note": f"fix {n}: waiting for an account: {_needs(g['needs'], g.get('out'))} ({g['why']}). It starts by itself when the account is back"}
    merged: dict[str, Any] = {}
    try:
        if conflict:  # main is merged into the fix worktree first; the run resolves what git could not
            merged = fixer.merge_main(plan)
            plan.update(prepare=[], since=merged["since"], brief=fixer.conflict_brief(b, n, cap, merged["conflicted"], merged["main"]))
        started = launcher.start_step(plan)
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as e:
        return {"ok": False, "id": b["id"], "state": "failed", "attempt": n, **_gh(e), "note": f"fix launch failed: {str(e)[:300]}"}
    what = (f"merge {prci.BASE} in ({len(merged['conflicted'])} conflicted file{'' if len(merged['conflicted']) == 1 else 's'}: "
            f"{', '.join(merged['conflicted'][:5]) or 'none'}); " if conflict else "")
    note = f"fix {n} of {cap} started on {plan['model']} as {plan['name']} (branch {plan['branch']})" + (f": {what.rstrip('; ')}" if what else "")
    out = {"ok": True, "id": b["id"], "state": "started", **view, "failing": failing, "since": started["since"], "note": note[:400],
           **({"conflict": True, "conflicted": merged["conflicted"], "main": merged["main"]} if conflict else {})}
    try:
        s.report({"id": b["id"], "note": note}, by)
    except Exception as e:  # noqa: BLE001
        out.update(refused=_refusal(e))
    return out


def collect_fix(item_id: str = "", dry_run: bool = False, by: str = "pipeline") -> dict[str, Any]:
    """Report a build's fix run once it has ended (fix attempt n = its fix PRs + 1, launched by fix_pr): exit 0 with
    changes -> commit, push claude/pv1-<id>-fix<n>, open its own PR stacked on the build's branch, dispatch CI once,
    report the fixPr (Build Studio works out what it retests) and fix-pr -> testing; a run that failed or changed nothing
    -> report the attempt abandoned (a fixPr with no number, it counts toward the cap; the next fix-pr is attempt n+1).
    A run whose change weakens the checks (fixer.weakened: a test deleted or skipped, assertions removed, a baseline
    raised, CI told to ignore a failure) is refused the same way (fixPr state `refused`, `weakened` = what it did):
    nothing is pushed, and the next attempt's brief says why.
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
        return {**out, "state": "started" if dl["state"] == "again" else "account", "accounts": dl["accounts"], "kinds": dl.get("kinds") or {}, "account": dl.get("kind") or dl["state"], "note": note}
    why = f"the fix run ended with exit {code} ({end.get('kind') or 'crash'})" if code != 0 else ""
    theirs = ""
    if not why and fixer.is_conflict(b):  # a conflict fix: main must be merged in and every conflict resolved
        try:
            theirs = fixer.merged_main(wt, since)
            left = fixer.unresolved(wt, since) if theirs else []
        except (RuntimeError, ValueError, OSError) as e:
            return {**out, "ok": False, "state": "failed", "note": f"could not read fix {n}'s merge: {str(e)[:300]}"}
        if not theirs:
            why = f"{prci.BASE} is not merged in (the merge was aborted or undone)"
        elif left:
            why = f"conflicts left unresolved in {', '.join(left[:5])}{', …' if len(left) > 5 else ''}"
    if not why and not theirs:  # a merge with main is a change even when every conflict was resolved to the build's side
        try:
            if not launcher.changed_files(wt, since):
                why = "the fix run changed nothing"
        except (RuntimeError, ValueError) as e:
            return {**out, "ok": False, "state": "failed", "note": f"could not read fix {n}'s worktree: {str(e)[:300]}"}
    found: list[str] = []
    if not why:
        try:
            found = fixer.weakened(wt, since, theirs)
        except (RuntimeError, ValueError, OSError) as e:
            return {**out, "ok": False, "state": "failed", "note": f"could not read fix {n}'s change for the test guard: {str(e)[:300]}"}
    if why or found:
        # a fix that weakens the checks to go green is refused: never pushed, counted toward the cap like an abandoned one
        note = fixer.guard_note(n, found) if found else f"fix {n} abandoned: {why}"
        out.update(state="abandoned", note=note, **({"weakened": found} if found else {}))
        if not dry_run:
            try:
                s.report({"id": b["id"], "note": note, "fixPr": {"state": fixer.REFUSED if found else "abandoned", "touches": []}}, by)
            except Exception as e:  # noqa: BLE001 — refused (the cap): the next fix-pr reports the build failed
                out.update(ok=False, refused=_refusal(e))
        return out
    if dry_run:
        return {**out, "state": "plan", "note": f"would commit fix {n}, push {plan['branch']}, open its PR stacked on claude/pv1-{b['id']} and dispatch CI once"}
    try:
        pr = prci.open_fix_pr(b, n, wt, since, launcher.data_dir() / "briefs" / f"{b['id']}-fix{n}-pr.md", conflict=bool(theirs))
    except ValueError as e:
        return {**out, "ok": False, "state": "refused", "note": str(e)}
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as e:
        return {**out, "ok": False, "state": "failed", **_gh(e), "note": str(e)[:300]}
    out.update(state="opened", **pr)
    try:
        s.report({"id": b["id"], "status": "testing", "note": pr["note"],
                  "fixPr": {"number": pr["number"], "url": pr["url"], "touches": pr["touches"], "state": "open"}}, by)
    except Exception as e:  # noqa: BLE001 — refused report: the fix PR exists, the move is answered
        out.update(ok=False, refused=_refusal(e))
    return out


def merge_fix(item_id: str = "", dry_run: bool = False, by: str = "pipeline") -> dict[str, Any]:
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
        return {"ok": False, "id": b["id"], "state": "failed", "fix": n, **_gh(e), "note": str(e)[:300]}
    out = {"ok": True, "id": b["id"], "state": "merged", "fix": n, **m}
    try:
        s.report({"id": b["id"], "note": m["note"], "ci": {"state": "pending", "url": ""},
                  "fixPr": {"number": fx["number"], "url": fx.get("url") or "", "touches": fx.get("touches") or [], "state": "merged"}}, by)
    except Exception as e:  # noqa: BLE001 — refused report: the merge happened, the answer says so
        out.update(ok=False, refused=_refusal(e))
    return out


GATE_CONFLICT_RE = re.compile(r"main cannot be pulled into the branch", re.I)   # the sandbox gate's words for a conflict with main
SANDBOX_GATE = False   # the Pipeline setting `sandboxGate` (default off), set every pass by use_settings


def use_settings(cfg: dict[str, Any]) -> None:
    """Take the plugin's settings the host reads (drive.py apply_settings, every pass): `sandboxGate` on = nothing lands
    before Brett approved its commit in the sandbox; missing or anything but true = off."""
    global SANDBOX_GATE
    SANDBOX_GATE = isinstance(cfg, dict) and cfg.get("sandboxGate") is True


def _green_head(s: Any, b: dict[str, Any], n: int, cwd: Path, by: str) -> dict[str, Any]:
    """The sandbox gate switched off: the commit to land is the PR's own head, once CI is green on it. Returns {head}
    to merge, or the answer land() gives instead. No approval is waited for or written; the head commit's statuses are
    read only so a build Brett denied before stays denied. Red = to a fix run; still running = it waits; a main that
    requires the gate's status (nothing writes it while the gate is off) = stuck, said plainly."""
    try:
        at = prci.gate(n, cwd)   # the PR's head commit, whether it is merged, and a denial he already gave
    except (RuntimeError, OSError, ValueError, subprocess.TimeoutExpired) as e:
        return {"ok": False, "id": b["id"], "state": "failed", **_gh(e), "note": f"PR #{n} could not be read ({str(e)[:200]}); it is read again every pass"}
    if at["state"] == "merged":
        return {"head": at["sha"]}
    if at["state"] == "denied":
        note = f"Brett denied PR #{n} in the sandbox" + (f": {at['note']}" if at.get("note") else "")
        return {"ok": False, "id": b["id"], "state": "failed", "gate": "denied", "sha": at["sha"], "note": note[:400]}
    if prci.gate_required(cwd):
        return {"ok": False, "id": b["id"], "state": "failed", "gate": "required", "sha": at["sha"],
                "note": (f"stuck: {prci.BASE} requires the '{prci.GATE_CONTEXT}' status to merge, but the sandbox gate is switched off, so "
                         f"nothing writes it and PR #{n} can never merge. Take that status out of {prci.BASE}'s required checks on GitHub, "
                         "or switch the sandbox gate on in the Pipeline's settings")}
    try:
        ci = prci.ci_state(f"claude/pv1-{b['id']}", at["sha"], cwd)
    except (RuntimeError, OSError, ValueError, subprocess.TimeoutExpired) as e:
        return {"ok": False, "id": b["id"], "state": "failed", **_gh(e), "note": f"could not read CI for PR #{n}: {str(e)[:300]}"}
    if ci["state"] == "green":
        return {"head": at["sha"]}
    if ci["state"] == "red":
        note = f"PR #{n} {ci['note']} on commit {at['sha'][:8]}; a fix run takes it, and it lands once CI is green"
        try:
            s.report({"id": b["id"], "status": "fix-pr", "note": note[:500], "ci": {"state": "failure", "url": ci.get("url") or ""}}, by)
        except Exception as e:  # noqa: BLE001
            return {"ok": False, "id": b["id"], "state": "failed", "sha": at["sha"], "note": f"{note}; the move to fix-pr was refused: {_refusal(e)}"[:400]}
        return {"ok": True, "id": b["id"], "state": "red", "reported": "fix-pr", "sha": at["sha"], "note": note[:400]}
    return {"ok": True, "id": b["id"], "state": "waiting", "sha": at["sha"],
            "note": f"PR #{n} lands once CI is green on commit {at['sha'][:8]} ({ci.get('note') or ci.get('state')})"[:400]}


def land(item_id: str = "", dry_run: bool = False, by: str = "pipeline") -> dict[str, Any]:
    """Land a built build: report built -> landing, merge its PR into main (prci.land: gh pr merge --merge
    --match-head-commit at the head whose CI went green, never admin), report landing -> landed with the merge commit,
    then remove its worktrees and branches. A build already landing (a pass cut off half way) carries on. A PR that
    conflicts with main (main moved while the build ran: prci.Conflict) reports landing -> fix-pr with ci.state
    `conflict`: the next fix run merges main into the build and resolves it (fixer.merge_main), its fix PR is merged into
    the build's branch like any fix, CI runs again and the build lands once green. Any other refusal (the PR moved, a
    check) reports landing -> built with why, and the build holds the line until Brett looks. The sandbox gate
    switched off (the setting `sandboxGate`, the default): the PR's head commit merges once CI is green on it, with no
    approval asked or read (_green_head). Switched on: nothing merges before
    Brett approved that exact commit in the sandbox (the sandbox gate, deploy/sandbox-gate.mjs; prci.gate reads his
    answer): no answer yet, waiting its turn, or a gate that cannot be read = state `approval` (parked: not stuck, not
    failed, nothing merged); approved = the gate merges that commit and the next pass finds it merged and reports it
    landed (GATE_MERGE=off: this piece merges the approved commit); denied = failed with his note. Refused while paused, and in the test lane for a test build that was not sent with land: true (a test
    build never lands on main unless the drill says so: built is its end). dry_run: say what would happen."""
    s = studio()
    b = _in(s, "landing", item_id) or _in(s, "built", item_id)
    if LANE.get() == "test" and not (b and b.get("testLand")):
        return {"ok": False, "id": item_id or (b or {}).get("id"), "state": "refused",
                "note": "the test lane never lands on main: a test build is over at built (send it with land: true to land it)"}
    if b is None:
        return {"ok": True, "state": "none", "note": f"{item_id} is not built" if item_id else "no build is built"}
    c = s.control()
    if c.get("paused"):
        return {"ok": False, "id": b["id"], "state": "refused", "note": f"paused{': ' + c['why'] if c.get('why') else ''}: nothing lands"}
    pr = (b.get("build") or {}).get("pr") or {}
    if not isinstance(pr.get("number"), int):
        return {"ok": False, "id": b["id"], "state": "refused", "note": f"{b['id']} has no PR to land"}
    if dry_run:
        return {"ok": True, "id": b["id"], "state": "plan", "dryRun": True, "note": f"would merge PR #{pr['number']} into main once " + ("Brett has approved its commit in the sandbox" if SANDBOX_GATE else "CI is green on its head commit") + ", and clean up"}
    if (nh := _no_hands(b["id"])):
        return nh
    wt = launcher.data_dir() / "worktrees" / b["id"]
    try:
        head = launcher._git(wt, "rev-parse", "HEAD")[0] if wt.is_dir() else ""
    except RuntimeError:
        head = ""
    cwd = wt if wt.is_dir() else launcher.root()
    # the sandbox gate (deploy/sandbox-gate.mjs): nothing merges until Brett approved that exact commit in the sandbox.
    # A build that waits (for his answer, for its turn, for the gate to be read or switched on) is parked, never stuck
    # and never failed, and holds no other build up; the gate merges the commit he approved, and this piece then finds
    # the PR merged and reports it landed. One he denied holds the line with his note. There is no way round: a PR
    # whose head commit carries no approval is never merged here, whatever CI says and whatever this host runs.
    n = pr["number"]
    if not SANDBOX_GATE:   # switched off: no gate to wait for; the PR's head lands once CI is green on it
        r = _green_head(s, b, n, cwd, by)
        if "head" not in r:
            return r
        head = r["head"]
    try:
        gate = prci.gate(n, cwd) if SANDBOX_GATE else {"state": "off", "sha": head}
    except (RuntimeError, OSError, ValueError, subprocess.TimeoutExpired) as e:
        return {"ok": True, "id": b["id"], "state": "approval", "gate": "unread", "sha": "", **_gh(e),
                "note": f"the sandbox gate could not be read for PR #{n} ({str(e)[:200]}); nothing merges until it can be read, and it is read again every pass"}
    if gate["state"] == "pending":
        return {"ok": True, "id": b["id"], "state": "approval", "gate": "pending", "sha": gate["sha"],
                "note": f"PR #{n} waits for Brett's answer in the sandbox (commit {gate['sha'][:8]}); nothing merges until he approves it"}
    if gate["state"] == "none":   # no answer on this commit: not shown yet (the gate takes one build at a time), or no gate here
        note = (f"PR #{n} waits its turn at the sandbox gate (it shows one build at a time); nothing merges until Brett approves its commit"
                if prci.gate_installed() else
                f"PR #{n} has no answer from the sandbox gate, and the gate is not switched on on this host (deploy/sandbox-gate.mjs --install); nothing merges without Brett's approval of its commit")
        return {"ok": True, "id": b["id"], "state": "approval", "gate": "queued" if prci.gate_installed() else "off", "sha": gate["sha"], "note": note}
    if gate["state"] == "failed" and GATE_CONFLICT_RE.search(gate.get("note") or ""):
        # the gate could not pull main into the branch (a conflict) and never tries that commit again: the fix run
        # merges main in and resolves it, and the build's new head is a new commit, which goes back to the sandbox
        note = f"PR #{n} could not be put in the sandbox ({gate['note'][:160]}); a fix run merges {prci.BASE} in and resolves the conflict, and the new commit is asked again"
        try:
            s.report({"id": b["id"], "status": "fix-pr", "note": note, "ci": {"state": fixer.CONFLICT, "url": ""}}, by)
        except Exception as e2:  # noqa: BLE001
            return {"ok": False, "id": b["id"], "state": "failed", "gate": "failed", "sha": gate["sha"], "note": f"{note}; the move to fix-pr was refused: {_refusal(e2)}"[:400]}
        return {"ok": True, "id": b["id"], "state": "conflict", "reported": "fix-pr", "gate": "failed", "sha": gate["sha"], "note": note}
    if gate["state"] in ("denied", "failed"):
        note = (f"Brett denied PR #{n} in the sandbox" if gate["state"] == "denied" else f"PR #{n} could not be put in the sandbox") + (f": {gate['note']}" if gate.get("note") else "")
        return {"ok": False, "id": b["id"], "state": "failed", "gate": gate["state"], "sha": gate["sha"], "note": note[:400]}
    if gate["state"] == "approved":
        # his approval, or the gate's own pass for a build that changes no screen (it did not wait for him)
        yes = (f"PR #{n} changes no screen, so it did not wait for Brett in the sandbox (commit {gate['sha'][:8]})" if gate.get("noScreen")
               else f"Brett approved commit {gate['sha'][:8]} of PR #{n} in the sandbox")
        if not prci.merges_itself():
            return {"ok": True, "id": b["id"], "state": "approval", "gate": "approved", "sha": gate["sha"],
                    "note": f"{yes}; the sandbox gate merges it once CI is green"}
        # the gate leaves the merge to others (GATE_MERGE=off): the commit he approved is the one merged, and only
        # once CI is green on that very commit (the gate may have pulled main into the branch since the build's CI ran)
        if gate["sha"] != head:
            try:
                ci = prci.ci_state(f"claude/pv1-{b['id']}", gate["sha"], cwd)
            except (RuntimeError, OSError, ValueError, subprocess.TimeoutExpired) as e:
                ci = {"state": "unread", "note": str(e)[:200]}
            if ci.get("state") != "green":
                return {"ok": True, "id": b["id"], "state": "approval", "gate": "approved", "sha": gate["sha"],
                        "note": f"{yes}; it merges once CI is green on that commit ({ci.get('note') or ci.get('state')})"[:400]}
        head = gate["sha"]
    elif gate["state"] not in ("merged", "off"):   # a state this piece does not know is never a yes
        return {"ok": True, "id": b["id"], "state": "approval", "gate": "unread", "sha": gate.get("sha") or "",
                "note": f"the sandbox gate answered something this pipeline does not know for PR #{n} ({str(gate['state'])[:40]}); nothing merges"}
    if b["status"] == "built":
        try:
            s.report({"id": b["id"], "status": "landing", "note": f"merging PR #{pr['number']} into main"}, by)
        except Exception as e:  # noqa: BLE001
            return {"ok": False, "id": b["id"], "state": "refused", "note": _refusal(e)}
    try:
        m = prci.land(b, pr["number"], head, cwd)
    except prci.Conflict as e:
        note = f"{str(e)[:300]}; a fix run merges {prci.BASE} in and resolves the conflict"
        try:
            s.report({"id": b["id"], "status": "fix-pr", "note": note, "ci": {"state": fixer.CONFLICT, "url": ""}}, by)
        except Exception as e2:  # noqa: BLE001
            return {"ok": False, "id": b["id"], "state": "failed", "note": f"{note}; the move to fix-pr was refused: {_refusal(e2)}"}
        return {"ok": True, "id": b["id"], "state": "conflict", "reported": "fix-pr", "note": note}
    except (ValueError, RuntimeError, OSError, subprocess.TimeoutExpired) as e:
        why = f"PR #{pr['number']} did not land: {str(e)[:300]}"
        if not SANDBOX_GATE and prci.GATE_CONTEXT in str(e):
            why = (f"stuck: PR #{pr['number']} did not land because GitHub requires the '{prci.GATE_CONTEXT}' status, and the sandbox gate is "
                   f"switched off, so nothing writes it ({str(e)[:200]}). Take it out of {prci.BASE}'s required checks, or switch the gate on")
        try:
            s.report({"id": b["id"], "status": "built", "note": why}, by)
        except Exception:  # noqa: BLE001
            pass
        return {"ok": False, "id": b["id"], "state": "failed", **_gh(e), "note": why}
    out: dict[str, Any] = {"ok": True, "id": b["id"], "state": "landed", **m}
    try:
        s.report({"id": b["id"], "status": "landed", "note": m["note"], "merged": {"sha": m["sha"]},
                  "pr": {**{k: v for k, v in pr.items() if k in ("number", "url", "base", "stackedOn")}, "state": "merged"}}, by)
    except Exception as e:  # noqa: BLE001 — refused report: the merge happened, the answer says so
        out.update(ok=False, refused=_refusal(e))
    try:
        out["removed"] = launcher.cleanup(b["id"]) + prci.delete_branches(b, launcher.root()) + jam.clear_build(b) + together.clear_build(b)
        if jam.is_sub(b) and subbuild.drop_kept({"branch": jam.origin(b).get("branch")}):   # its unfinished work is on main now
            out["removed"].append(str(jam.origin(b).get("branch")))
    except (ValueError, RuntimeError, OSError, subprocess.TimeoutExpired) as e:
        out["removed"] = [f"clean-up failed: {str(e)[:200]}"]
    return out


def give_up(item_id: str, why: str = "", by: str = "pipeline") -> dict[str, Any]:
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


def kill_steps(by: str = "pipeline") -> dict[str, Any]:
    """Stop every running step Build Studio asks to stop (`pipeline.kills`: the time cap's Stop, a person's Stop, the
    loop check). The run's session is ended, exactly that one (the stage it is on), and the step is reported failed
    with who asked and why: it then takes its normal path (it leaves for a sub build when something is left to land,
    `move_failed`; else the build fails, or Brett re-plans it). Works while paused.
    A kill of a build in the other lane is left for that lane's pass. Returns {ok, killed: [...], left: [...]}."""
    s = studio()
    asked = s.kills() if hasattr(s, "kills") else []
    builds = {b["id"]: b for b in s.running()} if asked else {}
    killed, left = [], []
    for k in asked:
        b = builds.get(k.get("id"))
        st = next((x for x in (b or {}).get("steps") or [] if x.get("id") == k.get("step")), None)
        if b is None or st is None or st.get("status") != "running":
            continue
        here = {"id": b["id"], "step": st["id"], "reason": k.get("reason") or "kill", "by": k.get("by") or ""}
        stopped = "its session was already gone"
        wt = launcher.data_dir() / "worktrees" / b["id"]
        try:
            base = launcher.launch_plan(b, st["id"])["name"]
            names = [jam.run_name(base, stage) for stage in jam.STAGES]
            if not launcher.host_ready():
                hit = jam.stop_runs(names)
                stopped = f"stopped {', '.join(hit)}" if hit else stopped
        except ValueError:
            names = []
        why = {"loop": "the loop check stopped it", "asked": "stopped by hand"}.get(str(k.get("reason")), "stopped")   # Build Studio's reasons: asked | loop
        note = f"{why}{' by ' + k['by'] if k.get('by') else ''}{': ' + str(k.get('what'))[:200] if k.get('what') else ''} ({stopped})"
        try:
            s.report({"id": b["id"], "steps": [{"id": st["id"], "status": "failed", "result": note[:500]}]}, by)
        except Exception as e:  # noqa: BLE001 — refused: asked again on the next pass (the run is already stopped)
            left.append({**here, "refused": _refusal(e)})
            continue
        if wt.is_dir():
            jam.clear_step(st["id"])   # the step is over: its next trip starts from a first try
        killed.append({**here, "stopped": stopped, "note": note})
    return {"ok": True, "killed": killed, "left": left,
            "note": f"{len(killed)} step{'' if len(killed) == 1 else 's'} stopped" if killed or left else "no step is asked to stop"}


def fix_library(b: dict[str, Any]) -> str:
    """Build Studio's Fix Library as text for a fix run's brief (`pipeline.fixes`; PIPELINE.md, section 7): failures
    seen before, each with what fixes it. '' when there is none or this Build Studio has no library."""
    s = studio()
    if not hasattr(s, "fixes"):
        return ""
    try:
        return str(s.fixes(b["id"]) or "").strip()
    except Exception:  # noqa: BLE001 — a fix run goes on without the library
        return ""


FIX_NAMES = 10   # fix-run names tried when stopping a build (fix1 … fix10: above any fix cap, abandoned attempts included)


def run_names(b: dict[str, Any]) -> list[str]:
    """Every headless run name a build can have: each step's run and its jam-fix stages, and its fix runs."""
    bid = b["id"]
    names = []
    for st in b.get("steps") or []:
        for base in together.names(bid, str(st.get("id"))):   # its first run and its runs after a clash
            names += [jam.run_name(base, stage) for stage in jam.STAGES]
    names += [f"pv1-{bid}-{fixer.fix_step(n)}"[:launcher.NAME_MAX] for n in range(1, FIX_NAMES + 1)]
    return names


def stop(item_id: str = "", dry_run: bool = False, by: str = "pipeline") -> dict[str, Any]:
    """Stop a running build Build Studio was asked to pull back (recall: `stop` on the build) and leave nothing behind:
    its headless runs stopped (steps, jam-fix tries, fix runs: their tmux sessions, exactly those), every open PR from its
    branches closed with a comment (never merged), its branches deleted on origin, its worktrees, local branches and brief
    files removed. Only once nothing is left does it report the build back (status = stop.to, with `stopped`: what was
    stopped, closed and removed). GitHub trouble or anything still there: nothing is reported, the answer says what is
    left and the next pass tries again from where it stopped (every part is a no-op once done). Works while paused (it
    frees the line); never touches another build's runs, PRs, branches or worktrees. No id = the first build asked to stop."""
    s = studio()
    run = s.running()
    b = next((x for x in run if x["id"] == item_id), None) if item_id else next((x for x in run if x.get("stop")), None)
    if b is None:
        return {"ok": True, "state": "none", "note": f"{item_id} is not in the pipeline" if item_id else "no build is asked to stop"}
    if not b.get("stop"):
        return {"ok": False, "id": b["id"], "state": "refused", "note": f"{b['id']} is not asked to stop (recall it in Build Studio)"}
    to, names = b["stop"]["to"], run_names(b)
    known = [n for n in [((b.get("build") or {}).get("pr") or {}).get("number"),
                         *[x.get("number") for x in (b.get("build") or {}).get("fixPrs") or [] if x.get("state") in ("open", "green", "red")]] if isinstance(n, int)]
    if dry_run:
        return {"ok": True, "id": b["id"], "state": "plan", "dryRun": True, "to": to, "runs": names, "prs": known,
                "note": f"would stop its runs, close its open PRs ({', '.join(f'#{n}' for n in known) or 'none known'}, and any other from its branches), "
                        f"delete its branches on origin, remove its worktrees, local branches and briefs, then report it back to {to}"}
    if (nh := _no_hands(b["id"])):
        return nh
    stopped = jam.stop_runs(names)
    r = launcher.root()
    why = f"Recalled in Build Studio{' by ' + b['stop']['by'] if b['stop'].get('by') else ''}{': ' + b['stop']['why'] if b['stop'].get('why') else ''}; closed without merging."
    closed: list[str] = []
    try:
        for pr in prci.open_prs(b, r):
            prci.close_pr(pr["number"], r, why)
            closed.append(f"PR #{pr['number']}")
        removed = prci.delete_branches(b, r, strict=True)
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as e:
        return {"ok": False, "id": b["id"], "state": "failed", **_gh(e), "stoppedRuns": stopped, "closed": closed,
                "note": f"stopping: {str(e)[:300]}; nothing reported, the next pass tries again"}
    try:
        removed += launcher.cleanup(b["id"]) + launcher.remove_briefs(b["id"])
        # the retry markers and start commits are refs of the shared repo: removing the worktree leaves them, and a
        # step sent again would be read as still on its old try (the jam of Dec 25 2026)
        removed += jam.clear_build(b) + together.clear_build(b)
        left = launcher.leftovers(b["id"]) + [f"session {x}" for x in jam.stop_runs(names)]
        left += [f"marker {x}" for st in b.get("steps") or [] for x in jam.markers(str(st.get("id") or ""), start=True)]
        left += [f"marker {x}" for x in together.markers(b)]
        left += [f"branch {x} on origin" for x in prci.remote_branches(b, r)]
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as e:
        return {"ok": False, "id": b["id"], "state": "failed", **_gh(e), "stoppedRuns": stopped, "closed": closed, "removed": removed,
                "note": f"stopping: {str(e)[:300]}; nothing reported, the next pass tries again"}
    if left:
        return {"ok": False, "id": b["id"], "state": "failed", "stoppedRuns": stopped, "closed": closed, "removed": removed, "left": left,
                "note": f"stopping: still there: {', '.join(left)[:300]}; nothing reported, the next pass tries again"}
    note = (f"stopped and cleared: {len(stopped)} run{'' if len(stopped) == 1 else 's'} stopped, "
            f"{', '.join(closed) + ' closed' if closed else 'no open PR'}, {len(removed)} branch{'' if len(removed) == 1 else 'es'}/worktree{'' if len(removed) == 1 else 's'}/brief{'' if len(removed) == 1 else 's'} removed; back to {to}")
    out = {"ok": True, "id": b["id"], "state": "stopped", "to": to, "stoppedRuns": stopped, "closed": closed, "removed": removed, "note": note}
    try:
        s.report({"id": b["id"], "status": to, "note": note, "stopped": {"stoppedRuns": stopped, "closed": closed, "removed": removed}}, by)
    except Exception as e:  # noqa: BLE001 — everything is gone; the report tries again next pass (a stop is idempotent)
        out.update(ok=False, state="failed", refused=_refusal(e))
    return out


PARTS = ["splitter", "runner plan", "step launch", "step finish", "jam fix", "pr", "ci watch", "fix run", "fix pr", "fix merge",
         "lander", "sandbox gate", "driver", "test lane", "stop", "kills"]


def open_fix(b: dict[str, Any]) -> tuple[int, dict[str, Any]] | None:
    """The build's latest fix PR when it is still open or green (attempt number = its place in fixPrs), else None."""
    fx = (b.get("build") or {}).get("fixPrs") or []
    if fx and isinstance(fx[-1].get("number"), int) and fx[-1].get("state") in ("open", "green"):
        return len(fx), fx[-1]
    return None
