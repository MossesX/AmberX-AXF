"""settings-store@1, console half: the store (settings_store.py), its routes (routes_settings_store.py), the capability
`axf.settings-store@1` and the boot sweep, on a temp data folder.

    python apps/console-web/server/tests/test_settings_store.py      (pytest picks up the test_* functions too)

Covers: the twin answers the engine's fixture (framework/spec/fixtures/settings-store.json: the pure parts and the
whole replay, when the fixture is in the checkout; AXF_SETTINGS_STORE_FIXTURE names another copy), registration
(replace, unchanged writes nothing, refusals leave nothing half-registered), defaults, last save wins, owner-only keys
refused from a session and a service, reset, stale values, unregister, migration, the record layout on disk, the
routes (list / get / set / register, the actor taken from the request, the error frames and statuses), the capability
(a plugin registers only itself and never changes an owner-only key) and the boot sweep (plugin.json list or file,
a bad plugin reported while the rest register, a second run writes nothing).
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
from pathlib import Path
from types import SimpleNamespace
from typing import Any

HERE = Path(__file__).resolve().parent
SERVER = HERE.parent
ROOT = SERVER.parents[2]
sys.path.insert(0, str(SERVER))

from fastapi import FastAPI, Request  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import data_store  # noqa: E402
import plugin_services  # noqa: E402
import routes_settings_store as routes  # noqa: E402
import settings_store as ss  # noqa: E402

FIXTURE = Path(os.environ.get("AXF_SETTINGS_STORE_FIXTURE") or ROOT / "framework/spec/fixtures/settings-store.json")

OWNER = {"kind": "owner", "name": "brett", "via": "console"}
SERVICE = {"kind": "service", "name": "svc:console"}
SESSION = {"kind": "session", "name": "claude-build", "via": "mcp"}

WATCH = [
    {"id": "deadHolderMinutes", "type": "number", "default": 5, "min": 1, "max": 120, "integer": True, "ownerOnly": False, "rules": ["dead-holder"],
     "label": "Dead holder gives way after (minutes)", "legacy": [{"file": "settings.json", "key": "deadHolderMinutes"}]},
    {"id": "enabled", "type": "switch", "default": True, "owner-only": True, "rules": ["ghost-step", "dead-holder"], "label": "Watchdog on"},
    {"id": "ghostStep.action", "type": "choice", "default": "flag", "options": ["flag", "restart", "off"], "ownerOnly": False, "rules": ["ghost-step"]},
]
OTHER = [{"id": "enabled", "type": "switch", "default": False, "ownerOnly": False, "rules": []},
         {"id": "title", "type": "text", "default": "Hello", "maxLength": 20, "ownerOnly": False, "rules": ["dead-holder"]}]


def canon(v: Any) -> str:
    return data_store.canonical(v)


def clock() -> Any:
    """The fixture's clock: starts at 2026-12-08T00:00:00Z and ticks one second per stamp."""
    t = {"s": 0}

    def now() -> str:
        t["s"] += 1
        return f'2026-12-08T00:{t["s"] // 60:02d}:{t["s"] % 60:02d}.000Z'
    return now


def fresh(now: Any = None) -> ss.SettingsStore:
    return ss.SettingsStore(Path(tempfile.mkdtemp(prefix="axf-settings-store-")), now=now)


def code_of(fn: Any) -> str:
    try:
        fn()
    except ss.SettingsStoreError as e:
        return e.code
    return ""


def seeded() -> ss.SettingsStore:
    s = fresh()
    s.register("watchdog", WATCH, actor=SERVICE)
    s.register("sample-plugin", OTHER, actor=SERVICE)
    return s


# ── the engine's fixture ──────────────────────────────────────────────────────────────────────────────────────────────

def _fixture() -> dict[str, Any] | None:
    return json.loads(FIXTURE.read_text("utf-8")) if FIXTURE.is_file() else None


def test_fixture_pure() -> None:
    fx = _fixture()
    if fx is None:
        print(f"  - {FIXTURE.name} is not in this checkout: the pure replay is skipped")
        return
    reg = fx["registry"]
    mine = ss.registry_doc()
    for k in ("schema", "version", "frames", "namespace", "types", "actors", "ownerVia", "codes", "limits", "patterns"):
        assert canon(mine[k]) == canon(reg[k]), f"registry.{k} differs from the engine"
    p = fx["pure"]
    defs = ss.norm_registration(p["definitions"]["plugin"], p["definitions"]["in"])
    assert canon(defs) == canon(p["definitions"]["out"]), "definitions normalise like the engine"
    by_id = {d["id"]: d for d in defs}
    for b in p["badDefinitions"]:
        assert code_of(lambda b=b: ss.norm_registration(b["plugin"], [b["def"]])) == b["code"], b["why"]
    for k in p["keys"]:
        if "code" in k:
            assert code_of(lambda k=k: ss.split_key(k["key"])) == k["code"], k["key"]
        else:
            assert ss.split_key(k["key"]) == k["out"], k["key"]
    for v in p["values"]:
        assert ss.check_value(by_id[v["id"]], v["value"])["ok"] is v["ok"], f'{v["id"]} = {v["value"]!r}'
    for a in p["actors"]:
        assert ss.actor_of(a["in"]) == a["out"], a["in"]
    for w in p["writes"]:
        got = ss.check_write(by_id[w["id"]], w["actor"], w["value"], w["current"])
        assert {k: got[k] for k in ("ok", "code", "unchanged")} == {k: w["out"][k] for k in ("ok", "code", "unchanged")}, w
    for m in p["migrations"]:
        assert canon(ss.plan_migration(defs, m["found"], m["saved"])) == canon(m["out"]), m["name"]


def test_fixture_replay() -> None:
    fx = _fixture()
    if fx is None:
        print(f"  - {FIXTURE.name} is not in this checkout: the store replay is skipped")
        return
    s = fresh(now=clock())
    for i, (step, want) in enumerate(zip(fx["replay"]["steps"], fx["replay"]["answers"], strict=True)):
        op, actor = step["op"], step.get("actor")
        try:
            if op == "register":
                got = s.register(step["plugin"], step["defs"], actor=actor)
            elif op == "unregister":
                got = s.unregister(step["plugin"], actor=actor)
            elif op == "get":
                got = s.get(step["key"])
            elif op == "set":
                got = s.set(step["key"], step["value"], actor=actor)
            elif op == "reset":
                got = s.reset(step["key"], actor=actor)
            elif op == "migrate":
                got = s.migrate(step["plugin"], step["found"], actor=actor)
            elif op == "all":
                got = s.all(**step.get("filter", {}))
            else:
                raise AssertionError(f"step {i}: unknown op {op}")
            answer = {"result": got}
        except ss.SettingsStoreError as e:
            answer = {"code": e.code}
        assert canon(answer) == canon(want), f"step {i} ({op} {step.get('key') or step.get('plugin') or ''}): {answer} != {want}"
        assert answer.get("code", "") == step.get("fail", ""), f"step {i}"


# ── the store ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_register_and_defaults() -> None:
    s = fresh()
    assert code_of(lambda: s.get("watchdog.enabled")) == "unknown_key"
    r = s.register("watchdog", WATCH, actor=SERVICE)
    assert r == {"plugin": "watchdog", "added": ["deadHolderMinutes", "enabled", "ghostStep.action"], "changed": [], "removed": [], "unchanged": False}
    v = s.get("watchdog.enabled")
    assert (v["value"], v["source"], v["ownerOnly"], v["rules"], v["label"]) == (True, "default", True, ["dead-holder", "ghost-step"], "Watchdog on")
    assert s.get("watchdog.ghostStep.action")["label"] == "ghostStep.action"
    assert not (s.dir() / "values").exists(), "a default is read, never written"
    # the same list again writes nothing
    before = (s.dir() / "registry/watchdog.json").read_bytes()
    assert s.register("watchdog", WATCH, actor=SERVICE)["unchanged"] is True
    assert (s.dir() / "registry/watchdog.json").read_bytes() == before
    # a changed and a dropped setting
    nxt = [{**WATCH[0], "max": 60}, WATCH[1]]
    r = s.register("watchdog", nxt, actor=SERVICE)
    assert (r["changed"], r["removed"], r["added"]) == (["deadHolderMinutes"], ["ghostStep.action"], [])
    assert code_of(lambda: s.get("watchdog.ghostStep.action")) == "unknown_key"
    assert s.plugins() == ["watchdog"]


def test_registration_refusals() -> None:
    s = fresh()
    assert code_of(lambda: s.register("watchdog", WATCH, actor=SESSION)) == "not_service"
    assert code_of(lambda: s.register("watchdog", WATCH, actor=None)) == "not_service"
    assert code_of(lambda: s.register("watchdog", WATCH, actor={**SERVICE, "nonHuman": True})) == "not_service"
    assert code_of(lambda: s.register("Watch dog", WATCH, actor=SERVICE)) == "invalid_key"
    assert code_of(lambda: s.register("watchdog", {"settings": WATCH}, actor=SERVICE)) == "invalid_definition"
    assert code_of(lambda: s.register("watchdog", [*WATCH, WATCH[0]], actor=SERVICE)) == "invalid_definition"
    assert code_of(lambda: s.register("watchdog", [*WATCH, {"id": "x", "type": "switch", "default": True, "rules": []}], actor=SERVICE)) == "invalid_definition"
    assert code_of(lambda: s.register("watchdog", [{**WATCH[0], "plugin": "sample-plugin"}], actor=SERVICE)) == "wrong_plugin"
    assert code_of(lambda: s.register("watchdog", [{"id": "n", "type": "number", "default": True, "ownerOnly": False, "rules": []}], actor=SERVICE)) == "invalid_definition"
    assert s.registry() == [] and not (s.dir() / "registry").exists(), "a refused registration registers nothing"
    s.register("watchdog", WATCH, actor=SERVICE)
    opened = [WATCH[0], {**WATCH[1], "owner-only": False}, WATCH[2]]
    assert code_of(lambda: s.register("watchdog", opened, actor=SERVICE)) == "owner_only_lowered"
    assert s.get("watchdog.enabled")["ownerOnly"] is True
    assert s.register("watchdog", opened, actor=OWNER)["changed"] == ["enabled"]
    assert s.get("watchdog.enabled")["ownerOnly"] is False


def test_set_last_save_wins_and_owner_only() -> None:
    s = seeded()
    assert s.set("watchdog.deadHolderMinutes", 10, actor=SESSION)["value"] == 10
    v = s.set("watchdog.deadHolderMinutes", 20, actor=OWNER)
    assert (v["value"], v["source"], v["by"], v["via"]) == (20, "saved", "brett", "console")
    assert s.set("watchdog.deadHolderMinutes", 15, actor=SESSION)["by"] == "claude-build"
    assert s.get("watchdog.deadHolderMinutes")["value"] == 15
    for bad in (0, 121, 2.5, "5", True, None):
        assert code_of(lambda bad=bad: s.set("watchdog.deadHolderMinutes", bad, actor=OWNER)) == "invalid_value", bad
    assert s.get("watchdog.deadHolderMinutes")["value"] == 15
    # owner-only: the owner's alone, however the writer describes itself
    for actor in (SESSION, SERVICE, None, {"kind": "owner", "name": "brett", "via": "mcp"}, {**OWNER, "nonHuman": True}, "owner"):
        assert code_of(lambda actor=actor: s.set("watchdog.enabled", False, actor=actor)) == "owner_only", actor
        assert code_of(lambda actor=actor: s.set("watchdog.enabled", "no", actor=actor)) == "invalid_value", actor
    same = s.set("watchdog.enabled", True, actor=SESSION)  # the value already in force: ok, nothing written
    assert same["unchanged"] is True and same["source"] == "default"
    assert not (s.dir() / "values/watchdog/enabled.json").exists()
    assert s.set("watchdog.enabled", False, actor=OWNER)["value"] is False
    assert code_of(lambda: s.reset("watchdog.enabled", actor=SESSION)) == "owner_only"
    assert s.reset("watchdog.enabled", actor=OWNER)["source"] == "default"
    # two plugins, one id each: two records
    s.set("sample-plugin.enabled", True, actor=SESSION)
    assert (s.get("sample-plugin.enabled")["value"], s.get("watchdog.enabled")["value"]) == (True, True)
    assert code_of(lambda: s.set("watchdog.nope", 1, actor=OWNER)) == "unknown_key"
    assert code_of(lambda: s.set("unregistered.enabled", True, actor=OWNER)) == "unknown_key"
    assert code_of(lambda: s.set("not a key", True, actor=OWNER)) == "invalid_key"
    assert code_of(lambda: s.set("watchdog.../x", True, actor=OWNER)) == "invalid_key"


def test_concurrent_saves_of_one_key() -> None:
    s = seeded()
    errors: list[Exception] = []

    def save(n: int) -> None:
        try:
            s.set("watchdog.deadHolderMinutes", n, actor=SESSION)
        except Exception as e:  # noqa: BLE001
            errors.append(e)
    threads = [threading.Thread(target=save, args=(n,)) for n in range(1, 41)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors, errors
    v = s.get("watchdog.deadHolderMinutes")
    assert v["source"] == "saved" and 1 <= v["value"] <= 40


def test_records_on_disk_and_views() -> None:
    s = seeded()
    s.set("watchdog.ghostStep.action", "restart", actor=SESSION)
    rec = json.loads((s.dir() / "values/watchdog/ghostStep.action.json").read_text())
    assert rec["$axf"] == "settings-value@1" and (rec["key"], rec["plugin"], rec["id"], rec["value"]) == ("watchdog.ghostStep.action", "watchdog", "ghostStep.action", "restart")
    reg = json.loads((s.dir() / "registry/watchdog.json").read_text())
    assert reg["$axf"] == "settings-registration@1" and reg["by"] == "svc:console" and [d["id"] for d in reg["settings"]] == ["deadHolderMinutes", "enabled", "ghostStep.action"]
    assert [v["key"] for v in s.all()] == ["sample-plugin.enabled", "sample-plugin.title", "watchdog.deadHolderMinutes", "watchdog.enabled", "watchdog.ghostStep.action"]
    assert [v["key"] for v in s.all(rule="dead-holder")] == ["sample-plugin.title", "watchdog.deadHolderMinutes", "watchdog.enabled"]
    assert [v["key"] for v in s.all(plugin="sample-plugin")] == ["sample-plugin.enabled", "sample-plugin.title"]
    assert s.all(plugin="nobody") == []
    # a saved value the definition no longer accepts reads as the default, marked stale, until the next save
    s.register("watchdog", [WATCH[0], WATCH[1], {**WATCH[2], "options": ["flag", "off"]}], actor=SERVICE)
    v = s.get("watchdog.ghostStep.action")
    assert (v["value"], v["source"], v.get("stale")) == ("flag", "default", True)
    assert "stale" not in s.set("watchdog.ghostStep.action", "off", actor=SESSION)
    # the default data folder is the console's own, under the namespace name
    assert ss.default_dir().name == "settings-store" and ss.store().dir() == ss.default_dir()


def test_unregister_and_migrate() -> None:
    s = seeded()
    s.set("sample-plugin.enabled", True, actor=SESSION)
    assert code_of(lambda: s.unregister("sample-plugin", actor=SESSION)) == "not_service"
    assert s.unregister("sample-plugin", actor=SERVICE) == {"plugin": "sample-plugin", "registered": True, "removed": 1}
    assert code_of(lambda: s.get("sample-plugin.enabled")) == "unknown_key"
    assert not (s.dir() / "values/sample-plugin/enabled.json").exists()
    assert s.unregister("sample-plugin", actor=SERVICE) == {"plugin": "sample-plugin", "registered": False, "removed": 0}
    found = [{"file": "settings.json", "key": "deadHolderMinutes", "value": 45, "savedAt": "2026-11-01T00:00:00Z"}]
    assert code_of(lambda: s.migrate("watchdog", found, actor=SESSION)) == "not_service"
    assert code_of(lambda: s.migrate("sample-plugin", found, actor=SERVICE)) == "unknown_key"
    r = s.migrate("watchdog", found, actor=SERVICE)
    assert [m["id"] for m in r["moved"]] == ["deadHolderMinutes"] and r["$axf"] == "settings-migration@1"
    v = s.get("watchdog.deadHolderMinutes")
    assert (v["value"], v["via"]) == (45, "migration")
    assert json.loads((s.dir() / "migrations/watchdog.json").read_text())["runs"] == 1
    s.set("watchdog.deadHolderMinutes", 50, actor=SESSION)
    again = s.migrate("watchdog", found, actor=SERVICE)  # never overwrites
    assert again["moved"] == [] and again["skipped"] == [{"id": "deadHolderMinutes", "why": "already-saved"}]
    assert s.get("watchdog.deadHolderMinutes")["value"] == 50


# ── the routes ────────────────────────────────────────────────────────────────────────────────────────────────────────

ADMIN = SimpleNamespace(name="brett", admin=True, via="session")
TOKEN = SimpleNamespace(name="token", admin=True, via="token")


def _client(s: ss.SettingsStore, caller: dict[str, Any]) -> TestClient:
    """An app whose auth leaves `caller["user"]` on the request, as main.py's auth does."""
    def auth(request: Request) -> None:
        request.state.axf_user = caller.get("user")
    app = FastAPI()
    app.include_router(routes.router_for(auth, target=lambda: s))
    app.add_exception_handler(ss.SettingsStoreError, routes.error_response)
    return TestClient(app)


def test_actor_of_request() -> None:
    def req(user: Any, headers: dict[str, str] | None = None) -> Any:
        return SimpleNamespace(state=SimpleNamespace(axf_user=user), headers=headers or {})
    assert routes.actor_of_request(req(ADMIN)) == {"kind": "owner", "name": "brett", "via": "console"}
    assert routes.actor_of_request(req(TOKEN))["kind"] == "session", "the shared token is never the owner"
    assert routes.actor_of_request(req(SimpleNamespace(name="sam", admin=False, via="session")))["kind"] == "session"
    assert routes.actor_of_request(req(None))["kind"] == "session"
    assert routes.actor_of_request(SimpleNamespace())["kind"] == "session"
    # nothing a caller sends makes it the owner or a service
    a = routes.actor_of_request(req(TOKEN, {"x-axf-by": "svc:console", "x-axf-actor": "owner"}))
    assert a == {"kind": "session", "name": "svc:console", "via": "token"} and ss.actor_of(a)["kind"] == "session"


def test_routes() -> None:
    s = seeded()
    caller: dict[str, Any] = {"user": TOKEN}
    c = _client(s, caller)
    r = c.get("/api/settings-store").json()
    assert r["ok"] and r["plugins"] == ["sample-plugin", "watchdog"] and len(r["items"]) == 5
    assert [v["key"] for v in c.get("/api/settings-store", params={"rule": "ghost-step"}).json()["items"]] == ["watchdog.enabled", "watchdog.ghostStep.action"]
    assert [v["key"] for v in c.get("/api/settings-store", params={"plugin": "sample-plugin"}).json()["items"]] == ["sample-plugin.enabled", "sample-plugin.title"]
    assert c.get("/api/settings-store", params={"plugin": "Bad Name"}).status_code == 400
    reg = c.get("/api/settings-store/registry", params={"plugin": "watchdog"}).json()
    assert reg["schema"] == "settings-store@1" and [d["id"] for d in reg["settings"]] == ["deadHolderMinutes", "enabled", "ghostStep.action"]
    assert len(c.get("/api/settings-store/registry").json()["settings"]) == 5
    # get
    g = c.get("/api/settings-store/key/watchdog.ghostStep.action")
    assert g.status_code == 200 and g.json()["value"] == "flag" and g.json()["$axf"] == "settings-view@1"
    g = c.get("/api/settings-store/key/watchdog.nope")
    assert g.status_code == 404 and g.json()["code"] == "unknown_key" and g.json()["ok"] is False and g.json()["key"] == "watchdog.nope"
    assert c.get("/api/settings-store/key/nodots").status_code == 400
    # set, as the token (a session)
    p = c.put("/api/settings-store/key/watchdog.deadHolderMinutes", json={"value": 30}, headers={"x-axf-by": "claude-build-s27"})
    assert p.status_code == 200 and (p.json()["value"], p.json()["by"], p.json()["via"]) == (30, "claude-build-s27", "token")
    assert c.put("/api/settings-store/key/watchdog.deadHolderMinutes", json={"value": "30"}).json()["code"] == "invalid_value"
    assert c.put("/api/settings-store/key/watchdog.deadHolderMinutes", json={}).status_code == 400
    assert c.put("/api/settings-store/key/watchdog.deadHolderMinutes", content=b"not json").status_code == 400
    p = c.put("/api/settings-store/key/watchdog.enabled", json={"value": False, "actor": OWNER, "kind": "owner"})
    assert p.status_code == 403 and p.json()["code"] == "owner_only", "a caller never states its own actor"
    assert c.delete("/api/settings-store/key/watchdog.enabled").status_code == 200, "resetting to the value in force changes nothing"
    assert c.post("/api/settings-store/set", json={"key": "sample-plugin.title", "value": "Hi"}).json()["value"] == "Hi"
    assert c.post("/api/settings-store/set", json={"key": "sample-plugin.title"}).status_code == 400
    form = c.post("/api/settings-store/set", json={"values": {"sample-plugin.enabled": True, "watchdog.enabled": False, "watchdog.enabled2": 1}})
    assert form.status_code == 207 and form.json()["ok"] is False
    assert [v["key"] for v in form.json()["items"]] == ["sample-plugin.enabled"]
    assert sorted((x["key"], x["code"]) for x in form.json()["refused"]) == [("watchdog.enabled", "owner_only"), ("watchdog.enabled2", "unknown_key")]
    assert s.get("sample-plugin.enabled")["value"] is True and s.get("watchdog.enabled")["value"] is True
    # register, as the token: refused
    body = {"plugin": "sample-plugin", "settings": [*OTHER, {"id": "extra", "type": "switch", "default": True, "ownerOnly": False, "rules": []}]}
    r = c.post("/api/settings-store/register", json=body)
    assert r.status_code == 403 and r.json()["code"] == "not_service"
    # the owner's own signed-in session
    caller["user"] = ADMIN
    p = c.put("/api/settings-store/key/watchdog.enabled", json={"value": False})
    assert p.status_code == 200 and (p.json()["value"], p.json()["by"], p.json()["via"]) == (False, "brett", "console")
    form = c.post("/api/settings-store/set", json={"values": {"watchdog.enabled": True, "watchdog.deadHolderMinutes": 7}})
    assert form.status_code == 200 and form.json()["ok"] is True and form.json()["refused"] == []
    r = c.post("/api/settings-store/register", json=body)
    assert r.status_code == 200 and r.json()["added"] == ["extra"] and r.json()["ok"] is True
    assert c.post("/api/settings-store/register", json={"plugin": "sample-plugin", "settings": "x"}).json()["code"] == "invalid_definition"
    assert c.post("/api/settings-store/register", json={"settings": []}).json()["code"] == "invalid_key"
    d = c.delete("/api/settings-store/key/watchdog.deadHolderMinutes")
    assert d.status_code == 200 and (d.json()["value"], d.json()["source"]) == (5, "default")


def test_routes_need_auth() -> None:
    from fastapi import HTTPException

    def deny() -> None:
        raise HTTPException(401, "unauthorized")
    app = FastAPI()
    app.include_router(routes.router_for(deny, target=seeded))
    c = TestClient(app)
    for method, path in (("get", ""), ("get", "/registry"), ("get", "/key/watchdog.enabled"), ("put", "/key/watchdog.enabled"),
                         ("delete", "/key/watchdog.enabled"), ("post", "/set"), ("post", "/register")):
        assert getattr(c, method)(f"/api/settings-store{path}").status_code == 401, f"{method} {path}"


# ── the capability and the boot sweep ─────────────────────────────────────────────────────────────────────────────────

def test_capability() -> None:
    s = fresh()
    plugin_services.configure(lambda folder: folder == "host-plugin")
    try:
        ss.provide("host-plugin", request_actor=routes.actor_of_request, target=s)
        svc = plugin_services.get("axf.settings-store@1")
        assert svc is not None and svc.schema == "settings-store@1"
        assert svc.register("watchdog", WATCH)["added"] == ["deadHolderMinutes", "enabled", "ghostStep.action"]
        assert s._read("registry", "watchdog")["by"] == "svc:plugin:watchdog"  # noqa: SLF001
        assert code_of(lambda: svc.register("watchdog", [{**WATCH[0], "plugin": "sample-plugin"}])) == "wrong_plugin"
        assert svc.get("watchdog.enabled")["value"] is True and svc.value("watchdog.enabled") is True
        assert svc.value("watchdog.nope", "fallback") == "fallback" and svc.value("nobody.x") is None
        assert [v["key"] for v in svc.all(rule="ghost-step")] == ["watchdog.enabled", "watchdog.ghostStep.action"]
        # a plugin saves its own open keys, never an owner-only one, never another plugin's
        assert svc.set("watchdog", "watchdog.deadHolderMinutes", 9)["by"] == "svc:plugin:watchdog"
        assert code_of(lambda: svc.set("watchdog", "watchdog.enabled", False)) == "owner_only"
        assert code_of(lambda: svc.set("sample-plugin", "watchdog.deadHolderMinutes", 1)) == "wrong_plugin"
        assert code_of(lambda: svc.reset("sample-plugin", "watchdog.deadHolderMinutes")) == "wrong_plugin"
        assert svc.reset("watchdog", "watchdog.deadHolderMinutes")["value"] == 5
        # on behalf of a request: the actor comes from the request
        admin = SimpleNamespace(state=SimpleNamespace(axf_user=ADMIN), headers={})
        token = SimpleNamespace(state=SimpleNamespace(axf_user=TOKEN), headers={})
        assert code_of(lambda: svc.set_for(token, "watchdog.enabled", False)) == "owner_only"
        assert svc.set_for(admin, "watchdog.enabled", False)["by"] == "brett"
        assert code_of(lambda: svc.reset_for(token, "watchdog.enabled")) == "owner_only"
        assert svc.reset_for(admin, "watchdog.enabled")["value"] is True
        assert code_of(lambda: ss.SettingsService(s).set_for(admin, "watchdog.enabled", False)) == "owner_only", "no request_actor: everyone is a session"
        assert svc.migrate("watchdog", [{"file": "settings.json", "key": "deadHolderMinutes", "value": 12, "savedAt": ""}])["moved"][0]["value"] == 12
        assert svc.unregister("watchdog")["registered"] is True and s.registry() == []
        # the provider plugin is off: no capability, like any other
        plugin_services.configure(lambda folder: False)
        assert plugin_services.get("axf.settings-store@1") is None
        assert code_of(lambda: ss.provide("", target=s)) == "invalid_key"
    finally:
        plugin_services.withdraw("host-plugin")
        plugin_services.configure(lambda folder: True)


def _plugin(d: Path, name: str, manifest: Any, files: dict[str, Any] | None = None) -> None:
    (d / name).mkdir(parents=True)
    (d / name / "plugin.json").write_text(manifest if isinstance(manifest, str) else json.dumps({"id": name, **manifest}))
    for f, body in (files or {}).items():
        (d / name / f).write_text(json.dumps(body))


def test_boot_sweep() -> None:
    s = fresh()
    d = Path(tempfile.mkdtemp(prefix="axf-settings-plugins-"))
    _plugin(d, "watchdog", {"settings": WATCH})
    _plugin(d, "sample-plugin", {"settings": "settings-store.json"}, {"settings-store.json": {"settings": OTHER}})
    _plugin(d, "list-file", {"settings": "defs.json"}, {"defs.json": OTHER[:1]})
    _plugin(d, "no-settings", {"name": "x"})
    _plugin(d, "empty", {"settings": []})
    _plugin(d, "bad-def", {"settings": [{"id": "x", "type": "switch", "default": True}]})
    _plugin(d, "bad-shape", {"settings": {"x": 1}})
    _plugin(d, "bad-json", "{ not json")
    _plugin(d, "escapes", {"settings": "../watchdog/plugin.json"})
    _plugin(d, "missing-file", {"settings": "nope.json"})
    _plugin(d, "_template", {"settings": OTHER})
    (d / "README.md").write_text("not a plugin")
    (d / "no-manifest").mkdir()
    lines: list[tuple[str, str]] = []
    r = ss.sweep(d, target=s, log=lambda tag, msg: lines.append((tag, msg)))
    assert [x["plugin"] for x in r["registered"]] == ["empty", "list-file", "sample-plugin", "watchdog"]
    assert r["skipped"] == ["no-settings"]
    assert {e["plugin"]: e["code"] for e in r["errors"]} == {"bad-def": "invalid_definition", "bad-shape": "invalid_definition", "bad-json": "unreadable",
                                                             "escapes": "invalid_definition", "missing-file": "invalid_definition"}
    assert s.plugins() == ["empty", "list-file", "sample-plugin", "watchdog"], "one bad plugin never stops the rest"
    assert s.get("watchdog.enabled")["value"] is True and s.get("sample-plugin.title")["value"] == "Hello"
    assert s._read("registry", "watchdog")["by"] == "svc:console"  # noqa: SLF001
    assert lines[0][0] == "settings-store" and "4 plugin(s) registered (4 changed), 5 refused" in lines[0][1] and len(lines) == 6
    # saved values outlive a boot; a second sweep writes nothing
    s.set("watchdog.deadHolderMinutes", 33, actor=SESSION)
    stamp = (s.dir() / "registry/watchdog.json").stat().st_mtime_ns
    again = ss.sweep(d, target=s)
    assert all(x["unchanged"] for x in again["registered"]) and (s.dir() / "registry/watchdog.json").stat().st_mtime_ns == stamp
    assert s.get("watchdog.deadHolderMinutes")["value"] == 33
    # a plugin that stops declaring keeps what it registered (through the capability, say); a boot cannot open an owner-only key
    (d / "sample-plugin/plugin.json").write_text(json.dumps({"id": "sample-plugin"}))
    (d / "watchdog/plugin.json").write_text(json.dumps({"settings": [WATCH[0], {**WATCH[1], "owner-only": False}]}))
    third = ss.sweep(d, target=s)
    assert "sample-plugin" in third["skipped"] and s.get("sample-plugin.title")["value"] == "Hello"
    assert [e["code"] for e in third["errors"] if e["plugin"] == "watchdog"] == ["owner_only_lowered"] and s.get("watchdog.enabled")["ownerOnly"] is True
    assert ss.sweep(d / "nowhere", target=s)["registered"] == []


def test_mount() -> None:
    """The one boot call: routes, the error frame, the capability and the sweep, on the console's own data folder."""
    old = os.environ.get("AXF_STATE")
    tmp = Path(tempfile.mkdtemp(prefix="axf-settings-mount-"))
    os.environ["AXF_STATE"] = str(tmp / "console/state.json")
    d = tmp / "plugins-src"
    _plugin(d, "watchdog", {"settings": WATCH})
    plugin_services.configure(lambda folder: True)
    try:
        app = FastAPI()
        report = routes.mount(app, None, d, folder="watchdog")
        assert [x["plugin"] for x in report["registered"]] == ["watchdog"] and report["errors"] == []
        assert (tmp / "console/settings-store/registry/watchdog.json").is_file()
        c = TestClient(app)
        assert c.get("/api/settings-store/key/watchdog.enabled").json()["value"] is True
        assert c.put("/api/settings-store/key/watchdog.ghostStep.action", json={"value": "off"}).json()["value"] == "off"
        assert plugin_services.get("axf.settings-store@1").value("watchdog.ghostStep.action") == "off"
        assert (tmp / "console/settings-store/values/watchdog/ghostStep.action.json").is_file()
    finally:
        plugin_services.withdraw("watchdog")
        if old is None:
            os.environ.pop("AXF_STATE", None)
        else:
            os.environ["AXF_STATE"] = old


if __name__ == "__main__":
    fails = 0
    for name, fn in sorted((n, f) for n, f in globals().items() if n.startswith("test_") and callable(f)):
        try:
            fn()
            print(f"  ✓ {name}")
        except AssertionError as e:
            fails += 1
            print(f"  ✗ {name}: {e}")
    print("settings-store@1 (console): " + ("all passed" if not fails else f"{fails} failed"))
    sys.exit(1 if fails else 0)
