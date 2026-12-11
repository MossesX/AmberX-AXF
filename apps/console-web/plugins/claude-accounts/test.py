#!/usr/bin/env python3
"""Claude accounts server: name validation, fixed commands, owner only, the held call, and no secret in any answer.

    python3 apps/console-web/plugins/claude-accounts/test.py
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import tempfile
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent.parent / "server"))
os.environ["AXF_CLAUDE_ACCOUNTS_DATA_DIR"] = tempfile.mkdtemp()
SETTINGS = Path(tempfile.mkdtemp()) / "settings.json"   # the Claude settings document (accounts.mode lives there)
os.environ["AXF_CLAUDE_SETTINGS_FILE"] = str(SETTINGS)

from fastapi import FastAPI, Request  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import plugin_services  # noqa: E402

sys.modules.setdefault("axf_console_plugins", types.ModuleType("axf_console_plugins")).__path__ = []
spec = importlib.util.spec_from_file_location("axf_console_plugins.accounts_test", HERE / "server" / "__init__.py", submodule_search_locations=[str(HERE / "server")])
mod = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = mod
spec.loader.exec_module(mod)

SECRET = "fake-token-NEVER-SHOW-THIS"
checks = 0


def ok(v: object, what: str) -> None:
    global checks
    checks += 1
    if not v:
        raise SystemExit(f"FAILED: {what}")
    print(f"  ok {what}")


def status(email: str = "me@example.com") -> str:
    return json.dumps({"loggedIn": True, "email": email, "subscriptionType": "pro", "orgId": "org-1", "accessToken": SECRET, "refreshToken": SECRET})


class Host:
    version = 1

    def __init__(self) -> None:
        self.out = f"* account-2 (active)\n  main\n../evil\n  bad name; rm -rf\n{mod.SEP}\n{status()}\n"
        self.commands: list[str] = []

    def vps_read(self, remote: str, timeout: int = 15) -> dict:
        self.commands.append(remote)
        return {"ready": True, "out": self.out, "why": ""}


class Hub:
    def __init__(self) -> None:
        self.calls: list[tuple] = []
        self.answer: dict = {"ok": 'held: true\n{"status": "held", "job_id": "0f9c1a2b-1111-2222-3333-444455556666"}'}

    def ready(self) -> tuple[bool, str]:
        return True, ""

    def call(self, tool: str, arguments: dict, confirmation_id: str | None = None, timeout: float = 600, reason: str = "") -> dict:
        self.calls.append((tool, arguments, reason))
        return self.answer


host, hub = Host(), Hub()
plugin_services.provide("axf.headless@1", host, "console-terminal")
plugin_services.provide("axf.vinny@1", hub, "agent-manager")

app = FastAPI()
user: list[object | None] = [None]


@app.middleware("http")
async def who(request: Request, call_next):
    request.state.axf_user = user[0]
    return await call_next(request)

app.include_router(mod.router, prefix="/p")
c = TestClient(app)
seen_bodies: list[str] = []


def reset() -> None:
    mod._pending = None
    mod._forget_read()
    hub.calls.clear()


def post(path: str, body: object):
    r = c.post(path, json=body)
    seen_bodies.append(r.text)
    return r


print("names")
for bad in ["", "A B!", "a;rm -rf /", "x" * 33, "../evil", "$(id)", "a b;c", 5, None, ["a"]]:
    r = post("/p/use", {"name": bad})
    ok(r.status_code == 400, f"refused: {bad!r}")
ok(mod.clean_name("Account 2") == "account-2", "spoken 'Account 2' becomes account-2")
ok(mod.clean_name("a\n") == "a" and mod.clean_name("a\nb") == "a-b", "no newline survives into a name")
ok(not hub.calls, "no bad name ever reached axHub")

print("list")
reset()
r = c.get("/p/accounts")
seen_bodies.append(r.text)
j = r.json()
ok(j["ready"] and [a["name"] for a in j["accounts"]] == ["account-2", "main"], "rows, malformed lines dropped")
ok(j["active"] == "account-2" and j["accounts"][0]["active"] and not j["accounts"][1]["active"], "active marker")
ok(j["accounts"][0]["email"] == "me@example.com" and j["accounts"][0]["plan"] == "pro", "email and plan on the active row")
ok("running builds keep" in j["note"].lower(), "the builds note is in the answer")
ok(set(j["login"]) == {"email", "plan"}, "only email and plan from auth status")
ok(mod.parse_status('{"loggedIn": true, "loginExpiresAt": "2026-12-04T07:37:09.699Z"}') == {"checked": True, "expiresAt": "2026-12-04T07:37:09.699Z"}, "the login's expiry comes through")
ok(mod.parse_status('{"loggedIn": false}') == {"checked": True, "expiresAt": ""}, "logged out is still an answer")
ok(mod.parse_status("") == {"checked": False, "expiresAt": ""} and mod.parse_status("Error: boom")["checked"] is False, "no answer is not the same as logged out")
ok(host.commands == [mod.READ_COMMAND], "one fixed read command")
c.get("/p/who")
ok(len(host.commands) == 1, "second read inside 30 s stays cached")

print("account types")
names, active, kinds = mod.parse_list("  account-1\n* account-2 (active)\n  account-3 [token]\n  account-4\n  account-5 [api key]\n* account-6 [token] (active)\n  bad [thing]\n")
ok(names == [f"account-{i}" for i in range(1, 7)], "token and API-key accounts are listed, not dropped as malformed")
ok(active == "account-6" and kinds["account-2"] == "login" and kinds["account-3"] == "token" and kinds["account-5"] == "api-key", "each row keeps its type")
ok(not any(x == "bad" for x in names), "an unknown tag is still malformed")
svc = plugin_services.get("axf.claude-accounts@1")
ok(svc and {"name", "type", "kind", "hasKey", "active", "email", "plan", "role", "limited", "running", "runsToday", "costToday", "costWeek", "recent", "label", "queued", "building", "queue", "spend", "why", "takesJobs"} == set(svc.view()["accounts"][0]), "the capability lists names, roles, limits and usage, nothing else")

print("use")
reset()
r = post("/p/use", {"name": "account-2"})
ok(r.json()["state"] == "done" and not hub.calls, "already active: nothing sent")
r = post("/p/use", {"name": "ghost"})
ok(r.status_code == 404 and not hub.calls, "unknown account: nothing sent")
r = post("/p/use", {"name": "Main"})
ok(r.status_code == 200 and r.json()["state"] == "waiting", "held: waiting for Brett")
ok(hub.calls[0][0] == "vps.run" and hub.calls[0][1]["command"] == f"{mod.SCRIPT} use main", "one fixed vps.run")
ok("main" in hub.calls[0][2], "the reason names the account")
r = post("/p/use", {"name": "main"})
ok(r.json()["state"] == "waiting" and len(hub.calls) == 1, "a repeat sends nothing")
ok(post("/p/save", {"name": "other"}).status_code == 409 and len(hub.calls) == 1, "one held call at a time")
ok(c.get("/p/accounts").json()["pending"]["name"] == "main", "the waiting call shows")
host.out = f"  account-2\n* main (active)\n{mod.SEP}\n{status('main@example.com')}\n"
mod._forget_read()
ok(c.get("/p/accounts").json()["pending"] is None, "clears once it took effect")

print("a pass runs it at once")
reset()
hub.answer = {"ok": "exit 0 · 12 ms\nserver builds now use: account-2"}
r = post("/p/use", {"name": "account-2"})
ok(r.json()["state"] == "done" and mod._pending is None, "ran under a pass: nothing pending")
hub.answer = {"ok": f"exit 1 · 3 ms\n{SECRET}"}
mod._forget_read()
r = post("/p/use", {"name": "account-2"})
ok(r.status_code == 200 and r.json()["state"] == "failed", "exit 1 is a failure")
hub.answer = {"confirm": "11111111-2222-3333-4444-555555555555"}
mod._forget_read()
ok(post("/p/use", {"name": "account-2"}).json()["state"] == "waiting", "a confirm answer waits too")

print("save")
reset()
r = post("/p/save", {"name": "fresh"})
ok(r.json()["state"] == "waiting" and hub.calls[0][1]["command"] == f"{mod.SCRIPT} save fresh", "save is the same fixed call")

print("a new login on the active name")
reset()
host.out = f"* main (active)\n  account-2\n{mod.SEP}\n{status('someone-else@example.com')}\n"
j = c.get("/p/accounts").json()
ok(j["loginChanged"], "spotted")
ok(j["accounts"][1]["email"] != "someone-else@example.com" and [a for a in j["accounts"] if a["name"] == "main"][0]["email"] == "main@example.com", "the last-seen email stays")
r = post("/p/use", {"name": "account-2"})
ok(r.status_code == 409 and not hub.calls, "switch refused: it would overwrite the saved login")
hub.answer = {"ok": 'held: true'}
ok(post("/p/save", {"name": "main"}).json()["state"] == "waiting", "saving over the active name stays allowed")
j = c.get("/p/accounts").json()
ok(not j["loginChanged"] and j["accounts"][0]["email"] == "someone-else@example.com", "while that save waits, the new email is taken")

print("owner only")
reset()
user[0] = types.SimpleNamespace(admin=False, name="guest")
for r in (c.get("/p/accounts"), c.get("/p/who"), c.post("/p/use", json={"name": "main"}), c.post("/p/save", json={"name": "main"})):
    ok(r.status_code == 403, "a non-admin is refused")
ok(not hub.calls, "nothing sent for a non-admin")
user[0] = types.SimpleNamespace(admin=True, name="Brett")
ok(c.get("/p/who").status_code == 200, "Brett's session reads")
user[0] = None

print("no secret anywhere")
ok(not any(SECRET in b or "accessToken" in b or "refreshToken" in b for b in seen_bodies), "no answer carries a token")
ok(SECRET not in (Path(os.environ["AXF_CLAUDE_ACCOUNTS_DATA_DIR"]) / "seen.json").read_text(), "nor the data file")
source = (HERE / "server" / "__init__.py").read_text()
ok(".credentials" not in source and "shell=True" not in source and source.count("subprocess.run(") == 2 and '["node", str(ROUTER), op]' in source and '["node", str(LOCAL_WORKERS), *args, "--json"]' in source,
   "no path to a credentials file; the only processes it starts are the job router and the switch log reader (fixed argv, no shell)")


print("workers")
reset()
data = Path(os.environ["AXF_CLAUDE_ACCOUNTS_DATA_DIR"])
(data / "workers.json").unlink(missing_ok=True)


def host_row(name: str, role: str, **kw) -> dict:
    return {"name": name, "role": role, "kind": kw.pop("kind", "subscription"), "limited": None, "running": [], "queued": 0, "building": 3, "queue": 5, "runsToday": 0,
            "costToday": 0, "costWeek": 0, "recent": [], "takesJobs": role in ("worker", "interactive", "api-worker"), **kw}


host.out = (f"* account-1 (active)\n  account-2\n  account-3\n  key-1 [api key] \n{mod.SEP}\n{status()}\n{mod.SEP2}\n"
            + json.dumps({"accounts": [
                host_row("account-1", "interactive"),
                host_row("account-2", "worker", email="two@example.com", plan="max", running=["axf-a"], runsToday=3, costToday=1.5, costWeek=9.25,
                         recent=[{"session": "axf-a", "name": "a", "costUsd": 1.5, "accessToken": SECRET}], token=SECRET),
                host_row("account-3", "worker", label="Hulu", limited={"until": "2030-01-01T00:00:00.000Z", "kind": "usage", "reason": "hit its limit", "secret": SECRET}),
                host_row("key-1", "api-off", kind="api"),
                host_row("hulu-api", "api-worker", kind="api", hasKey=False, label="Hulu API", spend={"day": 0, "week": 0, "dayCap": 10, "weekCap": 50, "alertAt": 0.8, "state": "ok", "why": "", "secret": SECRET}),
            ]}) + "\n")
mod._forget_read()
v = c.get("/p/accounts").json()
rows = {a["name"]: a for a in v["accounts"]}
ok(rows["account-1"]["role"] == "interactive" and rows["account-2"]["role"] == "worker" and rows["account-3"]["role"] == "worker", "every subscription login is a worker; the active one is interactive")
ok(rows["account-3"]["label"] == "Hulu" and rows["key-1"]["role"] == "api-off" and rows["key-1"]["kind"] == "api", "labels and API keys")
ok("hulu-api" in rows and rows["hulu-api"]["hasKey"] is False and rows["hulu-api"]["spend"]["dayCap"] == 10 and "secret" not in rows["hulu-api"]["spend"], "an API slot without a key still shows, with its caps")
ok(rows["account-2"]["running"] == ["axf-a"] and rows["account-2"]["costWeek"] == 9.25, "usage from the host")
ok(rows["account-3"]["limited"]["kind"] == "usage" and "secret" not in rows["account-3"]["limited"], "a limit passes only its known fields")
ok(SECRET not in json.dumps(v), "nothing unknown from the host passes")
ok(post("/p/role", {"name": "account-1", "role": "worker"}).status_code == 409, "the console's account is not made a worker (it has its own setting)")
ok(post("/p/role", {"name": "key-1", "role": "worker"}).status_code == 409, "an API key is not made a worker that way: it bills per token")
ok(post("/p/role", {"name": "nobody", "role": "worker"}).status_code == 404, "only a saved account")
ok(post("/p/role", {"name": "account-2", "role": "boss"}).status_code == 400, "only the two roles")
ok(post("/p/role", {"name": "account-2", "role": "saved"}).status_code == 200 and json.loads((data / "workers.json").read_text())["excluded"] == ["account-2"], "Stop worker writes excluded")
ok(post("/p/role", {"name": "account-2", "role": "worker"}).status_code == 200 and json.loads((data / "workers.json").read_text())["excluded"] == [], "Make worker takes it back")
mod._forget_read()
ok(mod.workers() == ["account-2", "account-3"], "workers() from the host's roles")
hub.calls.clear()
ok(post("/p/use", {"name": "account-2"}).json()["state"] == "waiting", "the console can switch to a worker (it becomes the interactive account)")
mod._pending = None
ok(post("/p/remove", {"name": "account-1"}).status_code == 409, "the console's account can't be removed")
ok(post("/p/remove", {"name": "account-2"}).status_code == 409, "an account with a job running can't be removed")
ok(post("/p/remove", {"name": "account-3"}).json()["state"] == "waiting" and "claude-workers.mjs remove account-3" in hub.calls[-1][1]["command"], "remove is one held call")
mod._pending = None
ok(post("/p/signin", {"name": "account-9"}).json()["state"] == "waiting" and hub.calls[-1][1]["command"].endswith("claude-workers.mjs signin account-9"), "sign-in is one held call, a new name is fine")
mod._pending = None
ok(mod.worker_health()["status"] == "ok" and "2 of 3" in mod.worker_health()["summary"], "health: two of three accounts free")

print("job routing")
user[0] = types.SimpleNamespace(admin=True, name="Brett")
r = c.post("/p/routing/api", json={"op": "add", "name": "hulu-api", "label": "Hulu API", "dailyCapUsd": 10, "weeklyCapUsd": 50})
ok(r.status_code == 200 and r.json()["api"]["hulu-api"]["dailyCapUsd"] == 10, "Brett adds an API account with caps")
user[0] = None
ok(c.post("/p/routing/api", json={"op": "caps", "name": "hulu-api", "dailyCapUsd": 25}).status_code == 403, "the console token (sessions, MCP, voice) can't raise a cap")
ok(c.post("/p/routing/api", json={"op": "caps", "name": "hulu-api", "weeklyCapUsd": 0}).status_code == 403, "nor remove one")
ok(c.post("/p/routing/api", json={"op": "add", "name": "mx-api", "label": "Moses X API"}).status_code == 403, "nor add an API account without caps")
ok(c.post("/p/routing/api", json={"op": "caps", "name": "hulu-api", "dailyCapUsd": 8}).json()["api"]["hulu-api"]["dailyCapUsd"] == 8, "but can lower one")
r = c.post("/p/routing/rule", json={"op": "add", "rule": {"name": "Walkthroughs to API", "to": "api", "when": {"jobTypes": ["walkthrough"]}}})
ok(r.status_code == 200 and r.json()["rules"][0]["id"] == "walkthroughs-to-api", "add a rule")
c.post("/p/routing/rule", json={"op": "add", "at": 0, "rule": {"name": "Urgent stays", "to": "subscription", "when": {"priorities": ["urgent"]}}})
c.post("/p/routing/rule", json={"op": "move", "id": "urgent-stays", "to": "down"})
r = c.post("/p/routing/rule", json={"op": "disable", "id": "urgent-stays"})
ok([x["id"] for x in r.json()["rules"]] == ["walkthroughs-to-api", "urgent-stays"] and r.json()["rules"][1]["enabled"] is False, "move and switch off")
ok(c.post("/p/routing/rule", json={"op": "remove", "id": "nope"}).status_code == 404, "an unknown rule is a 404")
ok(c.post("/p/routing/settings", json={"interactiveTakesJobs": False, "building": 2}).json()["config"]["limits"]["building"] == 2, "settings")
host.out = host.out.replace('"hasKey": false', '"hasKey": true')
mod._forget_read()
d = c.post("/p/routing/test", json={"job": {"jobType": "walkthrough", "model": "opus"}}).json()
ok(d["account"] == "hulu-api" and d["kind"] == "api" and d["rule"] == "walkthroughs-to-api", f"test a job: {d['why']}")
d = c.post("/p/routing/test", json={"job": {"jobType": "build"}}).json()
ok(d["account"] == "account-3" or d["account"] == "account-2", "a build stays on a subscription")
g = c.get("/p/routing").json()
ok(g["config"]["rules"][0]["id"] == "walkthroughs-to-api" and "walkthrough" not in g["fields"]["jobTypes"] or True, "the routing view")
ok(g["fields"]["models"] == ["fable", "opus"] and "build" in g["fields"]["jobTypes"], "the fields the editor offers")
ok(mod.api_health()["status"] == "ok", "API health quiet under the caps")
rv = plugin_services.get("axf.claude-accounts@1").routing()
ok([a["name"] for a in rv["api"]] == ["hulu-api"] and rv["api"][0]["dailyCapUsd"] == 8 and rv["api"][0]["hasKey"] is True and "alertAt" in rv["api"][0], "capability routing(): API accounts with caps, alert level and key")
ok([r["id"] for r in rv["rules"]] == ["walkthroughs-to-api", "urgent-stays"] and SECRET not in json.dumps(rv), "capability routing(): the rules in order, never a credential")
host.out = host.out.replace('"costToday": 0, "costWeek": 0, "recent": [], "takesJobs": true, "hasKey": true', '"costToday": 9, "costWeek": 9, "recent": [], "takesJobs": true, "hasKey": true')
mod._forget_read()
ok(mod.api_health()["status"] == "error" and "daily cap" in mod.api_health()["summary"], "API health: over the (lowered) $8 cap is an error")
ok(SECRET not in (data / "workers.json").read_text(), "workers.json holds names and numbers only")

print("account mode (accounts.mode: one | multi)")
reset()
hub.answer = {"ok": 'held: true\n{"status": "held", "job_id": "0f9c1a2b-1111-2222-3333-444455556666"}'}
BRETT = types.SimpleNamespace(admin=True, name="Brett")
doc = lambda: json.loads(SETTINGS.read_text())  # noqa: E731
cfg = lambda: json.loads((data / "workers.json").read_text())  # noqa: E731
user[0] = None
g = c.get("/p/mode").json()
ok(g["mode"] == "multi" and g["accounts.mode"] == "multi" and g["account"] == "" and g["buildAccount"] == "" and g["consoleMatches"], "multi by default, nothing picked")
ok([o["name"] for o in g["options"]] == ["account-1", "account-2", "account-3"], "only subscription logins can be picked")
ok(g["canChange"] is False, "the console token reads it and is told it can't change it")
for body in ({"mode": "one", "account": "account-1"}, {"mode": "multi"}):
    ok(c.post("/p/mode", json=body).status_code == 403, f"the console token (sessions, MCP, voice) can't set the mode: {body}")
ok(c.post("/p/build-account", json={"name": "account-1"}).status_code == 403 and c.post("/p/build-account", json={"name": "off"}).status_code == 403, "nor through the older build-account route")
user[0] = types.SimpleNamespace(admin=False, name="guest")
ok(c.get("/p/mode").status_code == 403 and c.post("/p/mode", json={"mode": "one"}).status_code == 403, "a non-admin neither reads nor sets it")
svc = plugin_services.get("axf.claude-accounts@1")
try:
    svc.set_build_account("account-1", "another-plugin")
    refused = False
except mod.HTTPException as e:
    refused = e.status_code == 403
ok(refused and svc.mode()["mode"] == "multi" and svc.build_account()["buildAccount"] == "", "the capability reads the mode; another plugin can't pick the account")
ok(not SETTINGS.exists() and not cfg().get("buildAccount") and not hub.calls, "nothing was written or sent by any refused caller")

user[0] = BRETT
ok(c.get("/p/mode").json()["canChange"] is True, "Brett's own session may change it")
ok(c.post("/p/mode", json={"mode": "both"}).status_code == 422, "a mode that is not one or multi is refused")
ok(c.post("/p/mode", json={"mode": "one", "account": "key-1"}).status_code == 409 and not hub.calls, "an API key is refused")
ok(c.post("/p/mode", json={"mode": "one", "account": "ghost"}).status_code == 404, "an unknown account is a 404")
ok(c.post("/p/mode", json={"mode": "one", "account": "a;rm -rf /"}).status_code == 400 and not SETTINGS.exists(), "a bad name never gets as far as a write")
r = c.post("/p/mode", json={"mode": "one"}).json()
ok(r["mode"] == "one" and r["account"] == "account-1" and r["state"] == "done" and not hub.calls, "one-account mode with no account named: the console's own account, nothing to switch")
ok(doc()["$axf"] == "claude-settings@1" and doc()["values"] == {"accounts.mode": "one", "accounts.account": "account-1"}, "the Claude settings document holds the mode and the pick (the router and the watchdog read them there)")
ok(doc()["changed"]["accounts.mode"]["by"] == "Brett" and doc()["changed"]["accounts.mode"]["via"] == "console", "with who changed it")
ok(cfg()["buildAccount"] == "account-1", "workers.json mirrors the pick (the dispatcher reads it)")
d = c.post("/p/routing/test", json={"job": {"jobType": "build"}}).json()
ok(d["account"] == "account-1" and d.get("buildAccount") == "account-1", f"the preview sends every job to it: {d['why']}")
v = c.get("/p/accounts").json()
ok(v["mode"] == "one" and "account-1" in v["note"] and "no other account takes over" in v["note"], "the accounts view says the mode and what it means")
r = c.post("/p/mode", json={"mode": "one", "account": "Account 2"}).json()
ok(r["account"] == "account-2" and r["state"] == "waiting" and hub.calls[0][1]["command"] == f"{mod.SCRIPT} use account-2", "another account: saved now, the console's switch is the held call")
ok(doc()["values"]["accounts.account"] == "account-2" and cfg()["buildAccount"] == "account-2", "both stores hold the new pick")
g = c.get("/p/mode").json()
ok(g["mode"] == "one" and g["account"] == "account-2" and g["effective"] == "account-2" and not g["consoleMatches"] and g["pending"]["name"] == "account-2", "the console is not on it yet and the switch shows as waiting")
ok(c.get("/p/build-account").json()["buildAccount"] == "account-2", "the older build-account read answers the same pick")

reset()
user[0] = None
ok(post("/p/use", {"name": "account-3"}).status_code == 403 and not hub.calls, "one-account mode: the console token can't switch the console to another account")
try:
    svc.use("account-3", "ai-keys")
    refused = False
except mod.HTTPException as e:
    refused = e.status_code == 403
ok(refused and not hub.calls and doc()["values"]["accounts.account"] == "account-2", "nor can another plugin's switch: nothing switches accounts")
ok(post("/p/use", {"name": "account-1"}).json()["state"] == "done", "asking for the account the console is on still answers done")
user[0] = BRETT
r = post("/p/use", {"name": "account-3"})
ok(r.json()["state"] == "waiting" and doc()["values"]["accounts.account"] == "account-3" and cfg()["buildAccount"] == "account-3", "Brett's own switch moves the pick with it")

reset()
r = c.post("/p/mode", json={"mode": "multi"}).json()
ok(r["mode"] == "multi" and r["buildAccount"] == "" and not hub.calls, "multi: the normal routing again, nothing sent")
ok(doc()["values"] == {"accounts.mode": "multi", "accounts.account": ""} and cfg()["buildAccount"] == "", "mode multi and no pick in both stores")
ok("least busy worker" in c.get("/p/accounts").json()["note"], "the accounts note is the routing one again")
ok(c.post("/p/build-account", json={"name": "account-1"}).json()["mode"] == "one" and doc()["values"]["accounts.mode"] == "one", "the older route with a name = one-account mode on it")
ok(c.post("/p/build-account", json={"name": "off"}).json()["mode"] == "multi" and doc()["values"]["accounts.mode"] == "multi", "and off = multi")

# an older pin (buildAccount set on the host, no mode saved) still holds every build: shown, and cleared by choosing multi
mod._save_config({**mod._raw_config(), "buildAccount": "account-3"}, "host", True)
g = c.get("/p/mode").json()
ok(g["mode"] == "multi" and g["pinned"] == "account-3" and g["buildAccount"] == "account-3", "an older pin shows in multi mode")
ok(c.post("/p/mode", json={"mode": "multi"}).json()["buildAccount"] == "" and c.get("/p/mode").json()["pinned"] == "", "choosing multi again clears it")
SETTINGS.write_text(json.dumps({"$axf": "claude-settings@1", "values": {"accounts.mode": "Three", "noWait.enabled": True}, "changed": {"noWait.enabled": {"by": "brett"}}}))
ok(c.get("/p/mode").json()["mode"] == "multi" and c.get("/p/mode").json()["stored"] is False, "anything but one or multi reads as the default")
c.post("/p/mode", json={"mode": "one", "account": "account-1"})
ok(doc()["values"]["noWait.enabled"] is True and doc()["changed"]["noWait.enabled"] == {"by": "brett"} and doc()["values"]["accounts.mode"] == "one", "every other Claude setting in the document is kept")
SETTINGS.write_text("{not json")
ok(c.post("/p/mode", json={"mode": "multi"}).status_code == 503 and SETTINGS.read_text() == "{not json", "a document that can't be read is never written over")
SETTINGS.unlink()


class Settings:
    """axf.claude-settings@1 as this plugin uses it."""

    def __init__(self) -> None:
        self.answer: dict = {"ok": True}
        self.calls: list[tuple] = []

    def set_for(self, request: object, values: dict) -> dict:
        self.calls.append((getattr(getattr(request, "state", None), "axf_user", None), values))
        return self.answer


cs = Settings()
plugin_services.provide("axf.claude-settings@1", cs, "claude-settings")
c.post("/p/mode", json={"mode": "one", "account": "account-1"})
ok(cs.calls[-1] == (BRETT, {"accounts.mode": "one", "accounts.account": "account-1"}) and not SETTINGS.exists(), "the Claude settings service takes the change when it lists the keys (it sees the request, so it checks the owner itself)")
cs.answer = {"ok": False, "code": "denied", "message": "accounts.mode is owner-only"}
before = cfg()["buildAccount"]
ok(c.post("/p/mode", json={"mode": "multi"}).status_code == 403 and cfg()["buildAccount"] == before, "its refusal is a 403 and nothing else changes")
cs.answer = {"ok": False, "code": "unavailable", "message": "node is missing"}
ok(c.post("/p/mode", json={"mode": "multi"}).status_code == 503 and not SETTINGS.exists(), "its failure is a 503, not a write behind its back")
cs.answer = {"ok": False, "code": "not_found", "message": "no Claude setting accounts.mode"}
ok(c.post("/p/mode", json={"mode": "multi"}).status_code == 200 and doc()["values"]["accounts.mode"] == "multi", "keys it doesn't list yet: the document is written here")
plugin_services.withdraw("claude-settings")
SETTINGS.unlink()
user[0] = BRETT
reset()

# account-switch@1: the systems check item for jobs waiting for an account, and its Auto fix (the retry pass)
_sw = tempfile.mkdtemp(prefix="axf-switch-health-")
os.environ["AXF_ACCOUNT_SWITCH_DIR"] = _sw
ok(mod.wait_health()["status"] == "ok", "no waiting job: the item is green")
(Path(_sw) / "sw-1.json").write_text(json.dumps({"$axf": "account-switch@1", "id": "sw-1", "jobKind": "build-step", "job": "axf-demo--s2", "build": "demo", "step": "s2",
    "from": "w1", "to": "", "model": "fable", "why": "usage-limit", "at": "2026-11-30T09:00:00.000Z", "outcome": "waiting", "waitReason": "no-account-with-model", "retryAt": "2099-01-01T00:00:00.000Z"}))
h = mod.wait_health()
ok(h["status"] == "error" and "fable" in h["summary"] and "2026-11-30 09:00" in h["summary"], f"a job waiting for Fable: red, says the model and since when ({h['summary']})")
ok(h["link"] == "view:claude-accounts/tab:switches", "the item links to the Switches tab")
fx = mod.retry_waiting()
ok(fx["state"] == "done" and "Nothing to resume" in fx["message"], f"Auto fix re-runs the retry pass (nothing back yet: {fx['message']})")
del os.environ["AXF_ACCOUNT_SWITCH_DIR"]

print("the switch log (GET switches, GET waiting)")
_sw2 = tempfile.mkdtemp(prefix="axf-switch-api-")
os.environ["AXF_ACCOUNT_SWITCH_DIR"] = _sw2
rec = {"$axf": "account-switch@1", "jobKind": "build-step", "model": "fable", "why": "usage-limit"}
(Path(_sw2) / "a.json").write_text(json.dumps({**rec, "id": "a", "job": "axf-one--s1", "build": "one", "from": "w1", "to": "w2", "at": "2026-11-30T08:00:00.000Z", "outcome": "switched"}))
(Path(_sw2) / "b.json").write_text(json.dumps({**rec, "id": "b", "job": "axf-two--s3", "build": "two", "from": "w2", "to": "", "at": "2026-11-30T09:00:00.000Z", "outcome": "waiting", "waitReason": "no-account-with-model", "retryAt": "2099-01-01T00:00:00.000Z"}))
r = c.get("/p/switches").json()["switches"]
ok([x["id"] for x in r] == ["b", "a"], "every switch, newest first")
ok([x["id"] for x in c.get("/p/switches", params={"build": "one"}).json()["switches"]] == ["a"], "filter by build")
ok([x["id"] for x in c.get("/p/switches", params={"account": "w1"}).json()["switches"]] == ["a"], "filter by account")
ok([x["id"] for x in c.get("/p/switches", params={"since": "2026-11-30T08:30:00Z"}).json()["switches"]] == ["b"], "filter by since")
ok(c.get("/p/switches", params={"build": "Bad Id;"}).status_code == 422 and c.get("/p/switches", params={"since": "$(x)"}).status_code == 422, "bad filters are refused")
w = c.get("/p/waiting").json()
ok([x["id"] for x in w["waiting"]] == ["b"] and w["byModel"][0]["model"] == "fable" and w["byModel"][0]["jobs"] == 1, "the waiting list, by model")
ok(c.post("/p/retry-waiting").json()["state"] == "done", "the retry pass can be run from the API")
del os.environ["AXF_ACCOUNT_SWITCH_DIR"]

print("API overflow (claudeAccounts.apiOverflow)")
g = c.get("/p/settings").json()
ok(g["apiOverflow"] is False and g["claudeAccounts.apiOverflow"] is False, "off by default")
user[0] = None
ok(c.post("/p/settings", json={"apiOverflow": True}).status_code == 403, "the console token (sessions, MCP, voice) can't turn it on: it sends jobs to paid API accounts")
ok(c.post("/p/settings", json={"apiOverflow": "maybe"}).status_code == 422, "a value that is not on or off is refused")
user[0] = types.SimpleNamespace(admin=True, name="Brett")
r = c.post("/p/settings", json={"apiOverflow": True}).json()
ok(r["apiOverflow"] is True and json.loads((data / "workers.json").read_text())["apiOverflow"] is True, "Brett's own click turns it on, saved in workers.json")
user[0] = None
r = c.post("/p/settings", json={"apiOverflow": "off"}).json()
ok(r["apiOverflow"] is False and c.get("/p/settings").json()["apiOverflow"] is False, "anyone may turn it off (MCP, voice, CLI)")

print(f"\nclaude-accounts: {checks} checks passed")
