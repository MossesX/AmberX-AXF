"""Self-test for the build ID endpoint (python apps/console-web/server/test_build_id.py; pytest picks the test_*
functions up too).

1. POST /api/build-id runs the one maker in Node and answers its id and provenance record; the same title twice gets
   two different ids; the surface that asked (`via`) and who asked are on the record.
2. GET /api/build-id/<id> answers the state: made or not, the gate's answer, the provenance.
3. Bad bodies are refused with the field named; without the console token nothing is made.
4. Nothing in this server makes an id: the module has no id-making code, only the call to the maker's CLI.

The maker writes to a temp records folder and a temp builds store (AXF_BUILD_IDS_DIR, AXF_BUILDS_STORE); the real
store, Plan Studio and axf-data are never touched.
"""
from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
TMP = tempfile.mkdtemp(prefix="axf-build-id-")
os.environ.update({"AXF_BUILD_IDS_DIR": str(Path(TMP) / "ids"), "AXF_BUILDS_STORE": str(Path(TMP) / "store.json"), "AXF_DATA_URL": "off",
                   "AXF_BUILDS_LIVE": "0", "AXF_BUILDS_EXPORT": "0", "AXF_BUILD_HOOKS": "0"})
os.environ.pop("AXF_PLAN_TREE_DIR", None)
import build_id as BI  # noqa: E402
from fastapi import FastAPI, HTTPException, Request  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

TOKEN = "test-token"


def _auth(request: Request) -> None:
    if request.headers.get("authorization") != f"Bearer {TOKEN}":
        raise HTTPException(401, "console token required")
    request.state.axf_user = {"name": "Brett"}


def _client() -> TestClient:
    app = FastAPI()
    app.include_router(BI.router_for(_auth))
    return TestClient(app)


H = {"authorization": f"Bearer {TOKEN}"}


def test_create_and_get() -> None:
    c = _client()
    one = c.post("/api/build-id", json={"title": "One build ID made on the VPS", "via": "button"}, headers=H)
    assert one.status_code == 200, one.text
    a = one.json()
    assert a["ok"] and a["id"] == "one-build-id-made-on-the-vps"
    assert a["record"] == {**a["record"], "$axf": "build-id-record@1", "id": a["id"], "origin": "plan-studio", "via": "button", "by": "Brett", "plan": a["id"]}
    b = c.post("/api/build-id", json={"title": "One build ID made on the VPS", "via": "mcp", "by": "claude"}, headers=H).json()
    assert b["id"] == "one-build-id-made-on-the-vps-2" and b["record"]["via"] == "mcp" and b["record"]["by"] == "claude"
    st = c.get(f"/api/build-id/{a['id']}", headers=H).json()
    assert st["made"] is True and st["valid"] is True and st["landed"] is False and st["status"] == "" and st["gate"] == {"ok": True, "id": a["id"]}
    assert st["record"]["origin"] == "plan-studio"
    none = c.get("/api/build-id/never-made", headers=H).json()
    assert none["made"] is False and none["gate"]["ok"] is False and none["gate"]["reason"] == "not-from-plan-studio"
    bad = c.get("/api/build-id/Not_An_Id", headers=H).json()
    assert bad["valid"] is False and bad["gate"]["reason"] == "bad-format"
    listed = c.get("/api/build-id", headers=H).json()
    assert sorted(r["id"] for r in listed["records"]) == sorted([a["id"], b["id"]])


def test_refusals() -> None:
    c = _client()
    assert c.post("/api/build-id", json={"title": "x"}).status_code == 401
    assert c.get("/api/build-id/x").status_code == 401
    for body, word in (({}, "title"), ({"title": "  "}, "title"), ({"title": "x", "via": "migration"}, "via"), ({"title": "x", "via": "carrier-pigeon"}, "via"), ({"title": "x", "plan": 3}, "plan")):
        r = c.post("/api/build-id", json=body, headers=H)
        assert r.status_code == 400 and word in r.json()["detail"], (body, r.text)
    # a title with nothing to name an id from is the maker's refusal, passed on
    r = c.post("/api/build-id", json={"title": "!!!"}, headers=H)
    assert r.status_code == 502 and "title" in r.json()["detail"]


def test_python_makes_no_id() -> None:
    src = (HERE / "build_id.py").read_text(encoding="utf-8")
    code = src.split('"""', 2)[2]
    for word in ("slug", "lower()", "re.sub", "uuid", "random", "secrets"):
        assert word not in code, f"build_id.py must not make ids ({word})"
    assert "build-id.mjs" in code


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print(f"  ok {name}")
    print("build-id endpoint: all checks passed")
