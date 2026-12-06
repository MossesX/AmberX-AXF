"""Command policy (command-policy@1, server/command_policy.py): what a plugin command does and the policy it gets.

    python apps/console-web/server/tests/test_command_policy.py      (pytest picks up the test_* functions too)

Covers: the golden fixture framework/spec/fixtures/command-policy.json (every case answers its effect, tags, why and
the policy per hold setting; one case at least per effect, tag and policy); the policy table (a read is allowed, a
write runs at once unless it is a VPS write or an account switch, which wait for the veto countdown, a delete or an
irreversible command asks for approval); unknown = approval (no registry, no plugin, no command, nothing to read the
effect from, under either hold); and both routes (POST /api/command-policy/resolve, GET /api/command-policy) over a
registry and plugin.json files built from the fixture, behind the auth dependency.
"""
from __future__ import annotations

import json
import sys
import tempfile
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

HERE = Path(__file__).resolve().parent
SERVER = HERE.parent
ROOT = SERVER.parents[2]
sys.path.insert(0, str(SERVER))

from fastapi import FastAPI, HTTPException  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import command_policy as cp  # noqa: E402
import command_policy_routes as routes  # noqa: E402

FIXTURE = ROOT / "framework" / "spec" / "fixtures" / "command-policy.json"
DOC = json.loads(FIXTURE.read_text(encoding="utf-8"))
CASES: list[dict[str, Any]] = DOC["cases"]
POLICY_OF = {"read": "allow", "delete": "confirm", "irreversible": "confirm", "unknown": "confirm"}  # a write depends on tags and hold


def _expected_policy(effect: str, tags: list[str], hold: str) -> str:
    if effect == "write":
        return "veto" if hold == "all" or tags else "at-once"
    return POLICY_OF[effect]


# ---------------------------------------------------------------------- the golden fixture

def test_fixture_cases() -> None:
    assert cp.FIXTURE == FIXTURE and DOC["$axf"] == cp.FRAME == "command-policy@1"
    assert len(CASES) >= 20, "the fixture has its cases"
    assert len({c["name"] for c in CASES}) == len(CASES), "case names are unique"
    for case in CASES:
        got = cp.fixture_answer(case)
        assert got == case["expect"], f"{case['name']}: expected {case['expect']}, got {got}"
        c = cp.classify_entry(case.get("plugin"), case.get("entry"), case.get("declared"), case.get("args"))
        assert set(c) == {"effect", "tags", "why"} and c["effect"] in cp.EFFECTS and c["why"], case["name"]
        assert c["tags"] == [t for t in cp.TAGS if t in c["tags"]], f"{case['name']}: tags are known ones, in TAGS order"
        for hold in cp.HOLDS:  # the fixture's policies are the table's, not just what the code answers today
            assert case["expect"]["policy"][hold] == _expected_policy(c["effect"], c["tags"], hold), (case["name"], hold)
    assert cp.check_fixture() == [], cp.check_fixture()


def test_fixture_covers_every_row() -> None:
    lists = DOC["lists"]
    assert lists == {"effects": list(cp.EFFECTS), "tags": list(cp.TAGS), "policies": list(cp.POLICIES), "holds": list(cp.HOLDS)}
    expects = [c["expect"] for c in CASES]
    assert {e["effect"] for e in expects} == set(cp.EFFECTS), "one case at least per effect"
    assert {t for e in expects for t in e["tags"]} == set(cp.TAGS), "one case at least per tag"
    assert {p for e in expects for p in e["policy"].values()} == set(cp.POLICIES), "one case at least per policy"
    rows = {(e["effect"], bool(e["tags"])) for e in expects}
    assert {("write", False), ("write", True), ("read", True), ("delete", True)} <= rows, "a tag changes a write only: a tagged read and a tagged delete are cases too"
    # a fixture that drifts is caught: change one expectation in a copy and the check names the case
    doc = json.loads(FIXTURE.read_text(encoding="utf-8"))
    doc["cases"][0]["expect"]["effect"] = "write"
    with tempfile.TemporaryDirectory() as d:
        f = Path(d) / "command-policy.json"
        f.write_text(json.dumps(doc), encoding="utf-8")
        bad = cp.check_fixture(path=f)
    assert len(bad) == 1 and bad[0].startswith(doc["cases"][0]["name"]), bad


# ---------------------------------------------------------------------- the policy table

def test_policy_table() -> None:
    table = {  # (effect, tags) -> policy under hold = tagged (Brett's default), hold = all
        ("read", ()): ("allow", "allow"),
        ("read", ("vps",)): ("allow", "allow"),
        ("write", ()): ("at-once", "veto"),
        ("write", ("vps",)): ("veto", "veto"),
        ("write", ("account-switch",)): ("veto", "veto"),
        ("write", ("vps", "account-switch")): ("veto", "veto"),
        ("delete", ()): ("confirm", "confirm"),
        ("delete", ("vps",)): ("confirm", "confirm"),
        ("irreversible", ()): ("confirm", "confirm"),
        ("irreversible", ("account-switch",)): ("confirm", "confirm"),
        ("unknown", ()): ("confirm", "confirm"),
        ("unknown", ("vps",)): ("confirm", "confirm"),
    }
    for (effect, tags), (tagged, every) in table.items():
        for hold, want in (("tagged", tagged), ("all", every)):
            got = cp.policy_for(effect, list(tags), hold)
            assert got["policy"] == want and got["policyWhy"], (effect, tags, hold, got)
    assert {e for e, _ in table} == set(cp.EFFECTS), "the table has every effect"
    assert cp.policy_for("write")["policy"] == "at-once", "the default hold is tagged: a plain write is not held"
    assert cp.policy_for("write", ["vps"])["policyWhy"] == "a VPS write is held for the veto countdown"
    assert cp.policy_for("write", ["account-switch"])["policyWhy"] == "an account switch is held for the veto countdown"
    assert cp.policy_for("no-such-effect")["policy"] == "confirm", "an effect nobody knows asks too"
    assert cp.hold_setting("all") == "all" and cp.hold_setting("nonsense") == "tagged" and cp.hold_setting(None) in cp.HOLDS
    assert cp.POLICIES == ("allow", "at-once", "veto", "confirm") and cp.POLICY_WORDS["at-once"] == "at once"


# ---------------------------------------------------------------------- a registry built from the fixture

def _fixture_registry() -> dict[str, Any]:
    """The fixture's commands as the registry would have them: one plugin per folder, in case order."""
    plugins: dict[str, dict[str, Any]] = {}
    for case in CASES:
        folder = case["plugin"]["folder"]
        p = plugins.setdefault(folder, {"folder": folder, "app": "console-web", "enabled": True, "commands": []})
        if isinstance(case.get("entry"), dict):
            p["commands"].append(case["entry"])
    return {"plugins": list(plugins.values())}


@contextmanager
def _fixture_console(registry: dict[str, Any] | None) -> Iterator[Path]:
    """Point the module at a temp checkout whose plugin.json files declare what the fixture's cases declare, and at
    `registry` (None = no registry can be read). Everything is put back afterwards."""
    old_root, old_reg = cp.ROOT, cp._registry  # noqa: SLF001
    with tempfile.TemporaryDirectory(prefix="axf-command-policy-") as d:
        root = Path(d)
        items: dict[str, list[dict[str, Any]]] = {}
        for case in CASES:
            if isinstance(case.get("declared"), dict):
                items.setdefault(case["plugin"]["folder"], []).append(case["declared"])
        for folder in {c["plugin"]["folder"] for c in CASES}:
            f = root / cp.PLUGIN_HOMES[0] / folder / "plugin.json"
            f.parent.mkdir(parents=True)
            f.write_text(json.dumps({"id": folder, "commands": {"items": items.get(folder, [])}}), encoding="utf-8")
        cp.ROOT = root
        cp._registry = lambda: registry  # noqa: SLF001
        try:
            yield root
        finally:
            cp.ROOT, cp._registry = old_root, old_reg  # noqa: SLF001


def _client(auth: Any = lambda: None) -> TestClient:
    app = FastAPI()
    app.include_router(routes.router_for(auth))
    return TestClient(app)


# ---------------------------------------------------------------------- unknown = approval

def test_unknown_asks_for_approval() -> None:
    for entry in (None, {}, "not a command", {"id": "mystery"}, {"id": "odd", "run": {"route": {"method": "TRACE", "path": "/odd"}}}):
        c = cp.classify_entry({"folder": "plan-notes"}, entry)  # type: ignore[arg-type]
        assert c["effect"] == "unknown" and c["tags"] == [] and c["why"], (entry, c)
        for hold in cp.HOLDS:
            assert cp.policy_for(c["effect"], c["tags"], hold)["policy"] == "confirm", (entry, hold)
    reg = _fixture_registry()
    with _fixture_console(reg):
        asks = {  # (plugin, command) -> a word of why
            ("nope", "add"): "no plugin nope",
            ("plan-notes", "nope"): "plan-notes has no command nope",
            ("plan-notes", ""): "plan-notes has no command (none named)",
            ("", "no_such_tool"): "no command or tool no_such_tool",
            ("nope/add", ""): "no plugin nope",
            ("plan-notes", "mystery"): "no declared effect",
            ("plan-notes", "odd"): "no declared effect",
        }
        for (plugin, command), why in asks.items():
            for hold in cp.HOLDS:
                r = cp.resolve(plugin, command, {}, hold)
                assert r["effect"] == "unknown" and r["policy"] == "confirm" and why in r["why"], (plugin, command, hold, r)
                assert r["policyWhy"] == "a command that cannot be read asks for approval" and r["hold"] == hold
            assert cp.classify(plugin, command) == {"effect": "unknown", "tags": [], "why": cp.resolve(plugin, command)["why"]}
        assert cp.resolve("nope", "add")["known"] is False and cp.resolve("plan-notes", "nope")["known"] is False
        assert cp.resolve("plan-notes", "mystery")["known"] is True, "a command that is there but unreadable is known, and still asks"
    with _fixture_console(None):  # no registry at all (the plugin that provides it is off): nothing is let through
        for plugin, command in (("plan-notes", "state"), ("plan-notes", "add"), ("", "plan_notes_add")):
            r = cp.resolve(plugin, command)
            assert r["effect"] == "unknown" and r["policy"] == "confirm" and r["known"] is False and "registry cannot be read" in r["why"], r
        out = cp.listing()
        assert out["ok"] is False and out["items"] == [] and out["total"] == 0 and "message" in out


def test_resolve_names() -> None:
    """A command is found by plugin + id, by <plugin>/<command> (plugin_run's path), by its tool name, with _ for -."""
    with _fixture_console(_fixture_registry()):
        want = {"effect": "delete", "policy": "confirm", "plugin": "plan-notes", "command": "trash-empty", "tool": "plan_notes_trash_empty", "known": True}
        for plugin, command in (("plan-notes", "trash-empty"), ("plan-notes", "trash_empty"), ("", "plan-notes/trash-empty"), ("plan-notes/trash-empty", ""),
                                ("", "plan_notes_trash_empty"), ("console-web:plan-notes", "trash-empty")):
            r = cp.resolve(plugin, command)
            assert {k: r[k] for k in want} == want, (plugin, command, r)
        r = cp.resolve("claude-accounts", "use")
        assert (r["effect"], r["tags"], r["policy"]) == ("write", ["account-switch"], "veto")
        assert cp.resolve("claude-accounts", "use", hold="all")["policy"] == "veto"
        assert cp.resolve("plan-notes", "add")["policy"] == "at-once" and cp.resolve("plan-notes", "add", hold="all")["policy"] == "veto"
        assert cp.resolve("plan-notes", "add", {"title": "x"}) == cp.resolve("plan-notes", "add"), "no effect depends on the input today"


# ---------------------------------------------------------------------- both routes

def test_route_resolve() -> None:
    with _fixture_console(_fixture_registry()):
        c = _client()
        seen = 0
        for case in CASES:
            entry, expect = case.get("entry"), case["expect"]
            folder = case["plugin"]["folder"]
            if not isinstance(entry, dict):  # "no such command": ask for one the plugin doesn't have
                for hold in cp.HOLDS:
                    r = c.post("/api/command-policy/resolve", json={"plugin": folder, "command": "no-such-command", "hold": hold}).json()
                    assert (r["effect"], r["tags"], r["policy"], r["known"]) == ("unknown", [], "confirm", False), (case["name"], r)
                continue
            for hold in cp.HOLDS:
                res = c.post("/api/command-policy/resolve", json={"plugin": folder, "command": entry["id"], "args": case.get("args") or {}, "hold": hold})
                assert res.status_code == 200, (case["name"], res.text)
                r = res.json()
                assert r["$axf"] == "command-policy@1" and r["ok"] is True and r["hold"] == hold and r["known"] is True, (case["name"], r)
                assert {k: r[k] for k in ("effect", "tags", "why")} == {k: expect[k] for k in ("effect", "tags", "why")}, (case["name"], r)
                assert r["policy"] == expect["policy"][hold] and r["policyWhy"], (case["name"], hold, r)
                assert (r["plugin"], r["command"]) == (folder, entry["id"]) and r["tool"] == f"{folder}_{entry['id']}".replace("-", "_")
            seen += 1
        assert seen >= 20

        post = lambda body: c.post("/api/command-policy/resolve", json=body)  # noqa: E731
        base = post({"plugin": "plan-notes", "command": "add"}).json()
        assert base["policy"] == "at-once" and base["hold"] == "tagged", "no hold sent: Brett's default"
        for body in ({"command": "plan-notes/add"}, {"plugin": "plan-notes/add"}, {"path": "plan-notes/add"}, {"command": "plan_notes_add"},
                     {"plugin": "plan-notes", "command": "add", "input": {"title": "x"}}):
            assert post(body).json() == base, body
        assert post({"plugin": "plan-notes", "command": "item-delete"}).json()["policy"] == "confirm"
        assert post({"plugin": "web-terminal", "command": "sessions-run"}).json()["policy"] == "veto"
        r = post({"plugin": "nope", "command": "add"})
        assert r.status_code == 200 and r.json()["policy"] == "confirm" and r.json()["known"] is False, "an unknown command is an answer (approval), not an error"
        for body in ({}, {"plugin": "", "command": ""}, {"plugin": 3, "command": "add"}, {"plugin": "plan-notes", "command": ["add"]}):
            assert post(body).status_code == 400, body
        assert post({"plugin": "plan-notes", "command": "add", "hold": "sometimes"}).status_code == 400
    with _fixture_console(None):
        r = _client().post("/api/command-policy/resolve", json={"plugin": "plan-notes", "command": "add"}).json()
        assert r["effect"] == "unknown" and r["policy"] == "confirm", "no registry: the route answers approval"


def test_route_list() -> None:
    reg = _fixture_registry()
    commands = [(p["folder"], e) for p in reg["plugins"] for e in p["commands"]]
    by_id = {(c["plugin"]["folder"], c["entry"]["id"]): c["expect"] for c in CASES if isinstance(c.get("entry"), dict)}
    with _fixture_console(reg):
        c = _client()
        out = c.get("/api/command-policy").json()
        assert out["$axf"] == "command-policy@1" and out["ok"] is True and out["hold"] == "tagged"
        assert out["total"] == out["shown"] == len(out["items"]) == len(commands)
        assert out["effects"] == list(cp.EFFECTS) and out["tags"] == list(cp.TAGS) and out["holds"] == list(cp.HOLDS)
        assert out["policies"] == [{"id": "allow", "label": "allow"}, {"id": "at-once", "label": "at once"}, {"id": "veto", "label": "veto"}, {"id": "confirm", "label": "confirm"}]
        for row in out["items"]:
            expect = by_id[(row["plugin"], row["command"])]
            assert (row["effect"], row["tags"], row["why"], row["policy"]) == (expect["effect"], expect["tags"], expect["why"], expect["policy"]["tagged"]), row
            assert row["tool"] and row["enabled"] is True and ("route" in row or "action" in row or row["effect"] == "unknown"), row
        counts = out["counts"]
        assert sum(counts["effect"].values()) == sum(counts["policy"].values()) == out["total"]
        assert counts["policy"] == {p: sum(1 for e in by_id.values() if e["policy"]["tagged"] == p) for p in cp.POLICIES}
        assert counts["tag"] == {t: sum(1 for e in by_id.values() if t in e["tags"]) for t in cp.TAGS}
        assert all(counts["effect"][e] > 0 for e in cp.EFFECTS) and all(counts["policy"][p] > 0 for p in cp.POLICIES)

        every = c.get("/api/command-policy", params={"hold": "all"}).json()
        assert every["hold"] == "all" and every["counts"]["policy"]["at-once"] == 0
        assert every["counts"]["policy"]["veto"] == counts["effect"]["write"], "hold = all: every write waits for the countdown"
        assert every["counts"]["policy"]["confirm"] == counts["policy"]["confirm"] and every["counts"]["policy"]["allow"] == counts["policy"]["allow"]

        get = lambda **q: c.get("/api/command-policy", params=q).json()  # noqa: E731
        assert {r["plugin"] for r in get(plugin="claude-accounts")["items"]} == {"claude-accounts"}
        for policy in cp.POLICIES:
            rows = get(policy=policy)
            assert rows["shown"] == counts["policy"][policy] and {r["policy"] for r in rows["items"]} == {policy}
            assert rows["total"] == out["total"] and rows["counts"] == counts, "a filter narrows the rows, not the totals"
        assert get(policy="at once")["shown"] == counts["policy"]["at-once"], "at once reads the same as at-once"
        assert {r["effect"] for r in get(effect="delete")["items"]} == {"delete"}
        assert get(tag="vps")["shown"] == counts["tag"]["vps"] and all("vps" in r["tags"] for r in get(tag="vps")["items"])
        assert [r["command"] for r in get(q="claude switch")["items"]] == ["action-switch"]
        assert get(plugin="plan-notes", policy="confirm", effect="irreversible")["shown"] == 3
        assert get(plugin="no-such-plugin") | {"items": None} == out | {"items": None, "shown": 0}
        assert c.get("/api/command-policy", params={"hold": "sometimes"}).status_code == 400
    with _fixture_console(None):
        out = _client().get("/api/command-policy").json()
        assert out["ok"] is False and out["items"] == [] and out["shown"] == 0 and "cannot be read" in out["message"]


def test_routes_behind_auth() -> None:
    def deny() -> None:
        raise HTTPException(401, "sign in")

    with _fixture_console(_fixture_registry()):
        c = _client(deny)
        assert c.get("/api/command-policy").status_code == 401
        assert c.post("/api/command-policy/resolve", json={"plugin": "plan-notes", "command": "add"}).status_code == 401
    src = (SERVER / "main.py").read_text(encoding="utf-8")
    assert '__import__("command_policy_routes").router_for(auth)' in src, "main.py mounts both routes behind the console's auth"


# ---------------------------------------------------------------------- the registry it reads when none is passed

def test_registry_comes_from_the_capability() -> None:
    import plugin_services
    had = plugin_services._services.get("plugin-commands@1")  # noqa: SLF001 — put back below
    reg = _fixture_registry()
    try:
        plugin_services.provide("plugin-commands@1", type("Fake", (), {"registry": staticmethod(lambda: reg)})(), folder="fake-plugin-commands")
        assert cp._registry() is reg  # noqa: SLF001
        plugin_services.provide("plugin-commands@1", type("Broken", (), {"registry": staticmethod(lambda: 1 / 0)})(), folder="fake-plugin-commands")
        assert cp._registry() is None, "a registry that fails to read is no registry (every command unknown), never an error"  # noqa: SLF001
        plugin_services.withdraw("fake-plugin-commands")
        assert cp._registry() is None, "no provider: no registry"  # noqa: SLF001
    finally:
        plugin_services.withdraw("fake-plugin-commands")
        if had:
            plugin_services._services["plugin-commands@1"] = had  # noqa: SLF001


TESTS = (test_fixture_cases, test_fixture_covers_every_row, test_policy_table, test_unknown_asks_for_approval, test_resolve_names,
         test_route_resolve, test_route_list, test_routes_behind_auth, test_registry_comes_from_the_capability)

if __name__ == "__main__":
    for t in TESTS:
        t()
    print(f"✓ command policy — {len(CASES)} fixture cases, the policy table, unknown = approval, POST /api/command-policy/resolve and GET /api/command-policy")
