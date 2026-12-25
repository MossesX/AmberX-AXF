#!/usr/bin/env python3
"""Self-test for Build Studio (build-studio@1): status moves (allowed and refused), the stub pipeline, step and plan
editing with undo, the archive (move, restore, send, delete forever) as one transaction, the idempotent import with its
counts, the pipeline contract's helpers (parallel groups by files, retest only what a fix touches), voice, the rules
table (CRUD, order, on / off, scopes, undo, the idempotent seed, the one read, the rules in every step's brief), the app
list (the seed, add / edit / remove, a 'new app' plan adding its app), and that
reading live data never reads the archive. Runs twice: data-store local (files) and cutover against an in-process
axf-data (services/axf-data, real data-batch@1).

    python3 apps/console-web/plugins/build-studio/test.py
"""
from __future__ import annotations

import gzip
import hashlib
import importlib.util
import json
import os
import sys
import tempfile
import time
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
TMP = Path(tempfile.mkdtemp(prefix="axf-build-studio-test-"))
os.environ.update(AXF_STATE=str(TMP / "console/state.json"), AXHUB_PROJECTS_DIR=str(TMP / "projects"), AXF_DATA_NO_APP="1", AXF_BUILD_STUDIO_CLOCK="off")
sys.path.insert(0, str(REPO / "apps/console-web/server"))
sys.path.insert(0, str(REPO / "services/axf-data"))
tok = TMP / "tokens.json"
tok.write_text(json.dumps({"tokens": [{"id": "c", "sub": "svc:console", "sha256": hashlib.sha256(b"t").hexdigest(), "grants": {"*": ["admin"]}}]}))
os.environ["AXF_DATA_TOKENS_FILE"] = str(tok)
# the framework rules the store brings in: one rule (the real file's "Every action is a command") unless a test writes more
FW_RULES = TMP / "framework-rules.json"
FW_REAL = json.loads((REPO / "framework/schemas/framework-rules.json").read_text())
FW_ONE = [r for r in FW_REAL["rules"] if r["id"] == "every-action-is-a-command"]
FW_RULES.write_text(json.dumps({**FW_REAL, "rules": FW_ONE}))
os.environ["AXF_FRAMEWORK_RULES"] = str(FW_RULES)

import data_store as ds  # noqa: E402
import main as axf_data  # noqa: E402
import plugin_services  # noqa: E402
from fastapi import FastAPI, Request  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

sys.modules.setdefault("axf_console_plugins", types.ModuleType("axf_console_plugins")).__path__ = []
spec = importlib.util.spec_from_file_location("axf_console_plugins.build_studio_test", HERE / "server/__init__.py", submodule_search_locations=[str(HERE / "server")])
BS = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = BS
spec.loader.exec_module(BS)
M, STORE, PIPE, IMP = BS.M, sys.modules[spec.name + ".store"], BS.P, BS.importer

fails = 0


def check(ok: bool, name: str) -> None:
    global fails
    print(f"  {'✓' if ok else '✗'} {name}")
    if not ok:
        fails += 1


# the console side: the plugin's router behind a stand-in for the console's auth
app = FastAPI()


@app.middleware("http")
async def who(request: Request, call_next):
    request.state.axf_user = types.SimpleNamespace(name="Brett", via="session", admin=True)
    return await call_next(request)


app.include_router(BS.router, prefix="/api/plugins/build-studio")
c = TestClient(app)
API = "/api/plugins/build-studio"

# axf-data in process (cutover mode uses it)
data = TestClient(axf_data.create_app(TMP / "axf-data"))


def transport(method, url, headers, body):
    r = data.request(method, url.replace("http://axf-data:7700", ""), headers=headers, content=body)
    return r.status_code, {k.lower(): v for k, v in r.headers.items()}, r.content


ds.set_remote(ds.Remote("http://axf-data:7700", "t", transport))
MODE = TMP / "console/data-store/mode.json"


def set_mode(mode: str) -> None:
    MODE.parent.mkdir(parents=True, exist_ok=True)
    MODE.write_text(json.dumps({"$axf": "data-store-mode@1", "mode": "local", "namespaces": {"plugins/build-studio": {"mode": mode}}}))
    os.utime(MODE, ns=(time.time_ns(), time.time_ns() + 1))


def post(path: str, body: dict | None = None, status: int = 200) -> dict:
    r = c.post(f"{API}/{path}", json=body or {})
    if r.status_code != status:
        print("     ", path, r.status_code, r.text[:300])
    return r.json() if r.headers.get("content-type", "").startswith("application/json") else {}


def get(path: str) -> dict:
    return c.get(f"{API}/{path}").json()


def items() -> list[dict]:
    return get("state")["items"]


def fresh(mode: str) -> None:
    """An empty store in this mode: the plugin data folder wiped, axf-data's keys removed."""
    import shutil
    set_mode(mode)
    shutil.rmtree(TMP / "console/plugins/build-studio", ignore_errors=True)
    for k in [r["path"] for r in data.get("/v1/plugins/build-studio", headers={"authorization": "Bearer t"}).json().get("items", [])]:
        data.delete(f"/v1/plugins/{k}?force=1", headers={"authorization": "Bearer t"})
    STORE.get().forget_index()


TREE = {"$axf": "plan-tree@1", "rev": 3, "items": [
    {"id": "a", "parent": None, "order": 0, "kind": "plan", "title": "Plan A", "body": "Why A", "status": "draft", "priority": "P1", "model": "Fable"},
    {"id": "a1", "parent": "a", "order": 0, "kind": "step", "title": "First", "body": "do it", "done": True},
    {"id": "an", "parent": "a", "order": 1, "kind": "note", "title": "A note", "body": "remember"},
    {"id": "as", "parent": "a", "order": 2, "kind": "section", "title": "Later"},
    {"id": "as1", "parent": "as", "order": 0, "kind": "step", "title": "Second"},
    {"id": "b", "parent": "a", "order": 3, "kind": "plan", "title": "Plan B inside A"},
    {"id": "b1", "parent": "b", "order": 0, "kind": "step", "title": "B step"},
    {"id": "c", "parent": None, "order": 1, "kind": "plan", "title": "Plan C", "status": "parked"},
    {"id": "loose", "parent": None, "order": 2, "kind": "note", "title": "Loose note"},
], "trash": []}

DUMP = "\n".join([
    "COPY public.builds (section, rid, pos, id, title, status, category, kind, source, branch, pr, priority, created_at, updated_at, built_at, deleted, hidden, rev, ord, extra, doc_hash, children_lifted) FROM stdin;",
    'builds\tb-1\t0\tb-1\tOld build one\tlanded\t\tbuild\t\tclaude/one\t12\tP1\t2026-11-01T00:00:00.000Z\t2026-11-02T00:00:00.000Z\t\\N\tf\tf\t3\t\\N\t{"detail": "line one\\\\nline two"}\tx\t\\N',
    'builds\tb-2\t1\tb-2\tOld build two\tfailed\t\tbuild\t\t\t\t\t2026-11-03T00:00:00.000Z\t2026-11-03T01:00:00.000Z\t\\N\tf\tf\t1\t\\N\t{}\tx\t\\N',
    'builds\tb-2\t1\tb-2\tOld build two (older copy)\tfailed\t\tbuild\t\t\t\t\t2026-11-03T00:00:00.000Z\t2026-11-01T01:00:00.000Z\t\\N\tf\tf\t1\t\\N\t{}\tx\t\\N',
    "\\.",
    "COPY public.build_steps (section, parent_rid, pos, id, uid, title, text, phase, model, agent, grp, done, skip, done_at, estimate, created_at, updated_at, rev, extra) FROM stdin;",
    "builds\tb-1\t0\ts1\tu1\tBuild step\tthe text\t\\N\topus\t\\N\t\\N\tt\tf\t\\N\t\\N\t\\N\t\\N\t1\t{}",
    "\\.",
])


def run_suite(mode: str) -> None:
    print(f"\nBuild Studio ({mode})")
    fresh(mode)
    check(items() == [] and get("state")["counts"] == {}, "Plans starts empty")

    # ── plans and statuses ──
    a = post("add", {"title": "Ship the archive", "notes": "line one\nline two", "steps": ["Write tables", "Write routes"]})["item"]
    check(a["status"] == "planned" and a["next"] == ["pending", "queued"] and len(a["steps"]) == 2, "a new plan is planned, and may go to pending or queued")
    b = post("add", {"title": "Second plan"})["item"]
    check([i["title"] for i in items()] == ["Second plan", "Ship the archive"], "a new plan goes on top")
    post("send", {"id": b["id"], "to": "queued"}, 400)
    check(get(f"item/{b['id']}")["item"]["status"] == "planned", "queueing a plan with no steps is refused")
    post("send", {"id": a["id"], "to": "building"}, 400)
    r = post("send", {"id": a["id"], "to": "pending"})
    check(r["item"]["status"] == "pending" and r["item"]["sentAt"], "planned → pending")
    r = post("send", {"id": a["id"], "to": "queued"})
    check(r["item"]["status"] == "queued" and r["item"]["build"]["pipeline"]["note"] == PIPE.WAITING + " · 1 rule in every step's brief" and r["item"]["build"]["pipeline"]["adapter"] == "none",
          "pending → queued; with no pipeline on it waits: Waiting for pipeline (with the framework rule its steps will carry)")
    post("send", {"id": a["id"], "to": "queued"}, 409)
    post("step-add", {"id": b["id"], "title": "Only step"})
    r = post("send", {"id": b["id"], "to": "queued", "emergency": True})
    check(get("state")["queue"] == [b["id"], a["id"]] and r["item"]["emergency"], "an emergency send jumps to the front of the queue")
    post("send", {"id": b["id"], "to": "pending", "emergency": True}, 400)
    r = post("recall", {"id": a["id"]})
    check(r["item"]["status"] == "planned" and r["item"]["build"]["pipeline"]["state"] == "recalled" and not r["item"]["sentAt"], "queued → recalled to planned (the adapter hears it)")
    post("send", {"id": a["id"], "to": "queued"})
    r = post("pipeline/report", {"id": a["id"], "status": "splitting", "note": "split into 2 groups"})
    check(r["item"]["status"] == "splitting" and r["item"]["startedAt"], "the pipeline moves queued → splitting")
    post("recall", {"id": a["id"], "to": "queued"}, 400)
    post("send", {"id": a["id"], "to": "pending"}, 409)
    post("step-add", {"id": a["id"], "title": "Sneaky"}, 409)
    post("pipeline/report", {"id": a["id"], "status": "landed"}, 409)
    post("pipeline/report", {"id": a["id"], "status": "planned"}, 409)
    check(get(f"item/{a['id']}")["item"]["status"] == "splitting" and not get(f"item/{a['id']}")["item"].get("stop"),
          "started: a bad recall, re-send, edits, illegal pipeline jumps and a move back with no stop asked are all refused")
    s1 = get(f"item/{a['id']}")["item"]["steps"][0]["id"]
    r = post("pipeline/report", {"id": a["id"], "status": "building", "branch": "claude/x", "pr": {"number": 7, "url": "https://github.com/o/r/pull/7"},
                                 "steps": [{"id": s1, "status": "done", "result": "ok", "files": ["a.py"]}]})
    check(r["item"]["build"]["pr"]["number"] == 7 and r["item"]["pr"] == 7 and r["item"]["steps"][0]["done"], "a report carries the branch, the PR and step results")
    r = post("pipeline/report", {"id": a["id"], "status": "fix-pr", "ci": {"state": "red"}, "fixPr": {"number": 8, "url": "u", "touches": ["a.py"]}})
    check(r["item"]["build"]["fixPrs"][0]["retest"] == [s1, r["item"]["steps"][1]["id"]], "a fix PR is its own PR and retests only the steps it touches (and fileless ones)")
    for st in ("testing", "built", "landing", "landed"):
        r = post("pipeline/report", {"id": a["id"], "status": st})
    check(r["item"]["status"] == "landed" and r["item"]["finishedAt"], "fix-pr → testing → built → landing → landed")
    check(post("step-add", {"id": b["id"], "title": "Late step"})["item"]["status"] == "queued", "a queued build hasn't started: its steps can still be edited")

    # ── steps and plans with undo ──
    p = post("add", {"title": "Steps playground", "steps": ["one", "two", "three"]})["item"]
    pid = p["id"]
    post("step-add", {"id": pid, "title": "zero", "before": "1"})
    post("step-add", {"id": pid, "title": "two and a half", "after": "two"})
    post("step-add", {"id": pid, "title": "end"})
    titles = lambda: [s["title"] for s in get(f"item/{pid}")["item"]["steps"]]  # noqa: E731
    check(titles() == ["zero", "one", "two", "two and a half", "three", "end"], "add a step above, below and at the end")
    sid = get(f"item/{pid}")["item"]["steps"][3]["id"]
    post("step-edit", {"id": pid, "step": sid, "patch": {"title": "two point five", "text": "a\nlong\ntext", "model": "opus"}})
    st = get(f"item/{pid}")["item"]["steps"][3]
    check(st["title"] == "two point five" and st["text"] == "a\nlong\ntext" and st["model"] == "opus", "edit a step inline (multi-line text kept)")
    post("step-edit", {"id": pid, "step": sid, "patch": {"model": "sonnet"}}, 400)
    post("step-remove", {"id": pid, "step": sid})
    check("two point five" not in titles() and get("state")["undo"] == 1, "remove a step")
    post("undo")
    check(titles()[3] == "two point five", "undo puts the step back where it was")
    post("step-move", {"id": pid, "step": "end", "delta": -1})
    check(titles()[-2:] == ["end", "three"], "reorder a step (keyboard: up one)")
    post("step-move", {"id": pid, "step": "zero", "index": 99})
    check(titles()[-1] == "zero", "reorder a step (drag: to an index)")
    q = post("add", {"title": "Other plan"})["item"]
    post("step-move", {"id": pid, "step": "zero", "to": q["id"], "index": 0})
    check(get(f"item/{q['id']}")["item"]["steps"][0]["title"] == "zero" and "zero" not in titles(), "move a step to another plan")
    r = post("step-done", {"id": pid, "step": "one"})
    check(r["step"]["done"] and r["step"]["status"] == "done", "mark a step done")
    r = post("step-done", {"id": pid, "step": "one"})
    check(not r["step"]["done"], "and not done again (toggle)")
    post("edit", {"id": pid, "patch": {"title": "Renamed", "notes": "x\ny", "priority": "P0", "model": "fable"}})
    it = get(f"item/{pid}")["item"]
    check(it["title"] == "Renamed" and it["notes"] == "x\ny" and it["priority"] == "P0", "rename a plan and edit its notes")
    post("edit", {"id": pid, "patch": {"status": "landed"}}, 400)
    # type and app (contract.json → types / apps): set, cleared, refused; worked out for a new plan and backfilled once for an old one
    check(M.TYPES == ["", "new-app", "fix", "feature"] and all(k in it for k in ("type", "app")), "every plan carries a type and an app")
    post("edit", {"id": pid, "patch": {"type": "fix", "app": "Media Drop"}})
    it = get(f"item/{pid}")["item"]
    check(it["type"] == "fix" and it["app"] == "media-drop", "set a plan's type and app (the app is kept as a slug)")
    post("edit", {"id": pid, "patch": {"type": "chore"}}, 400)
    post("edit", {"id": pid, "patch": {"app": "!!"}}, 400)
    post("edit", {"id": pid, "patch": {"type": "", "app": ""}})
    it = get(f"item/{pid}")["item"]
    check(it["type"] == "" and it["app"] == "", "clear them, and a cleared one stays blank (never worked out again)")
    n = post("add", {"title": "Fix the queue order", "steps": [{"title": "s", "files": ["apps/console-web/plugins/build-studio/server/model.py", "framework/core/x.ts",
                                                                                         "apps/console-web/plugins/build-studio/test.py"]}]})["item"]
    check(n["type"] == "fix" and n["app"] == "build-studio", "a new plan's type comes from its title, its app from the files it touches (most files wins)")
    n2 = post("add", {"title": "Fix the queue order", "type": "feature", "app": "framework"})["item"]
    check(n2["type"] == "feature" and n2["app"] == "framework", "a type and app given with a new plan are kept as given")
    post("add", {"title": "x", "type": "chore"}, 400)
    for i in (n, n2):
        post("remove", {"id": i["id"]})
    cases = [("apps/console-web/src/views/a.tsx", "console"), ("./framework/core/a.ts", "framework"), ("apps/media-drop/src/a.ts", "media-drop"),
             ("services/axf-data/tables.py", "axf-data"), (".github/workflows/ci.yml", "deploy"), ("apps/console-web/plugins/sample-plugin/a.py", "sample-plugin"),
             ("_claude/THREADS.md", ""), ("README.md", "")]
    check(all(M.app_of_path(p) == a for p, a in cases), "a file's app: a plugin, app or service by its folder, the console and framework by their paths, else none")
    check([M.infer_type(t) for t in ("New app: Media Drop", "Banner is broken on phones", "Add a level toolbar", "Rename the tabs", "Prefix cleanup")]
          == ["new-app", "fix", "feature", "", ""], "a plan's type from its title, blank when the title doesn't say (whole words only)")
    old = M.normalize({"items": [
        {"id": "o1", "title": "Build Studio: fix the undo label"},
        {"id": "o2", "title": "Tidy things", "notes": "See apps/expenses/src/app/page.tsx.", "steps": [{"title": "edit apps/expenses/package.json"}]},
        {"id": "o3", "title": "New app: Media Drop"}, {"id": "o4", "title": "Rename the tabs"}, {"id": "o5", "title": "Fix the framework tab group", "type": "", "app": ""},
    ]})["items"]
    check([(i["type"], i["app"]) for i in old] == [("fix", "build-studio"), ("", "expenses"), ("new-app", "media-drop"), ("", ""), ("", "")],
          "backfill: a plan from before the fields gets them from its title, files and notes; unknowns and saved blanks stay blank")
    check(M.normalize({"items": old})["items"] == old, "and a backfilled store reads back the same")
    d = post("duplicate", {"id": pid})["item"]
    check(d["status"] == "planned" and d["title"] == "Renamed (copy)" and len(d["steps"]) == len(it["steps"]) and d["steps"][0]["id"] != it["steps"][0]["id"], "duplicate a plan")
    order = [i["id"] for i in items()]
    post("move", {"id": d["id"], "delta": 1})
    check([i["id"] for i in items()].index(d["id"]) == order.index(d["id"]) + 1, "reorder plans")
    post("remove", {"id": d["id"]})
    check(all(i["id"] != d["id"] for i in items()), "remove a plan")
    post("undo")
    check([i["id"] for i in items()].index(d["id"]) == order.index(d["id"]) + 1, "undo brings the plan back where it was")
    post("remove", {"id": a["id"]}, 409)

    # ── the archive ──
    n_before = len(items())
    r = post("archive-item", {"id": d["id"], "reason": "done with it"})
    row_id = r["row"]["id"]
    check(len(items()) == n_before - 1 and all(i["id"] != d["id"] for i in items()), "archive a plan: gone from Plans")
    arch = get("archive")
    check(arch["total"] == 1 and arch["rows"][0]["reason"] == "done with it" and "item" not in arch["rows"][0], "it is in the archive table (list rows carry no item)")
    full = get(f"archive/{row_id}")["row"]
    check(full["item"]["steps"][0]["title"] == it["steps"][0]["title"] and full["archivedBy"] == "Brett" and full["sourceSet"] == "build-studio", "open it read-only: every step, who and why")
    r = post("unarchive", {"id": row_id})
    check(r["item"]["status"] == "planned" and get("archive")["total"] == 0 and items()[0]["id"] == r["item"]["id"], "unarchive: back on top of Plans as planned, gone from the archive")
    r = post("archive-item", {"id": r["item"]["id"]})
    r = post("archive-send", {"id": r["row"]["id"], "to": "queued", "emergency": True})
    check(r["item"]["status"] == "queued" and r["item"]["emergency"] and get("state")["queue"][0] == r["item"]["id"], "send from the archive straight to the front of the queue")
    r = post("archive-item", {"id": pid, "step": "two"})
    check(r["row"]["kind"] == "step" and "two" not in titles(), "archive one step")
    r2 = post("unarchive", {"id": r["row"]["id"]})
    check(r2["item"]["steps"][0]["title"] == "two" and "Renamed" in r2["item"]["notes"], "an archived step comes back as its own plan")
    post("archive-item", {"id": a["id"]})
    gone = post("archive-item", {"id": q["id"]})["row"]["id"]
    check(c.delete(f"{API}/archive/{gone}").json()["deleted"] == gone and c.get(f"{API}/archive/{gone}").status_code == 404, "delete forever")

    # one transaction: a failed write leaves the store and the archive as they were
    before_items, before_archive = [i["id"] for i in items()], get("archive")["total"]
    real = ds.batch

    def broken(ops, tries=5):
        if mode == "cutover":
            ops = ops + [{"op": "delete", "path": STORE.get().pd.path("archive/does-not-exist.json")}]
            # a forced delete of a missing key fails inside axf-data's transaction: nothing of the batch is written
            routed = [ds.key_for(o["path"]) for o in ops]
            body = [{"op": "put", "key": k, "body": o["data"], "create": True} if o["op"] == "put" else {"op": "delete", "key": k, "force": True} for k, o in zip(routed, ops)]
            body[0] = {**body[0], "create": False, "ifMatch": ds.REMOTE.meta(routed[0])["etag"]}
            ds.REMOTE.batch(body)
        raise ds.DataStoreError("unavailable", "axf-data went away")
    ds.batch = broken
    try:
        c.post(f"{API}/archive-item", json={"id": before_items[0]})
    except Exception:  # noqa: BLE001 — the test client re-raises the server error
        pass
    finally:
        ds.batch = real
    STORE.get().forget_index()
    check([i["id"] for i in items()] == before_items and get("archive")["total"] == before_archive, "a failed archive move writes nothing (one transaction)")

    # reading live data never reads the archive
    real_index, real_read = STORE.Store.archive_index, ds.read_json
    STORE.Store.archive_index = lambda self: (_ for _ in ()).throw(AssertionError("archive read"))

    def guard(path, default):
        assert "/archive/" not in str(path), "archive read"
        return real_read(path, default)
    ds.read_json = guard
    try:
        ok = len(get("state")["items"]) == len(before_items) and get("queue")["ok"] and get(f"item/{before_items[0]}")["ok"]
    except AssertionError:
        ok = False
    finally:
        STORE.Store.archive_index, ds.read_json = real_index, real_read
    check(ok, "state, queue and item never read the archive")

    # ── the import ──
    src = TMP / "tree.json"
    src.write_text(json.dumps(TREE))
    dump = TMP / "dump.sql.gz"
    with gzip.open(dump, "wt") as f:
        f.write(DUMP + "\n")
    sources = [{"set": "plan-tree-272", "path": str(src), "format": "plan-tree"}, {"set": "builds-2026-12-11", "path": str(dump), "format": "builds-dump"}]
    r = post("import", {"sources": sources})
    check([(s["rows"], s["added"], s["kinds"]) for s in r["sources"]] == [(4, 4, {"plan": 3, "step": 1}), (2, 2, {"build-record": 2})],
          "import: one row per plan (nested plans too), loose items as steps, one row per build id")
    r = post("import", {"sources": sources})
    check([s["added"] for s in r["sources"]] == [0, 0] and [s["already"] for s in r["sources"]] == [4, 2], "running the import again adds nothing (idempotent)")
    rows = [x for x in get("archive?source=plan-tree-272&kind=plan&q=plan+a")["rows"] if x["title"] == "Plan A"]
    pa = get(f"archive/{rows[0]['id']}")["row"]
    check(len(rows) == 1 and [s["title"] for s in pa["item"]["steps"]] == ["First", "Second"] and "remember" in pa["item"]["notes"] and pa["status"] == "draft"
          and pa["item"]["source"]["plan"]["id"] == "a", "a plan-tree plan: its steps in order, notes folded in, the original kept")
    br = get(f"archive/{get('archive?kind=build-record&q=one')['rows'][0]['id']}")["row"]
    check(br["status"] == "landed" and br["item"]["steps"][0]["text"] == "the text" and br["item"]["notes"] == "line one\nline two"
          and br["item"]["source"]["build"]["pr"] == "12", "a build record: its steps, detail and the whole old record")
    two = get("archive?kind=build-record&q=two")["rows"]
    check(len(two) == 1 and two[0]["title"] == "Old build two", "a build id that repeats keeps its newest copy")
    counts = get("archive")["counts"]
    check(counts["sourceSet"].get("plan-tree-272") == 4 and counts["kind"].get("build-record") == 2, "the archive counts rows per set and kind (filters)")
    r = post("unarchive", {"id": br["id"]})
    check(r["item"]["status"] == "planned" and r["item"]["steps"][0]["title"] == "Build step", "an old build record unarchives as a planned plan with its steps")

    # ── voice ──
    r = post("say", {"text": "New plan voice test"})
    check(r["understood"] and items()[0]["title"] == "voice test", "say: new plan X")
    post("say", {"text": "add step check the mic to voice test"})
    r = post("say", {"text": "send voice test as an emergency"})
    check(r["understood"] and get("state")["queue"][0] == items()[0]["id"], "say: send X as an emergency")
    r = post("say", {"text": "recall voice test"})
    check(items()[0]["status"] == "planned", "say: recall X")
    r = post("say", {"text": "archive voice test"})
    check(r["understood"] and all(i["title"] != "voice test" for i in items()), "say: archive X")
    r = post("say", {"text": "unarchive voice test"})
    check(items()[0]["title"] == "voice test", "say: unarchive X")
    check(not post("say", {"text": "make me a sandwich"})["understood"], "say: an unknown sentence is not understood")


def run_rules(mode: str) -> None:
    """The rules table: CRUD, order, on / off, scopes, undo, the idempotent seed, the one read (rules_for) and the
    pipeline contract carrying the rules into every step's brief."""
    print(f"\nBuild Studio rules ({mode})")
    fresh(mode)
    st = get("state")
    check([r["id"] for r in st["rules"]] == ["every-action-is-a-command"] and st["ruleUndo"] == 0 and [x["id"] for x in st["ruleScopes"]][:4] == ["all", "ui", "server", "data"],
          "an older store already lists the framework rules (one list); the scopes come from the contract")
    r = post("rules-seed")
    check(r["added"] == [], "seed adds nothing: the store brought the framework rules in when it loaded")
    rules = get("rules")["rules"]
    seed = rules[0]
    check(len(rules) == 1 and seed["title"] == "Every action is a command" and seed["appliesTo"] == ["ui"] and seed["on"] and seed["order"] == 1
          and seed["text"].startswith("Every action on every screen (buttons, right-click items, toolbar items, menu items, row actions) is registered as a console-control@1 command")
          and seed["text"].endswith("A build that adds UI adds the commands with it.") and seed["source"] == "framework" and seed["checks"] == FW_ONE[0]["checks"]
          and seed["edited"] == [] and seed["createdBy"] == "framework-rules.json", "the framework rule: title, text, UI builds, on, its checks, who")
    check(post("rules-seed")["added"] == [] and len(get("rules")["rules"]) == 1, "seeding again adds nothing (idempotent)")
    a = post("rule-add", {"title": "Server rule", "text": "line one\nline two", "why": "because", "appliesTo": ["server"]})["rule"]
    b = post("rule-add", {"title": "Every build rule", "text": "always"})["rule"]
    d = post("rule-add", {"title": "Data rule", "appliesTo": ["data", "server"], "index": 0})["rule"]
    check(a["text"] == "line one\nline two" and b["appliesTo"] == ["all"] and d["order"] == 1 and [x["title"] for x in get("rules")["rules"]] ==
          ["Data rule", "Every action is a command", "Server rule", "Every build rule"], "add: multi-line text kept, default scope all, index places it")
    post("rule-add", {"title": "Bad scope", "appliesTo": ["NOT A SLUG!"]}, 400)
    post("rule-add", {"title": ""}, 400)
    e = post("rule-edit", {"id": "server rule", "patch": {"text": "changed", "why": "new why", "appliesTo": ["server", "mobile"]}})["rule"]
    check(e["text"] == "changed" and e["appliesTo"] == ["server", "mobile"] and e["scopeLabels"] == ["Server builds", "mobile"], "edit by title words; a new scope slug is accepted (the list is open)")
    post("rule-edit", {"id": a["id"], "patch": {"status": "x"}}, 400)
    post("rule-edit", {"id": "no such rule", "patch": {"text": "x"}}, 404)
    check(post("rule-on", {"id": a["id"]})["rule"]["on"] is False and post("rule-on", {"id": a["id"], "on": True})["rule"]["on"] is True, "turn a rule off and on (a flip, then explicit)")
    post("rule-scope", {"id": b["id"], "scope": "ui"})
    check(get("rules")["rules"][3]["appliesTo"] == ["ui"], "adding a scope to an all-builds rule narrows it")
    post("rule-scope", {"id": b["id"], "scope": "ui"})
    check(get("rules")["rules"][3]["appliesTo"] == ["all"], "removing the last scope leaves all builds")
    post("rule-move", {"id": b["id"], "index": 0})
    post("rule-move", {"id": "2", "delta": 1})
    check([x["title"] for x in get("rules")["rules"]] == ["Every build rule", "Every action is a command", "Data rule", "Server rule"], "reorder by index and by one place (number refs)")
    post("rule-on", {"id": d["id"], "on": False})
    doc = STORE.get().load()
    ui, srv, none = BS.R.rules_for(doc, ["ui"]), BS.R.rules_for(doc, ["server"]), BS.R.rules_for(doc, None)
    check([x["title"] for x in ui] == ["Every build rule", "Every action is a command"], "a UI build reads the all-builds and UI rules, in order")
    check([x["title"] for x in srv] == ["Every build rule", "Server rule"], "a server build reads all-builds + server rules; an off rule never counts")
    check([x["title"] for x in none] == ["Every build rule", "Every action is a command", "Server rule"], "a build with no scopes reads every rule that is on")
    check(get("rules/brief?scopes=ui")["rules"] == ui and "1. Every build rule" in get("rules/brief?scopes=ui")["brief"], "GET rules/brief is the same one read")
    check(plugin_services.get("build-studio@1").rules(["ui"]) == ui, "build-studio@1 rules(scopes) is the same one read")
    gone = post("rule-remove", {"id": "every action is a command"})["rule"]
    check(len(get("rules")["rules"]) == 3 and get("state")["ruleUndo"] == 1, "delete a rule (undo list grows)")
    check(post("rules-seed")["added"] == [] and all(x["id"] != gone["id"] for x in get("rules")["rules"]), "a deleted framework rule stays deleted when the store loads again")
    back = post("rule-undo")["rule"]
    check(back["id"] == gone["id"] and back["order"] == 2, "undo brings the rule back where it was")
    post("rule-undo", status=404)
    check(get("state")["rev"] > 0 and all("rules" not in x for x in get("state")["items"]), "rules sit beside the plans, never inside one")

    # the pipeline contract: every build the adapter sees carries its rules and every step's brief starts with them
    pid = post("add", {"title": "UI build", "steps": ["Add a button"], "scopes": ["ui"]})["item"]["id"]
    check(next(i for i in items() if i["id"] == pid)["scopes"] == ["ui"], "a plan names its scopes")
    seen: list[dict] = []

    class Spy:
        id, label, built = "spy", "Spy", False
        def status(self): return {"id": "spy", "built": False, "state": "waiting", "note": ""}  # noqa: E704
        def accept(self, item):  # noqa: E301
            seen.append(item)
            return {"ok": True, "state": "waiting", "note": f"Spy took it · {len(item['rules'])} rules in every step's brief", "rules": [r["id"] for r in item["rules"]]}
        def recall(self, item): return {"ok": True, "state": "recalled", "note": "Recalled"}  # noqa: E301,E704
    plugin_services.provide("build-pipeline@1", Spy(), "spy-pipeline")
    try:
        post("send", {"id": pid, "to": "queued"})
    finally:
        plugin_services.withdraw("spy-pipeline")
    got = seen[0] if seen else {}
    check([x["title"] for x in got.get("rules", [])] == ["Every build rule", "Every action is a command"], "accept(item) carries the on rules for the build's scopes")
    step = (got.get("steps") or [{}])[0]
    check(step.get("brief", "").startswith("Rules every build follows") and "Every action is a command: Every action on every screen" in step["brief"]
          and "\n\nStep: Add a button" in step["brief"], "every step's brief starts with the rules, then the step")
    defaults = M.CONTRACT["stepBrief"]["doneMeans"]
    check(len(defaults) >= 3 and step.get("doneMeans") == defaults and step["brief"].endswith("Done means:\n" + "\n".join(f"{i}. {c}" for i, c in enumerate(defaults, 1))),
          "every step's brief ends with Done means: the contract's defaults, numbered")
    check("Files this step may touch" not in step["brief"], "a step with no files lists none")
    it = next(i for i in items() if i["id"] == pid)
    check(it["build"]["pipeline"]["rules"] == [x["id"] for x in got["rules"]] and "2 rules in every step's brief" in it["build"]["pipeline"]["note"],
          "the adapter's answer keeps the rule ids it got (build.pipeline.rules)")
    check("rules" not in it and "brief" not in it["steps"][0], "the store's item is never changed by the hand-over copy")
    nx = get("pipeline/next")["next"][0]
    check(nx["id"] == pid and [x["id"] for x in nx["rules"]] == [x["id"] for x in got["rules"]] and nx["steps"][0]["brief"] == step["brief"], "GET pipeline/next carries the same rules and briefs")
    check(plugin_services.get("build-studio@1").next(1)[0]["rules"] == nx["rules"], "build-studio@1 next() carries them too")
    sid0 = next(i for i in items() if i["id"] == pid)["steps"][0]["id"]
    post("step-edit", {"id": pid, "step": sid0, "patch": {"checks": "one line"}}, 400)
    st0 = post("step-edit", {"id": pid, "step": sid0, "patch": {"checks": ["The button shows on a phone", " ", "The button shows on a phone"], "files": ["web/a.tsx"]}})["step"]
    check(st0["checks"] == ["The button shows on a phone"], "step-edit sets a step's own checks (blank and repeated lines dropped)")
    b2 = get("pipeline/next")["next"][0]["steps"][0]
    check(b2["doneMeans"] == ["The button shows on a phone", *defaults] and "1. The button shows on a phone" in b2["brief"]
          and "Files this step may touch:\n- web/a.tsx" in b2["brief"]
          and b2["brief"].index("Step: Add a button") < b2["brief"].index("Files this step") < b2["brief"].index("Done means:"),
          "the brief template: rules, step, its files, then Done means with the step's own checks first")
    run0 = get("pipeline/running")
    check(run0["running"] == [] and run0["control"]["cap"] == M.CAP, "GET pipeline/running: nothing in the pipeline yet, with the brake")
    check(get(f"pipeline/groups?id={pid}")["groups"] == [[sid0]], "GET pipeline/groups: one build's parallel groups")
    want_b, want_s = ts_fields("QueuedBuild"), ts_fields("PipelineStep")
    nxt = get("pipeline/next")["next"][0]
    check(not [k for k, req in want_b.items() if req and k not in nxt], f"every QueuedBuild field web/pipeline.ts requires is sent (missing: {[k for k, r in want_b.items() if r and k not in nxt]})")
    check(set(b2) == set(want_s), f"a step sends exactly the PipelineStep fields (sent, not declared: {sorted(set(b2) - set(want_s))}; declared, not sent: {sorted(set(want_s) - set(b2))})")

    # voice
    r = post("say", {"text": "new rule Keep it short"})
    check(r["understood"] and get("rules")["rules"][-1]["title"] == "Keep it short", "say: new rule X")
    r = post("say", {"text": "turn off rule keep it short"})
    check(r["understood"] and get("rules")["rules"][-1]["on"] is False, "say: turn off rule X")
    r = post("say", {"text": "delete rule keep it short"})
    check(r["understood"] and all(x["title"] != "Keep it short" for x in get("rules")["rules"]) and any(i["id"] == pid for i in items()), "say: delete rule X (never a plan)")
    r = post("say", {"text": "undo rule"})
    check(r["understood"] and get("rules")["rules"][-1]["title"] == "Keep it short", "say: undo rule")


def run_rules_store(mode: str) -> None:
    """One rules store: builds read the Rules plugin's door (rules@1) when it is up, else the old table read only; never
    both, the table refuses edits while the door is up, a broken or empty door falls back, and no build runs with no rules."""
    print(f"\nBuild Studio rules store ({mode})")
    doc = STORE.get().load()
    before = json.dumps(doc["rules"], sort_keys=True)
    table = BS.R.rules_for(doc, None)
    check(BS.R.source_info(doc)["id"] == "build-studio-table" and get("state")["rulesSource"]["readOnly"] is False and table,
          "no Rules plugin yet: builds read the old table")
    BS.R.rules_for(doc, ["ui"])
    check(json.dumps(STORE.get().load()["rules"], sort_keys=True) == before, "reading the old table never changes it")

    class Door:
        def __init__(self, rows): self.rows = rows  # noqa: E704
        def rules(self, scopes=None):  # noqa: E301
            if isinstance(self.rows, Exception):
                raise self.rows
            return self.rows
    door = Door([{"id": "store-a", "title": "Store rule A", "text": "From the store", "appliesTo": ["ui"]},
                 {"id": "store-b", "title": "Store rule B", "text": "Every build", "on": True},
                 {"id": "store-c", "title": "Store rule C", "text": "Off", "on": False}])
    plugin_services.provide("rules@1", door, "rules-test-door")
    try:
        doc = STORE.get().load()
        ui, srv = BS.R.rules_for(doc, ["ui"]), BS.R.rules_for(doc, ["server"])
        check([x["id"] for x in ui] == ["store-a", "store-b"] and [x["id"] for x in srv] == ["store-b"], "the door is up: builds read only its rules, in its order, by scope")
        check(not {x["id"] for x in ui} & {x["id"] for x in table}, "never two lists: none of the old table's rules mixes in")
        check(get("rules/brief?scopes=ui")["rules"] == ui and plugin_services.get("build-studio@1").rules(["ui"]) == ui, "GET rules/brief and build-studio@1 read the door too")
        src = get("state")["rulesSource"]
        check(src["id"] == "rules-plugin" and src["readOnly"] is True and src["count"] == 3, "the page is told the rules live in the Rules plugin (read only here)")
        post("rule-add", {"title": "Should not land"}, 409)
        check(json.dumps(STORE.get().load()["rules"], sort_keys=True) == before, "the old table refuses edits while the door is up")
        door.rows = RuntimeError("down")
        check([x["id"] for x in BS.R.rules_for(doc, None)] == [x["id"] for x in table], "a broken door falls back to the old table")
        door.rows = []
        check([x["id"] for x in BS.R.rules_for(doc, None)] == [x["id"] for x in table], "an empty door falls back to the old table (never no rules)")
        door.rows = [{"id": "only-off", "title": "Off", "on": False}]
        try:
            BS.R.rules_for_build(doc, None)
            refused = False
        except M.Refused:
            refused = True
        check(refused, "a build is refused when its rules list has no rule that is on")
    finally:
        plugin_services.withdraw("rules-test-door")
    check(BS.R.source_info(STORE.get().load())["id"] == "build-studio-table", "the door goes away: the old table again")


def run_apps(mode: str) -> None:
    """The app list: the seed (once, a removed seed app stays removed), add / edit / remove, and a 'new app' plan
    adding its app."""
    print(f"\nBuild Studio app list ({mode})")
    fresh(mode)
    apps = get("apps")["apps"]
    check([(a["id"], a["name"], a["source"]) for a in apps] == [("framework", "Framework", "seed"), ("console", "Dev Console", "seed"), ("media-drop", "Media Drop", "seed")]
          and all(a["description"] and a["plans"] == 0 for a in apps), "an empty store lists the seed: the framework, the console and Media Drop, each with a description")
    check(get("apps")["apps"] == apps and get("state")["apps"] == apps, "reading again gives the same rows (state carries them too)")
    r = post("app-add", {"name": "Expense Tracker", "description": "  Receipts and reports.  "})
    check(r["app"]["id"] == "expense-tracker" and r["app"]["description"] == "Receipts and reports." and r["app"]["createdBy"] == "Brett" and r["app"]["source"] == ""
          and "Expense Tracker" in r["say"], "add an app: its id is the name as a slug")
    check(post("app-add", {"name": "Molly", "id": "molly"})["app"]["id"] == "molly", "add an app with its own id")
    post("app-add", {"name": "Expense tracker"}, 409)
    post("app-add", {"name": ""}, 400)
    post("app-add", {"name": "Odd", "id": "!!"}, 400)
    check([a["id"] for a in get("apps")["apps"]] == ["framework", "console", "media-drop", "expense-tracker", "molly"], "a second app with the same id, no name or a bad id is refused")
    r = post("app-edit", {"id": "Expense Tracker", "patch": {"name": "Expenses", "description": "Money out."}})
    check(r["app"]["id"] == "expense-tracker" and r["app"]["name"] == "Expenses" and r["app"]["description"] == "Money out." and r["app"]["updatedBy"] == "Brett",
          "edit an app found by its name: the name and description change, the id stays")
    post("app-edit", {"id": "expense-tracker", "patch": {"id": "x"}}, 400)
    post("app-edit", {"id": "nope", "patch": {"name": "x"}}, 404)
    post("app-remove", {"id": "nope"}, 404)
    # a 'new app' plan adds its app
    p1 = post("add", {"title": "New app: Photo Wall", "notes": "\nA wall of photos for the shop.\nMore later."})["item"]
    apps = {a["id"]: a for a in get("apps")["apps"]}
    check(p1["type"] == "new-app" and p1["app"] == "photo-wall" and apps["photo-wall"]["name"] == "Photo Wall" and apps["photo-wall"]["description"] == "A wall of photos for the shop."
          and apps["photo-wall"]["source"] == f"plan:{p1['id']}" and apps["photo-wall"]["createdBy"] == "Brett" and apps["photo-wall"]["plans"] == 1, "a 'new app' plan adds its app: named from the title, described by the notes' first line")
    n = len(apps)
    post("add", {"title": "New app: Photo Wall"})
    p2 = post("add", {"title": "New app: Media Drop", "notes": "Other words."})["item"]
    apps = {a["id"]: a for a in get("apps")["apps"]}
    check(len(apps) == n and apps["media-drop"]["description"] == "The Media Drop app." and apps["media-drop"]["plans"] == 1 and apps["photo-wall"]["plans"] == 2 and p2["app"] == "media-drop",
          "a 'new app' plan for an app already listed adds nothing and leaves it as it is")
    post("add", {"title": "Fix the banner", "app": "side-thing"})
    p3 = post("add", {"title": "Something quite different", "type": "new-app"})["item"]
    check("side-thing" not in [a["id"] for a in get("apps")["apps"]] and p3["app"] == "" and len(get("apps")["apps"]) == n, "a plan that isn't a new app, or names no app, adds none")
    post("edit", {"id": p3["id"], "patch": {"app": "Night Shift"}})
    a = {x["id"]: x for x in get("apps")["apps"]}.get("night-shift")
    check(bool(a) and a["name"] == "Night Shift" and a["source"] == f"plan:{p3['id']}", "naming the app of a 'new app' plan later adds it then")
    r = post("say", {"text": "new plan New app: Tip Jar"})
    check(r["understood"] and "tip-jar" in [x["id"] for x in get("apps")["apps"]], "said: a new 'new app' plan adds its app too")
    plan = plugin_services.get("plans@1").park("New app: Crew Board", "Who is on what.")["item"]
    check(plan["app"] == "crew-board" and [x["description"] for x in plugin_services.get("build-studio@1").apps() if x["id"] == "crew-board"] == ["Who is on what."],
          "plans@1 park adds a new app too; build-studio@1.apps() reads the list (id, name, description)")
    # remove: plans keep their app, a removed seed stays removed, the rest of the store is untouched
    r = post("app-remove", {"id": "media-drop"})
    check(r["app"]["id"] == "media-drop" and "media-drop" not in [x["id"] for x in get("apps")["apps"]] and get(f"item/{p2['id']}")["item"]["app"] == "media-drop",
          "remove an app: it leaves the list, plans that name it keep their app")
    post("add", {"title": "Any other plan"})
    check("media-drop" not in [x["id"] for x in get("apps")["apps"]] and [x["id"] for x in get("apps")["apps"]][:2] == ["framework", "console"], "a removed seed app is not seeded again")
    check(post("app-add", {"name": "Media Drop"})["app"]["source"] == "", "a removed app can be added back by hand")
    post("app-remove", {"id": "photo-wall"})
    post("edit", {"id": p1["id"], "patch": {"notes": "Changed."}})
    check("photo-wall" not in [x["id"] for x in get("apps")["apps"]], "an app that was removed is not put back by the plan that added it")
    old = {"$axf": "build-studio-store@1", "rev": 4, "undo": [], "items": [{"id": "o1", "title": "New app: Back Room", "notes": "From before the list.", "createdAt": "2026-12-01T00:00:00.000Z"},
                                                                         {"id": "o2", "title": "Fix the console banner"}]}
    with STORE.LOCK:
        STORE.get().pd.write_json(STORE.STORE, old, indent=1)
    a1, a2 = get("apps")["apps"], get("apps")["apps"]
    check(a1 == a2 and [(a["id"], a["source"], a["createdAt"]) for a in a1] == [("framework", "seed", a1[0]["createdAt"]), ("console", "seed", a1[1]["createdAt"]),
          ("media-drop", "seed", a1[2]["createdAt"]), ("back-room", "plan:o1", "2026-12-01T00:00:00.000Z")],
          "a store from before the list (and a plan written by another writer) gets the seed and its 'new app' plans' apps on load, the same every read")
    post("add", {"title": "One more"})
    if mode == "cutover":
        doc = data.get("/v1/plugins/build-studio/store.json", headers={"authorization": "Bearer t"}).json()
        check(bool(doc.get("apps")) and [a["id"] for a in doc["apps"]] == [x["id"] for x in get("apps")["apps"]] and {"media-drop", "plan:o1:back-room"} <= set(doc["appsSeeded"]),
              "axf-data keeps the app list in the store document (rows of build_studio_apps on Postgres: services/axf-data/test_pg.py)")


def run_pure() -> None:
    print("\nBuild Studio (contract helpers)")
    steps = [{"id": "s1", "files": ["a", "b"]}, {"id": "s2", "files": ["c"]}, {"id": "s3", "files": ["b"]}, {"id": "s4", "files": []}, {"id": "s5", "files": ["a"]}, {"id": "s6", "files": ["d"]}]
    g = M.parallel_groups(steps)
    flat = [s for grp in g for s in grp]
    files = {s["id"]: set(s["files"]) for s in steps}
    clash = any(files[x] & files[y] for grp in g for i, x in enumerate(grp) for y in grp[i + 1:])
    check(g == [["s1", "s2"], ["s3"], ["s4"], ["s5", "s6"]] and sorted(flat) == sorted(files) and not clash,
          "parallel groups never share a file, keep order, and a fileless step runs alone")
    # the proof: 2000 random plans (fixed seed, so a failure reproduces) and every invariant on each
    import random
    rng, bad = random.Random(20261217), []
    pool = [f"f{n}" for n in range(8)]
    for trial in range(2000):
        n = rng.randint(0, 12)
        plan = [{"id": f"s{i}", "files": rng.sample(pool, rng.choice([0, 1, 1, 2, 2, 3])) + ([pool[0]] if rng.random() < .05 else [])} for i in range(n)]
        g = M.parallel_groups(plan)
        at = {x: k for k, grp in enumerate(g) for x in grp}
        fs = {s["id"]: set(s["files"]) for s in plan}
        ids = [s["id"] for s in plan]
        if sorted(x for grp in g for x in grp) != sorted(ids) or len(at) != len(ids):
            bad.append((trial, "every step in exactly one group"))
        if any(fs[x] & fs[y] for grp in g for i, x in enumerate(grp) for y in grp[i + 1:]):
            bad.append((trial, "two steps in one group share a file"))
        if any(not fs[x] and len(grp) > 1 for grp in g for x in grp):
            bad.append((trial, "a fileless step shares its group"))
        if any(at[a] >= at[b] for i, a in enumerate(ids) for b in ids[i + 1:] if fs[a] & fs[b] or not fs[a] or not fs[b]):
            bad.append((trial, "a step runs before or beside an earlier step it shares a file with"))
        if any(grp != sorted(grp, key=ids.index) for grp in g) or [] in g:
            bad.append((trial, "a group is empty or out of plan order"))
    check(not bad, f"2000 random plans: no group holds two steps that share a file, every step is in one group, conflicting "
                   f"steps keep their order, fileless steps run alone ({bad[:3]})")
    check(M.parallel_groups([{"id": "x", "files": ["a", "a"]}, {"id": "y", "files": ["a"]}]) == [["x"], ["y"]],
          "a file listed twice in one step still keeps the next step that lists it out of its group")
    check([s["id"] for s in M.retest_steps(steps, ["b"])] == ["s1", "s3", "s4"], "a fix retests only the steps whose files it touches")
    # folders (how the pipeline's splitter lists a plugin a step works in): a folder meets every file inside it
    fsteps = [{"id": "p", "files": ["plugins/a/"]}, {"id": "q", "files": ["plugins/b/"]}, {"id": "r", "files": ["plugins/a/x.py"]},
              {"id": "t", "files": ["plugins/ab.py"]}, {"id": "u", "files": ["plugins/"]}]
    check(M.parallel_groups(fsteps) == [["p", "q", "t"], ["r"], ["u"]],
          "parallel groups: steps in different folders run side by side; a file inside a folder another step lists waits for it; a parent folder meets both")
    check(M.common({"plugins/a/x.py", "z"}, ["plugins/a/"]) == {"plugins/a/x.py"} and not M.common({"plugins/ab.py"}, ["plugins/a/"]),
          "a folder meets the files inside it, never a name that only starts the same")
    check([s["id"] for s in M.retest_steps(fsteps, ["plugins/b/y.py"])] == ["q", "u"], "a fix retests the steps whose folders hold a file it touches")
    # wait-for-a-step: a step that needs another's work (`after`) goes after the group holding it, whatever the files
    asteps = [{"id": "st", "files": ["p/store.py"]}, {"id": "ui", "files": ["p/ui.tsx"]}, {"id": "fx", "files": ["p/fixer.py"], "after": ["st"]},
              {"id": "lone", "files": []}, {"id": "late", "files": ["p/late.py"], "after": ["lone", "gone"]}]
    check(M.parallel_groups(asteps) == [["st", "ui"], ["fx"], ["lone"], ["late"]],
          "parallel groups: a step goes after the steps whose work it needs (after), same-folder steps on other files run side by side; an unknown id is ignored")
    check(M.parallel_groups([{"id": "a", "files": ["x"], "after": ["b"]}, {"id": "b", "files": ["y"]}]) == [["a", "b"]],
          "parallel groups: `after` only ever holds a step behind earlier steps (plan order wins)")
    check(M.norm_step({"title": "t", "after": ["s1", 3, "", "s1"]})["after"] == ["s1"] and M.norm_step({"title": "t"})["after"] == [],
          "a step's `after` is a clean list of step ids")
    d = M.empty()
    pl = M.add_plan(d, "Guessed")
    pl, st = M.add_step(d, pl["id"], "one")
    check(st["filesFrom"] == "plan", "a step's files are the plan's unless the splitter worked them out")
    st["files"], st["filesFrom"] = ["plugins/a/"], "splitter"
    _pl, st = M.edit_step(d, pl["id"], st["id"], {"files": ["x.py"]})
    check(st["files"] == ["x.py"] and st["filesFrom"] == "plan", "a person editing a step's files makes them the plan's again")
    check(set(M.STUDIO_MOVES) <= set(M.STATUSES) and all(t in M.STATUSES for v in M.PIPELINE_MOVES.values() for t in v), "every status in the contract is known")
    check(not set(M.STUDIO_MOVES.get("planned", [])) & {"splitting", "building", "landed"}, "a person never moves a plan into a pipeline status")
    check(not hasattr(PIPE, "StubAdapter") and not hasattr(PIPE, "STUB"), "there is no stub adapter")
    check(PIPE.adapter() is None and PIPE.status()["id"] == "none" and PIPE.status()["state"] == "off" and PIPE.status()["built"] is False,
          "no pipeline on: status says off (built: false), nothing answers in its place")

    class Real:
        id, label, built = "real", "Real", True
        def status(self): return {"id": "real", "built": True, "state": "running", "note": ""}  # noqa: E704
        def accept(self, item): return {"ok": True, "state": "taken", "note": "taken"}  # noqa: E704
        def recall(self, item): return {"ok": True, "state": "recalled", "note": ""}  # noqa: E704
    plugin_services.provide("build-pipeline@1", Real(), "fake-pipeline")
    it = {"id": "x"}
    PIPE.hand_over(it, "accept")
    check(PIPE.adapter().id == "real" and it["build"]["pipeline"] == {**it["build"]["pipeline"], "adapter": "real", "state": "taken"}, "a real pipeline is one adapter swap (build-pipeline@1)")
    plugin_services.withdraw("fake-pipeline")
    check(plugin_services.get("build-studio@1") is not None and plugin_services.get("plans@1") is not None, "provides build-studio@1 and plans@1")


def ts_fields(name: str) -> dict[str, bool]:
    """The fields a TypeScript interface in web/pipeline.ts declares: {field: required}. Nested object types and comments
    are skipped, so only the interface's own top-level fields count."""
    import re
    src = (HERE / "web/pipeline.ts").read_text()
    m = re.search(r"export interface " + name + r"\b[^{]*\{", src)
    assert m, f"web/pipeline.ts has no interface {name}"
    i, depth, body = m.end(), 1, []
    while depth:
        c = src[i]
        depth += c == "{"
        depth -= c == "}"
        if depth == 1 and c != "}":
            body.append(c)
        i += 1
    text = re.sub(r"/\*.*?\*/", "", "".join(body), flags=re.S)
    return {k: not q for k, q in re.findall(r"(?:^|[;\n])\s*(\w+)(\??):", text)}


def run_contract_lock() -> None:
    """The contract can't drift: PIPELINE.md's table, contract.json and web/pipeline.ts say the same thing."""
    import re
    print("\nBuild Studio (contract lock: PIPELINE.md, contract.json, web/pipeline.ts)")
    doc = (HERE / "PIPELINE.md").read_text()
    table = {}
    for a, b in re.findall(r"^\| ([a-z-]+) \| ([a-z, -]+) \|$", doc, flags=re.M):
        if a not in ("from", "---"):
            table[a] = [x.strip() for x in b.split(",")]
    check(table == M.CONTRACT["pipeline"], "PIPELINE.md's 'from → may move to' table is contract.json → pipeline, row for row")
    ts = (HERE / "web/pipeline.ts").read_text()
    m = re.search(r"export type StepStatus = ([^;]+);", ts)
    check(bool(m) and re.findall(r"'([a-z-]+)'", m.group(1)) == M.CONTRACT["stepStatuses"], "web/pipeline.ts StepStatus is contract.json → stepStatuses, in order")
    m = re.search(r"PipelineStatusId = Exclude<Status, ([^>]+)>", ts)
    excluded = set(re.findall(r"'([a-z-]+)'", m.group(1))) if m else set()
    by_pipeline = {s["id"] for s in M.CONTRACT["statuses"] if s["by"] == "pipeline"}
    check(excluded == {s["id"] for s in M.CONTRACT["statuses"]} - by_pipeline - {"queued"}, "PipelineStatusId leaves out exactly the statuses only a person sets")
    check(all(t in by_pipeline for v in M.CONTRACT["pipeline"].values() for t in v), "the pipeline only ever moves a build into a pipeline status")
    for line in M.CONTRACT["stepBrief"]["doneMeans"]:
        check(bool(line.strip()) and line.strip().endswith("."), f"stepBrief default is one full line: {line[:40]}…")


def run_brake(mode: str) -> None:
    """The pause switch and the cap (contract.json → pipelineControl): enforced at pipeline/next and at the report that
    starts a build, never only written down."""
    print(f"\nBuild Studio (brake: pause + cap, {mode})")
    fresh(mode)
    a = post("add", {"title": "Brake A", "steps": ["one"]})["item"]
    b = post("add", {"title": "Brake B", "steps": ["one"]})["item"]
    post("send", {"id": a["id"], "to": "queued"})
    post("send", {"id": b["id"], "to": "queued"})
    c = get("state")["control"]
    check(c["cap"] == M.CAP == 2 and (c["capMin"], c["capMax"], c["capDefault"]) == (1, 5, 2) and c["capLog"] == [] and c["active"] == 0 and c["room"] == 2 and not c["paused"],
          "builds at once starts at contract.json's default (2, range 1 to 5), nothing running, room for two")
    for bad in (0, 6, "x", True, None):
        post("pipeline/cap", {"cap": bad}, 400)
    check(get("state")["control"]["cap"] == 2 and get("state")["control"]["capLog"] == [], "builds at once: outside 1 to 5 (or not a number) is refused and changes nothing")
    c = post("pipeline/cap", {"cap": 1, "why": "one at a time"})["control"]
    lg = c["capLog"]
    check(c["cap"] == 1 and c["room"] == 1 and len(lg) == 1 and lg[0]["from"] == 2 and lg[0]["to"] == 1 and lg[0]["at"] and lg[0]["why"] == "one at a time" and "by" in lg[0],
          "builds at once: set to 1, logged with who, when, from and to")
    check([x["id"] for x in get("pipeline/next?limit=5")["next"]] == [a["id"]], "pipeline/next hands out no more than the cap, whatever the limit")
    post("pipeline/report", {"id": a["id"], "status": "building"})
    check(get("pipeline/next?limit=5")["next"] == [] and get("state")["control"]["room"] == 0, "full: pipeline/next hands out nothing")
    r = post("pipeline/report", {"id": b["id"], "status": "building"}, 409)
    check("full" in r["detail"] and get(f"item/{b['id']}")["item"]["status"] == "queued", "full: a report that starts a second build is refused")
    check(post("pipeline/report", {"id": b["id"], "status": "failed", "note": "gave up"})["item"]["status"] == "failed", "full: giving up on a queued build is still allowed")
    c = post("pipeline/cap", {"cap": 2})["control"]
    check(c["cap"] == 2 and c["room"] == 1 and len(c["capLog"]) == 2, "builds at once: raising it makes room on the next pass, no code change")
    c = post("pipeline/cap", {"cap": 1})["control"]
    check(c["cap"] == 1 and c["room"] == 0 and get(f"item/{a['id']}")["item"]["status"] == "building", "builds at once: lowering it never stops a running build")
    p = post("pipeline/pause", {"why": "keeps the cap"})["control"]
    post("pipeline/resume")
    check(p["cap"] == 1 and len(get("state")["control"]["capLog"]) == 3, "pause and resume keep builds at once and its log")
    post("recall", {"id": b["id"]})
    post("send", {"id": b["id"], "to": "queued"})
    p = post("pipeline/pause", {"why": "testing the brake"})["control"]
    check(p["paused"] and p["why"] == "testing the brake" and p["room"] == 0 and p["at"], "pause: kept with who, when and why; no room")
    post("pipeline/report", {"id": a["id"], "status": "built"})
    r = post("pipeline/report", {"id": a["id"], "status": "landing"})
    check(r["item"]["status"] == "landing", "paused: a build already started keeps reporting")
    post("pipeline/report", {"id": a["id"], "status": "landed"})
    check(get("pipeline/next")["next"] == [], "paused: pipeline/next hands out nothing even with room")
    r = post("pipeline/report", {"id": b["id"], "status": "splitting"}, 409)
    check("paused" in r["detail"] and "testing the brake" in r["detail"], "paused: a report that starts a build is refused, with the why")
    check(BS.BuildStudioService().next(5) == [] and BS.BuildStudioService().control()["paused"], "build-studio@1 next() and control() keep the same brake")
    post("pipeline/resume")
    check([x["id"] for x in get("pipeline/next")["next"]] == [b["id"]], "resume: the next queued build is handed out again")
    check(post("pipeline/report", {"id": b["id"], "status": "splitting"})["item"]["status"] == "splitting", "resume: it may start")
    r = post("say", {"text": "Pause the pipeline."})
    check(r["understood"] and r["control"]["paused"] and get("state")["control"]["why"] == "said: Pause the pipeline", "voice: pause the pipeline")
    r = post("say", {"text": "resume the pipeline"})
    check(r["understood"] and not r["control"]["paused"], "voice: resume the pipeline")
    r = post("say", {"text": "Set builds at once to 2."})
    check(r["understood"] and r["control"]["cap"] == 2 and r["control"]["capLog"][-1]["why"] == "said: Set builds at once to 2" and "2" in r["say"], "voice: set builds at once to 2")
    r = post("say", {"text": "set builds at once to three"})
    check(r["understood"] and r["control"]["cap"] == 3, "voice: a number said as a word")
    post("say", {"text": "set builds at once to 9"}, 400)
    check(get("state")["control"]["cap"] == 3, "voice: outside the range is refused")
    post("pipeline/cap", {"cap": 1})
    post("pipeline/report", {"id": b["id"], "status": "failed", "note": "make room"})
    c = post("add", {"title": "Fix cap", "steps": ["one"]})["item"]
    post("send", {"id": c["id"], "to": "queued"})
    post("pipeline/report", {"id": c["id"], "status": "building"})
    post("pipeline/report", {"id": c["id"], "status": "testing"})
    r = post("pipeline/report", {"id": c["id"], "status": "fix-pr", "fixPr": {"state": "abandoned", "touches": []}})
    r = post("pipeline/report", {"id": c["id"], "fixPr": {"state": "abandoned", "touches": []}})
    fx = r["item"]["build"]["fixPrs"]
    check(len(fx) == 2 and all(x["number"] is None and x["state"] == "abandoned" for x in fx), "fix cap: an abandoned attempt (no number) is its own entry, never merged with another")
    post("pipeline/report", {"id": c["id"], "status": "testing"})
    for n in range(3, M.FIX_CAP + 1):
        post("pipeline/report", {"id": c["id"], "status": "fix-pr", "fixPr": {"number": 900 + n, "url": "u", "touches": []}})
        post("pipeline/report", {"id": c["id"], "status": "testing"})
    r = post("pipeline/report", {"id": c["id"], "fixPr": {"state": "abandoned", "touches": []}}, 409)
    check("fixCap" in r["detail"], "fix cap: abandoned attempts count toward the cap")
    r = post("pipeline/report", {"id": c["id"], "status": "fix-pr", "fixPr": {"number": 999, "url": "u", "touches": []}}, 409)
    it = get(f"item/{c['id']}")["item"]
    check("fixCap" in r["detail"] and len(it["build"]["fixPrs"]) == M.FIX_CAP == 3 and it["status"] == "testing", "fix cap: one fix PR past contract.json's fixCap (3) is refused and changes nothing")
    r = post("pipeline/report", {"id": c["id"], "status": "fix-pr", "fixPr": {"number": 903, "url": "u2", "touches": ["a.py"], "state": "merged"}})
    check(len(r["item"]["build"]["fixPrs"]) == 3 and r["item"]["build"]["fixPrs"][-1]["state"] == "merged", "fix cap: updating a fix PR it already has is still allowed")
    check(post("pipeline/report", {"id": c["id"], "status": "failed", "note": "fix cap reached"})["item"]["status"] == "failed", "fix cap: the build is reported failed instead")
    doc = (HERE / "PIPELINE.md").read_text()
    check(f"`fixCap` is {M.FIX_CAP}" in doc, "PIPELINE.md states contract.json's fixCap")
    check(f"`cap` is {M.CAP} by default, from {M.CAP_MIN} to {M.CAP_MAX}" in doc and "pipeline/pause" in doc and "pipeline/cap" in doc,
          "PIPELINE.md states the cap's default and range from contract.json, the pause routes and the cap route")



def run_side_by_side(mode: str) -> None:
    """Builds at once on the driver's passes: two run side by side, a third waits; lowering never stops a running build,
    raising makes room on the next pass; every change is logged; pause still stops every start."""
    print(f"\nBuild Studio (builds at once: side by side, {mode})")
    fresh(mode)
    ids = []
    for t in ("Side A", "Side B", "Side C"):
        it = post("add", {"title": t, "steps": ["one"]})["item"]
        post("send", {"id": it["id"], "to": "queued"})
        ids.append(it["id"])
    a, b, c = ids
    check(get("state")["control"]["cap"] == 2, "side by side: the limit starts at 2")
    nxt = [x["id"] for x in get("pipeline/next?limit=5")["next"]]
    check(nxt == [a, b], "side by side: a pass at limit 2 hands out the first two queued builds, not the third")
    for i in (a, b):
        check(post("pipeline/report", {"id": i, "status": "building"})["item"]["status"] == "building", "side by side: a queued build starts within the limit")
    st = get("state")["control"]
    check(st["active"] == 2 and st["room"] == 0 and get("pipeline/next?limit=5")["next"] == [], "side by side: two run, the next pass hands out nothing")
    r = post("pipeline/report", {"id": c, "status": "building"}, 409)
    check("full" in r["detail"] and get(f"item/{c}")["item"]["status"] == "queued", "side by side: the third waits (a start report is refused)")
    st = post("pipeline/cap", {"cap": 1, "why": "lower while two run"})["control"]
    check(st["cap"] == 1 and st["active"] == 2 and st["room"] == 0
          and [get(f"item/{i}")["item"]["status"] for i in (a, b, c)] == ["building", "building", "queued"],
          "lowering to 1 while two run stops neither and starts nothing")
    check(get("pipeline/next?limit=5")["next"] == [], "lowered: the next pass starts nothing new")
    post("pipeline/report", {"id": a, "status": "built"})
    post("pipeline/report", {"id": a, "status": "landing"})
    post("pipeline/report", {"id": a, "status": "landed"})
    check(get("state")["control"]["active"] == 1 and get("pipeline/next")["next"] == [], "lowered: one finished, one still runs at limit 1, the third still waits")
    st = post("pipeline/cap", {"cap": 2, "why": "raise again"})["control"]
    check(st["room"] == 1 and [x["id"] for x in get("pipeline/next?limit=5")["next"]] == [c], "raising it lets the next queued build start on the next pass")
    lg = get("state")["control"]["capLog"]
    check([(e["from"], e["to"], e["why"]) for e in lg] == [(2, 1, "lower while two run"), (1, 2, "raise again")] and all(e["at"] for e in lg),
          "each change is in the record (from, to, when, why)")
    post("pipeline/cap", {"cap": 2})
    check(len(get("state")["control"]["capLog"]) == 2, "setting the same value again adds nothing to the record")
    post("pipeline/pause", {"why": "side by side"})
    post("pipeline/cap", {"cap": 5})
    st = get("state")["control"]
    check(st["paused"] and st["cap"] == 5 and st["room"] == 0 and get("pipeline/next?limit=5")["next"] == [], "pause still stops every start, whatever the limit")
    r = post("pipeline/report", {"id": c, "status": "building"}, 409)
    check("paused" in r["detail"], "paused: a start report is refused even with room under the limit")
    post("pipeline/resume")
    check(post("pipeline/report", {"id": c, "status": "building"})["item"]["status"] == "building", "resume: the waiting build starts")
    check(BS.BuildStudioService().control()["cap"] == 5, "build-studio@1 control() reads the same setting the route wrote")


def run_time_cap(mode: str) -> None:
    """The step time cap and the loop check (contract.json → pipelineControl.stepCap, loopCheck): a step over the cap is
    marked, logged and asked about on Brett's phone (Kill it / Keep going), never stopped for it; Keep going asks again a
    cap later; Kill it asks the pipeline to stop it (its normal fix or retry path); only a loop stops a step on its own."""
    from datetime import datetime, timedelta, timezone
    print(f"\nBuild Studio (step time cap + loop check, {mode})")
    fresh(mode)

    class Phone:
        def __init__(self):
            self.asked, self.answers = [], {}

        def ask(self, spec, by=None, on_answer=None, device_id=""):
            pid = f"p{len(self.asked) + 1}"
            self.asked.append({**spec, "id": pid, "by": by})
            if on_answer:
                self.answers[pid] = on_answer
            return {"id": pid, "state": "open", **spec}

    class Pipe:
        id, label, built = "kill-spy", "Kill spy", True

        def __init__(self):
            self.killed = []

        def status(self):
            return {"id": self.id, "built": True, "state": "on", "note": ""}

        def accept(self, item):
            return {"ok": True, "state": "accepted", "note": ""}

        def recall(self, item):
            return {"ok": True, "state": "recalled", "note": ""}

        def kill_step(self, k):
            self.killed.append(k)

    phone, pipe = Phone(), Pipe()
    plugin_services.provide("axf.popup@1", phone, "fake-phone")
    plugin_services.provide("build-pipeline@1", pipe, "kill-spy")
    try:
        c0 = get("state")["control"]
        sc, lc = c0["stepCap"], c0["loopCheck"]
        check(sc["minutes"] == M.STEP_CAP == 30 and (sc["min"], sc["max"], sc["default"]) == (5, 240, 30) and 30 in sc["choices"] and sc["log"] == [] and sc["over"] == []
              and (lc["repeats"], lc["errors"], lc["stallMinutes"]) == (5, 3, 60) and set(lc["limits"]) == {"repeats", "errors", "stallMinutes"} and lc["stuck"] == [],
              "the step time cap starts at contract.json's default (30 min, 5 to 240); the loop check at 5 repeats, 3 errors, 60 min")
        for bad in (4, 241, "x", True, None):
            post("pipeline/step-cap", {"minutes": bad}, 400)
        post("pipeline/loop-check", {"repeats": 1}, 400)
        post("pipeline/loop-check", {"repeats": 6, "errors": 99}, 400)
        post("pipeline/loop-check", {}, 400)
        c1 = get("state")["control"]
        check(c1["stepCap"]["minutes"] == 30 and c1["loopCheck"]["repeats"] == 5 and not c1["loopCheck"]["log"], "out of range (or nothing named) is refused whole and changes nothing")
        r = post("pipeline/step-cap", {"minutes": 45, "why": "longer steps today"})
        check(r["control"]["stepCap"]["minutes"] == 45 and [(e["from"], e["to"], e["why"]) for e in r["control"]["stepCap"]["log"]] == [(30, 45, "longer steps today")]
              and r["control"]["stepCap"]["log"][0]["by"] and r["control"]["stepCap"]["log"][0]["at"] and "45 min" in r["say"], "set the step time cap: logged who, when, from, to, why")
        post("pipeline/step-cap", {"minutes": 45})
        check(len(get("state")["control"]["stepCap"]["log"]) == 1, "the same cap again logs nothing")
        r = post("pipeline/loop-check", {"repeats": 6, "why": "a bit more room"})
        check(r["control"]["loopCheck"]["repeats"] == 6 and [(e["limit"], e["from"], e["to"]) for e in r["control"]["loopCheck"]["log"]] == [("repeats", 5, 6)],
              "set a loop-check limit: logged which limit, from, to")
        post("pipeline/pause")
        post("pipeline/resume")
        c2 = get("state")["control"]
        check(c2["stepCap"]["minutes"] == 45 and c2["loopCheck"]["repeats"] == 6 and get("state")["testControl"]["stepCap"]["minutes"] == 45,
              "pause and resume keep the time cap and loop limits; both lanes read the same")

        it = post("add", {"title": "Cap A", "steps": ["long one", "loopy", "erring", "stalling", "quiet"]})["item"]
        post("send", {"id": it["id"], "to": "queued"})
        post("pipeline/report", {"id": it["id"], "status": "building"})
        s1, s2, s3, s4, s5 = [x["id"] for x in it["steps"]]
        post("pipeline/report", {"id": it["id"], "steps": [{"id": s1, "status": "running"}]})
        st = get(f"item/{it['id']}")["item"]["steps"][0]
        check(bool(st.get("runAt")) and st["watch"]["repeats"] == 0 and "overtime" not in st, "a step that starts running gets runAt and a fresh watch")
        t0 = datetime.fromisoformat(st["runAt"].replace("Z", "+00:00"))
        at = lambda m: (t0 + timedelta(minutes=m)).astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        check(post("pipeline/time-check", {"at": at(10)})["did"] == [] and not phone.asked, "under the cap: nothing asked")
        r = post("pipeline/time-check", {"at": at(46)})
        st = get(f"item/{it['id']}")["item"]["steps"][0]
        check(len(r["did"]) == 1 and r["did"][0]["kind"] == "ask" and r["did"][0]["minutes"] == 46 and len(phone.asked) == 1 and phone.asked[0]["preset"] == "step-cap"
              and phone.asked[0]["ref"] == f"{it['id']}|{s1}" and "Cap A" in phone.asked[0]["message"] and "long one" in phone.asked[0]["message"] and "46 min" in phone.asked[0]["message"],
              "past the cap: one pop-up on the phone (preset step-cap) with the build, the step and how long it has run")
        check(st["status"] == "running" and "kill" not in st and st["overtime"]["asks"] == 1 and st["overtime"]["popup"] == "p1" and st["overtime"]["nextAt"] == at(91)
              and any("over its time cap" in h["why"] for h in get(f"item/{it['id']}")["item"]["history"]),
              "it is marked over time and logged, keeps running (never stopped for being over time); the next ask is a cap later")
        check(post("pipeline/time-check", {"at": at(60)})["did"] == [] and len(phone.asked) == 1, "asked once per cap: no second pop-up before then")
        ov = get("state")["control"]["stepCap"]["over"]
        check(len(ov) == 1 and ov[0]["step"] == s1 and ov[0]["asks"] == 1, "the brake lists the steps over the cap")
        phone.answers["p1"]({"ref": f"{it['id']}|{s1}", "answer": {"how": "timeout", "button": "keep-going", "by": {"kind": "timeout"}}})
        check(get(f"item/{it['id']}")["item"]["steps"][0]["overtime"]["answer"] == "", "no answer (the pop-up timed out): nothing changes, it keeps running")
        r = post("pipeline/time-check", {"at": at(92)})
        check(len(r["did"]) == 1 and r["did"][0]["asks"] == 2 and len(phone.asked) == 2, "a cap after the last ask: asked again")
        phone.answers["p2"]({"ref": f"{it['id']}|{s1}", "answer": {"how": "tap", "button": "keep-going", "by": {"kind": "person", "who": "Brett"}}})
        st = get(f"item/{it['id']}")["item"]["steps"][0]
        check(st["overtime"]["answer"] == "keep" and st["overtime"]["answeredBy"] == "Brett" and st["status"] == "running" and "kill" not in st,
              "Keep going (his tap): it keeps running, logged who answered")
        post("step-keep", {"id": it["id"], "step": s2}, 409)
        phone.answers["p2"]({"ref": f"{it['id']}|{s1}", "answer": {"how": "tap", "button": "kill", "by": {"kind": "person", "who": "Brett"}}})
        st = get(f"item/{it['id']}")["item"]["steps"][0]
        check(st["kill"]["reason"] == "asked" and st["kill"]["by"] == "Brett" and st["kill"]["via"] == "phone" and st["status"] == "running"
              and pipe.killed and pipe.killed[-1]["step"] == s1 and [k["step"] for k in get("pipeline/kills")["kills"]] == [s1]
              and [k["step"] for k in BS.BuildStudioService().kills()] == [s1],
              "Kill it (his tap): the step is asked to stop; the pipeline is told (kill_step) and pipeline/kills lists it until it stops")
        post("step-kill", {"id": it["id"], "step": s1}, 409)
        run = BS.BuildStudioService().running()[0]
        check(run["steps"][0]["kill"]["reason"] == "asked", "the pipeline reads the kill on the step it runs (build-studio@1 running())")
        post("pipeline/report", {"id": it["id"], "steps": [{"id": s1, "status": "failed", "result": "killed: over time"}]})
        st = get(f"item/{it['id']}")["item"]["steps"][0]
        check(st["status"] == "failed" and not any(k in st for k in ("kill", "overtime", "watch")) and get("pipeline/kills")["kills"] == []
              and any("stopped (failed)" in h["why"] for h in get(f"item/{it['id']}")["item"]["history"]),
              "the pipeline reports it failed (its normal fix or retry path): the kill and the over-time mark are done")
        post("pipeline/report", {"id": it["id"], "steps": [{"id": s1, "status": "running", "result": "retry"}]})
        st = get(f"item/{it['id']}")["item"]["steps"][0]
        check(st["status"] == "running" and st["runAt"] != at(0) and "overtime" not in st, "a retry is a new run: runAt starts again")

        n0 = len(phone.asked)
        for i in range(6):
            post("pipeline/report", {"id": it["id"], "steps": [{"id": s2, "status": "running", "doing": "running the same test"}]})
        st = get(f"item/{it['id']}")["item"]["steps"][1]
        check(st["kill"]["reason"] == "loop" and "same thing 6 times" in st["stuck"]["what"] and "running the same test" in st["stuck"]["what"]
              and phone.asked[n0]["preset"] == "loop-stopped" and "Stuck in a loop" in phone.asked[n0]["message"],
              "the same thing 6 times in a row (the limit): stopped, marked Stuck in a loop with what it repeated, and a phone pop-up")
        post("pipeline/report", {"id": it["id"], "steps": [{"id": s2, "status": "failed"}]})
        st = get(f"item/{it['id']}")["item"]["steps"][1]
        check("kill" not in st and st["stuck"]["what"] and any(x["step"] == s2 for x in get("state")["control"]["loopCheck"]["stuck"]),
              "once it stops, 'Stuck in a loop' stays to read (the loop check lists it)")
        for e in ("ImportError: x", "ImportError: x", "ImportError: x"):
            post("pipeline/report", {"id": it["id"], "steps": [{"id": s3, "status": "running", "error": e}]})
        st = get(f"item/{it['id']}")["item"]["steps"][2]
        check(st.get("kill", {}).get("reason") == "loop" and "same error 3 times" in st["stuck"]["what"], "the same error 3 times: stuck in a loop, stopped")
        post("pipeline/report", {"id": it["id"], "steps": [{"id": s4, "status": "running", "progress": {"commits": 1}}, {"id": s5, "status": "running"}]})
        r4 = get(f"item/{it['id']}")["item"]["steps"][3]
        t4 = datetime.fromisoformat(r4["runAt"].replace("Z", "+00:00"))
        at4 = lambda m: (t4 + timedelta(minutes=m)).astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        post("pipeline/report", {"id": it["id"], "steps": [{"id": s4, "status": "running", "progress": {"commits": 2}}]})
        check("kill" not in get(f"item/{it['id']}")["item"]["steps"][3], "real progress (a new commit) is no loop")
        post("pipeline/time-check", {"at": at4(70)})
        st4, st5 = get(f"item/{it['id']}")["item"]["steps"][3:5]
        check(st4.get("kill", {}).get("reason") == "loop" and "no real progress" in st4["stuck"]["what"], "no new file changes or commits for the stall limit: stuck, stopped")
        check("kill" not in st5 and st5["overtime"]["asks"] == 1, "a run that never reports progress can't be told: over the cap it is only asked about, never stopped")

        r = post("say", {"text": "Set the step time cap to 20 minutes."})
        check(r["understood"] and r["control"]["stepCap"]["minutes"] == 20 and r["control"]["stepCap"]["log"][-1]["why"].startswith("said:"), "voice: set the step time cap to 20")
        r = post("say", {"text": "set loop errors to 4"})
        check(r["understood"] and r["control"]["loopCheck"]["errors"] == 4, "voice: set loop errors to 4")
        post("pipeline/report", {"id": it["id"], "steps": [{"id": s1, "status": "done"}]})
        r = post("say", {"text": "let it run"})
        check(r["understood"] and get(f"item/{it['id']}")["item"]["steps"][4]["overtime"]["answer"] == "keep", "voice: let it run (the over-time step that has run longest)")
        r = post("say", {"text": "Kill that step"})
        st5 = get(f"item/{it['id']}")["item"]["steps"][4]
        check(r["understood"] and st5["kill"]["reason"] == "asked" and st5["kill"]["via"] == "voice", "voice: kill that step")
        post("pipeline/report", {"id": it["id"], "steps": [{"id": s5, "status": "running", "result": "again"}]})
        post("pipeline/report", {"id": it["id"], "steps": [{"id": s5, "status": "failed"}]})
        post("pipeline/report", {"id": it["id"], "steps": [{"id": s5, "status": "running"}]})
        r = post("say", {"text": "kill step 5 of Cap A"})
        check(r["understood"] and get(f"item/{it['id']}")["item"]["steps"][4]["kill"]["via"] == "voice", "voice: kill step 5 of Cap A")
        post("say", {"text": "kill that step"}, 409)
    finally:
        plugin_services.withdraw("fake-phone")
        plugin_services.withdraw("kill-spy")


def run_step_slots(mode: str) -> None:
    """Step slots (contract.json → pipelineControl.stepSlots): step runs at once in total across every build, both
    lanes; a setting (default 6); a step start past the last free slot is refused; the brake says what is in each slot."""
    print(f"\nBuild Studio (step slots, {mode})")
    fresh(mode)
    post("pipeline/cap", {"cap": 5})
    builds = []
    for t in ("Slot A", "Slot B", "Slot C"):
        it = post("add", {"title": t, "steps": ["one", "two", "three"]})["item"]
        post("send", {"id": it["id"], "to": "queued"})
        post("pipeline/report", {"id": it["id"], "status": "building"})
        builds.append(get(f"item/{it['id']}")["item"])
    a, b, c = builds
    sl = get("state")["control"]["stepSlots"]
    check(sl["total"] == M.SLOTS == 6 and (sl["min"], sl["max"], sl["default"]) == (1, 12, 6) and sl["used"] == 0 and sl["free"] == 6
          and len(sl["slots"]) == 6 and all(x.get("empty") for x in sl["slots"]) and sl["log"] == [],
          "step slots start at contract.json's default (6, range 1 to 12), all six free")
    for bad in (0, 13, "x", True, None):
        post("pipeline/step-slots", {"slots": bad}, 400)
    check(get("state")["control"]["stepSlots"]["total"] == 6, "step slots: outside 1 to 12 (or not a number) is refused and changes nothing")
    for it in (a, b):
        post("pipeline/report", {"id": it["id"], "steps": [{"id": st["id"], "status": "running", "result": "go"} for st in it["steps"]]})
    sl = get("state")["control"]["stepSlots"]
    check(sl["used"] == 6 and sl["free"] == 0 and not sl["over"] and [x["slot"] for x in sl["slots"]] == [1, 2, 3, 4, 5, 6]
          and {x["id"] for x in sl["slots"]} == {a["id"], b["id"]} and all(x["step"] and x["title"] and x["n"] and x["lane"] == "live" for x in sl["slots"]),
          "six step runs across two builds fill the six slots; each slot says the build, the step and its lane")
    r = post("pipeline/report", {"id": c["id"], "steps": [{"id": c["steps"][0]["id"], "status": "running"}]}, 409)
    check("every step slot is taken" in r["detail"] and get(f"item/{c['id']}")["item"]["steps"][0]["status"] == "todo",
          "full: a seventh step run is refused (409) and nothing changes; the step waits its turn")
    again = post("pipeline/report", {"id": a["id"], "steps": [{"id": a["steps"][0]["id"], "status": "running", "result": "try 2"}]})
    check(again["item"]["steps"][0]["result"] == "try 2", "full: a running step reported running again (a jam-fix try) keeps its slot, never refused")
    sl = post("pipeline/step-slots", {"slots": 4, "why": "lower while six run"})["control"]["stepSlots"]
    check(sl["total"] == 4 and sl["used"] == 6 and sl["over"] and sl["free"] == 0 and len(sl["slots"]) == 6
          and all(st["status"] == "running" for it in (a, b) for st in get(f"item/{it['id']}")["item"]["steps"]),
          "lowering to 4 while six run stops none of them: over the limit, nothing new starts")
    post("pipeline/report", {"id": a["id"], "steps": [{"id": st["id"], "status": "done", "result": "ok"} for st in a["steps"]]})
    sl = get("state")["control"]["stepSlots"]
    check(sl["used"] == 3 and sl["free"] == 1 and not sl["over"] and len(sl["slots"]) == 4 and sl["slots"][3].get("empty"),
          "three finished: 3 used of 4, one slot free and shown empty")
    check(post("pipeline/report", {"id": c["id"], "steps": [{"id": c["steps"][0]["id"], "status": "running"}]})["item"]["steps"][0]["status"] == "running",
          "a free slot: the waiting step starts")
    r = post("pipeline/report", {"id": c["id"], "steps": [{"id": c["steps"][1]["id"], "status": "running"}, {"id": c["steps"][2]["id"], "status": "running"}]}, 409)
    check("every step slot is taken" in r["detail"], "a report starting more step runs than free slots is refused whole")
    lg = get("state")["control"]["stepSlots"]["log"]
    check([(e["from"], e["to"], e["why"]) for e in lg] == [(6, 4, "lower while six run")] and lg[0]["at"] and lg[0]["by"],
          "every change is logged (from, to, who, when, why)")
    post("pipeline/step-slots", {"slots": 4, "why": "same again"})
    check(len(get("state")["control"]["stepSlots"]["log"]) == 1, "setting the same number again logs nothing")
    post("pipeline/pause", {"why": "keeps the slots"})
    post("pipeline/resume")
    check(get("state")["control"]["stepSlots"]["total"] == 4 and len(get("state")["control"]["stepSlots"]["log"]) == 1, "pause and resume keep step slots and its log")
    r = post("say", {"text": "Set step slots to six."})
    check(r["understood"] and r["control"]["stepSlots"]["total"] == 6 and r["control"]["stepSlots"]["log"][-1]["why"] == "said: Set step slots to six" and "6" in r["say"],
          "voice: set step slots to six")
    post("say", {"text": "set step slots to 20"}, 400)
    check(get("state")["control"]["stepSlots"]["total"] == 6, "voice: outside the range is refused")
    t = post("add", {"title": "Slot T", "steps": ["one"]})["item"]
    post("send", {"id": t["id"], "to": "queued", "lane": "test"})
    post("pipeline/report", {"id": t["id"], "status": "building"})
    post("pipeline/report", {"id": t["id"], "steps": [{"id": t["steps"][0]["id"], "status": "running"}]})
    st = get("state")
    check(st["control"]["stepSlots"]["used"] == 5 and st["testControl"]["stepSlots"]["used"] == 5
          and any(x.get("lane") == "test" for x in st["control"]["stepSlots"]["slots"]),
          "a test-lane step run takes a slot too: one total across every build, the same on both brakes")
    check(BS.BuildStudioService().control()["stepSlots"]["total"] == 6, "build-studio@1 control() reads the same setting the route wrote")


def run_step_slots_order(mode: str) -> None:
    """Two builds at once share the step slots in line order (contract.json → pipelineControl.stepSlots.order): the
    first build in line gets slots first; the second starts a step only in a slot left over."""
    print(f"\nBuild Studio (step slots in line order, {mode})")
    fresh(mode)
    post("pipeline/cap", {"cap": 5})

    def build(title: str, files: list[str]) -> dict:
        it = post("add", {"title": title, "steps": [f"step {k}" for k in range(1, len(files) + 1)]})["item"]
        post("send", {"id": it["id"], "to": "queued"})
        post("pipeline/report", {"id": it["id"], "status": "building"})
        post("pipeline/report", {"id": it["id"], "steps": [{"id": st["id"], "status": "todo", "files": [f]} for st, f in zip(it["steps"], files)]})
        return get(f"item/{it['id']}")["item"]

    a = build("Order A", ["a/1.py", "a/2.py", "a/3.py"])
    b = build("Order B", ["b/1.py", "b/2.py", "b/3.py"])
    a1, a2, a3 = [x["id"] for x in a["steps"]]
    b1, b2, b3 = [x["id"] for x in b["steps"]]
    post("pipeline/step-slots", {"slots": 4})
    sl = BS.BuildStudioService().step_slots(b["id"])
    check(sl["free"] == 4 and sl["reserved"] == 3 and sl["freeFor"] == 1 and [x["id"] for x in sl["ahead"]] == [a["id"]] and sl["ahead"][0]["steps"] == [a1, a2, a3],
          "the second build may take only what the first leaves: 4 free, 3 kept for the first build's due steps, 1 for it")
    check(BS.BuildStudioService().step_slots(a["id"])["freeFor"] == 4 and BS.BuildStudioService().step_slots(a["id"])["ahead"] == [],
          "the first build in line has every free slot; nothing is ahead of it")
    r = post("pipeline/report", {"id": b["id"], "steps": [{"id": b1, "status": "running"}, {"id": b2, "status": "running"}]}, 409)
    check(M.SLOTS_AHEAD in r["detail"] and "'Order A' (3)" in r["detail"] and all(x["status"] == "todo" for x in get(f"item/{b['id']}")["item"]["steps"]),
          "the second build starting two steps with one left over is refused (409), naming the build ahead; nothing changes")
    check(post("pipeline/report", {"id": b["id"], "steps": [{"id": b1, "status": "running"}]})["item"]["steps"][0]["status"] == "running",
          "the second build starts a step in the slot left over")
    sl = BS.BuildStudioService().step_slots(b["id"])
    check(sl["free"] == 3 and sl["freeFor"] == 0, "now every free slot is kept for the first build")
    r = post("pipeline/report", {"id": b["id"], "steps": [{"id": b2, "status": "running"}]}, 409)
    check(M.SLOTS_AHEAD in r["detail"], "the second build waits while the first has due steps for every free slot")
    check(all(x["status"] == "running" for x in post("pipeline/report", {"id": a["id"], "steps": [{"id": x, "status": "running"} for x in (a1, a2, a3)]})["item"]["steps"]),
          "the first build takes its slots, never held by the later one")
    post("pipeline/report", {"id": a["id"], "steps": [{"id": a1, "status": "done", "result": "ok"}]})
    check(BS.BuildStudioService().step_slots(b["id"])["freeFor"] == 1 and post("pipeline/report", {"id": b["id"], "steps": [{"id": b2, "status": "running"}]})["item"]["steps"][1]["status"] == "running",
          "the first build has nothing more due: the slot it freed goes to the second build")
    # a step of the build ahead that waits on files keeps no slot
    c = build("Order C", ["c/1.py"])
    post("pipeline/report", {"id": a["id"], "steps": [{"id": a2, "status": "done"}]})
    post("pipeline/report", {"id": b["id"], "steps": [{"id": b3, "status": "todo", "files": ["a/3.py"]}]})
    check([w["step"] for w in M.step_waits(STORE.get().load(), b["id"], [b3])] == [b3], "the second build's due step waits on the first build's running step on a/3.py")
    sl = BS.BuildStudioService().step_slots(c["id"])
    check(sl["free"] == 1 and sl["reserved"] == 0 and sl["freeFor"] == 1 and sl["ahead"] == [],
          "a due step of a build ahead that waits on files keeps no slot: the third build may take the free one")
    post("recall", {"id": b["id"]})
    check(BS.BuildStudioService().step_slots(c["id"])["ahead"] == [], "a build ahead being stopped keeps no slots")


def run_step_slots_rows(mode: str) -> None:
    """What the slot badges read (state → control.stepSlots.slots): with two or more builds running, every row names its
    own build and step, never collapsed onto one build; a slot freeing up reads free, and refilling it with another
    build's step shows that build in it."""
    print(f"\nBuild Studio (step slot rows across builds, {mode})")
    fresh(mode)
    post("pipeline/cap", {"cap": 5})
    post("pipeline/step-slots", {"slots": 6})   # room for every due step: this checks what the rows say, not line order (run_step_slots_order)

    def build(title: str, n: int) -> dict:
        it = post("add", {"title": title, "steps": [f"{title} step {k}" for k in range(1, n + 1)]})["item"]
        post("send", {"id": it["id"], "to": "queued"})
        post("pipeline/report", {"id": it["id"], "status": "building"})
        post("pipeline/report", {"id": it["id"], "steps": [{"id": st["id"], "status": "todo", "files": [f"{it['id']}/{k}.py"]} for k, st in enumerate(it["steps"])]})
        return get(f"item/{it['id']}")["item"]

    def run(it: dict, k: int, status: str = "running") -> None:
        post("pipeline/report", {"id": it["id"], "steps": [{"id": it["steps"][k]["id"], "status": status, **({"result": "ok"} if status == "done" else {})}]})

    def busy() -> list[tuple]:
        rows = get("state")["control"]["stepSlots"]["slots"]
        return [("free",) if r.get("empty") else (r["id"], r["step"], r["n"], r["title"]) for r in rows]

    a, b = build("Rows A", 3), build("Rows B", 2)
    run(a, 0)
    run(b, 0)
    run(a, 1)
    rows = busy()
    check(rows == [(a["id"], a["steps"][0]["id"], 1, "Rows A"), (b["id"], b["steps"][0]["id"], 1, "Rows B"), (a["id"], a["steps"][1]["id"], 2, "Rows A")] + [("free",)] * 3,
          f"two builds running: each slot names its own build and step, oldest first, the rest free: {rows}")
    check(len({r[0] for r in rows if r != ("free",)}) == 2, "the busy slots are not collapsed onto one build")
    run(b, 0, "done")
    rows = busy()
    check(rows == [(a["id"], a["steps"][0]["id"], 1, "Rows A"), (a["id"], a["steps"][1]["id"], 2, "Rows A")] + [("free",)] * 4
          and get("state")["control"]["stepSlots"]["used"] == 2,
          f"a step finishing frees its slot: the others keep their own build and step, the rest read free: {rows}")
    c = build("Rows C", 2)
    run(c, 1)
    rows = busy()
    check(rows[2] == (c["id"], c["steps"][1]["id"], 2, "Rows C") and rows[3:] == [("free",)] * 3 and rows[:2] == [(a["id"], a["steps"][0]["id"], 1, "Rows A"), (a["id"], a["steps"][1]["id"], 2, "Rows A")],
          f"the freed slot refills with another build: it shows that build and its step, nothing left from the one before: {rows}")
    run(b, 1)
    run(a, 0, "done")
    rows = busy()
    check([r[0] for r in rows] == [a["id"], c["id"], b["id"]] + ["free"] * 3 and rows[2][2] == 2,
          f"a build that finished a step earlier comes back into a slot with its new step: {rows}")


def run_step_files(mode: str) -> None:
    """Never two step runs on the same file at once (contract.json → pipelineControl.stepFiles): the splitter fills a
    step's files after its build has started, so two running builds can share files; a step start on a file a running
    step lists (or a folder holding it) is refused, so is one on a file a build ahead of it is due to work on next;
    steps elsewhere, fileless steps and plain test builds go."""
    print(f"\nBuild Studio (step files, {mode})")
    fresh(mode)
    post("pipeline/cap", {"cap": 5})
    post("pipeline/step-slots", {"slots": 12})   # room for every build's due steps: this checks files, not slots (run_step_slots_order)

    def build(title: str, n: int) -> dict:
        it = post("add", {"title": title, "steps": [f"step {k}" for k in range(1, n + 1)]})["item"]
        post("send", {"id": it["id"], "to": "queued"})
        return it

    a, b = build("Files A", 2), build("Files B", 3)
    for it in (a, b):
        post("pipeline/report", {"id": it["id"], "status": "building"})
    a1, a2 = [x["id"] for x in a["steps"]]
    b1, b2, b3 = [x["id"] for x in b["steps"]]
    # the splitter's guesses, reported after both builds started (the build-level hold never saw them)
    post("pipeline/report", {"id": a["id"], "steps": [{"id": a1, "status": "todo", "files": ["plugins/p/"], "filesFrom": "splitter"},
                                                      {"id": a2, "status": "todo", "files": ["plugins/q/x.py"], "filesFrom": "splitter"}]})
    post("pipeline/report", {"id": b["id"], "steps": [{"id": b1, "status": "todo", "files": ["plugins/r/"], "filesFrom": "splitter"},
                                                      {"id": b2, "status": "todo", "files": ["plugins/p/y.py"], "filesFrom": "splitter"},
                                                      {"id": b3, "status": "todo", "files": ["plugins/s/"], "filesFrom": "splitter"}]})
    post("pipeline/report", {"id": a["id"], "steps": [{"id": a1, "status": "running"}]})
    r = post("pipeline/report", {"id": b["id"], "steps": [{"id": b2, "status": "running"}]}, 409)
    check(M.FILES_TAKEN in r["detail"] and "plugins/p/y.py" in r["detail"] and get(f"item/{b['id']}")["item"]["steps"][1]["status"] == "todo",
          "a step on a file inside a folder a running step of another build lists is refused (409), naming the file; nothing changes")
    w = BS.BuildStudioService().step_waits(b["id"], [b1, b2, b3])
    check([x["step"] for x in w] == [b2] and w[0]["waitingOn"][0]["id"] == a["id"] and w[0]["waitingOn"][0]["step"] == a1
          and w[0]["waitingOn"][0]["status"] == "running", "build-studio@1.step_waits names the step that waits, on what, and lets the others go")
    check(post("pipeline/report", {"id": b["id"], "steps": [{"id": b1, "status": "running"}]})["item"]["steps"][0]["status"] == "running",
          "a step on files nobody runs starts side by side with the other build's step")
    r = post("pipeline/report", {"id": a["id"], "steps": [{"id": a2, "status": "running", "files": ["plugins/r/z.py"]}]}, 409)
    check(M.FILES_TAKEN in r["detail"], "the build ahead waits too while a later build's step runs on its files (never two runs at once)")
    post("pipeline/report", {"id": a["id"], "steps": [{"id": a2, "status": "todo", "files": ["plugins/q/x.py"]}]})
    post("pipeline/report", {"id": a["id"], "steps": [{"id": a1, "status": "done", "result": "ok"}]})
    check(post("pipeline/report", {"id": b["id"], "steps": [{"id": b2, "status": "running"}]})["item"]["steps"][1]["status"] == "running",
          "the run on those files is over: the waiting step starts")
    # in order: a later build never jumps an earlier one that is due on the same files
    c = build("Files C", 1)
    post("pipeline/report", {"id": c["id"], "status": "building"})
    c1 = c["steps"][0]["id"]
    post("pipeline/report", {"id": c["id"], "steps": [{"id": c1, "status": "todo", "files": ["plugins/q/"], "filesFrom": "splitter"}]})
    r = post("pipeline/report", {"id": c["id"], "steps": [{"id": c1, "status": "running"}]}, 409)
    check("due first" in r["detail"] and "todo" in r["detail"] and M.step_waits(STORE.get().load(), c["id"], [c1])[0]["waitingOn"][0]["step"] == a2,
          "a later build's step waits for an earlier build's step that is due on the same files, even before that one runs")
    check(M.step_waits(STORE.get().load(), a["id"], [a2]) == [], "the earlier build's due step is never held by the later one waiting on it")
    post("pipeline/report", {"id": a["id"], "steps": [{"id": a2, "status": "running"}]})
    post("pipeline/report", {"id": a["id"], "steps": [{"id": a2, "status": "done"}]})
    check(post("pipeline/report", {"id": c["id"], "steps": [{"id": c1, "status": "running"}]})["item"]["steps"][0]["status"] == "running",
          "the earlier build's step on those files is done: the later one starts")
    # one start of two steps on one file in one report: the second waits
    d = build("Files D", 2)
    post("pipeline/report", {"id": d["id"], "status": "building"})
    d1, d2 = [x["id"] for x in d["steps"]]
    post("pipeline/report", {"id": d["id"], "steps": [{"id": d1, "status": "todo", "files": ["t/one.py"]}, {"id": d2, "status": "todo", "files": ["t/one.py"]}]})
    r = post("pipeline/report", {"id": d["id"], "steps": [{"id": d1, "status": "running"}, {"id": d2, "status": "running"}]}, 409)
    check(M.FILES_TAKEN in r["detail"] and get(f"item/{d['id']}")["item"]["status"] == "building" and all(x["status"] == "todo" for x in get(f"item/{d['id']}")["item"]["steps"]), "two steps on one file started in one report: refused whole")
    # fileless steps and plain test builds are never held
    e = build("Files E", 1)
    post("pipeline/report", {"id": e["id"], "status": "building"})
    check(post("pipeline/report", {"id": e["id"], "steps": [{"id": e["steps"][0]["id"], "status": "running"}]})["item"]["steps"][0]["status"] == "running",
          "a step that lists no files is never held")
    t = post("add", {"title": "Files T", "steps": [{"title": "s", "files": ["plugins/q/"]}]})["item"]
    post("send", {"id": t["id"], "to": "queued", "lane": "test"})
    post("pipeline/report", {"id": t["id"], "status": "building"})
    check(post("pipeline/report", {"id": t["id"], "steps": [{"id": t["steps"][0]["id"], "status": "running"}]})["item"]["steps"][0]["status"] == "running",
          "a plain test build never lands: it neither holds a file nor waits on one")
    check(M.CONTROL["stepFiles"]["description"] and "Never two step runs on the same file at once" in (HERE / "PIPELINE.md").read_text(),
          "the rule is in contract.json and PIPELINE.md")


def run_same_files(mode: str) -> None:
    """Two builds fighting over the same files (contract.json → pipelineControl.sameFiles): with two builds at once, a
    queued build that lists a file a running build lists is held, the next one that touches none of them goes past it
    (a later build touching the held one's files waits behind it), a start report for it is refused, and it starts the
    moment the build it waits on is over. Emergency sends, fileless builds and plain test builds are never held."""
    print(f"\nBuild Studio (same files, {mode})")
    fresh(mode)
    post("pipeline/cap", {"cap": 2, "why": "two side by side"})

    def plan(title: str, *files: list[str]) -> str:
        it = post("add", {"title": title, "steps": [{"title": f"step {n}", "files": f} for n, f in enumerate(files, 1)]})["item"]
        post("send", {"id": it["id"], "to": "queued"})
        return it["id"]

    a = plan("Same A", ["x/shared.py"], ["x/a.py"])
    b = plan("Same B", ["x/b.py", "x/shared.py"])
    c = plan("Same C", ["x/b.py"])
    d = plan("Same D", ["x/d.py"])
    check([x["id"] for x in get("pipeline/next?limit=5")["next"]] == [a, d],
          "two queued builds on one file are never handed out together: A and D go, B (A's file) and C (B's file) wait")
    held = get("state")["control"]["held"]
    check([h["id"] for h in held] == [b, c] and held[0]["waitingOn"][0]["id"] == a and held[0]["waitingOn"][0]["files"] == ["x/shared.py"]
          and held[1]["waitingOn"][0]["id"] == b and "same files as" in held[0]["why"],
          "the brake names each held build, what it waits on and which files")
    post("pipeline/report", {"id": a, "status": "building"})
    r = post("pipeline/report", {"id": b, "status": "building"}, 409)
    check("same files" in r["detail"] and "x/shared.py" in r["detail"], "a start report for a held build is refused, naming the file")
    st = get("state")["control"]
    check(st["room"] == 1 and st["startable"] == 1 and [x["id"] for x in get("pipeline/next?limit=5")["next"]] == [d],
          "a slot is free but the held build can't take it: D goes past it, startable counts only D")
    post("pipeline/report", {"id": d, "status": "building"})
    check(get("pipeline/next?limit=5")["next"] == [], "both slots taken")
    # a running build's files grow as it reports: what a step touched and a fix PR's touches hold too
    post("pipeline/report", {"id": d, "status": "fix-pr", "ci": {"state": "red"}, "fixPr": {"number": 901, "url": "u", "touches": ["x/e.py"]}})
    e = plan("Same E", ["x/e.py"])
    check(e in [h["id"] for h in get("state")["control"]["held"]], "a fix PR's touches hold its files too")
    post("pipeline/report", {"id": a, "status": "failed", "note": "over"})
    check([x["id"] for x in get("pipeline/next?limit=5")["next"]] == [b],
          "A is over: B keeps its place and is first again; C still waits behind B (same file), never jumps it")
    post("pipeline/report", {"id": b, "status": "building"})
    check([h["id"] for h in get("state")["control"]["held"]] == [c, e], "C now waits on running B, E on D's fix")
    # emergency sends and fileless builds are never held
    em = post("add", {"title": "Same emergency", "steps": [{"title": "s", "files": ["x/b.py"]}]})["item"]
    post("send", {"id": em["id"], "to": "queued", "emergency": True})
    check([x["id"] for x in get("pipeline/next?limit=5")["next"]] == [em["id"]], "an emergency send on a held file still starts in the emergency lane")
    post("pipeline/report", {"id": em["id"], "status": "building"})
    post("pipeline/report", {"id": d, "status": "failed"})
    post("pipeline/report", {"id": em["id"], "status": "failed"})
    nf = post("add", {"title": "Same fileless", "steps": ["no files listed"]})["item"]
    post("send", {"id": nf["id"], "to": "queued"})
    st = get("state")["control"]
    check([h["id"] for h in st["held"]] == [c] and [x["id"] for x in get("pipeline/next?limit=5")["next"]] == [e] and st["startable"] == 1,
          "D over: E goes; a build that lists no files is never held (it waits only for a slot); C still waits on B")
    # a plain test build never lands, so it neither holds a file nor is held by one
    t = post("add", {"title": "Same test", "steps": [{"title": "s", "files": ["x/b.py"]}]})["item"]
    post("send", {"id": t["id"], "to": "queued", "lane": "test"})
    check([x["id"] for x in get("pipeline/next?lane=test")["next"]] == [t["id"]] and get("state")["testControl"]["held"] == [],
          "a plain test build on a running build's file is not held (it never lands)")
    post("recall", {"id": t["id"], "to": "planned"})
    tl = post("add", {"title": "Same test land", "steps": [{"title": "s", "files": ["x/b.py"]}]})["item"]
    post("send", {"id": tl["id"], "to": "queued", "lane": "test", "land": True})
    check(get("pipeline/next?lane=test")["next"] == [] and get("state")["testControl"]["held"][0]["waitingOn"][0]["id"] == b,
          "a test build that lands is held by a live build on the same file, across lanes (they would fight on main)")
    post("pipeline/report", {"id": b, "status": "failed"})
    check([x["id"] for x in get("pipeline/next?lane=test")["next"]] == [tl["id"]] and [x["id"] for x in get("pipeline/next?limit=5")["next"]] == [c, e],
          "B over: the landing test build and C are both free again")
    post("pipeline/report", {"id": tl["id"], "status": "building"})
    r = post("pipeline/report", {"id": c, "status": "building"}, 409)
    check("Same test land" in r["detail"] and [x["id"] for x in get("pipeline/next?limit=5")["next"]] == [e, nf["id"]],
          "whichever starts first holds the file: C is refused and held behind the landing test build, E and the fileless one go")
    check(M.CONTROL["sameFiles"]["description"] and "fighting over the same files" in (HERE / "PIPELINE.md").read_text(),
          "the rule is in contract.json and PIPELINE.md")


def run_stop(mode: str) -> None:
    """Recall or stop a running build cleanly (contract.json → pipelineControl.stop): recall only asks; the build keeps
    its status and slot until the pipeline reports it stopped and cleared, then it is back with nothing left on it."""
    print(f"\nBuild Studio (recall a running build, {mode})")
    fresh(mode)
    a = post("add", {"title": "Stop A", "steps": [{"title": "one", "files": ["x/a.py"]}, "two"]})["item"]
    b = post("add", {"title": "Stop B", "steps": [{"title": "one", "files": ["x/a.py"]}]})["item"]
    for it in (a, b):
        post("send", {"id": it["id"], "to": "queued", **({"emergency": True} if it is a else {})})
    post("pipeline/report", {"id": a["id"], "status": "building"})
    s1 = get(f"item/{a['id']}")["item"]["steps"][0]["id"]
    post("pipeline/report", {"id": a["id"], "status": "fix-pr", "branch": f"claude/pv1-{a['id']}", "pr": {"number": 41, "url": "u"}, "ci": {"state": "red"},
                             "steps": [{"id": s1, "status": "done", "result": "ok", "files": ["x/a.py"]}], "fixPr": {"number": 42, "url": "u", "touches": ["x/a.py"]}})
    check(get(f"item/{a['id']}")["item"]["canStop"] and get("pipeline/next")["next"] == [] and get("state")["control"]["held"][0]["id"] == b["id"],
          "a running build may be stopped (canStop); B is held on its file")
    r = post("recall", {"id": a["id"], "why": "wrong plan"})
    it = r["item"]
    check(it["status"] == "fix-pr" and it["stop"]["to"] == "planned" and it["stop"]["from"] == "fix-pr" and it["stop"]["why"] == "wrong plan" and not it["canStop"]
          and it["build"]["pr"]["number"] == 41 and "Stopping" in r["say"], "recall on a running build only asks: status, PR and slot kept, stop recorded")
    check(get("state")["control"]["active"] == 1 and get("pipeline/next")["next"] == [], "while it stops it holds its slot and its files: nothing starts on them")
    check(any(x["id"] == a["id"] and x.get("stop") for x in BS.BuildStudioService().running()), "the pipeline sees the stop on the running build")
    post("recall", {"id": a["id"]}, 409)
    for st in ("testing", "built", "building"):
        post("pipeline/report", {"id": a["id"], "status": st}, 409)
    post("pipeline/report", {"id": a["id"], "status": "pending"}, 409)
    check(get(f"item/{a['id']}")["item"]["status"] == "fix-pr", "while stopping, the pipeline may only report it stopped (to where asked) or failed")
    r = post("pipeline/report", {"id": a["id"], "status": "planned", "note": "stopped and cleared",
                                 "stopped": {"stoppedRuns": ["axf-pv1-x-s1"], "closed": ["PR #41", "PR #42"], "removed": ["claude/pv1-x"]}})
    it = r["item"]
    check(it["status"] == "planned" and not it.get("stop") and not it["sentAt"] and not it["startedAt"] and not it.get("pr")
          and all(st["status"] == "todo" and not st["done"] and not st["result"] for st in it["steps"])
          and set(it["build"]) == {"stopped"} and it["build"]["stopped"]["pr"] == 41 and it["build"]["stopped"]["fixPrs"] == [42]
          and it["build"]["stopped"]["closed"] == ["PR #41", "PR #42"] and it["build"]["stopped"]["from"] == "fix-pr",
          "stopped: back to planned with every step to do, its PR, CI and fix PRs cleared, kept once in build.stopped")
    check(get("state")["control"]["active"] == 0 and [x["id"] for x in get("pipeline/next")["next"]] == [b["id"]], "the slot and its files are free: B goes")
    check(it["history"][-1]["from"] == "fix-pr" and it["history"][-1]["to"] == "planned", "the move is in the history")
    # to pending, a failed report while stopping, never while landing
    post("pipeline/report", {"id": b["id"], "status": "building"})
    r = post("say", {"text": "stop Stop B to pending"})
    check(r["understood"] and r["item"]["stop"]["to"] == "pending" and r["item"]["status"] == "building", "voice: stop X to pending asks the stop")
    r = post("pipeline/report", {"id": b["id"], "status": "pending"})
    check(r["item"]["status"] == "pending" and r["item"]["steps"][0]["status"] == "todo", "stopped to pending: ready to queue again")
    post("send", {"id": b["id"], "to": "queued"})
    post("pipeline/report", {"id": b["id"], "status": "building"})
    post("recall", {"id": b["id"]})
    r = post("pipeline/report", {"id": b["id"], "status": "failed", "note": "gave up"})
    check(r["item"]["status"] == "failed" and not r["item"].get("stop"), "failed while stopping: over, the stop is dropped")
    post("recall", {"id": b["id"]})
    post("send", {"id": b["id"], "to": "queued"})
    for st in ("building", "built", "landing"):
        post("pipeline/report", {"id": b["id"], "status": st})
    r = post("recall", {"id": b["id"]}, 409)
    check("merged into main" in r["detail"] and not get(f"item/{b['id']}")["item"].get("stop"), "landing: the merge is under way, recall is refused")
    # a test build: its run ends recalled
    t = post("add", {"title": "Stop T", "steps": ["one"]})["item"]
    post("send", {"id": t["id"], "to": "queued", "lane": "test"})
    post("pipeline/report", {"id": t["id"], "status": "building"})
    post("recall", {"id": t["id"]})
    r = post("pipeline/report", {"id": t["id"], "status": "planned", "note": "stopped"})
    run = get(f"test-log/{t['id']}-r1")
    run = run.get("run", run)
    check(r["item"]["status"] == "planned" and r["item"]["lane"] == "" and run["state"] == "recalled", "a stopped test build: its test-log run ends recalled")


def run_emergency_lane(mode: str) -> None:
    """An emergency send while every slot is full runs in the emergency lane right away (contract.json →
    pipelineControl.emergency): one extra slot past builds at once, for emergency sends only; plain builds still wait,
    pause still stops it, and the slot frees when the build is over."""
    print(f"\nBuild Studio (emergency lane, {mode})")
    fresh(mode)
    ids = []
    for t in ("Lane A", "Lane B", "Lane C"):
        it = post("add", {"title": t, "steps": ["one"]})["item"]
        post("send", {"id": it["id"], "to": "queued"})
        ids.append(it["id"])
    a, b, c = ids
    for i in (a, b):
        post("pipeline/report", {"id": i, "status": "building"})
    st = get("state")["control"]
    check(st["room"] == 0 and st["emergencySlots"] == M.EMERGENCY_SLOTS == 1 and st["emergencyRoom"] == 1 and st["startable"] == 0,
          "every slot full: no room, the emergency lane has one slot, nothing plain may start")
    check(get("pipeline/next?limit=5")["next"] == [], "full: a plain queued build is not handed out")
    e = post("add", {"title": "Lane emergency", "steps": ["one"]})["item"]
    post("send", {"id": e["id"], "to": "queued", "emergency": True})
    st = get("state")["control"]
    check(st["startable"] == 1 and [x["id"] for x in get("pipeline/next?limit=5")["next"]] == [e["id"]],
          "emergency send while every slot is full: handed out at once, ahead of the waiting build")
    check([x["id"] for x in BS.BuildStudioService().next(5)] == [e["id"]], "build-studio@1 next() hands out the same")
    r = post("pipeline/report", {"id": e["id"], "status": "building"})["item"]
    check(r["status"] == "building" and r["emergencyLane"], "the emergency build starts in the emergency lane")
    st = get("state")["control"]
    check(st["active"] == 3 and st["emergencyActive"] == 1 and st["emergencyRoom"] == 0 and st["startable"] == 0,
          "the emergency lane's slot is taken: three run with builds at once at 2")
    r = post("pipeline/report", {"id": c, "status": "building"}, 409)
    check("full" in r["detail"], "a plain build never takes the emergency lane")
    e2 = post("add", {"title": "Lane emergency two", "steps": ["one"]})["item"]
    post("send", {"id": e2["id"], "to": "queued", "emergency": True})
    check(get("pipeline/next?limit=5")["next"] == [] and "full" in post("pipeline/report", {"id": e2["id"], "status": "building"}, 409)["detail"],
          "a second emergency waits while the emergency lane is taken")
    post("pipeline/report", {"id": e["id"], "status": "failed", "note": "done with it"})
    check(not get(f"item/{e['id']}")["item"]["emergencyLane"] and get("state")["control"]["emergencyRoom"] == 1,
          "over: the build leaves the emergency lane and frees its slot")
    post("pipeline/pause", {"why": "emergency lane"})
    check(get("state")["control"]["startable"] == 0 and get("pipeline/next")["next"] == [], "pause still stops an emergency start")
    post("pipeline/resume")
    check([x["id"] for x in get("pipeline/next?limit=5")["next"]] == [e2["id"]], "resumed: the waiting emergency goes first")
    post("pipeline/report", {"id": a, "status": "failed"})
    r = post("pipeline/report", {"id": e2["id"], "status": "building"})["item"]
    check(r["status"] == "building" and not r["emergencyLane"], "with room under builds at once an emergency takes a plain slot")
    check(M.CONTROL["emergency"]["slots"] == M.EMERGENCY_SLOTS and "emergency lane" in (HERE / "PIPELINE.md").read_text(),
          "the emergency lane's slots come from contract.json")


def run_test_lane(mode: str) -> None:
    """The test lane (contract.json → lanes): its own queue, pause and slot, separate from the live line; a test build is
    over at built (frees its slot by itself, never lands); every run is a row in the test log with every report on it."""
    print(f"\nBuild Studio (test lane, {mode})")
    fresh(mode)
    post("pipeline/cap", {"cap": 1, "why": "the live line holds one"})
    live = post("add", {"title": "Live build", "steps": ["one"]})["item"]
    live2 = post("add", {"title": "Live build two", "steps": ["one"]})["item"]
    post("send", {"id": live["id"], "to": "queued"})
    post("send", {"id": live2["id"], "to": "queued"})
    post("pipeline/report", {"id": live["id"], "status": "building"})
    check(get("state")["control"]["room"] == 0, "test lane: the live line is full (cap 1, one live build holds it)")
    t1 = post("add", {"title": "Test build one", "steps": ["first", "second"]})["item"]
    t2 = post("add", {"title": "Test build two", "steps": ["only"]})["item"]
    post("send", {"id": t1["id"], "to": "pending", "lane": "test"}, 400)
    post("send", {"id": t1["id"], "to": "queued", "lane": "nowhere"}, 400)
    r = post("send", {"id": t1["id"], "to": "queued", "lane": "test"})
    check(r["item"]["status"] == "queued" and r["item"]["lane"] == "test" and r["item"]["testRun"] == f"{t1['id']}-r1" and r["say"].startswith("Sent to the test lane"),
          "send {to: queued, lane: test} queues it in the test lane and starts its first test run")
    post("send", {"id": t2["id"], "to": "queued", "lane": "test"})
    st = get("state")
    check(st["queue"] == [live2["id"]] and st["testQueue"] == [t1["id"], t2["id"]], "the live queue and the test lane's queue never share a build")
    check(get("pipeline/next?limit=5")["next"] == [] and [x["id"] for x in get("pipeline/next?limit=5&lane=test")["next"]] == [t1["id"]],
          "live next hands out nothing (full); the test lane hands out its head, one slot of its own")
    tc = st["testControl"]
    check(tc["lane"] == "test" and tc["cap"] == M.TEST_CAP == 1 and tc["room"] == 1 and st["control"]["cap"] == 1 and st["control"]["active"] == 1,
          "the test lane's slot is its own (cap from contract.json), never the live cap")
    check(c.get(f"{API}/pipeline/next?lane=nowhere").status_code == 400, "an unknown lane is refused, never read as the live one")
    svc = BS.BuildStudioService()
    check([x["id"] for x in svc.next(5, lane="test")] == [t1["id"]] and svc.next(5) == [] and svc.control(lane="test")["room"] == 1,
          "build-studio@1 next / control take the lane too")
    post("pipeline/report", {"id": t1["id"], "status": "splitting", "note": "split into 1 group"})
    post("pipeline/report", {"id": t1["id"], "status": "building", "note": "split into 1 group"})
    check(get("state")["control"]["active"] == 1 and get("state")["testControl"]["active"] == 1, "a test build running takes the test slot, not a live one")
    r = post("pipeline/report", {"id": t2["id"], "status": "building"}, 409)
    check("test lane is full" in r["detail"], "the test lane's own cap: a second test build waits")
    check([x["id"] for x in get("pipeline/running?lane=test")["running"]] == [t1["id"]] and [x["id"] for x in get("pipeline/running")["running"]] == [live["id"]],
          "pipeline/running lists one lane's builds only")
    p = post("pipeline/pause", {"why": "test lane only", "lane": "test"})["control"]
    check(p["lane"] == "test" and p["paused"] and not get("state")["control"]["paused"], "pausing the test lane never pauses the live line")
    check(post("say", {"text": "resume the test lane"})["control"]["paused"] is False and not get("state")["testControl"]["paused"], "voice: resume the test lane")
    sid = t1["steps"][0]["id"]
    post("pipeline/report", {"id": t1["id"], "steps": [{"id": sid, "status": "done", "result": "changed a.py", "files": ["a.py"]}]})
    post("pipeline/report", {"id": t1["id"], "status": "testing", "branch": "claude/t1", "pr": {"number": 501, "url": "https://github.com/o/r/pull/501", "state": "open"}})
    post("pipeline/report", {"id": t1["id"], "status": "fix-pr", "ci": {"state": "red", "url": "u"}, "fixPr": {"number": 502, "url": "u2", "touches": ["a.py"]}})
    post("pipeline/report", {"id": t1["id"], "status": "testing", "fixPr": {"number": 502, "url": "u2", "touches": ["a.py"], "state": "merged"}})
    r = post("pipeline/report", {"id": t1["id"], "status": "built", "ci": {"state": "green"}, "note": "CI green"})
    check(r["item"]["status"] == "built" and r["item"]["finishedAt"] and not r["item"]["testRun"], "a test build is over at built")
    tc = get("state")["testControl"]
    check(tc["active"] == 0 and tc["room"] == 1 and [x["id"] for x in get("pipeline/next?lane=test")["next"]] == [t2["id"]]
          and get("pipeline/running?lane=test")["running"] == [],
          "a built test build frees the test lane's slot by itself: the next test build may start")
    r = post("pipeline/report", {"id": t1["id"], "status": "landing"}, 409)
    check("never lands" in r["detail"], "a test build never lands on main (landing is refused)")
    check(get("state")["control"]["active"] == 1 and get("state")["queue"] == [live2["id"]], "the live line never moved while the test lane ran")
    log = get("test-log")
    check(log["total"] == 2 and {x["build"] for x in log["rows"]} == {t1["id"], t2["id"]}, "the test log has one run per test build sent")
    run = get(f"test-log/{t1['id']}-r1")["run"]
    kinds = [e["kind"] for e in run["events"]]
    check(run["$axf"] == M.TEST_LOG_SCHEMA and run["state"] == "built" and run["startedBy"] == "Brett" and run["finishedAt"] and run["steps"] == 2,
          "the run row: who sent it, when it started and ended, how it ended (built)")
    check(kinds[0] == "sent" and kinds.count("status") == 6 and "step" in kinds and "pr" in kinds and kinds.count("ci") == 2 and kinds.count("fix") == 2,
          f"every report is recorded: sent, each status move, the step, the PR, both CI reads, the fix PR opened and merged ({kinds})")
    last = run["events"][-1]
    check(last["kind"] == "status" and last["data"] == {"from": "testing", "to": "built"} and run["events"][-2]["kind"] == "ci",
          "a report that ends the run records its CI first, then the move to built")
    check(c.get(f"{API}/test-log/nothing-here").status_code == 404, "an unknown run is a 404")
    # the live build is never in the log
    post("pipeline/report", {"id": live["id"], "status": "testing"})
    check(get("test-log")["total"] == 2 and not any(x["build"] == live["id"] for x in get("test-log")["rows"]), "a live build's reports are never in the test log")
    # re-plan a built test build and send it again: a second run
    it = get(f"item/{t1['id']}")["item"]
    check(it["next"] == ["planned"], "a built test build can be re-planned")
    r = post("recall", {"id": t1["id"]})
    check(r["item"]["status"] == "planned" and r["item"]["lane"] == "", "re-planned: it leaves the test lane")
    r = post("say", {"text": "send test build one to the test lane"})
    check(r.get("understood") and r["item"]["lane"] == "test" and r["item"]["testRun"] == f"{t1['id']}-r2", "voice: send X to the test lane (a second run, its own row)")
    r = post("recall", {"id": t1["id"]})
    run2 = get(f"test-log/{t1['id']}-r2")["run"]
    check(run2["state"] == "recalled" and [e["kind"] for e in run2["events"]] == ["sent", "recalled"] and get(f"test-log/{t1['id']}-r1")["run"]["state"] == "built",
          "recalled before it started: the run ends recalled; the first run is untouched")
    check([x["id"] for x in get("test-log?build=" + t1["id"])["rows"]] == [f"{t1['id']}-r2", f"{t1['id']}-r1"] and get("test-log?state=built")["total"] == 1,
          "the test log filters by build and state, newest first")
    post("send", {"id": t2["id"], "to": "queued"}, 409)
    post("pipeline/report", {"id": t2["id"], "status": "building"})
    r = post("pipeline/report", {"id": t2["id"], "status": "failed", "note": "a step failed"})
    check(get(f"test-log/{t2['id']}-r1")["run"]["state"] == "failed" and get("state")["testControl"]["room"] == 1, "a failed test build ends its run failed and frees the slot")
    # the happy-path drill: land: true lets a test build land (it holds its slot through built and landing)
    t3 = post("add", {"title": "Drill build", "steps": ["only"]})["item"]
    post("send", {"id": t3["id"], "to": "queued", "land": True}, 400)
    r = post("send", {"id": t3["id"], "to": "queued", "lane": "test", "land": True})
    check(r["item"]["testLand"] and r["say"].startswith("Sent to the test lane to land.") and get(f"test-log/{t3['id']}-r1")["run"]["events"][0]["data"]["land"] is True,
          "send {lane: test, land: true}: marked to land, and the run says so")
    for s in ("building", "testing", "built"):
        post("pipeline/report", {"id": t3["id"], "status": s})
    check(get("state")["testControl"]["active"] == 1 and get(f"item/{t3['id']}")["item"]["next"] != ["planned"],
          "a test build sent to land is not over at built: it keeps the slot")
    post("pipeline/report", {"id": t3["id"], "status": "landing"})
    r = post("pipeline/report", {"id": t3["id"], "status": "landed", "merged": {"sha": "abc"}, "pr": {"number": 7, "state": "merged"}})
    run3 = get(f"test-log/{t3['id']}-r1")["run"]
    check(r["item"]["status"] == "landed" and r["item"]["finishedAt"] and get("state")["testControl"]["active"] == 0 and run3["state"] == "landed"
          and "merged" in [e["kind"] for e in run3["events"]], "it lands: over at landed, the slot is free, the run ends landed with the merge")
    post("recall", {"id": t3["id"]})
    r = post("say", {"text": "send drill build to the test lane and land it"})
    check(r.get("understood") and r["item"]["testLand"] and r["item"]["testRun"] == f"{t3['id']}-r2", "voice: send X to the test lane and land it (a second run)")
    check(not post("recall", {"id": t3["id"]})["item"]["testLand"], "re-planned: the land mark goes with the lane")
    if mode == "cutover":
        rows = data.get("/v1/rows/build_studio_test_log", headers={"authorization": "Bearer t"}).json()
        got = {r["id"]: r.get("state") for r in rows.get("rows") or rows.get("items") or []}
        check(got.get(f"{t1['id']}-r1") == "built" and got.get(f"{t2['id']}-r1") == "failed", f"cutover: the test log is rows of the axf-data table build_studio_test_log ({got})")
    doc = (HERE / "PIPELINE.md").read_text()
    check("## 5. The test lane" in doc and "test-log" in doc and "lane=test" in doc, "PIPELINE.md documents the test lane, its routes and the test log")


def run_brake_ui() -> None:
    """The brake reachable from the page (spec: the brake lives in Build Studio): the Orchestrator toolbar asset has the
    Pause the pipeline toggle, its handler flips pause / resume through the real routes, the page publishes its checked
    state, the banner shows who paused and why with the caps, and the same is a console-control / voice action."""
    print("\nBuild Studio (brake in the page)")
    tb = json.loads((HERE / "assets/toolbar/build-studio-orchestrator.json").read_text())
    items = [i for g in tb["data"]["groups"] for i in g["items"]]
    top = max(items, key=lambda i: i.get("priority", 0))
    check(top["id"] == "pipeline-pause" and top["action"] == "handler:build-studio.pipeline-brake" and top["checked"] == "state:pipelinePaused",
          "Orchestrator toolbar: Pause the pipeline is its highest-priority item (stays out of More on a phone), checked while paused")
    web = {f: (HERE / "web" / f).read_text() for f in ("api.ts", "page.tsx", "index.tsx", "orchestrator.tsx")}
    check("op('pipeline/pause'" in web["api.ts"] and "op('pipeline/resume'" in web["api.ts"] and "control?.paused ? resumePipeline() : pausePipeline()" in web["api.ts"],
          "the toggle calls the server's pipeline/pause and pipeline/resume routes (the same brake next() and reports obey)")
    check("'build-studio.pipeline-brake': () => void toggleBrake()" in web["page.tsx"] and "pipelinePaused: !!s.state?.control?.paused" in web["page.tsx"],
          "the page wires the toolbar handler and publishes pipelinePaused for its checked state")
    check("'build-studio.pipeline-pause'" in web["index.tsx"] and "'build-studio.pipeline-resume'" in web["index.tsx"],
          "pause / resume are console-control actions (REST, MCP, voice, Ctrl+K)")
    o = web["orchestrator.tsx"]
    check("brake.paused" in o and "brake.why" in o and "brake.by" in o and "brake.cap" in o and "brake.fixCap" in o and "brake.room" in o,
          "the Orchestrator banner shows the brake: who paused, when and why, or how many run of the cap, and the fix cap")
    st = get("state")
    idx, orch = web["index.tsx"], web["orchestrator.tsx"]
    act = idx[idx.index("'build-studio.builds-at-once'"):][:600]
    tgt = orch[orch.index("setting:build-studio.builds-at-once"):][:1200]
    check("setBuildsAtOnce(" in act and "set: (value)" in tgt and "setBuildsAtOnce(v)" in tgt and "onChange={(v) => void setBuildsAtOnce(v)}" in orch
          and "getStore().state?.control?.cap" in tgt,
          "the command (action and control target) and the Build Studio picker change the same setting (setBuildsAtOnce → pipeline/cap) and read it back from the brake")
    check("op('pipeline/cap'" in web["api.ts"] and "'build-studio.builds-at-once'" in web["index.tsx"] and "setting:build-studio.builds-at-once" in o and "brake.capLog" in o,
          "builds at once: the page's picker, a console-control target and action, through the server's pipeline/cap")
    act = idx[idx.index("'build-studio.step-slots'"):][:600]
    tgt = orch[orch.index("setting:build-studio.step-slots"):][:1200]
    check("setStepSlots(" in act and "setStepSlots(v)" in tgt and "onChange={(v) => void setStepSlots(v)}" in orch and "getStore().state?.control?.stepSlots?.total" in tgt
          and "op('pipeline/step-slots'" in web["api.ts"] and "slots.used} used of ${slots.total}" in orch and "slots.slots.map" in orch,
          "step slots: the picker, a console-control target and action through pipeline/step-slots; the page shows slots used of the total and what is in each")
    check(isinstance(st.get("control"), dict) and {"paused", "why", "by", "at", "cap", "capMin", "capMax", "capDefault", "capLog", "fixCap", "room", "stepSlots"} <= set(st["control"]),
          "GET state carries control with every field the banner reads")


def run_time_cap_ui() -> None:
    """The step time cap and loop check on the page: pickers beside step slots that are console-control settings, the
    actions and the step's menu (Kill it / Keep going), the row's Over time / Stuck in a loop marks, all through the
    same server routes; the commands are MCP tools (plugin.json)."""
    print("\nBuild Studio (step time cap + loop check in the page)")
    web = {f: (HERE / "web" / f).read_text() for f in ("api.ts", "index.tsx", "orchestrator.tsx", "steps.tsx", "steprows.ts", "ctxmenu.tsx")}
    o, idx = web["orchestrator.tsx"], web["index.tsx"]
    check("op('pipeline/step-cap'" in web["api.ts"] and "op('pipeline/loop-check'" in web["api.ts"] and "op('step-kill'" in web["api.ts"] and "op('step-keep'" in web["api.ts"],
          "the page's ops are the server's routes (pipeline/step-cap, pipeline/loop-check, step-kill, step-keep)")
    check(o.index("<StepSlots slots=") < o.index("<StepTimeCap cap=") and "setting:build-studio.step-time-cap" in o and "setting:build-studio.loop-" in o
          and "onChange={(v) => void setStepCap(v)}" in o and "onChange={(v) => void setLoopCheck(k, v)}" in o and "kind: 'setting'" in o[o.index("StepTimeCap({"):],
          "Step time cap sits right after step slots; it and the loop limits are console-control settings (the Customize picker lists them)")
    for a in ("build-studio.step-cap", "build-studio.loop-check", "build-studio.step-kill", "build-studio.step-keep"):
        check(f"'{a}'" in idx, f"{a} is a console-control action (REST, MCP, voice, Ctrl+K)")
    m = web["ctxmenu.tsx"]
    check("act('step-kill', it.id, st.id)" in m and "act('step-keep', it.id, st.id)" in m and "st.status === 'running' && !st.kill" in m,
          "the step's right-click menu has Kill it (running) and Keep going (over the cap) in a This run submenu")
    check("runMarks(" in web["steprows.ts"] and "Over time" in web["steprows.ts"] and "Stuck in a loop" in web["steprows.ts"] and "capMin" in web["steps.tsx"]
          and "<RunMarks " in web["steps.tsx"], "a step's row shows Over time (how long of the cap) and Stuck in a loop (what it repeated)")
    cmds = {c["route"] for c in json.loads((HERE / "plugin.json").read_text())["commands"]["items"]}
    check({"POST /pipeline/step-cap", "POST /pipeline/loop-check", "POST /step-kill", "POST /step-keep", "POST /pipeline/time-check", "GET /pipeline/kills"} <= cmds,
          "every new route is a command (MCP tool, REST, axf CLI)")
    ct = M.CONTRACT["pipelineControl"]
    check(ct["stepCap"]["default"] == 30 and ct["stepCap"]["default"] in ct["stepCap"]["choices"] and all(ct["loopCheck"][k]["default"] in ct["loopCheck"][k]["choices"] for k in M.LOOP_KEYS),
          "contract.json: the cap is 30 min by default and every default is one of its picker's choices")


def run_type_app_ui() -> None:
    """Type and App on the Plans tab: pickers on the new-plan row and in the editor, toolbar filters that combine, and a
    console-control action for every one of them (Build Studio rule: every action is a command)."""
    print("\nBuild Studio (Type and App on the Plans tab)")
    tb = json.loads((HERE / "assets/toolbar/build-studio-plans.json").read_text())
    groups = {g["id"]: g for g in tb["data"]["groups"]}
    types = [t["id"] for t in M.CONTRACT["types"]["list"]]
    toggles = {i["action"]: i["checked"] for i in groups.get("type", {}).get("items", [])}
    check(toggles == {f"build-studio.filter-type:{t}": f"state:filter.type.{t}" for t in types},
          "Plans toolbar: one Type toggle per type in contract.json, each a console action, pressed from the page state")
    check(groups.get("app", {}).get("provider") == "build-studio.apps" and groups["app"].get("items") == [],
          "Plans toolbar: the App toggles are a live list (the app list), not a fixed set")
    clear = (groups.get("filtered", {}).get("items") or [{}])[0]
    check(clear.get("action") == "build-studio.filter-clear" and clear.get("enabledWhen") == "planFiltered", "Plans toolbar: one button clears both filters, enabled only while one narrows the grid")
    web = {f: (HERE / "web" / f).read_text() for f in ("api.ts", "page.tsx", "index.tsx", "plans.tsx", "ctxmenu.tsx")}
    check("(!f.type.length || f.type.includes(it.type || NONE)) && (!f.app.length || f.app.includes(it.app || NONE))" in web["api.ts"],
          "the two filters combine (a plan must pass both; an empty one passes everything; none = not set)")
    check("shownPlans(items, s.filters.plans, s.planFilter)" in web["plans.tsx"] and "rt.registerAppMenuProvider(APPS_PROVIDER" in web["plans.tsx"]
          and "export const APPS_PROVIDER = 'build-studio.apps'" in web["plans.tsx"] and "checked: `state:filter.app.${a.id}`" in web["plans.tsx"],
          "the grid applies both filters, and the page feeds the toolbar's App list from the app list")
    check("type: Object.fromEntries(" in web["page.tsx"] and "app: Object.fromEntries(" in web["page.tsx"] and "planFiltered:" in web["page.tsx"],
          "the page publishes filter.type, filter.app and planFiltered for the toolbar")
    new_plan = web["plans.tsx"].split("export function NewPlan()")[1].split("export function TypePicker")[0]
    editor = web["plans.tsx"].split("export function PlanEditor(")[1].split("export function Steps(")[0]
    check(all("<TypePicker" in x and "<AppPicker" in x for x in (new_plan, editor)) and "addPlan({ title: t, ...(type ? { type } : {}), ...(app ? { app } : {}) })" in new_plan
          and "editPlan(it.id, { type: v })" in editor and "editPlan(it.id, { app: v })" in editor,
          "new plan and the plan editor both carry the Type and App pickers, saved through add / edit")
    for a in ("build-studio.type", "build-studio.app", "build-studio.filter-type", "build-studio.filter-app", "build-studio.filter-clear"):
        check(f"actions.register('{a}'," in web["index.tsx"], f"{a} is a console-control action (REST, MCP, voice, Ctrl+K)")
    check("act('type', it.id, t.id)" in web["ctxmenu.tsx"] and "act('app', it.id, a.id)" in web["ctxmenu.tsx"] and "act(`filter-${dim}`, o.id)" in web["ctxmenu.tsx"],
          "the right-click menu sets a plan's type and app and offers the same filters")
    # the routes the pickers call: a picked type and app are kept, a blank one is worked out, and the list a filter reads carries both
    it = post("add", {"title": "Share sheet crashes", "type": "feature", "app": "Media Drop"})["item"]
    check(it["type"] == "feature" and it["app"] == "media-drop", "add keeps the picked type and app (the app as its slug)")
    it = post("edit", {"id": it["id"], "patch": {"type": "fix", "app": ""}})["item"]
    check(it["type"] == "fix" and it["app"] == "", "edit changes the type and clears the app")
    row = next(x for x in get("state")["items"] if x["id"] == it["id"])
    check(row["type"] == "fix" and row["app"] == "" and isinstance(get("state").get("apps"), list), "state carries type and app on every plan, and the app list the pickers offer")
    post("remove", {"id": it["id"]})


def run_by_app_ui() -> None:
    """The Plans tab's By app view: a toolbar toggle, the apps as rows that open to their plans and builds with counts by
    status, Add feature on every app row, and a console-control action for each of them."""
    print("\nBuild Studio (By app on the Plans tab)")
    tb = json.loads((HERE / "assets/toolbar/build-studio-plans.json").read_text())
    view = {i["id"]: i for g in tb["data"]["groups"] if g["id"] == "view" for i in g["items"]}
    check(view.get("by-app", {}).get("action") == "build-studio.by-app" and view["by-app"].get("checked") == "state:byApp",
          "Plans toolbar: By app is a toggle, a console action, pressed from the page state")
    web = {f: (HERE / "web" / f).read_text() for f in ("api.ts", "page.tsx", "index.tsx", "plans.tsx", "ctxmenu.tsx", "byapp.tsx")}
    check("byApp: s.byApp" in web["page.tsx"] and "{s.byApp ? <ByApp narrowed={narrowed} /> :" in web["plans.tsx"],
          "the page publishes byApp, and the Plans tab swaps its grid for the apps while it is on")
    check("build-studio.plans.byApp" in web["api.ts"] and "build-studio.plans.appsOpen" in web["api.ts"], "the toggle and the open app rows are remembered")
    check("plans: mine.filter((it) => it.stage === 'plan'), builds: mine.filter((it) => it.stage !== 'plan'), counts" in web["api.ts"]
          and "items.some((it) => !it.app) ? [{ id: NONE, name: 'No app yet' }]" in web["api.ts"],
          "every app carries its plans, its builds and its counts by status; plans with no app get their own row")
    check("expanded={s.appsOpen} onToggleExpand={(id) => toggleAppOpen(id)} renderDetail={(r) => <AppDetail app={r} />}" in web["byapp.tsx"]
          and "expanded={s.expanded} onToggleExpand=" in (HERE / "web/orchestrator.tsx").read_text(),
          "an app row opens the way a build's row does in the Orchestrator (the framework grid's expandable rows)")
    check('<AppItems title="Plans" items={app.plans}' in web["byapp.tsx"] and '<AppItems title="Builds" items={app.builds}' in web["byapp.tsx"] and "countText(r.counts" in web["byapp.tsx"],
          "under an app: its plans, then its builds; on its row: the counts by status")
    check("addFeature(r.id); }}>Add feature</Button>" in web["byapp.tsx"] and "rowCtx={(r) => ({ target: 'bs-app', payload: r.id })}" in web["byapp.tsx"]
          and "item('add-feature', 'Add feature', 'plus', act('add-feature', id))" in web["ctxmenu.tsx"],
          "Add feature is on every app row and in its right-click menu")
    check("new CustomEvent('build-studio:new-plan', { detail: { type: 'feature', app } })" in web["api.ts"] and "setType(d.type ?? ''); setApp(d.app ?? '');" in web["plans.tsx"]
          and "addPlan({ title: title.trim(), type: 'feature', ...(app ? { app } : {}) })" in web["api.ts"],
          "Add feature opens the new-plan row with the app (and the type feature) preset; with a title it makes the plan at once")
    for a in ("build-studio.by-app", "build-studio.app-open", "build-studio.add-feature"):
        check(f"actions.register('{a}'," in web["index.tsx"], f"{a} is a console-control action (REST, MCP, voice, Ctrl+K)")
    # what Add feature sends: a feature for that app, listed under it by the state the view reads
    it = post("add", {"title": "Share to a contact", "type": "feature", "app": "media-drop"})["item"]
    st = get("state")
    row = next(x for x in st["items"] if x["id"] == it["id"])
    check(row["type"] == "feature" and row["app"] == "media-drop" and row["stage"] == "plan" and any(a["id"] == "media-drop" for a in st["apps"]),
          "a feature added for an app is a planned plan under that app in the state the view groups")
    post("remove", {"id": it["id"]})


def run_type_app_commands() -> None:
    """Every Type / App control is a command: the console-control actions, the add and edit commands MCP and REST call
    (build-studio_add, build-studio_edit) and the spoken sentences."""
    print("\nBuild Studio (Type, App and By app as commands)")
    index = (HERE / "web/index.tsx").read_text()
    inv_file = HERE.parent.parent / "src/control/inventory.json"   # generated and never committed: checked when it is there
    inv = inv_file.read_text() if inv_file.exists() else None
    for a in ("new-plan", "type", "app", "filter-type", "filter-app", "filter-clear", "by-app", "app-open", "add-feature"):
        check(f"actions.register('build-studio.{a}'," in index and (inv is None or f'"build-studio.{a}"' in inv), f"build-studio.{a}: a registered console-control action")
    check("new CustomEvent('build-studio:new-plan', { detail: { type: type === NONE ? '' : type, app: app === NONE ? '' : app } })" in index,
          "new-plan with no title sets the new-plan row's Type and App pickers")
    cmds = {i["id"]: i for i in json.loads((HERE / "plugin.json").read_text())["commands"]["items"]}
    check(all(w in cmds["add"]["description"] for w in ("type?", "app?")) and "type?, app?" in cmds["edit"]["description"]
          and all(cmds[k]["route"] == f"POST /{k}" for k in ("add", "edit")), "the add and edit commands (MCP build-studio_add / _edit) list type and app")
    check("new fix" in cmds["say"]["description"] and "add feature X to <app>" in cmds["say"]["description"], "the say command lists the type and app sentences")
    made = []

    def said(text: str) -> dict:
        r = post("say", {"text": text})
        if r.get("item"):
            made.append(r["item"]["id"])
        return r

    r = said("New fix Share sheet freezes")
    check(r["understood"] and r["item"]["type"] == "fix" and r["item"]["title"] == "Share sheet freezes" and r["item"]["status"] == "planned", "say: new fix X")
    r = said("new feature for Media Drop called Albums")
    check(r["understood"] and (r["item"]["type"], r["item"]["app"], r["item"]["title"]) == ("feature", "media-drop", "Albums"), "say: new feature for <app> called X")
    r = said("add feature Share to a contact to Media Drop")
    check(r["understood"] and (r["item"]["type"], r["item"]["app"], r["item"]["title"]) == ("feature", "media-drop", "Share to a contact"),
          "say: add feature X to <app> (the last words name the app)")
    r = said("add feature Reply to a comment")
    check(r["understood"] and r["item"]["type"] == "feature" and r["item"]["title"] == "Reply to a comment", "say: add feature X, where the last words are no app, is a feature called all of it")
    r = said("set the type of Albums to new app")
    check(r["understood"] and r["item"]["type"] == "new-app", "say: set the type of X to new app")
    r = said("mark Albums as a fix")
    check(r["understood"] and r["item"]["type"] == "fix", "say: mark X as a fix")
    r = said("set the type of Albums to none")
    check(r["understood"] and r["item"]["type"] == "", "say: set the type of X to none")
    r = said("set the app of Share sheet freezes to the console")
    check(r["understood"] and r["item"]["app"] == "console", "say: set the app of X to <app> (an app on the list by its words)")
    r = said("set the app of Share sheet freezes to none")
    check(r["understood"] and r["item"]["app"] == "", "say: set the app of X to none")
    r = said("new plan Plain one")
    check(r["understood"] and r["say"] == "New plan: Plain one.", "say: new plan X still makes a plain plan")
    # the same change through the routes MCP and REST call
    it = post("add", {"title": "Command check", "type": "fix", "app": "console"})["item"]
    made.append(it["id"])
    it2 = post("edit", {"id": it["id"], "patch": {"type": "feature", "app": "framework"}})["item"]
    check((it["type"], it["app"], it2["type"], it2["app"]) == ("fix", "console", "feature", "framework"), "add and edit take type and app")
    check(post("add", {"title": "Bad type", "type": "chore"}, 400).get("detail") is not None, "add refuses a type that is not in the contract")
    for pid in dict.fromkeys(made):
        post("remove", {"id": pid})


def run_rules_tab_commands() -> None:
    """Every control on the Rules tab is a command (voice, REST, MCP): the actions by name, and the boxes, the On switch
    and the Applies to checkboxes as console-control targets the tab registers."""
    print("\nBuild Studio (Rules tab controls as commands)")
    index = (HERE / "web/index.tsx").read_text()
    rules = (HERE / "web/rules.tsx").read_text()
    inv_file = HERE.parent.parent / "src/control/inventory.json"   # generated and never committed: checked when it is there
    inv = inv_file.read_text() if inv_file.exists() else None
    for a in ("tab", "new-rule", "rule-add", "rule-select", "rule-close", "rule-menu", "rule-on", "rule-scope", "rule-edit",
              "rule-move", "rule-remove", "rule-undo", "rule-copy", "rules-show-off", "sort", "col"):
        check(f"actions.register('build-studio.{a}'," in index and (inv is None or f'"build-studio.{a}"' in inv), f"build-studio.{a}: a registered console-control action")
    check("ruleDraft.get().trim()" in index and "useSyncExternalStore(ruleDraft.subscribe, ruleDraft.get)" in rules,
          "the new-rule box, its target and build-studio.rule-add share one draft")
    for t in ("'new-rule'", "'rule-on'", "'rule-title'", "'rule-text'", "'rule-why'", "`rule-applies-${x.id}`"):
        check(f"fieldTarget({t}," in rules, f"setting:build-studio.{t.strip(chr(39)).strip('`')}: a console-control target on the Rules tab")
    check(rules.count("useControlTargets(") == 2 and "address: `setting:build-studio.${id}`" in rules and "can: ['state', 'set', 'focus', 'open']" in rules,
          "the Rules tab registers its fields as setting targets (state, set, focus, open)")
    check(rules.count("axp-bs-editor-on") >= 2 and "textarea.axp-bs-editor-f${i}" in rules
          and all(f'className="axp-bs-editor-f{i}"' in rules or f'axp-bs-editor-f{i}"' in rules for i in (1, 2, 3)),
          "each target finds the control it names (the On switch, the Title, Rule and Why boxes)")


def run_framework_rules(mode: str) -> None:
    """One list: the Rules tab manages the framework rules (framework-rules.json). A field edited here keeps its value
    when the file changes, the rest follows the file; a new file rule comes in after its neighbour; a deleted one stays
    deleted; Build Studio's old seed row becomes the framework rule; the pipeline reads the same rows."""
    print(f"\nBuild Studio framework rules, one list ({mode})")
    two = [{**FW_ONE[0]}, {"id": "fw-two", "title": "Second", "text": "two", "on": True, "appliesTo": ["server"], "checks": ["check-x"], "why": "w"}]
    FW_RULES.write_text(json.dumps({**FW_REAL, "rules": two}))
    try:
        fresh(mode)
        own = post("rule-add", {"title": "Mine", "text": "my rule"})["rule"]
        check([r["id"] for r in get("rules")["rules"]] == ["every-action-is-a-command", "fw-two", own["id"]] and get("rules")["rules"][2]["source"] == "",
              "the framework rules in file order, then the ones added here")
        off = post("rule-on", {"id": "fw-two", "on": False})["rule"]
        e = post("rule-edit", {"id": "every-action-is-a-command", "patch": {"text": "Brett's words"}})["rule"]
        check(off["edited"] == ["on"] and e["edited"] == ["text"] and e["updatedBy"] == "Brett", "a change here marks the field as edited, with who")
        two[0] = {**two[0], "text": "new file text", "title": "New file title"}
        two[1] = {**two[1], "text": "two, reworded", "on": True, "checks": ["check-y"]}
        two.insert(1, {"id": "fw-new", "title": "New one", "text": "n", "on": True, "appliesTo": ["all"], "checks": ["check-z"], "why": "w"})
        FW_RULES.write_text(json.dumps({**FW_REAL, "rules": two}))
        rs = {r["id"]: r for r in get("rules")["rules"]}
        check(rs["every-action-is-a-command"]["text"] == "Brett's words" and rs["every-action-is-a-command"]["title"] == "New file title",
              "the file changed: an edited field keeps the console's value, an unedited one follows the file")
        check(rs["fw-two"]["on"] is False and rs["fw-two"]["text"] == "two, reworded" and rs["fw-two"]["checks"] == ["check-y"], "off stays off; the checks always come from the file")
        check([r["id"] for r in get("rules")["rules"]] == ["every-action-is-a-command", "fw-new", "fw-two", own["id"]], "a new file rule comes in after the rule before it in the file")
        check([x["id"] for x in BS.R.rules_for(STORE.get().load(), ["ui"])] == ["every-action-is-a-command", "fw-new", own["id"]], "the pipeline reads the same list (an off rule never counts)")
        post("rule-remove", {"id": "fw-new"})
        check(all(r["id"] != "fw-new" for r in get("rules")["rules"]), "a deleted framework rule stays deleted when the store loads again")
        check(post("rule-undo")["rule"]["id"] == "fw-new" and get("rules")["rules"][1]["id"] == "fw-new", "undo brings it back where it was")
    finally:
        FW_RULES.write_text(json.dumps({**FW_REAL, "rules": FW_ONE}))
    old = {"rules": [{"id": "r-every-action-is-a-command", "title": "Every action is a command", "text": "old", "appliesTo": ["ui"], "on": False}],
           "rulesSeeded": ["r-every-action-is-a-command"]}
    d = BS.R.normalize({}, old)
    check([r["id"] for r in d["rules"]] == ["every-action-is-a-command"] and d["rules"][0]["on"] is False and d["rules"][0]["source"] == "framework"
          and d["rules"][0]["text"] == FW_ONE[0]["text"], "Build Studio's old seed row becomes the framework rule (turned off stays off)")


def run_slot_badges() -> None:
    """Step slot badges and the slots dialog (Build Studio's own code; the animations come from whichever plugin provides
    axf.status-animations@1): test.mts checks what each badge says, every status animating on badges, dialog rows and
    grid rows, menu contributions, and plain badges with no animation items while no provider answers. These checks
    hold the page to it: the dialog opens on the tapped slot expanded, focused and flashing, every tap is an action, and
    no animation item is hard-coded in Build Studio."""
    import re
    import shutil
    import subprocess
    print("\nBuild Studio (step slot badges, slots dialog, status animations)")
    web = {f: (HERE / "web" / f).read_text() for f in ("slots.tsx", "slotinfo.ts", "anim.ts", "orchestrator.tsx", "ctxmenu.tsx", "index.tsx", "parts.tsx", "plans.tsx", "build-studio.css")}
    o, sl, idx, cm = web["orchestrator.tsx"], web["slots.tsx"], web["index.tsx"], web["ctxmenu.tsx"]
    check("slots.slots.map((sl) => <SlotBadge" in o and 'className="axp-bs-slotbadges"' in o and "grid-auto-flow: column" in web["build-studio.css"],
          "one badge per step slot (follows the Step slots setting), all in one row across")
    check("<Ticker text={v.ticker} />" in sl and "'free'" in web["slotinfo.ts"] and "@keyframes axp-bs-ticker" in web["build-studio.css"]
          and "[data-fx-motion='reduced'] .axp-bs-ticker__track { animation: none" in web["build-studio.css"],
          "a free badge reads 'free'; a busy one scrolls what it is doing (ticker), still and wrapped under reduced motion")
    check("rt.dispatch(`build-studio.slots:${n}`)" in o and "rt.openDialog(SLOTS_DIALOG, v ? { slot: v } : {}); if (v) focusSlot(v);" in idx,
          "tapping a badge is the action build-studio.slots:<n>: it opens the slots dialog on that slot")
    check("<DataGrid<SlotView> id={SLOTS_GRID}" in sl and "expanded={u.open.map(String)}" in sl and "renderDetail={(v) => <SlotDetail" in sl
          and "onRowClick={(v) => { toggleSlot(v.slot)" in sl,
          "the dialog is the framework grid with expanding rows; tapping a row opens everything about that process")
    focus = sl[sl.index("export function focusSlot"):][:200]
    check("open: ui.open.includes(n) ? ui.open : [...ui.open, n], focus: n, flashAt: Date.now()" in focus
          and "scrollIntoView(" in sl and "row.focus(" in sl and "row.classList.add('axp-bs-flash')" in sl
          and "axp-bs-flash calc(var(--fx-anim-sweep-dur) * 1.5) var(--fx-anim-ease) 3" in web["build-studio.css"],
          "the tapped slot's row is already open, scrolled into view, focused and flashes three times")
    detail = sl[sl.index("function SlotDetail"):sl.index("export function SlotsDialog")]
    check(all(w in detail for w in ("<dt>Build</dt>", "<dt>Step</dt>", "<dt>Doing</dt>", "<dt>Progress</dt>", "<Meter", "<dt>Step running</dt>", "<dt>Build started</dt>")),
          "an open row shows the build and step, what it is doing, how far along (progress) and the timings")
    for a in ("build-studio.slots", "build-studio.slot-expand", "build-studio.slot-build"):
        check(f"actions.register('{a}'," in idx, f"{a} is a console-control action (REST, MCP, voice, Ctrl+K)")
    check("case 'slot': return slotMenu(" in cm and "act('slot-expand', n)" in cm and "act('slot-build', n)" in cm and "act('slots', n)" in cm,
          "a badge's and a dialog row's right-click: only what works on that slot, each an action")
    check("{...animAttrs(v.status, 'badge')}" in sl and "{...animAttrs(buildKey(String(status)), 'badge')}" in web["parts.tsx"]
          and "paintGridRows(ref.current, SLOTS_GRID" in sl and "'dialog')" in sl and "paintGridRows(gridRef.current, ORCH_GRID" in o and "paintGridRows(gridRef.current, PLANS_GRID" in web["plans.tsx"],
          "badges, slots-dialog rows and both grids animate through the provider (anim.ts), never their own animation")
    check("return withContributions(ownMenu(kind, a, b, el), kind, a, b);" in cm and "contributedItems({ kind: 'status', status })" in cm and "contributedItems({ kind: 'page', page: a })" in cm,
          "Build Studio's menus take other plugins' items (the animations provider's included) through one contribution point")
    own = "\n".join(web[f] for f in ("slots.tsx", "orchestrator.tsx", "ctxmenu.tsx", "index.tsx", "parts.tsx", "plans.tsx", "anim.ts"))
    prov = "status" + "-animations"   # the provider's folder, as data (Build Studio never names it)
    check(not re.search(rf"Animation settings|Animations…|{prov}\.(open|set|on|preview)|plugins/{prov}", own),
          "no animation menu item, action or folder is hard-coded in Build Studio (they come and go with the provider)")
    check("@keyframes" not in web["build-studio.css"].split("step slot badges")[0] and "data-axf-anim" not in web["build-studio.css"],
          "Build Studio draws no status animation of its own (only the ticker and the flash)")
    mts = HERE / "test.mts"
    node = shutil.which("node")
    major = int(subprocess.run([node, "--version"], capture_output=True, text=True).stdout.strip().lstrip("v").split(".")[0]) if node else 0
    cmd = [node, "--experimental-strip-types", str(mts)] if node and major >= 22 else (["npx", "-y", "tsx", str(mts)] if shutil.which("npx") else None)
    if cmd:
        res = subprocess.run(cmd, cwd=str(REPO), capture_output=True, text=True, timeout=300)
        check(res.returncode == 0, f"test.mts passes ({(res.stderr or res.stdout).strip()[-300:]})")
    else:
        print("  - test.mts skipped: no node")


def run_real_counts() -> None:
    """The import's counts on the real files (on the VPS, where they are; skipped elsewhere)."""
    files = {"live": "/projects/amberx-axf/_data/plan-studio-2/tree.json", "plan-tree-272": "/root/axf-archive/plan-tree-default-20261211.json",
             "plan-tree-nov29": "/root/axf-archive/plan-tree-hub-nov29-before-restore-20261211.json", "builds-2026-12-11": "/root/axf-archive/builds-tables-20261211.sql.gz"}
    if os.environ.get("BUILD_STUDIO_REAL") != "1" or not all(Path(p).exists() for p in files.values()):
        print("\nBuild Studio (real import counts): skipped (BUILD_STUDIO_REAL=1 on the VPS)")
        return
    print("\nBuild Studio (real import counts)")
    want = {"live": 100, "plan-tree-272": 272, "plan-tree-nov29": 190, "builds-2026-12-11": 1331}
    for s, p in files.items():
        rows = IMP.rows_for({"set": s, "path": p, "format": "builds-dump" if p.endswith(".sql.gz") else "plan-tree"})
        n = sum(1 for r in rows if r["kind"] in ("plan", "build-record"))
        check(n == want[s] and len({r["id"] for r in rows}) == len(rows), f"{s}: {n} rows (want {want[s]}), ids unique")


def run_queue_control(mode: str) -> None:
    """Queue control (Brett, Dec 18 2026): a queued build moves to a place (1 to N), to the front or back, and the
    pipeline takes the new order; only queued builds move; the queue limit refuses a send past it (Queue full), a send
    with `limit` raises it and queues in one write; voice; every move and change logged."""
    print(f"\nBuild Studio (queue control: order + limit, {mode})")
    fresh(mode)
    ids = [post("add", {"title": f"Q{n}", "steps": ["one"]})["item"]["id"] for n in range(1, 5)]
    for i in ids:
        post("send", {"id": i, "to": "queued"})
    q = lambda: get("state")["queue"]  # noqa: E731
    check(q() == ids, "four queued in the order they were sent")
    r = post("queue-move", {"id": ids[3], "place": 2})
    check(q() == [ids[0], ids[3], ids[1], ids[2]] and "number 2 of 4" in r["say"], "place 2: it moves there and the others shift")
    h = get(f"item/{ids[3]}")["item"]["history"][-1]
    check(h["why"] == "queue place 4 → 2" and h["at"] and "by" in h, "the move is logged: who, when, from place, to place")
    check([x["id"] for x in get("pipeline/next?limit=5")["next"]][:2] == [ids[0], ids[3]], "the pipeline takes them in the new order")
    post("queue-move", {"id": ids[2], "to": "front"})
    check(q()[0] == ids[2], "to front")
    post("queue-move", {"id": ids[2], "to": "back"})
    check(q()[-1] == ids[2], "to back")
    post("queue-move", {"id": ids[0], "delta": 1})
    check(q()[:2] == [ids[3], ids[0]], "one later (delta) still works")
    for bad in (0, 5, "x", None):
        post("queue-move", {"id": ids[0], "place": bad}, 400)
    check(get(f"item/{ids[0]}")["item"]["status"] == "queued", "a place outside 1 to N is refused")
    post("send", {"id": ids[1], "to": "queued", "emergency": True})
    check(q()[0] == ids[1], "an emergency send is at the front")
    r = post("queue-move", {"id": ids[0], "place": 1}, 409)
    check("emergency" in r["detail"] and q()[0] == ids[1], "a plain build can't jump an emergency send")
    post("pipeline/report", {"id": ids[1], "status": "building"})
    r = post("queue-move", {"id": ids[1], "place": 1}, 409)
    check("only a queued build" in r["detail"], "a build that has started can't be moved")
    # the queue limit
    c = get("state")["control"]["queueLimit"]
    check(c["limit"] == M.QLIMIT and c["count"] == 3 and not c["full"] and c["log"] == [], "queue limit starts at contract.json's default")
    for bad in (0, M.QLIMIT_MAX + 1, "x", True):
        post("pipeline/queue-limit", {"limit": bad}, 400)
    c = post("pipeline/queue-limit", {"limit": 3, "why": "short queue"})["control"]["queueLimit"]
    check(c["limit"] == 3 and c["full"] and c["log"][-1]["from"] == M.QLIMIT and c["log"][-1]["to"] == 3 and c["log"][-1]["why"] == "short queue",
          "set to 3: logged with who, when, from and to; the queue is full")
    x = post("add", {"title": "Q5", "steps": ["one"]})["item"]["id"]
    r = post("send", {"id": x, "to": "queued"}, 409)
    check(r["detail"].startswith(M.QUEUE_FULL + " (3 of 3)") and get(f"item/{x}")["item"]["status"] == "planned", "full: the send is refused (Queue full) and nothing is queued")
    check(post("send", {"id": x, "to": "pending"})["item"]["status"] == "pending", "full: pending is not the queue, still allowed")
    r = post("send", {"id": x, "to": "queued", "limit": 4})
    c = get("state")["control"]["queueLimit"]
    check(r["item"]["status"] == "queued" and c["limit"] == 4 and c["count"] == 4 and c["log"][-1]["to"] == 4, "Raise and queue: the limit is saved and the build queued in one write")
    p = post("pipeline/pause", {"why": "keeps the limit"})["control"]
    post("pipeline/resume")
    check(get("state")["control"]["queueLimit"]["limit"] == 4, "pause and resume keep the queue limit")
    y = post("add", {"title": "Q6", "steps": ["one"]})["item"]["id"]
    post("send", {"id": y, "to": "queued", "lane": "test"})
    check(get(f"item/{y}")["item"]["status"] == "queued", "the test lane isn't counted against the live queue limit")
    z = post("add", {"title": "Voice six", "steps": ["one"]})["item"]["id"]
    r = post("say", {"text": "queue Voice six"})
    check(r["understood"] and r["ok"] is False and r["queueFull"]["full"] and "full" in r["say"] and "raise" in r["say"].lower()
          and get(f"item/{z}")["item"]["status"] == "planned", "voice: a full queue says so and asks to raise the limit")
    r = post("say", {"text": "raise the queue limit and queue Voice six"})
    check(r["understood"] and get(f"item/{z}")["item"]["status"] == "queued" and get("state")["control"]["queueLimit"]["limit"] == 5, "voice: raise the queue limit and queue X")
    r = post("say", {"text": "Set the queue limit to 8."})
    check(r["understood"] and r["control"]["queueLimit"]["limit"] == 8, "voice: set the queue limit to 8")
    r = post("say", {"text": "move Voice six to number 1 in the queue"})
    check(r["understood"] and q()[0] == z, "voice: move X to number 1 in the queue")
    r = post("say", {"text": "put Voice six last"})
    check(r["understood"] and q()[-1] == z, "voice: put X last")
    r = post("say", {"text": "put Voice six first"})
    check(r["understood"] and q()[0] == z, "voice: put X first")


def run_models(mode: str) -> None:
    """Model assignment (Brett, Dec 19 2026): the splitter picks Fable or Opus per step (model-policy@1's word list) with
    the reason; the Model dialog's data lists every step; a pick for the whole build is the default, a step's pick
    overrides it, a pick by hand wins over the splitter's; the pipeline takes every step with the model it runs on;
    assigning after a split splits the build again with the assignments; voice."""
    print(f"\nBuild Studio (model assignment, {mode})")
    fresh(mode)
    pol = json.loads((REPO / "framework/schemas/model-policy.json").read_text())
    check(M.advise_model({"title": "Rename the labels"})["model"] == "opus" and M.advise_model({"title": "Change the schema"})["model"] == "fable"
          and M.advise_model({"title": "Do the thing"})["model"] == pol["work"]["unsure"] and M.advise_model({"title": "Tidy", "text": "then debug the crash"})["model"] == "fable",
          "the splitter's pick is model-policy@1's word list over the step's title and text: a Fable word, else an Opus word, else unsure")
    it = post("add", {"title": "Models plan", "steps": [{"title": "Rename the labels", "files": ["m/a.tsx"]}, {"title": "Change the schema", "files": ["m/b.json"]},
                                                         {"title": "Wire the page", "files": ["m/c.tsx"]}]})["item"]
    pid, (s1, s2, s3) = it["id"], [x["id"] for x in it["steps"]]
    check(it["model"] == "" and [x["model"] for x in it["steps"]] == ["", "", ""], "a new plan and its steps have no model picked by hand")
    check([(x["runsOn"]["model"], x["runsOn"]["source"]) for x in it["steps"]] == [("opus", "auto"), ("fable", "auto"), ("fable", "auto")]
          and all(x["runsOn"]["why"] for x in it["steps"]), "every step shows the model the splitter picks for it and why (its Model column)")
    mv = get(f"models?id={pid}")
    check([x["id"] for x in mv["steps"]] == [s1, s2, s3] and all(x["suggested"] and x["suggestedWhy"] and x["n"] == i for i, x in enumerate(mv["steps"], 1))
          and "2 of 3 steps might need" in mv["build"]["suggestedWhy"] and mv["build"]["runs"] == {"opus": 1, "fable": 2} and mv["split"] is False,
          "GET models: the dialog lists every step of the build with the suggested model and why, and the same for the whole build")
    check(get("models?id=Models plan")["id"] == pid and c.get(f"{API}/models?id=nope-nothing").status_code == 404, "GET models finds the build by words; an unknown one is 404")
    nxt = PIPE.for_pipeline(get(f"item/{pid}")["item"], STORE.get().load())
    check([(x["model"], x["modelFrom"], x["modelPick"]) for x in nxt["steps"]] == [("opus", "auto", ""), ("fable", "auto", ""), ("fable", "auto", "")]
          and all(x["modelWhy"] for x in nxt["steps"]), "the pipeline takes every step with the model it runs on (never blank), who decided and why")
    # a pick for the whole build: the default for every step
    r = post("models-assign", {"id": pid, "build": "opus"})
    check(r["item"]["model"] == "opus" and [(x["model"], x["source"]) for x in r["models"]["steps"]] == [("opus", "build")] * 3 and r["resplit"] is False
          and r["models"]["steps"][1]["suggested"] == "fable", "a pick for the whole build is the default for every step and wins over the splitter's pick (still shown as suggested)")
    # a pick for one step overrides it
    r = post("models-assign", {"id": pid, "steps": {"2": "fable"}})
    st = r["models"]["steps"]
    check(st[1]["pick"] == "fable" and (st[1]["model"], st[1]["source"]) == ("fable", "step") and (st[0]["model"], st[0]["source"]) == ("opus", "build")
          and r["changed"] == ["step 2 → Fable 5.2"] and get(f"item/{pid}")["item"]["steps"][1]["model"] == "fable", "a pick for one step (by number) overrides the build's pick and is saved on the step")
    check(post("models-assign", {"id": pid, "steps": {"2": "fable"}})["changed"] == [] and "Nothing changed" in post("models-assign", {"id": pid, "build": "opus"})["say"], "assigning what is already set changes nothing")
    check("never Sonnet" in post("models-assign", {"id": pid, "build": "sonnet"}, 400)["detail"] and post("models-assign", {"id": pid, "steps": {"9": "opus"}}, 404)["detail"]
          and post("models-assign", {"id": pid, "steps": ["x"]}, 400)["detail"], "refused: a model that is not Fable or Opus, a step that isn't there, steps that isn't an object")
    r = post("models-assign", {"id": pid, "build": "auto", "steps": {s2: "auto"}})
    check(r["item"]["model"] == "" and [(x["model"], x["source"]) for x in r["models"]["steps"]] == [("opus", "auto"), ("fable", "auto"), ("fable", "auto")],
          "auto clears a pick by hand: the splitter decides again")
    hist = get(f"item/{pid}")["item"]["history"]
    check(sum(1 for h in hist if h["why"].startswith("model assignment:")) == 3 and all(h["by"] == "Brett" for h in hist[-3:]), "every assignment is in the build's history (who, when, what)")
    # hand picks made before the split are honored by it
    post("models-assign", {"id": pid, "steps": {s1: "fable"}})
    post("send", {"id": pid, "to": "queued"})
    check([x["model"] for x in get("pipeline/next")["next"][0]["steps"]] == ["fable", "fable", "fable"], "pipeline/next: the queued build's steps carry the model each runs on, the pick by hand included")
    post("pipeline/report", {"id": pid, "status": "splitting"})
    b = post("pipeline/report", {"id": pid, "status": "building", "note": "split into 1 group", "split": {"how": "rules", "lines": ["group 1: steps 1, 2, 3"]}})["item"]
    sp = b["build"]["split"]
    check([(m["step"], m["model"], m["source"]) for m in sp["models"]] == [(s1, "fable", "step"), (s2, "fable", "auto"), (s3, "fable", "auto")]
          and sp["lines"][0] == "group 1: steps 1, 2, 3" and sp["lines"][1].startswith("step 1 model: Fable 5.2 (by hand") and "the splitter" in sp["lines"][2]
          and "step 3 model:" in b["history"][-1]["why"] and b["wasSplit"] is True and "resplits" not in sp,
          "the split records the model every step runs on and why (the split log and the history), after the splitter's own lines")
    # assigning after the split: the build is split again with the assignments
    class Splits:
        id, label, built, seen = "splits", "Splits", True, []
        def status(self): return {"id": "splits", "built": True, "state": "running", "note": ""}  # noqa: E704
        def accept(self, item): return {"ok": True, "state": "taken", "note": ""}  # noqa: E704
        def recall(self, item): return {"ok": True, "state": "recalled", "note": ""}  # noqa: E704
        def resplit(self, item): self.seen.append([(x["id"], x["model"], x["modelFrom"]) for x in item["steps"]])  # noqa: E704
    Splits.seen = []
    plugin_services.provide("build-pipeline@1", Splits(), "fake-splits")
    post("pipeline/report", {"id": pid, "steps": [{"id": s1, "status": "running"}]})
    r = post("models-assign", {"id": pid, "build": "opus", "steps": {s3: "fable"}})
    sp = r["item"]["build"]["split"]
    check(r["resplit"] is True and sp["resplits"] == 1 and sp["resplitBy"] == "Brett" and r["item"]["build"]["resplit"]["n"] == 1 and "split again" in r["say"]
          and [(m["model"], m["source"]) for m in sp["models"]] == [("fable", "step"), ("opus", "build"), ("fable", "step")]
          and sp["lines"][0] == "group 1: steps 1, 2, 3" and sum(1 for ln in sp["lines"] if ln.startswith("step ")) == 3 and any(ln.startswith("re-split 1 ") for ln in sp["lines"])
          and "Re-split 1 with the assigned models" in r["item"]["history"][-1]["why"],
          "assigning after the split re-splits the build: the split record is made again with the assigned models (the splitter's files lines kept), logged in the history")
    check(Splits.seen == [[(s1, "fable", "step"), (s2, "opus", "build"), (s3, "fable", "step")]], "a pipeline that offers resplit is told at once, with the assigned models on the steps")
    run = get("pipeline/running")["running"][0]
    check([(x["model"], x["modelFrom"]) for x in run["steps"]] == [("fable", "step"), ("opus", "build"), ("fable", "step")] and run["groups"] == [[s1, s2, s3]],
          "after the re-split the pipeline reads every step still to run with its assigned model (the launcher runs it on that)")
    check(get("state")["control"]["stepSlots"]["slots"][0]["model"] == "fable", "a step slot shows the model its step runs on")
    r = post("models-assign", {"id": pid, "steps": {s1: "opus"}}, 409)
    check("is running" in r["detail"] and "Kill it first" in r["detail"] and get(f"item/{pid}")["item"]["steps"][0]["model"] == "fable", "a running step keeps its model (refused, nothing changed)")
    post("pipeline/report", {"id": pid, "steps": [{"id": s1, "status": "done"}]})
    check("has already run" in post("models-assign", {"id": pid, "steps": {s1: "opus"}}, 409)["detail"], "a step that has run keeps its model")
    r = post("models-assign", {"id": pid, "steps": {s2: "fable"}})
    check(r["resplit"] and r["item"]["build"]["split"]["resplits"] == 2 and len(Splits.seen) == 2 and get(f"models?id={pid}")["resplits"] == 2 and get(f"models?id={pid}")["steps"][0]["locked"] is True,
          "each assignment after the split re-splits once; the dialog marks the steps whose model can't change")
    # voice
    r = post("say", {"text": "use opus for step 3 of Models plan"})
    check(r["understood"] and r["item"]["steps"][2]["model"] == "opus" and "split again" in r["say"], "voice: use opus for step 3 of X")
    r = post("say", {"text": "set the model of Models plan to fable"})
    check(r["understood"] and r["item"]["model"] == "fable", "voice: set the model of X to fable")
    r = post("say", {"text": "let the splitter pick for Models plan"})
    check(r["understood"] and r["item"]["model"] == "", "voice: let the splitter pick for X (no pick for the whole build)")
    r = post("say", {"text": "set the model for step two of Models plan to auto"})
    check(r["understood"] and r["item"]["steps"][1]["model"] == "", "voice: set the model for step two of X to auto")
    # a fresh split from the pipeline's own splitter answers the re-split asked
    check("resplit" in get(f"item/{pid}")["item"]["build"], "the re-split asked stays on the build until the pipeline's splitter reports a split")
    post("pipeline/report", {"id": pid, "split": {"how": "rules", "lines": ["group 1: steps 1, 2, 3"]}})
    b = get(f"item/{pid}")["item"]["build"]
    check("resplit" not in b and len(b["split"]["models"]) == 3 and "resplits" not in b["split"], "a split reported by the pipeline's splitter clears it and records the models again")
    # nothing left to run: closed
    for sid in (s2, s3):
        post("pipeline/report", {"id": pid, "steps": [{"id": sid, "status": "running"}]})
        post("pipeline/report", {"id": pid, "steps": [{"id": sid, "status": "done"}]})
    for to in ("testing", "built", "landing"):
        post("pipeline/report", {"id": pid, "status": to})
    check("nothing is left to run" in post("models-assign", {"id": pid, "build": "opus"}, 409)["detail"] and get(f"item/{pid}")["item"]["canAssign"] is False
          and get(f"models?id={pid}")["closed"] is True, "a build that is landing or landed takes no assignment")
    plugin_services.withdraw("fake-splits")
    # a plan never split: no re-split; the old step-edit and edit routes still set a pick by hand
    p2 = post("add", {"title": "Plain plan", "steps": ["Fix the typos"]})["item"]
    check(post("models-assign", {"id": p2["id"], "steps": {"1": "fable"}})["resplit"] is False and post("step-edit", {"id": p2["id"], "step": "1", "patch": {"model": "opus"}})["step"]["model"] == "opus"
          and post("edit", {"id": p2["id"], "patch": {"model": "fable"}})["item"]["model"] == "fable", "a plan that was never split is not re-split; the editor's own model fields still set a pick by hand")


def run_models_ui() -> None:
    """Model assignment in the page: the menu on a build and on a step, the dialog, every tap a command, saved through the
    one route."""
    print("\nBuild Studio (model assignment in the page)")
    web = {f: (HERE / "web" / f).read_text() for f in ("api.ts", "index.tsx", "ctxmenu.tsx", "steps.tsx", "steprows.ts", "orchestrator.tsx")}
    check("op('models-assign', { id, ...o })" in web["api.ts"] and "assignModels(mui.id" in web["steps.tsx"] and "void assignModels(it.id, { build: v })" in web["index.tsx"]
          and "void assignModels(it.id, { steps: { [st.id]: v } })" in web["index.tsx"], "the dialog's Assign, the menu's quick picks and the actions all save through the server's models-assign route")
    pj = json.loads((HERE / "plugin.json").read_text())
    routes = {x["route"] for x in pj["commands"]["items"]}
    check({"GET /models", "POST /models-assign"} <= routes and "dialog:build-studio.models" in pj["provides"], "plugin.json lists the two routes (REST and MCP tools) and the dialog")
    check("modelMenu(it, st, MODELS)" in web["ctxmenu.tsx"] and "actOf('models', it.id" in web["steprows.ts"], "the menu's Model assignment entries come from one tested builder")
    check("r.models?.runs" in web["orchestrator.tsx"] and "'Splitter picks'" in web["orchestrator.tsx"], "the Orchestrator's Model column says the build's pick, else that the splitter picks, and the steps per model")
    hp = (HERE / "help.json").read_text()
    check("Model assignment" in hp and "build-studio.models" in hp, "help covers the Model dialog")


run_pure()
run_contract_lock()
for mode in ("local", "cutover"):
    run_suite(mode)
    run_rules(mode)
    run_rules_store(mode)
    run_framework_rules(mode)
    run_apps(mode)
    run_brake(mode)
    run_side_by_side(mode)
    run_step_slots(mode)
    run_time_cap(mode)
    run_step_slots_order(mode)
    run_step_slots_rows(mode)
    run_step_files(mode)
    run_emergency_lane(mode)
    run_same_files(mode)
    run_test_lane(mode)
    run_stop(mode)
    run_queue_control(mode)
    run_models(mode)
run_models_ui()
run_brake_ui()
run_time_cap_ui()
run_type_app_ui()
run_by_app_ui()
run_type_app_commands()
run_rules_tab_commands()
run_slot_badges()
run_real_counts()
print(f"\nBuild Studio: {'all ok' if not fails else f'{fails} failed'}")
sys.exit(1 if fails else 0)
