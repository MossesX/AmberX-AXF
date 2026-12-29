"""A folder in a plan's file list is a place to look, not a file two steps fight over (Dec 27 2026).

The same scenarios, with the same expected answers, for both copies of the splitter: this file is kept word for word
the same in Pipeline v1 (the old console) and in the new console's pipeline, and each copy's test.py runs it against its
own splitter and adapter, so both answer the same on the same plan. Nothing of the other copy is read.

    run(SP, PV, check, tmp)   SP = the splitter module, PV = the pipeline module (work_out_queued), check(ok, name)

Covers: folders only, folders and files mixed, a real clash, a dependency with no shared file, words that name a file
in passing (the model pass is still asked), "Prove it" waiting for every step before it, the model pass off or wrong, the file list cut to INDEX_MAX (likely files first, said in the log), plugin_names reading both consoles'
plugins, and the work-out of queued builds before one is taken (the hold between builds).
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Callable

NEW = "apps/devconsole/plugins"
OLD = "apps/console-web/plugins"
PH = f"{NEW}/pipeline/"
BS = f"{NEW}/build-studio/"
FILLER = 1600   # more than INDEX_MAX (1500) files under framework/


def scratch(tmp: Path) -> Path:
    """A scratch repo (no git: the splitter walks the folders): two new-console plugins, one old-console plugin, and a
    framework/ folder too big for the model pass's list."""
    r = tmp / "scope-repo"
    files = {
        f"{PH}plugin.json": json.dumps({"label": "Pipeline Host"}),
        f"{PH}host/splitter.py": "x", f"{PH}host/launcher.py": "x", f"{PH}host/__init__.py": "x", f"{PH}README.md": "x",
        f"{BS}plugin.json": json.dumps({"label": "Build Studio"}), f"{BS}model.ts": "x", f"{BS}index.ts": "x",
        f"{OLD}/pipeline-v1/plugin.json": json.dumps({"name": "Pipeline v1"}), f"{OLD}/pipeline-v1/server/splitter.py": "x",
        "framework/cli/splitter-tool.mjs": "x",
        "_claude/builds/reports/splitter-tool/phone-light.png": "x", "_claude/builds/reports/splitter-tool.md": "x",
        "_claude/memory/docs/splitter.md": "x", "framework/cli/shot-splitter.png": "x", "framework/package-lock.json": "x",
        **{f"framework/core/gen/f{i:03d}.ts": "x" for i in range(FILLER)},
    }
    for p, body in files.items():
        (r / p).parent.mkdir(parents=True, exist_ok=True)
        (r / p).write_text(body + "\n")
    return r


def _no_model(_p: str, _r: Path) -> tuple[str, str]:
    raise AssertionError("the model pass was asked")


def _adds_nothing(n: int) -> Callable[[str, Path], tuple[str, str]]:
    """A model pass that answers every one of n steps with no file and no dependency: the words' files stand."""
    return lambda _p, _r: (json.dumps({"steps": [{"files": [], "dependsOn": []} for _ in range(n)]}), "")


def run(SP: Any, PV: Any, check: Callable[..., None], tmp: Path) -> dict[str, Any]:
    def ck(ok: Any, name: str, detail: Any = "") -> None:
        if not ok and detail != "":
            print(f"      {str(detail)[:900]}")
        check(bool(ok), name)

    R = scratch(tmp)
    digest: dict[str, Any] = {}

    def files(res: dict[str, Any]) -> list[list[str]]:
        return [x["files"] for x in res["steps"]]

    # plugin_names knows both consoles' plugins
    names = SP.plugin_names(R)
    named = SP.plugins_named("Build Studio and Pipeline v1, then the Pipeline Host", names)
    ck(sorted(named) == sorted([BS, PH, f"{OLD}/pipeline-v1/"]), "scopes: plugin_names reads apps/devconsole/plugins and the old console's plugins", named)

    # a plan's list read: folders are scopes, files named one by one are kept
    ck(SP.plan_list({"files": [PH, "framework/core", "framework/cli/*.mjs", f"{BS}model.ts", "new/thing.py"]}, R)
          == ([f"{BS}model.ts", "new/thing.py"], [PH, "framework/core/", "framework/cli/"]),
          "scopes: a folder (trailing slash, a repo folder, a glob's folder) is a scope; named files stay as they are")
    ck(SP.fills({"files": [PH]}) and SP.fills({"files": []}) and not SP.fills({"files": [f"{BS}model.ts"]}, R)
          and SP.fills({"files": [f"{BS}model.ts", "framework/core"]}, R),
          "scopes: the splitter fills a step listing a folder or nothing; a list of named files only is kept")

    # 1. folders only: both steps list the same folder; their words name different files → no clash, side by side
    r1 = SP.split({"title": "Folders only", "steps": [
        {"id": "a", "title": "Splitter", "text": "change host/splitter.py", "files": [PH]},
        {"id": "b", "title": "Launcher", "text": "change host/launcher.py", "files": [PH]}]}, R, asker=_adds_nothing(2))
    ck(files(r1) == [[f"{PH}host/splitter.py"], [f"{PH}host/launcher.py"]] and [x["after"] for x in r1["steps"]] == [[], []]
          and all(x["filled"] and x["filesFrom"] == "splitter" and x["folders"] == [PH] for x in r1["steps"]) and r1["model"]["asked"],
          "folders only: the same folder is a scope, not a clash: each step gets its real file and they run side by side", r1)
    log1 = SP.explain([["a", "b"]], [{"id": "a", **r1["steps"][0]}, {"id": "b", **r1["steps"][1]}], r1)
    ck(any("the plan's folders are where it looks and works, not files it shares: pipeline/" in ln for ln in log1), "folders only: the log says the folder is a scope", log1)
    digest["foldersOnly"] = files(r1)

    # 2. folders and files mixed: the named file is kept as it is, the folder is a scope, no model pass for it
    r2 = SP.split({"title": "Mixed", "model": "opus", "steps": [
        {"id": "a", "title": "Model", "text": "rework the queue", "files": [f"{BS}model.ts", PH]},
        {"id": "b", "title": "Own list", "files": [f"{BS}index.ts"]}]}, R, asker=_no_model)
    ck(files(r2) == [[f"{BS}model.ts"], [f"{BS}index.ts"]] and [x["from"] for x in r2["steps"]] == ["plan", "plan"]
          and [x["filesFrom"] for x in r2["steps"]] == ["splitter", "plan"] and PH in r2["steps"][0]["scope"],
          "folders and files mixed: files named by a person are kept as they are; the folder is only where it looks", r2)
    digest["mixed"] = files(r2)

    # 3. a real clash: two steps on the same real file wait one for the other
    r3 = SP.split({"title": "Clash", "steps": [
        {"id": "a", "title": "One", "text": "change host/splitter.py", "files": [PH]},
        {"id": "b", "title": "Two", "text": "also change host/splitter.py", "files": [PH]}]}, R, asker=_adds_nothing(2))
    ck(r3["steps"][1]["after"] == ["a"], "a real clash: the same real file still puts one step after the other", r3)
    digest["clash"] = [x["after"] for x in r3["steps"]]

    # 4. a dependency with no shared file: by its words, by the model, and the step's own `after`
    r4 = SP.split({"title": "Depends", "steps": [
        {"id": "a", "title": "Store", "text": "add host/splitter.py rows", "files": [PH]},
        {"id": "b", "title": "Then use it", "text": "Then wire it into host/launcher.py", "files": [PH]},
        {"id": "c", "title": "Index", "text": f"edit {BS}index.ts", "after": ["a"]},
        {"id": "d", "title": "Vague one", "files": [PH]}]}, R,
        asker=lambda _p, _r: (json.dumps({"steps": [{"files": []}, {"files": []}, {"files": []},
                                                     {"files": [f"{PH}README.md"], "dependsOn": ["s3"], "why": "reads the index"}]}), ""))
    ck([x["after"] for x in r4["steps"]] == [[], ["a"], ["a"], ["c"]] and files(r4)[3] == [f"{PH}README.md"],
          "a dependency is still a dependency with no shared file: carried on (Then …), its own after, the model's dependsOn", r4)
    digest["depends"] = [x["after"] for x in r4["steps"]]

    # 5. the model pass off, or wrong: the step keeps no file, runs alone, and the log says why
    plan5 = {"title": "Vague", "steps": [{"id": "a", "title": "Make it nicer", "files": [PH]}, {"id": "b", "title": "Other", "text": "edit host/launcher.py", "files": [PH]}]}
    for label, ans in (("off", ("", "the model pass is off (AXF_PIPELINE_SPLITTER=off)")), ("not JSON", ("no idea", "")),
                       ("a later step", ('{"steps":[{"files":[],"dependsOn":["s2"]},{"files":[]}]}', "")),
                       ("a folder only", (json.dumps({"steps": [{"files": [PH]}, {"files": []}]}), ""))):
        r5 = SP.split(plan5, R, asker=lambda _p, _r, a=ans: a)
        log5 = SP.explain([["b"], ["a"]], [{"id": x["id"], **x} for x in r5["steps"]], r5)
        alone = next(ln for ln in log5 if ln.startswith("step 1 "))
        ck(files(r5) == [[], [f"{PH}host/launcher.py"]] and "no file found: runs alone (" in alone,
              f"model pass {label}: the step keeps no file and runs alone; the log says why", log5)
        digest[f"model:{label}"] = [files(r5), alone.split("runs alone", 1)[1][:40]]

    # 6. the file list is cut to INDEX_MAX, likely files first, and the log says so
    seen: list[str] = []
    r6 = SP.split({"title": "Big folder", "steps": [{"id": "a", "title": "The splitter tool", "text": "make the splitter tool quicker", "files": ["framework/"]}]}, R,
                  asker=lambda p, _r: (seen.append(p), ("", "test: no answer"))[1])
    ix = r6["model"].get("index") or {}
    listed = [ln for ln in (seen[0].split("\n") if seen else []) if ln.startswith("framework/")]
    ck(ix == {"shown": SP.INDEX_MAX, "total": FILLER + 1} and len(listed) == SP.INDEX_MAX and "framework/cli/splitter-tool.mjs" in listed,
          "the model pass's list: cut to INDEX_MAX with the files the step's words name kept first", ix)
    ck(any(f"cut to {SP.INDEX_MAX} of {FILLER + 1} files" in ln for ln in SP.explain([["a"]], [{"id": "a", **r6["steps"][0]}], r6)),
          "the log says when the model pass's file list was cut")
    digest["cut"] = ix

    # 6b. what the model pass is shown: code and documents, never pictures, lock files or the builds' reports; a small
    # place goes in whole beside a big one (on the real skins plan the 600 files shown were mostly old screenshots)
    seen6: list[str] = []
    SP.split({"title": "Splitter tool", "steps": [{"id": "a", "title": "The splitter tool", "text": "make the splitter tool quicker", "files": ["framework/", "_claude/", PH]}]}, R,
             asker=lambda p, _r: (seen6.append(p), ("", "test: no answer"))[1])
    shown = set(seen6[0].split("Repo files in the places this plan works", 1)[1].split("\n")) if seen6 else set()
    ck({f"{PH}host/splitter.py", f"{PH}host/launcher.py", f"{PH}host/__init__.py", f"{PH}README.md", f"{PH}plugin.json", "_claude/memory/docs/splitter.md", "framework/cli/splitter-tool.mjs"} <= shown
          and not any(f.endswith((".png", "package-lock.json")) or f.startswith("_claude/builds/") for f in shown) and len(shown) <= SP.INDEX_MAX + 2,
          "the model pass's list: code and documents only, the small places whole, the big one cut", sorted(shown)[:12])

    # 8. the words name one file in passing: the model pass is still asked and its files are added to the words'
    # (proved on the real desktop plan, Dec 27 2026: the words named one or two files for steps that changed twenty)
    asked8: list[str] = []
    r8 = SP.split({"title": "Thin words", "steps": [
        {"id": "a", "title": "Splitter", "text": "never a special case in host/splitter.py", "files": [PH]},
        {"id": "b", "title": "Launcher", "text": "change host/launcher.py", "files": [PH]}]}, R,
        asker=lambda p, _r: (asked8.append(p), (json.dumps({"steps": [{"files": [f"{PH}host/__init__.py", f"{PH}README.md"]}, {"files": [f"{PH}host/__init__.py"]}]}), ""))[1])
    ck(len(asked8) == 1 and files(r8) == [[f"{PH}host/splitter.py", f"{PH}host/__init__.py", f"{PH}README.md"], [f"{PH}host/launcher.py", f"{PH}host/__init__.py"]]
          and [x["from"] for x in r8["steps"]] == ["text+model", "text+model"] and r8["steps"][1]["after"] == ["a"],
          "thin words: a step whose words name a file still goes through the model pass; its files are added, and the file both then share puts one after the other", r8)
    r8n = SP.split({"title": "Named by a person", "model": "opus", "steps": [{"id": "a", "title": "x", "files": [f"{BS}model.ts"]}, {"id": "b", "title": "y", "files": [f"{BS}index.ts"]}]}, R, asker=_no_model)
    r8k = SP.split({"title": "Worked out before", "model": "opus", "steps": [{"id": "a", "title": "x", "files": [f"{BS}model.ts"], "filesFrom": "splitter"}]}, R, asker=_no_model, keep=True)
    ck(not r8n["model"]["asked"] and not r8k["model"]["asked"] and r8k["steps"][0]["from"] == "before",
          "no model pass for files a person listed one by one, or worked out before the build was taken", [r8n["model"], r8k])
    digest["thin"] = [files(r8), [x["after"] for x in r8["steps"]]]

    # 8b. a new plugin: files in a folder the build itself makes are kept (on the real deal tracker plan they were
    # dropped, and six of its nine steps were left with no file); a path outside the repo's folders is still dropped
    new = f"{NEW}/deals/"
    r8b = SP.split({"title": "New app", "steps": [{"id": "a", "title": "The store"}, {"id": "b", "title": "The screens"}, {"id": "c", "title": "The menus"}]}, R,
                   asker=lambda _p, _r: (json.dumps({"steps": [{"files": [f"{new}model.ts", f"{new}store.ts", "nowhere/at/all/x.ts", "made/up.ts"]},
                                                               {"files": [f"{new}screen.ts"], "dependsOn": ["s1"]}, {"files": [f"{new}menus.ts", f"{new}screen.ts"]}]}), ""))
    ck(files(r8b) == [[f"{new}model.ts", f"{new}store.ts"], [f"{new}screen.ts"], [f"{new}menus.ts", f"{new}screen.ts"]]
          and [x["after"] for x in r8b["steps"]] == [[], ["a"], ["b"]] and r8b["model"]["dropped"] == {"a": ["nowhere/at/all/x.ts", "made/up.ts"]},
          "a new plugin: files in the folder the build makes are its steps' files, and two steps on one of them wait; a path outside the repo is dropped", r8b)
    digest["newFolder"] = files(r8b)

    # 9. "Prove it …" waits for every step before it, whatever the files, with or without the model pass
    plan9 = {"title": "Proved", "steps": [
        {"id": "a", "title": "Splitter", "text": "change host/splitter.py", "files": [PH]},
        {"id": "b", "title": "Launcher", "text": "change host/launcher.py", "files": [PH]},
        {"id": "c", "title": "Prove it on a phone", "text": "run framework/cli/splitter-tool.mjs", "files": ["framework/"]},
        {"id": "d", "title": "Improve the readme", "text": f"edit {PH}README.md", "files": [PH]}]}
    for label, asker in (("off", lambda _p, _r: ("", "off (test)")), ("on", _adds_nothing(4))):
        r9 = SP.split(plan9, R, asker=asker)
        ck([x["after"] for x in r9["steps"]] == [[], [], ["a", "b"], []],
              f"prove it (model pass {label}): the step that proves the others waits for every step before it; a step after it does not", [x["after"] for x in r9["steps"]])
    digest["proves"] = [x["after"] for x in r9["steps"]]

    # 7. the hold between builds: queued builds get their real files before one is taken
    class Studio:
        def __init__(self, q: list[dict[str, Any]]):
            self.q, self.reports = q, []

        def control(self) -> dict[str, Any]:
            return {"paused": False}

        def queued(self) -> list[dict[str, Any]]:
            return self.q

        def report(self, rep: dict[str, Any], by: str = "") -> dict[str, Any]:
            self.reports.append(rep)
            it = next(x for x in self.q if x["id"] == rep["id"])
            for sr in rep.get("steps") or []:
                st = next(x for x in it["steps"] if x["id"] == sr["id"])
                st.update({k: sr[k] for k in ("files", "filesFrom", "after") if k in sr})
            return {"ok": True}

    q = [{"id": "head", "title": "Head", "steps": [{"id": "h1", "title": "x", "files": [PH], "status": "todo"}]},
         {"id": "q1", "title": "Folders", "steps": [{"id": "s1", "title": "Launcher", "text": "change host/launcher.py", "files": [PH], "status": "todo"},
                                                    {"id": "s2", "title": "Vague", "files": [BS], "status": "todo"}]},
         {"id": "q2", "title": "Named", "steps": [{"id": "t1", "title": "x", "files": [f"{BS}model.ts"], "status": "todo"}]}]
    st = Studio(q)
    old_root, old_split = PV.launcher.root, PV.splitter.split
    asked: list[str] = []
    PV.launcher.root = lambda: R
    PV.splitter.split = lambda item, repo, asker=None, keep=False: (asked.append(item["id"]), old_split(item, repo, asker=lambda _p, _r: ("", "off (test)"), keep=keep))[1]
    PV._PRESPLIT.clear()
    try:
        w = PV.work_out_queued(st, "test", but="head")
        again = PV.work_out_queued(st, "test", but="head")
    finally:
        PV.launcher.root, PV.splitter.split = old_root, old_split
    ck([r["id"] for r in st.reports] == ["q1"] and st.reports[0]["steps"] == [{"id": "s1", "status": "todo", "files": [f"{PH}host/launcher.py"], "filesFrom": "splitter", "after": []}]
          and q[1]["steps"][1]["files"] == [BS],
          "before the take: a queued build's folders become its real files in Build Studio (the hold compares those); a step it can't place keeps its folder", st.reports)
    ck(asked == ["q1"] and w[0]["id"] == "q1" and again == [],
          "before the take: the build about to be taken and one listing named files only are not worked out; one left unplaced is not asked again until it changes", [asked, w, again])
    digest["workedOut"] = [r["steps"] for r in st.reports]
    return digest
