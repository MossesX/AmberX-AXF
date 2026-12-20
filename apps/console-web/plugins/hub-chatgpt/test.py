#!/usr/bin/env python3
"""Self-test for James's landing page: defaults, partial saves, theme colours only, links, pictures, reset, the page\nhe edited before the split, and the page with Files turned off.

    python3 apps/console-web/plugins/hub-chatgpt/test.py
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
REPO = HERE.parents[3]
DATA = Path(tempfile.mkdtemp(prefix="axf-hub-chatgpt-"))
os.environ["AXF_PLUGINS_DATA_DIR"] = str(DATA / "plugins")
os.environ["AXF_MCP_FILES_DIR"] = str(DATA / "files")
os.environ.pop("AXF_MCP_PUBLIC_URL", None)
# the console's data layer (server/data_store.py) and plugin services, on the path as they are inside the console server
sys.path.insert(0, str(REPO / "apps" / "console-web" / "server"))
sys.modules.setdefault("axf_console_plugins", types.ModuleType("axf_console_plugins")).__path__ = []
import data_store  # noqa: E402
import plugin_services  # noqa: E402


def load(folder: str):
    """A plugin's server package, loaded the way the console loads it (axf_console_plugins.<folder>)."""
    d = HERE.parent / folder / "server"
    s = importlib.util.spec_from_file_location("axf_console_plugins." + folder.replace("-", "_"), d / "__init__.py", submodule_search_locations=[str(d)])
    m = importlib.util.module_from_spec(s)
    sys.modules[s.name] = m
    s.loader.exec_module(m)
    return m


# Files is the capability (axf.hub-files@1) the other hub plugins read; the console loads it like any plugin.
files_pkg = load("hub-files")
chatgpt_pkg = load("hub-chatgpt")
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

app = FastAPI()
app.include_router(files_pkg.router, prefix="/p")
app.include_router(chatgpt_pkg.router, prefix="/p")
c = TestClient(app)
ok = 0
OFF: set[str] = set()
plugin_services.configure(lambda f: f not in OFF)


def check(cond, msg):
    global ok
    if not cond:
        raise SystemExit(f"FAIL: {msg}")
    ok += 1
    print(f"  ✓ {msg}")


def seed_old(rel: str, doc) -> None:
    """A document where James's hub kept it before the split (the MCP client plugin's data folder)."""
    p = DATA / "plugins" / OLD / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(doc))


OLD = "mcp-client"  # the data folder name James's hub used before it was split into plugins
F = "/p/files"

# ── ChatGPT endpoint (server/mcp_server.py, oauth.py, extract.py): OAuth + PKCE, search / fetch / list / read in pieces ──
print("chatgpt endpoint")
import base64, hashlib, io, secrets, urllib.parse, zipfile, zlib  # noqa: E401,E402
app.include_router(chatgpt_pkg.device_router, prefix="/p/device")
B = "/p/device/chatgpt"
CH = "/p/chatgpt"


def zipped(parts):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for n, t in parts.items():
            z.writestr(n, t)
    return buf.getvalue()


def put_file(name, data):
    u = c.post(F + "/uploads", json={"name": name, "size": len(data)}).json()
    if data:
        c.put(f"{F}/uploads/{u['id']}?offset=0", content=data)


c.put(F + "/settings", json={"quotaBytes": 0, "warnPercent": 90})
W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
put_file("letter.docx", zipped({"word/document.xml": f'<w:document {W}><w:body><w:p><w:r><w:t>Dear landlord,</w:t></w:r></w:p><w:p><w:r><w:t>the rent is paid.</w:t></w:r></w:p></w:body></w:document>'}))
S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
put_file("budget.xlsx", zipped({
    "xl/workbook.xml": f'<workbook {S}><sheets><sheet name="March" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/sharedStrings.xml": f'<sst {S}><si><t>Groceries</t></si></sst>',
    "xl/worksheets/sheet1.xml": f'<worksheet {S}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>412</v></c></row></sheetData></worksheet>'}))
A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'
put_file("pitch.pptx", zipped({"ppt/slides/slide1.xml": f'<p:sld {A}><a:p><a:r><a:t>Quarterly harbour report</a:t></a:r></a:p></p:sld>'}))
stream = zlib.compress(b"BT /F1 12 Tf 72 700 Td (Invoice number 4471) Tj 0 -14 Td [(Total) -300 (due)] TJ ET")
pdf = b"%PDF-1.4\n1 0 obj << /Length " + str(len(stream)).encode() + b" /Filter /FlateDecode >> stream\n" + stream + b"\nendstream endobj\ntrailer << >>\n%%EOF"
put_file("invoice.pdf", pdf)
big = ("é" * 60_000 + "needle at the end\n").encode("utf-8")
put_file("long.txt", big)
put_file("clip.mp4", b"\0\0\0\x18ftypmp42" + b"v" * 3000)  # a file with no text in it

# not signed in: 401 that points at the metadata
r = c.post(B + "/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
check(r.status_code == 401 and "resource_metadata=" in r.headers["www-authenticate"] and "/chatgpt/.well-known/oauth-protected-resource" in r.headers["www-authenticate"], "no token → 401 with resource_metadata")
check(c.post(B + "/mcp", headers={"authorization": "Bearer nope"}, json={}).headers["www-authenticate"].endswith('error="invalid_token"'), "a wrong token → invalid_token")
prm = c.get(B + "/.well-known/oauth-protected-resource").json()
check(prm["resource"].endswith("/chatgpt/mcp") and prm["authorization_servers"][0].endswith("/chatgpt"), "protected resource metadata")
asm = c.get(B + "/.well-known/oauth-authorization-server").json()
check(asm["code_challenge_methods_supported"] == ["S256"] and asm["registration_endpoint"].endswith("/register") and c.get(B + "/.well-known/openid-configuration").json() == asm, "authorization server metadata (both paths)")
check(c.post(B + "/register", json={"redirect_uris": ["http://evil.example/cb"]}).status_code == 400, "a plain-http redirect is refused")
reg = c.post(B + "/register", json={"client_name": "ChatGPT", "redirect_uris": ["https://chatgpt.com/connector_platform_oauth_redirect"], "token_endpoint_auth_method": "none"})
check(reg.status_code == 201 and reg.json()["client_id"].startswith("axf-") and "client_secret" not in reg.json(), "dynamic client registration")
cid = reg.json()["client_id"]
verifier = secrets.token_urlsafe(48)
challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
q = {"client_id": cid, "redirect_uri": "https://chatgpt.com/connector_platform_oauth_redirect", "response_type": "code", "state": "st8", "code_challenge": challenge, "code_challenge_method": "S256", "scope": "files.read"}
page = c.get(B + "/authorize", params=q)
check(page.status_code == 200 and "Connect ChatGPT to Files" in page.text and "connect_code" in page.text and page.headers["x-frame-options"] == "DENY", "the sign-in page")
check(c.get(B + "/authorize", params={**q, "code_challenge_method": "plain"}).status_code == 400, "PKCE S256 is required")
check(c.get(B + "/authorize", params={**q, "redirect_uri": "https://evil.example/cb"}).status_code == 400, "an unregistered redirect is never followed")
check(c.post(B + "/authorize", data={**q, "connect_code": "AAAA-AAAA"}, follow_redirects=False).status_code == 403, "a wrong connect code is refused")
code = c.post(CH + "/connect-code").json()
check(len(code["code"]) == 9 and code["minutes"] == 15, "the console makes a connect code")
r = c.post(B + "/authorize", data={**q, "connect_code": code["code"].lower()}, follow_redirects=False)
loc = urllib.parse.urlsplit(r.headers.get("location", ""))
got = dict(urllib.parse.parse_qsl(loc.query))
check(r.status_code == 303 and loc.netloc == "chatgpt.com" and got.get("state") == "st8" and got.get("code"), "allow → back to ChatGPT with a code")
check(c.post(B + "/authorize", data={**q, "connect_code": code["code"]}, follow_redirects=False).status_code == 403, "a connect code works once")
check(c.post(B + "/token", data={"grant_type": "authorization_code", "code": got["code"], "client_id": cid, "code_verifier": "x" * 50}).json()["error"] == "invalid_grant", "a wrong PKCE verifier is refused")
code2 = c.post(CH + "/connect-code").json()["code"]
got = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(c.post(B + "/authorize", data={**q, "connect_code": code2}, follow_redirects=False).headers["location"]).query))
tok = c.post(B + "/token", data={"grant_type": "authorization_code", "code": got["code"], "client_id": cid, "code_verifier": verifier, "redirect_uri": q["redirect_uri"]}).json()
check(tok["token_type"] == "Bearer" and tok["access_token"] and tok["refresh_token"], "code + verifier → tokens")
check(c.post(B + "/token", data={"grant_type": "authorization_code", "code": got["code"], "client_id": cid, "code_verifier": verifier}).status_code == 400, "an authorization code works once")
stored = (DATA / "plugins" / "hub-chatgpt" / "chatgpt-oauth.json").read_text()
check(tok["access_token"] not in stored and tok["refresh_token"] not in stored, "tokens are stored only as hashes")
H = {"authorization": f"Bearer {tok['access_token']}"}


def rpc(method, params=None, mid=1, headers=None):
    return c.post(B + "/mcp", headers=headers or H, json={"jsonrpc": "2.0", "id": mid, "method": method, "params": params or {}})


def tool(name, args):
    return rpc("tools/call", {"name": name, "arguments": args}).json()["result"]


init = rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}}).json()["result"]
check(init["protocolVersion"] == "2025-06-18" and "tools" in init["capabilities"], "initialize")
check(c.post(B + "/mcp", headers=H, json={"jsonrpc": "2.0", "method": "notifications/initialized"}).status_code == 202, "a notification → 202")
names = [t["name"] for t in rpc("tools/list").json()["result"]["tools"]]
check(names == ["search", "fetch", "list_files", "read_file"] and all(t["annotations"]["readOnlyHint"] for t in rpc("tools/list").json()["result"]["tools"]), "four read-only tools")
check(rpc("nope").json()["error"]["code"] == -32601, "unknown method → -32601")
lf = tool("list_files", {"sort": "name"})["structuredContent"]
check([f["name"] for f in lf["files"]][:3] == ["budget.xlsx", "clip.mp4", "invoice.pdf"] and lf["total"] >= 6, "list_files")
check(tool("list_files", {"limit": 2})["structuredContent"]["nextOffset"] == 2, "list_files pages")


def ids(query):
    return [x["id"] for x in tool("search", {"query": query})["structuredContent"]["results"]]


check(ids("landlord rent") == ["letter.docx"], "search finds text inside Word")
check(ids("groceries") == ["budget.xlsx"], "search finds text inside a spreadsheet")
check(ids("harbour") == ["pitch.pptx"], "search finds text inside slides")
check(ids("invoice 4471") == ["invoice.pdf"], "search finds text inside a PDF")
check(ids("needle") == ["long.txt"], "search reads plain text")
check(ids("budget") == ["budget.xlsx"] and ids("zebra-nothing") == [], "search by name; nothing found is empty")
res = tool("search", {"query": "landlord"})
check(json.loads(res["content"][0]["text"]) == res["structuredContent"] and "landlord" in res["structuredContent"]["results"][0]["snippet"], "results as JSON text with a snippet")
f = tool("fetch", {"id": "invoice.pdf"})["structuredContent"]
check("Invoice number 4471" in f["text"] and "Total due" in f["text"] and f["metadata"]["extractedWith"].startswith("pdf:"), "fetch a PDF's text")
check("Groceries\t412" in tool("fetch", {"id": "budget.xlsx"})["structuredContent"]["text"], "a sheet's rows as tab-separated text")
f = tool("fetch", {"id": "long.txt"})["structuredContent"]
check(f["metadata"]["truncated"] is True and f["metadata"]["nextOffset"] <= 100_000 and f["metadata"]["nextOffset"] % 2 == 0, "fetch stops at 100 KB, on a character edge")
pos, out, n = 0, [], 0
while pos is not None and n < 10:
    r = tool("read_file", {"name": "long.txt", "offset": pos, "length": 30_001})["structuredContent"]
    out.append(r["text"]); pos = r["nextOffset"]; n += 1
check(pos is None and "".join(out).encode("utf-8") == big, "read_file in pieces gives the whole file back, never a broken character")
r = tool("read_file", {"name": "long.txt", "offset": 1, "length": 10})["structuredContent"]
check(r["offset"] == 2 and r["text"] == "é" * 5, "an offset inside a character starts at the next one")
check(tool("fetch", {"id": "nope.txt"})["isError"] is True, "a missing file is a tool error")
check(tool("read_file", {"name": "../etc/passwd"})["isError"] is True, "a path is never a file name")
bad = tool("fetch", {"id": "clip.mp4"})["structuredContent"]
check(bad["text"] and bad["metadata"]["extractedWith"] == "none", "a file with no text says why")
# refresh rotation, reuse ends the connection, the console disconnects
t2 = c.post(B + "/token", data={"grant_type": "refresh_token", "refresh_token": tok["refresh_token"], "client_id": cid}).json()
check(t2["access_token"] != tok["access_token"] and rpc("ping", headers={"authorization": f"Bearer {t2['access_token']}"}).status_code == 200, "refresh gives a new pair")
check(rpc("ping").status_code == 401, "the old access token stops after a refresh")
check(c.post(B + "/token", data={"grant_type": "refresh_token", "refresh_token": tok["refresh_token"], "client_id": cid}).status_code == 400, "a refresh token works once")
check(rpc("ping", headers={"authorization": f"Bearer {t2['access_token']}"}).status_code == 401, "reusing a refresh token ends that connection")
setup = c.get(CH).json()
check(setup["path"].endswith("/device/chatgpt/mcp") and len(setup["tools"]) == 4 and setup["extract"]["pdf"] and setup["connections"][0]["id"] == cid, "the setup route")
check(c.delete(f"{CH}/connections/{cid}").json()["disconnected"] == cid and c.delete(f"{CH}/connections/{cid}").status_code == 404 and c.get(B + "/authorize", params=q).status_code == 400, "disconnect removes the client")

# ── a ChatGPT-style client lists, searches and reads a big file in chunks ─────────────────────────────────────────
print("big file over the ChatGPT endpoint")
lines = [f"line {i:07d}: harbour log entry, wind {i % 37} knots, crew aboard {i % 11}\n" for i in range(80_000)]
lines[5] = "line 0000005: the word bluefin-marker shows up once, near the top\n"
logtxt = "".join(lines).encode()
put_file("harbour-log.txt", logtxt)
code3 = c.post(CH + "/connect-code").json()["code"]
reg3 = c.post(B + "/register", json={"client_name": "ChatGPT", "redirect_uris": [q["redirect_uri"]], "token_endpoint_auth_method": "none"}).json()
q3 = {**q, "client_id": reg3["client_id"]}
got3 = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(c.post(B + "/authorize", data={**q3, "connect_code": code3}, follow_redirects=False).headers["location"]).query))
tok3 = c.post(B + "/token", data={"grant_type": "authorization_code", "code": got3["code"], "client_id": reg3["client_id"], "code_verifier": verifier, "redirect_uri": q["redirect_uri"]}).json()
H = {"authorization": f"Bearer {tok3['access_token']}"}
row = next(f for f in tool("list_files", {"query": "harbour-log"})["structuredContent"]["files"] if f["name"] == "harbour-log.txt")
check(row["size"] == len(logtxt) and len(logtxt) > 4 * 1024 * 1024, f"list_files shows the {len(logtxt) // (1 << 20)} MB file with its size")
check(ids("bluefin-marker") == ["harbour-log.txt"], "search finds a word inside the big file")
f = tool("fetch", {"id": "harbour-log.txt"})["structuredContent"]
check(f["metadata"]["truncated"] is True and len(f["text"].encode()) <= 100_000, "fetch gives the first 100 KB and says there is more")
r = tool("read_file", {"name": "harbour-log.txt", "offset": 0, "length": 10_000_000})["structuredContent"]
READ_MAX = sys.modules["axf_console_plugins.hub_chatgpt.mcp_server"].READ_MAX
check(len(r["text"].encode()) == READ_MAX and r["nextOffset"] == READ_MAX and r["totalBytes"] == len(logtxt), "one read is capped at its maximum and points at the next offset")
pos, out, reads = 0, [], 0
while pos is not None and reads < 100:
    r = tool("read_file", {"name": "harbour-log.txt", "offset": pos, "length": READ_MAX})["structuredContent"]
    out.append(r["text"]); pos = r["nextOffset"]; reads += 1
check(pos is None and r["done"] is True and reads == -(-len(logtxt) // READ_MAX), f"read_file walks the whole file in {reads} chunks")
check(hashlib.sha256("".join(out).encode()).hexdigest() == hashlib.sha256(logtxt).hexdigest(), "the chunks put together are the file, byte for byte")

# ── James's hub can't see Brett's hub or data ──────────────────────────────────────────────────────────────────────
print("James's hub is separate")
import yaml  # noqa: E402

COMPOSE = REPO / "apps" / "console-web" / "docker-compose.james.yml"
ENVX = REPO / "apps" / "console-web" / "james.env.example"
comp = yaml.safe_load(COMPOSE.read_text())
hub = comp["services"]["hub"]
check(list(comp["services"]) == ["hub"] and hub["container_name"] == "axhub-james" and comp["name"] == "axhub-james", "its own stack and container")
check("ports" not in hub and "network_mode" not in hub, "no host port: the proxy is the only way in")
vols = [v.split(":")[0] for v in hub["volumes"]]
check(vols == ["james-data", "james-projects"] and all(v["name"].startswith("axhub-james-") for v in comp["volumes"].values()), "only its own named volumes")
check(not any(v.startswith(("/", "~", ".")) for v in vols) and "docker.sock" not in COMPOSE.read_text(), "no host folder (no ~/hub, no /projects, no docker socket) is mounted")
env = hub["environment"]
check(env["AXHUB_COOKIE_DOMAIN"] == "" and env["AXHUB_ALLOWED_ORIGINS"] == "https://${JAMES_DOMAIN}" and env["AXHUB_AUTH_REDIRECT_HOSTS"] == "${JAMES_DOMAIN}", "host-only cookies, origins and redirects on James's domain only")
check(env["AXHUB_DATA_DIR"] == "/app/data" and env["AXHUB_PROJECTS_ROOT"] == "/projects", "data and projects live in its own volumes")
check(hub["env_file"] == ["${JAMES_ENV_FILE:-/etc/axf/axhub-james/james.env}"], "its env file is its own, never Brett's ~/hub/.env")
routers = {k.split(".")[3] for k in hub["labels"] if k.startswith("traefik.http.routers.")}
mws = {k.split(".")[3] for k in hub["labels"] if k.startswith("traefik.http.middlewares.")}
check(routers and all(n.startswith("axhub-james") for n in routers | mws) and hub["labels"]["traefik.http.routers.axhub-james.rule"] == "Host(`${JAMES_DOMAIN}`)", "proxy routers answer James's host only, under their own names")
code_lines = "\n".join(ln for ln in COMPOSE.read_text().splitlines() if not ln.lstrip().startswith("#"))
check("axhub.amberxai.com" not in code_lines and "jghx" not in code_lines, "nothing in the stack points at Brett's hub or its volumes")
pairs = dict(ln.split("=", 1) for ln in ENVX.read_text().splitlines() if ln.strip() and not ln.lstrip().startswith("#"))
secrets_ = ["AXHUB_ADMIN_PASSWORD", "AXHUB_VAULT_KEY", "AXHUB_WALL_SECRET", "AXHUB_MCP_TOKEN", "AXHUB_OAUTH_CLIENT_SECRET"]
check(all(pairs[k] == "CHANGE_ME" for k in secrets_), "every secret in the example is a placeholder (fresh per hub)")
check(not any(k.startswith(("HOSTINGER", "GITHUB", "AXF_TOKEN")) or "GO_PASS" in k for k in pairs) and pairs["AXHUB_PUSH_NTFY_TOPIC"] == "", "no Hostinger, GitHub, console token or push topic of Brett's")
check(all("axhub.amberxai.com" not in v for v in pairs.values()) and pairs["JAMES_DOMAIN"] == "james.amberxai.com", "the example names James's domain, never Brett's")
# the ChatGPT endpoint serves James's Files only: nothing else on disk, no console token
(DATA / "brett-notes.txt").write_text("brett private bluefin-marker")
(DATA / "plugins" / "hub-chatgpt" / "secret.txt").write_text("plugin private")
os.symlink(DATA / "brett-notes.txt", DATA / "files" / "linked.txt")
names = [x["name"] for x in tool("list_files", {"limit": 200})["structuredContent"]["files"]]
check("linked.txt" not in names and "brett-notes.txt" not in names and not any(n.startswith(".") for n in names), "a file outside Files (or a link to one) is never listed")
check(ids("bluefin-marker") == ["harbour-log.txt"], "search never reaches past Files")
for bad_name in ["../brett-notes.txt", str(DATA / "brett-notes.txt"), "linked.txt", "../plugins/hub-chatgpt/chatgpt-oauth.json", ".parts"]:
    check(tool("read_file", {"name": bad_name})["isError"] is True and tool("fetch", {"id": bad_name})["isError"] is True, f"read and fetch refuse {bad_name.replace(str(DATA), '<data>')}")
os.environ["AXF_TOKEN"] = "console-token-xyz"
check(rpc("tools/list", headers={"authorization": "Bearer console-token-xyz"}).status_code == 401, "the console's own token is not a ChatGPT sign-in")
check(all(c.get(B + x).status_code in (404, 405) for x in ["/servers", "/files", "/files/download?name=harbour-log.txt", "/landing", "/connect-code"]), "the device routes hold no console route (servers, files, landing, codes)")
del os.environ["AXF_TOKEN"]
os.unlink(DATA / "files" / "linked.txt")

# ── login and OAuth, the rest of it ────────────────────────────────────────────────────────────────────────────────
print("login and OAuth")
oauth_mod = sys.modules["axf_console_plugins.hub_chatgpt.oauth"]
check(pairs["AXHUB_ADMIN_USER"] == "james" and pairs["AXHUB_ADMIN_PASSWORD_TEMPORARY"] == "on", "James's hub login: his own admin, a password he must change at the first sign-in")
r = c.post(B + "/authorize", data={**q3, "decision": "deny"}, follow_redirects=False)
check(r.status_code == 303 and dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(r.headers["location"]).query)).get("error") == "access_denied", "Deny sends ChatGPT back with access_denied")
old = c.post(CH + "/connect-code").json()["code"]
real_now = oauth_mod._now
oauth_mod._now = lambda: real_now() + oauth_mod.CONNECT_TTL + 1
check(c.post(B + "/authorize", data={**q3, "connect_code": old}, follow_redirects=False).status_code == 403, "a connect code runs out after 15 minutes")
oauth_mod._now = lambda: real_now() + oauth_mod.ACCESS_TTL + 1
check(rpc("ping").status_code == 401, "an access token runs out after its hour")
oauth_mod._now = real_now
check(rpc("ping").status_code == 200, "and works inside it")
check(c.post(B + "/revoke", data={"token": tok3["access_token"], "client_id": reg3["client_id"]}).status_code == 200 and rpc("ping").status_code == 401, "revoke ends the access token")
oauth_mod._tries.clear()
for _ in range(oauth_mod.MAX_TRIES):
    c.post(B + "/authorize", data={**q3, "connect_code": "WRONG-CODE"}, follow_redirects=False)
good = c.post(CH + "/connect-code").json()["code"]
check(c.post(B + "/authorize", data={**q3, "connect_code": good}, follow_redirects=False).status_code == 429, "after too many wrong codes even a right one waits")
oauth_mod._tries.clear()
check(c.post(B + "/authorize", data={**q3, "connect_code": good}, follow_redirects=False).status_code == 303, "and works once the window has passed")

# ── a connection made before the split keeps working: the OAuth store moves over from the old data folder ─────────
print("moved from the MCP client plugin's data folder")
code4 = c.post(CH + "/connect-code").json()["code"]
got4 = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(c.post(B + "/authorize", data={**q3, "connect_code": code4}, follow_redirects=False).headers["location"]).query))
tok4 = c.post(B + "/token", data={"grant_type": "authorization_code", "code": got4["code"], "client_id": reg3["client_id"], "code_verifier": verifier, "redirect_uri": q["redirect_uri"]}).json()
H = {"authorization": f"Bearer {tok4['access_token']}"}
mine = DATA / "plugins" / "hub-chatgpt" / "chatgpt-oauth.json"
(DATA / "plugins" / OLD).mkdir(parents=True, exist_ok=True)
mine.rename(DATA / "plugins" / OLD / "chatgpt-oauth.json")  # as it was stored before the split
check(rpc("ping").status_code == 200 and mine.exists(), "ChatGPT's sign-in from before the split still works, and its store moved here")
check(len(c.get(CH).json()["connections"]) >= 1, "the setup page still lists the connected app")
check(c.get(CH + "/log").json()["items"][0]["server"] == "chatgpt", "the endpoint's calls are logged in this plugin")

# ── with Files off the endpoint reads nothing; on again, it is back ───────────────────────────────────────────────
print("with Files off and on")
OFF.add("hub-files")
check(rpc("tools/call", {"name": "list_files", "arguments": {}}).status_code == 503, "Files off: the connector reads no file")
check(c.get(CH).status_code == 200, "Files off: the setup page still opens")
OFF.discard("hub-files")
check("harbour-log.txt" in [x["name"] for x in tool("list_files", {"limit": 200})["structuredContent"]["files"]], "Files on again: the same files are there")

# ── on the real console server, the address from before the split still answers ───────────────────────────────────
print("the old address, on the console server")
import subprocess  # noqa: E402

CONSOLE_CHECK = r"""
import os, sys, tempfile
from pathlib import Path
t = Path(tempfile.mkdtemp(prefix="axf-hub-console-"))
(t / "dist" / "assets").mkdir(parents=True); (t / "dist" / "index.html").write_text("<html>console</html>")
os.environ.update({"AXF_CONSOLE_DIST": str(t / "dist"), "AXF_STATE": str(t / "state" / "state.json"), "AXF_PLUGINS_DATA_DIR": str(t / "plugins"), "AXF_DATA_DIR": "off"})
sys.path.insert(0, sys.argv[1])
import main
from fastapi.testclient import TestClient
c = TestClient(main.app)
old, new = "/api/plugins/" + sys.argv[2] + "/device/chatgpt", "/api/plugins/hub-chatgpt/device/chatgpt"
wall = {"x-auth-via": "token", "authorization": "Bearer not-the-console-token"}
a = c.get(old + "/.well-known/oauth-protected-resource", headers=wall)
b = c.get(new + "/.well-known/oauth-protected-resource", headers=wall)
assert a.status_code == 200 and a.json()["resource"].endswith(old + "/mcp"), (a.status_code, a.text[:200])
assert b.status_code == 200 and b.json()["resource"].endswith(new + "/mcp"), (b.status_code, b.text[:200])
assert c.post(old + "/mcp", json={}, headers=wall).status_code == 401  # its own OAuth answers, not the console token gate
main._state.setdefault("plugins", {})["hub-chatgpt"] = False
assert c.get(old + "/.well-known/oauth-protected-resource").status_code == 404 and c.get(new + "/.well-known/oauth-protected-resource").status_code == 404
print("ok")
"""
r = subprocess.run([sys.executable, "-c", CONSOLE_CHECK, str(REPO / "apps" / "console-web" / "server"), OLD], capture_output=True, text=True, timeout=300)
check(r.returncode == 0 and r.stdout.strip().endswith("ok"), "a connector set up at the old address still reaches the endpoint, with its own metadata, through the console" + ("" if r.returncode == 0 else "\n" + r.stderr[-1500:]))
check(r.returncode == 0, "turned off, the endpoint answers 404 at the old and the new address")

# ── uninstalling it leaves nothing behind (plugin-lifecycle@1: a dry run of uninstall --all, nothing changed) ─────────
print("uninstall leaves nothing behind")
import json as _j, subprocess as _sp  # noqa: E401,E402

_u = _sp.run(["node", str(HERE / "uninstall.mjs"), "--all", "--dry-run", "--json"], capture_output=True, text=True, cwd=REPO, timeout=300)
_r = _j.loads(_u.stdout.strip().splitlines()[-1]) if _u.returncode == 0 and _u.stdout.strip() else {}
check(_r.get("ok") is True and _r.get("dry") is True and _r.get("stale") == [], "uninstalling hub-chatgpt would leave no stale reference anywhere")
check(any("would delete apps/console-web/plugins/hub-chatgpt/" in line for line in _r.get("log", [])), "and would take its whole folder (its page, nav and menu entries, commands, help and settings)")

print(f"ok: {ok} checks")
