#!/usr/bin/env python3
"""Self-test for the MCP client plugin (server part on the framework's Python MCP library, fake Streamable HTTP server).

    python3 apps/console-web/plugins/mcp-client/test.py
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import tempfile
import threading
import types
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
DATA = Path(tempfile.mkdtemp(prefix="axf-mcp-plugin-"))
os.environ["AXF_MCP_SERVERS"] = str(DATA / "mcp-servers.json")
os.environ["AXF_MCP_TIMEOUT"] = "3"
os.environ["X_TOKEN"] = "env-secret"
os.environ["AXF_PLUGINS_DATA_DIR"] = str(DATA / "plugins")
os.environ["AXF_MCP_FILES_DIR"] = str(DATA / "files")
# the console's data layer (server/data_store.py), on the path as it is inside the console server
sys.path.insert(0, str(REPO / "apps" / "console-web" / "server"))
sys.modules.setdefault("axf_console_plugins", types.ModuleType("axf_console_plugins")).__path__ = []
spec = importlib.util.spec_from_file_location("axf_console_plugins.mcp_client_test", HERE / "server" / "__init__.py", submodule_search_locations=[str(HERE / "server")])
mod = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = mod
spec.loader.exec_module(mod)

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

app = FastAPI()
app.include_router(mod.router, prefix="/p")
c = TestClient(app)
ok = 0


def check(cond, msg):
    global ok
    if not cond:
        raise SystemExit(f"FAIL: {msg}")
    ok += 1
    print(f"  ✓ {msg}")


class Fake(BaseHTTPRequestHandler):
    auth: list[str | None] = []

    def log_message(self, *a):
        pass

    def _send(self, status, body=b"", ctype="application/json", extra=None):
        self.send_response(status)
        if ctype:
            self.send_header("Content-Type", ctype)
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_DELETE(self):
        self._send(200)

    def do_POST(self):
        Fake.auth.append(self.headers.get("Authorization"))
        m = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode())
        method, rid = m.get("method"), m.get("id")
        res = lambda r, extra=None: self._send(200, json.dumps({"jsonrpc": "2.0", "id": rid, "result": r}).encode(), extra=extra)  # noqa: E731
        if method == "initialize":
            return res({"protocolVersion": "2025-06-18", "capabilities": {"tools": {}, "prompts": {}}, "serverInfo": {"name": "fake", "version": "1"}, "instructions": "hi"}, {"Mcp-Session-Id": "S1"})
        if method and method.startswith("notifications/"):
            return self._send(202, ctype=None)
        if method == "tools/list":
            return res({"tools": [{"name": "echo", "inputSchema": {"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"]}, "annotations": {"readOnlyHint": True}}, {"name": "wipe", "annotations": {"destructiveHint": True}}]})
        if method == "prompts/list":
            return res({"prompts": [{"name": "greet", "arguments": [{"name": "who", "required": True}]}]})
        if method == "tools/call":
            args = (m.get("params") or {}).get("arguments") or {}
            body = "event: message\ndata: " + json.dumps({"jsonrpc": "2.0", "id": rid, "result": {"content": [{"type": "text", "text": "echo:" + str(args.get("text"))}]}}) + "\n\n"
            return self._send(200, body.encode(), "text/event-stream")
        if method == "prompts/get":
            return res({"messages": [{"role": "user", "content": {"type": "text", "text": "hello " + ((m.get("params") or {}).get("arguments") or {}).get("who", "?")}}]})
        return self._send(200, json.dumps({"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": "nope"}}).encode())


srv = ThreadingHTTPServer(("127.0.0.1", 0), Fake)
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f"http://127.0.0.1:{srv.server_port}/mcp"

print("mcp-client plugin self-test")
check(c.get("/p/servers").json()["items"] == [], "no servers at start")
r = c.post("/p/servers", json={"name": "Env Hub", "url": URL, "tokenEnv": "X_TOKEN"}).json()["server"]
check(r["id"] == "env-hub" and r["auth"] == "env" and r["envPresent"] is True, "server with an env token")
r2 = c.post("/p/servers", json={"name": "Stored", "url": URL, "token": "sEcReT-9"}).json()["server"]
check(r2["auth"] == "token" and "sEcReT-9" not in json.dumps(c.get("/p/servers").json()), "stored token never returned")
check(oct(os.stat(DATA / "mcp-servers.json").st_mode & 0o777) == "0o600", "servers file is 0600")
check(c.post("/p/servers", json={"name": "x", "url": "ftp://x"}).status_code == 400, "bad url → 400")
check(c.post("/p/servers", json={"name": "x", "url": URL, "tokenEnv": "lower"}).status_code == 400, "bad env name → 400")
check(c.post("/p/servers", json={"name": "x", "url": URL, "id": "Bad Id"}).status_code == 400, "bad id → 400")
check(c.post("/p/servers", json={"name": "Env Hub", "url": URL}).json()["server"]["id"] == "env-hub-2", "a new server never replaces another")

conn = c.post("/p/servers/env-hub/connect").json()
check(conn["server"]["name"] == "fake" and conn["protocol"] == "2025-06-18" and conn["sessionId"] == "S1", "connect: server info, protocol, session")
check([t["name"] for t in conn["tools"]] == ["echo", "wipe"] and [p["name"] for p in conn["prompts"]] == ["greet"], "connect lists tools and prompts")
check(conn["resources"] == [] and "resourcesError" not in conn, "no resources capability → empty, no error")
check(Fake.auth[0] == "Bearer env-secret", "bearer token taken from the environment variable")
check(c.get("/p/servers").json()["items"][0]["lastCheck"]["tools"] == 2, "lastCheck recorded")
r = c.post("/p/servers/env-hub/call", json={"tool": "echo", "arguments": {"text": "hi"}}).json()
check(r["isError"] is False and r["content"][0]["text"] == "echo:hi", "tool call over SSE")
r = c.post("/p/servers/env-hub/prompt", json={"name": "greet", "arguments": {"who": "Brett"}}).json()
check(r["messages"][0]["content"]["text"] == "hello Brett", "prompts/get (new route)")
r = c.post("/p/servers/stored/call", json={"tool": "echo", "arguments": {}}).json()
check(Fake.auth[-1] == "Bearer sEcReT-9", "stored token used as bearer")
check(c.post("/p/servers/env-hub/read", json={"uri": "file:///x"}).status_code == 502, "rpc error from the server → 502")
log = c.get("/p/log").json()["items"]
check(log[0]["op"] == "read file:///x" and log[0]["ok"] is False and any(x["op"] == "connect" or x["op"] == "initialize" for x in log), "call log rows")
check(all("sEcReT" not in json.dumps(x) and "env-secret" not in json.dumps(x) for x in log), "no secrets in the log")
check(c.post("/p/servers/nope/connect").status_code == 404, "unknown server → 404")
del os.environ["X_TOKEN"]
check(c.post("/p/servers/env-hub/call", json={"tool": "echo"}).status_code == 400, "env var unset → 400")
srv.shutdown()
check(c.post("/p/servers/stored/connect").status_code == 502, "unreachable server → 502")
check(c.delete("/p/servers/stored").json()["deleted"] == "stored" and c.delete("/p/servers/stored").status_code == 404, "delete once")

# legacy file fallback (pre-lifecycle Opus data location) is read when AXF_MCP_SERVERS is unset and the new file is absent
del os.environ["AXF_MCP_SERVERS"]
legacy_default = mod._file()
check(legacy_default.name == "mcp-servers.json" and ".axf-console" in str(legacy_default), "default file lives under .axf-console")

# ── file storage (server/files.py): resumable pieces, rename, sort, search, delete, quota ─────────────────────────────
print("file storage")
F = "/p/files"
check(c.get(F).json()["files"] == [], "no files at start")
st = c.get(F + "/settings").json()
check(st["quotaBytes"] > 0 and st["warnPercent"] == 90, "default quota and warning point")
body = os.urandom(300_000)
up = c.post(F + "/uploads", json={"name": "clip.mp4", "size": len(body)}).json()
uid = up["id"]
check(up["offset"] == 0 and up["resumed"] is False and up["chunkSize"] > 0, "upload started")
r = c.put(f"{F}/uploads/{uid}?offset=0", content=body[:100_000]).json()
check(r["offset"] == 100_000 and r["done"] is False, "first piece taken")
again = c.post(F + "/uploads", json={"name": "clip.mp4", "size": len(body)}).json()
check(again["id"] == uid and again["resumed"] is True and again["offset"] == 100_000, "the same upload is picked up where it stopped")
bad = c.put(f"{F}/uploads/{uid}?offset=0", content=b"x")
check(bad.status_code == 409 and bad.json()["detail"]["offset"] == 100_000, "a piece at the wrong offset is refused with the right one")
check(c.get(F + "/storage").json()["pending"] == len(body), "an upload under way counts against the quota")
r = c.put(f"{F}/uploads/{uid}?offset=100000", content=body[100_000:]).json()
check(r["done"] is True and r["file"]["name"] == "clip.mp4" and r["file"]["size"] == len(body), "last piece finishes the file")
check((DATA / "files" / "clip.mp4").read_bytes() == body, "the bytes on disk are the file")
check(c.get(f"{F}/uploads/{uid}").status_code == 404, "a finished upload is gone")
u2 = c.post(F + "/uploads", json={"name": "clip.mp4", "size": 3}).json()
r = c.put(f"{F}/uploads/{u2['id']}?offset=0", content=b"abc").json()
check(r["file"]["name"] == "clip (2).mp4", "a taken name gets a number")
c.post(F + "/uploads", json={"name": "notes.txt", "size": 0})
names = [f["name"] for f in c.get(F + "?sort=name").json()["files"]]
check(names == ["clip (2).mp4", "clip.mp4", "notes.txt"], "sort by name")
check([f["name"] for f in c.get(F + "?sort=largest").json()["files"]][0] == "clip.mp4", "sort by size")
check([f["name"] for f in c.get(F + "?q=NOTES").json()["files"]] == ["notes.txt"], "search by name, any case")
check(c.get(F + "?sort=nope").status_code == 400, "unknown sort → 400")
check(c.post(F + "/rename", json={"name": "notes.txt", "to": "todo.txt"}).json()["file"]["name"] == "todo.txt", "rename")
check(c.post(F + "/rename", json={"name": "todo.txt", "to": "clip.mp4"}).status_code == 409, "rename over another file → 409")
check(c.post(F + "/rename", json={"name": "todo.txt", "to": "../x"}).status_code == 400, "a path is never a name")
check(c.get(F + "/download?name=clip%20(2).mp4").content == b"abc", "download")
check(c.delete(F + "/one?name=todo.txt").json()["deleted"] is True and c.delete(F + "/one?name=todo.txt").status_code == 404, "delete once")
used = c.get(F + "/storage").json()["used"]
check(c.put(F + "/settings", json={"quotaBytes": used + 10, "warnPercent": 50}).json()["quotaBytes"] == used + 10, "quota saved")
check(c.get(F + "/storage").json()["level"] == "warn", "warning before the quota is full")
full = c.post(F + "/uploads", json={"name": "big.bin", "size": 11})
check(full.status_code == 507 and full.json()["detail"]["left"] == 10, "an upload over the quota is refused at its start")
u3 = c.post(F + "/uploads", json={"name": "fits.bin", "size": 10}).json()
check(c.get(F + "/storage").json()["level"] == "full", "full once the quota is used (uploads under way count)")
check(c.delete(f"{F}/uploads/{u3['id']}").json()["cancelled"] is True and c.get(F + "/uploads").json()["uploads"] == [], "cancel an upload")
check(c.put(F + "/settings", json={"warnPercent": 0}).status_code == 400, "bad warning point → 400")
# ── James's landing page (server/landing.py): defaults, partial saves, theme colours only, links, pictures, reset ──
print("landing page")
L = "/p/landing"
g = c.get(L).json()
check(g["landing"]["title"] == "James's hub" and g["landing"]["openOn"]["hosts"] == ["james.amberxai.com"], "defaults at start")
check([x["to"] for x in g["landing"]["links"]] == ["view:mcp-files", "view:mcp-chatgpt"], "links to his files and the ChatGPT setup by default")
r = c.put(L, json={"title": "  James  ", "accent": "success", "sections": {"storage": False}}).json()["landing"]
check(r["title"] == "James" and r["accent"] == "success" and r["sections"]["storage"] is False and r["sections"]["files"] is True and r["text"] == g["landing"]["text"], "a partial save changes only what was sent")
check(c.get(L).json()["landing"]["title"] == "James" and "updatedAt" in c.get(L).json()["landing"], "it stays")
check(c.put(L, json={"accent": "#ff0000"}).status_code == 400, "a colour value is refused: theme colours only")
check(c.put(L, json={"background": "neon"}).status_code == 400, "unknown background → 400")
check(c.put(L, json={"title": ""}).status_code == 400, "empty title → 400")
check(c.put(L, json={"nope": 1}).status_code == 400, "unknown key → 400")
check(c.put(L, json={"sections": {"ads": True}}).status_code == 400, "unknown section → 400")
links = [{"id": "files", "label": "Files", "icon": "folder", "to": "view:mcp-files"}, {"id": "site", "label": "My site", "to": "https://example.com", "show": False}]
r = c.put(L, json={"links": links}).json()["landing"]
check(r["links"][1] == {"id": "site", "label": "My site", "icon": "external", "to": "https://example.com", "show": False}, "links saved, hidden ones kept")
check(c.put(L, json={"links": [{"id": "x", "label": "X", "to": "javascript:alert(1)"}]}).status_code == 400, "only screens and https links")
check(c.put(L, json={"links": [{"id": "a", "label": "A", "to": "view:a"}, {"id": "a", "label": "B", "to": "view:b"}]}).status_code == 400, "link ids are unique")
check(c.put(L, json={"openOn": {"hosts": ["James.AmberXAI.com", "bad host"]}}).status_code == 400, "a bad host name → 400")
check(c.put(L, json={"openOn": {"hosts": ["James.AmberXAI.com"], "everywhere": True}}).json()["landing"]["openOn"] == {"hosts": ["james.amberxai.com"], "everywhere": True}, "open-on hosts saved, lower case")
check(c.put(L, json={"picture": "clip.mp4"}).status_code == 400, "the picture is a picture file")
check(c.put(L, json={"logo": "../x.png"}).status_code == 400, "a path is never a picture name")
check(c.put(L, json={"picture": "gone.png"}).status_code == 200 and c.get(L + "/picture?which=picture").status_code == 404, "a picture no longer in Files → 404")
u = c.post(F + "/uploads", json={"name": "me.png", "size": 4}).json()
c.put(f"{F}/uploads/{u['id']}?offset=0", content=b"\x89PNG")
c.put(L, json={"logo": "me.png"})
pic = c.get(L + "/picture?which=logo")
check(pic.status_code == 200 and pic.content == b"\x89PNG" and pic.headers["content-type"].startswith("image/png"), "the logo is read from Files")
check(c.get(L + "/picture?which=other").status_code == 400, "which is logo or picture")
r = c.post(L + "/reset").json()["landing"]
check(r["title"] == "James's hub" and r["logo"] == "" and r["openOn"]["everywhere"] is False, "reset puts the defaults back")

# ── ChatGPT endpoint (server/mcp_server.py, oauth.py, extract.py): OAuth + PKCE, search / fetch / list / read in pieces ──
print("chatgpt endpoint")
import base64, hashlib, io, secrets, urllib.parse, zipfile, zlib  # noqa: E401,E402
app.include_router(mod.device_router, prefix="/p/device")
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
stored = (DATA / "plugins" / "mcp-client" / "chatgpt-oauth.json").read_text()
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
check([f["name"] for f in lf["files"]][:3] == ["budget.xlsx", "clip (2).mp4", "clip.mp4"] and lf["total"] >= 6, "list_files")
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

# ── a large upload that drops midway resumes where it stopped (phone loses signal, tab reloads, console restarts) ──
print("large upload, dropped and resumed")
import asyncio  # noqa: E402

files_mod = sys.modules[spec.name + ".files"]


def put_dropped(uid, offset, data, declared):
    """PUT a piece whose connection drops after `data` arrived (the client said it would send `declared` bytes)."""
    sent: list[dict] = []
    events = [{"type": "http.request", "body": data[i:i + (1 << 20)], "more_body": True} for i in range(0, len(data), 1 << 20)]
    events.append({"type": "http.disconnect"})

    async def receive():
        return events.pop(0) if events else {"type": "http.disconnect"}

    async def send(m):
        sent.append(m)

    scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "PUT", "scheme": "http",
             "path": f"/p/files/uploads/{uid}", "raw_path": f"/p/files/uploads/{uid}".encode(), "root_path": "",
             "query_string": f"offset={offset}".encode(), "headers": [(b"content-length", str(declared).encode()), (b"host", b"testserver")],
             "client": ("127.0.0.1", 5555), "server": ("testserver", 80)}
    asyncio.run(app(scope, receive, send))
    return sent


chunk = files_mod.CHUNK_BYTES
huge = os.urandom(2 * chunk + 4 * 1024 * 1024 + 12345)  # three pieces and a bit, ~20 MB
want = hashlib.sha256(huge).hexdigest()
up = c.post(F + "/uploads", json={"name": "holiday.mov", "size": len(huge)}).json()
hid = up["id"]
check(up["chunkSize"] == chunk and up["offset"] == 0, f"a {len(huge) // (1 << 20)} MB upload starts in {chunk >> 20} MB pieces")
check(c.put(f"{F}/uploads/{hid}?offset=0", content=huge[:chunk]).json()["offset"] == chunk, "first piece arrives whole")
put_dropped(hid, chunk, huge[chunk:chunk + 3_000_000], chunk)
st = c.get(f"{F}/uploads/{hid}").json()
check(st["offset"] == chunk + 3_000_000 and st["size"] == len(huge), "the connection drops in the second piece: what arrived is kept")
check(not (DATA / "files" / "holiday.mov").exists() and [u["id"] for u in c.get(F + "/uploads").json()["uploads"]] == [hid], "a dropped upload is still under way, not a file")
retry = c.put(f"{F}/uploads/{hid}?offset={chunk}", content=huge[chunk:2 * chunk])
check(retry.status_code == 409 and retry.json()["detail"]["offset"] == chunk + 3_000_000, "re-sending the whole dropped piece is refused with where it stands")
# a console restart: a fresh store and fresh locks see the same upload from disk alone
files_mod._locks.clear()
back = c.post(F + "/uploads", json={"name": "holiday.mov", "size": len(huge)}).json()
check(back["id"] == hid and back["resumed"] is True and back["offset"] == chunk + 3_000_000, "after a restart the same name and size pick it up at the same byte")
put_dropped(hid, back["offset"], b"", chunk)
check(c.get(f"{F}/uploads/{hid}").json()["offset"] == back["offset"], "a drop before any byte arrives changes nothing")
pos, last, pieces = back["offset"], None, 0
while pos < len(huge) and pieces < 10:
    last = c.put(f"{F}/uploads/{hid}?offset={pos}", content=huge[pos:pos + chunk]).json()
    pos, pieces = last["offset"], pieces + 1
check(last["done"] is True and last["file"]["size"] == len(huge), "the rest goes on from the reported offset and finishes the file")
check(hashlib.sha256((DATA / "files" / "holiday.mov").read_bytes()).hexdigest() == want, "the finished file is byte for byte the one sent")
check(c.get(F + "/uploads").json()["uploads"] == [] and not any((DATA / "files" / ".parts").iterdir()), "nothing of the upload is left behind")
over = c.post(F + "/uploads", json={"name": "x.bin", "size": 10}).json()
check(c.put(f"{F}/uploads/{over['id']}?offset=0", content=b"0123456789ABC").status_code == 413 and c.get(f"{F}/uploads/{over['id']}").json()["offset"] == 0, "a piece past the end is refused and leaves nothing")
c.delete(f"{F}/uploads/{over['id']}")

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
READ_MAX = sys.modules[spec.name + ".mcp_server"].READ_MAX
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
(DATA / "plugins" / "mcp-client" / "secret.txt").write_text("plugin private")
os.symlink(DATA / "brett-notes.txt", DATA / "files" / "linked.txt")
names = [x["name"] for x in tool("list_files", {"limit": 200})["structuredContent"]["files"]]
check("linked.txt" not in names and "brett-notes.txt" not in names and not any(n.startswith(".") for n in names), "a file outside Files (or a link to one) is never listed")
check(ids("bluefin-marker") == ["harbour-log.txt"], "search never reaches past Files")
for bad_name in ["../brett-notes.txt", str(DATA / "brett-notes.txt"), "linked.txt", "../plugins/mcp-client/chatgpt-oauth.json", ".parts"]:
    check(tool("read_file", {"name": bad_name})["isError"] is True and tool("fetch", {"id": bad_name})["isError"] is True, f"read and fetch refuse {bad_name.replace(str(DATA), '<data>')}")
os.environ["AXF_TOKEN"] = "console-token-xyz"
check(rpc("tools/list", headers={"authorization": "Bearer console-token-xyz"}).status_code == 401, "the console's own token is not a ChatGPT sign-in")
check(all(c.get(B + x).status_code in (404, 405) for x in ["/servers", "/files", "/files/download?name=harbour-log.txt", "/landing", "/connect-code"]), "the device routes hold no console route (servers, files, landing, codes)")
del os.environ["AXF_TOKEN"]
os.unlink(DATA / "files" / "linked.txt")

# ── login and OAuth, the rest of it ────────────────────────────────────────────────────────────────────────────────
print("login and OAuth")
oauth_mod = sys.modules[spec.name + ".oauth"]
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

print("change password (James's account, through his hub)")
import secrets as _secrets  # noqa: E402


class FakeHub(BaseHTTPRequestHandler):
    """axHub's JSON account API as James's hub answers it: sessions by cookie, CSRF per session, own-origin writes."""
    users: dict[str, dict] = {}
    sessions: dict[str, str] = {}

    def log_message(self, *a):
        pass

    def _json(self, status, obj):
        raw = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _who(self):
        for part in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == "axhub_session" and v in FakeHub.sessions:
                return v, FakeHub.users[FakeHub.sessions[v]]
        return None, None

    def do_GET(self):
        tok, u = self._who()
        if self.path == "/auth/api/session":
            if not u:
                return self._json(200, {"signedIn": False})
            return self._json(200, {"signedIn": True, "user": {"username": u["username"], "name": "James", "passwordChangedAt": u["changed"]},
                                    "csrf": "csrf-" + tok, **({"mustChangePassword": True} if u["must"] else {})})
        if self.path == "/auth/api/account":
            if not u:
                return self._json(401, {"error": {"code": "denied", "message": "Not signed in."}})
            mine = [t for t, n in FakeHub.sessions.items() if n == u["username"]]
            return self._json(200, {"passwordMin": 8, "browsers": [{"id": t, "current": t == tok} for t in mine]})
        self._json(404, {})

    def do_POST(self):
        tok, u = self._who()
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        if self.path != "/auth/api/account/password":
            return self._json(404, {})
        if not u:
            return self._json(401, {"error": {"code": "denied", "message": "Not signed in."}})
        if self.headers.get("Origin") != HUB or self.headers.get("X-Axhub-Csrf") != "csrf-" + tok:
            return self._json(403, {"error": {"code": "denied", "message": "Only from the hub's own pages."}})
        if body.get("current") != u["password"]:
            return self._json(400, {"error": {"code": "badCurrent", "message": "Current password is wrong."}})
        if body.get("password") != body.get("confirm"):
            return self._json(400, {"error": {"code": "mismatch", "message": "The new passwords don't match."}})
        u.update(password=body["password"], must=False, changed="2026-12-20T10:00:00Z")
        for t in [t for t, n in FakeHub.sessions.items() if n == u["username"] and t != tok]:
            del FakeHub.sessions[t]  # every other browser is signed out
        self._json(200, {"ok": True, "message": "Password changed. Other browsers were signed out."})


def hub_signin(user, password):
    u = FakeHub.users.get(user)
    if not u or u["password"] != password:
        return None
    t = _secrets.token_hex(8)
    FakeHub.sessions[t] = user
    return t


hub_srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeHub)
threading.Thread(target=hub_srv.serve_forever, daemon=True).start()
HUB = f"http://127.0.0.1:{hub_srv.server_address[1]}"
os.environ["AXF_MCP_HUB_URL"] = HUB
FakeHub.users["james"] = {"username": "james", "password": "password", "must": True, "changed": "2026-12-19T09:00:00Z"}
phone = hub_signin("james", "password")
laptop = hub_signin("james", "password")
check(phone and laptop, "fake hub: James signs in with his temporary first password on two browsers")
anon = TestClient(app)
check(anon.get("/p/account").status_code == 401 and anon.post("/p/account/password", json={"current": "password", "password": "longenough1", "confirm": "longenough1"}).status_code == 401,
      "no hub session: the account and the change are refused")
me = TestClient(app, cookies={"axhub_session": phone})
a = me.get("/p/account")
check(a.status_code == 200 and a.json()["username"] == "james" and a.json()["mustChangePassword"] and a.json()["passwordMin"] == 8 and a.json()["otherBrowsers"] == 1
      and a.json()["hubAccountUrl"] == HUB + "/auth/account", "the page reads who is signed in, the first-sign-in change still due, the hub's minimum and the other browser")
r = me.post("/p/account/password", json={"current": "wrong-one", "password": "James-new-pass-1", "confirm": "James-new-pass-1"})
check(r.status_code == 400 and "Current password is wrong" in r.json()["detail"] and FakeHub.users["james"]["password"] == "password", "a wrong current password is refused and nothing changes")
check(me.post("/p/account/password", json={"current": "password", "password": "James-new-pass-1", "confirm": "James-new-pass-2"}).status_code == 400, "new passwords that don't match are refused")
check(me.post("/p/account/password", json={"current": "password", "password": "short", "confirm": "short"}).status_code == 400, "a new password under the minimum is refused")
check(me.post("/p/account/password", json={"current": "password", "password": "password", "confirm": "password"}).status_code == 400, "the same password again is refused")
check(me.post("/p/account/password", json={"current": "", "password": "James-new-pass-1", "confirm": "James-new-pass-1"}).status_code == 400, "an empty current password is refused")
r = me.post("/p/account/password", json={"current": "password", "password": "James-new-pass-1", "confirm": "James-new-pass-1"})
check(r.status_code == 200 and r.json()["ok"] and "signed out" in r.json()["message"], "the right current password saves the new one at once")
check(hub_signin("james", "password") is None, "the old password stops working")
newer = hub_signin("james", "James-new-pass-1")
check(newer is not None, "the new password works")
check(laptop not in FakeHub.sessions and phone in FakeHub.sessions, "his other browsers are signed out, this one stays signed in")
check(me.get("/p/account").json()["mustChangePassword"] is False, "the first-sign-in change is done")
r = me.post("/p/account/password", json={"current": "James-new-pass-1", "password": "James-third-pass", "confirm": "James-third-pass"})
check(r.status_code == 200 and hub_signin("james", "James-third-pass") and not hub_signin("james", "James-new-pass-1"), "and he can change it again any time after the first-login change")
check(newer not in FakeHub.sessions, "a second change signs out the browser signed in after the first")
check("James-third-pass" not in json.dumps(list(mod._LOG)), "no password lands in the plugin's call log")
gone = TestClient(app, cookies={"axhub_session": "ended-session"})
check(gone.post("/p/account/password", json={"current": "x", "password": "James-fourth-pass", "confirm": "James-fourth-pass"}).status_code == 401, "an ended hub session is refused")
hub_srv.shutdown()
hub_srv.server_close()
check(me.get("/p/account").status_code == 502, "a hub that doesn't answer is said plainly (502)")
os.environ["AXF_MCP_HUB_URL"] = "javascript:alert(1)"
check(me.get("/p/account").status_code == 500, "a hub address that isn't an origin is refused")
del os.environ["AXF_MCP_HUB_URL"]
print(f"ok: {ok} checks")

# James's gallery and share links: their own self-test (server/test_gallery.py), in a fresh process and data folder
import subprocess  # noqa: E402

gal = subprocess.run([sys.executable, str(HERE / "server" / "test_gallery.py")], capture_output=True, text=True)
print(gal.stdout.rstrip())
if gal.returncode != 0:
    raise SystemExit(f"FAIL: gallery self-test\n{gal.stderr[-2000:]}")
