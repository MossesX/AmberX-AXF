"""Voice control (Phone Connect 2.0): every command the shell and its apps register can be run by voice from the phone.

    python apps/console-web/plugins/phone-connect/test_voice.py

Part 1, the registry and the matcher on their own (server/voice.py): what a command is, what is refused, how a phrase
finds its command, what is asked back and what is never guessed.

Part 2, end to end against a throwaway console: a shell and an app register their site and their commands through
axf.phone@1 (never by naming this plugin), a paired phone posts spoken phrases on its own link (device/voice-in), and
each command runs: a page opens on the phone, a server command runs with what was said, a destructive one waits for
the yes. A phrase nothing registered fits still reaches the console. Switching the plugin's site off takes its
commands with it, and nothing of it is kept anywhere.

Part 3, the console side read from its source (web/voice.ts, menu.ts, index.tsx): it lists what the server says, keeps
nothing in the browser and adds its entries only through the plugin's own contribution points.
"""
from __future__ import annotations

import importlib.util
import json
import os
import re
import sys
import tempfile
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
sys.path[:0] = [str(HERE / "server"), str(ROOT / "apps/console-web/server"), str(ROOT / "framework/python")]

passed = 0
failed: list[str] = []


def check(name: str, got, want) -> None:
    global passed
    if got == want:
        passed += 1
    else:
        failed.append(f"{name}\n    got  {json.dumps(got, default=str)[:700]}\n    want {json.dumps(want, default=str)[:700]}")


def ok(name: str, cond) -> None:
    check(name, bool(cond), True)


# ---- a throwaway console ------------------------------------------------------------------------------------------------

TMP = tempfile.mkdtemp(prefix="phone-connect-voice-test-")
os.environ["AXF_STATE"] = str(Path(TMP) / "state.json")
os.environ["AXF_PLUGINS_DATA_DIR"] = str(Path(TMP) / "plugins")
os.environ["AXF_DATA_STORE_DIR"] = str(Path(TMP) / "data-store")
os.environ.pop("AXF_DATA_URL", None)
os.environ.setdefault("AXF_PHONE_CONNECT_ORIGIN", "https://console.amberxai.com")
os.environ["AXF_PHONE_CONNECT_APPROVALS"] = "off"

from fastapi import FastAPI, Request  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import plugin_services  # noqa: E402
import wall  # noqa: E402

_pkg = types.ModuleType("axf_console_plugins")
_pkg.__path__ = []
sys.modules.setdefault("axf_console_plugins", _pkg)
_spec = importlib.util.spec_from_file_location("axf_console_plugins.phone_connect", HERE / "server/__init__.py",
                                               submodule_search_locations=[str(HERE / "server")])
pc = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = pc
_spec.loader.exec_module(pc)
V = sys.modules["axf_console_plugins.phone_connect.voice"]
S = sys.modules["axf_console_plugins.phone_connect.store"]
svc = sys.modules["axf_console_plugins.phone_connect.service"]

# ---- part 1: the registry and the matcher ----------------------------------------------------------------------------------

ran: list = []


def runner(command_id: str, call: dict):
    ran.append((command_id, call))
    if command_id == "expenses.totals":
        return {"ok": True, "say": "Forty two dollars this week."}
    if command_id == "expenses.sync":
        return {"ok": False, "message": "The bank is not answering."}
    if command_id == "expenses.boom":
        raise RuntimeError("kaboom")
    if command_id == "expenses.add":
        return f"Added {call['text']}."
    return None


EXPENSES = [
    {"id": "expenses.open", "title": "Open Expenses", "open": "view:expenses"},
    {"id": "expenses.add", "title": "Add an expense", "phrases": ["add expense", "new expense"], "takes": "text"},
    {"id": "expenses.totals", "title": "Totals", "phrases": ["what did I spend", "expense totals"], "effect": "read"},
    {"id": "expenses.sync", "title": "Sync the bank"},
    {"id": "expenses.boom", "title": "Rebuild the index"},
    {"id": "expenses.clear", "title": "Clear all expenses", "effect": "destructive"},
    {"id": "expenses.search", "title": "Search expenses", "phrases": ["find expense"], "open": "expenses.search:{text}", "takes": "text"},
]
r = V.register("expenses", EXPENSES, run=runner, title="Expenses", by="expenses")
check("every command of an app registers", (r["ok"], r["commands"], r["refused"]), (True, len(EXPENSES), []))
listed = V.commands("expenses")
check("each is listed with what to say", {c["id"]: c["say"] for c in listed},
      {"expenses.open": "open expenses", "expenses.add": "add expense", "expenses.totals": "what did i spend", "expenses.sync": "sync the bank",
       "expenses.boom": "rebuild the index", "expenses.clear": "clear all expenses", "expenses.search": "find expense"})
ok("a command with no phrase is said by its title, so nothing registered is unreachable by voice", all(c["phrases"] for c in listed))
check("effect defaults: navigate with open, write without", {c["id"]: c["effect"] for c in listed if c["id"] in ("expenses.open", "expenses.sync")}, {"expenses.open": "navigate", "expenses.sync": "write"})
ok("the list never carries the run function", all("run" not in c for c in listed) and "run" not in json.dumps(V.summary()))
check("a destructive command always asks first", [c["confirm"] for c in listed if c["id"] == "expenses.clear"], [True])

bad = V.register("badapp", [
    {"id": "ok.one", "title": "Open the thing", "open": "view:thing"},
    {"id": "approve.it", "title": "Approve the build"}, {"id": "x.deny", "title": "Turn it down", "phrases": ["deny it"], "open": "view:x"},
    {"id": "x.shelve", "title": "Shelve", "open": "view:x"}, {"id": "Bad Id", "title": "x", "open": "view:x"}, {"id": "no.title", "open": "view:x"},
    {"id": "no.runner", "title": "Do a thing"}, {"id": "ok.one", "title": "Again", "open": "view:thing"}, {"id": "x.effect", "title": "Odd", "open": "view:x", "effect": "maybe"},
    {"id": "x.punct", "title": "?!", "open": "view:x"}, "not a command",
])
check("only what can be taken registers", bad["commands"], 1)
why = {x["id"]: x["why"] for x in bad["refused"]}
ok("deciding is never a voice command: approve, deny and shelve are refused by id, title or phrase",
   all("deciding" in why[k] for k in ("approve.it", "x.deny", "x.shelve")))
ok("the rest are refused with the reason named", "id is" in why["Bad Id"] and "title" in why["no.title"] and "nothing runs it" in why["no.runner"]
   and "twice" in why["ok.one"] and "effect" in why["x.effect"] and "said" in why["x.punct"] and len(bad["refused"]) == 10)
for site in ("X", "", "has space", "a"):
    try:
        V.register(site, [])
        got = "taken"
    except V.VoiceError as e:
        got = e.code
    check(f"a site id {site!r} is refused", got, "validation")
check("unregistering takes every command of it", (V.unregister("badapp")["removed"], V.unregister("badapp")["removed"], V.commands("badapp")), (1, 0, []))

m = V.match("Open Expenses")
check("the whole phrase finds its command", (m["kind"], m["command"]["id"]), ("match", "expenses.open"))
check("polite words and punctuation don't matter", V.match("Hey Amber, could you open the Expenses, please?")["command"]["id"], "expenses.open")
m = V.match("add an expense for Dunkin 4.25")
check("a command that takes text gets the words after its phrase", (m["command"]["id"], m["rest"]), ("expenses.add", "for dunkin 4.25"))
check("another phrase of the same command", V.match("new expense coffee milk 3")["rest"], "coffee milk 3")
check("every word of the phrase present is enough", V.match("sync the bank now please")["command"]["id"], "expenses.sync")
check("half the words is not: nothing is guessed", V.match("sync my calendar with the bank account tonight"), None)
check("a phrase nothing registered fits is nobody's", V.match("open the build manager"), None)
check("an empty phrase is nobody's", (V.match(""), V.match("   "), V.match(None)), (None, None, None))

V.register("amberx", [{"id": "shell.home", "title": "Home", "phrases": ["go home"], "open": "view:home"},
                      {"id": "shell.totals", "title": "Totals", "phrases": ["expense totals"], "open": "view:totals"}], title="AmberX", by="shell")
m = V.match("expense totals")
check("two commands that fit equally are asked back, never picked", (m["kind"], [c["key"] for c in m["candidates"]]), ("ambiguous", ["amberx/shell.totals", "expenses/expenses.totals"]))
check("naming the site picks", V.match("in AmberX expense totals")["command"]["key"], "amberx/shell.totals")
check("the site's name after the phrase picks too", V.match("expense totals in expenses")["command"]["key"], "expenses/expenses.totals")
check("the site in front on the phone wins a tie", V.match("expense totals", front="amberx")["command"]["key"], "amberx/shell.totals")
V.register("reports", [{"id": "reports.expenses", "title": "Expenses overview", "open": "view:overview"}])
check("a phrase that starts with a site's name but is another site's command still finds its own", V.match("expenses overview please")["command"]["key"], "reports/reports.expenses")
V.unregister("reports")
check("a word of a phrase alone is not the phrase", V.match("expenses totals please"), None)

opened: list = []


def opener(site: str, address: str) -> dict:
    opened.append((site, address))
    return {"ok": True, "url": f"https://{site}.test/?axf-open={address}"}


a = V.run("open expenses", opener=opener)
check("run: a command with open opens its site there", (a["ok"], a["command"]["id"], opened[-1]), (True, "expenses.open", ("expenses", "view:expenses")))
a = V.run("find expense dunkin", opener=opener)
check("run: {text} in open is what was said after the phrase", opened[-1], ("expenses", "expenses.search:dunkin"))
a = V.run("what did I spend", opener=opener)
check("run: a server command answers the line to say", (a["ok"], a["say"], ran[-1][0]), (True, "Forty two dollars this week.", "expenses.totals"))
a = V.run("new expense packie 5", by="phone:brett", opener=opener, front="expenses")
check("run: the command gets what was said, who said it and where", (a["say"], ran[-1][1]),
      ("Added packie 5.", {"text": "packie 5", "heard": "new expense packie 5", "by": "phone:brett", "site": "expenses", "front": "expenses"}))
a = V.run("sync the bank", opener=opener)
check("run: a command that says no is told plainly", (a["ok"], a["say"], a["code"]), (False, "The bank is not answering.", "failed"))
a = V.run("rebuild the index", opener=opener)
check("run: a command that breaks never breaks the caller", (a["ok"], a["code"], a["say"]), (False, "unexpected", "Rebuild the index failed."))
a = V.run("expense totals", opener=opener)
ok("run: an ambiguous phrase asks which one", a["ok"] is False and a["code"] == "ambiguous" and a["say"] == "Which one: Totals in AmberX or Totals in Expenses?")
check("run: nothing registered fits = None, the caller goes on to the console", V.run("open the build manager", opener=opener), None)

n = len(ran)
a = V.run("clear all expenses", opener=opener, who="phone-a", at=1000.0)
ok("destructive: asked first, nothing runs", a["confirm"] is True and a["code"] == "confirm" and "Say yes" in a["say"] and len(ran) == n)
check("destructive: another phone's yes is not this one's", V.run("yes", opener=opener, who="phone-b", at=1001.0), None)
a = V.run("yes", opener=opener, who="phone-a", at=1002.0)
check("destructive: yes runs it", (a["ok"], a["intent"], a["command"]["id"], ran[-1][0], len(ran)), (True, "yes", "expenses.clear", "expenses.clear", n + 1))
check("destructive: a second yes runs nothing", (V.run("yes", opener=opener, who="phone-a", at=1003.0), len(ran)), (None, n + 1))
V.run("clear all expenses", opener=opener, who="phone-a", at=2000.0)
a = V.run("no", opener=opener, who="phone-a", at=2001.0)
check("destructive: no leaves it alone", (a["intent"], len(ran), V.run("yes", opener=opener, who="phone-a", at=2002.0)), ("no", n + 1, None))
V.run("clear all expenses", opener=opener, who="phone-a", at=3000.0)
check("destructive: a yes after the wait is over runs nothing", (V.run("yes", opener=opener, who="phone-a", at=3000.0 + V.CONFIRM_S + 1), len(ran)), (None, n + 1))
V.run("clear all expenses", opener=opener, who="phone-a", at=4000.0)
V.register("expenses", EXPENSES, run=runner, title="Expenses")
check("destructive: a yes never runs a command from a list that was replaced", (V.run("yes", opener=opener, who="phone-a", at=4001.0), len(ran)), (None, n + 1))

a = V.run("what can I say", opener=opener)
ok("what can I say: lists every registered command", a["intent"] == "help" and len(a["commands"]) == len(EXPENSES) + 2 and a["say"].startswith(f"{len(EXPENSES) + 2} voice commands. Try: "))
a = V.run("what can I say in expenses")
check("what can I say in <site>: that site's", (len(a["commands"]), "in Expenses" in a["say"]), (len(EXPENSES), True))
check("what can I say in a site nobody registered: the console's to answer", V.run("what can I say in the build manager"), None)
s = V.summary()
check("summary: how many, from where", (s["commands"], [(x["id"], x["commands"]) for x in s["sites"]], s["more"]), (len(EXPENSES) + 2, [("amberx", 2), ("expenses", len(EXPENSES))], 0))
V.register("big", [{"id": f"c{i}", "title": f"Thing number {i}", "open": "view:x"} for i in range(V.COMMANDS_MAX + 5)])
s = V.summary()
check("limits: one site holds COMMANDS_MAX, the list on status is capped and says how many more", (len(V.commands("big")), len(s["list"]), s["more"]),
      (V.COMMANDS_MAX, V.LIST_MAX, V.COMMANDS_MAX + len(EXPENSES) + 2 - V.LIST_MAX))
V.reset()
check("reset forgets everything", (V.commands(), V.run("open expenses", opener=opener)), ([], None))

# ---- part 2: end to end, the phone's own link ------------------------------------------------------------------------------

BRETT = wall.Caller("brett", "admin", frozenset({"*"}), "session")
HOST = "console.test"
app = FastAPI()


@app.middleware("http")
async def who(request: Request, call_next):
    request.state.axf_user = BRETT if request.headers.get("x-test-person") == "1" else wall.TOKEN_CALLER
    return await call_next(request)


app.include_router(pc.router, prefix="/api/plugins/phone-connect")
app.include_router(pc.device_router, prefix="/api/plugins/phone-connect/device")
cl = TestClient(app, base_url=f"https://{HOST}")
P = "/api/plugins/phone-connect"
PERSON = {"x-test-person": "1", "origin": f"https://{HOST}"}
DEV = {"deviceId": "phone-0123456789abcdef", "name": "samsung SM-S938B", "app": "phone-connect-droid", "appVersion": "2.0.0",
       "platform": "android", "capabilities": ["open-url@1", "notify@1", "approvals@1", "recorder@1", "voice@1"]}

console_ran: list = []


class CC:
    def run(self, command, grants=None, by="", audience="owner"):
        console_ran.append(command)
        return {"ok": True, "status": "delivered"}


plugin_services.provide("console-commands@1", CC(), folder="console-commands")
svc.pair_start({"kind": "person", "who": "brett"})
j = cl.post(f"{P}/pair/confirm", json={"code": S.pending_pairing()["code"], "device": DEV}, headers=PERSON).json()
ok("a phone pairs", j.get("ok") and j.get("token"))
DEVH = {"authorization": f"Bearer {j['token']}", "x-axpp": "axpp@1"}
h = cl.post(f"{P}/device/hello", json={"device": DEV}, headers=DEVH).json()
check("hello: with nothing registered there is nothing to say yet", (h["voice"]["commands"], h["voice"]["sites"]), (0, []))


def say(text: str) -> dict:
    return cl.post(f"{P}/device/voice-in", json={"text": text}, headers=DEVH).json()


def sent(kind: str) -> list[dict]:
    """What the phone was sent of one kind, oldest first."""
    return [c for c in reversed(svc.commands(DEV["deviceId"], 500)["commands"]) if c.get("command") == kind]


r = say("open the build manager")
ok("nothing registered: a phrase goes to the console as before", r["ok"] and r["handled"] == "console" and console_ran[-1]["path"] == "phone.voice" and console_ran[-1]["input"]["args"] == ["open the build manager"])

# the shell and an app plug in through the capability only (rule: never by naming this plugin)
phone = plugin_services.get("axf.phone@1")
ok("the capability carries voice", all(callable(getattr(phone, k, None)) for k in ("register_commands", "unregister_commands", "voice_commands", "voice_run")))
phone.register_site("amberx", "https://amberx.amberxai.com", title="AmberX", by="shell")
r = phone.register_commands("amberx", [{"id": "shell.home", "title": "Home", "phrases": ["go home", "open home"], "open": "view:home"},
                                       {"id": "shell.settings", "title": "Open settings", "open": "view:settings"}], by="shell")
check("the shell registers its commands", (r["commands"], r["refused"]), (2, []))
check("its title is the one its site registered under", phone.voice_commands("amberx")[0]["siteTitle"], "AmberX")
app_ran: list = []
phone.register_commands("expenses", EXPENSES, run=lambda cid, call: (app_ran.append((cid, call)), runner(cid, call))[1], title="Expenses", by="expenses")
st = cl.get(f"{P}/status").json()["voice"]
check("status lists what can be said, by site", (st["on"], st["commands"], [(x["id"], x["title"], x["commands"]) for x in st["sites"]]),
      (True, len(EXPENSES) + 2, [("amberx", "AmberX", 2), ("expenses", "Expenses", len(EXPENSES))]))
ok("status carries each command with its phrase and never a function", {c["key"] for c in st["list"]} >= {"amberx/shell.home", "expenses/expenses.add"} and all(c["say"] for c in st["list"]))
h = cl.post(f"{P}/device/hello", json={"device": DEV}, headers=DEVH).json()
check("hello tells the phone how much can be said, without the whole list", (h["voice"]["commands"], "list" in h["voice"], len(h["voice"]["examples"]) > 0), (len(EXPENSES) + 2, False, True))

n_console = len(console_ran)
r = say("go home")
opens = sent("open_url")
ok("voice from the phone: a shell command opens that screen on the shell", r["ok"] and r["handled"] == "command" and r["voice"]["command"]["id"] == "shell.home"
   and opens and opens[-1]["arguments"]["url"] == "https://amberx.amberxai.com/?axf-open=view:home")
check("and it did not also go to the console", len(console_ran), n_console)
n_say = len(sent("voice"))
r = say("Hey Amber, what did I spend?")
ok("voice from the phone: an app's server command runs and its answer comes back", r["handled"] == "command" and r["say"] == "Forty two dollars this week." and app_ran[-1][0] == "expenses.totals")
said = sent("voice")
ok("and the answer is said on the phone", len(said) == n_say + 1 and (said[-1]["arguments"]["mode"], said[-1]["arguments"]["text"]) == ("say", "Forty two dollars this week."))
r = say("add expense dunkin 4.25")
check("voice from the phone: what was said after the phrase reaches the command", (r["say"], app_ran[-1][1]["text"], app_ran[-1][1]["by"]), ("Added dunkin 4.25.", "dunkin 4.25", "phone:brett"))
r = say("open expenses")
ok("an app that has not said where it lives answers not available, and nothing is sent", r["ok"] and r["voice"]["ok"] is False and r["voice"]["code"] == "unavailable" and "not available" in r["say"]
   and not any("view:expenses" in c["arguments"].get("url", "") for c in sent("open_url")))
phone.register_site("expenses", "https://expenses.amberxai.com", title="Expenses", by="expenses")
r = say("open expenses")
ok("once it has, the same phrase opens it there", r["voice"]["ok"] and sent("open_url")[-1]["arguments"]["url"] == "https://expenses.amberxai.com/?axf-open=view:expenses")
r = say("find expense coffee milk")
check("free text is carried into the address, encoded", sent("open_url")[-1]["arguments"]["url"], "https://expenses.amberxai.com/?axf-open=expenses.search:coffee%20milk")

n = len(app_ran)
r = say("clear all expenses")
ok("a destructive command asks on the phone first and runs nothing", r["voice"]["confirm"] is True and len(app_ran) == n and "Say yes" in sent("voice")[-1]["arguments"]["text"])
r = say("yes")
ok("yes runs it", r["handled"] == "command" and r["voice"]["intent"] == "yes" and app_ran[-1][0] == "expenses.clear" and len(app_ran) == n + 1)
n_console = len(console_ran)
r = say("yes")
ok("a yes with nothing waiting is the console's", r["handled"] == "console" and len(console_ran) == n_console + 1 and len(app_ran) == n + 1)
r = say("what can I say")
ok("what can I say lists them on the phone", r["handled"] == "command" and r["voice"]["intent"] == "help" and len(r["voice"]["commands"]) == len(EXPENSES) + 2)

r = phone.register_commands("amberx", [{"id": "approvals.approve", "title": "Approve the waiting call", "open": "view:approvals"}], by="shell")
check("no plugin can make approving a voice command", (r["commands"], len(r["refused"])), (0, 1))
n_console = len(console_ran)
r = say("approve the waiting call")
ok("so saying it runs nothing here", r["handled"] == "console" and len(console_ran) == n_console + 1)
phone.register_commands("amberx", [{"id": "shell.home", "title": "Home", "phrases": ["go home"], "open": "view:home"}], by="shell")
try:
    phone.register_commands("Not A Site", [])
    got = "taken"
except svc.PhoneError as e:
    got = e.err["code"]
check("a bad site id is a wire error, like every other refusal", got, "validation")

r = phone.voice_run("go home")
ok("a session can run a phrase through the capability too", r and r["ok"] and r["command"]["id"] == "shell.home")
check("and a phrase nobody registered answers None there", phone.voice_run("open the build manager"), None)
check("the console token can't speak as the phone", cl.post(f"{P}/device/voice-in", json={"text": "go home"}, headers={"x-axf-session": "t", "x-axpp": "axpp@1"}).json()["error"]["code"], "denied")
check("an empty phrase is refused", say("  ")["error"]["code"], "validation")

cl.post(f"{P}/settings", json={"features": {"voice": False}}, headers=PERSON)
n = len(sent("open_url"))
check("Voice switched off refuses the phone", say("go home")["error"]["code"], "denied")
try:
    phone.voice_run("go home")
    got = "ran"
except svc.PhoneError as e:
    got = e.err["code"]
check("and the capability", (got, len(sent("open_url")), cl.get(f"{P}/status").json()["voice"]["on"]), ("denied", n, False))
cl.post(f"{P}/settings", json={"features": {"voice": True}}, headers=PERSON)

# a plugin that goes leaves nothing behind
check("an app switched off takes its commands", (phone.unregister_commands("expenses")["removed"], phone.voice_commands("expenses")), (len(EXPENSES), []))
n_console = len(console_ran)
r = say("what did I spend")
ok("its phrases run nothing afterwards: they are the console's again", r["handled"] == "console" and len(console_ran) == n_console + 1)
phone.unregister_site("amberx")
check("a site that unregisters takes its voice commands with it", (phone.voice_commands(), cl.get(f"{P}/status").json()["voice"]["commands"]), ([], 0))
phone.unregister_site("expenses")

# nothing is stored: the list lives in memory only (rule: no data kept outside axHub's store)
journal = S.read_log(500)
heard = [e for e in journal if e.get("op") == "voice-in"]
ok("the journal keeps which command ran and where it went", any(e.get("command") == "shell.home" and e.get("site") == "amberx" and e.get("handled") == "command" for e in heard) and any(e.get("handled") == "console" for e in heard))
ok("and never what was said", not any("dunkin" in json.dumps(e).lower() or "coffee milk" in json.dumps(e).lower() for e in journal))
before = sorted(str(p.relative_to(TMP)) for p in Path(TMP).rglob("*") if p.is_file())
phone.register_site("amberx", "https://amberx.amberxai.com", title="AmberX", by="shell")
phone.register_commands("amberx", [{"id": "shell.home", "title": "Home", "open": "view:home"}], by="shell")
phone.voice_commands()
after = sorted(str(p.relative_to(TMP)) for p in Path(TMP).rglob("*") if p.is_file())
texts = "\n".join(Path(TMP, w).read_text("utf-8", "ignore") for w in after)
ok("registering writes nothing: the list lives in memory only, never in a file or the browser", before == after and '"shell.home"' not in texts.replace("\\", "").replace('"command": "shell.home"', "").replace('"command":"shell.home"', ""))
phone.unregister_site("amberx")
src = (HERE / "server/voice.py").read_text("utf-8")
ok("voice.py stores nothing: no file, no store, no environment", not re.search(r"\bopen\(|write_text|json\.dump|data_store|sqlite|os\.environ|pathlib|import store|from \. import", src))
ok("voice.py names no other plugin and imports none", not re.search(r"axf_console_plugins|plugins/", src))

# ---- part 3: the console side, read from its source ----------------------------------------------------------------------

voice_ts = (HERE / "web/voice.ts").read_text("utf-8")
menu_ts = (HERE / "web/menu.ts").read_text("utf-8")
index_tsx = (HERE / "web/index.tsx").read_text("utf-8")
ok("the console keeps nothing in the browser", not re.search(r"localStorage|sessionStorage|indexedDB|document\.cookie", voice_ts))
ok("it reads the list from the server's status", "status" in voice_ts and "voice" in voice_ts)
ok("every registered command is a loaded item with an address (Ctrl+K, console_open, voice)", "addLoadedSource" in voice_ts and "formatAddress([{ kind: 'row', id: `voice/${c.site}/${c.id}` }])" in voice_ts)
ok("it imports no other plugin", not re.search(r"from '(\.\./\.\./|@console/plugins/)[a-z-]+/", voice_ts))
ok("index.tsx installs it", "registerVoice" in index_tsx and "./voice" in index_tsx)
acts = set(re.findall(r"rt\.actions\.register\('([a-z.]+)'", voice_ts))
manifest = json.loads((HERE / "plugin.json").read_text("utf-8"))
ok("it adds no console action the manifest doesn't name", acts <= {p.split(":", 1)[1] for p in manifest["provides"] if p.startswith("action:")})
menu_actions = set(re.findall(r"action: '([^']+)'", menu_ts))
ok("the menu entry runs an action the plugin registers", any(a.startswith("phone.voice") for a in menu_actions) and all(a.split(":")[0] in ("settings.open", "phone.voice") for a in menu_actions))

if failed:
    print(f"voice: {len(failed)} FAILED, {passed} passed")
    for f in failed:
        print("  ✗", f)
    sys.exit(1)
print(f"voice: {passed} checks passed")
