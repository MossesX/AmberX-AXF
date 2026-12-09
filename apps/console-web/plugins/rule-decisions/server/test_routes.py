"""Rule decisions: the seed holds every rule of the review, the routes list, get and log it, and a missing data file is
seeded once through the data layer.

    python apps/console-web/plugins/rule-decisions/server/test_routes.py
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SERVER = HERE.parents[2] / "server"
DATA = Path(tempfile.mkdtemp(prefix="rule-decisions-"))
os.environ["AXF_PLUGINS_DATA_DIR"] = str(DATA)
sys.path.insert(0, str(SERVER))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import plugin_services  # noqa: E402

spec = importlib.util.spec_from_file_location("rule_decisions_plugin", HERE / "__init__.py", submodule_search_locations=[str(HERE)])
plugin = importlib.util.module_from_spec(spec)  # type: ignore[arg-type]
sys.modules["rule_decisions_plugin"] = plugin
spec.loader.exec_module(plugin)  # type: ignore[union-attr]

SEED = json.loads(plugin.SEED.read_text("utf-8"))
BASE = "/api/plugins/rule-decisions"
passed = 0


def check(cond: bool, what: str) -> None:
    global passed
    if not cond:
        raise AssertionError(what)
    passed += 1


def client() -> TestClient:
    app = FastAPI()
    app.include_router(plugin.router, prefix=BASE)
    return TestClient(app)


def test_seed_shape() -> None:
    e = SEED["entries"]
    check(SEED["$axf"] == "rule-decisions@1", "seed schema")
    nums = [x["number"] for x in e if x["number"] is not None]
    check(sorted(nums) == list(range(1, 85)), "every one of the 84 rules has exactly one entry")
    added = {x["id"] for x in e if x["number"] is None}
    check(added == {"new-one-build-at-a-time", "new-fix-lands-first", "new-builds-store-fields"}, f"the review's new rules and items: {added}")
    ids = [x["id"] for x in e]
    check(len(ids) == len(set(ids)), "entry ids are unique")
    for x in e:
        for f in ("rule", "decision", "behind", "whyKept", "decisionType", "decidedBy", "applied", "planItem"):
            check(bool(x.get(f)), f"{x['id']} has {f}")
        check(x["decisionType"] in plugin.DECISION_TYPES, f"{x['id']} decision type")
        check(x["decidedBy"] in plugin.DECIDERS, f"{x['id']} decided by Brett or Amber")
        check(x["kept"] == (x["decisionType"] not in ("delete", "merge")), f"{x['id']} kept matches its type")
        check(x["applied"]["state"] in plugin.APPLIED, f"{x['id']} applied state")
        check(x["area"] in plugin.AREAS, f"{x['id']} area")
        for c in x["conflicts"]:
            check(c["with"] in ids and c["with"] != x["id"], f"{x['id']} conflict names a real other entry: {c['with']}")
            check(bool(c["explained"]) and bool(c["settled"]), f"{x['id']} conflict with {c['with']} is explained and settled")
        if x["decisionType"] == "merge":
            check(x["mergedInto"] in ids, f"{x['id']} merges into a real entry")
            target = next(t for t in e if t["id"] == x["mergedInto"])
            check(x["id"] in target["takesIn"], f"{x['mergedInto']} lists {x['id']} as taken in")
    by = {x["number"]: x for x in e if x["number"] is not None}
    check(all(by[n]["decidedBy"] == "Brett" for n in range(1, 40)), "Brett decided 1 to 39")
    check(all(by[n]["decidedBy"] == "Amber" for n in range(40, 85) if n != 65), "Amber decided 40 to 84 (Brett handed them over)")
    check(by[65]["decidedBy"] == "Brett", "65 was kept by Brett himself")
    check(by[45]["mergedInto"] is None and by[45]["decisionType"] == "delete" and any(c["with"] == "rule-7" for c in by[45]["conflicts"]), "45 is deleted as 7's duplicate")
    check(by[21]["ruleId"] == "ci-checks" and by[66]["ruleId"] == "pull-main-every-step" and by[71]["ruleId"] == "clear-stale-slots", "rule numbers map to build rule ids")
    check(by[77]["setting"] == "staleMin" and by[84]["setting"] == "fillSlots", "76 to 84 are the watchdog settings")


def test_list_and_filters() -> None:
    c = client()
    r = c.get(f"{BASE}/decisions")
    check(r.status_code == 200, f"list answers: {r.status_code}")
    d = r.json()
    check(d["$axf"] == "rule-decisions@1" and d["counts"]["total"] == 87 and d["counts"]["rules"] == 84 and d["counts"]["added"] == 3, f"counts: {d['counts']}")
    check([x["id"] for x in d["entries"]] == [x["id"] for x in SEED["entries"]], "review order")
    check("behind" not in d["entries"][0] and "conflictsWith" in d["entries"][0], "list rows are summaries")
    amber = c.get(f"{BASE}/decisions", params={"decidedBy": "amber"}).json()
    check(amber["counts"]["shown"] == 44 and all(x["decidedBy"] == "Amber" for x in amber["entries"]), "decidedBy filter")
    gone = c.get(f"{BASE}/decisions", params={"kept": "false"}).json()["entries"]
    check(gone and all(not x["kept"] for x in gone) and {"rule-21", "rule-45", "rule-62"} <= {x["id"] for x in gone}, "kept=false lists deleted and merged rules")
    merges = c.get(f"{BASE}/decisions", params={"decisionType": "merge"}).json()["entries"]
    check({x["id"] for x in merges} == {"rule-42", "rule-58", "rule-62", "rule-67", "rule-68", "rule-71", "rule-72"}, "merge filter")
    q = c.get(f"{BASE}/decisions", params={"q": "threads"}).json()["entries"]
    check("rule-23" in {x["id"] for x in q}, "word search reaches the text behind a decision")
    check(c.get(f"{BASE}/decisions", params={"decisionType": "maybe"}).status_code == 400, "bad decision type refused")
    check(c.get(f"{BASE}/decisions", params={"kept": "sometimes"}).status_code == 400, "bad kept refused")


def test_get() -> None:
    c = client()
    for key in ("rule-7", "7", "merge-queue-only", "staleMin", "new-fix-lands-first"):
        r = c.get(f"{BASE}/decisions/{key}")
        check(r.status_code == 200, f"get {key}: {r.status_code}")
    e = c.get(f"{BASE}/decisions/45").json()
    check(e["entry"]["id"] == "rule-45" and e["entry"]["behind"].startswith("Amber's call"), "the full text behind 45")
    seven = c.get(f"{BASE}/decisions/rule-7").json()
    check(any(x["id"] == "rule-45" for x in seven["conflictedBy"]), "7 shows the entries whose conflicts name it")
    check(c.get(f"{BASE}/decisions/no-such-rule").status_code == 404, "unknown key is 404")
    check(c.get(f"{BASE}/decisions/85").status_code == 404, "rule 85 does not exist")


def test_seeding_and_log() -> None:
    f = DATA / "rule-decisions" / "decisions.json"
    check(f.is_file(), "the first read seeded the data file")
    check(json.loads(f.read_text("utf-8"))["entries"] == SEED["entries"], "seeded copy matches the seed")
    c = client()
    log = c.get(f"{BASE}/log").json()["entries"]
    check(len(log) == 1 and log[0]["op"] == "seed" and log[0]["count"] == 87, f"one seed line: {log}")
    c.get(f"{BASE}/decisions")
    check(len(c.get(f"{BASE}/log").json()["entries"]) == 1, "an existing record is not seeded again")
    doc = json.loads(f.read_text("utf-8"))
    doc["entries"][0]["whyKept"] = "edited in the data folder"
    f.write_text(json.dumps(doc))
    check(c.get(f"{BASE}/decisions/rule-1").json()["entry"]["whyKept"] == "edited in the data folder" and c.get(f"{BASE}/decisions").json()["source"] == "data", "the data file wins over the seed")
    f.write_text("{not json")
    d = c.get(f"{BASE}/decisions").json()
    check(d["source"] == "seed" and d["counts"]["total"] == 87, "an unreadable data file answers from the seed")
    check(len(c.get(f"{BASE}/log").json()["entries"]) == 1, "and does not overwrite it")
    check(c.get(f"{BASE}/log", params={"limit": 0}).status_code == 400, "bad limit refused")


def test_service() -> None:
    svc = plugin_services.get("axf.rule-decisions@1")
    check(svc is not None, "capability axf.rule-decisions@1 is provided")
    check(svc.get("36")["entry"]["takesIn"] == ["rule-37", "rule-38", "rule-58"], "service get")
    check(svc.list(decidedBy="Brett")["counts"]["shown"] == 43, "service list")


if __name__ == "__main__":
    test_seed_shape()
    test_list_and_filters()
    test_get()
    test_seeding_and_log()
    test_service()
    print(f"rule-decisions: {passed} checks passed")
