"""A build's speed numbers (build p-a22af5e9, Dec 31 2026).

    python3 apps/devconsole/plugins/pipeline/host/test_build_stats.py      (exit 1 on a failure)

Loads host/build_stats.py on its own (pure: no store, no files; the clock is handed in). Fails when:
- desktop part 2 (p-6b1ca5c2, its real record from Build Studio, trimmed to what the numbers read) does not match the
  sum worked out by hand below
- a failed try is not under "tries that failed", or is counted twice (the parts must add up to the build's minutes)
- the causes are not sorted biggest first
- a build with a thin history is not partial, or gets numbers it has no history for
- history() / fill_in() / step_times() give the wrong shape or order
"""
from __future__ import annotations

import copy
import importlib.util
import pathlib
import sys
from datetime import datetime, timezone

HERE = pathlib.Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("pipeline_build_stats", HERE / "build_stats.py")
bs = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(bs)

fails: list[str] = []
passed = 0


def check(ok: bool, what: str) -> None:
    global passed
    if ok:
        passed += 1
    else:
        fails.append(what)


def ts(iso: str) -> float:
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()


def utc(t: float) -> datetime:
    return datetime.fromtimestamp(t, timezone.utc).replace(tzinfo=None)


def h(at: str, fr: str, to: str, why: str = "") -> dict:
    return {"at": at, "by": "pipeline", "from": fr, "to": to, "why": why}


# Desktop part 2 (p-6b1ca5c2), read from Build Studio on Dec 31 2026 (build-studio.plan), the fields the numbers read.
DESKTOP2 = {
    "id": "p-6b1ca5c2", "title": "Desktop, part 2: Build Studio containers, sub-steps, reading view and the drop-down fix",
    "status": "landed", "startedAt": "2026-12-31T08:36:00.807Z", "finishedAt": "2026-12-31T12:35:39.369Z",
    "build": {"merged": {"at": "2026-12-31T12:35:39.369Z"}, "pr": {"number": 1308},
              "fixPrs": [{"number": 1309, "at": "2026-12-31T12:33:47.437Z", "touches": ["_claude/memory/STATUS.md"]}]},
    "buildSteps": [
        {"id": "s-c8bc5201", "title": "Sub-steps: data model, store, brief to the pipeline and contract", "status": "done", "minutes": 30,
         "runAt": "2026-12-31T08:36:06.449Z", "updatedAt": "2026-12-31T09:19:09.596Z", "after": [], "result": "try 1 of 3: changed 7 files"},
        {"id": "s-8883362c", "title": "Fix: drop-downs in Build Studio close by themselves after a second", "status": "done", "minutes": 30,
         "runAt": "2026-12-31T08:36:18.724Z", "updatedAt": "2026-12-31T09:27:09.190Z", "after": [], "result": "try 1 of 3: changed 9 files"},
        {"id": "s-92aa6a0d", "title": "Sub-steps: voice and axHub commands", "status": "done", "minutes": 20,
         "runAt": "2026-12-31T09:19:14.796Z", "updatedAt": "2026-12-31T09:33:07.228Z", "after": ["s-c8bc5201"], "result": "try 1 of 3: changed 4 files"},
        {"id": "s-ab159b90", "title": "Collapsible containers on Plans and an open plan", "status": "done", "minutes": 30,
         "runAt": "2026-12-31T09:27:14.304Z", "updatedAt": "2026-12-31T09:55:08.546Z", "after": ["s-8883362c"], "result": "try 1 of 3: changed 10 files"},
        {"id": "s-548d1625", "title": "Steps: click shows a reading view, Edit shows the fields", "status": "done", "minutes": 30,
         "runAt": "2026-12-31T09:55:12.862Z", "updatedAt": "2026-12-31T10:45:10.327Z", "after": ["s-c8bc5201", "s-92aa6a0d", "s-ab159b90"],
         "result": "try 2 of 3: changed 6 files"},
        {"id": "s-e518122d", "title": "Sub-steps on the screen: add, list, read, edit, move, remove with undo", "status": "done", "minutes": 30,
         "runAt": "2026-12-31T10:45:14.507Z", "updatedAt": "2026-12-31T11:33:07.370Z", "after": ["s-c8bc5201", "s-92aa6a0d", "s-548d1625"],
         "result": "try 1 of 3: changed 5 files"},
        {"id": "s-782f869c", "title": "Prove it", "status": "skipped", "minutes": 25, "updatedAt": "2026-12-31T09:45:00.190Z",
         "after": ["s-c8bc5201", "s-8883362c"], "result": "Not run: taken out of this build by Brett (voice, Dec 31 2026)."},
    ],
    "history": [
        h("2026-12-31T03:24:23.999Z", "", "planned"), h("2026-12-31T03:25:33.025Z", "planned", "queued"),
        h("2026-12-31T05:39:11.801Z", "queued", "splitting"), h("2026-12-31T05:39:12.733Z", "splitting", "building"),
        h("2026-12-31T05:53:14.947Z", "building", "planned", "stopped and cleared"),  # an earlier run, stopped
        h("2026-12-31T08:28:58.604Z", "planned", "queued"), h("2026-12-31T08:36:00.809Z", "queued", "splitting"),
        h("2026-12-31T08:36:02.624Z", "splitting", "building"),
        h("2026-12-31T09:06:39.380Z", "building", "building", "step 1 over its time cap"),
        h("2026-12-31T11:33:17.420Z", "building", "testing", "PR #1308 opened"),
        h("2026-12-31T11:57:06.675Z", "testing", "fix-pr", "PR #1308 CI red (failure): Build engine sweep (Node)"),
        h("2026-12-31T12:03:13.975Z", "fix-pr", "testing", "fix 1: PR #1309 opened"),
        h("2026-12-31T12:35:24.212Z", "testing", "built", "PR #1308 CI green"),
        h("2026-12-31T12:35:38.502Z", "built", "landing"), h("2026-12-31T12:35:39.369Z", "landing", "landed"),
    ],
}
NOW = ts("2027-01-01T00:00:00Z")


def lost_of(sp: dict) -> dict[str, float]:
    return {x["cause"]: x["minutes"] for x in sp["lost"]}


# ---- desktop part 2, by hand ---------------------------------------------------------------------------------------
# Start 08:36:00.807 (this run; the run stopped at 05:53 does not count), landed 12:35:39.369 = 239.64 min -> 240.
# Steps ran (runAt -> updatedAt): s1 43.05, s2 50.84, s3 13.87, s4 27.90, s5 49.96, s6 47.88 = 233.50 step-minutes.
# Step window 08:36:06.449 -> 11:33:07.370 = 177.02 min; 233.50 / 177.02 = 1.32 -> 1.3 of 6 slots busy.
# Longest chain, followed back from the last step: s6 waits on s5 (ended 10:45:10), s5 on s4 (09:55:08), s4 on s2
# (09:27:09), s2 on nothing: s2 -> s4 -> s5 -> s6, four steps one after another on the Build Studio screen files,
# 50.84 + 27.90 + 49.96 + 47.88 = 176.58 -> 177 min.
# Least it could have taken = the longest single step, s2 50.84; waiting on another step = 176.58 - 50.84 = 125.74.
# Checks: testing 11:33:17 -> fix-pr 11:57:07 = 23.82 min red (tries that failed), fix run 11:57:07 -> 12:03:14 = 6.12
# (tries that failed: the same checks all over again because of 7 lines of notes in STATUS.md), the green checks
# 12:03:14 -> 12:35:24 = 32.17 (checks).  Tries that failed = 23.82 + 6.12 = 29.94.
# An empty slot: split 5.6 s, gaps on the chain 12.3 + 5.1 + 4.3 + 4.2 s, opening the PR 10.1 s, landing 15.2 s = 0.95.
# Sum: 50.84 + 125.74 + 32.17 + 29.94 + 0.95 = 239.64 = the build's minutes.
# Partial: s5 is on try 2 and how long try 1 ran is not kept; the minutes steps 5 and 6 waited on the whole CI set
# inside the step, and the 11.5 min of the single Theme swap check, are not in the record either.
sp = bs.speed(copy.deepcopy(DESKTOP2), slots=6, now=NOW)
check(sp["minutes"] == 240, f"desktop 2 minutes: {sp['minutes']} != 240")
check(sp["landed"] is True, "desktop 2 landed")
check(sp["slots"] == 6, "slots")
check(sp["slotsBusyAvg"] == 1.3, f"desktop 2 slots busy: {sp['slotsBusyAvg']} != 1.3")
check(sp["longestChain"] == ["s-8883362c", "s-ab159b90", "s-548d1625", "s-e518122d"], f"desktop 2 chain: {sp['longestChain']}")
check(sp["longestChainMinutes"] == 177, f"desktop 2 chain minutes: {sp['longestChainMinutes']}")
L = lost_of(sp)
check(L == {"waiting on another step": 125.7, "checks": 32.2, "tries that failed": 29.9, "an empty slot": 0.9}, f"desktop 2 lost: {L}")
check([x["cause"] for x in sp["lost"]] == ["waiting on another step", "checks", "tries that failed", "an empty slot"], "desktop 2 order")
check(abs(sum(L.values()) + 50.84 - 239.64) < 0.3, f"desktop 2 parts add up: {sum(L.values()) + 50.84}")
check(sp["partial"] is True, "desktop 2 is partial (try 1 of step 5 and the in-step tests are not kept)")
check(sp["line"].startswith("240 minutes, 1.3 of 6 slots busy, longest chain 177 minutes; lost most to waiting on another step (126 min), then checks (32 min)"), sp["line"])
check(set(sp) == {"minutes", "landed", "slots", "slotsBusyAvg", "longestChainMinutes", "longestChain", "lost", "line", "partial"}, f"shape: {sorted(sp)}")

# the same build with its whole history kept (tries and in-step test minutes): no longer partial, still adds up
full = copy.deepcopy(DESKTOP2)
for s in full["buildSteps"]:
    if s["status"] == "done":
        s["testMinutes"] = 0
s5 = next(s for s in full["buildSteps"] if s["id"] == "s-548d1625")
s5["tries"] = [{"at": "2026-12-31T09:55:12.862Z", "end": "2026-12-31T10:15:12.862Z", "state": "failed"},
               {"at": "2026-12-31T10:15:12.862Z", "end": "2026-12-31T10:45:10.327Z", "state": "done"}]
s5["testMinutes"] = 15
sp2 = bs.speed(full, now=NOW)
L2 = lost_of(sp2)
check(sp2["partial"] is False, "a full history is not partial")
# s5: 49.96 = 20 failed + 15 tests + 14.96 work; chain net = 50.84 + 27.90 + 14.96 + 47.88 = 141.58; least 50.84
check(L2.get("tries that failed") == 49.9, f"failed try under tries that failed: {L2}")  # 29.94 + 20
check(L2.get("tests") == 15.0, f"tests: {L2}")
check(L2.get("waiting on another step") == 90.7, f"waiting: {L2}")  # 141.58 - 50.84 = 90.74, the failed try not in it
check(abs(sum(L2.values()) + 50.84 - 239.64) < 0.3, f"a failed try is not counted twice: {sum(L2.values()) + 50.84}")
check(sp2["minutes"] == 240 and sp2["longestChainMinutes"] == 177, "minutes and chain unchanged by the split of a step's time")

# ---- a small build with a failed try, sums by hand ----------------------------------------------------------------
T0 = "2026-12-31T10:00:00Z"


def at(minutes: float) -> str:
    return utc(ts(T0) + minutes * 60).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


tried = {
    "id": "p-try", "title": "A build with a failed try", "status": "landed", "startedAt": at(0), "finishedAt": at(60),
    "buildSteps": [
        {"id": "a", "status": "done", "minutes": 10, "runAt": at(1), "updatedAt": at(31), "after": [], "testMinutes": 0,
         "result": "try 2 of 3: changed 2 files",
         "tries": [{"at": at(1), "end": at(13), "state": "failed"}, {"at": at(13), "end": at(31), "state": "done"}]},
        {"id": "b", "status": "done", "minutes": 10, "runAt": at(1), "updatedAt": at(21), "after": [], "testMinutes": 0},
    ],
    "history": [h(at(0), "queued", "splitting"), h(at(0.5), "splitting", "building"), h(at(31), "building", "testing"),
                h(at(55), "testing", "built"), h(at(60), "built", "landed")],
}
st = bs.speed(tried, now=NOW)
Lt = lost_of(st)
# 60 min: split 1 (empty), a ran 1..31 (12 failed + 18 work), b 1..21 (20 work, the longest single step), the chain is
# just a (b ends earlier): least = min(20, 18) = 18, waiting 0; checks 31..55 = 24; built -> landed 5 (empty).
# 1 + 12 + 18 + 24 + 5 = 60.
check(st["minutes"] == 60, f"try build minutes {st['minutes']}")
check(st["longestChain"] == ["a"], f"try build chain {st['longestChain']}")
check(Lt == {"checks": 24.0, "tries that failed": 12.0, "an empty slot": 6.0}, f"try build lost: {Lt}")
check(abs(sum(Lt.values()) + 18 - 60) < 0.05, "try build adds up (the failed try once)")
check(st["slotsBusyAvg"] == round(50 / 30, 1), f"try build busy {st['slotsBusyAvg']}")
check(st["partial"] is False, "try build has its whole history")
check(st["line"] == "60 minutes, 1.7 of 6 slots busy, longest chain 30 minutes; lost most to checks (24 min), then tries that failed (12 min), then an empty slot (6 min)", st["line"])

# a step on try 2 with no tries kept: partial, its minutes stay in the step (no guess at the failed part)
guess = copy.deepcopy(tried)
del guess["buildSteps"][0]["tries"]
sg = bs.speed(guess, now=NOW)
check(sg["partial"] is True and "tries that failed" not in lost_of(sg), f"no guess at a failed try: {sg['lost']}")

# a whole failed step counts as a try that failed; a red check and its fix run too
red = copy.deepcopy(tried)
red["buildSteps"][1]["status"] = "failed"
red["history"][3:3] = []
red["history"] = [h(at(0), "queued", "splitting"), h(at(0.5), "splitting", "building"), h(at(31), "building", "testing"),
                  h(at(40), "testing", "fix-pr"), h(at(45), "fix-pr", "testing"), h(at(55), "testing", "built"), h(at(60), "built", "landed")]
sr = bs.speed(red, now=NOW)
Lr = lost_of(sr)
check(Lr.get("checks") == 10.0 and Lr.get("tries that failed") == 12 + 9 + 5, f"red check + fix run under tries that failed: {Lr}")

# ---- sorted biggest first, ties in a fixed order --------------------------------------------------------------------
for b in (DESKTOP2, tried, red, full):
    ms = [x["minutes"] for x in bs.speed(copy.deepcopy(b), now=NOW)["lost"]]
    check(ms == sorted(ms, reverse=True), f"{b['id']} lost sorted biggest first: {ms}")

# ---- thin history ---------------------------------------------------------------------------------------------------
thin = {"id": "p-thin", "title": "Old build", "status": "landed", "startedAt": at(0), "finishedAt": at(90),
        "steps": [{"id": "x", "status": "done", "title": "Something"}], "history": []}
s_thin = bs.speed(thin, now=NOW)
check(s_thin["partial"] is True, "thin history is partial")
check(s_thin["minutes"] == 90 and s_thin["landed"] is True, f"thin: what can be worked out is: {s_thin}")
check(s_thin["lost"] == [] and s_thin["longestChain"] == [] and s_thin["slotsBusyAvg"] == 0.0, f"thin: no guesses: {s_thin}")
check("does not have all of it" in s_thin["line"], s_thin["line"])
nostart = bs.speed({"id": "p-none", "status": "planned", "history": []}, now=NOW)
check(nostart["partial"] is True and nostart["minutes"] == 0, "never started: partial, no minutes")
# no startedAt: the last move out of the queue in the history is the start
nos = copy.deepcopy(DESKTOP2)
del nos["startedAt"]
check(bs.speed(nos, now=NOW)["minutes"] == 240, "start read from the history when startedAt is missing")

# ---- not landed: to now -----------------------------------------------------------------------------------------------
running = copy.deepcopy(tried)
running["status"] = "testing"
del running["finishedAt"]
running["history"] = running["history"][:3]
sn = bs.speed(running, now=ts(at(41)))
check(sn["minutes"] == 41 and sn["landed"] is False and lost_of(sn).get("checks") == 10.0, f"not landed counts to now: {sn}")

# ---- history(), fill_in(), step_times() ---------------------------------------------------------------------------
many = []
for n in range(25):
    b = copy.deepcopy(tried)
    b["id"], b["title"] = f"p-{n:02d}", f"Build {n}"
    shift = (24 - n) * 3600  # listed newest first, so history() must sort
    mv = lambda iso: utc(ts(iso) + shift).isoformat() + "Z"  # noqa: E731
    b["startedAt"], b["finishedAt"] = mv(b["startedAt"]), mv(b["finishedAt"])
    for x in b["history"]:
        x["at"] = mv(x["at"])
    for s in b["buildSteps"]:
        s["runAt"], s["updatedAt"] = mv(s["runAt"]), mv(s["updatedAt"])
        for t in s.get("tries", []):
            t["at"], t["end"] = mv(t["at"]), mv(t["end"])
    many.append(b)
many.append({"id": "p-planned", "status": "planned", "history": []})
hist = bs.history(many, last=20, now=NOW)
check(len(hist) == 20, f"history keeps the last 20: {len(hist)}")
check([x["id"] for x in hist] == [f"p-{n:02d}" for n in range(19, -1, -1)], f"history oldest first: {[x['id'] for x in hist][:3]}")
check(set(hist[0]) == {"id", "title", "minutes", "slotsBusyAvg", "landed"}, f"history shape {sorted(hist[0])}")
filled = bs.fill_in(many, now=NOW)
check(len(filled) == 25 and all("speed" in b for b in many[:25]) and "speed" not in many[25], "fill_in keeps speed on every started build")
check(many[0]["speed"]["minutes"] == 60 and many[0]["speed"]["partial"] is False, "fill_in numbers")
thin_list = [copy.deepcopy(thin)]
bs.fill_in(thin_list, now=NOW)
check(thin_list[0]["speed"]["partial"] is True, "fill_in marks a thin build partial")

times = bs.step_times([DESKTOP2, tried], now=NOW)
check(times["fix"]["steps"] == 1 and times["fix"]["plannedMinutes"] == 30.0 and times["fix"]["realMinutes"] == 50.8, f"step_times fix: {times.get('fix')}")
check(times["data"]["ratio"] == 1.44, f"step_times data: {times.get('data')}")
check("skipped" not in str(times) and sum(v["steps"] for v in times.values()) == 8, f"step_times counts done steps with times only: {times}")
check(bs.step_kind({"title": "Split host/splitter.py into pieces first"}) == "split", "split kind")
check(bs.step_kind({"kind": "docs", "title": "Fix"}) == "docs", "own kind wins")

print(f"build_stats: {passed} passed, {len(fails)} failed")
for f in fails:
    print("FAIL", f)
sys.exit(1 if fails else 0)
