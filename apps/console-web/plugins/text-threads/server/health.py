"""Text Threads on the systems check (axf.health@1, optional: without the systems check nothing registers).

Two items, both cheap, both time out fast, neither ever raises:

  text-threads.dns   johnny.amberxai.com resolves to the VPS, the same address the other amberxai.com app subdomains
                     (console, axhub, xgallery, axf) resolve to. When it does not, the item says the A record is
                     missing and that the Hostinger connector needs Brett to sign in again before a session can make it,
                     with the exact steps. No auto fix: the record needs his sign-in first.
  text-threads.up    https://johnny.amberxai.com/api/health answers. That path is behind axHub's sign-in wall from
                     outside, so the check asks the container on the VPS's Docker network first
                     (http://text-threads:7095/api/health) and falls back to the public site: a wall redirect or an
                     answer on the public share API means Traefik still routes to a running container; Traefik's own
                     404 (no router: the container is gone) or a 502/503/504 means the container is down.
                     Auto fix (only when the container is down): `bash /opt/axf/deploy/install-text-threads.sh` as one
                     veto call on the VPS (vps_run), so Brett can stop it on the countdown.

Environment (all optional): TEXT_THREADS_URL (https://johnny.amberxai.com), TEXT_THREADS_INTERNAL_URL
(http://text-threads:7095), AXF_VPS_IP (pins the VPS address instead of reading it from the sibling subdomains).
"""
from __future__ import annotations

import json
import os
import socket
import threading
import time
import urllib.error
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable

CAPABILITY = "axf.health@1"
OWNER = "text-threads"
DNS_ID = "text-threads.dns"
UP_ID = "text-threads.up"
DOMAIN = "johnny.amberxai.com"
ZONE = "amberxai.com"
SUBDOMAIN = "johnny"
SIBLINGS = ("console.amberxai.com", "axhub.amberxai.com", "xgallery.amberxai.com", "axf.amberxai.com")
DEFAULT_URL = f"https://{DOMAIN}"
DEFAULT_INTERNAL_URL = "http://text-threads:7095"
INSTALL = "bash /opt/axf/deploy/install-text-threads.sh"
DNS_TIMEOUT_S = 3.0
HTTP_TIMEOUT_S = 4.0
INTERNAL_TIMEOUT_S = 2.0
INSTALL_WAIT_S = 5 * 60   # build + start + the script's own health wait
DNS_LOG = "DNS log on axHub (project shared, area data, path dns/log.md)"
DOWN_CODES = (502, 503, 504)

DNS_STEPS = [
    "Brett: sign in to the Hostinger connector again (axHub → Connectors → Hostinger → Sign in). Nothing can change DNS until then.",
    f"Then a session adds the record with the Hostinger connector: dns_records_list on {ZONE} first, then dns_records_update "
    f"with A {SUBDOMAIN} → the VPS address, TTL 300, overwrite false (nothing else in the zone is touched), and reads the zone back.",
    f"The session logs the change as one line in the {DNS_LOG}.",
    f"Wait for the TTL (a few minutes), then Check again: {DOMAIN} should resolve to the VPS.",
]

# Tests swap these instead of opening sockets.
resolver: Callable[[str], list[str]] | None = None
opener: Callable[[str, float], tuple[int, dict[str, str], bytes]] | None = None

_pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="text-threads-health")   # the two HTTP probes
_last_up: dict[str, Any] = {}


# ── DNS ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

def _resolve_raw(host: str) -> list[str]:
    infos = socket.getaddrinfo(host, None, socket.AF_INET, socket.SOCK_STREAM)
    return sorted({i[4][0] for i in infos})


def resolve(host: str, timeout: float | None = None) -> list[str] | None:
    """IPv4 addresses for host: [] when the name does not exist, None when the lookup itself failed or timed out."""
    fn = resolver or _resolve_raw
    box: dict[str, Any] = {}

    def work() -> None:
        try:
            box["ips"] = list(fn(host))
        except socket.gaierror as e:
            box["ips"] = [] if e.errno in (socket.EAI_NONAME, getattr(socket, "EAI_NODATA", -5)) else None
        except Exception:  # noqa: BLE001 — a check never raises
            box["ips"] = None

    # getaddrinfo has no timeout of its own: a daemon thread that is simply abandoned when it hangs.
    t = threading.Thread(target=work, name=f"text-threads-dns-{host}", daemon=True)
    t.start()
    t.join(DNS_TIMEOUT_S if timeout is None else timeout)
    return box.get("ips") if "ips" in box else None


def vps_address() -> tuple[str | None, str]:
    """(the VPS address, where it came from). AXF_VPS_IP pins it; else the address most sibling subdomains share."""
    pinned = (os.environ.get("AXF_VPS_IP") or "").strip()
    if pinned:
        return pinned, "AXF_VPS_IP"
    answers: dict[str, list[str] | None] = {}
    threads = [threading.Thread(target=lambda h=h: answers.__setitem__(h, resolve(h)), daemon=True) for h in SIBLINGS]
    for t in threads:
        t.start()
    deadline = time.time() + DNS_TIMEOUT_S + 0.5
    for t in threads:
        t.join(max(0.0, deadline - time.time()))
    seen: Counter[str] = Counter()
    for ips in list(answers.values()):
        for ip in ips or []:
            seen[ip] += 1
    if not seen:
        return None, ""
    ip, n = seen.most_common(1)[0]
    return ip, f"{n} of {len(SIBLINGS)} amberxai.com app subdomains"


def dns_probe() -> dict[str, Any]:
    try:
        return _dns_probe()
    except Exception as e:  # noqa: BLE001 — a check never raises
        return {"status": "unknown", "summary": f"The DNS check for {DOMAIN} failed: {type(e).__name__}.", "unreachable": True}


def _dns_probe() -> dict[str, Any]:
    want, source = vps_address()
    got = resolve(DOMAIN)
    if got is None:
        return {"status": "warn", "unreachable": True, "summary": f"Couldn't look up {DOMAIN} (DNS did not answer in time).",
                "details": ["Checked again on the next run."]}
    if want is None:
        if got:
            return {"status": "warn", "unreachable": True,
                    "summary": f"{DOMAIN} resolves to {', '.join(got)}, but none of the other amberxai.com app subdomains resolved, so the VPS address is unknown.",
                    "details": ["Set AXF_VPS_IP on the console to pin the VPS address."]}
        return {"status": "warn", "unreachable": True, "summary": f"{DOMAIN} and the other amberxai.com app subdomains did not resolve.",
                "details": ["DNS looks down from the console; checked again on the next run."]}
    if want in got:
        return {"status": "ok", "summary": f"{DOMAIN} resolves to the VPS ({want}).", "details": [f"VPS address from {source}."]}
    if not got:
        return {"status": "error",
                "summary": (f"The A record for {DOMAIN} is missing, so the Text Threads site and its share links don't open. "
                            f"The Hostinger connector needs Brett to sign in again before a session can create it."),
                "details": [f"Needed: A {SUBDOMAIN} → {want} in the {ZONE} zone at Hostinger (VPS address from {source}).", *DNS_STEPS]}
    return {"status": "error",
            "summary": (f"{DOMAIN} points at {', '.join(got)}, not the VPS ({want}): the Text Threads site doesn't open. "
                        f"The Hostinger connector needs Brett to sign in again before a session can fix the A record."),
            "details": [f"Needed: A {SUBDOMAIN} → {want} in the {ZONE} zone at Hostinger (VPS address from {source}); the "
                        f"wrong record has to go first, which is Brett's call.", *DNS_STEPS]}


# ── site ────────────────────────────────────────────────────────────────────────────────────────────────────────────

class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a: Any, **k: Any) -> None:  # noqa: D102 — keep the 3xx as the answer
        return None


_url_opener = urllib.request.build_opener(_NoRedirect)


def _open_raw(url: str, timeout: float) -> tuple[int, dict[str, str], bytes]:
    req = urllib.request.Request(url, headers={"accept": "application/json", "user-agent": "axf-console-health"})
    try:
        with _url_opener.open(req, timeout=timeout) as r:  # noqa: S310 — fixed https/internal URLs
            return r.status, {k.lower(): v for k, v in r.headers.items()}, r.read(4096)
    except urllib.error.HTTPError as e:
        body = b""
        try:
            body = e.read(4096)
        except Exception:  # noqa: BLE001
            pass
        return e.code, {k.lower(): v for k, v in (e.headers or {}).items()}, body


def fetch(url: str, timeout: float) -> tuple[int, dict[str, str], bytes]:
    """(status, headers, body start); status 0 = no answer (refused, timed out, name not found). Never raises."""
    try:
        return (opener or _open_raw)(url, timeout)
    except Exception:  # noqa: BLE001 — a check never raises
        return 0, {}, b""


def _healthy(code: int, body: bytes) -> bool:
    if code != 200:
        return False
    try:
        data = json.loads(body.decode("utf-8", "replace") or "{}")
    except ValueError:
        return False
    return not isinstance(data, dict) or data.get("ok") is not False


def _traefik_404(code: int, headers: dict[str, str], body: bytes) -> bool:
    """Traefik's own 404 (no router for the host: the container is gone), not the app's JSON 404."""
    return code == 404 and "json" not in headers.get("content-type", "") and b"404 page not found" in body


def site_url() -> str:
    return (os.environ.get("TEXT_THREADS_URL") or DEFAULT_URL).strip().rstrip("/")


def internal_url() -> str:
    return (os.environ.get("TEXT_THREADS_INTERNAL_URL") or DEFAULT_INTERNAL_URL).strip().rstrip("/")


def _wait(future: Any, timeout: float) -> tuple[int, dict[str, str], bytes]:
    """A fetch's answer, or no answer once its time is up (urllib's timeout does not cover the name lookup)."""
    try:
        return future.result(timeout=timeout + 1.0)
    except Exception:  # noqa: BLE001
        return 0, {}, b""


def site_probe() -> dict[str, Any]:
    try:
        out = _site_probe()
    except Exception as e:  # noqa: BLE001 — a check never raises
        out = {"status": "unknown", "summary": f"The Text Threads site check failed: {type(e).__name__}.", "unreachable": True, "down": False}
    _last_up.clear()
    _last_up.update(out, at=time.time())
    return {k: v for k, v in out.items() if k != "down"}


def _site_probe() -> dict[str, Any]:
    base, link = site_url(), site_url()
    inner = _pool.submit(fetch, f"{internal_url()}/api/health", INTERNAL_TIMEOUT_S)
    public = _pool.submit(fetch, f"{base}/api/health", HTTP_TIMEOUT_S)
    icode, _ih, ibody = _wait(inner, INTERNAL_TIMEOUT_S)
    if _healthy(icode, ibody):
        return {"status": "ok", "summary": "Text Threads is up (its /api/health answers).", "link": link, "down": False}
    code, headers, body = _wait(public, HTTP_TIMEOUT_S)
    if _healthy(code, body):
        return {"status": "ok", "summary": "Text Threads is up (its /api/health answers).", "link": link, "down": False}
    if code in DOWN_CODES or _traefik_404(code, headers, body):
        return {"status": "error", "link": link, "down": True,
                "summary": f"Text Threads is down: {DOMAIN} answers {code} from the proxy, so Brett's threads and every share link fail.",
                "details": ["The text-threads container is not running (or not answering).", f"Auto fix re-runs {INSTALL} on the VPS."]}
    if code in (301, 302, 303, 307, 308, 401, 403):
        # The wall answered, so Traefik still has the router; ask the public share API, which reaches the app itself.
        scode, sheaders, sbody = fetch(f"{base}/api/share/health-probe", HTTP_TIMEOUT_S)
        if scode in DOWN_CODES or _traefik_404(scode, sheaders, sbody) or scode == 0:
            return {"status": "error", "link": link, "down": scode != 0, "unreachable": scode == 0,
                    "summary": "Text Threads is down: the sign-in wall answers but the app behind it does not.",
                    "details": [f"/api/share/ answered {scode or 'nothing'}.", f"Auto fix re-runs {INSTALL} on the VPS."]}
        if 300 <= scode < 400:
            return {"status": "warn", "link": link, "down": False,
                    "summary": "Text Threads answers, but its public share API is behind the sign-in wall: share links won't open for anyone signed out.",
                    "details": [f"Re-run {INSTALL} (it rewrites the Traefik labels) and check with --check."]}
        return {"status": "ok", "link": link, "down": False, "summary": "Text Threads is up (behind the sign-in wall; its share API answers)."}
    if code == 0:
        if icode == 0:
            return {"status": "error", "link": link, "unreachable": True, "down": False,
                    "summary": f"Text Threads doesn't answer at {base} (no connection).",
                    "details": ["Usually DNS (see the Text Threads DNS item) or the proxy; the container check on the VPS network did not answer either."]}
        return {"status": "error", "link": link, "unreachable": True, "down": False,
                "summary": f"Text Threads doesn't answer at {base} (no connection), though the container does.",
                "details": ["Usually DNS (see the Text Threads DNS item) or Coolify's proxy."]}
    return {"status": "error", "link": link, "down": False,
            "summary": f"Text Threads is not working: /api/health answered {code}.",
            "details": [f"docker logs text-threads on the VPS shows why; {INSTALL} --check runs the site checks."]}


def autofix(vps_run: Callable[[str], dict[str, Any]] | None) -> dict[str, Any]:
    """Re-run the installer, only when the container is down. Never raises."""
    try:
        last = dict(_last_up) if _last_up and time.time() - _last_up.get("at", 0) < 120 else None
        if last is None:
            site_probe()
            last = dict(_last_up)
        if last.get("status") == "ok":
            return {"state": "done", "message": "Text Threads is up again; nothing to do."}
        if not last.get("down"):
            return {"state": "failed", "message": "The container isn't what is down (DNS, the proxy or the app itself), so re-installing won't help: see the item."}
        if not callable(vps_run):
            return {"state": "failed", "message": f"No VPS route on this console: run {INSTALL} on the VPS."}
        out = vps_run(INSTALL)
        if isinstance(out, dict):
            out.setdefault("waitS", INSTALL_WAIT_S)
            return out
        return {"state": "started", "message": f"Re-installing Text Threads ({INSTALL}).", "waitS": INSTALL_WAIT_S}
    except Exception as e:  # noqa: BLE001
        return {"state": "failed", "message": f"Auto fix failed: {type(e).__name__}."}


# ── registration ────────────────────────────────────────────────────────────────────────────────────────────────────

_done = False


def register(plugin_services: Any = None) -> bool:
    """Registers both items once the systems check provides axf.health@1. Takes the plugin_services module (or anything
    with get(), or a {capability: registry} dict); defaults to the console's. Never raises."""
    global _done
    if _done:
        return True
    try:
        if plugin_services is None:
            import plugin_services as ps  # the console's service registry
            plugin_services = ps
        reg = plugin_services.get(CAPABILITY)
        if reg is None:
            return False
        reg.register({"id": DNS_ID, "label": "Text Threads DNS", "service": "hostinger", "order": 67, "interval": 30 * 60,
                      "run": dns_probe, "severity": "error",
                      "breaks": f"{DOMAIN} doesn't open: Brett can't upload a backup or open a thread, and no share link works.",
                      "links": [{"label": "Open Text Threads", "url": DEFAULT_URL}],
                      "instructions": list(DNS_STEPS)}, OWNER)
        reg.register({"id": UP_ID, "label": "Text Threads", "service": "vps", "order": 68, "interval": 5 * 60,
                      "run": site_probe,
                      "breaks": f"{DOMAIN} doesn't work: no uploads, no thread pages, and every share link fails.",
                      "links": [{"label": "Open Text Threads", "url": DEFAULT_URL}],
                      "instructions": [f"Auto fix re-runs {INSTALL} on the VPS when the container is down (a veto call: you can stop it).",
                                       f"Still down: docker logs text-threads on the VPS, then {INSTALL} --check."],
                      "autoFix": {"label": "Re-install Text Threads", "run": lambda: autofix(getattr(reg, "vps_run", None))}}, OWNER)
    except Exception:  # noqa: BLE001 — the plugin works without its checks
        return False
    _done = True
    return True


def register_later(tries: int = 12, plugin_services: Any = None) -> None:
    """Plugins load in any order: try now, then every 5 s until the systems check is up."""
    if not register(plugin_services) and tries > 1:
        t = threading.Timer(5.0, register_later, args=(tries - 1, plugin_services))
        t.daemon = True
        t.start()
