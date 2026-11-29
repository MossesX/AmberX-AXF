"""The CI skip gate's server side (server/ci_skip.py, mounted by server/routes.py at /api/plugins/gate/ci-skip) against a
temp data folder: the skip records and the hold read through server/data_store.py, `decide` as Brett's own click only
(the console token, sessions and agents are refused), the rule set's ciSkip section, both systems-check items
(axf.health@1), the alerts, and the two notification types in notify.json.

  python3 apps/console-web/plugins/gate/test.py
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SERVER = HERE.parents[1] / "server"
TMP = Path(tempfile.mkdtemp(prefix="axf-gate-ci-skip-"))
SKIPS = TMP / "ci-skip" / "skips"
HOLD = TMP / "ci-skip" / "main-hold.json"
SKIPS.mkdir(parents=True)
os.environ.update(AXF_CI_SKIP_DIR=str(SKIPS), AXF_MAIN_HOLD_FILE=str(HOLD), AXF_GATE_DIR=str(TMP / "gate"), AXF_GATE_LANDER_DIR=str(TMP / "lander"),
                  AXF_GATE_LANDER_CLI="", AXF_STATE=str(TMP / "console" / "state.json"), AXF_BUILDS_STORE=str(TMP / "store.json"))
sys.path.insert(0, str(SERVER))

import wall  # noqa: E402
from fastapi import FastAPI, Request  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

spec = importlib.util.spec_from_file_location("gate_routes", HERE / "server" / "routes.py")
routes = importlib.util.module_from_spec(spec)
spec.loader.exec_module(routes)  # type: ignore[union-attr]
cs = routes.ci_skip
app = FastAPI()
CALLERS = {"brett": wall.Caller("brett", "admin", frozenset({"*"}), "session"), "token": wall.TOKEN_CALLER,
           "user": wall.Caller("sam", "user", frozenset(), "session"), "admin-token": wall.Caller("brett", "admin", frozenset({"*"}), "token")}


@app.middleware("http")
async def who(request: Request, call_next):  # the console's wall, reduced to "who is this"
    c = CALLERS.get(request.headers.get("x-test-caller", ""))
    if c is not None:
        request.state.axf_user = c
    return await call_next(request)


app.include_router(routes.router, prefix="/api/plugins/gate")
c = TestClient(app)
B = "/api/plugins/gate/ci-skip"
BRETT = {"x-test-caller": "brett", "origin": "http://testserver"}
n = 0


def ok(cond: bool, what: str) -> None:
    global n
    if not cond:
        print(f"✗ {what}")
        sys.exit(1)
    n += 1


def skip(sid: str, build: str, at: str, **kw) -> dict:
    rec = {"$axf": "ci-skip-record@1", "id": sid, "build": build, "pr": 945, "rule": "last-step-only-failure", "verdict": "ask", "decidedBy": "", "at": at,
           "headSha": "a" * 40, "mainSha": "b" * 40, "reasons": ["Only the last step's files failed."], "ci": "failure", "branch": f"claude/{build}", "state": "ci-skip-ask", **kw}
    (SKIPS / f"{sid}.json").write_text(json.dumps(rec))
    return rec


class Cx:
    def __init__(self) -> None:
        self.raised: dict[str, dict] = {}
        self.resolved: list[str] = []

    def raise_alert(self, a: dict) -> dict:
        self.raised[a["key"]] = a
        return a

    def resolve_alerts(self, keys: list[str]) -> None:
        self.resolved += keys
        for k in keys:
            self.raised.pop(k, None)


class Registry:
    def __init__(self) -> None:
        self.checks: dict[str, dict] = {}

    def register(self, spec: dict, owner: str = "") -> str:
        self.checks[spec["id"]] = {**spec, "owner": owner}
        return spec["id"]


class Services:
    def __init__(self, reg: Registry | None) -> None:
        self.reg = reg

    def get(self, name: str):
        return self.reg if name == "axf.health@1" else None


try:
    cx = Cx()
    cs.configure(cx=lambda: cx)

    # ---- registration in the plugin's router
    for m, p in (("GET", "skips"), ("GET", "hold"), ("POST", "decide"), ("GET", "rules")):
        ok(c.request(m, f"{B}/{p}").status_code not in (404, 405), f"{m} ci-skip/{p} is registered on the gate router")
    ok(c.get(f"{B}/decide").status_code == 405 and c.get(f"{B}/nope").status_code == 404, "nothing else answers under ci-skip")

    # ---- empty: nothing on record, main is clear
    r = c.get(f"{B}/skips")
    ok(r.status_code == 200 and r.json() == {"ok": True, "skips": [], "counts": {"total": 0, "waiting": 0}, "canDecide": False}, "GET skips with no records")
    h = c.get(f"{B}/hold").json()
    ok(h["ok"] and h["state"] == "clear" and h["holding"] is False and h["needsHand"] is False and h["hold"]["skip"] is None, "GET hold with no document is a clear main")

    # ---- skips: read through the data store, newest first, what waits
    skip("ci-skip-b-old-aaaaaaaaaaaa", "b-one", "2026-11-28T10:00:00.000Z", headSha="c" * 40)
    skip("ci-skip-b-one-aaaaaaaaaaaa", "b-one", "2026-11-28T12:00:00.000Z")
    skip("ci-skip-b-docs-aaaaaaaaaaaa", "b-docs", "2026-11-28T11:00:00.000Z", rule="docs-only", verdict="skip", decidedBy="rule", state="landed", mergeSha="d" * 40)
    (SKIPS / "notes.txt").write_text("not a record")
    j = c.get(f"{B}/skips", headers=BRETT).json()
    ok([x["id"] for x in j["skips"]] == ["ci-skip-b-one-aaaaaaaaaaaa", "ci-skip-b-docs-aaaaaaaaaaaa", "ci-skip-b-old-aaaaaaaaaaaa"], "GET skips: newest first, only records")
    ok(j["counts"] == {"total": 3, "waiting": 1} and j["canDecide"] is True, "GET skips counts what waits; Brett may decide")
    one, docs, old = j["skips"]
    ok(one["needsDecision"] and not one["superseded"] and one["decision"] == "", "the newest open question of a build waits")
    ok(old["superseded"] and not old["needsDecision"], "an open question about an older head is superseded")
    ok(docs["landed"] and not docs["needsDecision"], "a landed skip does not wait")
    ok([x["id"] for x in c.get(f"{B}/skips?state=waiting").json()["skips"]] == ["ci-skip-b-one-aaaaaaaaaaaa"], "GET skips?state=waiting")
    ok(len(c.get(f"{B}/skips?build=b-one&limit=1").json()["skips"]) == 1, "GET skips filters by build and limit")
    ok(c.get(f"{B}/skips", headers={"x-test-caller": "token"}).json()["canDecide"] is False, "the console token reads but may not decide")

    # ---- decide: personOnly
    body = {"id": "ci-skip-b-one-aaaaaaaaaaaa", "decision": "approve"}
    refused = {"no caller": {}, "the console token": {"x-test-caller": "token", "origin": "http://testserver"},
               "an admin on a token": {"x-test-caller": "admin-token", "origin": "http://testserver"},
               "a signed-in user who is not an admin": {"x-test-caller": "user", "origin": "http://testserver"},
               "a session": {**BRETT, "x-axf-session": "axf-build-1"}, "an agent": {**BRETT, "x-axf-agent": "crew"},
               "another origin": {"x-test-caller": "brett", "origin": "https://elsewhere.example"}, "no origin": {"x-test-caller": "brett"}}
    for name, headers in refused.items():
        r = c.post(f"{B}/decide", json=body, headers=headers)
        ok(r.status_code == 403 and r.json()["personOnly"] is True and r.json()["code"] == "forbidden", f"decide refuses {name}")
    ok(json.loads((SKIPS / "ci-skip-b-one-aaaaaaaaaaaa.json").read_text()).get("decision") is None, "a refused call writes nothing")
    ok(c.post(f"{B}/decide", json={"id": "../main-hold", "decision": "approve"}, headers=BRETT).status_code == 400, "a bad id is 400")
    ok(c.post(f"{B}/decide", json={"id": "ci-skip-b-one-aaaaaaaaaaaa", "decision": "maybe"}, headers=BRETT).status_code == 400, "a bad decision is 400")
    ok(c.post(f"{B}/decide", json={"id": "ci-skip-nope", "decision": "approve"}, headers=BRETT).status_code == 404, "an unknown record is 404")
    ok(c.post(f"{B}/decide", json={"id": "ci-skip-b-docs-aaaaaaaaaaaa", "decision": "deny"}, headers=BRETT).status_code == 409, "a landed skip is 409")
    ok(c.post(f"{B}/decide", json={"id": "ci-skip-b-old-aaaaaaaaaaaa", "decision": "approve"}, headers=BRETT).status_code == 409, "a superseded question is 409")

    cs.sync_alerts(cx, cs.read_hold(), cs.read_skips())
    ok(list(cx.raised) == ["gate:ci-skip-ask:ci-skip-b-one-aaaaaaaaaaaa"], "one alert per skip that waits")
    r = c.post(f"{B}/decide", json=body, headers=BRETT)
    j = r.json()
    ok(r.status_code == 200 and j["decision"] == "approved" and j["by"] == "brett" and j["skip"]["decision"] == "approved" and not j["skip"]["needsDecision"], "Brett approves")
    rec = json.loads((SKIPS / "ci-skip-b-one-aaaaaaaaaaaa.json").read_text())
    ok(rec["decision"]["decision"] == "approved" and rec["decision"]["by"] == "brett" and rec["decidedBy"] == "brett" and rec["verdict"] == "ask", "the answer is on the record, in the lander's words")
    ok(rec["headSha"] == "a" * 40 and rec["reasons"] and rec["branch"] == "claude/b-one" and rec["mainSha"] == "b" * 40, "what the lander wrote stays")
    ok(cx.raised == {} and "gate:ci-skip-ask:ci-skip-b-one-aaaaaaaaaaaa" in cx.resolved, "the answer resolves its alert")
    ok(c.get(f"{B}/skips").json()["counts"]["waiting"] == 0, "nothing waits after the answer")
    r = c.post(f"{B}/decide", json={**body, "decision": "deny"}, headers=BRETT)
    rec = json.loads((SKIPS / "ci-skip-b-one-aaaaaaaaaaaa.json").read_text())
    ok(r.status_code == 200 and rec["decision"]["decision"] == "declined" and rec["verdict"] == "no" and rec["state"] == "ci-skip-declined", "Brett may change his answer until it lands: deny")
    ok(cs.decision_of({"verdict": "skip", "decidedBy": "brett"}) == "approved" and cs.decision_of({"verdict": "skip", "decidedBy": "rule"}) == "" and cs.decision_of({"decision": "denied"}) == "declined", "decision_of reads the record like the lander")

    # ---- hold
    HOLD.write_text(json.dumps({"$axf": "main-hold@1", "state": "red", "since": "2026-11-28T13:05:00.000Z", "skip": {"build": "b-docs", "pr": "945", "mergeSha": "d" * 40},
                                "redSha": "e" * 40, "fix": {"session": "", "build": "", "startedAt": "", "attempts": 0}, "patchedSha": "", "repull": {"requiredSince": "", "done": []},
                                "ci": {"sha": "e" * 40, "conclusion": "failure", "runId": "77", "url": "https://github.com/x/y/actions/runs/77", "failing": ["web build", "python tests"], "covers": True},
                                "history": [{"at": f"2026-11-28T13:{i:02d}:00.000Z", "state": "red", "event": "main-ci"} for i in range(50)]}))
    h = c.get(f"{B}/hold").json()
    ok(h["state"] == "red" and h["holding"] and not h["needsHand"] and h["hold"]["skip"]["pr"] == "945" and h["hold"]["ci"]["runId"] == "77", "GET hold: red after a skip")
    ok(len(h["hold"]["history"]) == cs.HISTORY_SHOWN and "b-docs (#945)" in h["line"], "GET hold: the last history entries and one line")

    # ---- systems check: main is red after a CI skip
    now = cs._ms("2026-11-28T14:00:00.000Z")
    v = cs.main_check(cs.read_hold(), now)
    ok(v["status"] == "error" and "web build, python tests failed" in v["summary"] and "since 2026-11-28 13:05 UTC" in v["summary"] and "b-docs (#945)" in v["summary"], "main check: what broke and since when")
    ok("Press Fix to open the fix-forward session." in v["summary"] and v["link"] == "https://github.com/x/y/actions/runs/77", "main check: Fix opens the fix-forward session; the red run is linked")
    fixing = {**cs.read_hold(), "state": "fixing", "fix": {"session": "axf-fix-forward-945-1", "build": "fix-forward-945-1", "startedAt": "2026-11-28T13:10:00.000Z", "attempts": 1}}
    ok(cs.main_check(fixing, now)["status"] == "error" and "axf-fix-forward-945-1" in cs.main_check(fixing, now)["summary"], "main check: red while a session is on it, and it is named")
    hand = {**cs.read_hold(), "fix": {"session": "", "build": "", "startedAt": "", "attempts": 3}}
    ok(cs.needs_hand(cs.norm_hold(hand)) and "needs a hand" in cs.main_check(hand, now)["summary"] and c.get(f"{B}/hold").json()["needsHand"] is False, "main check: three attempts used up needs a hand")
    watching = {"state": "watching", "since": "2026-11-28T13:30:00.000Z", "skip": {"build": "b-docs", "pr": "945"}}
    ok(cs.main_check(watching, now)["status"] == "ok" and cs.main_check(watching, now + 3 * 3600000)["status"] == "warn", "main check: watching is fine until CI does not answer")
    ok(cs.main_check(None, now)["status"] == "ok" and cs.main_check({"state": "patched"}, now)["status"] == "ok", "main check: clear and patched are green")

    # ---- the Fix: open the fix-forward session
    ticks: list[int] = []

    def tick(answer: dict):
        def run() -> dict:
            ticks.append(1)
            return answer
        return run

    f = cs.open_fix_forward(fixing, tick({}))
    ok(f["state"] == "started" and "axf-fix-forward-945-1" in f["message"] and not ticks, "Fix names the session that is on it; nothing new starts")
    f = cs.open_fix_forward(cs.read_hold(), tick({"ok": True, "state": "fixing", "started": {"session": "axf-fix-forward-945-1", "queued": False}}))
    ok(f["state"] == "started" and "axf-fix-forward-945-1" in f["message"] and len(ticks) == 1, "Fix starts the session through the hold's driver when none is on it")
    ok(cs.open_fix_forward(cs.read_hold(), tick({"ok": False, "message": "no slot"}))["state"] == "failed", "Fix says when the session did not start")
    ok(cs.open_fix_forward(hand, tick({}))["state"] == "failed" and len(ticks) == 2, "Fix starts nothing once the attempts are used up")
    ok(cs.open_fix_forward({"state": "clear"}, tick({}))["state"] == "done" and len(ticks) == 2, "Fix does nothing on a green main")

    # ---- systems check: a skip waits for his decision
    skip("ci-skip-b-two-aaaaaaaaaaaa", "b-two", "2026-11-28T13:00:00.000Z", pr=950, rule="docs-only", reasons=["Every changed file is docs."])
    w = cs.waiting_check(cs.read_skips())
    ok(w["status"] == "warn" and "Waiting for Brett: b-two (#950)" in w["summary"] and "Docs-only change" in w["summary"] and "Every changed file is docs." in w["details"][0], "waiting check: the build, the rule and its reasons")
    ok(cs.waiting_check([])["status"] == "ok", "waiting check: green when nothing waits")

    # ---- registration with axf.health@1 and the alerts
    ok(cs.ensure(Services(None)) is False and cs.ensure(None) is False, "ensure waits for the systems check")
    reg = Registry()
    ok(cs.ensure(Services(reg)) is True and set(reg.checks) == {"gate-ci-skip-main", "gate-ci-skip-waiting"}, "ensure registers both checks")
    main, waiting = reg.checks["gate-ci-skip-main"], reg.checks["gate-ci-skip-waiting"]
    ok(main["label"] == "Main is red after a CI skip" and main["owner"] == "gate" and main["push"] is False and main["autoFix"]["label"] == "Open the fix-forward session" and main["autoFix"]["mode"] == "ask", "the main check: label, owner, Fix")
    ok(waiting["severity"] == "warn" and waiting["push"] is False and waiting["instructions"], "the waiting check is amber with its steps")
    cx.raised.clear()
    ok(main["run"]()["status"] == "error" and waiting["run"]()["status"] == "warn", "both checks run against the stored documents")
    ok(set(cx.raised) == {"gate:ci-skip-main-red", "gate:ci-skip-ask:ci-skip-b-two-aaaaaaaaaaaa"}, "the run raises both alerts")
    ok(cx.raised["gate:ci-skip-main-red"]["severity"] == "error" and cx.raised["gate:ci-skip-main-red"]["title"] == "Main is red after a CI skip" and cx.raised["gate:ci-skip-main-red"]["link"].startswith("view:"), "the red-main alert")
    ok(cs.main_red_alert(hand)["severity"] == "critical", "the red-main alert is critical once it needs a hand")
    HOLD.write_text(json.dumps({"$axf": "main-hold@1", "state": "clear", "since": "2026-11-28T15:00:00.000Z", "skip": None}))
    c.post(f"{B}/decide", json={"id": "ci-skip-b-two-aaaaaaaaaaaa", "decision": "deny"}, headers=BRETT)
    ok(main["run"]()["status"] == "ok" and waiting["run"]()["status"] == "ok" and cx.raised == {}, "green main and an answer resolve both alerts")

    # ---- notify.json declares both (notify-types@1)
    doc = json.loads((HERE / "notify.json").read_text())
    types = {t["id"]: t for t in doc["types"]}
    ok(doc["$axf"] == "notify-types@1" and len(types) == len(doc["types"]), "notify.json: ids are unique")
    for tid, key in (("gate.ci-skip-main-red", cs.MAIN_RED_KEY), ("gate.ci-skip-ask", cs.ASK_PREFIX + "x")):
        t = types.get(tid) or {}
        ok(t.get("match", {}).get("source") == cs.SOURCE and key.startswith(t.get("match", {}).get("keyPrefix", "?")) and t.get("label") and t.get("description") and t.get("group") == "builds", f"notify.json declares {tid}")
    ok(not cs.ASK_PREFIX.startswith(types["gate.ci-skip-main-red"]["match"]["keyPrefix"]) and not cs.MAIN_RED_KEY.startswith(types["gate.ci-skip-ask"]["match"]["keyPrefix"]), "the two types never match each other's alerts")

    # ---- rules: the ciSkip section of the rule set
    v = cs.rules_view({"rev": 4, "ciSkip": {"enabled": True, "rules": {"docs-only": {"decide": "auto"}, "last-step-only-failure": {"decide": "sometimes"}, "tiny-change": {"decide": "ask", "on": False}},
                                           "fixForwardModel": "Haiku", "later": 1}})
    ok(v["source"] == "rule-set" and v["rev"] == 4 and v["ciSkip"]["rules"]["docs-only"]["decide"] == "auto" and v["ciSkip"]["rules"]["last-step-only-failure"]["decide"] == "ask", "rules: a bad decide is ask")
    ok(v["ciSkip"]["fixForwardModel"] == "Fable" and v["ciSkip"]["holdMainUntilGreen"] is True and v["ciSkip"]["repullAfterPatch"] is True and v["ciSkip"]["later"] == 1, "rules: the safe side, and unknown keys stay")
    ok([(x["id"], x["on"], x["decide"]) for x in v["rules"]] == [("docs-only", True, "auto"), ("last-step-only-failure", True, "ask"), ("tiny-change", False, "ask")], "rules: one row per rule, added rules kept")
    ok(all(not x["on"] for x in cs.rules_view({"ciSkip": {"enabled": False}})["rules"]), "rules: the gate off switches every rule off")
    cs.configure(rules=lambda: {"ok": True, "rev": 2, "rules": [], "ciSkip": {"enabled": True, "rules": {"docs-only": {"decide": "ask"}}}})
    j = c.get(f"{B}/rules").json()
    ok(j["ok"] and j["source"] == "rule-set" and set(j["ciSkip"]["rules"]) == {"docs-only", "last-step-only-failure"}, "GET rules: the section from the rule set")
    cs.configure(rules=lambda: {"ok": False, "code": "unavailable", "message": "no node"})
    j = c.get(f"{B}/rules").json()
    ok(j["ok"] and j["source"] == "defaults" and j["ciSkip"]["enabled"] is True and all(x["decide"] == "ask" for x in j["rules"]), "GET rules: the defaults when the rule set can't be read")

    print(f"✓ gate ci-skip: {n} checks")
finally:
    import shutil
    shutil.rmtree(TMP, ignore_errors=True)
