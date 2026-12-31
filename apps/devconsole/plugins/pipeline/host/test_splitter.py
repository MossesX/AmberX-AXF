"""The splitter cuts to fill every slot, and its split is scored before the build starts (Dec 31 2026, build p-a22af5e9).

    python3 apps/devconsole/plugins/pipeline/host/test_splitter.py      (exit 1 on a failure)
    run(SP, check, tmp)                                                 (from another test file)

Brett, Dec 31 2026: "This pipeline should take up all the slots. I need speed. I need it to be faster. Period."

No live model call: the model is replaced by recorded answers. Fails when:
- desktop part 2 or the X Gallery plan, split again on paper, does not come out with a shorter longest chain and more
  busy slots than it had (as they ran: 1.3 and 1.4 of 6 slots busy)
- anything of a plan is dropped (a planning step no build step covers; a second answer that drops one is used)
- a one-line fix does not stay one step, or is sent back
- a split with fewer than four of six slots busy does not go back, goes back more than once, or the worse of the two
  answers is used
- a file wanted by four steps is not split first (a short first step, with a quick check, that the four wait for);
  one wanted by one step is not left alone; one that cannot be split safely is split, or its steps are made to wait
- the first line of the split log does not read "14 steps, about 45 minutes, 5 of 6 slots busy; the longest wait is ..."
- the brief lacks the goal in numbers, shapes first, real waits only, the quick check or the last builds' numbers, or
  still says two steps on the same file cannot run at the same time
- a step's "quickCheck" is not checked and kept on the step, or the log does not say which steps got one and why
"""
from __future__ import annotations

import importlib
import importlib.util
import json
import re
import sys
import tempfile
from pathlib import Path
from typing import Any, Callable

PL = "apps/devconsole/plugins/deals/"
DESK = "apps/devconsole/desk/"
LOG_LINE = re.compile(r"^\d+ steps?, about \d+(?:\.\d)? minutes, \d of 6 slots busy; (?:the longest wait is s\d+, about \d+(?:\.\d)? minutes on (?:s\d+|a free slot)\.|nothing waits\.)$")


def scratch(tmp: Path) -> Path:
    """A small repo: the Deals Desk plugin (a 600-line screen.ts with a test that reads it, a 600-line export.ts, a
    600-line list of data that is not code) and the desktop's screen files."""
    r = tmp / "fill-repo"
    big = "".join(f"export const row{i} = {i};\n" for i in range(600))
    files = {
        PL + "plugin.json": json.dumps({"label": "Deals Desk"}), PL + "screen.ts": big, PL + "screen.test.ts": "import './screen';\n",
        PL + "export.ts": big, PL + "export.test.ts": "import './export';\n", PL + "model.ts": "export const model = 1;\n",
        PL + "list.ts": "x\n", PL + "help.md": "x\n", PL + "data.json": "".join(f"{i}\n" for i in range(600)),
        DESK + "build-studio.tsx": "x\n", DESK + "build-studio.css": "x\n", DESK + "dropdown.tsx": "x\n", DESK + "reading.tsx": "x\n",
        "apps/xgallery/src/gallery.ts": "x\n",
    }
    for p, text in files.items():
        (r / p).parent.mkdir(parents=True, exist_ok=True)
        (r / p).write_text(text)   # axf-data: not data (a test's scratch repo)
    return r


def row(title: str, minutes: int, files: list[str], covers: list[str], deps: list[str] | None = None, why: str = "", quick: Any = None) -> dict[str, Any]:
    return {"title": title, "text": f"Do this: {title}.", "files": files, "dependsOn": deps or [], "why": why or ("its own part" if not deps else ""),
            "minutes": minutes, "model": "Opus", "modelWhy": "plain code", "covers": covers, "quickCheck": quick}


def plan(pid: str, title: str, steps: list[tuple[str, str]]) -> dict[str, Any]:
    return {"id": pid, "title": title, "steps": [{"id": f"{pid}-{i}", "title": t, "text": x} for i, (t, x) in enumerate(steps, 1)]}


def recorded(*answers: list[dict[str, Any]]) -> tuple[Callable[[str, Path], tuple[str, str]], list[str]]:
    """The model, replaced by recorded answers: the first to the first ask, the next to the next (the last one again
    after that). → (the asker, the prompts it was sent)."""
    asked: list[str] = []

    def ask(prompt: str, _r: Path) -> tuple[str, str]:
        asked.append(prompt)
        return json.dumps({"steps": answers[min(len(asked), len(answers)) - 1]}), ""
    return ask, asked


# Desktop part 2 (p-6b1ca5c2) as it ran: four 30-minute steps one after another on the same screen files and two
# 18-minute side steps; measured 1.3 of 6 slots busy (the same numbers as host/test_split_score.py)
SCREEN = [DESK + "build-studio.tsx", DESK + "build-studio.css"]
DESKTOP_PLAN = plan("p-desk2", "Desktop part 2", [
    ("Containers in Build Studio", "Rows fold into containers."), ("Sub-steps", "A step can hold sub-steps."),
    ("Drag between containers", "Drag a row from one container to another."), ("Keep what is open", "An open row stays open through a draw."),
    ("Drop-downs", "The desktop's own drop-down."), ("Reading view", "A reading view for long text.")])
DESKTOP_RAN = [
    row("Containers", 30, SCREEN, ["p1"]),
    row("Sub-steps", 30, SCREEN, ["p2"], ["s1"], "same screen files"),
    row("Drag between containers", 30, SCREEN, ["p3"], ["s2"], "same screen files"),
    row("Keep what is open", 30, SCREEN, ["p4"], ["s3"], "same screen files"),
    row("Drop-downs", 18, [DESK + "dropdown.tsx"], ["p5"]),
    row("Reading view", 18, [DESK + "reading.tsx"], ["p6"]),
]
# split again: one short first step makes the shared shape, and everything else starts right after it
DESKTOP_AGAIN = [
    row("The row shape every screen step uses", 8, [DESK + "rows.ts"], ["p1", "p2", "p3", "p4"],
        quick={"files": [DESK + "rows.ts"], "why": "eight steps build on `RowShape`"}),
    *[row(f"{name}, part {half}", 15, [SCREEN[half - 1]], [f"p{n}"], ["s1"], "needs `RowShape` from rows.ts")
      for n, name in enumerate(("Containers", "Sub-steps", "Drag between containers", "Keep what is open"), 1) for half in (1, 2)],
    row("Drop-downs", 15, [DESK + "dropdown.tsx"], ["p5"]),
    row("Reading view", 15, [DESK + "reading.tsx"], ["p6"]),
]

# The X Gallery port (p-745c87bb) as it ran: a chain of six 70-minute steps and three 56-minute side steps; measured
# 1.4 of 6 slots busy over 7 hours
XG_PLAN = plan("p-xg", "X Gallery port", [(f"Gallery part {i}", f"Port part {i} of the gallery.") for i in range(1, 7)]
               + [(f"Gallery side {i}", f"Side work {i}.") for i in range(1, 4)])
XG_RAN = ([{"id": f"g{i}", "minutes": 70, "dependsOn": [f"g{i - 1}"] if i > 1 else [], "why": "same gallery screen" if i > 1 else ""} for i in range(1, 7)]
          + [{"id": f"h{i}", "minutes": 56, "dependsOn": []} for i in range(1, 4)])
XG = "apps/xgallery/src/"
XG_AGAIN = [
    row("The gallery's shared types", 10, [XG + "gallery_types.ts"], [f"p{i}" for i in range(1, 7)],
        quick={"files": [XG + "gallery_types.ts"], "why": "every gallery step builds on `GalleryItem`"}),
    *[row(f"Gallery part {i}, piece {k}", 15, [XG + f"part{i}_{k}.ts"], [f"p{i}"], ["s1"], "needs `GalleryItem` from gallery_types.ts")
      for i in range(1, 7) for k in (1, 2, 3)],
    *[row(f"Gallery side {i}, piece {k}", 14, [XG + f"side{i}_{k}.ts"], [f"p{6 + i}"]) for i in range(1, 4) for k in (1, 2)],
]


def run(SP: Any, check: Callable[[bool, str], None], tmp: Path) -> None:
    SS = importlib.import_module(SP.__name__.rsplit(".", 1)[0] + ".split_score")
    SB = importlib.import_module(SP.__name__.rsplit(".", 1)[0] + ".split_brief")

    def ck(ok: Any, name: str, detail: Any = "") -> None:
        if not ok and detail != "":
            print(f"      {str(detail)[:1800]}")
        check(bool(ok), name)

    R = scratch(tmp)
    none = {"clashes": {}, "builds": []}   # no history: nothing is read from the host's own clash file in a test

    # 1. desktop part 2, split again on paper: a shorter longest chain and more busy slots than it had
    had = SS.score([{"id": f"s{i + 1}", "minutes": x["minutes"], "dependsOn": x["dependsOn"], "why": x["why"]} for i, x in enumerate(DESKTOP_RAN)], 6)
    ask, asked = recorded(DESKTOP_RAN, DESKTOP_AGAIN)
    d = SP.design(DESKTOP_PLAN, R, 6, asker=ask, numbers=none)
    sc = d.get("score") or {}
    ck(had["longestChainMinutes"] == 120 and had["busyAvg"] == 1.3, "desktop part 2 as it ran: a chain of 120 minutes, 1.3 of 6 slots busy", had)
    ck(d["by"] == "fable" and sc.get("longestChainMinutes", 999) < had["longestChainMinutes"] and sc.get("busyAvg", 0) > had["busyAvg"],
       "desktop part 2 split again on paper: a shorter longest chain and more busy slots than it had", [sc, d.get("sentBackNote")])
    ck(sc.get("longestChainMinutes") == 23 and sc.get("busyAvg", 0) >= 4 and len(d["steps"]) == 11, "desktop part 2: 11 steps, the longest chain 23 minutes, four or more of six slots busy", sc)
    ck(all(d["covers"].get(p["id"]) for p in DESKTOP_PLAN["steps"]) and SS.covers_all([p["id"] for p in DESKTOP_PLAN["steps"]], [{"id": x["id"], "planSteps": x["covers"]} for x in d["steps"]]),
       "desktop part 2: nothing of the plan is dropped (every planning step is covered by a build step)", d["covers"])

    # 2. a split with fewer than four of six slots busy goes back once and only once, and the better of the two is used
    ck(len(asked) == 2 and d["sentBack"] == 1 and d["asks"] == 1, "a split with fewer than four of six slots busy goes back once", [len(asked), d["sentBack"], d["asks"]])
    ck(SP.SENT_BACK in asked[1] and SP.SENT_BACK not in asked[0] and "1.3 of 6 slots busy" in asked[1] and "s1 (30 min) -> s2 (30 min) -> s3 (30 min) -> s4 (30 min)" in asked[1]
       and '"same screen files"' in asked[1] and "Your last answer was refused" not in asked[1],
       "sent back with exactly what is in the way: the slots busy, the chain that sets the length, the waits that name no exact thing", asked[1][-1500:] if len(asked) > 1 else "")
    ck([x["title"] for x in d["steps"]][:2] == ["The row shape every screen step uses", "Containers, part 1"] and "the second answer is used" in d["sentBackNote"],
       "the better of the two is used (the second: shorter chain, more slots busy), and the log says which", d["sentBackNote"])
    ask, asked = recorded(DESKTOP_RAN, DESKTOP_RAN, DESKTOP_AGAIN)
    d2 = SP.design(DESKTOP_PLAN, R, 6, asker=ask, numbers=none)
    ck(len(asked) == 2 and d2["sentBack"] == 1 and len(d2["steps"]) == 6 and "the first answer is kept" in d2["sentBackNote"],
       "and only once: a second answer that is no better is not sent back again, and the first is kept", [len(asked), d2["sentBackNote"]])
    worse = [row("All of it", 30, SCREEN, [f"p{i}" for i in range(1, 7)]), row("And then the rest", 30, SCREEN, ["p1"], ["s1"], "same screen")]
    ask, asked = recorded(DESKTOP_AGAIN[:4] + [row("The rest", 30, SCREEN, ["p3", "p4", "p5", "p6"], ["s1"], "needs `RowShape` from rows.ts")], worse)
    d3 = SP.design(DESKTOP_PLAN, R, 6, asker=ask, numbers=none)
    ck(len(asked) == 2 and len(d3["steps"]) == 5 and "the first answer is kept" in d3["sentBackNote"], "a second answer that is worse is not used: the first is kept", [len(asked), d3["sentBackNote"]])
    ask, asked = recorded(DESKTOP_RAN, DESKTOP_AGAIN[:-1])   # the second answer drops the plan's step 6
    d4 = SP.design(DESKTOP_PLAN, R, 6, asker=ask, numbers=none)
    ck(len(asked) == 2 and len(d4["steps"]) == 6 and all(d4["covers"].get(p["id"]) for p in DESKTOP_PLAN["steps"]) and "the first stands" in d4["sentBackNote"]
       and "p6" in d4["sentBackNote"], "nothing of a plan is dropped: a second answer that drops a planning step is never used", d4["sentBackNote"])
    ask, asked = recorded(DESKTOP_AGAIN)
    d5 = SP.design(DESKTOP_PLAN, R, 6, asker=ask, numbers=none)
    ck(len(asked) == 1 and d5["sentBack"] == 0 and d5["sentBackNote"] == "", "a split that keeps four or more of six slots busy is not sent back", [len(asked), d5["score"]])

    # 3. the X Gallery plan, split again on paper
    xhad = SS.score(XG_RAN, 6)
    ask, asked = recorded(XG_AGAIN)
    x = SP.design(XG_PLAN, R, 6, asker=ask, numbers=none)
    xs = x.get("score") or {}
    ck(xhad["longestChainMinutes"] == 420 and xhad["busyAvg"] == 1.4, "the X Gallery plan as it ran: a chain of 420 minutes, 1.4 of 6 slots busy", xhad)
    ck(x["by"] == "fable" and xs.get("longestChainMinutes", 999) < xhad["longestChainMinutes"] and xs.get("busyAvg", 0) > xhad["busyAvg"] and xs.get("busyAvg", 0) >= 4,
       "the X Gallery plan split again on paper: a shorter longest chain and more busy slots than it had", xs)
    ck(len(x["steps"]) == 25 and len(x["steps"]) > len(XG_PLAN["steps"]) and all(x["covers"].get(p["id"]) for p in XG_PLAN["steps"]) and len(asked) == 1,
       "the X Gallery plan: as many steps as it takes (25 from the plan's 9), nothing of the plan dropped", [len(x["steps"]), x["covers"]])

    # 4. the log line
    ck(LOG_LINE.match(x["log"][0]) and x["log"][0].startswith("25 steps, about ") and "; the longest wait is s" in x["log"][0] and LOG_LINE.match(d["log"][0]),
       'the split log\'s first line reads "14 steps, about 45 minutes, 5 of 6 slots busy; the longest wait is ..."', [x["log"][0], d["log"][0]])
    ck(d["log"][0] == SS.log_line(d["score"], 6) and any(ln.startswith("split: sent back once: the second answer is used") for ln in d["log"]),
       "the line is split_score's own, and the log says the split went back and which answer is built", d["log"][:4])
    ck(any(ln.startswith("split: the longest wait, s") and "needs `RowShape` from rows.ts" in ln for ln in d["log"]), "the log names the exact thing the longest wait is for", d["log"][:4])

    # 5. a one-line fix stays one step, and a plan that really is small is left small and says so
    fix = plan("p-fix", "Fix the title's typo", [("Fix the typo", "One line in the help page.")])
    ask, asked = recorded([row("Fix the typo", 5, [PL + "help.md"], ["p1"])])
    f = SP.design(fix, R, 6, asker=ask, numbers=none)
    ck(f["by"] == "fable" and len(f["steps"]) == 1 and len(asked) == 1 and f["sentBack"] == 0, "a one-line fix stays one step, and is not sent back", [len(f["steps"]), len(asked)])
    ck(f["log"][0] == "1 step, about 5 minutes, 1 of 6 slots busy; nothing waits." and "a small plan, left small" in f["small"] and any("a small plan, left small" in ln for ln in f["log"]),
       "a plan that really is small is left small, and says so", f["log"][:3])
    three = [row(f"Part {i}", 12, [PL + n], ["p1"]) for i, n in enumerate(("model.ts", "list.ts", "help.md"), 1)]
    ask, asked = recorded(three)
    t = SP.design(fix, R, 6, asker=ask, numbers=none)
    ck(len(asked) == 1 and t["sentBack"] == 0 and "nothing more to cut" in t["sentBackNote"],
       "short steps that wait for nothing are not sent back either: there is nothing more to cut, and the log says so", t["sentBackNote"])
    ask, asked = recorded([row("Part 1", 15, [PL + "model.ts"], ["p1"]), row("Part 2", 15, [PL + "list.ts"], ["p1"], ["s1"], "same screen"), row("Part 3", 15, [PL + "help.md"], ["p1"])])
    h = SP.design(fix, R, 6, asker=ask, numbers=none)
    ck(len(asked) == 1 and h["sentBack"] == 0 and "would take longer than a wider cut could save" in h["sentBackNote"] and SP.SEND_BACK_OVER == 30,
       "a build of half an hour or less on paper is not sent back: asking again would take longer than it could save", h["sentBackNote"])

    # 6. files: one wanted by four steps is split first; one wanted by one step is left alone
    deals = plan("p-deals", "Deals Desk: the screen", [("The deals screen", "Four parts of the screen."), ("The export", "Write the exporter.")])
    four = [*[row(f"Screen part {i}", 15, [PL + "screen.ts"], ["p1"]) for i in range(1, 5)], row("The exporter", 15, [PL + "export.ts"], ["p2"]),
            row("The model", 15, [PL + "model.ts"], ["p2"])]
    ask, asked = recorded(four)
    s = SP.design(deals, R, 6, asker=ask, numbers=none)
    first = s["steps"][0]
    ck(len(s["steps"]) == 7 and first["title"] == "Split deals/screen.ts into pieces first" and first.get("splits") == PL + "screen.ts" and first["files"] == [PL + "screen.ts"]
       and first["after"] == [] and "with nothing changed in how it works" in first["text"] and first["minutes"] <= 15,
       "a file wanted by four steps (600 lines) is split first: a short first step that moves it into pieces, nothing changed in how it works", first)
    ck([x["after"] for x in s["steps"][1:5]] == [["s1"]] * 4 and all("needs the pieces of deals/screen.ts" in x["why"] and "is split into pieces by step 1 first" in x["text"] for x in s["steps"][1:5]),
       "the four steps that want it wait only for that step, and say the exact thing they need", [(x["after"], x["why"]) for x in s["steps"][1:5]])
    ck(first["quickCheck"] and first["quickCheck"]["files"] == [PL + "screen.ts"] and s["quickChecks"].get("s1") and first["covers"] == [deals["steps"][0]["id"]],
       "the split step carries a quick check (the tests of just that file) and does a part of the planning step its file belongs to", [first["quickCheck"], first["covers"]])
    ck([x["after"] for x in s["steps"][5:]] == [[], []] and not any(x.get("splits") for x in s["steps"][1:])
       and not any(e["split"] for e in s["fileSplits"] if e["file"] != PL + "screen.ts"),
       "a file wanted by one step is left alone, even a big one: no split, no wait", [[x["after"] for x in s["steps"][5:]], s["fileSplits"]])
    ck(any(ln.startswith("file split: deals/screen.ts: split first, in step 1: 4 steps change it and it is 600 lines") for ln in s["log"]), "the log says which file is split first and why", [ln for ln in s["log"] if ln.startswith("file split")])
    # a file that cannot be split safely: the splitter says why and the steps work side by side anyway
    data = [row(f"Data part {i}", 15, [PL + "data.json"], ["p1"]) for i in range(1, 5)] + [row("The exporter", 15, [PL + "export.ts"], ["p2"])]
    ask, asked = recorded(data)
    j = SP.design(deals, R, 6, asker=ask, numbers=none)
    ck(len(j["steps"]) == 5 and [x["after"] for x in j["steps"]] == [[]] * 5 and any(ln.startswith("file split: deals/data.json: 4 steps change it and it is 600 lines, but it is not a source file") and "side by side" in ln for ln in j["log"]),
       "a file that cannot be split safely is not split: the log says why and the steps work side by side", [ln for ln in j["log"] if ln.startswith("file split")])
    # a file that keeps clashing goes on the list of files to split: two steps on it are enough
    two = [row(f"Export part {i}", 15, [PL + "export.ts"], ["p2"]) for i in (1, 2)] + [row(f"Part {i}", 15, [PL + n], ["p1"]) for i, n in enumerate(("model.ts", "list.ts", "help.md"), 3)]
    ask, _ = recorded(two)
    quiet = SP.design(deals, R, 6, asker=ask, numbers=none)
    ask, asked = recorded(two)
    loud = SP.design(deals, R, 6, asker=ask, numbers={"clashes": {PL + "export.ts": 4, PL + "model.ts": 5}, "builds": []})
    ck(len(quiet["steps"]) == 5 and len(loud["steps"]) == 6 and loud["steps"][0].get("splits") == PL + "export.ts" and [x["after"] for x in loud["steps"][1:3]] == [["s1"], ["s1"]]
       and not any(x.get("splits") == PL + "model.ts" for x in loud["steps"]),
       "a file that keeps clashing (4 times) is split first when two steps want it; with no clashes, or one step on it, it is left whole", [[x["title"] for x in loud["steps"]], loud["fileSplits"]])
    # Fable's own split step is not doubled
    own = [row("Split screen.ts into pieces first", 10, [PL + "screen.ts", PL + "screen_rows.ts"], ["p1"]),
           *[row(f"Screen part {i}", 15, [PL + "screen.ts"], ["p1"]) for i in range(1, 5)], row("The exporter", 15, [PL + "export.ts"], ["p2"])]
    ask, _ = recorded(own)
    o = SP.design(deals, R, 6, asker=ask, numbers=none)
    ck(len(o["steps"]) == 6 and o["steps"][0].get("splits") == PL + "screen.ts" and o["steps"][0]["quickCheck"] and [x["after"] for x in o["steps"][1:5]] == [["s1"]] * 4,
       "a split step Fable made itself is not doubled: it gets its quick check and the steps on the file wait for it", [x["title"] for x in o["steps"]])

    # 7. the brief: the goal in numbers, shapes first, real waits only, the quick check, the sizes, the last builds' numbers
    brief = SP.design_prompt(deals, 6, [PL + "screen.ts"])
    ck(all(tx in brief for tx in SB.all_texts(6)), "the brief carries split_brief's five blocks word for word (the goal in numbers, shapes first, real waits only, tests once at the end, the quick check field)",
       [tx[:60] for tx in SB.all_texts(6) if tx not in brief])
    old_rule = "cannot run at the same time"
    ck(old_rule not in brief and old_rule not in SP.FILES_RULE and old_rule not in SP.split_prompt(deals, deals["steps"], [[], []], [])
       and "start at the same time" in SP.FILES_RULE and "never cut work that belongs together" not in brief,
       "the old rule that two steps on the same file cannot run at the same time is out of the brief: they start at the same time")
    ck('"quickCheck":null' in brief and '"quickCheck"' in brief.split("Every build step has:")[1][:400], "the answer's shape names the quick check field", brief[-600:])
    named = plan("p-named", "Deals Desk: the screen", [(f"Screen part {i}", f"Change {PL}screen.ts for part {i}.") for i in range(1, 5)])
    ask, asked = recorded([{**x, "covers": [f"p{i}"]} for i, x in enumerate(four[:4], 1)])
    SP.design(named, R, 6, asker=ask, numbers={"clashes": {PL + "screen.ts": 4}, "stepTimes": [{"title": "Deals list", "files": [PL + "list.ts"], "plannedMinutes": 10, "realMinutes": 24, "tries": 2}],
                                              "speeds": [{"id": "p-1", "title": "Deals", "minutes": 62, "slotsBusyAvg": 1.3, "longestChainMinutes": 41, "lost": [{"cause": "checks", "minutes": 23}, {"cause": "waiting on another step", "minutes": 18}]}]})
    b = asked[0]
    ck("File sizes and how many steps want each file" in b and f"- {PL}screen.ts: 600 lines, 4 steps (p1, p2, p3, p4), clashed 4 times; split first" in b and f"[{PL}screen.ts]\nSplit {PL}screen.ts into pieces by what they do" in b,
       "before it cuts, the splitter gets the size of each file and how many steps want it, and the text of the short first step for a file to split", b[b.find("File sizes"):][:900])
    ck("The last builds' numbers" in b and "How long steps like these really took" in b and "planned 10 min, really 24 min, 2 tries" in b
       and f"- {PL}screen.ts: 4 clashes" in b and "What made builds wait" in b and "- checks: 23 min" in b,
       "the splitter gets the last builds' numbers with its brief: how long steps like these really took, which files clashed, what made builds wait", b[b.find("The last builds"):][:900])
    ck(SP.last_numbers(none)["text"] == "" and "The last builds' numbers" not in recorded(four)[1].__add__([SP.design_prompt(deals, 6, [])])[0],
       "no history at all: the brief is as it was")
    rows = SP.step_rows([{"id": "b1", "buildSteps": [{"title": "A", "status": "done", "files": [PL + "list.ts", "_claude/THREADS.md"], "minutes": 10, "runAt": "2026-12-31T10:00:00Z", "updatedAt": "2026-12-31T10:24:00Z", "tries": [{}, {}]},
                                                      {"title": "B", "status": "running", "runAt": "2026-12-31T10:00:00Z", "updatedAt": "2026-12-31T10:05:00Z"}, {"title": "C", "status": "done"}]}])
    ck(rows == [{"title": "A", "files": [PL + "list.ts"], "plannedMinutes": 10, "realMinutes": 24.0, "tries": 2}],
       "the steps' real times are read from the builds' own records (run to last report), finished steps only, never a guess", rows)

    # 8. the quick check: checked with the answer, kept on the step, and the log says which steps got one and why
    qc = [row("The deal shape", 8, [PL + "model.ts"], ["p1"], quick={"files": [PL + "model.ts"], "why": "five steps build on `Deal`"}),
          *[row(f"Part {i}", 15, [PL + n], ["p1", "p2"], ["s1"], "needs `Deal` from model.ts") for i, n in enumerate(("screen.ts", "export.ts", "list.ts"), 2)],
          row("Help", 15, [PL + "help.md"], ["p1"], quick={"files": ["apps/devconsole/plugins/", "."], "why": "run them all"}),
          row("More help", 15, [PL + "help.md"], ["p2"], quick={"files": [PL + "help.md"]})]
    ask, _ = recorded(qc)
    q = SP.design(deals, R, 6, asker=ask, numbers=none)
    ck(q["by"] == "fable" and q["steps"][0]["quickCheck"] == {"files": [PL + "model.ts"], "why": "five steps build on `Deal`"} and list(q["quickChecks"]) == ["s1"]
       and all(x["quickCheck"] is None for x in q["steps"][1:]), "a step's quick check is taken into the split's checks and kept on the step; every other step has none",
       [x["quickCheck"] for x in q["steps"]])
    ck(any(ln == f"quick check: step 1 (The deal shape): the tests of deals/model.ts, {SB.QUICK_CHECK_LIMIT}: five steps build on `Deal`" for ln in q["log"])
       and any(ln.startswith("quick checks: 1 of 6 steps got one") for ln in q["log"]), "the split log says which steps got a quick check and why", [ln for ln in q["log"] if ln.startswith("quick")])
    ck(any(ln.startswith("quick check: step 5 asked for one that was not taken") and "whole set" in ln for ln in q["log"])
       and any(ln.startswith("quick check: step 6 asked for one that was not taken (it gives no reason)") for ln in q["log"]),
       "a quick check that asks for a folder or the whole set, or gives no reason, is not taken, and the log says so", [ln for ln in q["log"] if ln.startswith("quick")])
    ck(any(ln == "quick checks: no step got one; tests run once, at the end" for ln in t["log"]), "a split with no quick check says so: tests run once, at the end", [ln for ln in t["log"] if ln.startswith("quick")])
    res = SP.split({**deals, "steps": [{**st, "status": "todo"} for st in q["steps"]]}, R, asker=lambda _p, _r: ("", "off"), keep=True)
    ck(res["steps"][0]["quickCheck"] == q["steps"][0]["quickCheck"] and res["steps"][1]["quickCheck"] is None and list(res["quickChecks"]) == ["s1"]
       and [st["after"] for st in res["steps"]] == [st["after"] for st in q["steps"]],
       "the pass after the design keeps the quick check on the step, and the waits as the design gave them", [st["quickCheck"] for st in res["steps"]])
    ck(SP.quick_check_of(None) == (None, "") and SP.quick_check_of({"files": ["a/b.py"], "why": "x"})[0] == {"files": ["a/b.py"], "why": "x"}
       and SP.quick_check_of("all")[0] is None and SP.quick_check_of({"files": ["tests/"], "why": "x"})[0] is None and SP.quick_check_of({"files": ["a/*.py"], "why": "x"})[0] is None,
       "quickCheck is null or {files, why}: never a folder, a pattern or anything else")


if __name__ == "__main__":
    here = Path(__file__).resolve().parent
    sys.path.insert(0, str(here.parent))
    spec = importlib.util.spec_from_file_location("host", here / "__init__.py", submodule_search_locations=[str(here)])
    pkg = importlib.util.module_from_spec(spec)
    sys.modules["host"] = pkg
    SP = importlib.import_module("host.splitter")
    bad: list[str] = []

    def check(ok: bool, name: str) -> None:
        print(("  ok   " if ok else "  FAIL ") + name)
        if not ok:
            bad.append(name)

    with tempfile.TemporaryDirectory(prefix="pv1-fill-") as t:
        run(SP, check, Path(t))
    print(f"{'FAILED' if bad else 'passed'}: {len(bad)} failure(s)")
    sys.exit(1 if bad else 0)
