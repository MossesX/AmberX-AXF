"""server/routers/imports.py with a fake store: python3 -m pytest apps/text-threads/server/tests/test_imports_api.py"""
from __future__ import annotations

import importlib.util
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient

ROUTER_FILE = Path(__file__).resolve().parents[1] / "routers" / "imports.py"
_spec = importlib.util.spec_from_file_location("tt_routers_imports", ROUTER_FILE)
imports = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(imports)

ROW_1 = {
    "id": 1,
    "filename": "sms-2026-11-01.xml",
    "size_bytes": 412_000_000,
    "status": "done",
    "claimed_count": 105,
    "sms_count": 80,
    "mms_count": 22,
    "attachment_count": 9,
    "new_messages": 102,
    "error": None,
    "created_at": "2026-11-01T10:00:00+00:00",
    "finished_at": "2026-11-01T10:05:00+00:00",
}
ROW_2 = {**ROW_1, "id": 2, "filename": "sms-2026-12-01.xml", "status": "importing", "claimed_count": None,
         "sms_count": 0, "mms_count": 0, "attachment_count": 0, "new_messages": 0, "finished_at": None}
THREADS_1 = [
    {"thread_id": 7, "name": "Johnny", "numbers": ["+15551230001"], "is_group": False,
     "sms": 70, "mms": 20, "attachments": 8, "new_messages": 90},
    {"thread_id": 9, "name": "", "numbers": ["+15551230002", "+15551230003"], "is_group": True,
     "sms": 10, "mms": 2, "attachments": 1, "new_messages": 12},
]


class FakeStore:
    def __init__(self) -> None:
        self.asked: list = []

    def list_imports(self) -> list[dict]:
        return [dict(ROW_2), dict(ROW_1)]

    def get_import(self, id):  # noqa: A002 - the store's own signature
        self.asked.append(id)
        if id == 1:
            return {**ROW_1, "threads": [dict(t) for t in THREADS_1]}
        if id == 2:
            return {**ROW_2, "threads": []}
        return None


def make_client(admin: bool = True) -> tuple[TestClient, FakeStore]:
    def require_admin(request: Request) -> dict:
        if not admin:
            raise HTTPException(status_code=401, detail="sign in at axHub first")
        return {"name": "test", "role": "admin"}

    store = FakeStore()
    ctx = SimpleNamespace(store=store, config=SimpleNamespace(), require_admin=require_admin)
    app = FastAPI()
    app.include_router(imports.build_router(ctx))
    return TestClient(app), store


CAMEL_KEYS = {"id", "filename", "sizeBytes", "status", "claimedCount", "smsCount", "mmsCount", "attachmentCount",
              "newMessages", "error", "createdAt", "finishedAt"}


def test_list_is_camel_case_in_store_order() -> None:
    client, _ = make_client()
    res = client.get("/api/imports")
    assert res.status_code == 200
    rows = res.json()
    assert [r["id"] for r in rows] == [2, 1]
    assert set(rows[1]) == CAMEL_KEYS
    assert rows[1]["sizeBytes"] == 412_000_000
    assert rows[1]["claimedCount"] == 105
    assert rows[1]["smsCount"] == 80 and rows[1]["mmsCount"] == 22
    assert rows[1]["attachmentCount"] == 9 and rows[1]["newMessages"] == 102
    assert rows[1]["finishedAt"] == "2026-11-01T10:05:00+00:00"
    assert rows[0]["finishedAt"] is None and rows[0]["status"] == "importing"


def test_detail_has_threads_totals_and_shortfall() -> None:
    client, store = make_client()
    res = client.get("/api/imports/1")
    assert res.status_code == 200
    body = res.json()
    assert store.asked == [1]
    assert CAMEL_KEYS <= set(body)
    assert body["threads"][0] == {"threadId": 7, "name": "Johnny", "numbers": ["+15551230001"], "isGroup": False,
                                  "sms": 70, "mms": 20, "attachments": 8, "newMessages": 90}
    assert body["threads"][1]["isGroup"] is True and body["threads"][1]["name"] == ""
    assert body["missing"] == 3  # 105 claimed - (80 + 22)
    assert body["totals"] == {"threads": 2, "sms": 80, "mms": 22, "messages": 102, "attachments": 9,
                              "newMessages": 102, "claimed": 105, "missing": 3}


def test_detail_without_claimed_count_has_no_missing() -> None:
    client, _ = make_client()
    body = client.get("/api/imports/2").json()
    assert body["threads"] == []
    assert body["missing"] is None
    assert body["totals"]["missing"] is None and body["totals"]["threads"] == 0


def test_nothing_missing_is_zero() -> None:
    report = imports.import_report({**ROW_1, "claimed_count": 102, "threads": []})
    assert report["missing"] == 0


@pytest.mark.parametrize("path", ["/api/imports/99", "/api/imports/abc"])
def test_unknown_import_is_404(path: str) -> None:
    client, _ = make_client()
    res = client.get(path)
    assert res.status_code == 404


@pytest.mark.parametrize("path", ["/api/imports", "/api/imports/1", "/api/imports/99"])
def test_every_route_needs_an_admin(path: str) -> None:
    client, store = make_client(admin=False)
    res = client.get(path)
    assert res.status_code == 401
    assert store.asked == []
