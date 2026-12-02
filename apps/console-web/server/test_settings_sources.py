"""Self-test for the settings-sources@1 resolver (python apps/console-web/server/test_settings_sources.py; pytest
picks the test_* functions up too).

1. The Python resolver gives the answer the shared fixture expects for every case: the same file the JS resolver
   replays (framework/spec/check-settings-sources.mjs), so the twins cannot drift.
2. A write to a key from any store that is not its owner is refused; guard_write raises with the owner named.
3. The real registry loads (the framework's file plus every plugin part) and its own owners may write their keys.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import settings_sources as SS  # noqa: E402

FIXTURE = json.loads((SS.ROOT / "framework" / "spec" / "fixtures" / "settings-sources.json").read_text(encoding="utf-8"))
REG = FIXTURE["registry"]


def test_fixture_cases() -> None:
    assert len(FIXTURE["cases"]) >= 10
    for c in FIXTURE["cases"]:
        r = SS.check_write(REG, c["key"], c["store"])
        got = {"ok": r["ok"], "code": r["code"], "known": r["known"], "owner": (r["owner"] or {}).get("id", "")}
        want = {k: c[k] for k in ("ok", "code", "known", "owner")}
        assert got == want, f'{c["name"]}: {got} != {want}'


def test_fixture_scopes() -> None:
    assert len(FIXTURE["scopeOf"]) >= 4
    for c in FIXTURE["scopeOf"]:
        assert SS.scope_of(FIXTURE["registry"], c["file"], c["decl"]) == c["scope"], c


def test_fixture_resolve() -> None:
    for c in FIXTURE["resolve"]:
        r = SS.resolve_key(REG, c["key"], c["store"])
        assert (r["key"], r["module"], r["alias"]) == (c["to"], c["module"], c["alias"]), f'{c["key"]}: {r}'


def test_guard_refuses_a_store_that_is_not_the_owner() -> None:
    assert SS.guard_write(REG, "maxBuilds", "framework/cli/build-limit.mjs")["ok"] is True
    for key, store, code in (("maxBuilds", "plugin:agent-slots/server/routes.py", "not_owner"), ("limits.building", "plugin:build-orchestrator/pipeline.mjs", "not_owner"), ("autoQueue", "plugin:build-orchestrator/pipeline.mjs", "alias")):
        try:
            SS.guard_write(REG, key, store)
        except SS.SettingsSourceError as e:
            assert e.code == code and e.owner and e.owner["module"] and e.owner["key"] in str(e) or e.owner["module"] in str(e)
        else:
            raise AssertionError(f"{key} from {store} was not refused")


def test_real_registry() -> None:
    reg = SS.registry()
    assert len(reg["files"]) >= 2 and len(reg["sources"]) >= 4
    for s in reg["sources"]:
        st = s["store"]
        key = SS.owned_key(s)  # `<scope>.<key>` for a scoped store, else the key
        assert SS.check_write(reg, key, st["module"])["ok"] is True, s["id"]
        assert SS.check_write(reg, key, "plugin:nobody/store.py")["code"] == "not_owner", s["id"]
        for a in s.get("aliases") or []:
            assert SS.check_write(reg, a["key"], a["module"])["code"] == "alias", a["key"]
    assert SS.registry() is reg, "cached until a registry file changes"


if __name__ == "__main__":
    n = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            n += 1
    print(f"settings-sources (python): {n} tests passed")
