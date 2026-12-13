#!/usr/bin/env python3
"""Self-test for Build Studio (build-studio@1): status moves (allowed and refused), the stub pipeline, step and plan
editing with undo, the archive (move, restore, send, delete forever) as one transaction, the idempotent import with its
counts, the pipeline contract's helpers (parallel groups by files, retest only what a fix touches), voice, the rules
table (CRUD, order, on / off, scopes, undo, the idempotent seed, the one read, the rules in every step's brief), and that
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
os.environ.update(AXF_STATE=str(TMP / "console/state.json"), AXHUB_PROJECTS_DIR=str(TMP / "projects"), AXF_DATA_NO_APP="1")
sys.path.insert(0, str(REPO / "apps/console-web/server"))
sys.path.insert(0, str(REPO / "services/axf-data"))
tok = TMP / "tokens.json"
tok.write_text(json.dumps({"tokens": [{"id": "c", "sub": "svc:console", "sha256": hashlib.sha256(b"t").hexdigest(), "grants": {"*": ["admin"]}}]}))
os.environ["AXF_DATA_TOKENS_FILE"] = str(tok)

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
    check(a["status"] == "planned" and a["next"] == ["pending", "queued", "tester"] and len(a["steps"]) == 2, "a new plan is planned, and may go to pending, queued or the Tester lane")
    b = post("add", {"title": "Second plan"})["item"]
    check([i["title"] for i in items()] == ["Second plan", "Ship the archive"], "a new plan goes on top")
    post("send", {"id": b["id"], "to": "queued"}, 400)
    check(get(f"item/{b['id']}")["item"]["status"] == "planned", "queueing a plan with no steps is refused")
    post("send", {"id": a["id"], "to": "building"}, 400)
    r = post("send", {"id": a["id"], "to": "pending"})
    check(r["item"]["status"] == "pending" and r["item"]["sentAt"], "planned → pending")
    r = post("send", {"id": a["id"], "to": "queued"})
    check(r["item"]["status"] == "queued" and r["item"]["build"]["pipeline"]["note"] == PIPE.WAITING and r["item"]["build"]["pipeline"]["adapter"] == "none",
          "pending → queued; with no pipeline on it waits: Waiting for pipeline")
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
    post("recall", {"id": a["id"]}, 409)
    post("send", {"id": a["id"], "to": "pending"}, 409)
    post("step-add", {"id": a["id"], "title": "Sneaky"}, 409)
    post("pipeline/report", {"id": a["id"], "status": "landed"}, 409)
    post("pipeline/report", {"id": a["id"], "status": "planned"}, 409)
    check(get(f"item/{a['id']}")["item"]["status"] == "splitting", "started: recall, re-send, edits and illegal pipeline jumps are all refused")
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
    check(st["rules"] == [] and st["ruleUndo"] == 0 and [x["id"] for x in st["ruleScopes"]][:4] == ["all", "ui", "server", "data"], "an older store has no rules yet; the scopes come from the contract")
    r = post("rules-seed")
    check(r["added"] == ["r-every-action-is-a-command"], "seed adds exactly one rule")
    rules = get("rules")["rules"]
    seed = rules[0]
    check(len(rules) == 1 and seed["title"] == "Every action is a command" and seed["appliesTo"] == ["ui"] and seed["on"] and seed["order"] == 1
          and seed["text"].startswith("Every action on every screen (buttons, right-click items, toolbar items, menu items, row actions) is registered as a console-control@1 command")
          and seed["text"].endswith("A build that adds UI adds the commands with it.") and seed["updatedBy"] == "Brett", "the seeded rule: title, text, UI builds, on, who")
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
    check(post("rules-seed")["added"] == [] and all(x["id"] != gone["id"] for x in get("rules")["rules"]), "a deleted seed rule stays deleted when seeding runs again")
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
    check(run0["running"] == [] and run0["control"]["cap"] == 1, "GET pipeline/running: nothing in the pipeline yet, with the brake")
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


def run_pure() -> None:
    print("\nBuild Studio (contract helpers)")
    steps = [{"id": "s1", "files": ["a", "b"]}, {"id": "s2", "files": ["c"]}, {"id": "s3", "files": ["b"]}, {"id": "s4", "files": []}, {"id": "s5", "files": ["a"]}, {"id": "s6", "files": ["d"]}]
    g = M.parallel_groups(steps)
    flat = [s for grp in g for s in grp]
    files = {s["id"]: set(s["files"]) for s in steps}
    clash = any(files[x] & files[y] for grp in g for i, x in enumerate(grp) for y in grp[i + 1:])
    check(g == [["s1", "s2"], ["s3"], ["s4"], ["s5", "s6"]] and sorted(flat) == sorted(files) and not clash,
          "parallel groups never share a file, keep order, and a fileless step runs alone")
    check([s["id"] for s in M.retest_steps(steps, ["b"])] == ["s1", "s3", "s4"], "a fix retests only the steps whose files it touches")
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
    check(c["cap"] == M.CAP == 1 and c["active"] == 0 and c["room"] == 1 and not c["paused"], "the cap is contract.json's (1), nothing running, room for one")
    check([x["id"] for x in get("pipeline/next?limit=5")["next"]] == [a["id"]], "pipeline/next hands out no more than the cap, whatever the limit")
    post("pipeline/report", {"id": a["id"], "status": "building"})
    check(get("pipeline/next?limit=5")["next"] == [] and get("state")["control"]["room"] == 0, "full: pipeline/next hands out nothing")
    r = post("pipeline/report", {"id": b["id"], "status": "building"}, 409)
    check("full" in r["detail"] and get(f"item/{b['id']}")["item"]["status"] == "queued", "full: a report that starts a second build is refused")
    check(post("pipeline/report", {"id": b["id"], "status": "failed", "note": "gave up"})["item"]["status"] == "failed", "full: giving up on a queued build is still allowed")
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
    check(f"`cap` is {M.CAP}" in doc and "pipeline/pause" in doc, "PIPELINE.md states the cap contract.json sets and the pause routes")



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
    check(isinstance(st.get("control"), dict) and {"paused", "why", "by", "at", "cap", "fixCap", "room"} <= set(st["control"]),
          "GET state carries control with every field the banner reads")


def run_tester(mode: str) -> None:
    """The Tester lane: a status of its own apart from the live queue. Send to Tester from planned, pending, queued or the
    archive; the live queue, pipeline/next and build-studio@1.next never offer it; the pipeline can't move it; the
    adapter hears a recall when a queued build moves there; it goes on to queued (or back) by a person only."""
    print(f"\nBuild Studio (Tester lane, {mode})")
    fresh(mode)
    check("tester" in M.STATUSES and M.STATUS["tester"]["by"] == "studio" and M.STATUS["tester"].get("notStarted") and "tester" not in M.PIPELINE_MOVES
          and not any("tester" in v for v in M.PIPELINE_MOVES.values()), "contract: tester is a person's status the pipeline neither moves into nor out of")
    a = post("add", {"title": "Tester A", "steps": ["one"]})["item"]
    b = post("add", {"title": "Tester B", "steps": ["one"]})["item"]
    e = post("add", {"title": "Tester empty"})["item"]
    post("send", {"id": e["id"], "to": "tester"}, 400)
    check(get(f"item/{e['id']}")["item"]["status"] == "planned", "a plan with no steps can't go to the Tester lane")
    r = post("send", {"id": a["id"], "to": "tester"})
    check(r["item"]["status"] == "tester" and r["item"]["stage"] == "tester" and r["item"]["next"] == ["queued", "pending", "planned"] and "Tester lane" in r["say"],
          "Send to Tester: planned → tester, from where it may go to queued, pending or planned")
    post("send", {"id": a["id"], "to": "tester"}, 409)
    post("send", {"id": a["id"], "to": "tester", "emergency": True}, 400)
    seen: list[str] = []

    class Spy:
        id, label, built = "spy", "Spy", False
        def status(self): return {"id": "spy", "built": False, "state": "waiting", "note": ""}  # noqa: E704
        def accept(self, item): seen.append("accept:" + item["id"]); return {"ok": True, "state": "waiting", "note": "took it"}  # noqa: E301,E702,E704
        def recall(self, item): seen.append("recall:" + item["id"]); return {"ok": True, "state": "recalled", "note": "Recalled"}  # noqa: E301,E702,E704
    plugin_services.provide("build-pipeline@1", Spy(), "spy-pipeline")
    try:
        post("send", {"id": b["id"], "to": "queued"})
        r = post("send", {"id": b["id"], "to": "tester"})
    finally:
        plugin_services.withdraw("spy-pipeline")
    check(seen == ["accept:" + b["id"], "recall:" + b["id"]] and r["item"]["status"] == "tester" and not r["item"]["emergency"],
          "queued → tester: the live adapter hears a recall (it never sees a tester build)")
    st = get("state")
    check(st["queue"] == [] and st["tester"] == [a["id"], b["id"]] and st["counts"].get("tester") == 2, "state: the queue is empty, the Tester lane holds both in the order sent")
    check([x["id"] for x in get("tester")["tester"]] == [a["id"], b["id"]] and get("queue")["queue"] == [], "GET tester lists the lane; GET queue doesn't")
    check(get("pipeline/next?limit=5")["next"] == [] and BS.BuildStudioService().next(5) == [], "pipeline/next and build-studio@1.next never hand out a tester build")
    check([x["id"] for x in BS.BuildStudioService().tester()] == [a["id"], b["id"]] and all("rules" in x for x in BS.BuildStudioService().tester()),
          "build-studio@1.tester() reads the lane with rules and briefs, like the queue")
    post("pipeline/report", {"id": a["id"], "status": "building"}, 409)
    check(get(f"item/{a['id']}")["item"]["status"] == "tester", "the pipeline can't start a build from the Tester lane")
    r = post("send", {"id": a["id"], "to": "queued"})
    check(r["item"]["status"] == "queued" and get("state")["queue"] == [a["id"]] and get("state")["tester"] == [b["id"]], "tester → queued: into the live queue")
    check(post("step-add", {"id": b["id"], "title": "Late"})["item"]["status"] == "tester", "a tester build hasn't started: its steps can still be edited")
    r = post("recall", {"id": b["id"], "to": "pending"})
    check(r["item"]["status"] == "pending", "recall: tester → pending")
    check(post("say", {"text": "send Tester B to the tester lane"})["item"]["status"] == "tester", "say: send X to the tester lane")
    check(post("say", {"text": "recall Tester B"})["item"]["status"] == "planned" and post("say", {"text": "test Tester B"})["item"]["status"] == "tester", "say: test X")
    row = post("archive-item", {"id": b["id"]})["row"]
    r = post("archive-send", {"id": row["id"], "to": "tester"})
    check(r["item"]["status"] == "tester" and get("archive")["total"] == 0, "archive → Tester lane in one move (a tester build can be archived too)")
    web = {f: (HERE / "web" / f).read_text() for f in ("ctxmenu.tsx", "index.tsx", "plans.tsx", "orchestrator.tsx", "archive.tsx", "page.tsx")}
    check("act('send', it.id, 'tester')" in web["ctxmenu.tsx"] and "act('archive-send', rowId, 'tester')" in web["ctxmenu.tsx"], "right-click: Send to… → Tester lane, on a plan, a build and an archive row")
    check("'build-studio.send-tester'" in web["index.tsx"] and "to === 'tester' ? 'tester'" in web["index.tsx"], "console-control: build-studio.send-tester and send:<id>:tester (REST, MCP, voice, Ctrl+K)")
    check(all(">Send to Tester</Button>" in web[f] for f in ("plans.tsx", "orchestrator.tsx", "archive.tsx")), "Send to Tester buttons in the plan editor, the build drawer and the archive row")
    for f, tab in (("plans", "plans"), ("orchestrator", "orchestrator")):
        tb = json.loads((HERE / f"assets/toolbar/build-studio-{f}.json").read_text())
        it = next((i for g in tb["data"]["groups"] for i in g["items"] if i["id"] == "show-tester"), {})
        check(it.get("action") == f"handler:build-studio.filter-{tab}-tester" and it.get("checked") == f"state:filter.{tab}.tester"
              and f"'build-studio.filter-{tab}-tester'" in web["page.tsx"], f"{f} toolbar: a Tester lane filter wired to its handler")


def run_tester_slots(mode: str) -> None:
    """Live builds and Tester runs never share a queue or slots: two queues (next() vs tester_next()), two slot pools
    (the live cap vs contract.json → pipelineControl.testerCap), the live pause stops only the live pipeline, and a build
    with a Tester run going can't be sent on, recalled, removed or archived."""
    print(f"\nBuild Studio (live and Tester never share a queue or slots, {mode})")
    fresh(mode)
    svc = BS.BuildStudioService()
    check(M.CONTRACT["pipelineControl"].get("testerCap") == M.TESTER_CAP >= 1, "contract.json → pipelineControl.testerCap: the lane's own slots")
    live = post("add", {"title": "Live L", "steps": ["one"]})["item"]
    t1 = post("add", {"title": "Tester T1", "steps": ["one"]})["item"]
    t2 = post("add", {"title": "Tester T2", "steps": ["one"]})["item"]
    post("send", {"id": live["id"], "to": "queued"})
    post("send", {"id": t1["id"], "to": "tester"})
    post("send", {"id": t2["id"], "to": "tester"})
    check([x["id"] for x in svc.next(5)] == [live["id"]] and [x["id"] for x in svc.tester_next(5)] == [t1["id"]],
          "two queues: next() hands out only the live build, tester_next() only the lane's head (one tester slot)")
    post("pipeline/report", {"id": live["id"], "status": "building"})
    c = get("state")["control"]
    check(c["active"] == 1 and c["room"] == 0 and c["tester"] == {"cap": M.TESTER_CAP, "active": 0, "room": M.TESTER_CAP},
          "a live build fills the live cap and leaves every tester slot free")
    r = svc.tester_report({"id": t1["id"], "state": "running", "note": "smoke run"}, "tester-run")
    check(r["item"]["status"] == "tester" and r["item"]["build"]["tester"]["state"] == "running", "a Tester run takes a tester slot; the build stays in the lane")
    c = get("state")["control"]
    check(c["active"] == 1 and c["room"] == 0 and c["tester"]["active"] == 1 and c["tester"]["room"] == M.TESTER_CAP - 1 and get("tester")["slots"] == c["tester"],
          "the Tester run counts only in the lane's slots, never against the live cap (GET tester carries the same slots)")

    def refused(fn, code: int) -> bool:
        try:
            fn()
        except Exception as e:  # noqa: BLE001
            return getattr(e, "status_code", None) == code
        return False
    check(refused(lambda: svc.tester_report({"id": t1["id"], "state": "running"}), 409), "a second run on the same build is refused")
    if M.TESTER_CAP == 1:
        check(refused(lambda: svc.tester_report({"id": t2["id"], "state": "running"}), 409) and svc.tester_next(5) == [], "the lane full: no second Tester run, tester_next() hands out nothing")
    check(refused(lambda: svc.tester_report({"id": live["id"], "state": "running"}), 409), "a Tester run can't take a live build")
    check(refused(lambda: svc.tester_report({"id": t2["id"], "state": "passed"}), 409) and refused(lambda: svc.tester_report({"id": t1["id"], "state": "odd"}), 400),
          "ending a run that isn't going, or an unknown state, is refused")
    post("send", {"id": t1["id"], "to": "queued"}, 409)
    post("recall", {"id": t1["id"]}, 409)
    post("archive-item", {"id": t1["id"]}, 409)
    post("remove", {"id": t1["id"]}, 409)
    check(get(f"item/{t1['id']}")["item"]["status"] == "tester" and get("state")["queue"] == [], "while its Tester run goes a build can't be sent on, recalled, archived or removed")
    post("pipeline/pause", {"why": "live only"})
    c = get("state")["control"]
    check(c["paused"] and c["room"] == 0 and c["tester"]["active"] == 1, "the live pause leaves the lane's slots alone")
    post("pipeline/resume", {})
    pt = get("pipeline/tester?limit=5")
    check([x["id"] for x in pt["lane"]] == [t1["id"], t2["id"]] and all("groups" in x and "rules" in x and all("brief" in s for s in x["steps"]) for x in pt["lane"])
          and pt["slots"] == get("state")["control"]["tester"] and (pt["next"] == [] if M.TESTER_CAP == 1 else t1["id"] not in [x["id"] for x in pt["next"]])
          and live["id"] not in [x["id"] for x in pt["lane"] + pt["next"]],
          "GET pipeline/tester (what the host driver reads): the lane with groups and briefs, next within the lane's slots, never a live build")
    post("pipeline/tester-report", {"id": live["id"], "state": "running"}, 409)
    post("pipeline/tester-report", {"id": t1["id"], "state": "nope"}, 400)
    r = post("pipeline/tester-report", {"id": t1["id"], "state": "passed", "note": "green"})
    check(r["item"]["build"]["tester"]["state"] == "passed" and get("pipeline/tester")["next"] == [],
          "POST pipeline/tester-report ends a run over REST (refused off the lane); GET pipeline/tester with no limit starts nothing")
    r = post("pipeline/tester-report", {"id": t1["id"], "state": "running", "note": "again"})
    r = svc.tester_report({"id": t1["id"], "state": "passed", "note": "green"})
    check(r["item"]["build"]["tester"]["state"] == "passed" and get("state")["control"]["tester"]["active"] == 0, "the run ends: its slot is free again")
    check(t1["id"] not in [x["id"] for x in svc.tester_next(5)] and live["id"] not in [x["id"] for x in svc.tester_next(5)],
          "a run that ended is not offered again by itself (once per send to the lane), and a live build never is")
    post("send", {"id": t1["id"], "to": "pending"})
    post("send", {"id": t1["id"], "to": "tester"})
    it1 = M.find(STORE.get().load(), t1["id"])
    check(M.tester_due(it1) and it1["build"]["tester"]["state"] == "passed", "sent out of the lane and back: due a run again (its last result is kept)")
    r = post("send", {"id": t1["id"], "to": "queued"})
    check(r["item"]["status"] == "queued" and get("state")["queue"] == [t1["id"]] and get("state")["control"]["active"] == 1,
          "once the run ended it goes to the live queue and waits for a live slot like any other build")


def run_tester_powers(mode: str) -> None:
    """PIPELINE.md 2c: a running Tester run may add, edit and remove rules (saying why and which test caused it), launch
    fix builds into the Tester lane (capped) and report the PR it opened; never without a run going, never without why
    and test, never into the live queue, and never a merge."""
    print(f"\nBuild Studio (what a Tester run may do, {mode})")
    fresh(mode)
    svc = BS.BuildStudioService()

    def code(r) -> int:
        return r.status_code

    def tpost(path: str, body: dict):
        return c.post(f"{API}/{path}", json=body)
    post("rules-seed")
    t = post("add", {"title": "Tester P", "steps": ["one"], "scopes": ["ui"]})["item"]
    post("send", {"id": t["id"], "to": "tester"})
    base = {"build": t["id"], "why": "the toolbar check caught a toolbar with no id", "test": "framework/cli/check-toolbars.mjs"}
    check(code(tpost("pipeline/tester-rule", {**base, "op": "add", "title": "Toolbars carry an id"})) == 409, "no Tester run going: a rule change is refused")
    svc.tester_report({"id": t["id"], "state": "running"}, "pipeline-v1 tester")
    check(code(tpost("pipeline/tester-rule", {"build": t["id"], "op": "add", "title": "No why", "test": "x"})) == 400
          and code(tpost("pipeline/tester-rule", {"build": t["id"], "op": "add", "title": "No test", "why": "y"})) == 400
          and code(tpost("pipeline/tester-rule", {**base, "op": "rename"})) == 400, "a Tester rule change without why or test, or with an unknown op, is refused")
    r = tpost("pipeline/tester-rule", {**base, "op": "add", "title": "Toolbars carry an id", "text": "Every toolbar has role=toolbar and an id.", "appliesTo": ["ui"]}).json()
    rule = r.get("rule") or {}
    check(rule.get("title") == "Toolbars carry an id" and rule.get("cause", {}).get("test") == base["test"] and rule["cause"]["build"] == t["id"]
          and rule["cause"]["op"] == "add" and base["test"] in rule["why"] and base["why"] in rule["why"], "Tester adds a rule: it keeps why and which test caused it")
    check(any(x["title"] == "Toolbars carry an id" and x.get("cause", {}).get("test") == base["test"] for x in get("rules")["rules"]), "the cause is kept in the store")
    r = tpost("pipeline/tester-rule", {**base, "op": "edit", "rule": "Toolbars carry an id", "patch": {"text": "Every toolbar has role=toolbar and a settings id."},
                                       "test": "framework/spec/check-tapconfirm.mts"}).json()
    check(r["rule"]["text"].endswith("a settings id.") and r["rule"]["cause"]["op"] == "edit" and "check-toolbars.mjs" in r["rule"]["why"]
          and "check-tapconfirm.mts" in r["rule"]["why"], "Tester edits a rule: the old why stays and the new line is added")
    check(code(tpost("pipeline/tester-rule", {**base, "op": "edit", "rule": "Toolbars carry an id"})) == 400, "an edit with nothing to change is refused")
    r = tpost("pipeline/tester-rule", {**base, "op": "remove", "rule": "Toolbars carry an id"}).json()
    st = get("state")
    check(r["rule"]["cause"]["op"] == "remove" and not any(x["title"] == "Toolbars carry an id" for x in st["rules"]) and st["ruleUndo"] == 1,
          "Tester removes a rule: it goes to the undo list with its cause")
    check(post("rule-undo")["rule"]["title"] == "Toolbars carry an id", "rule-undo brings a Tester-removed rule back")
    hist = [h["why"] for h in get(f"item/{t['id']}")["item"]["history"]]
    check(sum(1 for h in hist if h.startswith("Tester ") and "rule" in h) == 3, "the build's history names every rule change the Tester made")
    # fix builds
    check(code(tpost("pipeline/tester-fix", {**base, "title": "Fix: toolbar ids", "steps": []})) == 400
          and code(tpost("pipeline/tester-fix", {"build": t["id"], "title": "Fix", "steps": ["a"], "why": "w"})) == 400, "a fix build with no steps or no test is refused")
    fixes = []
    for n in range(M.TESTER_FIX_CAP):
        r = tpost("pipeline/tester-fix", {**base, "title": f"Fix {n}: toolbar ids", "steps": ["Give the toolbar an id"]}).json()
        fixes.append(r.get("item") or {})
    f0 = M.find(STORE.get().load(), fixes[0]["id"])
    check(all(f.get("status") == "tester" for f in fixes) and "tester-fix" in f0["tags"] and f0["fixOf"]["build"] == t["id"] and f0["fixOf"]["test"] == base["test"]
          and f0["scopes"] == ["ui"], "a fix build is a new plan straight into the Tester lane, tagged, with its cause and the build's scopes")
    st = get("state")
    check(st["queue"] == [] and st["tester"] == [t["id"], *[f["id"] for f in fixes]] and get("pipeline/next?limit=5")["next"] == [],
          "fix builds wait at the back of the Tester lane, never the live queue")
    check(code(tpost("pipeline/tester-fix", {**base, "title": "One too many", "steps": ["x"]})) == 409, f"testerFixCap ({M.TESTER_FIX_CAP}) fix builds per run, one more is refused")
    check(code(tpost("pipeline/tester-fix", {**base, "build": fixes[0]["id"], "title": "From a fix", "steps": ["x"]})) == 409, "a lane build with no run going launches nothing")
    # PRs
    check(code(tpost("pipeline/tester-report", {"id": t["id"], "state": "passed", "pr": 12, "prUrl": "javascript:alert(1)"})) == 400
          and code(tpost("pipeline/tester-report", {"id": t["id"], "state": "passed", "pr": "12"})) == 400, "a bad PR in a Tester report is refused")
    r = tpost("pipeline/tester-report", {"id": t["id"], "state": "passed", "note": "green", "pr": 12, "prUrl": "https://github.com/o/r/pull/12"}).json()
    run = r["item"]["build"]["tester"]
    check(run["state"] == "passed" and run["pr"] == {"number": 12, "url": "https://github.com/o/r/pull/12"} and run["fixes"] == [f["id"] for f in fixes]
          and r["item"]["status"] == "tester" and not r["item"]["build"].get("pr"), "a passed run keeps the PR it opened and its fix builds; the status and the live PR are untouched")
    check(code(tpost("pipeline/tester-rule", {**base, "op": "add", "title": "Late"})) == 409, "once the run ended it changes no rule")
    check(M.CONTRACT["pipelineControl"].get("testerFixCap") == M.TESTER_FIX_CAP and "### 2c." in (HERE / "PIPELINE.md").read_text()
          and all(x in json.dumps(json.loads((HERE / "plugin.json").read_text())) for x in ("POST /pipeline/tester-rule", "POST /pipeline/tester-fix")),
          "contract, PIPELINE.md 2c and the plugin's commands carry the Tester's powers")


def run_tester_agent(mode: str) -> None:
    """A field to assign an agent to the Tester: empty by default (Tester runs use Opus), saved through tester-agent with
    who and when, read back by state, GET tester and pipeline/tester; a bad model or an overlong name is refused; the
    page shows the field and the same is a console-control action and an MCP / REST command."""
    print(f"\nBuild Studio (Tester agent, {mode})")
    fresh(mode)
    a = get("state")["control"]["testerAgent"]
    check(a["agent"] == "" and a["model"] == "" and a["runsAs"] == "default" and a["runsModel"] == "opus" == M.TESTER_MODEL,
          "empty for now: no agent assigned, Tester runs use the default model, Opus")
    check(get("tester")["agent"] == a and get("pipeline/tester")["agent"] == a, "GET tester and pipeline/tester carry the same Tester agent")
    r = post("tester-agent", {"agent": "  Angel ", "model": "fable"})["agent"]
    check(r["agent"] == "Angel" and r["model"] == "fable" and r["runsAs"] == "Angel" and r["runsModel"] == "fable" and r["at"], "assigned: kept trimmed with its model and when")
    check(get("pipeline/tester")["agent"]["agent"] == "Angel", "a Tester run reads the assigned agent from pipeline/tester")
    check("model" in post("tester-agent", {"agent": "x", "model": "sonnet"}, 400)["detail"], "a model outside contract.json's list (no Sonnet) is refused")
    post("tester-agent", {"agent": "y" * (M.AGENT_MAX + 1)}, 400)
    check(get("state")["control"]["testerAgent"]["agent"] == "Angel", "a refused change writes nothing")
    r = post("tester-agent", {})["agent"]
    check(r["agent"] == "" and r["runsModel"] == "opus", "cleared: back to none, the default Opus")
    web = {f: (HERE / "web" / f).read_text() for f in ("api.ts", "index.tsx", "orchestrator.tsx")}
    check("op('tester-agent'" in web["api.ts"] and "'build-studio.tester-agent'" in web["index.tsx"] and "<TesterAgentField" in web["orchestrator.tsx"]
          and 'data-axf-target="build-studio.tester-agent"' in web["orchestrator.tsx"], "the Orchestrator shows the field; it is a console-control action too")
    cmds = json.loads((HERE / "plugin.json").read_text())["commands"]
    check(any(c.get("route") == "POST /tester-agent" for c in cmds["items"]), "tester-agent is a plugin command (MCP, REST, CLI)")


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


def run_tester_records(mode: str) -> None:
    """Every Tester run is recorded (build.testerRuns): what it tested and planted, what the pipeline did, status moves,
    logs, the PR, CI, rule changes, fix builds, cost and time; one record per run, newest last, read by GET tester-runs."""
    print(f"\nBuild Studio (Tester run records, {mode})")
    fresh(mode)
    svc = BS.BuildStudioService()
    t = post("add", {"title": "Tester R", "steps": [{"title": "one", "files": ["a.py"]}, "two"]})["item"]
    post("send", {"id": t["id"], "to": "tester"})
    check(c.post(f"{API}/pipeline/tester-log", json={"id": t["id"], "did": "x"}).status_code == 409 and get(f"tester-runs?build={t['id']}")["runs"] == [],
          "no run yet: no record, and logging one is refused")
    svc.tester_report({"id": t["id"], "state": "running", "note": "started", "planted": "two steps on claude/pv1t-x"}, "pipeline-v1 tester")
    s1 = t["steps"][0]["id"]
    r = post("pipeline/tester-log", {"id": t["id"], "did": ["step 1 started on opus"], "logs": ["pv1t-x-1.log"], "steps": [{"id": s1, "status": "running"}]})
    check(r["item"]["status"] == "tester" and r["item"]["build"]["tester"]["state"] == "running", "a log changes neither the status nor the run's state")
    post("pipeline/tester-log", {"id": t["id"], "logs": ["pv1t-x-1.log"], "steps": [{"id": s1, "status": "done", "result": "changed 1 file"}], "cost": {"usd": 0.4}})
    post("pipeline/tester-log", {"id": t["id"], "cost": {"usd": -1}, "steps": [{"id": s1, "status": "bogus"}]})
    post("pipeline/tester-rule", {"build": t["id"], "op": "add", "title": "Record rule", "why": "w", "test": "test.py"})
    post("pipeline/tester-fix", {"build": t["id"], "title": "Fix R", "steps": ["fix"], "why": "w", "test": "check-x.mjs"})
    post("pipeline/tester-report", {"id": t["id"], "state": "passed", "note": "every step done", "pr": 7, "prUrl": "https://github.com/o/r/pull/7"})
    post("pipeline/tester-log", {"id": t["id"], "ci": {"state": "green", "url": "https://github.com/o/r/actions/runs/1"}, "cost": {"usd": 0.1}})
    rec = get(f"tester-runs?build={t['id']}")["runs"][0]
    check(rec["run"] == 1 and rec["build"] == t["id"] and rec["title"] == "Tester R" and rec["test"] == "Tester R" and rec["planted"] == "two steps on claude/pv1t-x"
          and [x["title"] for x in rec["plantedSteps"]] == ["one", "two"] and rec["plantedSteps"][0]["files"] == ["a.py"], "the record names the test and what was planted")
    check(rec["agent"] == {"agent": "default", "model": "opus"} and rec["state"] == "passed" and rec["startedAt"] and rec["endedAt"] >= rec["startedAt"]
          and isinstance(rec["seconds"], int), "who ran it, its end state and the time it took")
    check([x["what"] for x in rec["pipeline"]] == ["step 1 started on opus"] and rec["logs"] == ["pv1t-x-1.log"], "what the pipeline did and the run logs (no duplicates)")
    check([(m["what"], m["from"], m["to"]) for m in rec["moves"]] == [("run", "none", "running"), (f"step {s1}", "todo", "running"), (f"step {s1}", "running", "done"), ("run", "running", "passed")]
          and rec["statusAtStart"] == rec["statusAtEnd"] == "tester", "status moves: the run's and each step's, in order; a bad step status is ignored; the build's status stays")
    check(rec["pr"] == {"number": 7, "url": "https://github.com/o/r/pull/7"} and rec["ci"]["state"] == "green", "the PR it opened and CI (which may come after the end)")
    check([x["title"] for x in rec["rules"]] == ["Record rule"] and rec["rules"][0]["test"] == "test.py" and [x["title"] for x in rec["fixes"]] == ["Fix R"],
          "rule changes and fix builds the run made, with the test that caused them")
    check(rec["cost"] == {"usd": 0.5, "runs": 2}, "cost adds up (a negative cost is ignored)")
    post("send", {"id": t["id"], "to": "pending"})
    post("send", {"id": t["id"], "to": "tester"})
    svc.tester_report({"id": t["id"], "state": "running"}, "pipeline-v1 tester")
    svc.tester_report({"id": t["id"], "state": "failed", "note": "step 1 failed"}, "pipeline-v1 tester")
    runs = get(f"tester-runs?build={t['id']}")["runs"]
    check([x["run"] for x in runs] == [2, 1] and runs[0]["state"] == "failed" and runs[0]["rules"] == [] and runs[1]["state"] == "passed",
          "a second run gets its own record (newest first); the first is kept")
    check(len(get("tester-runs")["runs"]) == 2 and [x["run"] for x in svc.tester_runs(t["id"])] == [2, 1], "GET tester-runs and build-studio@1.tester_runs list them")
    check(c.get(f"{API}/tester-runs?build=nope").status_code == 404, "an unknown build's records: 404")
    cmds = json.loads((HERE / "plugin.json").read_text())["commands"]["items"]
    check({"POST /pipeline/tester-log", "GET /tester-runs"} <= {c.get("route") for c in cmds} and "### 2d." in (HERE / "PIPELINE.md").read_text(),
          "tester-log and tester-runs are plugin commands; PIPELINE.md 2d says it")


def run_tester_ui() -> None:
    """The Tester tab (phone first): every Tester run's record as a card with its timeline, reached from the tab row,
    the Builds menu and its toolbar; every button and menu item on it is a registered console-control action."""
    import re
    print("\nBuild Studio (Tester tab)")
    web = {f: (HERE / "web" / f).read_text() for f in ("api.ts", "page.tsx", "index.tsx", "ctxmenu.tsx", "menu.ts", "tester.tsx", "build-studio.css")}
    check("'tester'" in re.search(r"export const TABS: Tab\[\] = \[([^\]]*)\]", web["api.ts"]).group(1) and "<TesterTab />" in web["page.tsx"]
          and "value: 'tester'" in web["page.tsx"] and "build-studio.tab:tester" in web["menu.ts"], "the Tester tab is in the tab row, the tab action and the Builds menu")
    tb = json.loads((HERE / "assets/toolbar/build-studio-tester.json").read_text())
    acts = [i["action"].split(":", 1)[1] for g in tb["data"]["groups"] for i in g["items"]]
    check(tb["data"]["slot"] == "tester" and 'slot="tester"' in web["tester.tsx"] and all(f"'{a}':" in web["page.tsx"] for a in acts),
          "the Tester toolbar asset's every item has a handler on the page")
    check(all(f"'state:tester.{st}'" in json.dumps(tb).replace('"', "'") for st in M.TESTER_RUN_STATES) and "tester: Object.fromEntries(RUN_STATES" in web["page.tsx"]
          and re.search(r"RUN_STATES = \[([^\]]*)\]", web["api.ts"]).group(1).replace("'", "").replace(" ", "").split(",") == list(M.TESTER_RUN_STATES),
          "run-state filters: one per server run state (model.TESTER_RUN_STATES), checked from the page state")
    used = set(re.findall(r"act\('(tester-[a-z-]+)'", web["ctxmenu.tsx"]))
    registered = set(re.findall(r"actions\.register\('build-studio\.(tester-[a-z-]+)'", web["index.tsx"]))
    check(used and used <= registered and {"tester-run", "tester-expand", "tester-filter", "tester-build", "tester-copy", "tester-pr", "tester-ci"} <= registered,
          "every Tester menu item is a registered action (console-control: REST, MCP, voice)")
    check("case 'trun': return runMenu(a, b);" in web["ctxmenu.tsx"] and "data-bs-ctx={`trun|${r.build}|${r.run}`}" in web["tester.tsx"] and "tab === 'tester'" in web["ctxmenu.tsx"],
          "right-click / long-press on a run and on the tab's background open their own menus")
    for kind in ("start", "end", "move", "step", "did", "rule", "fix", "ci"):
        check(f"kind: '{kind}'" in web["api.ts"], f"the timeline carries {kind} events")
    check("<button" not in web["tester.tsx"] and ".axp-bs-tline" in web["build-studio.css"] and "data-fx-tiny" in web["build-studio.css"],
          "framework controls only; the timeline is styled with tokens and has a phone layout")


run_pure()
run_contract_lock()
for mode in ("local", "cutover"):
    run_suite(mode)
    run_rules(mode)
    run_brake(mode)
    run_tester(mode)
    run_tester_slots(mode)
    run_tester_powers(mode)
    run_tester_agent(mode)
    run_tester_records(mode)
run_brake_ui()
run_tester_ui()
run_real_counts()
print(f"\nBuild Studio: {'all ok' if not fails else f'{fails} failed'}")
sys.exit(1 if fails else 0)
