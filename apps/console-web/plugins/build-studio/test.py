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


AS = {"owner": True}   # False = the console token (a session, MCP, voice): it may lower limits, never raise them


@app.middleware("http")
async def who(request: Request, call_next):
    request.state.axf_user = types.SimpleNamespace(name="Brett", via="session", admin=True) if AS["owner"] else types.SimpleNamespace(name="amber", via="token", admin=True)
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
    check(r["item"]["status"] == "queued" and r["item"]["build"]["pipeline"]["note"] == PIPE.WAITING and r["item"]["build"]["pipeline"]["adapter"] == "stub",
          "pending → queued; the stub adapter accepts it: Waiting for pipeline")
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
        def accept(self, item): seen.append(item); return PIPE.STUB.accept(item)  # noqa: E702,E704
        def recall(self, item): return PIPE.STUB.recall(item)  # noqa: E704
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
          "the stub adapter includes the rules (kept on build.pipeline)")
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
    check(PIPE.adapter() is PIPE.STUB and PIPE.status()["built"] is False, "no pipeline installed: the stub answers (built: false)")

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


class FakeHost:
    """axf.host-services@1 standing in for the host API: the build-throttle service's settings and its two actions."""

    def __init__(self):
        self.saved: dict = {}
        self.calls: list = []
        self.down = False

    def _up(self):
        if self.down:
            raise RuntimeError("host_service_down")

    def settings(self, sid):
        self._up()
        return {"settings": {**{k: d["default"] for k, d in BS.T.DECLARED.items()}, **self.saved}, "declared": BS.T.DECLARED}

    def set_settings(self, sid, values, by="console", reason=None):
        self._up()
        self.calls.append(("set", sid, dict(values), by, reason))
        self.saved.update(values)
        return {"ok": True}

    def action(self, sid, action, args=None, by="console", reason=None, confirm=False, timeout=900.0):
        self._up()
        self.calls.append(("action", sid, action, args))
        if action == "apply":
            return {"ok": True, "result": {"ok": True, "answer": {"ok": True}}}
        return {"ok": True, "result": {"ready": True, "parent": {"cpuPct": 12.5, "throttling": False}, "lanes": {}, "slots": [
            {"unit": "axf-slot-e-pv1-x-1.scope", "run": "pv1-x", "lane": "emergency", "cpuPct": 40.0, "memBytes": 1, "sharePct": 80.0, "throttling": True, "why": ["cpu cap"]}]}}


def run_lanes(mode: str) -> None:
    """The emergency lane: emergency builds run in their own slots, outside the regular ones, and start even when every
    regular slot is full; the slot counts are live settings, raising one is Brett's own click."""
    print(f"\nBuild Studio (emergency lane + slots, {mode})")
    fresh(mode)
    AS["owner"] = True
    reg = [post("add", {"title": f"Regular {n}", "steps": ["one"]})["item"] for n in (1, 2)]
    for it in reg:
        post("send", {"id": it["id"], "to": "queued"})
    c = get("state")["control"]
    check(c["cap"] == M.CAP and c["emergencyCap"] == M.EMERGENCY_CAP == 3 and c["emergencyRoom"] == 3, "defaults: contract.json's cap regular slot(s) and 3 emergency slots")
    post("pipeline/report", {"id": reg[0]["id"], "status": "building"})
    check(get("state")["control"]["room"] == 0, "every regular slot is full")
    em = [post("add", {"title": f"Hotfix {n}", "steps": ["one"]})["item"] for n in range(1, 5)]
    for it in em:
        post("send", {"id": it["id"], "to": "queued", "emergency": True})
    nxt = get("pipeline/next?limit=10")["next"]
    check([x["id"] for x in nxt] == [x["id"] for x in em[::-1][:3]] and all(x["lane"] == "emergency" for x in nxt), "pipeline/next: emergency builds (newest send at the front) up to the emergency lane's 3 slots while the regular slots are full")
    check([x["id"] for x in BS.BuildStudioService().next(1)] == [em[3]["id"]], "build-studio@1 next(1): an emergency build first")
    r = post("pipeline/report", {"id": em[0]["id"], "status": "building"})
    check(r["item"]["status"] == "building", "an emergency build starts right away with every regular slot full")
    post("pipeline/report", {"id": em[1]["id"], "status": "splitting"})
    post("pipeline/report", {"id": em[2]["id"], "status": "building"})
    c = get("state")["control"]
    check(c["active"] == 1 and c["emergencyActive"] == 3 and c["emergencyRoom"] == 0 and c["running"] == 4, "the lanes count apart: 1 regular, 3 emergency running")
    r = post("pipeline/report", {"id": em[3]["id"], "status": "building"}, 409)
    check("emergency lane is full" in r["detail"], "a fourth emergency build waits: its lane is full")
    r = post("pipeline/report", {"id": reg[1]["id"], "status": "building"}, 409)
    check("regular slots" in r["detail"], "a regular build still waits for a regular slot")
    check(get("pipeline/next?limit=10")["next"] == [], "pipeline/next: nothing while both lanes are full")
    post("pipeline/report", {"id": em[0]["id"], "status": "failed", "note": "done with it"})
    check([x["id"] for x in get("pipeline/next?limit=10")["next"]] == [em[3]["id"]], "a finished emergency build frees its emergency slot only")
    post("pipeline/pause", {"why": "brake"})
    check(get("pipeline/next")["next"] == [] and get("state")["control"]["emergencyRoom"] == 0, "pause stops the emergency lane too")
    post("pipeline/resume")
    # slot counts: owner raises, a command only lowers
    AS["owner"] = False
    r = post("slots", {"regular": 3}, 403)
    check("Brett's own click" in r["detail"] and get("state")["control"]["cap"] == M.CAP, "a command can't raise the regular slots")
    r = post("slots", {"emergency": 1})
    check(r["slots"]["emergencyCap"] == 1 and r["slots"]["emergencyRoom"] == 0 and r["slots"]["slotsBy"] == "amber", "a command may lower the emergency slots (running builds keep going; nothing new starts)")
    r = post("say", {"text": "set emergency slots to 3"})
    check(r["understood"] and not r["ok"] and "own click" in r["say"], "voice: raising slots says it's Brett's click")
    r = post("say", {"text": "regular slots 1"})
    check(r["understood"] and r["ok"] and r["slots"]["cap"] == 1, "voice: regular slots 1")
    AS["owner"] = True
    r = post("slots", {"regular": 2, "emergency": 3})
    check(r["slots"]["cap"] == 2 and r["slots"]["emergencyCap"] == 3 and r["slots"]["room"] == 1, "Brett's own click raises both")
    check(post("slots", {"regular": 99}, 400)["detail"].startswith("regular slots is a whole number"), "out of range is refused (contract.json → slotLimits)")
    check(post("slots", {}, 400)["detail"].startswith("send regular"), "an empty change is refused")
    check(post("pipeline/report", {"id": reg[1]["id"], "status": "building"})["item"]["status"] == "building", "with two regular slots the second regular build starts")
    t = get("throttle")
    check(t["slots"]["cap"] == 2 and {x["lane"] for x in t["running"]} == {"regular", "emergency"}, "GET throttle: slots and the running builds by lane")


def run_throttle() -> None:
    """The load governor's settings through Build Studio: validated, tightening is anyone's, raising is Brett's click,
    saved on the host service and applied live; the host out of reach is said, never raised."""
    print("\nBuild Studio (throttle: load limits)")
    fake = FakeHost()
    plugin_services.provide("axf.host-services@1", fake, "host-services-test")
    AS["owner"] = False
    t = get("throttle")
    check(t["load"]["reachable"] and t["load"]["settings"] == {"enabled": True, "cpuPct": 75, "memoryPct": 70, "emergencyShare": 80}, "GET throttle: the host's settings (defaults)")
    r = post("throttle-set", {"cpuPct": 50, "memoryPct": 60})
    check(r["applied"] and fake.saved == {"cpuPct": 50, "memoryPct": 60} and ("action", "build-throttle", "apply", {}) in fake.calls, "a command may tighten the caps: saved on the host and applied live")
    check(any(c[0] == "set" and c[4]["title"].startswith("Build throttle:") for c in fake.calls), "every host write carries a reason")
    check("own click" in post("throttle-set", {"cpuPct": 90}, 403)["detail"] and fake.saved["cpuPct"] == 50, "a command can't raise the CPU cap")
    check("turning the throttle off" in post("throttle-set", {"enabled": False}, 403)["detail"], "a command can't turn the throttle off")
    check(post("throttle-set", {"emergencyShare": 90})["settings"]["emergencyShare"] == 90, "the emergency share is anyone's")
    check(post("throttle-set", {"cpuPct": 5}, 400)["detail"].startswith("CPU cap") and post("throttle-set", {"nope": 1}, 400), "out of range and unknown keys are refused")
    r = post("say", {"text": "set the memory cap to 50%"})
    check(r["understood"] and r["ok"] and fake.saved["memoryPct"] == 50, "voice: memory cap 50%")
    r = post("say", {"text": "turn off the throttle"})
    check(r["understood"] and not r["ok"] and "own click" in r["say"], "voice: turning the throttle off is Brett's click")
    AS["owner"] = True
    check(post("throttle-set", {"enabled": False, "cpuPct": 100})["settings"]["enabled"] is False and fake.saved["cpuPct"] == 100, "Brett's own click lifts the caps")
    live = get("throttle/live?sampleMs=300")["live"]
    check(live["ok"] and live["slots"][0]["throttling"] and ("action", "build-throttle", "status", {"sampleMs": 300}) in fake.calls, "throttle/live: the host's live view per slot")
    fake.down = True
    t = get("throttle/live")
    check(not t["load"]["reachable"] and not t["live"]["ok"] and "host_service_down" in t["live"]["error"] and t["slots"]["cap"] >= 1, "host down: said on the panel, the slots still answer")
    check(post("throttle-set", {"cpuPct": 40}, 503)["detail"].startswith("the host can't be reached"), "host down: a load change is refused with why (503)")
    plugin_services.withdraw("host-services-test")
    manifest = json.loads((REPO / "deploy/host-services/services/build-throttle.json").read_text())
    check(manifest["settings"] == BS.T.DECLARED, "throttle.DECLARED is the host manifest's settings (one set of defaults and limits)")


run_pure()
run_contract_lock()
for mode in ("local", "cutover"):
    run_suite(mode)
    run_rules(mode)
    run_brake(mode)
    run_lanes(mode)
run_throttle()
run_real_counts()
print(f"\nBuild Studio: {'all ok' if not fails else f'{fails} failed'}")
sys.exit(1 if fails else 0)
