"""Server part of the Phone Connect self-test (run by test.py, which supplies check / ok / E / FX / TMP)."""
# ruff: noqa: F821 — check, ok, E, FX, TMP come from test.py
import importlib.util
import json
import os
import re
import sys
import types
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

import wall

HERE = Path(__file__).resolve().parent
_pkg = types.ModuleType("axf_console_plugins")
_pkg.__path__ = []
sys.modules.setdefault("axf_console_plugins", _pkg)
_spec = importlib.util.spec_from_file_location("axf_console_plugins.phone_connect", HERE / "server/__init__.py", submodule_search_locations=[str(HERE / "server")])
pc = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = pc
_spec.loader.exec_module(pc)
svc = sys.modules["axf_console_plugins.phone_connect.service"]
S = sys.modules["axf_console_plugins.phone_connect.store"]

BRETT = wall.Caller("brett", "admin", frozenset({"*"}), "session")
HOST = "console.test"
app = FastAPI()


@app.middleware("http")
async def who(request: Request, call_next):
    """Stands in for main.py's auth: `x-test-person: 1` = the wall's admin browser, else the console token."""
    request.state.axf_user = BRETT if request.headers.get("x-test-person") == "1" else wall.TOKEN_CALLER
    return await call_next(request)


app.include_router(pc.router, prefix="/api/plugins/phone-connect")
app.include_router(pc.device_router, prefix="/api/plugins/phone-connect/device")
cl = TestClient(app, base_url=f"https://{HOST}")
P = "/api/plugins/phone-connect"
PERSON = {"x-test-person": "1", "origin": f"https://{HOST}"}
SESSION = {"x-axf-session": "axf-build-test", "x-axf-via": "mcp"}
DEV = {"deviceId": "phone-0123456789abcdef", "name": "samsung SM-S938B", "app": "phone-connect-droid", "appVersion": "1.0.0",
       "platform": "android", "capabilities": ["open-url@1", "notify@1", "approvals@1", "recorder@1", "voice@1"]}

# ---- s7 pairing routes

r = cl.post(f"{P}/pair/start", headers=SESSION).json()
ok("a session may issue a code", r["ok"] and E.is_code(r["pairing"]["code"]) and r["pairing"]["issuedBy"]["kind"] == "session")
code1 = r["pairing"]["code"]
r2 = cl.post(f"{P}/pair/start", headers=SESSION).json()
check("issuing again cancels the old code", S.pairing(code1)["state"], "cancelled")
code = r2["pairing"]["code"]
check("GET pair shows the pending code", cl.get(f"{P}/pair").json()["pairing"]["code"], code)

r = cl.post(f"{P}/pair/confirm", json={"code": code, "device": DEV, "person": {"kind": "person", "who": "brett"}}, headers=SESSION)
check("the console token cannot claim, even naming a person in the body", (r.status_code, r.json()["error"]["code"]), (403, "denied"))
check("a refused claim leaves the code pending", S.pairing(code)["state"], "pending")
r = cl.post(f"{P}/pair/confirm", json={"code": "AAAAAAAA", "device": DEV}, headers=PERSON)
check("wrong code", r.json()["error"]["code"], "denied")
r = cl.post(f"{P}/pair/confirm", json={"code": code, "device": DEV}, headers={"x-test-person": "1", "origin": "https://evil.test"})
check("a person from another origin is not a person", r.json()["error"]["code"], "denied")
r = cl.post(f"{P}/pair/confirm", json={"code": code, "device": DEV}, headers=PERSON)
j = r.json()
ok("Brett's own sign-in claims and gets the token once", r.status_code == 200 and E.is_token(j["token"]) and j["device"]["state"] == "paired")
TOKEN = j["token"]
ok("the token is never stored", TOKEN not in (Path(TMP) / "plugins/phone-connect/devices/phone-0123456789abcdef.json").read_text())
ok("the device view never shows the hash", "hash" not in (j["device"]["token"] or {}))
check("claimed code is spent", cl.post(f"{P}/pair/confirm", json={"code": code, "device": DEV}, headers=PERSON).json()["error"]["code"], "denied")
devs = cl.get(f"{P}/devices").json()["devices"]
check("GET devices lists the phone", [d["deviceId"] for d in devs], ["phone-0123456789abcdef"])
check("GET devices/{id}", cl.get(f"{P}/devices/phone-0123456789abcdef").json()["device"]["presence"], "online")
check("unknown device", cl.get(f"{P}/devices/phone-ffffffffffffffff").status_code, 404)
r = cl.delete(f"{P}/devices/phone-0123456789abcdef", headers=SESSION)
check("a session cannot revoke", (r.status_code, r.json()["error"]["code"]), (403, "denied"))
r = cl.post(f"{P}/devices/phone-0123456789abcdef/settings", json={"watch": {"on": True}}, headers=SESSION)
check("a session cannot change a phone's settings", r.status_code, 403)
r = cl.post(f"{P}/devices/phone-0123456789abcdef/settings", json={"urlPolicy": {"mode": "allowlist", "allowlist": ["github.com"]}}, headers=PERSON)
check("the owner sets the url policy", r.json()["device"]["urlPolicy"], {"mode": "allowlist", "allowlist": ["github.com"]})
_passed = 0

# ---- s8 queue + delivery

DEVH = {"authorization": f"Bearer {TOKEN}", "x-axpp": "axpp@1"}
check("no X-AXPP header", cl.post(f"{P}/device/hello", json={}, headers={"authorization": f"Bearer {TOKEN}"}).json()["error"]["code"], "invalid")
check("bad token", cl.post(f"{P}/device/hello", json={}, headers={**DEVH, "authorization": "Bearer tok_" + "z" * 32}).json()["error"]["code"], "denied")
h = cl.post(f"{P}/device/hello", json={"device": {"capabilityState": {"recorder@1": {"running": False}}}}, headers=DEVH).json()
ok("hello answers the watch, url policy and features", h["ok"] and h["features"]["open_url"] is True and h["hub"]["pollWaitSeconds"] == 25)
check("nothing queued: next is 204", cl.get(f"{P}/device/next", headers=DEVH).status_code, 204)
r = cl.post(f"{P}/open", json={"url": "https://console.test/x"}, headers=SESSION).json()
check("url outside the allowlist policy is denied", r["error"]["code"], "denied")
r = cl.post(f"{P}/open", json={"url": "intent://x"}, headers=SESSION).json()
check("intent: never opens", r["error"]["code"], "denied")
r = cl.post(f"{P}/open", json={"url": "https://github.com/MossesX"}, headers=SESSION).json()
ok("open_url inside the policy is queued", r["ok"] and r["command"]["status"] == "queued" and r["command"]["from"]["via"] == "mcp")
cid = r["id"]
w = cl.get(f"{P}/device/next", headers=DEVH).json()
check("the phone gets the AXPP call", (w["protocol"], w["kind"], w["id"], w["payload"]["tool"]), ("axpp@1", "call", cid, "browser.open"))
check("sent once", cl.get(f"{P}/device/next", headers=DEVH).status_code, 204)
check("ack", cl.post(f"{P}/device/ack", json={"protocol": "axpp@1", "correlationId": cid, "status": "shown"}, headers=DEVH).json()["status"], "acked")
check("result", cl.post(f"{P}/device/answer", json={"protocol": "axpp@1", "kind": "result", "correlationId": cid, "payload": {"opened": True}}, headers=DEVH).json()["status"], "done")
c = cl.get(f"{P}/commands/{cid}").json()["command"]
ok("command carries ack and result", c["ack"]["status"] == "shown" and c["result"]["ok"] and c["result"]["data"] == {"opened": True})
r = cl.post(f"{P}/command", json={"command": "amberx.open_url", "arguments": {"url": "https://github.com/"}}, headers=SESSION).json()
ok("the AmberX alias still works and says it is deprecated", r["ok"] and "deprecated" in r["deprecated"])
r = cl.post(f"{P}/recorder/start", json={"session": "Build review"}, headers=SESSION).json()
check("recorder.start without a confirm", r["error"]["code"], "confirmation_required")
r = cl.post(f"{P}/command", json={"command": "approval", "arguments": {"approvalId": "7a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d", "kind": "approval", "decision": "approve"}}, headers=SESSION).json()
check("a command can never carry a decision", r["error"]["code"], "validation")
r = cl.post(f"{P}/recorder/start", json={"session": "x", "approvalId": "7a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d", "mic": True}, headers=SESSION).json()
ok("mic is not an argument the route passes on", r["ok"] and "mic" not in r["command"]["arguments"])
cl.post(f"{P}/settings", json={"features": {"voice": False}}, headers=PERSON)
check("a feature switched off refuses its command", cl.post(f"{P}/voice", json={"mode": "say", "text": "hi"}, headers=SESSION).json()["error"]["code"], "denied")
cl.post(f"{P}/settings", json={"features": {"voice": True}}, headers=PERSON)
r = cl.post(f"{P}/notify", json={"title": "Build landed"}, headers=SESSION).json()
check("notify defaults to fyi with the direct notify id", (r["command"]["arguments"]["kind"], r["command"]["arguments"]["notifyId"]), ("fyi", "phone-connect.direct"))
st = cl.get(f"{P}/status").json()
ok("status reads presence and the recorder", st["paired"] and st["presence"] == "online" and st["recorder"] == {"running": False})
import importlib  # noqa: E402
import plugin_services  # noqa: E402
cap = plugin_services.get("axf.phone@1")
ok("axf.phone@1 is provided", cap is not None and cap.available())
ok("the capability has no way to decide", not any(hasattr(cap, n) for n in ("decide", "approve", "deny", "shelve")))
# timeouts
old = svc.send("recorder.stop", {}, {"kind": "session", "who": "t", "via": "cli"}, at=E.now_iso())
svc.sweep(E.iso(E.ms(E.now_iso()) + 3600_000))
check("an uncollected command times out", S.command(old["id"])["status"], "failed")
# websocket: the same loop over one socket
r = cl.post(f"{P}/open", json={"url": "https://github.com/ws"}, headers=SESSION).json()
with cl.websocket_connect(f"{P}/device/ws", headers={"authorization": f"Bearer {TOKEN}"}) as ws:
    call = ws.receive_json()
    check("ws delivers the call", (call["id"], call["payload"]["tool"]), (r["id"], "browser.open"))
    ws.send_json({"protocol": "axpp@1", "kind": "result", "correlationId": r["id"], "payload": {}})
    check("ws takes the result", ws.receive_json()["status"], "done")

# ---- s9 approvals relay (personOnly)

AID = "7a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d"
TAP = "9f8e7d6c-5b4a-4f3e-8d2c-1b0a9f8e7d6c"
relayed: list = []


class FakeRelay:
    def decide_from_phone_tap(self, tap):
        relayed.append(tap)
        return {"ok": True, "via": "phone", "action": "approve"}


plugin_services.provide("approvals-relay@1", FakeRelay(), folder="approvals-banner")


def prompt(kind="approval", actions=None):
    args = {"approvalId": AID, "kind": kind, "summary": "vps.run: restart traefik"}
    if actions:
        args["actions"] = actions
    r = svc.send("approval", args, {"kind": "service", "who": "approvals-banner", "via": "hub"})
    cl.get(f"{P}/device/next", headers=DEVH)
    return r["id"]


cid = prompt()
r = cl.post(f"{P}/device/answer", json={"protocol": "axpp@1", "kind": "result", "correlationId": cid, "payload": {"decision": "approve"}}, headers=DEVH)
check("a decision without Brett's tap is dropped", (r.status_code, r.json()["error"]["code"]), (403, "denied"))
check("nothing relayed", relayed, [])
check("the prompt stays open", S.command(cid)["status"], "sent")
r = cl.post(f"{P}/device/answer", json={"protocol": "axpp@1", "kind": "result", "correlationId": cid, "payload": {"decision": "shelve"}, "by": {"kind": "person", "tap": TAP}}, headers=DEVH)
check("an action the prompt didn't offer is dropped", r.json()["error"]["code"], "denied")
r = cl.post(f"{P}/device/answer", json={"protocol": "axpp@1", "kind": "result", "correlationId": cid, "payload": {"decision": "approve"}, "by": {"kind": "person", "tap": TAP}}, headers=DEVH).json()
ok("Brett's tap over the device token is relayed", r["ok"] and r["relay"]["ok"] and len(relayed) == 1)
check("the relay gets a verified phone tap", {k: relayed[0][k] for k in ("kind", "auth", "approvalId", "prompt", "decision", "owner")},
      {"kind": "phone-tap", "auth": "device", "approvalId": AID, "prompt": "approval", "decision": "approve", "owner": "brett"})
cid = prompt()
r = cl.post(f"{P}/command", json={"command": "approval", "arguments": {"approvalId": AID, "kind": "approval"}, "decision": "approve"}, headers=PERSON).json()
ok("a decision field on the console's command route is ignored (only shows a prompt)", r["ok"] and len(relayed) == 1)
# no route anywhere decides: the router has no decide / approve / deny path, and the console token can't post a result
paths = [getattr(rt, "path", "") for rt in pc.router.routes]
ok("no console route decides", not any(w in p for p in paths for w in ("decide", "approve", "deny", "shelve")))
r = cl.post(f"{P}/device/answer", json={"protocol": "axpp@1", "kind": "result", "correlationId": cid, "payload": {"decision": "approve"}, "by": {"kind": "person", "tap": TAP}}, headers={**SESSION, "x-axpp": "axpp@1", "authorization": "Bearer axf-console-token"})
check("the console token is not a device token", r.json()["error"]["code"], "denied")
check("still one relayed decision", len(relayed), 1)

# the approvals banner's side refuses anything that isn't a verified phone tap
_ab = importlib.util.spec_from_file_location("approvals_banner_for_phone", HERE.parent / "approvals-banner/server/__init__.py")
ab = importlib.util.module_from_spec(_ab)
_ab.loader.exec_module(ab)
good = {"kind": "phone-tap", "auth": "device", "by": {"kind": "person", "tap": TAP}, "approvalId": AID, "prompt": "veto", "decision": "deny", "owner": "brett"}
check("relay: a verified tap passes the shape check", ab.phone_tap_errors(good), "")
ok("relay: a session-made tap is refused", ab.phone_tap_errors({**good, "auth": "session"}) != "")
ok("relay: no tap uuid is refused", ab.phone_tap_errors({**good, "by": {"kind": "person"}}) != "")
ok("relay: a device-made decision is refused", ab.phone_tap_errors({**good, "by": {"kind": "device"}}) != "")
check("relay: refused taps are never sent to the hub", ab.PhoneTapRelay().decide_from_phone_tap({**good, "auth": "token"})["code"], "denied")
os.environ.pop("AXF_HUB_RELAY_USER", None)
check("relay: without the owner sign-in nothing is decided", ab.PhoneTapRelay().decide_from_phone_tap(good)["code"], "no_credential")

# ---- s10 alerts to the phone
r = cap.push_alert({"source": "systems-check", "severity": "error", "title": "CI red on main", "body": "android.yml failed"}, "builds.ci-red", "https://console.test/builds")
c = S.command(r["id"])
check("an alert becomes a phone notification", (c["command"], c["arguments"]["kind"], c["arguments"]["priority"], c["arguments"]["notifyId"]), ("notify", "alert", "high", "builds.ci-red"))
r = cap.push_alert({"source": "x", "severity": "warning", "title": "t"}, "", "https://elsewhere.test/")
ok("a link outside the phone's policy is dropped, not refused", r["ok"] and "url" not in S.command(r["id"])["arguments"])


class Gate:
    def allowed(self, type_id, channel):
        return type_id != "phone-connect.direct"


plugin_services.provide("axf.notify@1", Gate(), folder="notify-control")
check("a direct notification asks axf.notify@1 first", cl.post(f"{P}/notify", json={"title": "x"}, headers=SESSION).json()["error"]["code"], "denied")
ok("the alert hub's own pushes were checked already", cap.push_alert({"source": "x", "severity": "error", "title": "t"}, "phone-connect.direct")["ok"])
plugin_services.withdraw("notify-control")

# ---- alerts while the phone is not polling: held for its next check-in, every send in the journal, old pairings retired
import datetime  # noqa: E402

LIVE = "phone-0123456789abcdef"
ALERTS = {"kind": "service", "who": "alerts", "via": "console"}


def _at(seconds: float) -> str:
    return (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=seconds)).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def _journal(cid: str = "") -> list:
    return [x for x in S.read_log(400) if not cid or x.get("id") == cid]


NOTE = {"kind": "alert", "title": "CI red on main", "notifyId": "ci.failed", "priority": "high"}
AWAY = _at(600)  # ten minutes on: the phone has not polled for longer than HUB.onlineSeconds
try:
    svc.send("notify", NOTE, ALERTS, at=AWAY)
    refused = ""
except svc.PhoneError as e:
    refused = e.err["code"]
check("any other sender is still refused while the phone is not polling", refused, "offline")
last = S.read_log(1)[0]
ok("the refusal is in the journal as failed, with why", last["outcome"] == "failed" and last["code"] == "offline" and "offline" in last["why"] and last["notifyId"] == "ci.failed")
r = svc.send("notify", NOTE, ALERTS, at=AWAY, hold=True)
held = S.command(r["id"])
ok("an alert for a phone that is not polling is held, not refused", r["ok"] and r["held"] and held["status"] == "queued" and held["held"] is True and held["ttl"] == svc.HOLD_TTL_S)
line = _journal(r["id"])[-1]
ok("the journal says held and why", line["op"] == "command" and line["outcome"] == "held" and "offline" in line["why"] and "checks in" in line["why"])
w = svc.next_call(S.device(LIVE), _at(1500))
check("the held alert goes out on the phone's next check-in", (w["id"], w["payload"]["tool"]), (r["id"], "notify.show"))
check("the phone shows it", cl.post(f"{P}/device/answer", json={"protocol": "axpp@1", "kind": "result", "correlationId": r["id"], "payload": {"shown": True}}, headers=DEVH).json()["status"], "done")
line = _journal(r["id"])[-1]
ok("the journal says delivered", line["op"] == "delivery" and line["outcome"] == "delivered" and line["held"] is True and line["notifyId"] == "ci.failed")
cl.post(f"{P}/device/hello", json={}, headers=DEVH)
r = cap.push_alert({"source": "ci", "severity": "error", "title": "CI red on main"}, "ci.failed")
ok("with the phone polling the alert hub's push is queued as before", r["ok"] and "held" not in r and S.command(r["id"])["ttl"] == 60 and _journal(r["id"])[-1]["outcome"] == "queued")
svc.sweep(_at(120))
r = svc.send("notify", NOTE, ALERTS, at=AWAY, hold=True)
svc.sweep(_at(600 + svc.HOLD_TTL_S + 5))
line = _journal(r["id"])[-1]
ok("a held alert the phone never came back for fails after its hour, and the journal says why",
   S.command(r["id"])["status"] == "failed" and line["outcome"] == "failed" and line["code"] == "timeout" and "did not collect" in line["why"])
ids = [svc.send("notify", {**NOTE, "title": f"alert {i}"}, ALERTS, at=_at(600 + i), hold=True)["id"] for i in range(svc.HOLD_MAX + 2)]
waiting = [x for x in S.commands(LIVE, limit=1000, open_only=True) if x.get("held")]
ok("at most HOLD_MAX alerts wait for a phone: the oldest give way to the newest",
   len(waiting) == svc.HOLD_MAX and S.command(ids[0])["status"] == "failed" and S.command(ids[1])["status"] == "failed" and S.command(ids[-1])["status"] == "queued"
   and "dropped" in _journal(ids[0])[-1]["why"])
svc.sweep(_at(700 + svc.HOLD_TTL_S))

live = S.device(LIVE)
OLD_TOKEN = "tok_" + "a" * 32


def _old(device_id: str, paired_days: float, seen_days: float | None, token: str = "") -> dict:
    return S.save_device({**live, "deviceId": device_id, "pairedAt": _at(-paired_days * 86400), "lastSeenAt": _at(-seen_days * 86400) if seen_days is not None else "",
                          "token": {**live["token"], "hash": E.sha256hex(token or "tok_" + device_id[-4:] * 8)}})


_old("phone-00000000000000a1", 30, 12, OLD_TOKEN)
_old("phone-00000000000000a2", 40, None)
_old("phone-00000000000000a3", 5, 2)
cl.post(f"{P}/device/hello", json={}, headers=DEVH)  # the phone in use checks in: the old pairings are retired there
a1, a2, a3 = (S.device(f"phone-00000000000000a{i}") for i in (1, 2, 3))
ok("pairings a newer one replaced are archived, not deleted", all(d and d["state"] == "revoked" and d["token"] is None and d["archived"]["by"]["who"] == "phone-connect" for d in (a1, a2)))
ok("the archive note says why", "last seen 12 days ago" in a1["archived"]["why"] and "never seen" in a2["archived"]["why"] and LIVE in a1["archived"]["why"])
ok("a pairing seen inside the week is left alone, and so is the phone in use", a3["state"] == "paired" and "archived" not in a3 and S.device(LIVE)["state"] == "paired")
check("the archive lists them", sorted(d["deviceId"] for d in S.archived()), ["phone-00000000000000a1", "phone-00000000000000a2"])
check("only live pairings are targets", sorted(d["deviceId"] for d in S.paired()), ["phone-00000000000000a3", LIVE])
check("sends go to the phone in use", svc.default_device()["deviceId"], LIVE)
ok("each archive is in the journal", [x["deviceId"] for x in S.read_log(400) if x.get("op") == "archive"] == ["phone-00000000000000a3"[:-1] + "1", "phone-00000000000000a3"[:-1] + "2"])
check("nothing more to retire", svc.retire_stale(), [])
e = cl.post(f"{P}/device/hello", json={}, headers={**DEVH, "authorization": f"Bearer {OLD_TOKEN}"}).json()["error"]
ok("a retired phone is told to pair again", e["code"] == "revoked" and "retired" in e["message"] and e["detail"]["reason"] == "pair")
for i in (1, 2, 3):
    S.forget_device(f"phone-00000000000000a{i}")
cl.post(f"{P}/device/hello", json={}, headers=DEVH)
check("the phone in use is online again", svc.status()["link"]["state"], "connected")

# ---- s14 state + addresses
stt = cl.get(f"{P}/state").json()
ok("state carries status, devices, settings and commands", stt["$axf"] == "phone-connect-state@1" and stt["devices"] and "features" in stt["settings"] and isinstance(stt["commands"], list))
check("state names the settings address", stt["links"]["settings"], "view:settings/tab:settings.tabs=plugins/subtab:settings.subtabs=phone-connect")
check("state names each phone's row", stt["links"]["devices"]["phone-0123456789abcdef"], "row:device/phone-0123456789abcdef")

# ---- s15 systems check
regd: dict = {}


class Health:
    def register(self, item, owner):
        regd[item["id"]] = (item, owner)


plugin_services.provide("axf.health@1", Health(), folder="systems-check")
svc._health_done = False
ok("the check registers on axf.health@1", svc.ensure_health() and "phone-connect" in regd and regd["phone-connect"][1] == "phone-connect")
item = regd["phone-connect"][0]
check("online phone → ok", item["run"]()["status"], "ok")
late = E.iso(E.ms(E.now_iso()) + 3600_000)
check("unwatched phone silent an hour → amber", svc.health_probe(late)["status"], "warn")
days = svc.health_probe(E.iso(E.ms(E.now_iso()) + 25 * 3600_000))
ok("unwatched phone silent over a day → red, and it says no alert reached it", days["status"] == "error" and "no phone alert has reached it" in days["summary"] and any("Re-pair" in x for x in days["details"]))
cl.post(f"{P}/devices/phone-0123456789abcdef/settings", json={"watch": {"on": True}}, headers=PERSON)
check("watched phone silent an hour → red", svc.health_probe(late)["status"], "error")
raised: list = []
import console_context as cx  # noqa: E402
cx.set_context(raise_alert=lambda a: raised.append(a) or {})
r = svc.health_fix(late)
ok("auto fix sends the open-the-app notice", r["state"] == "started" and raised and raised[-1]["key"].startswith("phone-connect:offline:"))
for d in S.paired():
    svc.revoke(d["deviceId"], {"kind": "person", "who": "brett"})
check("nothing paired → amber", svc.health_probe()["status"], "warn")
r = svc.health_fix()
ok("auto fix issues a pairing code and sends it", r["state"] == "done" and E.is_code(svc.current_pairing()["code"]) and raised[-1]["key"] == "phone-connect:pair:notice")

# ---- s21 voice in
ran: list = []


class CC:
    def run(self, command, grants=None, by="", audience="owner"):
        ran.append(command)
        return {"ok": True, "status": "delivered"}


plugin_services.provide("console-commands@1", CC(), folder="console-commands")
svc.pair_start({"kind": "person", "who": "brett"})
p2 = S.pending_pairing()
j2 = cl.post(f"{P}/pair/confirm", json={"code": p2["code"], "device": DEV}, headers=PERSON).json()
DEVH2 = {"authorization": f"Bearer {j2['token']}", "x-axpp": "axpp@1"}
r = cl.post(f"{P}/device/voice-in", json={"text": "open the build manager"}, headers=DEVH2).json()
ok("a phrase from the phone reaches the console as phone.voice", r["ok"] and ran and ran[-1]["path"] == "phone.voice" and ran[-1]["input"]["args"] == ["open the build manager"])
check("the console token can't speak as the phone", cl.post(f"{P}/device/voice-in", json={"text": "x"}, headers={**SESSION, "x-axpp": "axpp@1"}).json()["error"]["code"], "denied")

# ---- s23 axHub tool names answered by the phone
cap2 = plugin_services.get("axf.phone@1")
check("recorder_start never goes around the hub's approval", cap2.hub_tool("amberx.recorder_start", {"session": "x"}), None)
cl.post(f"{P}/device/hello", json={}, headers=DEVH2)
r = cap2.hub_tool("amberx.recorder_status", {}, wait_s=0)
ok("amberx.recorder_status is answered by the paired phone", r is not None and r["ok"] and r["command"]["command"] == "recorder.status")
r = cap2.hub_tool("amberx.open_url", {"url": "https://console.amberxai.com/x", "browser": "chrome"}, wait_s=0)
ok("amberx.open_url with a browser opens in that browser", r is not None and r["ok"] and {k: r["command"]["arguments"][k] for k in ("where", "browser")} == {"where": "browser", "browser": "chrome"})
r = cap2.hub_tool("amberx.open_url", {"url": "https://console.amberxai.com/x", "where": "overlay", "browser": "chrome"}, wait_s=0)
ok("amberx.open_url with where: overlay asks for the console app first (the wake), the named browser after it",
   r is not None and r["ok"] and {k: r["command"]["arguments"][k] for k in ("where", "browser")} == {"where": "overlay", "browser": "chrome"})
ok("hub_tool: an unanswered open is not called opened", r["opened"]["answered"] is False and r["opened"]["opened"] is False and r["opened"]["notified"] is False and "not answered" in r["output"])
r = cap2.hub_tool("amberx.open_url", {"url": "https://intent.example/"}, wait_s=0)
ok("amberx.open_url keeps the phone's url policy", r is not None and not r["ok"] and r["error"]["code"] == "denied")
for d in S.paired():
    svc.revoke(d["deviceId"], {"kind": "person", "who": "brett"})
check("no phone: the caller goes to axHub as before", cap2.hub_tool("amberx.open_url", {"url": "https://console.test/"}), None)

# ---- token rejection stops the retry loop (Fable audit F8): the console says "re-pair", once, machine-readable
from axf_console_plugins.phone_connect import approvals as AP  # noqa: E402


def pair_again() -> dict:
    svc.pair_start({"kind": "person", "who": "brett"})
    j = cl.post(f"{P}/pair/confirm", json={"code": S.pending_pairing()["code"], "device": DEV}, headers=PERSON).json()
    h = {"authorization": f"Bearer {j['token']}", "x-axpp": "axpp@1"}
    cl.post(f"{P}/device/hello", json={}, headers=h)
    return h


DEVH3 = pair_again()
check("a paired phone that greeted is connected", cl.get(f"{P}/status").json()["link"]["state"], "connected")
raised.clear()
svc.revoke("phone-0123456789abcdef", {"kind": "person", "who": "brett"})
r = cl.post(f"{P}/device/hello", json={}, headers=DEVH3)
e = r.json()["error"]
check("a revoked key is answered revoked, with the reason to pair", (r.status_code, e["code"], e["retryable"], e["detail"]["reason"]), (410, "revoked", False, "pair"))
check("the phone's verdict on that reply: rejected, never retried", E.link_verdict({"status": r.status_code, "code": e["code"]}), "rejected")
r = cl.get(f"{P}/device/next", headers=DEVH3)
check("next with the dead key is rejected too", E.link_verdict({"status": r.status_code, "code": r.json()["error"]["code"]}), "rejected")
st = cl.get(f"{P}/status").json()
ok("status says disconnected, tap to re-pair", st["link"]["state"] == "disconnected" and "re-pair" in st["link"]["message"] and st["link"]["repair"].endswith("tab:phone-connect.tabs=pair"))
ok("the rejection is counted, never the key itself", st["link"]["rejected"]["count"] == 2 and st["link"]["rejected"]["prefix"] == DEVH3["authorization"][7:15]
   and DEVH3["authorization"][7:] not in (Path(TMP) / "plugins/phone-connect/link.json").read_text())
check("one banner alert for it, not one per retry", [a["key"] for a in raised if a["key"].startswith("phone-connect:rejected:")], [f"phone-connect:rejected:{DEVH3['authorization'][7:15]}"])
hp = svc.health_probe()
ok("the systems check turns red and says re-pair", hp["status"] == "error" and "old key" in hp["summary"] and hp["link"].endswith("tab:phone-connect.tabs=pair"))
check("its auto fix makes a pairing code", svc.health_fix()["state"], "done")
r = cl.post(f"{P}/device/hello", json={}, headers={"authorization": "Bearer not-a-device-key", "x-axpp": "axpp@1"})
ok("a caller that is no phone at all is refused without being counted", r.json()["error"]["code"] == "denied" and cl.get(f"{P}/status").json()["link"]["rejected"]["count"] == 2)
r = cl.post(f"{P}/device/hello", json={}, headers={"authorization": "Bearer tok_" + "q" * 32, "x-axpp": "axpp@1"}).json()
check("an unknown key: denied, reason pair", (r["error"]["code"], r["error"]["detail"]["reason"]), ("denied", "pair"))
check("the phone's verdict on a bare 401 (a proxy): retry twice, then rejected", [E.link_verdict({"status": 401, "code": ""}, n) for n in range(3)], ["retry", "retry", "rejected"])
DEVH4 = pair_again()
st = cl.get(f"{P}/status").json()
ok("pairing again clears it", st["link"]["state"] == "connected" and st["link"]["rejected"] is None and svc.health_probe()["status"] == "ok")

# ---- presence (MCP phone_status)
pr = cl.get(f"{P}/presence").json()
ok("presence: paired, online, when it last checked in", pr["ok"] and pr["paired"] and pr["online"] and pr["presence"] == "online" and E.is_timestamp(pr["lastSeenAt"])
   and pr["lastSeenAgo"].endswith("s ago") and pr["device"]["name"] == DEV["name"] and pr["canOpenPages"] is True and pr["link"]["state"] == "connected")
ok("presence never shows a key", "token" not in json.dumps(pr) and "hash" not in json.dumps(pr))
later = E.iso(E.ms(E.now_iso()) + 12 * 60_000)
pr = svc.presence(later)
check("presence 12 min later: offline, last seen 12 min ago", (pr["online"], pr["presence"], pr["lastSeenAgo"], pr["canOpenPages"], pr["link"]["state"]), (False, "offline: last seen 12 min ago", "12 min ago", False, "offline"))
check("presence over the capability", plugin_services.get("axf.phone@1").presence()["paired"], True)
ok("an app at the current version is not outdated", DEV["appVersion"] == "1.0.0" and svc.presence()["appOutdated"] is False and svc.health_probe()["status"] == "ok")
S.save_device({**S.device(DEV["deviceId"]), "appVersion": "0.2.0"})
hp = svc.health_probe()
ok("an old app turns the systems check amber with where to get the new one", svc.presence()["appOutdated"] is True and hp["status"] == "warn" and "the console's Apps page" in hp["details"][0])
import tempfile  # noqa: E402
_cat = Path(tempfile.mkdtemp(prefix="axf-app-catalog-"))
os.environ["AXF_APP_CATALOG"] = str(_cat)  # app-catalog@1: where main's CI build of the app is filed for the console's Apps page


def publish(version: str) -> None:
    (_cat / "catalog.json").write_text(json.dumps({"$axf": "app-catalog@1", "apps": [{"project": "phone-connect", "name": "Phone Connect", "latest": {"version": version, "build": 7, "builtAt": E.now_iso()}}]}), "utf-8")


check("version compare is by number, and an unknown version counts as old", [svc.app_outdated({"appVersion": v}) for v in (svc.APP_VERSION, "0.10.0", "0.3.9", "", "dev")], [False, False, True, True, True])
check("the console's app version is the one the app is built with",
      (svc.APP_VERSION in (HERE.parents[2] / "phone-connect/app/build.gradle.kts").read_text("utf-8").split("versionName")[1].split("\n")[0],
       f'APP_VERSION = "{svc.APP_VERSION}"' in (HERE.parents[2] / "phone-connect/app/src/main/kotlin/ai/amberx/axf/phoneconnect/link/PhoneLink.kt").read_text("utf-8")), (True, True))
rel = svc.app_release()
check("nothing published yet: the release is this console's version, not ready to download", (rel["version"], rel["published"], rel["ready"]), (svc.APP_VERSION, "", False))
S.save_device({**S.device(DEV["deviceId"]), "appVersion": "0.3.0"})
hp = svc.health_probe()
ok("an older phone before the download is there: warned, told it is coming, no install link sent",
   hp["status"] == "warn" and "not on the console's Apps page yet" in hp["details"][0] and svc.offer_update(S.device(DEV["deviceId"])) is None)
dv = next(d for d in cl.get(f"{P}/devices").json()["devices"] if d["deviceId"] == DEV["deviceId"])
check("the phone's row says its version, the current one and that it is behind", (dv["appVersion"], dv["appLatest"], dv["appOutdated"]), ("0.3.0", svc.APP_VERSION, True))
publish(svc.APP_VERSION)
r = svc.offer_update(S.device(DEV["deviceId"]))
sent = S.command(r["id"]) if r else {}
ok("published: the phone gets the install link as a notification that opens the console's Apps page",
   bool(r) and r["ok"] and sent["command"] == "notify" and sent["arguments"]["url"] == svc.app_url() == "https://console.amberxai.com/?axf-open=view:axhub-apps" and svc.APP_VERSION in sent["arguments"]["title"] and svc.app_release()["ready"] is True)
ok("the link is sent once per version", svc.offer_update(S.device(DEV["deviceId"])) is None)
for _c in S.commands(DEV["deviceId"], limit=1000, open_only=True):  # the notification and its pop-up: off the queue, the tests below take the next call
    svc._finish(_c, E.wire_error("timeout", "test: taken off the queue"), E.now_iso())  # noqa: SLF001
ok("the systems check now says where to get it", "the console's Apps page → Phone Connect → Download" in svc.health_probe()["details"][0])
check("status carries the release", cl.get(f"{P}/status").json()["app"]["version"], svc.APP_VERSION)
S.save_device({**S.device(DEV["deviceId"]), "appVersion": svc.APP_VERSION})
ok("a phone on the current version: no warning, nothing sent", svc.presence()["appOutdated"] is False and svc.offer_update(S.device(DEV["deviceId"])) is None)
publish("9.9.0")
check("a newer build in the catalog is the one to be on", (svc.app_release()["version"], svc.app_outdated(S.device(DEV["deviceId"]))), ("9.9.0", True))
os.environ["AXF_APP_CATALOG"] = "off"
S.save_device({**S.device(DEV["deviceId"]), "appVersion": "1.0.0"})

# ---- open a page and bring it to the front (MCP phone_open_url)
import threading  # noqa: E402
import time as _time  # noqa: E402


def phone_answers(payload: dict, tries: int = 40) -> threading.Thread:
    """A phone on the link: takes the next call, acks it and answers with `payload`."""
    def run() -> None:
        for _ in range(tries):
            w = cl.get(f"{P}/device/next", headers=DEVH4)
            if w.status_code == 200:
                cid = w.json()["id"]
                got.append(w.json())
                cl.post(f"{P}/device/ack", json={"protocol": "axpp@1", "correlationId": cid, "status": "shown"}, headers=DEVH4)
                cl.post(f"{P}/device/answer", json={"protocol": "axpp@1", "kind": "result", "correlationId": cid, "payload": payload}, headers=DEVH4)
                return
            _time.sleep(0.05)
    t = threading.Thread(target=run, daemon=True)
    t.start()
    return t


got: list = []
t = phone_answers({"opened": True, "how": "direct", "browser": "chrome"})
r = cl.post(f"{P}/open-url", json={"url": "https://axhub.amberxai.com/auth/admin/approvals"}, headers=SESSION).json()
t.join(5)
ok("open-url: the phone opened it in front", r["ok"] and r["opened"] and r["how"] == "direct" and r["status"] == "done" and "in front" in r["message"])
check("open-url: Chrome by default, straight to the browser; the hub's approvals page opens as the console's Approvals screen", got[-1]["payload"],
      {"tool": "browser.open", "arguments": {"url": "https://console.amberxai.com/?axf-open=view:axhub-approvals", "where": "browser", "browser": "chrome"}})
t = phone_answers({"opened": True, "how": "notification"})
r = cl.post(f"{P}/open-url", json={"url": "https://console.amberxai.com/?x=1", "browser": "default"}, headers=SESSION).json()
t.join(5)
ok("open-url: a blocked background start says a notification is waiting, one tap", r["ok"] and r["how"] == "notification" and "one tap" in r["message"] and got[-1]["payload"]["arguments"]["browser"] == "default")
ok("open-url: an older app's opened: true on a notification is still not 'opened'", r["opened"] is False and r["notified"] is True)
t = phone_answers({"opened": False, "notified": True, "how": "notification", "why": "no-permission"})
r = cl.post(f"{P}/open-url", json={"url": "https://console.amberxai.com/?x=2"}, headers=SESSION).json()
t.join(5)
ok("open-url: only notified says so, and why (no display-over-other-apps permission)",
   r["ok"] and r["opened"] is False and r["notified"] is True and r["why"] == "no-permission" and r["message"].startswith("Not opened") and "display over other apps" in r["message"])
t = phone_answers({"opened": False, "notified": True, "how": "notification", "why": "launch-failed"})
r = cl.post(f"{P}/open-url", json={"url": "https://console.amberxai.com/?x=3"}, headers=SESSION).json()
t.join(5)
cv = cl.get(f"{P}/commands/{r['id']}", headers=SESSION).json()["command"]
ok("the command itself carries the same account (REST / MCP / CLI read it)", cv["opened"]["notified"] is True and cv["opened"]["opened"] is False and cv["opened"]["why"] == "launch-failed")
ok("open-url: a start that never came up is not opened either", r["opened"] is False and r["notified"] is True and r["why"] == "launch-failed" and "nothing came to the front" in r["message"])
for how, said in (("console-app", "console app"), ("console-overlay", "overlay")):
    check(f"opened_how: {how} is opened, in words", (lambda o: (o["opened"], o["notified"], said in o["message"]))(svc.opened_how({"status": "done", "result": {"data": {"opened": True, "how": how}}})), (True, False, True))
check("opened_how: no answer yet is neither opened nor notified", (lambda o: (o["answered"], o["opened"], o["notified"]))(svc.opened_how({"status": "sent"})), (False, False, False))
check("opened_how: a collapse verb opened nothing", (lambda o: (o["opened"], o["notified"]))(svc.opened_how({"status": "done", "result": {"data": {"opened": False, "collapsed": True, "how": "console-overlay"}}})), (False, False))
for bad, code in (("https://github.com/MossesX", "denied"), ("https://evilamberxai.com/", "denied"), ("http://console.amberxai.com/", "denied"),
                  ("intent://scan/#Intent;end", "denied"), ("https://brett:pw@console.amberxai.com/", "denied"), ("", "validation")):
    check(f"open-url refuses {bad or 'an empty url'}", cl.post(f"{P}/open-url", json={"url": bad}, headers=SESSION).json()["error"]["code"], code)
check("open-url: only chrome or default", cl.post(f"{P}/open-url", json={"url": "https://console.amberxai.com/", "browser": "firefox"}, headers=SESSION).json()["error"]["code"], "validation")
r = svc.open_page("https://console.amberxai.com/", "chrome", {"kind": "session", "who": "t", "via": "mcp"}, wait_s=0)
ok("open-url: a phone that has not answered yet is said so, not called opened", r["ok"] and r["opened"] is False and r["status"] == "queued")
cl.get(f"{P}/device/next", headers=DEVH4)
cl.post(f"{P}/device/answer", json={"protocol": "axpp@1", "kind": "error", "correlationId": r["id"], "error": {"code": "consent_required", "message": "Notifications are off for Phone Connect."}}, headers=DEVH4)
cl.post(f"{P}/settings", json={"features": {"open_url": False}}, headers=PERSON)
check("open-url: the Open pages switch off refuses it", cl.post(f"{P}/open-url", json={"url": "https://console.amberxai.com/"}, headers=SESSION).json()["error"]["code"], "denied")
cl.post(f"{P}/settings", json={"features": {"open_url": True}}, headers=PERSON)
try:
    S.save_device({**S.device(DEV["deviceId"]), "lastSeenAt": E.iso(E.ms(E.now_iso()) - 600_000)})
    svc.open_page("https://console.amberxai.com/", wait_s=0)
    check("open-url: an offline phone is an error", "sent", "offline")
except svc.PhoneError as e:
    check("open-url: an offline phone is an error", (e.err["code"], e.err["retryable"]), ("offline", True))
cl.post(f"{P}/device/hello", json={}, headers=DEVH4)

# ---- Follow Amber on the phone (axf.phone@1 follow)
capf = plugin_services.get("axf.phone@1")
r = capf.follow("view:settings/tab:settings.tabs=plugins/subtab:settings.subtabs=phone-connect", by={"kind": "agent", "who": "amber (mcp)", "via": "console"})
c = S.command(r["id"])
ok("follow: the console opens on the phone at that screen", r["shown"] and c["command"] == "open_url" and c["from"]["who"] == "amber (mcp)"
   and c["arguments"]["url"] == "https://console.amberxai.com/?axf-open=view:settings/tab:settings.tabs=plugins/subtab:settings.subtabs=phone-connect")
ok("follow: the address can't smuggle a second parameter", "&" not in S.command(capf.follow("view:x&evil=1#y")["id"])["arguments"]["url"].split("?", 1)[1])
check("follow: on by default", S.settings()["features"]["follow"], True)
cl.post(f"{P}/settings", json={"features": {"follow": False}}, headers=PERSON)
n = len(S.commands(limit=500))
r = capf.follow("view:builds")
ok("follow: its switch off sends nothing", r["ok"] and r["shown"] is False and len(S.commands(limit=500)) == n)
cl.post(f"{P}/settings", json={"features": {"follow": True}}, headers=PERSON)
check("follow: nothing to show", capf.follow("")["shown"], False)

# ---- Phone Connect 2.0: its version, and the sites it opens pages in (the AmberX shell and its apps register theirs)
st = cl.get(f"{P}/status").json()
check("2.0: status says the plugin's own version, the one in its manifest", (st["version"], st["version"].split(".")[0]), (json.loads((HERE / "plugin.json").read_text("utf-8"))["version"], "2"))
check("2.0: with nothing registered the console is the only site", [(x["id"], x["origin"], x["default"]) for x in st["sites"]], [("console", svc.origin(), True)])
r = capf.follow("view:home", site="amberx")
ok("2.0: a site nobody registered answers not available and sends nothing", r["ok"] is False and r["shown"] is False and r["available"] is False and "id" not in r)
check("2.0: the shell registers where it lives", capf.register_site("amberx", "https://amberx.amberxai.com/", title="AmberX", by="shell")["site"],
      {"id": "amberx", "title": "AmberX", "origin": "https://amberx.amberxai.com", "by": "shell", "default": False})
check("2.0: status lists it after the console", [x["id"] for x in cl.get(f"{P}/status").json()["sites"]], ["console", "amberx"])
r = capf.follow("view:home", site="amberx")
ok("2.0: follow opens that screen on the shell", r["shown"] and S.command(r["id"])["arguments"]["url"] == "https://amberx.amberxai.com/?axf-open=view:home")
ok("2.0: no site named = the console, as before", capf.follow("view:builds")["url"].startswith(f"{svc.origin()}/?axf-open="))
for bad, code in ((("console", "https://amberx.amberxai.com"), "validation"), (("Bad Id", "https://amberx.amberxai.com"), "validation"),
                  (("evil", "https://evil.example"), "denied"), (("evil", "https://amberxai.com.evil.example"), "denied"),
                  (("plain", "http://amberx.amberxai.com"), "validation"), (("path", "https://amberx.amberxai.com/x"), "validation"),
                  (("user", "https://a:b@amberx.amberxai.com"), "validation"), (("junk", "not a url"), "validation")):
    try:
        capf.register_site(*bad)
        got = "accepted"
    except svc.PhoneError as e:
        got = e.err["code"]
    check(f"2.0: a site at {bad[1]} as {bad[0]!r} is refused", got, code)
check("2.0: a refused site is not listed", [x["id"] for x in capf.sites()], ["console", "amberx"])
check("2.0: a plugin that goes takes its site with it", (capf.unregister_site("amberx")["removed"], capf.unregister_site("amberx")["removed"], [x["id"] for x in capf.sites()]), (True, False, ["console"]))
ok("2.0: and the phone is no longer sent there", capf.follow("view:home", site="amberx")["shown"] is False)

# ---- approvals pop up on the phone, console closed (the watcher's tick; approvals-relay@1 pending + phone tap)
A1, A2 = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"
feed = {"ok": True, "items": [
    {"id": A1, "kind": "approval", "tool": "github.merge_pr", "title": "Merge PR 870", "summary": "squash into main", "actions": ["approve", "decline"], "rev": 4, "expiresAt": E.iso(E.ms(E.now_iso()) + 1800_000)},
    {"id": A2, "kind": "veto", "tool": "vps.run", "title": "Restart the console", "summary": "docker restart axf-console", "secondsLeft": 61, "shelved": False, "actions": ["deny", "approve-now", "shelve"], "rev": 2}]}
asked: list = []


class FeedRelay(FakeRelay):
    def pending(self, owner=""):
        asked.append(owner)
        return feed


plugin_services.withdraw("approvals-banner")
plugin_services.provide("approvals-relay@1", FeedRelay(), folder="approvals-banner")
relayed.clear()
while cl.get(f"{P}/device/next", headers=DEVH4).status_code == 200:
    pass
t1 = AP.tick()
ok("tick: both new approvals are pushed, read as the phone's owner", t1["ok"] and t1["watching"] and t1["pushed"] == [A1, A2] and asked == ["brett"])
calls = {w["payload"]["arguments"]["approvalId"]: w for w in (cl.get(f"{P}/device/next", headers=DEVH4).json() for _ in range(2))}
w1, w2 = calls[A1], calls[A2]
check("the phone gets approval.show with Approve and Deny", (w1["payload"]["tool"], w1["payload"]["arguments"]),
      ("approval.show", {"actions": ["approve", "deny"], "approvalId": A1, "kind": "approval", "tool": "github.merge_pr", "title": "Merge PR 870", "summary": "squash into main", "rev": 4}))
check("a veto countdown carries its seconds and its actions", {k: w2["payload"]["arguments"][k] for k in ("approvalId", "kind", "secondsLeft", "actions")},
      {"approvalId": A2, "kind": "veto", "secondsLeft": 61, "actions": ["deny", "approve", "shelve"]})
c1 = S.command(w1["id"])
ok("the prompt may be answered until the approval expires; the countdown until it runs", 1700 <= c1["ttl"] <= 1800 and S.command(w2["id"])["ttl"] == 61)
ok("the pushed command never carries a decision", c1["policy"] == "allow" and not any(k in c1["arguments"] for k in ("decision", "decide")) and c1["from"] == {"kind": "service", "who": "approvals", "via": "hub"})
check("tick again: nothing is pushed twice", AP.tick()["pushed"], [])
cl.post(f"{P}/device/ack", json={"protocol": "axpp@1", "correlationId": w1["id"], "status": "shown"}, headers=DEVH4)
r = cl.post(f"{P}/device/answer", json={"protocol": "axpp@1", "kind": "result", "correlationId": w1["id"], "payload": {"decision": "approve"}}, headers=DEVH4)
check("the app can't approve by itself (no tap)", r.json()["error"]["code"], "denied")
r = cl.post(f"{P}/device/answer", json={"protocol": "axpp@1", "kind": "result", "correlationId": w1["id"], "payload": {"decision": "approve"}, "by": {"kind": "person", "tap": TAP}}, headers=DEVH4).json()
ok("Brett's Approve tap on the notification is relayed with the hub's revision", r["relay"]["ok"] and relayed[-1]["approvalId"] == A1 and relayed[-1]["decision"] == "approve" and relayed[-1]["rev"] == 4 and relayed[-1]["auth"] == "device")
from axf_console_plugins.phone_connect import popups as PU  # noqa: E402
_p1 = S.popup(S.approvals()["pushed"][A1]["popupId"])
ok("popup@1: the approval is a pop-up, its tap recorded with the relay's answer", _p1["kind"] == "approval" and _p1["state"] == "answered"
   and _p1["answer"]["button"] == "approve" and _p1["answer"]["how"] == "tap" and _p1["answer"]["relay"]["ok"] and c1["correlationId"] == f"popup:{_p1['id']}")
check("popup@1: the veto pop-up has the prompt's buttons", [b["id"] for b in S.popup(S.approvals()["pushed"][A2]["popupId"])["buttons"]], ["deny", "approve", "shelve"])
r = cl.post(f"{P}/device/answer", json={"protocol": "axpp@1", "kind": "result", "correlationId": w2["id"], "payload": {"decision": "deny"}, "by": {"kind": "person", "tap": TAP}}, headers=DEVH4).json()
ok("Deny on a veto countdown is relayed as a veto deny", r["relay"]["ok"] and relayed[-1]["prompt"] == "veto" and relayed[-1]["decision"] == "deny")
feed["items"] = [{"id": "33333333-3333-4333-8333-333333333333", "kind": "approval", "tool": "vps.run", "summary": "x", "actions": ["approve", "decline"]}]
S.save_device({**S.device(DEV["deviceId"]), "lastSeenAt": E.iso(E.ms(E.now_iso()) - 600_000)})
n = len(asked)
t3 = AP.tick()
ok("phone offline: the hub is not even asked, nothing is marked pushed", t3["watching"] is False and len(asked) == n and "33333333-3333-4333-8333-333333333333" not in S.approvals()["pushed"])
cl.post(f"{P}/device/hello", json={}, headers=DEVH4)
check("back online: the waiting approval is pushed then", AP.tick()["pushed"], ["33333333-3333-4333-8333-333333333333"])
cl.get(f"{P}/device/next", headers=DEVH4).json()
# the approval prompt itself (the queue also holds each approval's overlay pop-up now)
svc._finish(S.command(S.approvals()["pushed"]["33333333-3333-4333-8333-333333333333"]["commandId"]), E.wire_error("timeout", "no answer"), E.now_iso())
cl.post(f"{P}/device/hello", json={}, headers=DEVH4)
check("a prompt that timed out unanswered is shown again while it still waits", AP.tick()["pushed"], ["33333333-3333-4333-8333-333333333333"])
for _ in range(AP.MAX_PUSHES):
    c = S.command(S.approvals()["pushed"]["33333333-3333-4333-8333-333333333333"]["commandId"])
    if c["status"] != "failed":
        svc._finish(c, E.wire_error("timeout", "no answer"), E.now_iso())
    AP.tick()
check("but never more than the cap", S.approvals()["pushed"]["33333333-3333-4333-8333-333333333333"]["pushes"], AP.MAX_PUSHES)
cl.post(f"{P}/settings", json={"features": {"approval": False}}, headers=PERSON)
feed["items"] = [{"id": "44444444-4444-4444-8444-444444444444", "kind": "approval", "tool": "x", "actions": ["approve", "decline"]}]
ok("Approval prompts switched off: nothing is read or pushed", AP.tick()["watching"] is False and "44444444-4444-4444-8444-444444444444" not in S.approvals()["pushed"])
cl.post(f"{P}/settings", json={"features": {"approval": True}}, headers=PERSON)
feed.clear()
feed.update({"ok": False, "code": "no_credential", "message": "The console has no axHub owner sign-in."})
t5 = AP.tick()
ok("no hub sign-in: the watcher says why, status carries it", t5["ok"] is False and t5["code"] == "no_credential" and cl.get(f"{P}/status").json()["approvals"]["code"] == "no_credential")
plugin_services.withdraw("approvals-banner")
check("no relay plugin: unavailable, said plainly", AP.tick()["code"], "unavailable")
ok("the watcher stays off in the self-test", AP.start() is False)
check("feed items map to prompt actions", (AP.arguments({"id": A1, "kind": "veto", "actions": []})["actions"], AP.arguments({"id": A1, "kind": "approval", "actions": ["decline"]})["actions"]), (["deny"], ["deny"]))

# ---- popup@1: any feature raises a pop-up with its own text and buttons and gets Brett's tap back
while cl.get(f"{P}/device/next", headers=DEVH4).status_code == 200:
    pass
SPEC = {"title": "Step over its time cap", "message": "s3 ran 40 min of its 30.", "details": "build pv1 · step s3",
        "buttons": [{"id": "kill", "label": "Kill it", "style": "danger"}, {"id": "keep-going", "label": "Keep going", "style": "primary"}],
        "default": "keep-going", "timeoutSeconds": 300, "source": "time-cap"}
r = cl.post(f"{P}/popups", json=SPEC, headers=SESSION).json()
pop = r["popup"]
ok("a session raises a custom pop-up", r["ok"] and pop["state"] == "open" and pop["kind"] == "custom" and pop["from"]["who"] == "axf-build-test" and pop["delivery"]["ok"])
w = cl.get(f"{P}/device/next", headers=DEVH4).json()
check("it reaches the phone through the overlay path, its page in the overlay (no notification first)",
      (w["payload"]["tool"], w["payload"]["arguments"]["url"], w["payload"]["arguments"]["where"], pop["delivery"]["how"]),
      ("browser.open", pop["page"], "overlay", "overlay"))
check("and nothing else is queued for it", cl.get(f"{P}/device/next", headers=DEVH4).status_code, 204)
ok("the page is the console's own phone.popup action", pop["page"].endswith(f"/?axf-open=phone.popup:{pop['id']}"))
check("its floating card on the phone is the console's pop-up card view in page mode, named by its id", pop["card"],
      f"{pop['page'].split('/?')[0]}/?axf-embed=phone-connect&axf-embed-page=view:phone-connect-popup-card&axf-popup={pop['id']}")
_rec = dict(PU.get(pop["id"]))
check("shown as the card once the phone says so, as a fallback when it opened another way, unsaid until it answers",
      [PU.view({**_rec, "delivery": {"ok": True, "how": "overlay", "overlay": {"ok": True, "how": h}}}).get("shownAs") for h in (PU.CARD_HOW, "direct", "notification", "")],
      ["card", "fallback", "fallback", None])
check("its buttons are its own", [(b["id"], b["label"], b["style"]) for b in cl.get(f"{P}/popups/{pop['id']}").json()["popup"]["buttons"]], [("kill", "Kill it", "danger"), ("keep-going", "Keep going", "primary")])
r = cl.post(f"{P}/popups/{pop['id']}/answer", json={"button": "kill"}, headers=SESSION)
check("a session can never answer a pop-up", (r.status_code, r.json()["error"]["code"]), (403, "denied"))
r = cl.post(f"{P}/popups/{pop['id']}/answer", json={"button": "nope"}, headers=PERSON)
check("only one of its buttons", r.json()["error"]["code"], "validation")
got_back: list = []
cap = plugin_services.get("axf.popup@1")
pop2 = cap.ask(SPEC, on_answer=got_back.append)
r = cl.post(f"{P}/popups/{pop2['id']}/answer", json={"button": "kill"}, headers=PERSON).json()
ok("Brett's tap is the answer, handed back to whoever asked", r["popup"]["answer"]["button"] == "kill" and r["popup"]["answer"]["how"] == "tap" and got_back and got_back[0]["answer"]["button"] == "kill")
check("wait returns it at once once answered", cap.wait(pop2["id"], 5)["state"], "answered")
check("answered twice = refused", cl.post(f"{P}/popups/{pop2['id']}/answer", json={"button": "kill"}, headers=PERSON).json()["error"]["code"], "expired")
later = E.iso(E.ms(pop["expiresAt"]) + 1000)
t = PU.get(pop["id"], later)
ok("no answer in time = the default, answered by the timeout", t["state"] == "answered" and t["answer"] == {"button": "keep-going", "how": "timeout", "by": {"kind": "timeout"}, "at": later})
nod = cap.ask({**SPEC, "default": "", "timeoutSeconds": 1})
gone: list = []
PU._waiting[nod["id"]] = gone.append  # noqa: SLF001
check("no default: expired after the sweep, the callback still told", (PU.sweep(E.iso(E.ms(nod["expiresAt"]) + 1)) >= 1, PU.get(nod["id"])["state"], gone[0]["state"] if gone else None), (True, "expired", "expired"))
ok("preset step-cap: Kill it / Keep going", [b["label"] for b in cap.ask({"preset": "step-cap", "message": "s2 over"})["buttons"]] == ["Kill it", "Keep going"])
ok("preset loop-stopped", cap.ask({"preset": "loop-stopped", "message": "the build loop stopped"})["title"] == "Loop stopped")
for bad, why in (({**SPEC, "buttons": []}, "no buttons"), ({**SPEC, "default": "maybe"}, "default not a button"), ({**SPEC, "title": ""}, "no title"),
                 ({**SPEC, "buttons": [{"id": "a", "label": "A", "style": "pink"}]}, "unknown style"), ({**SPEC, "kind": "approval"}, "approval from a session")):
    check(f"refused: {why}", cl.post(f"{P}/popups", json=bad, headers=SESSION).json()["error"]["code"], "validation" if why != "approval from a session" else "validation")
r = cl.post(f"{P}/popups", json={**SPEC, "kind": "veto", "approval": {"approvalId": A1}}, headers=SESSION)
check("only the approvals watcher raises approval / veto pop-ups", r.json()["error"]["code"], "denied")
ap = PU.raise_popup(PU.from_feed({"id": A1, "kind": "approval", "actions": ["approve"]}), AP.BY)
# approvals and vetoes pop in the overlay; the tap there is decided by the hub (the page's relay seam), then recorded here
_over = S.command(ap["delivery"]["overlay"]["commandId"])
ok("an approval pop-up also opens in the phone's overlay, next to its prompt", ap["delivery"]["how"] == "approval" and ap["delivery"]["overlay"]["ok"]
   and _over["command"] == "open_url" and (_over["arguments"]["url"], _over["arguments"]["where"]) == (PU.page(ap["id"]), "overlay") and _over["correlationId"] == f"popup:{ap['id']}")
_v = cl.get(f"{P}/popups/{ap['id']}").json()["popup"]
ok("its page gets which approval to decide and its request page in the console's Approvals screen (never the hub's UI), nothing more",
   _v["approval"] == {"approvalId": A1, "hubPage": f"https://console.amberxai.com/?axf-open=hub.review:{A1}"} and _v["page"] == PU.page(ap["id"]))
# every link to one of the hub's pages opens the same page in the console; everything else is left as given
_C, _H = "https://console.amberxai.com", "https://axhub.amberxai.com"
for _u, _want in ((f"{_H}/auth/admin/approvals", f"{_C}/?axf-open=view:axhub-approvals"), (f"{_H}/auth/admin/approvals/", f"{_C}/?axf-open=view:axhub-approvals"),
                  (f"{_H}/auth/admin/approvals/{A1}", f"{_C}/?axf-open=hub.review:{A1}"), (f"{_H}/auth/admin/approvals/{A1}?do=deny", f"{_C}/#/approvals/{A1}?do=deny"),
                  (f"{_H}/auth/admin/approvals/log", f"{_C}/?axf-open=view:axhub-approvals-log"), (f"{_H}/auth/admin/approvals/log?pass=any", f"{_C}/#/approvals/log?pass=any"),
                  (f"{_H}/#/approvals/{A1}", f"{_C}/#/approvals/{A1}"), (f"{_H}/#/account", f"{_C}/#/account"), (f"{_H}/auth/account", f"{_C}/#/account"), (f"{_H}/apps", f"{_C}/?axf-open=view:axhub-apps"), (f"{_H}/apps/", f"{_C}/?axf-open=view:axhub-apps"),
                  (f"{_H}/handoff/20261220-101500-ab12", f"{_C}/#/handoff/20261220-101500-ab12"),
                  # not pages: the feed, a download, another site, a look-alike host, a link with user info, not https
                  (f"{_H}/auth/admin/approvals.json", None), (f"{_H}/auth/admin/approvals/log.json", None), (f"{_H}/apps.json", None), (f"{_H}/apps/download/phone-connect/phone-connect.apk", None), (f"{_H}/#/nowhere", None),
                  (f"{_C}/?axf-open=view:builds", None), (f"https://axhub.amberxai.com.evil.example/auth/admin/approvals", None),
                  (f"https://x@axhub.amberxai.com/auth/admin/approvals", None), ("http://axhub.amberxai.com/auth/admin/approvals", None), ("", None)):
    check(f"console_link: {_u or '(empty)'}", PU.console_link(_u), _want or _u)
check("console_link: not text", PU.console_link(None), None)
_n1 = svc.send("notify", {"kind": "fyi", "title": "Approve the deploy", "url": f"{_H}/auth/admin/approvals/{A1}", "notifyId": "phone-connect.direct"}, AP.BY)
check("a notification's approvalUrl reaches the phone as the console's request page", S.command(_n1["id"])["arguments"]["url"], f"{_C}/?axf-open=hub.review:{A1}")
_g = {"priority": "normal", "actions": [{"label": "Review", "target": f"{_H}/auth/admin/approvals/{A1}", "kind": "approve"}]}
check("an alert pop-up's buttons open the console's Approvals screen", [b.get("target") for b in PU.alert_spec({"title": "t", "url": f"{_H}/auth/admin/approvals"}, _g)["buttons"]],
      [f"{_C}/?axf-open=hub.review:{A1}", f"{_C}/?axf-open=view:axhub-approvals", None])
check("a tap with no answer from the hub decides nothing", cl.post(f"{P}/popups/{ap['id']}/answer", json={"button": "approve"}, headers=PERSON).json()["error"]["code"], "denied")
check("a session never records a decision, whatever it says the hub answered", cl.post(f"{P}/popups/{ap['id']}/answer", json={"button": "approve", "relay": {"ok": True, "state": "approved"}}, headers=SESSION).json()["error"]["code"], "denied")
_n = len(relayed)
r = cl.post(f"{P}/popups/{ap['id']}/answer", json={"button": "approve", "relay": {"ok": False, "code": "no_seam", "message": "can't sign that", "secret": "x"}}, headers=PERSON).json()["popup"]
ok("a tap the hub did not take leaves the pop-up open, with why", r["state"] == "open" and r["answer"] is None and r["lastTry"]["relay"] == {"ok": False, "code": "no_seam", "message": "can't sign that"})
check("a button the pop-up does not have is refused", cl.post(f"{P}/popups/{ap['id']}/answer", json={"button": "shelve", "relay": {"ok": True}}, headers=PERSON).json()["error"]["code"], "validation")
r = cl.post(f"{P}/popups/{ap['id']}/answer", json={"button": "approve", "relay": {"ok": True, "state": "approved", "message": "Approved"}}, headers=PERSON).json()["popup"]
ok("Brett's Approve in the pop-up is recorded with the hub's answer", r["state"] == "answered" and r["answer"]["button"] == "approve" and r["answer"]["by"] == {"kind": "person", "who": "brett", "via": "console"}
   and r["answer"]["relay"] == {"ok": True, "state": "approved", "message": "Approved"})
ok("the server never decides for the pop-up: nothing went to the phone-tap relay", len(relayed) == _n)
vp = PU.raise_popup(PU.from_feed({"id": A2, "kind": "veto", "secondsLeft": 61, "actions": ["deny", "approve-now", "shelve"], "rev": 2}), AP.BY)
r = cl.post(f"{P}/popups/{vp['id']}/answer", json={"button": "deny", "relay": {"ok": True, "state": "denied"}}, headers=PERSON).json()["popup"]
ok("Deny on a veto pop-up before its countdown ends is recorded as denied", vp["approval"]["rev"] == 2 and vp["timeoutSeconds"] == 61 and vp["delivery"]["overlay"]["ok"]
   and r["state"] == "answered" and r["answer"]["button"] == "deny" and r["answer"]["relay"]["state"] == "denied")
_ops = [e.get("op") for e in S.read_log(400)]
ok("a failed try and the decision are both logged", "popup-try" in _ops and "popup-answer" in _ops)
# an approval decided somewhere else (axHub, the console, the countdown) closes its pop-up
A4 = "44444444-4444-4444-8444-444444444444"
_was_relay = plugin_services.get("approvals-relay@1")
plugin_services.withdraw("approvals-banner")
plugin_services.provide("approvals-relay@1", FeedRelay(), folder="approvals-banner")
feed = {"ok": True, "items": [{"id": A4, "kind": "veto", "tool": "vps.run", "title": "Prune images", "secondsLeft": 80, "actions": ["deny"]}]}
cl.post(f"{P}/device/hello", json={}, headers=DEVH4)
check("a new held call is pushed", AP.tick()["pushed"], [A4])
_gp = S.approvals()["pushed"][A4]["popupId"]
feed["items"] = []
AP.tick()
ok("gone from axHub's feed = its pop-up closes, saying it was decided elsewhere", S.popup(_gp)["state"] == "cancelled" and S.popup(_gp)["gone"] is True and S.approvals()["pushed"][A4]["closed"] is True)
while cl.get(f"{P}/device/next", headers=DEVH4).status_code == 200:
    pass
# read by Brett's console browser (no owner sign-in on the console): it pops in the overlay only, never the native prompt
A5 = "55555555-5555-4555-8555-555555555555"
feed = {"ok": True, "via": "browser", "items": [{"id": A5, "kind": "veto", "tool": "vps.run", "title": "Prune volumes", "secondsLeft": 70, "actions": ["deny", "approve-now"]}]}
t = AP.tick()
ok("a browser-read held call is pushed, said so", t["pushed"] == [A5] and t["via"] == "browser")
_bp = S.popup(S.approvals()["pushed"][A5]["popupId"])
ok("its pop-up is in the overlay, with Deny and Approve", _bp["delivery"]["how"] == "overlay" and _bp["delivery"]["ok"] and [b["id"] for b in _bp["buttons"]] == ["deny", "approve"])
_ws = []
while (_r := cl.get(f"{P}/device/next", headers=DEVH4)).status_code == 200:
    _ws.append(_r.json()["payload"])
ok("the phone gets the overlay page, not the approval prompt", [w["tool"] for w in _ws] == ["browser.open"] and "phone.popup" in str(_ws[0]["arguments"]))
ok("it is on the overlay's notifications list, waiting", any(n["id"] == _bp["id"] and n["waiting"] for n in sys.modules["axf_console_plugins.phone_connect.overlay_menu"].notifications()["items"]))
feed = {"ok": True, "items": []}
AP.tick()

# ---- the console's axHub owner sign-in: set by Brett's own tap in settings, kept in the credential store only
import credentials  # noqa: E402
import tempfile  # noqa: E402

_was_store = credentials.STORE
for _k in (svc.HUB_USER_KEY, svc.HUB_PASSWORD_KEY):
    os.environ.pop(_k, None)
credentials.STORE = credentials.CredStore(Path(tempfile.mkdtemp()) / "secrets.env")
SECRET = "pw-not-for-logs-123"


class NoSignIn(FakeRelay):
    code = "no_credential"

    def pending(self, owner=""):
        if not (os.environ.get(svc.HUB_USER_KEY) and os.environ.get(svc.HUB_PASSWORD_KEY)):
            return {"ok": False, "code": "no_credential", "message": "The console has no axHub owner sign-in."}
        if os.environ[svc.HUB_PASSWORD_KEY] != SECRET:
            return {"ok": False, "code": self.code, "message": "axHub refused the console's sign-in."}
        return {"ok": True, "items": []}


plugin_services.withdraw("approvals-banner")
plugin_services.provide("approvals-relay@1", NoSignIn(), folder="approvals-banner")
t = AP.tick()
ok("no owner sign-in: the watcher says so and where to set it", t["ok"] is False and t["code"] == "no_credential" and "Settings → Plugins → Phone Connect" in t["message"])
check("settings say it is not set", cl.get(f"{P}/settings").json()["hubSignIn"], {"set": False, "user": "", "source": "", "canSave": True})
r = cl.post(f"{P}/settings", json={"hubSignIn": {"user": "console-relay", "password": SECRET}}, headers=SESSION)
ok("a session can't set the sign-in", r.status_code == 403 and r.json()["error"]["code"] == "denied" and not credentials.STORE.read() and svc.HUB_USER_KEY not in os.environ)
for bad in ({"user": "", "password": SECRET}, {"user": "two words", "password": SECRET}, {"user": "console-relay", "password": ""}, {"user": "console-relay", "password": "a\nb"}, {"user": "console-relay"}):
    check(f"refused: {sorted(bad.items())[-1][0]} {bad.get('user')!r}", cl.post(f"{P}/settings", json={"hubSignIn": bad}, headers=PERSON).json()["error"]["code"], "validation")
NoSignIn.code = "owner_refused"
r = cl.post(f"{P}/settings", json={"hubSignIn": {"user": "console-relay", "password": "wrong"}}, headers=PERSON)
ok("a sign-in axHub refuses is not saved", r.json()["error"]["code"] == "denied" and "Not saved" in r.json()["error"]["message"] and not credentials.STORE.read() and svc.HUB_PASSWORD_KEY not in os.environ)
r = cl.post(f"{P}/settings", json={"hubSignIn": {"user": " console-relay ", "password": SECRET}}, headers=PERSON)
j = r.json()
ok("Brett's own tap saves it, tried against axHub at once", j["ok"] and j["hubSignIn"]["set"] and j["hubSignIn"]["user"] == "console-relay" and j["hubSignIn"]["source"] == "settings" and j["hubSignIn"]["tried"] is True)
ok("it is in the console's credential store and its environment, where the relay reads it",
   credentials.STORE.read() == {svc.HUB_USER_KEY: "console-relay", svc.HUB_PASSWORD_KEY: SECRET} and os.environ[svc.HUB_PASSWORD_KEY] == SECRET)
ok("the password is never sent back, logged or kept in plugin data", SECRET not in r.text and SECRET not in cl.get(f"{P}/settings").text and SECRET not in cl.get(f"{P}/status").text
   and SECRET not in json.dumps(S.read_log(400)) and SECRET not in json.dumps(S.settings()))
t = AP.tick()
ok("with the sign-in set the watcher reads axHub again", t["ok"] and t["watching"] and cl.get(f"{P}/status").json()["hubSignIn"]["set"] is True)
NoSignIn.code = "unreachable"
r = cl.post(f"{P}/settings", json={"hubSignIn": {"user": "console-relay", "password": "new-one"}}, headers=PERSON).json()
ok("axHub not answering is no refusal: saved, and it says it could not be tried", r["ok"] and r["hubSignIn"]["tried"] is None and "could not be tried" in r["hubSignIn"]["message"])
ok("a session can't remove it", cl.post(f"{P}/settings", json={"hubSignIn": {"clear": True}}, headers=SESSION).json()["error"]["code"] == "denied" and credentials.STORE.read())
r = cl.post(f"{P}/settings", json={"hubSignIn": {"clear": True}}, headers=PERSON).json()
ok("Brett removes it: gone from the store and the environment", r["hubSignIn"]["set"] is False and not credentials.STORE.read() and svc.HUB_USER_KEY not in os.environ)
os.environ[svc.HUB_USER_KEY], os.environ[svc.HUB_PASSWORD_KEY] = "from-env", SECRET
check("a sign-in from the installer's env file shows as that", cl.get(f"{P}/settings").json()["hubSignIn"], {"set": True, "user": "from-env", "source": "env", "canSave": True})
check("and is not removed from settings", cl.post(f"{P}/settings", json={"hubSignIn": {"clear": True}}, headers=PERSON).json()["error"]["code"], "denied")
ok("the feature switches still save beside it", cl.post(f"{P}/settings", json={"features": {"follow": True}}, headers=SESSION).json()["features"]["follow"] is True)
for _k in (svc.HUB_USER_KEY, svc.HUB_PASSWORD_KEY):
    os.environ.pop(_k, None)
credentials.STORE = _was_store
plugin_services.withdraw("approvals-banner")
if _was_relay is not None:
    plugin_services.provide("approvals-relay@1", _was_relay, folder="approvals-banner")
c = cap.ask(SPEC)
check("the raiser may take its question back", cl.post(f"{P}/popups/{c['id']}/cancel", headers=SESSION).json()["popup"]["state"], "cancelled")
cl.post(f"{P}/settings", json={"features": {"popup": False}}, headers=PERSON)
check("Pop-ups switched off: refused", cl.post(f"{P}/popups", json=SPEC, headers=SESSION).json()["error"]["code"], "denied")
cl.post(f"{P}/settings", json={"features": {"popup": True}}, headers=PERSON)
ops = [x["op"] for x in S.read_log(400)]
ok("every pop-up and answer is logged", all(o in ops for o in ("popup-raise", "popup-answer", "popup-timeout", "popup-cancel")))
ok("GET popups lists them with the presets", len(cl.get(f"{P}/popups").json()["popups"]) >= 5 and "step-cap" in cl.get(f"{P}/popups").json()["presets"])

# ---- every alert pops in the overlay (popup@1 kind alert): title, body, its buttons, under the Notifications panel
while cl.get(f"{P}/device/next", headers=DEVH4).status_code == 200:
    pass


def _alert_popups() -> list:
    return [p for p in S.popups(1000) if p.get("kind") == "alert"]


class Panel:
    """axf.notify@1 as the Notifications panel answers: per type its Phone push channel, priority, quiet hold, buttons."""
    types = {"ci.failed": {"priority": "high", "actions": [{"label": "Rerun CI", "kind": "console", "target": "builds.rerun", "icon": "refresh"}]},
             "phone-connect.direct": {"priority": "normal"}, "chat.reply": {"priority": "low", "off": True},
             "night.note": {"priority": "normal", "held": True}, "muted.type": {"priority": "normal", "off": True}}

    def allowed(self, type_id, channel):
        return True

    def view(self, items, phone=False):
        t = self.types.get(items[0]["meta"]["notifyType"], {"priority": "normal"})
        on = not t.get("off") and not t.get("held")
        return [{**items[0], "notify": {"type": items[0]["meta"]["notifyType"], "priority": t["priority"], "channels": {"banner": True, "amberx": on},
                                       "held": bool(t.get("held")), "actions": t.get("actions", [])}}]


plugin_services.provide("axf.notify@1", Panel(), folder="notify-control")
n0 = len(_alert_popups())
r = plugin_services.get("axf.phone@1").push_alert({"source": "builds", "severity": "error", "title": "CI went red", "body": "android.yml failed on main"}, "ci.failed", f"{svc.origin()}/?axf-open=view:builds")
ap = next(p for p in _alert_popups() if p["title"] == "CI went red")
ok("an alert is a pop-up too: the same title and body", len(_alert_popups()) == n0 + 1 and ap["message"] == "android.yml failed on main" and ap["state"] == "open" and ap["alert"]["notifyId"] == "ci.failed")
check("its buttons: the type's own commands, Open for its link, OK", [(b["id"], b["label"], b.get("target", "")) for b in ap["buttons"]],
      [("rerun-ci", "Rerun CI", "builds.rerun"), ("open", "Open", f"{svc.origin()}/?axf-open=view:builds"), ("ok", "OK", "")])
check("the panel's priority says how long it stays up", (ap["alert"]["priority"], ap["timeoutSeconds"]), ("high", PU.ALERT_STAY["high"]))
w1 = cl.get(f"{P}/device/next", headers=DEVH4).json()
w2 = cl.get(f"{P}/device/next", headers=DEVH4).json()
check("the phone gets the notification, then the pop-up in its overlay", (w1["id"], w1["payload"]["tool"], w2["payload"]["tool"], w2["payload"]["arguments"]),
      (r["id"], "notify.show", "browser.open", {"url": PU.page(ap["id"]), "where": "overlay", "browser": "default"}))
cl.post(f"{P}/device/answer", json={"protocol": "axpp@1", "kind": "result", "correlationId": w2["id"], "payload": {"opened": True, "how": "console-overlay"}}, headers=DEVH4)
check("the pop-up records how the overlay showed it", S.popup(ap["id"])["delivery"]["overlay"], {"ok": True, "commandId": w2["id"], "how": "console-overlay"})
check("a session never answers it", cl.post(f"{P}/popups/{ap['id']}/answer", json={"button": "ok"}, headers=SESSION).json()["error"]["code"], "denied")
check("Brett's tap on one of its buttons is the answer", cl.post(f"{P}/popups/{ap['id']}/answer", json={"button": "rerun-ci"}, headers=PERSON).json()["popup"]["answer"]["button"], "rerun-ci")
check("no route or tool raises an alert pop-up", cl.post(f"{P}/popups", json={"kind": "alert", "title": "x", "buttons": [{"id": "ok", "label": "OK"}], "alert": {}}, headers=SESSION).json()["error"]["code"], "denied")
r = cl.post(f"{P}/notify", json={"title": "Build landed"}, headers=SESSION).json()
dp = next(p for p in _alert_popups() if p["title"] == "Build landed")
check("a direct notification pops too, with OK only, normal priority", ([b["id"] for b in dp["buttons"]], dp["buttons"][0]["style"], dp["timeoutSeconds"]), (["ok"], "primary", PU.ALERT_STAY["normal"]))
n1 = len(_alert_popups())
for nid, why in (("muted.type", "Phone push is off"), ("chat.reply", "low priority"), ("night.note", "quiet hours"), ("phone-connect.offline", "phone's own link")):
    svc.send("notify", {"kind": "fyi", "title": f"no pop {nid}", "notifyId": nid}, ALERTS)
    last = [x for x in S.read_log(50) if x["op"] == "popup-skip"][-1]
    ok(f"no pop-up: {why}", len(_alert_popups()) == n1 and last["notifyId"] == nid and why in last["why"])
cl.post(f"{P}/settings", json={"features": {"popup": False}}, headers=PERSON)
ok("Pop-ups switched off: the notification still goes, nothing pops", svc.send("notify", {"kind": "fyi", "title": "quiet", "notifyId": "ci.failed"}, ALERTS)["ok"] and len(_alert_popups()) == n1)
cl.post(f"{P}/settings", json={"features": {"popup": True}}, headers=PERSON)
while cl.get(f"{P}/device/next", headers=DEVH4).status_code == 200:
    pass
cp = cl.post(f"{P}/popups", json=SPEC, headers=SESSION).json()["popup"]
kinds = []
while (w := cl.get(f"{P}/device/next", headers=DEVH4)).status_code == 200:
    kinds.append((w.json()["payload"]["tool"], w.json()["payload"]["arguments"].get("url")))
check("a custom pop-up opens in the overlay only, and makes no second pop-up", (kinds, len(_alert_popups())),
      ([("browser.open", cp["page"])], n1))


# ---- console presence: while a console window is active nothing pops anywhere; the alert goes to the bell only
def _drain() -> list:
    out = []
    while (w := cl.get(f"{P}/device/next", headers=DEVH4)).status_code == 200:
        out.append(w.json()["payload"]["tool"])
    return out


_drain()
S.forget_console()
ok("no console window heard from: the console is not active", not S.console_active() and cl.get(f"{P}/status").json()["consoleActive"] is False)
r = cl.post(f"{P}/settings", json={"consolePresence": {"client": "win-a", "active": True}}, headers=PERSON).json()
ok("a window's heartbeat makes the console active, and is no setting", r["ok"] and "consolePresence" not in r and S.console_active()
   and cl.get(f"{P}/status").json()["consoleActive"] is True and "consolePresence" not in json.dumps(S.settings()))
ok("a window not heard from for its time is not active any more", not S.console_active(_time.monotonic() + S.CONSOLE_TTL_S + 1))
n2, nr = len(_alert_popups()), len(raised)
plugin_services.get("axf.phone@1").push_alert({"source": "builds", "severity": "error", "title": "Red while at the console"}, "ci.failed", "")
check("console active: an alert hub alert makes no pop-up and no second bell alert (it is in the bell already)",
      (len(_alert_popups()), len(raised), [t for t in _drain() if t == "browser.open"]), (n2, nr, []))
ok("its skip says why", "console is open" in [x for x in S.read_log(50) if x["op"] == "popup-skip"][-1]["why"])
# the alert that started it (Dec 20 2026): a Claude token refresh popped while Brett was in the console
plugin_services.get("axf.phone@1").push_alert({"source": "claude-login", "key": "claude-login:refresh:ok:acct-1", "severity": "info",
                                               "title": "Claude token refreshed and saved"}, "claude-login.refresh", "")
plugin_services.get("axf.phone@1").push_alert({"source": "claude-login", "key": "claude-login:refresh:ok:acct-1", "severity": "info",
                                               "title": "Claude token refreshed and saved"}, "claude-login.refresh", "", overlay_only=True)
check("console active: a token-refresh alert pops nowhere and stays in the bell only (no second alert)",
      (len(_alert_popups()), len(raised), [t for t in _drain() if t == "browser.open"]), (n2, nr, []))
cl.post(f"{P}/notify", json={"title": "Direct while at the console"}, headers=SESSION)
check("a direct notification goes into the bell, no pop-up", (len(_alert_popups()), raised[-1]["title"], raised[-1]["key"].startswith("phone-connect:notify:"), "browser.open" in _drain()),
      (n2, "Direct while at the console", True, False))
cq = cl.post(f"{P}/popups", json=SPEC, headers=SESSION).json()["popup"]
check("a custom pop-up is a bell alert that opens its page, nothing goes to the phone",
      (cq["state"], cq["delivery"]["how"], raised[-1]["key"], raised[-1]["link"], _drain()), ("open", "bell", f"phone-connect:popup:{cq['id']}", cq["page"], []))
aq = PU.raise_popup(PU.from_feed({"id": "a-at-console", "kind": "approval", "actions": ["approve"]}), AP.BY)
check("an approval pops neither on the phone nor in the overlay (the console's approvals banner has it)", (aq["delivery"]["how"], aq["delivery"]["ok"], _drain()), ("bell", True, []))
nr2 = len(raised)
svc.send("notify", {"kind": "fyi", "title": "Only overlay at the console", "notifyId": "ci.failed"}, SESSION, overlay_only=True)
check("an overlay-only notification goes to the bell only", (len(_alert_popups()), len(raised), _drain()), (n2, nr2 + 1, []))
cl.post(f"{P}/settings", json={"consolePresence": {"client": "win-a", "active": False}}, headers=PERSON)
ok("the window's last word (hidden, blurred, closed): not active", not S.console_active())
plugin_services.get("axf.phone@1").push_alert({"source": "builds", "severity": "error", "title": "Red away from the console"}, "ci.failed", "")
check("console not active: the alert pops in the phone's overlay again", (len(_alert_popups()), "browser.open" in _drain()), (n2 + 1, True))
# the overlay can't be queued (Open pages off): the old path, a notification that opens the same page, is the fallback
cl.post(f"{P}/settings", json={"features": {"open_url": False}}, headers=PERSON)
fb = cl.post(f"{P}/popups", json=SPEC, headers=SESSION).json()["popup"]
kinds = []
while (w := cl.get(f"{P}/device/next", headers=DEVH4)).status_code == 200:
    kinds.append((w.json()["payload"]["tool"], w.json()["payload"]["arguments"].get("url")))
ok("overlay unreachable: the notification that opens it, and why the overlay was skipped",
   kinds == [("notify.show", fb["page"])] and fb["delivery"]["how"] == "notification" and fb["delivery"]["overlay"]["ok"] is False)
cl.post(f"{P}/settings", json={"features": {"open_url": True}}, headers=PERSON)
# console alerts and ntfy alike: a type with Phone push off but the console pop-up or web push / ntfy on pops in the
# overlay only, and with every one of those off it is refused as before
Panel.types["ntfy.only"] = {"priority": "normal", "off": True, "also": "webpush"}
Panel.types["console.popup"] = {"priority": "normal", "off": True, "also": "popup"}
_view, _allowed = Panel.view, Panel.allowed
Panel.allowed = lambda self, tid, ch: not self.types.get(tid, {}).get("off") or self.types.get(tid, {}).get("also") == ch
Panel.view = lambda self, items, phone=False: [{**v, "notify": {**v["notify"], "channels": {**v["notify"]["channels"], **({self.types[v["meta"]["notifyType"]]["also"]: True} if self.types.get(v["meta"]["notifyType"], {}).get("also") else {})}}}
                                               for v in _view(self, items, phone)]
for nid in ("ntfy.only", "console.popup"):
    r = svc.send("notify", {"kind": "fyi", "title": f"via {nid}", "notifyId": nid}, {"kind": "session", "who": "t", "via": "mcp"})
    got = []
    while (w := cl.get(f"{P}/device/next", headers=DEVH4)).status_code == 200:
        got.append(w.json()["payload"]["tool"])
    op = next(p for p in _alert_popups() if p["title"] == f"via {nid}")
    ok(f"{nid}: Phone push off, still pops in the overlay without a system notification",
       r["ok"] and r.get("overlayOnly") and r["command"]["command"] == "open_url" and got == ["browser.open"] and op["delivery"]["ok"])
check("every overlay channel off: refused as before", cl.post(f"{P}/notify", json={"title": "x", "notifyId": "muted.type"}, headers=SESSION).json()["error"]["code"], "denied")
Panel.view, Panel.allowed = _view, _allowed
del Panel.types["ntfy.only"], Panel.types["console.popup"]
old = E.iso(E.ms(E.now_iso()) + (PU.ALERT_KEEP_S + 7200) * 1000)
PU.sweep(old)  # the open ones close by themselves …
PU.sweep(E.iso(E.ms(old) + (PU.ALERT_KEEP_S + 60) * 1000))  # … and a day after that they are gone
ok("finished alert pop-ups are dropped after a day, the others kept", not _alert_popups() and S.popup(cp["id"]) is not None)
plugin_services.withdraw("notify-control")

# ---- acceptance: what the phone's one overlay has to do, end to end -----------------------------------------------------
# 1. a test alert of every notification type shows in the overlay within seconds while the phone is online
# 2. alerts raised while it is offline are queued, and show (and count on the badge) when it reconnects
# 3. approvals and vetoes are approved / denied from the overlay (the hub decides, never the console or a session)
# 4. there is one overlay: one address every pop-up opens at, one capability, one Notifications row
# 5. the phone's badge count and drop-down are the console's, and a change on either side shows on the other
OMN = f"{P}/overlay-menu/notifications"  # the console's list
DN = f"{P}/device/overlay-menu/notifications"  # the same list, as the phone's menu reads it (device token)
WITHIN_S = 5.0  # "within seconds": the whole trip per alert, raised → queued for the overlay → on the phone's list
NOTIFY_FILES = sorted(f for f in HERE.parent.glob("*/notify.json") if not f.parent.name.startswith("_"))
EVERY_TYPE = [{**t, "plugin": f.parent.name} for f in NOTIFY_FILES for t in json.loads(f.read_text())["types"]]
# a type limited to the open console's own channels (a sound, a browser pop-up) never leaves the browser
PHONE_TYPES = [t for t in EVERY_TYPE if t.get("only") is None or PU.PHONE_CHANNEL in t["only"]]

# the only types that stay a plain notification: they are about the phone's own link and pop-ups (a pop-up about a pop-up)
STAY_NOTIFICATIONS = ["phone-connect.command-failed", "phone-connect.offline", "phone-connect.popup"]


class EveryType(Panel):
    """The Notifications panel with Phone push on for every type, at the type's own priority (a test alert of each)."""

    def view(self, items, phone=False):
        tid = items[0]["meta"]["notifyType"]
        t = next((x for x in EVERY_TYPE if x["id"] == tid), {})
        return [{**items[0], "notify": {"type": tid, "priority": "high" if t.get("priority") == "high" else "normal",
                                       "channels": {"banner": True, PU.PHONE_CHANNEL: True}, "held": False, "actions": []}}]


def _drain() -> list:
    """Everything waiting for the phone, as it collects it."""
    got = []
    while (w := cl.get(f"{P}/device/next", headers=DEVH4)).status_code == 200:
        got.append(w.json())
    return got


def _same_list(a: dict, b: dict) -> bool:
    """Two reads of the notifications list say the same: the badge counts, the order, every row as drawn."""
    def strip(v: dict) -> dict:
        rows = [{k: x for k, x in n.items() if k != "secondsLeft"} for n in v["items"]]  # a veto's countdown ticks between two reads
        return {**{k: v[k] for k in ("$axf", "id", "label", "icon", "position", "count", "unseen", "waiting", "timeZone")}, "items": rows}
    return strip(a) == strip(b)


def _test_alert(t: dict) -> dict:
    """One type's test alert, as the Notifications panel's Test button raises it through the alert hub's phone channel."""
    return cap.push_alert({"source": "notify-test", "severity": "warning", "title": f"Test: {t['label']}"[:200],
                           "body": "Sent from the Notifications panel. It clears by itself."}, t["id"], f"{svc.origin()}/?axf-open=view:notify-control")


plugin_services.provide("axf.notify@1", EveryType(), folder="notify-control")
cap = plugin_services.get("axf.phone@1")
cl.post(f"{P}/device/hello", json={}, headers=DEVH4)
_drain()
ok("the registry is read: every plugin's notify.json, with types that reach the phone", len(NOTIFY_FILES) >= 2 and len(PHONE_TYPES) >= 20
   and any(t["id"] == "phone-connect.direct" for t in PHONE_TYPES) and len({t["id"] for t in EVERY_TYPE}) == len(EVERY_TYPE))
start = cl.get(DN, headers=DEVH4).json()
ok("the phone reads its list with its device token only", start["ok"] and start["position"] == "top" and cl.get(DN, headers=SESSION).status_code >= 400)

# 1. every type, the phone online
wrong: list = []
popped: list = []
stayed: list = []
slowest = 0.0
for t in PHONE_TYPES:
    t0 = _time.monotonic()
    before = {p["id"] for p in _alert_popups()}
    r = _test_alert(t)
    calls = _drain()
    row = cl.get(DN, headers=DEVH4).json()
    slowest = max(slowest, _time.monotonic() - t0)
    new = [p for p in _alert_popups() if p["id"] not in before]
    if not r.get("ok") or r.get("held") or not calls or (calls[0]["id"], calls[0]["payload"]["tool"], calls[0]["payload"]["arguments"]["notifyId"]) != (r["id"], "notify.show", t["id"]):
        wrong.append(f"{t['id']}: the notification did not go out at once")
        continue
    if not new:
        stayed.append(t["id"])
        if len(calls) != 1:
            wrong.append(f"{t['id']}: stays a notification, but {len(calls)} calls went to the phone")
        continue
    popped.append(t["id"])
    p = new[0]
    opens = [c for c in calls if c["payload"]["tool"] == "browser.open"]
    note = next((n for n in row["items"] if n["id"] == p["id"]), None)
    if len(new) != 1 or len(calls) != 2 or len(opens) != 1:
        wrong.append(f"{t['id']}: {len(new)} pop-ups, {len(calls)} calls, {len(opens)} overlay opens (one of each, and its notification)")
    elif opens[0]["payload"]["arguments"] != {"url": PU.page(p["id"]), "where": "overlay", "browser": "default"}:
        wrong.append(f"{t['id']}: the pop-up did not open in the overlay: {opens[0]['payload']['arguments']}")
    elif (p["state"], p["kind"], p["title"], p["alert"]["notifyId"], p["delivery"].get("how"), p["delivery"].get("held")) != ("open", "alert", f"Test: {t['label']}"[:200], t["id"], "overlay", None):
        wrong.append(f"{t['id']}: the pop-up is not this alert's: {p['state']} {p['title']!r} {p['alert']} {p['delivery']}")
    elif not note or note["seen"] or not note["open"] or note["title"] != p["title"] or [b["id"] for b in note["buttons"]] != ["open", "ok"] or row["items"][0]["id"] != p["id"]:
        wrong.append(f"{t['id']}: not at the top of the phone's Notifications list, unseen, with Open and OK")
check("a test alert of every type shows in the overlay while the phone is online", wrong, [])
check("every type that reaches the phone pops, except the ones about the phone's own link and pop-ups", (sorted(stayed), len(popped)), (STAY_NOTIFICATIONS, len(PHONE_TYPES) - len(STAY_NOTIFICATIONS)))
ok(f"…within seconds (slowest {slowest:.2f} s)", slowest < WITHIN_S)
online = cl.get(DN, headers=DEVH4).json()
check("the badge counts every one of them", (online["count"] - start["count"], online["unseen"] - start["unseen"], online["waiting"] - start["waiting"]), (len(popped), len(popped), 0))

# 5. the phone's badge and drop-down are the console's
console = cl.get(OMN).json()
ok("the phone's list is the console's list: the same counts, order, rows and buttons", _same_list(online, console) and len(console["items"]) == min(console["count"], 50))
row = cl.get(f"{P}/overlay-menu").json()["notifications"]
check("the badge on the menu's Notifications row is that count", row, {"id": "notifications", "label": "Notifications", "icon": "bell", "position": "top",
                                                                    "count": console["count"], "unseen": console["unseen"], "waiting": console["waiting"]})
two = [n["id"] for n in online["items"][:2]]
r = cl.post(f"{DN}/seen", json={"ids": two}, headers=DEVH4).json()
console = cl.get(OMN).json()
ok("seen on the phone: the console's badge goes down with it", r["marked"] == 2 and console["unseen"] == online["unseen"] - 2 and all(n["seen"] for n in console["items"] if n["id"] in two))
r = cl.post(f"{OMN}/{two[0]}/dismiss", headers=PERSON).json()
phone = cl.get(DN, headers=DEVH4).json()
ok("dismissed in the console: gone from the phone's drop-down", r["dismissed"] == two[0] and phone["count"] == online["count"] - 1 and two[0] not in [n["id"] for n in phone["items"]]
   and _same_list(phone, cl.get(OMN).json()))
TAP5 = {"kind": "person", "tap": "5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d"}
r = cl.post(f"{DN}/{two[1]}/act", json={"button": "ok", "by": TAP5}, headers=DEVH4).json()
ok("Brett's tap on OK in the phone's drop-down shows as answered in the console", r["ok"] and r["notification"]["state"] == "answered"
   and next(n for n in cl.get(OMN).json()["items"] if n["id"] == two[1])["outcome"] == "OK.")
r = cl.post(f"{OMN}/seen", json={}, headers=PERSON).json()
phone = cl.get(DN, headers=DEVH4).json()
ok("all seen in the console: the phone's badge is 0 too, the list still there", r["unseen"] == 0 and phone["unseen"] == 0 and phone["count"] == online["count"] - 1)
r = cl.post(f"{DN}/clear", headers=DEVH4).json()
ok("clear all on the phone clears the console's list, keeping what still waits for an answer", r["cleared"] >= len(popped) - 1 and r["count"] == r["kept"] == r["waiting"]
   and _same_list(cl.get(DN, headers=DEVH4).json(), cl.get(OMN).json()))
base = cl.get(OMN).json()

# 2. the phone offline: queued, then shown and counted when it reconnects
_drain()
S.save_device({**S.device(DEV["deviceId"]), "lastSeenAt": E.iso(E.ms(E.now_iso()) - 20 * 60_000)})
check("the phone stopped polling", svc.presence()["online"], False)
AWAY_TYPES = [t for t in PHONE_TYPES if t["id"] not in STAY_NOTIFICATIONS][:6]
sent = [_test_alert(t) for t in AWAY_TYPES]
ok("alerts raised while the phone is offline are held for it, not refused", all(r["ok"] and r.get("held") and S.command(r["id"])["status"] == "queued" and S.command(r["id"])["held"] for r in sent))
held_pops = [p for p in _alert_popups() if p["state"] == "open" and p["delivery"].get("held")]
ok("each one's pop-up waits with it, kept as long as its notification", sorted(p["alert"]["notifyId"] for p in held_pops) == sorted(t["id"] for t in AWAY_TYPES)
   and all(p["timeoutSeconds"] >= svc.HOLD_TTL_S and S.command(p["delivery"]["commandId"])["held"] for p in held_pops))
check("nothing of them reached the phone yet", [c["id"] for c in S.commands(DEV["deviceId"], limit=1000, open_only=True) if c.get("held") and c.get("status") != "queued"], [])
ok("an alert that is not from the alert hub is still refused offline", cl.post(f"{P}/notify", json={"title": "x"}, headers=SESSION).json()["error"]["code"] == "offline")
t0 = _time.monotonic()
ok("the phone reconnects", cl.post(f"{P}/device/hello", json={}, headers=DEVH4).json()["ok"] and svc.presence()["online"])
calls = _drain()
back = cl.get(DN, headers=DEVH4).json()
took = _time.monotonic() - t0
check("on reconnect it collects every queued alert", sorted(c["id"] for c in calls if c["payload"]["tool"] == "notify.show"), sorted(r["id"] for r in sent))
check("…and each one's pop-up opens in the overlay", sorted(c["payload"]["arguments"]["url"] for c in calls if c["payload"]["tool"] == "browser.open"), sorted(PU.page(p["id"]) for p in held_pops))
check("nothing else was waiting, and nothing is left queued", (len(calls), [c["id"] for c in S.commands(DEV["deviceId"], limit=1000, open_only=True) if c.get("status") == "queued"]), (2 * len(sent), []))
check("they show on the phone's list and count on its badge", (back["count"] - base["count"], back["unseen"] - base["unseen"], sorted(n["id"] for n in back["items"] if not n["seen"])),
      (len(sent), len(sent), sorted(p["id"] for p in held_pops)))
ok(f"…within seconds of reconnecting ({took:.2f} s), the same on the console", took < WITHIN_S and _same_list(back, cl.get(OMN).json()))
for c in calls:
    cl.post(f"{P}/device/answer", json={"protocol": "axpp@1", "kind": "result", "correlationId": c["id"], "payload": {"shown": True} if c["payload"]["tool"] == "notify.show" else {"opened": True, "how": "direct"}}, headers=DEVH4)
ok("the journal says each was held, then delivered", all([x["outcome"] for x in _journal(r["id"]) if x.get("outcome")] == ["held", "delivered"] for r in sent))
check("each pop-up records that the overlay showed it", sorted({(S.popup(p["id"])["delivery"].get("overlay") or {}).get("how", "") for p in held_pops}), ["direct"])

# 3. approvals and vetoes, approved and denied from the overlay
A5, A6 = "55555555-5555-4555-8555-555555555555", "66666666-6666-4666-8666-666666666666"
_n = len(relayed)
pa = PU.raise_popup(PU.from_feed({"id": A5, "kind": "approval", "tool": "github.merge_pr", "title": "Merge PR 1225", "summary": "squash into main", "actions": ["approve", "decline"], "rev": 1}), AP.BY)
pv = PU.raise_popup(PU.from_feed({"id": A6, "kind": "veto", "tool": "vps.run", "title": "Prune images", "summary": "docker image prune -f", "secondsLeft": 85, "actions": ["deny", "approve-now", "shelve"], "rev": 1}), AP.BY)
calls = _drain()
check("each is on its way to the phone twice: its approval prompt and its pop-up in the overlay", sorted((c["payload"]["tool"], c["payload"]["arguments"].get("approvalId") or c["payload"]["arguments"].get("url")) for c in calls),
      sorted([("approval.show", A5), ("approval.show", A6), ("browser.open", PU.page(pa["id"])), ("browser.open", PU.page(pv["id"]))]))
rows = {n["id"]: n for n in cl.get(DN, headers=DEVH4).json()["items"]}
check("in the drop-down: Approve and Deny on the approval, the veto's countdown with Deny, both decided through the hub",
      ([b["id"] for b in rows[pa["id"]]["buttons"]], [b["id"] for b in rows[pv["id"]]["buttons"]], rows[pa["id"]]["decides"], rows[pv["id"]]["decides"], rows[pa["id"]]["waiting"], 0 < rows[pv["id"]]["secondsLeft"] <= 85),
      (["approve", "deny"], ["deny", "approve", "shelve"], "hub", "hub", True, True))
check("the pop-up's page is told which approval the hub decides", cl.get(f"{P}/popups/{pa['id']}").json()["popup"]["approval"]["approvalId"], A5)
waiting = cl.get(OMN).json()["waiting"]
for who, body in ((SESSION, {"button": "approve", "relay": {"ok": True, "state": "approved"}}), (PERSON, {"button": "approve"})):
    check("no decision without Brett's own tap and the hub's answer", cl.post(f"{P}/popups/{pa['id']}/answer", json=body, headers=who).json()["error"]["code"], "denied")
r = cl.post(f"{DN}/{pa['id']}/act", json={"button": "approve", "by": TAP5}, headers=DEVH4)
ok("the drop-down's own tap route never decides one either", r.status_code == 403 and S.popup(pa["id"])["state"] == "open")
r = cl.post(f"{P}/popups/{pa['id']}/answer", json={"button": "approve", "relay": {"ok": True, "state": "approved", "message": "Approved"}}, headers=PERSON).json()["popup"]
ok("Approve from the overlay: recorded with the hub's answer", r["state"] == "answered" and r["answer"]["button"] == "approve" and r["answer"]["relay"]["state"] == "approved" and r["answer"]["by"]["kind"] == "person")
r = cl.post(f"{P}/popups/{pv['id']}/answer", json={"button": "deny", "relay": {"ok": True, "state": "denied", "message": "Denied"}}, headers=PERSON).json()["popup"]
ok("Deny from the overlay, before the veto's countdown ends", r["state"] == "answered" and r["answer"]["button"] == "deny" and r["answer"]["relay"]["state"] == "denied")
check("a decided one cannot be decided again", cl.post(f"{P}/popups/{pa['id']}/answer", json={"button": "deny", "relay": {"ok": True, "state": "denied"}}, headers=PERSON).json()["ok"], False)
after = cl.get(DN, headers=DEVH4).json()
rows = {n["id"]: n for n in after["items"]}
check("the drop-down shows what became of each, with no buttons left, on the phone and the console alike",
      (rows[pa["id"]]["outcome"], rows[pv["id"]]["outcome"], rows[pa["id"]]["buttons"], rows[pv["id"]]["buttons"], after["waiting"], _same_list(after, cl.get(OMN).json())),
      ("Approve: axHub took it.", "Deny: axHub took it.", [], [], waiting - 2, True))
ok("the console's server decided nothing: no decision went to the relay from here", len(relayed) == _n)

# 4. one overlay
by_kind = {}
for p in S.popups(1000):
    d = p.get("delivery") or {}
    cid = d.get("commandId") if d.get("how") == "overlay" else (d.get("overlay") or {}).get("commandId")
    c = S.command(cid) if cid else None
    if c:
        by_kind.setdefault(p["kind"], set()).add((c["command"], c["arguments"]["where"], c["arguments"]["url"] == PU.page(p["id"]), c["correlationId"] == f"popup:{p['id']}"))
check("every kind of pop-up opens the same way, at the one overlay address", {k: sorted(v) for k, v in sorted(by_kind.items())}, {k: [("open_url", "overlay", True, True)] for k in sorted(PU.KINDS)})
OM = sys.modules["axf_console_plugins.phone_connect.overlay_menu"]
PE = sys.modules["axf_console_plugins.phone_connect.engine"]  # the link tables the server runs on (the overlay menu adds its own to them)
if OM.REG is not None:
    check("one overlay capability on the link, and every overlay.* command is its own", ([c for c in PE.CAPABILITIES if "overlay" in c], sorted({PE.COMMANDS[n]["capability"] for n in PE.COMMANDS if n.startswith("overlay")})),
          ([OM.REG["capability"]], [OM.REG["capability"]]))
tools = sorted({w for c in PE.COMMANDS.values() for w in ([c["wire"]] if isinstance(c["wire"], str) else c["wire"].values())})
ok("nothing the console sends the phone is addressed to a second app or overlay", not [x for x in tools if "console" in x] and PE.COMMANDS["open_url"]["arguments"]["where"]["enum"].count("overlay") == 1 and len(tools) >= len(E.COMMANDS))
ok("an answer in the retired app's words still reads as opened, nothing more", svc.opened_how({"command": "open_url", "status": "done", "result": {"ok": True, "data": {"opened": True, "how": "console-overlay"}}})["opened"] is True)
menu = cl.get(f"{P}/overlay-menu").json()
ok("one menu, one Notifications row, one list behind it", isinstance(menu["notifications"], dict) and menu["notifications"]["id"] == "notifications"
   and not [i for i in menu["items"] if i["id"] == "notifications"] and cl.get(DN, headers=DEVH4).json()["$axf"] == cl.get(OMN).json()["$axf"] == OM.NOTES_TAG)
check("one alert makes one pop-up", len({p["id"] for p in _alert_popups()}), len(_alert_popups()))
plugin_services.withdraw("notify-control")

# ---- Phone Connect 2.0: the phone signs in through axHub (axhub_auth.py); no key, no data kept on the phone

A = sys.modules["axf_console_plugins.phone_connect.axhub_auth"]
os.environ["AXF_WALL_HUB"] = "https://hub.test"
HUB_SESSION = "s3ssion-" + "a" * 40
OTHER_SESSION = "s3ssion-" + "b" * 40
USER_SESSION = "s3ssion-" + "c" * 40
_hub = {"sessions": {HUB_SESSION: {"username": "brett", "role": "admin"}, OTHER_SESSION: {"username": "james", "role": "admin"}, USER_SESSION: {"username": "brett", "role": "user"}},
        "asked": 0, "down": False}


def _fake_hub(hub: str, session: str):
    _hub["asked"] += 1
    if _hub["down"]:
        raise OSError("ConnectError")
    u = _hub["sessions"].get(session)
    if hub != "https://hub.test" or not u:
        return 200, {"signedIn": False, "hub": hub, "loginUrl": f"{hub}/auth/login"}
    return 200, {"signedIn": True, "hub": hub, "user": {**u, "disabled": False}, "admin": u["role"] == "admin", "csrf": "never-used-here"}


A.FETCH = _fake_hub
A.forget()
SDEV = {**DEV, "deviceId": "phone-signin-0123456789", "name": "samsung SM-S948U", "appVersion": svc.APP_VERSION}
SID = SDEV["deviceId"]
SFILE = Path(TMP) / f"plugins/phone-connect/devices/{SID}.json"


def _bearer(session: str, device_id: str = SID) -> dict:
    return {"authorization": f"Bearer {A.bearer(device_id, session)}", "x-axpp": "axpp@1"}


check("how a phone signs in is a setting, either way by default", cl.get(f"{P}/settings").json()["signIn"], "either")
code = cl.post(f"{P}/pair/start", headers=SESSION).json()["pairing"]["code"]
r = cl.post(f"{P}/pair/confirm", json={"code": code, "device": {**SDEV, "signIn": "axhub"}}, headers=SESSION)
check("a session cannot claim for a phone that signs in through axHub either", (r.status_code, r.json()["error"]["code"]), (403, "denied"))
j = cl.post(f"{P}/pair/confirm", json={"code": code, "device": {**SDEV, "signIn": "axhub"}}, headers=PERSON).json()
ok("a phone that signs in through axHub is paired with no key: none is made, none is returned", j["ok"] and j["token"] is None and j["device"]["token"] is None and j["device"]["state"] == "paired")
check("it says how it signs in, and that it keeps nothing", j["device"]["signIn"], {"kind": "axhub", "user": "brett", "since": j["device"]["signIn"]["since"], "keeps": []})
ok("the claim tells the phone where to sign in and what to keep (nothing)", j["signIn"]["$axf"] == "phone-signin@1" and j["signIn"]["signInUrl"] == "https://hub.test/auth/login" and j["signIn"]["keeps"] == [] and j["signIn"]["store"] == "axhub")
check("and every site it is connected to, the console first", [s["id"] for s in j["sites"]][0], "console")
rec = json.loads(SFILE.read_text())
ok("the record holds no key, no hash and no session: only how it signs in", rec["token"] is None and rec["auth"] == {"kind": "axhub", "user": "brett", "since": rec["auth"]["since"]} and "hash" not in SFILE.read_text())

_hub["asked"] = 0
r = cl.post(f"{P}/device/hello", json={"device": {"appVersion": svc.APP_VERSION}}, headers=_bearer(HUB_SESSION))
h = r.json()
ok("the phone greets with its axHub sign-in, no device key", r.status_code == 200 and h["ok"] and h["deviceId"] == SID and h["rotate"] is False)
ok("hello carries the sign-in policy, how this phone signs in, and the sites", h["signIn"]["as"]["kind"] == "axhub" and h["signIn"]["keeps"] == [] and h["sites"][0]["id"] == "console" and "features" in h)
check("the long poll works on the same sign-in", cl.get(f"{P}/device/next", headers=_bearer(HUB_SESSION)).status_code, 204)
check("axHub was asked once: its yes stands for a minute, in memory", _hub["asked"], 1)
cidS = svc.send("notify", {"kind": "fyi", "title": "signed in", "notifyId": "signin-test"}, {"kind": "session", "who": "t", "via": "console"}, SID)["id"]
call = cl.get(f"{P}/device/next", headers=_bearer(HUB_SESSION)).json()
check("a command reaches the signed-in phone", call.get("id"), cidS)
r = cl.post(f"{P}/device/ack", json={"protocol": "axpp@1", "correlationId": cidS}, headers=_bearer(HUB_SESSION))
check("and its ack is taken", r.status_code, 200)
check("status says how the phone in use signs in", (cl.get(f"{P}/status").json()["signIn"]["phone"] or {}).get("kind"), "axhub")
ok("status says where the records are and that the phone keeps none", cl.get(f"{P}/status").json()["storage"]["phoneKeeps"] == [] and "mode" in cl.get(f"{P}/status").json()["storage"])
check("no key to rotate", cl.post(f"{P}/device/rotate", headers=_bearer(HUB_SESSION)).json()["error"]["code"], "invalid")

r = cl.post(f"{P}/device/hello", json={}, headers=_bearer("s3ssion-" + "z" * 40))
e = r.json()["error"]
check("a sign-in axHub does not know is refused, and the phone is told to sign in (not to re-pair)", (r.status_code, e["code"], e["detail"]["reason"], e["detail"]["signInUrl"]), (403, "denied", "signin", "https://hub.test/auth/login"))
check("another admin's sign-in does not speak for Brett's phone", cl.post(f"{P}/device/hello", json={}, headers=_bearer(OTHER_SESSION)).json()["error"]["detail"]["reason"], "signin")
check("the same account without admin does not either", cl.post(f"{P}/device/hello", json={}, headers=_bearer(USER_SESSION)).json()["error"]["code"], "denied")
check("a sign-in for a phone nobody paired", cl.post(f"{P}/device/hello", json={}, headers=_bearer(HUB_SESSION, "phone-ffffffffffffffff")).json()["error"]["code"], "unpaired")
check("a malformed sign-in bearer", cl.post(f"{P}/device/hello", json={}, headers={"authorization": "Bearer axs_nope", "x-axpp": "axpp@1"}).json()["error"]["code"], "denied")
ok("a refused sign-in is not a refused key: the link does not read as 'disconnected, re-pair'", not (S.link().get("rejected") or {}).get("prefix", "").startswith("axs_"))
check("a phone paired with a key cannot switch to a sign-in without pairing again", cl.post(f"{P}/device/hello", json={}, headers=_bearer(HUB_SESSION, DEV["deviceId"])).json()["error"]["code"] in ("denied", "revoked", "unpaired"), True)

# signing out on axHub ends the link, also one that stays open
A.forget()
_hub["down"] = True
r = cl.post(f"{P}/device/hello", json={}, headers=_bearer(HUB_SESSION))
check("axHub unreachable: retry later, nothing ends", (r.status_code, r.json()["error"]["code"], r.json()["error"]["retryable"]), (503, "unavailable", True))
_hub["down"] = False
check("back as soon as axHub answers", cl.post(f"{P}/device/hello", json={}, headers=_bearer(HUB_SESSION)).status_code, 200)
dS = S.device(SID)
svc.next_call(dS)  # raises when the link is ended
ok("an open link keeps going while the sign-in stands", True)
del _hub["sessions"][HUB_SESSION]
A.forget()  # (a minute passes)
try:
    svc.next_call(dS)
    ended = None
except svc.PhoneError as x:
    ended = x.err
ok("signed out on axHub: the open link ends with 'sign in'", ended is not None and ended["code"] == "denied" and ended["detail"]["reason"] == "signin")
check("and the next call is refused", cl.get(f"{P}/device/next", headers=_bearer(HUB_SESSION)).status_code, 403)
_hub["sessions"][HUB_SESSION] = {"username": "brett", "role": "admin"}
A.forget()
check("signed in again: connected again, with no new pairing", cl.post(f"{P}/device/hello", json={}, headers=_bearer(HUB_SESSION)).status_code, 200)

# axHub sign-in only: device keys stop working and no new one is made
kj = pair_again()  # a phone with a device key (the older app)
check("either: a device key still works", cl.post(f"{P}/device/hello", json={}, headers=kj).status_code, 200)
check("a session may make sign-in stricter", cl.post(f"{P}/settings", json={"signIn": "axhub"}, headers=SESSION).json()["signIn"], "axhub")
check("an unknown mode changes nothing", cl.post(f"{P}/settings", json={"signIn": "password"}, headers=SESSION).json()["signIn"], "axhub")
e = cl.post(f"{P}/device/hello", json={}, headers=kj).json()["error"]
check("axHub sign-in only: a device key is refused with 'sign in'", (e["code"], e["detail"]["reason"]), ("denied", "signin"))
code = cl.post(f"{P}/pair/start", headers=SESSION).json()["pairing"]["code"]
e = cl.post(f"{P}/pair/confirm", json={"code": code, "device": DEV}, headers=PERSON).json()["error"]
ok("axHub sign-in only: no device key is handed out, and the code is not spent", e["detail"]["reason"] == "signin" and S.pairing(code)["state"] == "pending")
check("the signed-in phone is untouched", cl.post(f"{P}/device/hello", json={}, headers=_bearer(HUB_SESSION)).status_code, 200)
check("hello tells the phone the mode", cl.post(f"{P}/device/hello", json={}, headers=_bearer(HUB_SESSION)).json()["signIn"]["mode"], "axhub")
cl.post(f"{P}/settings", json={"signIn": "either"}, headers=SESSION)
cl.post(f"{P}/pair/cancel", headers=SESSION)

# revoking works the same, and a revoked phone's sign-in no longer speaks for it
check("the owner revokes a signed-in phone", cl.post(f"{P}/devices/{SID}/revoke", headers=PERSON).json()["device"]["state"], "revoked")
check("its sign-in is then refused", cl.post(f"{P}/device/hello", json={}, headers=_bearer(HUB_SESSION)).json()["error"]["code"], "revoked")

# nothing is stored anywhere but the console's data store (axHub): not on the phone's side of the contract, not in the
# browser, not in a file of its own, and never a sign-in
_data = "\n".join(f.read_text(errors="replace") for f in (Path(TMP) / "plugins/phone-connect").rglob("*") if f.is_file())
ok("no axHub session was written to any record or log line", not [s for s in (HUB_SESSION, OTHER_SESSION, USER_SESSION) if s in _data] and "never-used-here" not in _data)
_auth_src = (HERE / "server/axhub_auth.py").read_text()
_writes = re.compile(r"\bopen\(|write_text|write_bytes|json\.dump|\.write_json|append_jsonl|credentials\.|os\.environ\[[^\]]+\]\s*=|sqlite|shelve|pickle")
check("the sign-in module writes nothing anywhere", _writes.findall(_auth_src), [])
_browser = re.compile(r"\b(localStorage|sessionStorage|indexedDB|document\.cookie|caches\.open)\b")
check("the plugin's pages keep nothing in the browser", {f.name: _browser.findall(f.read_text()) for f in sorted((HERE / "web").glob("*.ts*")) if _browser.search(f.read_text())}, {})
_srv = {f.name: f.read_text() for f in sorted((HERE / "server").glob("*.py")) if not f.name.startswith("test_")}
_own_files = re.compile(r"\bopen\([^)]*[\"'][wa]b?[\"']|\.write_text\(|\.write_bytes\(|json\.dump\(")
check("every record the server keeps goes through the data store, never a file of its own", {n: _own_files.findall(t) for n, t in _srv.items() if _own_files.search(t)}, {})
ok("the phone is told to keep nothing, and to take its settings from hello", A.policy()["keeps"] == [] and A.policy()["settingsFrom"] == "hello" and A.storage()["phoneKeeps"] == [])
A.FETCH = A._http_fetch  # noqa: SLF001
A.forget()
