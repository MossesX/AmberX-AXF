"""Build store profile routes of the build orchestrator server (build-store-profiles@1, the one table).

    python apps/console-web/plugins/build-orchestrator/server/test_store_profiles.py

The CLI (framework/cli/profiles.mjs store …) is stubbed: what is checked is the routes' own work: which command each
route runs, the name check before anything runs, who the change is recorded for, the status code a refusal becomes, and
that a switch drops the cached builds reads (they are of the store that was active before).
"""
from __future__ import annotations

import asyncio
import os
import sys
import tempfile
from importlib import import_module
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLUGIN = HERE.parent
sys.path.insert(0, str(PLUGIN.parents[1] / "server"))
sys.path.insert(0, str(PLUGIN.parent))
os.environ.update(AXF_BUILDS_STORE=str(Path(tempfile.mkdtemp()) / "store.json"), AXF_DATA_DIR="off")

srv = import_module(f"{PLUGIN.name}.server")
n = 0
calls: list[list[str]] = []
answer: dict = {}
dropped: list[str] = []


def check(ok: bool, name: str) -> None:
    global n
    if not ok:
        raise SystemExit(f"✗ {name}")
    n += 1
    print(f"  ✓ {name}")


def fake_node(cmd: list[str], timeout: float, **kw):  # noqa: ANN001, ANN003, ARG001
    calls.append(cmd[2:])
    return dict(answer)


class Req:
    """The little of a request the routes read: the JSON body, the headers, who is signed in."""

    def __init__(self, body: dict | None = None):
        import json
        self._raw = json.dumps(body or {}).encode()
        self.headers: dict[str, str] = {}
        self.state = type("S", (), {"axf_user": None})()

    async def body(self) -> bytes:
        return self._raw

    async def json(self):  # noqa: ANN201
        import json
        return json.loads(self._raw or b"{}")


def code_of(fn) -> int:  # noqa: ANN001
    try:
        fn()
        return 200
    except srv.HTTPException as e:
        return e.status_code


srv._node_json = fake_node  # noqa: SLF001
srv.readcache.invalidate = lambda key: dropped.append(key)
run = lambda coro: asyncio.run(coro)  # noqa: E731

LIST = {"ok": True, "active": "old", "mode": "cutover", "text": "★ old", "profiles": [{"id": "old", "name": "old", "active": True, "plans": 183, "builds": 1158}, {"id": "fresh", "name": "Fresh", "active": False, "plans": 4, "builds": 52}]}
answer = dict(LIST)
r = srv.store_profiles_list()
check(calls[-1] == ["store", "list", "--json"] and r["active"] == "old" and len(r["profiles"]) == 2 and "text" not in r, "GET store-profiles: the list with counts and the active one")
answer = {"ok": True, "active": "old", "profile": LIST["profiles"][0], "text": "x"}
check(srv.store_profiles_active()["profile"]["builds"] == 1158 and calls[-1] == ["store", "active", "--json"], "GET store-profiles/active: the active store")

answer = {**LIST, "active": "fresh", "from": "old", "changed": True, "say": "Build store switched to fresh (was old)."}
r = run(srv.store_profiles_switch(Req({"profile": "Fresh"})))
check(calls[-1] == ["store", "switch", "Fresh", "--by", "console", "--json"] and r["active"] == "fresh" and r["changed"] is True, "POST store-profiles/active {profile}: the switch, recorded for the console")
check(srv.STATE_KEY in dropped and srv.PRIORITY_KEY in dropped, "a switch drops the cached builds reads")
before = len(calls)
check(code_of(lambda: run(srv.store_profiles_switch(Req({})))) == 400 and code_of(lambda: run(srv.store_profiles_switch(Req({"profile": "--by evil"})))) == 400
      and code_of(lambda: run(srv.store_profiles_switch(Req({"profile": "x" * 80})))) == 400 and len(calls) == before, "a missing, flag-like or over-long name is a 400 and nothing runs")
answer = {"ok": False, "error": 'no build store profile "nope" (have: old, fresh)'}
check(code_of(lambda: run(srv.store_profiles_switch(Req({"profile": "nope"})))) == 404, "an unknown store is a 404")

answer = {**LIST, "created": "scratch"}
r = run(srv.store_profiles_create(Req({"name": "Scratch", "description": "a try", "select": True})))
check(calls[-1] == ["store", "create", "Scratch", "--description", "a try", "--select", "--by", "console", "--json"] and r["created"] == "scratch", "POST store-profiles {name, description, select}: a new store")
run(srv.store_profiles_create(Req({"name": "Scratch two", "id": "s2"})))
check(calls[-1] == ["store", "create", "Scratch two", "--id", "s2", "--by", "console", "--json"], "an id of its own, not selected unless asked")
answer = {"ok": False, "error": 'build store profile "scratch" exists already'}
check(code_of(lambda: run(srv.store_profiles_create(Req({"name": "Scratch"})))) == 409, "a name that is taken is a 409")
answer = {"ok": False, "timeout": True, "error": "profiles.mjs took longer than 120 s"}
check(code_of(srv.store_profiles_list) == 504, "a CLI that times out is a 504, never a raw 500")

routes = {(m, r.path) for r in srv.router.routes for m in getattr(r, "methods", [])}
check({("GET", "/store-profiles"), ("POST", "/store-profiles"), ("GET", "/store-profiles/active"), ("POST", "/store-profiles/active")} <= {(m, p[p.index("/store-profiles"):]) for m, p in routes if "/store-profiles" in p}, "the four routes are on the router")
import json as _json  # noqa: E402
cmds = {c["id"]: c["route"] for c in _json.loads((PLUGIN / "plugin.json").read_text())["commands"]["items"]}
check(cmds.get("store-profile-list") == "GET /store-profiles" and cmds.get("store-profile-switch") == "POST /store-profiles/active" and cmds.get("store-profile-create") == "POST /store-profiles", "the MCP commands name the same routes")

# the systems check item: amber with the cutover steps while the table is a copy, green once it is the store
lst = {"ok": True, "active": "default", "profiles": [{"id": "default", "active": True, "plans": 184, "builds": 1160}]}
r = srv.table_probe({**lst, "mode": "shadow"})
check(r["status"] == "warn" and "184 plan(s) and 1160 build(s)" in r["summary"] and any("table cutover" in d for d in r["details"]), "shadow: amber, the counts and the cutover command")
check(srv.table_probe({**lst, "mode": "cutover"})["status"] == "ok", "cutover: green")
check(srv.table_probe({**lst, "mode": "local"})["status"] == "ok", "not in use: nothing to do")
check(srv.table_probe({"ok": False, "error": "x"})["status"] == "unknown", "a list that cannot be read is unknown, not red")

print(f"store profiles api: {n} checks passed")
