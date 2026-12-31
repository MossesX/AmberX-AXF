"""Shared lists made from one small file per item, proved (Dec 31 2026, build p-a22af5e9).

    python3 apps/devconsole/plugins/pipeline/host/test_lists.py      (exit 1 on a failure)

Fails when:
1. a list made from its item files is not the same, byte for byte, as the one in the repo (every list in host/lists.py)
2. adding one item file adds more than that one line, or changes anything else
3. two item files added in either order do not give the same list (also with the same key)
4. --check does not fail on an item file changed without --write, or --write does not make the list again
5. --absorb after a writer changed the list does not bring the item files in line, or moves keys it could keep
6. a bad item file is not refused with its name
"""
from __future__ import annotations

import difflib
import importlib.util
import json
import shutil
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("pipeline_host_lists", HERE / "lists.py")
L = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = L
_spec.loader.exec_module(L)  # type: ignore[union-attr]

fails = 0


def check(ok: bool, name: str, detail: str = "") -> None:
    global fails
    print(f"{'✓' if ok else '✗'} {name}" + (f" ({detail})" if detail and not ok else ""))
    fails += 0 if ok else 1


def scratch() -> Path:
    """A copy of every list file and item folder, nothing else."""
    root = Path(tempfile.mkdtemp(prefix="axf-lists-"))
    for s in L.LISTS.values():
        (root / s.file).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(L.REPO / s.file, root / s.file)
        if not (root / s.folder).exists():
            shutil.copytree(L.REPO / s.folder, root / s.folder)
    return root


def diff(a: str, b: str) -> tuple[list[str], list[str]]:
    plus, minus = [], []
    for line in difflib.ndiff(a.splitlines(keepends=True), b.splitlines(keepends=True)):
        if line.startswith("+ "):
            plus.append(line[2:])
        elif line.startswith("- "):
            minus.append(line[2:])
    return plus, minus


def mid_key(spec, root: Path) -> tuple[float, str, str]:
    """A key between the 10th and 11th items, and those two names."""
    items = L.read_items(spec, root)
    a, b = items[9], items[10]
    return (a["key"] + b["key"]) / 2, a["name"], b["name"]


def add_item(spec, root: Path, name: str, key: float, value) -> None:
    p = root / spec.folder / f"{name}{spec.ext}"
    if isinstance(spec, L.TextList):
        p.write_text(f"axf-list-item@1 key={L._num(key)}\n{value}", encoding="utf-8")
    elif isinstance(value, tuple):
        p.write_text(json.dumps({"key": L._num(key), "name": name, "value": value[1]}), encoding="utf-8")
    else:
        p.write_text(json.dumps({"key": L._num(key), "value": value}), encoding="utf-8")


def sample(spec, name: str):
    if isinstance(spec, L.TextList):
        return f'  {{ id: "{name}", job: "engine", what: "", run: "true", paths: ["x/"] }},\n'
    return ("member", "veto") if spec.path == ("confirm",) else name


# 1. the made lists are the hand-written ones, byte for byte -----------------------------------------------------------
for n, s in L.LISTS.items():
    made, have = L.make_list(n), (L.REPO / s.file).read_text(encoding="utf-8")
    check(made == have, f"{n}: the list made from {s.folder}/ is {s.file} byte for byte",
          f"{len(made)} made, {len(have)} in the repo")
    check(len(L.read_items(s)) > 10, f"{n}: its items are one file each", str(len(L.read_items(s))))
check(L.check() == [], "lists.py --check passes on the repo", "; ".join(L.check()))

# 2. one item file adds one line and changes nothing else ---------------------------------------------------------------
for n, s in L.LISTS.items():
    root = scratch()
    before = L.make_list(n, root)
    key, a, b = mid_key(s, root)
    add_item(s, root, "zz-new-item", key, sample(s, "zz-new-item"))
    after = L.make_list(n, root)
    plus, minus = diff(before, after)
    check(len(plus) == 1 and not minus, f"{n}: one item file adds one line and changes nothing else",
          f"+{len(plus)} -{minus[:2]}")
    names = [i["name"] for i in L.read_items(s, root)]
    check(names.index("zz-new-item") == names.index(a) + 1 and names.index(b) == names.index(a) + 2,
          f"{n}: it lands where its key says, between {a} and {b}")
    shutil.rmtree(root)

# 3. two item files added in either order give the same list --------------------------------------------------------------
for n, s in L.LISTS.items():
    lists = []
    for order in (("aa-one", "bb-two"), ("bb-two", "aa-one")):
        root = scratch()
        key, _, _ = mid_key(s, root)
        for x in order:
            add_item(s, root, x, key, sample(s, x))  # the same key: the file name decides
        lists.append(L.make_list(n, root))
        shutil.rmtree(root)
    check(lists[0] == lists[1], f"{n}: two item files added in either order give the same list")
    plus, _ = diff(L.make_list(n), lists[0])
    check(len(plus) == 2, f"{n}: and both are in it", str(len(plus)))

# 4. --check and --write --------------------------------------------------------------------------------------------------
root = scratch()
s = L.LISTS["devconsole-confirm"]
p = root / s.folder / "say.json"
d = json.loads(p.read_text())
d["value"] = "confirm"
p.write_text(json.dumps(d))
bad = L.check(root=root)
check(len(bad) == 1 and bad[0].startswith("devconsole-confirm:"), "--check fails on an item changed without --write", str(bad))
check(L.write(root=root) == [s.file], "--write makes the list again", "")
check(json.loads((root / s.file).read_text())["confirm"]["say"] == "confirm" and L.check(root=root) == [],
      "and then --check passes, with the change in the list")
shutil.rmtree(root)

# 5. --absorb after a writer of the list's own ------------------------------------------------------------------------------
root = scratch()
s = L.LISTS["devconsole-tools"]
f = root / s.file
doc = json.loads(f.read_text())
keys_before = {i["name"]: i["key"] for i in L.read_items(s, root)}
gone = doc["tools"].pop(3)
doc["tools"].insert(7, "a_new_tool")
f.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n")
c = L.absorb("devconsole-tools", root)
check(c == {"added": 1, "changed": 0, "removed": 1}, "--absorb adds the new item and removes the gone one, nothing else", str(c))
check(L.make_list("devconsole-tools", root) == f.read_text(), "and the list made from the items is the written list again")
keys_after = {i["name"]: i["key"] for i in L.read_items(s, root)}
check(all(keys_after[k] == v for k, v in keys_before.items() if k != gone), "the other items keep their keys")
check(not (root / s.folder / f"{gone}.json").exists(), "the gone item's file is removed")
shutil.rmtree(root)
check(L._keys(["a", "b", "c"], {"a": 100, "c": 101}) == {"a": 100.0, "b": 200.0, "c": 300.0},
      "keys are made again when there is no room between two")
check(L._keys(["a", "x", "b"], {"a": 100, "b": 200}) == {"a": 100.0, "x": 150.0, "b": 200.0}, "a new item takes a key in the gap")

# 6. a bad item file is refused with its name -------------------------------------------------------------------------------
root = scratch()
s = L.LISTS["ci-checks"]
(root / s.folder / "broken.part").write_text('  { id: "broken" }\n', encoding="utf-8")
try:
    L.make_list("ci-checks", root)
    check(False, "an item file without its key line is refused")
except L.ListError as e:
    check("broken.part" in str(e), "an item file without its key line is refused, named", str(e))
shutil.rmtree(root)

print(f"\n{'all passed' if not fails else f'{fails} failed'}")
sys.exit(1 if fails else 0)
