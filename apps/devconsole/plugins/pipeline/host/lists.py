"""Shared lists made from one small file per item (Dec 31 2026, build p-a22af5e9).

Lists that nearly every build adds a line to were the files two steps (or two builds) clashed on most. Each list taken
here keeps its items as one small file per item in a folder beside the list, and the list itself is made from them, in
a fixed order kept by a sort key in each item file. A step adds or changes its own item file and runs --write; two
steps that each add an item never touch the same file, and when the build is put together the made lists are written
again from the merged item folders.

    python3 apps/devconsole/plugins/pipeline/host/lists.py --check          exit 1 when a made list differs from the repo
    python3 apps/devconsole/plugins/pipeline/host/lists.py --write          make every list again from its item files
    python3 apps/devconsole/plugins/pipeline/host/lists.py --absorb [name]  the list file was changed by a writer of its
                                                                             own (or by hand): bring the item files in
                                                                             line with it (keys of known items are kept)
    python3 apps/devconsole/plugins/pipeline/host/lists.py --list           the lists, their files and folders

Names after the flag limit it to those lists. --write on a list file that still holds conflict markers takes the rest
of the file (everything outside the list) from git's "ours" side (`git show :2:<file>`) and makes the list from the
merged item folder, so a clash inside a made list resolves itself.

The lists (LISTS below; the counts that chose them are in _claude/builds/notes/p-a22af5e9/s-cbe129e6.md):

    ci-checks           framework/cli/ci-checks.mjs, the LISTED array      items framework/cli/ci-checks.list/<id>.part
                        (a new check still goes in framework/cli/ci-checks.d/<id>.json, which ci-checks.mjs reads
                        at start; the .part files hold the entries that were already in the array, so a step that
                        changes one entry's paths changes only that entry's file)
    devconsole-tools    deploy/axhub/devconsole.downstream.json `tools`    items deploy/axhub/devconsole.downstream.tools/<tool>.json
    devconsole-confirm  deploy/axhub/devconsole.downstream.json `confirm`  items deploy/axhub/devconsole.downstream.confirm/<tool>.json
                        (`npx -y tsx apps/devconsole/server/hub-service.test.ts write` writes the whole document
                        from the door; run `lists.py --absorb devconsole-tools devconsole-confirm` after it)

Item files:
    text item (.part)   first line `axf-list-item@1 key=<number>`, then the item's exact text (its own lines, newline
                        at the end); the list is the items' texts one after the other
    JSON item (.json)   {"key": <number>, "value": <the item>} for a JSON array, {"key", "name", "value"} for a JSON
                        object (one member); the list is written as the document is (two-space JSON)
Order: by key, then by file name, so two item files added in either order give the same list. Keys are numbers with
gaps (100, 200, ...): a new item between two others takes a key between theirs.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parents[5]
STEP = 100
TEXT_HEAD = re.compile(r"^axf-list-item@1 key=(-?\d+(?:\.\d+)?)\n")
NAME_OK = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")


@dataclass(frozen=True)
class TextList:
    """A run of text items inside a file: from just after `start` to just before `end`; each item begins on a line
    matching `item` (group 1 = its name)."""
    name: str
    file: str
    folder: str
    start: str
    end: str
    item: str
    ext: str = ".part"


@dataclass(frozen=True)
class JsonList:
    """A JSON array or object at `path` in a two-space JSON document."""
    name: str
    file: str
    folder: str
    path: tuple[str, ...]
    ext: str = ".json"


LISTS: dict[str, TextList | JsonList] = {s.name: s for s in [
    TextList("ci-checks", "framework/cli/ci-checks.mjs", "framework/cli/ci-checks.list",
             start="const LISTED = [\n", end="];\n\nexport const PARTS_DIR", item=r'  \{ id: "([^"]+)"'),
    JsonList("devconsole-tools", "deploy/axhub/devconsole.downstream.json", "deploy/axhub/devconsole.downstream.tools", ("tools",)),
    JsonList("devconsole-confirm", "deploy/axhub/devconsole.downstream.json", "deploy/axhub/devconsole.downstream.confirm", ("confirm",)),
]}


class ListError(Exception):
    pass


# ---------------------------------------------------------------------------------------------------------- files

def _read(root: Path, rel: str) -> str:
    p = root / rel
    if not p.is_file():
        raise ListError(f"{rel} is missing")
    return p.read_text(encoding="utf-8")


def _put(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")  # axf-data: not data (a list in the repo made from its item files at build time)


def _ours(root: Path, rel: str, text: str) -> str:
    """The file as it is, or its "ours" side when a merge left conflict markers in it."""
    if not re.search(r"^<<<<<<< ", text, re.M):
        return text
    r = subprocess.run(["git", "show", f":2:{rel}"], cwd=root, capture_output=True, text=True)
    if r.returncode != 0:
        raise ListError(f"{rel} holds conflict markers and git has no 'ours' side of it: check out one side, then --write")
    return r.stdout


def _dump(doc: Any) -> str:
    return json.dumps(doc, indent=2, ensure_ascii=False) + "\n"


# ---------------------------------------------------------------------------------------------------------- frames

def _split_text(spec: TextList, text: str) -> tuple[str, list[tuple[str, str]], str]:
    """(head, [(name, item text)], tail) of a text list's file."""
    a = text.find(spec.start)
    if a < 0:
        raise ListError(f"{spec.file}: the start of the list ({spec.start.strip()!r}) is not there")
    a += len(spec.start)
    b = text.find(spec.end, a)
    if b < 0:
        raise ListError(f"{spec.file}: the end of the list ({spec.end.splitlines()[0]!r}) is not there")
    body, items = text[a:b], []
    rx = re.compile(spec.item)
    for line in body.splitlines(keepends=True):
        m = rx.match(line)
        if m:
            items.append([m.group(1), line])
        elif not items:
            raise ListError(f"{spec.file}: a line before the list's first item: {line.rstrip()[:80]!r}")
        else:
            items[-1][1] += line
    return text[:a], [(n, t) for n, t in items], text[b:]


def _json_at(doc: Any, path: tuple[str, ...], rel: str) -> Any:
    cur = doc
    for k in path:
        if not isinstance(cur, dict) or k not in cur:
            raise ListError(f"{rel}: no {'.'.join(path)} in it")
        cur = cur[k]
    if not isinstance(cur, (list, dict)):
        raise ListError(f"{rel}: {'.'.join(path)} is not a list or an object")
    return cur


def _set_at(doc: Any, path: tuple[str, ...], value: Any) -> None:
    cur = doc
    for k in path[:-1]:
        cur = cur[k]
    cur[path[-1]] = value


def _json_items(spec: JsonList, text: str) -> tuple[Any, list[tuple[str, Any]], bool]:
    """(document, [(name, value)], is an object) of a JSON list's file."""
    try:
        doc = json.loads(text)
    except ValueError as e:
        raise ListError(f"{spec.file} is not JSON: {e}") from None
    cur = _json_at(doc, spec.path, spec.file)
    if isinstance(cur, dict):
        return doc, list(cur.items()), True
    names = [v if isinstance(v, str) and NAME_OK.match(v) else f"item-{i + 1:04d}" for i, v in enumerate(cur)]
    if len(set(names)) != len(names):
        names = [f"item-{i + 1:04d}" for i in range(len(cur))]
    return doc, list(zip(names, cur)), False


# ---------------------------------------------------------------------------------------------------------- items

def read_items(spec: TextList | JsonList, root: Path = REPO) -> list[dict[str, Any]]:
    """The item files of a list, in list order: [{name, key, body}] (body = the text, or the JSON value)."""
    folder = root / spec.folder
    if not folder.is_dir():
        raise ListError(f"{spec.folder}/ is missing (the item files of {spec.name})")
    out = []
    for p in sorted(folder.iterdir()):
        if p.name.startswith(".") or not p.is_file():
            continue
        at = f"{spec.folder}/{p.name}"
        if not p.name.endswith(spec.ext):
            raise ListError(f"{at}: an item of {spec.name} is a {spec.ext} file")
        name, raw = p.name[: -len(spec.ext)], p.read_text(encoding="utf-8")
        if isinstance(spec, TextList):
            m = TEXT_HEAD.match(raw)
            if not m:
                raise ListError(f"{at}: the first line must be 'axf-list-item@1 key=<number>'")
            body = raw[m.end():]
            if not body.endswith("\n") or not re.match(spec.item, body):
                raise ListError(f"{at}: the item must start like {spec.item!r} and end with a newline")
            key = float(m.group(1))
        else:
            try:
                d = json.loads(raw)
            except ValueError as e:
                raise ListError(f"{at} is not JSON: {e}") from None
            if not isinstance(d, dict) or not isinstance(d.get("key"), (int, float)) or "value" not in d:
                raise ListError(f'{at} must hold {{"key": <number>, "value": ...}}')
            if "name" in d and d["name"] != name:
                raise ListError(f"{at}: its name must be the file's name ({name!r}), not {d['name']!r}")
            key, body = float(d["key"]), d["value"]
            if "name" in d:
                body = ("member", d["value"])
        out.append({"name": name, "key": key, "body": body})
    out.sort(key=lambda i: (i["key"], i["name"]))
    return out


def make_list(name: str, root: Path = REPO) -> str:
    """The whole list file as it is made from its item files (the rest of the file is kept as it is)."""
    spec = LISTS[name]
    text = _ours(root, spec.file, _read(root, spec.file))
    items = read_items(spec, root)
    if isinstance(spec, TextList):
        head, _, tail = _split_text(spec, text)
        return head + "".join(i["body"] for i in items) + tail
    doc, _, is_obj = _json_items(spec, text)
    if is_obj:
        bad = [i["name"] for i in items if not (isinstance(i["body"], tuple) and i["body"][0] == "member")]
        if bad:
            raise ListError(f"{spec.folder}/{bad[0]}{spec.ext}: an item of an object needs its \"name\"")
        _set_at(doc, spec.path, {i["name"]: i["body"][1] for i in items})
    else:
        bad = [i["name"] for i in items if isinstance(i["body"], tuple)]
        if bad:
            raise ListError(f"{spec.folder}/{bad[0]}{spec.ext}: an item of an array has no \"name\"")
        _set_at(doc, spec.path, [i["body"] for i in items])
    return _dump(doc)


def _keys(order: list[str], known: dict[str, float]) -> dict[str, float]:
    """Keys for the names in order: a known key stays where it still sorts after the one before; the others get keys
    in the gaps; when a gap is too small every key is made again."""
    kept: list[float | None] = []
    for n in order:
        k = known.get(n)
        last = max((x for x in kept if x is not None), default=None)
        kept.append(k if k is not None and (last is None or k > last) else None)
    i = 0
    while i < len(kept):
        if kept[i] is not None:
            i += 1
            continue
        j = i
        while j < len(kept) and kept[j] is None:
            j += 1
        lo = kept[i - 1] if i else 0
        hi = kept[j] if j < len(kept) else lo + STEP * (j - i + 1)
        step = (hi - lo) / (j - i + 1)
        for x in range(i, j):
            kept[x] = int(lo + step * (x - i + 1))
        i = j
    if any(b <= a for a, b in zip(kept, kept[1:])) or (kept and kept[0] <= 0):  # type: ignore[operator]
        return {n: float(STEP * (x + 1)) for x, n in enumerate(order)}
    return {n: float(k) for n, k in zip(order, kept)}  # type: ignore[arg-type]


def _num(k: float) -> int | float:
    return int(k) if float(k).is_integer() else k


def absorb(name: str, root: Path = REPO) -> dict[str, int]:
    """Bring the item files in line with the list file as it is now. Returns {added, changed, removed}."""
    spec = LISTS[name]
    text = _read(root, spec.file)
    if isinstance(spec, TextList):
        _, pairs, _ = _split_text(spec, text)
        is_obj = False
    else:
        _, pairs, is_obj = _json_items(spec, text)
    names = [n for n, _ in pairs]
    dup = [n for n in names if names.count(n) > 1]
    if dup:
        raise ListError(f"{spec.file}: {dup[0]!r} is in {spec.name} twice")
    bad = [n for n in names if not NAME_OK.match(n)]
    if bad:
        raise ListError(f"{spec.file}: {bad[0]!r} cannot be a file name")
    folder = root / spec.folder
    known = {i["name"]: i["key"] for i in read_items(spec, root)} if folder.is_dir() else {}
    keys = _keys(names, known)
    counts = {"added": 0, "changed": 0, "removed": 0}
    for n, body in pairs:
        if isinstance(spec, TextList):
            raw = f"axf-list-item@1 key={_num(keys[n])}\n{body}"
        else:
            raw = _dump({"key": _num(keys[n]), "name": n, "value": body} if is_obj else {"key": _num(keys[n]), "value": body})
        p = folder / f"{n}{spec.ext}"
        old = p.read_text(encoding="utf-8") if p.is_file() else None
        if old != raw:
            _put(p, raw)
            counts["added" if old is None else "changed"] += 1
    for n in set(known) - set(names):
        (folder / f"{n}{spec.ext}").unlink()
        counts["removed"] += 1
    return counts


def check(names: list[str] | None = None, root: Path = REPO) -> list[str]:
    """Plain lines, one per list whose made text differs from the file in the repo (or cannot be made)."""
    out = []
    for n in names or list(LISTS):
        spec = LISTS[n]
        try:
            made, have = make_list(n, root), _read(root, spec.file)
        except ListError as e:
            out.append(f"{n}: {e}")
            continue
        if made != have:
            a, b = have.splitlines(), made.splitlines()
            at = next((i for i, (x, y) in enumerate(zip(a, b)) if x != y), min(len(a), len(b)))
            out.append(f"{n}: {spec.file} is not the list made from {spec.folder}/ (first difference at line {at + 1}); "
                       f"run lists.py --write after changing an item file, or --absorb {n} after changing the list")
    return out


def write(names: list[str] | None = None, root: Path = REPO) -> list[str]:
    """Make the lists again; returns the files written. Lists of one file are made one after the other."""
    done = []
    for n in names or list(LISTS):
        spec = LISTS[n]
        made = make_list(n, root)
        if made != _read(root, spec.file):
            _put(root / spec.file, made)
            done.append(spec.file)
    return sorted(set(done))


def main(argv: list[str]) -> int:
    flags = [a for a in argv if a.startswith("--")]
    names = [a for a in argv if not a.startswith("--")] or None
    unknown = [n for n in names or [] if n not in LISTS]
    if len(flags) != 1 or flags[0] not in ("--check", "--write", "--absorb", "--list") or unknown:
        print(__doc__.split("\n\n")[1] if not unknown else f"unknown list: {', '.join(unknown)} (lists: {', '.join(LISTS)})", file=sys.stderr)
        return 2
    try:
        if flags[0] == "--list":
            for s in LISTS.values():
                print(f"{s.name}\t{s.file}\t{s.folder}/ ({len(read_items(s))} items)")
            return 0
        if flags[0] == "--check":
            bad = check(names)
            for line in bad:
                print(f"✗ {line}", file=sys.stderr)
            if not bad:
                print(f"✓ {len(names or LISTS)} lists are the same as the ones made from their item files")
            return 1 if bad else 0
        if flags[0] == "--write":
            for f in write(names):
                print(f"wrote {f}")
            return 0
        for n in names or list(LISTS):
            c = absorb(n)
            print(f"{n}: {c['added']} added, {c['changed']} changed, {c['removed']} removed")
        return 0
    except ListError as e:
        print(f"✗ {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
