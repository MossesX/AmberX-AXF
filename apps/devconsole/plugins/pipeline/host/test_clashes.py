"""Clashes per file and the list of files to split (Dec 31 2026).

    python3 apps/devconsole/plugins/pipeline/host/test_clashes.py

Pure: a scratch clashes file (AXF_PIPELINE_CLASHES), no console, no store, nothing started. Fails when:
- counts do not add up per file and per build, or a wrong `how` or an empty path is taken
- a file with three clashes is not on the list to split, or a file with one is, or the list is not most first
- builds older than the last 20 still count
- two writers at once lose a clash, or leave a temp file or half a file behind
- a broken file is not read as empty
"""
from __future__ import annotations

import json
import multiprocessing as mp
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

TMP = Path(tempfile.mkdtemp(prefix="pv-clashes-"))
os.environ["AXF_PIPELINE_CLASHES"] = str(TMP / "clashes.json")

from host import clashes  # noqa: E402

fails = passed = 0


def check(ok, name: str, detail="") -> None:
    global fails, passed
    if ok:
        passed += 1
        return
    fails += 1
    print(f"  ✗ {name}" + (f"\n      {str(detail)[:900]}" if detail != "" else ""))


def fresh(name: str) -> None:
    os.environ["AXF_PIPELINE_CLASHES"] = str(TMP / f"{name}.json")


def writer(path: str, bid: str, n: int) -> None:
    os.environ["AXF_PIPELINE_CLASHES"] = path
    for i in range(n):
        clashes.record(bid, f"f{i % 5}.py", "git")


# counts per file and per build
fresh("counts")
clashes.record("b1", "a.py", "git")
clashes.record("b1", "a.py", "fable")
clashes.record("b1", "b.py", "failed")
clashes.record("b2", "a.py", "git")
check(clashes.for_build("b1") == {"a.py": 2, "b.py": 1}, "per build: b1", clashes.for_build("b1"))
check(clashes.for_build("b2") == {"a.py": 1}, "per build: b2", clashes.for_build("b2"))
check(clashes.for_build("nope") == {}, "a build with no clashes is empty")
check(clashes.counts() == {"a.py": 3, "b.py": 1}, "per file over builds", clashes.counts())
check(sum(clashes.counts().values()) == sum(sum(clashes.for_build(b).values()) for b in ("b1", "b2")), "per file and per build add up")
for bad in (("b1", "a.py", "merged"), ("", "a.py", "git"), ("b1", "", "git")):
    try:
        clashes.record(*bad)
        check(False, f"refuses {bad}")
    except ValueError:
        passed += 1
check(clashes.counts() == {"a.py": 3, "b.py": 1}, "a refused record changes nothing")

# the list of files to split
fresh("split")
for b in ("b1", "b2", "b3"):
    clashes.record(b, "hot.py", "git")
for b in ("b1", "b2", "b3", "b4"):
    clashes.record(b, "hotter.py", "fable")
clashes.record("b1", "once.py", "git")
check(clashes.to_split() == ["hotter.py", "hot.py"], "three clashes on the list, one not, most first", clashes.to_split())
check(clashes.to_split(min_clashes=1) == ["hotter.py", "hot.py", "once.py"], "min_clashes lowers the bar", clashes.to_split(min_clashes=1))

# builds older than the last 20 fall out
fresh("window")
for i in range(3):
    clashes.record(f"old{i}", "old.py", "git")
for i in range(20):
    clashes.record(f"new{i}", "new.py", "git")
check("old.py" not in clashes.counts(), "builds older than the last 20 do not count", clashes.counts())
check(clashes.counts().get("new.py") == 20, "the last 20 builds count", clashes.counts())
check("old.py" not in clashes.to_split(), "an old hot file leaves the list")
check(clashes.counts(last_builds=23).get("old.py") == 3, "a longer window still sees them")
check(clashes.for_build("old0") == {"old.py": 1}, "per build still answers for an old build")

# two writers (and more) at once lose nothing
fresh("race")
path = os.environ["AXF_PIPELINE_CLASHES"]
ctx = mp.get_context("fork")
procs = [ctx.Process(target=writer, args=(path, bid, 40)) for bid in ("r1", "r1", "r2")]
for p in procs:
    p.start()
for p in procs:
    p.join(60)
check(all(p.exitcode == 0 for p in procs), "every writer finished", [p.exitcode for p in procs])
check(sum(clashes.for_build("r1").values()) == 80, "two writers on one build lose nothing", clashes.for_build("r1"))
check(sum(clashes.for_build("r2").values()) == 40, "a third writer on another build loses nothing", clashes.for_build("r2"))
check(sum(clashes.counts().values()) == 120, "every clash counted", clashes.counts())
check(not list(TMP.glob(".clashes-*.tmp")), "no temp file left behind")
check(isinstance(json.loads(Path(path).read_text()), dict), "the file is whole JSON")

# a broken file reads as empty, and the next record repairs it
fresh("broken")
Path(os.environ["AXF_PIPELINE_CLASHES"]).write_text("{not json")
check(clashes.counts() == {} and clashes.to_split() == [], "a broken file reads as empty")
clashes.record("b1", "a.py", "git")
check(clashes.for_build("b1") == {"a.py": 1}, "the next record writes a good file")

print(f"test_clashes: {passed} passed, {fails} failed")
sys.exit(1 if fails else 0)
