"""OAuth 2.1 for the ChatGPT endpoint (server/mcp_server.py): the way ChatGPT custom connectors (developer mode) sign in
to a remote MCP server. Mounted without the console token, under /api/plugins/hub-chatgpt/device/chatgpt/ (the
plugin's device routes, plugin.json "deviceRoutes": true): every route here checks its caller itself.

  GET  .well-known/oauth-protected-resource      RFC 9728: the MCP endpoint and its authorization server
  GET  .well-known/oauth-authorization-server    RFC 8414 (also .well-known/openid-configuration, the path-append
                                                 form MCP clients try for an issuer with a path)
  POST register                                  RFC 7591 dynamic client registration (ChatGPT registers itself)
  GET  authorize                                 the sign-in page: the person types a connect code from the console
  POST authorize                                 checks the code, sends the browser back with an authorization code
  POST token                                     authorization_code (PKCE S256 required) | refresh_token (rotated)
  POST revoke                                    RFC 7009

Who may connect: only someone holding a **connect code**, made in the console (MCP servers → ChatGPT, behind the
console token): 8 characters, one use, 15 minutes. Wrong codes are counted per client address and refused after
MAX_TRIES in WINDOW seconds (MAX_TRIES_ALL for every address together). Access tokens last ACCESS_TTL, refresh tokens REFRESH_TTL and are rotated on use (a reused
refresh token ends that connection). Tokens, codes and client secrets are kept only as SHA-256 hashes, in one
document read and written through the data layer (data-store@1, `chatgpt-oauth.json` in the plugin's data folder).

The scope is `files.read`: the endpoint can list, search and read Files, never change them.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import html
import secrets
import threading
import time
import urllib.parse
from typing import Any

import data_store

FOLDER = "hub-chatgpt"
# Where James's hub kept its data before it was split into plugins (Dec 2026): read once, then moved here.
MOVED_FROM = "mcp-client"  # axf-not-plugin:mcp-client (an old data folder name, not a plugin reference)
DOC = "chatgpt-oauth.json"
SCOPE = "files.read"
ACCESS_TTL = 3600
REFRESH_TTL = 30 * 86400
CODE_TTL = 300
CONNECT_TTL = 15 * 60
MAX_TRIES = 10
MAX_TRIES_ALL = 50  # every address together: a spoofed forwarded-for header can't buy more guesses
WINDOW = 600
MAX_CLIENTS = 50
CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

_lock = threading.Lock()
_tries: dict[str, list[float]] = {}


class OAuthError(Exception):
    def __init__(self, error: str, description: str, status: int = 400) -> None:
        super().__init__(description)
        self.error, self.description, self.status = error, description, status

    def body(self) -> dict[str, str]:
        return {"error": self.error, "error_description": self.description}


def _h(secret: str) -> str:
    return hashlib.sha256(secret.encode("utf-8")).hexdigest()


def _now() -> int:
    return int(time.time())


def _iso(ts: int | float) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ts))


def _load() -> dict[str, Any]:
    d = data_store.plugin(FOLDER).read_json_moved(DOC, {}, MOVED_FROM)
    d = d if isinstance(d, dict) else {}
    for k in ("clients", "codes", "tokens", "connect"):
        if not isinstance(d.get(k), dict):
            d[k] = {}
    return d


def _save(d: dict[str, Any]) -> None:
    now = _now()
    for k in ("codes", "tokens", "connect"):  # expired entries never pile up
        d[k] = {h: v for h, v in d[k].items() if isinstance(v, dict) and v.get("expires", 0) > now}
    data_store.plugin(FOLDER).write_json(DOC, {"$axf": "mcp-oauth@1", "clients": d["clients"], "codes": d["codes"], "tokens": d["tokens"], "connect": d["connect"]})


# ── the console side (behind the console token) ────────────────────────────────────────────────────────────────────

def make_connect_code() -> dict[str, Any]:
    code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(8))
    expires = _now() + CONNECT_TTL
    with _lock:
        d = _load()
        d["connect"][_h(code)] = {"expires": expires, "created": _now()}
        _save(d)
    return {"code": f"{code[:4]}-{code[4:]}", "expiresAt": _iso(expires), "minutes": CONNECT_TTL // 60}


def connections() -> list[dict[str, Any]]:
    """Every registered client with whether it holds a live token and when it last called."""
    d = _load()
    now = _now()
    out = []
    for cid, c in d["clients"].items():
        toks = [t for t in d["tokens"].values() if t.get("client") == cid and t.get("expires", 0) > now]
        used = max([t.get("used", 0) for t in toks] + [0])
        out.append({"id": cid, "name": c.get("name") or "MCP client", "redirectHosts": sorted({urllib.parse.urlsplit(u).netloc for u in c.get("redirect_uris", [])}),
                    "registered": _iso(c.get("created", 0)), "connected": any(t.get("kind") == "refresh" for t in toks),
                    "lastUsed": _iso(used) if used else None})
    return sorted(out, key=lambda r: r["registered"], reverse=True)


def disconnect(cid: str) -> bool:
    with _lock:
        d = _load()
        if cid not in d["clients"]:
            return False
        d["clients"].pop(cid)
        d["tokens"] = {h: t for h, t in d["tokens"].items() if t.get("client") != cid}
        d["codes"] = {h: c for h, c in d["codes"].items() if c.get("client") != cid}
        _save(d)
    return True


# ── metadata ───────────────────────────────────────────────────────────────────────────────────────────────────────

def resource_metadata(base: str) -> dict[str, Any]:
    return {"resource": f"{base}/mcp", "authorization_servers": [base], "scopes_supported": [SCOPE],
            "bearer_methods_supported": ["header"], "resource_name": "Files"}


def server_metadata(base: str) -> dict[str, Any]:
    return {"issuer": base, "authorization_endpoint": f"{base}/authorize", "token_endpoint": f"{base}/token",
            "registration_endpoint": f"{base}/register", "revocation_endpoint": f"{base}/revoke",
            "response_types_supported": ["code"], "response_modes_supported": ["query"],
            "grant_types_supported": ["authorization_code", "refresh_token"], "code_challenge_methods_supported": ["S256"],
            "token_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
            "revocation_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
            "scopes_supported": [SCOPE]}


# ── registration ───────────────────────────────────────────────────────────────────────────────────────────────────

def _redirect_ok(u: Any) -> bool:
    if not isinstance(u, str) or len(u) > 500 or "#" in u:
        return False
    p = urllib.parse.urlsplit(u)
    if p.scheme == "https" and p.netloc:
        return True
    return p.scheme == "http" and p.hostname in ("localhost", "127.0.0.1", "::1")


def register(meta: Any) -> dict[str, Any]:
    if not isinstance(meta, dict):
        raise OAuthError("invalid_client_metadata", "The registration is a JSON object.")
    uris = meta.get("redirect_uris")
    if not isinstance(uris, list) or not uris or len(uris) > 10 or not all(_redirect_ok(u) for u in uris):
        raise OAuthError("invalid_redirect_uri", "redirect_uris: one to ten https addresses (http only for localhost), no fragment.")
    method = meta.get("token_endpoint_auth_method") or "none"
    if method not in ("none", "client_secret_post", "client_secret_basic"):
        raise OAuthError("invalid_client_metadata", "token_endpoint_auth_method is none, client_secret_post or client_secret_basic.")
    grants = meta.get("grant_types") or ["authorization_code", "refresh_token"]
    if not isinstance(grants, list) or "authorization_code" not in grants or any(g not in ("authorization_code", "refresh_token") for g in grants):
        raise OAuthError("invalid_client_metadata", "grant_types: authorization_code (and refresh_token).")
    name = str(meta.get("client_name") or "MCP client")[:80]
    cid = "axf-" + secrets.token_urlsafe(18)
    rec: dict[str, Any] = {"name": name, "redirect_uris": uris, "auth": method, "grants": grants, "created": _now()}
    out: dict[str, Any] = {"client_id": cid, "client_id_issued_at": rec["created"], "client_name": name, "redirect_uris": uris,
                           "grant_types": grants, "response_types": ["code"], "token_endpoint_auth_method": method, "scope": SCOPE}
    if method != "none":
        secret = secrets.token_urlsafe(32)
        rec["secret"] = _h(secret)
        out.update({"client_secret": secret, "client_secret_expires_at": 0})
    with _lock:
        d = _load()
        if len(d["clients"]) >= MAX_CLIENTS:  # the oldest client without a live connection makes room
            now = _now()
            live = {t.get("client") for t in d["tokens"].values() if t.get("expires", 0) > now}
            idle = sorted((c.get("created", 0), k) for k, c in d["clients"].items() if k not in live)
            if not idle:
                raise OAuthError("invalid_client_metadata", "Too many connected clients: disconnect one in the console first.")
            d["clients"].pop(idle[0][1])
        d["clients"][cid] = rec
        _save(d)
    return out


def client(cid: str) -> dict[str, Any]:
    c = _load()["clients"].get(cid or "")
    if not c:
        raise OAuthError("invalid_client", "Unknown client: add the connector in ChatGPT again.", 401)
    return c


# ── authorize ──────────────────────────────────────────────────────────────────────────────────────────────────────

def check_request(q: dict[str, str]) -> dict[str, Any]:
    """The authorize parameters, checked. Errors before the redirect URI is trusted are shown, never redirected."""
    c = client(q.get("client_id", ""))
    uri = q.get("redirect_uri") or (c["redirect_uris"][0] if len(c["redirect_uris"]) == 1 else "")
    if uri not in c["redirect_uris"]:
        raise OAuthError("invalid_request", "redirect_uri is not one this client registered.")
    if q.get("response_type") != "code":
        raise OAuthError("unsupported_response_type", "response_type must be code.")
    if q.get("code_challenge_method", "plain") != "S256" or not q.get("code_challenge"):
        raise OAuthError("invalid_request", "PKCE with code_challenge_method=S256 is required.")
    scope = q.get("scope") or SCOPE
    if any(s not in (SCOPE, "openid", "offline_access") for s in scope.split()):
        raise OAuthError("invalid_scope", f"The only scope is {SCOPE}.")
    return {"client": q["client_id"], "name": c.get("name", "MCP client"), "redirect_uri": uri, "state": q.get("state", ""),
            "challenge": q["code_challenge"], "scope": SCOPE, "resource": q.get("resource", "")}


def _throttled(who: str) -> bool:
    now = time.time()
    for k in list(_tries):
        _tries[k] = [t for t in _tries[k] if t > now - WINDOW]
        if not _tries[k]:
            del _tries[k]
    return len(_tries.get(who, [])) >= MAX_TRIES or sum(len(v) for v in _tries.values()) >= MAX_TRIES_ALL


def approve(req: dict[str, Any], connect_code: str, who: str) -> str:
    """Use up a connect code; answer the redirect (with an authorization code) for the browser."""
    if _throttled(who):
        raise OAuthError("access_denied", "Too many wrong codes. Wait ten minutes, then make a new code in the console.", 429)
    code = "".join(ch for ch in (connect_code or "").upper() if ch.isalnum())
    with _lock:
        d = _load()
        hit = d["connect"].get(_h(code)) if len(code) == 8 else None
        if not hit or hit.get("expires", 0) <= _now():
            _tries.setdefault(who, []).append(time.time())
            raise OAuthError("access_denied", "That connect code is wrong or has run out. Make a new one in the console.", 403)
        d["connect"].pop(_h(code))
        auth = secrets.token_urlsafe(32)
        d["codes"][_h(auth)] = {"client": req["client"], "redirect_uri": req["redirect_uri"], "challenge": req["challenge"],
                                "scope": req["scope"], "resource": req["resource"], "expires": _now() + CODE_TTL}
        _save(d)
    return _redirect(req["redirect_uri"], {"code": auth, "state": req["state"]})


def deny_redirect(req: dict[str, Any]) -> str:
    return _redirect(req["redirect_uri"], {"error": "access_denied", "error_description": "The person said no.", "state": req["state"]})


def _redirect(uri: str, params: dict[str, str]) -> str:
    sep = "&" if urllib.parse.urlsplit(uri).query else "?"
    return uri + sep + urllib.parse.urlencode({k: v for k, v in params.items() if v})


# ── token ──────────────────────────────────────────────────────────────────────────────────────────────────────────

def _client_auth(form: dict[str, str], basic: str | None) -> str:
    cid, secret = form.get("client_id", ""), form.get("client_secret")
    if basic:
        try:
            raw = base64.b64decode(basic).decode("utf-8")
            u, _, p = raw.partition(":")
            cid, secret = urllib.parse.unquote(u), urllib.parse.unquote(p)
        except Exception:  # noqa: BLE001
            raise OAuthError("invalid_client", "Bad client credentials.", 401) from None
    c = client(cid)
    if c.get("auth", "none") != "none":
        if not secret or not hmac.compare_digest(_h(secret), c.get("secret", "")):
            raise OAuthError("invalid_client", "Bad client credentials.", 401)
    return cid


def _issue(d: dict[str, Any], cid: str, scope: str, resource: str, family: str = "") -> dict[str, Any]:
    """A new access + refresh pair. A family is one connection: every token a refresh chain made shares it."""
    access, refresh = secrets.token_urlsafe(32), secrets.token_urlsafe(40)
    now = _now()
    family = family or secrets.token_hex(8)
    d["tokens"][_h(access)] = {"kind": "access", "client": cid, "scope": scope, "resource": resource, "expires": now + ACCESS_TTL, "created": now, "family": family}
    d["tokens"][_h(refresh)] = {"kind": "refresh", "client": cid, "scope": scope, "resource": resource, "expires": now + REFRESH_TTL, "created": now, "family": family}
    return {"access_token": access, "token_type": "Bearer", "expires_in": ACCESS_TTL, "refresh_token": refresh, "scope": scope}


def token(form: dict[str, str], basic: str | None = None) -> dict[str, Any]:
    grant = form.get("grant_type", "")
    cid = _client_auth(form, basic)
    with _lock:
        d = _load()
        if grant == "authorization_code":
            rec = d["codes"].pop(_h(form.get("code", "")), None)
            if not rec or rec.get("expires", 0) <= _now() or rec.get("client") != cid:
                _save(d)
                raise OAuthError("invalid_grant", "The authorization code is wrong, used or has run out.")
            if form.get("redirect_uri") and form["redirect_uri"] != rec["redirect_uri"]:
                _save(d)
                raise OAuthError("invalid_grant", "redirect_uri doesn't match the one used to authorize.")
            verifier = form.get("code_verifier", "")
            want = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii", "ignore")).digest()).rstrip(b"=").decode()
            if not (43 <= len(verifier) <= 128) or not hmac.compare_digest(want, rec["challenge"]):
                _save(d)
                raise OAuthError("invalid_grant", "PKCE check failed (code_verifier).")
            out = _issue(d, cid, rec["scope"], rec.get("resource", ""))
        elif grant == "refresh_token":
            h = _h(form.get("refresh_token", ""))
            rec = d["tokens"].get(h)
            if not rec or rec.get("kind") != "refresh" or rec.get("client") != cid or rec.get("expires", 0) <= _now():
                raise OAuthError("invalid_grant", "The refresh token is wrong or has run out: connect again.")
            if rec.get("rotated"):  # a refresh token used twice: someone else has it, end the whole connection
                fam = rec.get("family")
                d["tokens"] = {k: t for k, t in d["tokens"].items() if t.get("family") != fam}
                _save(d)
                raise OAuthError("invalid_grant", "This refresh token was already used: connect again.")
            rec["rotated"] = True
            fam = rec.get("family")
            d["tokens"] = {k: t for k, t in d["tokens"].items() if not (t.get("family") == fam and t.get("kind") == "access")}
            # the used token stays (marked) until it runs out, so a replay is seen and ends the new pair too
            out = _issue(d, cid, rec["scope"], rec.get("resource", ""), fam)
        else:
            raise OAuthError("unsupported_grant_type", "grant_type is authorization_code or refresh_token.")
        _save(d)
    return out


def revoke(form: dict[str, str], basic: str | None = None) -> None:
    cid = _client_auth(form, basic)
    with _lock:
        d = _load()
        rec = d["tokens"].get(_h(form.get("token", "")))
        if rec and rec.get("client") == cid:
            fam = rec.get("family")
            d["tokens"] = {k: t for k, t in d["tokens"].items() if t.get("family") != fam}
            _save(d)


def verify(bearer: str) -> dict[str, Any] | None:
    """The access token's record, or None. Marks when it was last used (at most once a minute)."""
    if not bearer:
        return None
    h = _h(bearer)
    d = _load()
    rec = d["tokens"].get(h)
    if not rec or rec.get("kind") != "access" or rec.get("expires", 0) <= _now() or rec.get("client") not in d["clients"]:
        return None
    if _now() - rec.get("used", 0) > 60:
        with _lock:
            d = _load()
            if h in d["tokens"]:
                d["tokens"][h]["used"] = _now()
                for t in d["tokens"].values():
                    if t.get("family") == rec.get("family"):
                        t["used"] = _now()
                _save(d)
    return rec


# ── the sign-in page ───────────────────────────────────────────────────────────────────────────────────────────────

def page(req: dict[str, Any] | None, params: dict[str, str], error: str = "") -> str:
    """A plain form (no styling of its own: the browser's, light or dark). Shown outside the console's app."""
    e = html.escape
    if req is None:
        body = f"<h1>Can't connect</h1><p>{e(error)}</p>"
    else:
        hidden = "".join(f'<input type="hidden" name="{e(k)}" value="{e(v)}">' for k, v in params.items()
                         if k in ("client_id", "redirect_uri", "response_type", "state", "code_challenge", "code_challenge_method", "scope", "resource"))
        host = urllib.parse.urlsplit(req["redirect_uri"]).netloc
        body = (f"<h1>Connect {e(req['name'])} to Files</h1>"
                f"<p>{e(req['name'])} (sends you back to <b>{e(host)}</b>) asks to <b>list, search and read</b> your files. It can't change or delete them.</p>"
                "<p>Open the console, go to <b>MCP servers → ChatGPT</b>, press <b>Make a connect code</b> and type the code here.</p>"
                + (f'<p role="alert"><b>{e(error)}</b></p>' if error else "")
                + f'<form method="post">{hidden}<p><label>Connect code<br><input name="connect_code" autocomplete="one-time-code" autocapitalize="characters" '
                  'inputmode="text" maxlength="12" required autofocus></label></p>'
                  '<p><button type="submit" name="decision" value="allow">Allow</button> '
                  '<button type="submit" name="decision" value="deny" formnovalidate>Don\'t allow</button></p></form>')
    return ('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
            '<meta name="color-scheme" content="light dark"><meta name="referrer" content="no-referrer"><title>Connect to Files</title></head>'
            f"<body><main>{body}</main></body></html>")
