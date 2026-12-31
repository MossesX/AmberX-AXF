"""Big files are split first when steps would fight over them (build p-a22af5e9, Dec 31 2026): host/file_split.py.

    python3 apps/devconsole/plugins/pipeline/host/test_file_split.py

Plans only, on a scratch repo in a temporary folder; no model, no git, no console. Fails when:
- a file wanted by four steps (and over 400 lines) is not split first, or one wanted by one step is not left alone
- three steps and 401 lines is not split, or three steps and 200 lines, or two steps and 900 lines, is
- a list made from small files is not the same as the one written by hand
- a file that cannot be split safely (not a source file, made by a script, no tests read it) is split, does not say
  why, or is not let run side by side
- a big file on the clash list is not put on the list, or file sizes, wants, the split step's text or the brief are wrong
"""
from __future__ import annotations

import importlib.util
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("pipeline_host_file_split", HERE / "file_split.py")
FS = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(FS)

bad: list[str] = []


def check(ok: bool, name: str) -> None:
    print(("  ok   " if ok else "  FAIL ") + name)
    if not ok:
        bad.append(name)


def by_file(entries):
    return {e["file"]: e for e in entries}


def main() -> None:
    big, small = "host/big.py", "host/small.py"
    steps = [{"id": f"s{i}", "files": [big] + ([small] if i == 1 else [])} for i in range(1, 5)]
    w = FS.wants(steps)
    check(w == {big: ["s1", "s2", "s3", "s4"], small: ["s1"]}, "wants: each file lists the steps that name it, in order")
    plan = FS.plan_file_splits(w, {big: 900, small: 900})
    e = by_file(plan)
    check(e[big]["split"] is True and plan[0]["file"] == big, "a file wanted by four steps is split first")
    check(e[small]["split"] is False and "one step" in e[small]["why"] and "sideBySide" not in e[small],
          "a file wanted by one step is left alone")

    def one(n_steps: int, lines: int) -> dict:
        return FS.plan_file_splits({"a.py": [f"s{i}" for i in range(n_steps)]}, {"a.py": lines})[0]

    check(one(3, 401)["split"] is True, "three steps and 401 lines is split")
    check(one(3, 200)["split"] is False and "200 lines" in one(3, 200)["why"], "three steps and 200 lines is not")
    check(one(2, 900)["split"] is False and "2 steps" in one(2, 900)["why"], "two steps and 900 lines is not")
    check(one(3, 400)["split"] is False, "exactly 400 lines is not over about 400")
    check(one(5, 0)["split"] is False and "new" in one(5, 0)["why"], "a new file (0 lines) is not split")

    # a list made from small files is the same as the one written by hand
    hand = {"x/a.ts": ["s1", "s2"], "x/b.ts": ["s2", "s3"], "x/c.ts": ["s3"]}
    made = FS.wants({"steps": [{"id": "s1", "files": "x/a.ts"},
                               {"id": "s2", "files": ["./x/a.ts", {"path": "x/b.ts"}, "x/"]},
                               {"id": "s3", "files": "x/b.ts, x/c.ts\nx/c.ts"}]})
    check(made == hand, "a list made from small files is the same as the one written by hand")
    check(FS.plan_file_splits(made, {k: 50 for k in hand}) == FS.plan_file_splits(hand, {k: 50 for k in hand})
          and not any(x["split"] for x in FS.plan_file_splits(hand, {k: 50 for k in hand})),
          "and its plan is the same, with nothing split")

    four = ["s1", "s2", "s3", "s4"]
    for path, facts, word, name in (
        ("server/tables.json", None, "not a source file", "not a source file"),
        ("src/gen/schema.ts", None, "made by a script", "made by a script (by its name)"),
        ("host/made.py", {"generated": True, "tested": True}, "made by a script", "made by a script (by its first lines)"),
        ("host/untested.py", {"generated": False, "tested": False}, "no tests read it", "no tests that read it"),
    ):
        x = FS.plan_file_splits({path: four}, {path: 1200}, facts={path: facts} if facts else None)[0]
        check(x["split"] is False and x.get("sideBySide") is True and word in x["why"],
              f"cannot be split safely ({name}): says why and runs side by side")

    # the clash list
    c = by_file(FS.plan_file_splits({"k.py": ["s1"]}, {"k.py": 700, "q.py": 100}, clashes={"k.py": 4, "q.py": 6}))
    check(c["k.py"]["split"] is True and c["k.py"]["clashes"] == 4, "a big file on the clash list is put on the list")
    check(c["q.py"]["split"] is False and "only 100 lines" in c["q.py"]["why"], "a small file on the clash list is left whole")

    # the split step and the brief
    t = FS.split_step_text(e[big])
    check(all(s in t for s in (big, "nothing changed in how it works", "Before", "again after", "same", "1 minute at most", "s1, s2, s3, s4")),
          "the split step says what to move, keeps how it works, runs the tests before and after, quick check")
    st = FS.split_step(e[big], "s0")
    check(st["files"] == [big] and st["check"] == "quick" and st["minutes"] == 1, "the split step is a quick one on that file")
    b = FS.brief_text(plan)
    check(big in b and "900 lines, 4 steps" in b and "split first" in b and small not in b,
          "the brief names sizes and how many steps want each shared file")
    check("no file" in FS.brief_text(FS.plan_file_splits({"a.py": ["s1"]}, {"a.py": 10})), "a brief with nothing shared says so")

    with tempfile.TemporaryDirectory(prefix="pv1-file-split-") as tmp:
        r = Path(tmp)
        (r / "p").mkdir()
        (r / "p" / "eng.py").write_text("x = 1\n" * 450)
        (r / "p" / "test_eng.py").write_text("import eng\n")
        (r / "p" / "lone.py").write_text("# @generated by a script\ny = 2")
        sz = FS.file_sizes(r, ["p/eng.py", "p/lone.py", "p/new.py", "p"])
        check(sz == {"p/eng.py": 450, "p/lone.py": 2, "p/new.py": 0, "p": 0}, "file sizes: lines, 0 for a new file or a folder")
        f = FS.file_facts(r, ["p/eng.py", "p/lone.py"])
        check(f["p/eng.py"] == {"generated": False, "tested": True}, "file facts: a file a test names is tested")
        check(f["p/lone.py"] == {"generated": True, "tested": False}, "file facts: a generated, untested file is seen")


if __name__ == "__main__":
    main()
    print(f"{'FAILED' if bad else 'passed'}: {len(bad)} failure(s)")
    sys.exit(1 if bad else 0)
