#!/usr/bin/env python3
"""Self-test for the hand-written threads list (handoff_threads.py): list, add, edit, remove, reorder, the import of the
older one-per-line list, and that every read and write goes through the console's data layer (data-store@1).

    python3 apps/console-web/plugins/claude-handoff/server/test_handoff_threads.py
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[4]
sys.path.insert(0, str(REPO / "apps/console-web/server"))  # data_store (the console's data layer)

TMP = Path(tempfile.mkdtemp(prefix="axf-handoff-threads-"))
os.environ["AXF_STATE"] = str(TMP / "console/state.json")  # the data layer's roots: nothing touches the checkout
os.environ.pop("AXF_PLUGINS_DATA_DIR", None)
os.environ.pop("AXF_HANDOFF_DATA", None)

import data_store as ds  # noqa: E402

spec = importlib.util.spec_from_file_location("handoff_threads", HERE / "handoff_threads.py")
ht = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ht)

ok = 0


def check(cond, msg):
    global ok
    if not cond:
        raise SystemExit(f"FAIL: {msg}")
    ok += 1
    print(f"  ✓ {msg}")


def raises(code, fn, *a, **kw):
    try:
        fn(*a, **kw)
    except ht.ThreadsError as e:
        return e.code == code
    return False


print("claude-handoff hand-written threads self-test")
FILE = TMP / "console/plugins/claude-handoff/handoff-threads.json"

# where it lives
check(ht.path() == FILE.resolve() or ht.path() == FILE, "the list is one document in the plugin's data folder")
check(ds.key_for(ht.path()) == "plugins/claude-handoff/handoff-threads.json", "its data-store key is in the namespace plugins/claude-handoff")
check(ht.list_entries() == [] and not FILE.exists(), "an empty list, and reading writes nothing")

# add
a = ht.add("  Voice   notes ", "PR #51 is ready.\r\nThe mic switch waits on a model pick.  ")
check(a["title"] == "Voice notes" and a["firstMessage"] == "PR #51 is ready.\nThe mic switch waits on a model pick." and ht.ID_RE.match(a["id"]), "add tidies the title and the message and gives an id")
b = ht.add("BanVue")
c = ht.add("Skin gallery", "Pick up the skin gallery.")
check([e["id"] for e in ht.list_entries()] == [a["id"], b["id"], c["id"]] and b["firstMessage"] == "", "entries keep the order they were added in; the message is optional")
check(set(ht.list_entries()[0]) == {"id", "title", "firstMessage"}, "an entry is {id, title, firstMessage}")
doc = json.loads(FILE.read_text("utf-8"))
check(doc["$axf"] == "handoff-threads@1" and len(doc["entries"]) == 3, "stored as one handoff-threads@1 document")
check(oct(FILE.stat().st_mode & 0o777) == "0o600", "the file is owner-only")
check(raises("title_required", ht.add, "   ") and raises("title_required", ht.add, None), "a title is required")
check(raises("title_too_long", ht.add, "x" * 121) and raises("message_too_long", ht.add, "t", "x" * 4001), "overlong titles and messages are refused")
check(len(ht.list_entries()) == 3, "a refused add changes nothing")

# edit
e = ht.edit(b["id"], first_message="Waits on a card.")
check(e == {"id": b["id"], "title": "BanVue", "firstMessage": "Waits on a card."} and ht.list_entries()[1] == e, "edit changes only what is given")
e = ht.edit(b["id"], title="BanVue app")
check(e["title"] == "BanVue app" and e["firstMessage"] == "Waits on a card.", "edit the title, the message stays")
check(ht.edit(b["id"], first_message="")["firstMessage"] == "", "an empty message clears it")
check(raises("title_required", ht.edit, b["id"], title=" ") and raises("not_found", ht.edit, "t-nope", title="x"), "edit refuses an empty title and an unknown id")
check(ht.list_entries()[1]["title"] == "BanVue app", "a refused edit changes nothing")

# reorder
check([x["id"] for x in ht.reorder([c["id"], a["id"], b["id"]])] == [c["id"], a["id"], b["id"]], "reorder puts the list in the given order")
check([x["id"] for x in ht.reorder([b["id"]])] == [b["id"], c["id"], a["id"]], "ids left out keep their order after the named ones")
check([x["id"] for x in ht.list_entries()] == [b["id"], c["id"], a["id"]], "the order is kept")
check(raises("not_found", ht.reorder, ["t-nope"]) and raises("bad_order", ht.reorder, [a["id"], a["id"]]) and raises("bad_order", ht.reorder, "abc") and raises("bad_order", ht.reorder, [1]), "reorder refuses unknown ids, repeats and a non-list")

# remove
check(ht.remove(c["id"]) is True and ht.remove(c["id"]) is False, "remove answers whether it was there")
check([x["id"] for x in ht.list_entries()] == [b["id"], a["id"]], "the others stay")

# the older one-per-line list
check(ht.parse_lines("- Old one: waits on Brett\n2. No state\n\n") == [{"title": "Old one", "firstMessage": 'Pick up the thread "Old one" from the other account. Where it stopped: waits on Brett.'}, {"title": "No state", "firstMessage": ""}], "lines: title before the colon, where it stopped after")
check(ht.import_lines("Old one: waits on Brett\nvoice NOTES: again\nNo state") == 2, "import adds the lines that are not there yet")
check(ht.import_lines("Old one: waits on Brett") == 0 and [x["title"] for x in ht.list_entries()] == ["BanVue app", "Voice notes", "Old one", "No state"], "importing twice adds nothing")

# a damaged document
ds.write_json(ht.path(), {"entries": [{"id": "ok-1", "title": "Fine", "firstMessage": "m"}, {"id": "ok-1", "title": "Same id"}, {"id": "Bad Id", "title": "x"}, {"id": "ok-2", "title": ""}, "junk", {"id": "ok-3", "title": "T" * 300}]})
got = ht.list_entries()
check([x["id"] for x in got] == ["ok-1", "ok-3"] and len(got[1]["title"]) == 120 and got[1]["firstMessage"] == "", "a damaged document reads as its good rows")
ds.write_json(ht.path(), ["not", "a", "document"])
check(ht.list_entries() == [], "a document of the wrong shape reads as empty")

# the limit
for i in range(ht.ENTRIES_MAX):
    ht.add(f"Thread {i}")
check(len(ht.list_entries()) == ht.ENTRIES_MAX and raises("too_many", ht.add, "one more") and ht.import_lines("Another: x") == 0, "the list holds at most 100 threads")

# every read and write goes through the data layer
calls = []
real_read, real_write = ds.read_json, ds.write_json
ds.read_json = lambda p, d: (calls.append(("read", Path(p).name)), real_read(p, d))[1]
ds.write_json = lambda p, data, **kw: (calls.append(("write", Path(p).name)), real_write(p, data, **kw))[1]
try:
    first = ht.list_entries()[0]["id"]
    ht.edit(first, title="Through the layer")
    ht.remove(first)
finally:
    ds.read_json, ds.write_json = real_read, real_write
check(calls.count(("write", "handoff-threads.json")) == 2 and calls.count(("read", "handoff-threads.json")) == 3, "reads and writes go through data_store")
src = (HERE / "handoff_threads.py").read_text("utf-8")
check("open(" not in src and "write_text(" not in src and "json.dump" not in src, "the module writes no file itself")
check(sorted(p.name for p in FILE.parent.iterdir() if not p.name.startswith(".")) == ["handoff-threads.json"], "nothing else is left in the data folder")

# a moved data folder (AXF_HANDOFF_DATA) is honoured
moved = TMP / "moved"
os.environ["AXF_HANDOFF_DATA"] = str(moved)
try:
    check(ht.list_entries() == [], "a moved data folder starts empty")
    m = ht.add("Moved")
    check((moved / "handoff-threads.json").is_file() and ht.list_entries() == [m], "and keeps its own list")
finally:
    os.environ.pop("AXF_HANDOFF_DATA", None)

print(f"claude-handoff hand-written threads: {ok} checks passed")
