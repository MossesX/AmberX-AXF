"""Tests for the Text Threads systems check items (health.py). DNS and HTTP are mocked: no sockets are opened.

    python3 apps/console-web/plugins/text-threads/server/test_health.py
"""
from __future__ import annotations

import importlib.util
import os
import socket
import sys
import time
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("text_threads_health", HERE / "health.py")
H = importlib.util.module_from_spec(spec)
spec.loader.exec_module(H)  # type: ignore[union-attr]

fails = 0


def check(cond: bool, what: str) -> None:
    global fails
    print(("  ok   " if cond else "  FAIL ") + what)
    if not cond:
        fails += 1


VPS = "31.97.13.252"
os.environ.pop("AXF_VPS_IP", None)
os.environ.pop("TEXT_THREADS_URL", None)
os.environ.pop("TEXT_THREADS_INTERNAL_URL", None)


def dns(table: dict[str, object]):
    def fn(host: str) -> list[str]:
        v = table.get(host, "nx")
        if v == "nx":
            raise socket.gaierror(socket.EAI_NONAME, "Name or service not known")
        if v == "hang":
            time.sleep(10)
        if isinstance(v, Exception):
            raise v
        return list(v)  # type: ignore[arg-type]
    return fn


SIBS = {h: [VPS] for h in H.SIBLINGS}

print("DNS")
H.resolver = dns({**SIBS, H.DOMAIN: [VPS]})
r = H.dns_probe()
check(r["status"] == "ok" and VPS in r["summary"], "ok when johnny resolves to the sibling subdomains' address")

H.resolver = dns(dict(SIBS))
r = H.dns_probe()
text = r["summary"] + " " + " ".join(r["details"])
check(r["status"] == "error", "red when the A record is missing")
check("A record" in r["summary"] and "missing" in r["summary"] and "sign in again" in r["summary"] and "Brett" in r["summary"],
      "says in plain words: A record missing, Brett has to sign in to the Hostinger connector again")
check(f"A johnny → {VPS}" in text and "overwrite false" in text and "dns/log.md" in text and "Sign in" in text,
      "carries the exact steps: sign in, A johnny → VPS with overwrite false, log in dns/log.md on axHub")
check(not r.get("unreachable"), "a missing record is red at once, not held amber as unreachable")

H.resolver = dns({**SIBS, H.DOMAIN: ["1.2.3.4"]})
r = H.dns_probe()
check(r["status"] == "error" and "1.2.3.4" in r["summary"] and VPS in r["summary"], "red when johnny points somewhere else")

mixed = {h: [VPS] for h in H.SIBLINGS[:3]}
mixed[H.SIBLINGS[3]] = ["9.9.9.9"]
H.resolver = dns({**mixed, H.DOMAIN: [VPS]})
check(H.vps_address()[0] == VPS and H.dns_probe()["status"] == "ok", "the VPS address is the one most siblings share")

os.environ["AXF_VPS_IP"] = "5.6.7.8"
H.resolver = dns({**SIBS, H.DOMAIN: ["5.6.7.8"]})
check(H.dns_probe()["status"] == "ok", "AXF_VPS_IP pins the VPS address")
os.environ.pop("AXF_VPS_IP")

H.resolver = dns({**SIBS, H.DOMAIN: socket.gaierror(socket.EAI_AGAIN, "Temporary failure")})
r = H.dns_probe()
check(r["status"] == "warn" and r.get("unreachable"), "a DNS server that fails is amber (unreachable), not a missing record")

H.resolver = dns({**SIBS, H.DOMAIN: "hang"})
H.DNS_TIMEOUT_S = 0.3
t0 = time.time()
r = H.dns_probe()
check(time.time() - t0 < 2 and r["status"] == "warn" and r.get("unreachable"), "a hanging lookup times out fast")
H.DNS_TIMEOUT_S = 3.0

H.resolver = dns({})
r = H.dns_probe()
check(r["status"] == "warn" and r.get("unreachable"), "nothing resolves → amber, not a false missing-record red")

H.resolver = lambda host: (_ for _ in ()).throw(RuntimeError("boom"))
r = H.dns_probe()
check(r["status"] in ("warn", "unknown"), "a broken resolver never raises")

print("site")
calls: list[str] = []


def http(table: dict[str, tuple[int, dict[str, str], bytes] | Exception]):
    def fn(url: str, timeout: float):
        calls.append(url)
        for prefix, ans in table.items():
            if url.startswith(prefix):
                if isinstance(ans, Exception):
                    raise ans
                return ans
        raise OSError("connection refused")
    return fn


INNER = "http://text-threads:7095/api/health"
PUB = "https://johnny.amberxai.com/api/health"
SHARE = "https://johnny.amberxai.com/api/share/"
OK = (200, {"content-type": "application/json"}, b'{"ok": true}')
WALL = (302, {"location": "https://axhub.amberxai.com/auth/login"}, b"")
T404 = (404, {"content-type": "text/plain; charset=utf-8"}, b"404 page not found\n")
APP404 = (404, {"content-type": "application/json"}, b'{"error": "not found"}')

H.opener = http({INNER: OK})
check(H.site_probe()["status"] == "ok", "ok when the container answers on the Docker network")

H.opener = http({INNER: OSError("no name"), PUB: OK})
check(H.site_probe()["status"] == "ok", "ok when the public /api/health answers")

H.opener = http({PUB: WALL, SHARE: APP404})
r = H.site_probe()
check(r["status"] == "ok" and "wall" in r["summary"], "ok when the wall answers and the app answers the share API")
check("down" not in r, "the internal 'down' flag never reaches the item")

H.opener = http({PUB: T404})
r = H.site_probe()
check(r["status"] == "error" and H._last_up.get("down"), "Traefik's own 404 (no router) = container down")

H.opener = http({PUB: (502, {}, b"Bad Gateway")})
check(H.site_probe()["status"] == "error" and H._last_up.get("down"), "502 from the proxy = container down")

H.opener = http({PUB: WALL, SHARE: (503, {}, b"")})
check(H.site_probe()["status"] == "error" and H._last_up.get("down"), "wall up but app gone = container down")

H.opener = http({PUB: WALL, SHARE: WALL})
r = H.site_probe()
check(r["status"] == "warn" and "share" in r["summary"], "amber when share links are walled off")

H.opener = http({})
r = H.site_probe()
check(r["status"] == "error" and r.get("unreachable") and not H._last_up.get("down"), "no connection at all = unreachable, not 'container down'")

H.opener = http({PUB: (500, {"content-type": "application/json"}, b'{"ok": false}')})
r = H.site_probe()
check(r["status"] == "error" and "500" in r["summary"] and not H._last_up.get("down"), "an app error is red but not a re-install case")

H.opener = http({INNER: (200, {}, b'{"ok": false}'), PUB: (200, {}, b'{"ok": false}')})
check(H.site_probe()["status"] == "error", "/api/health saying ok:false is not up")


def slow(url: str, timeout: float):
    time.sleep(timeout + 5)
    return OK


H.opener = slow
H.HTTP_TIMEOUT_S, H.INTERNAL_TIMEOUT_S = 0.2, 0.2
t0 = time.time()
r = H.site_probe()
check(time.time() - t0 < 4 and r["status"] == "error", "a hanging site times out fast")
H.HTTP_TIMEOUT_S, H.INTERNAL_TIMEOUT_S = 4.0, 2.0

print("auto fix")
ran: list[str] = []


def vps_run(cmd: str) -> dict:
    ran.append(cmd)
    return {"state": "started", "message": "veto call sent"}


H.opener = http({PUB: T404})
H.site_probe()
r = H.autofix(vps_run)
check(ran == ["bash /opt/axf/deploy/install-text-threads.sh"] and r["state"] == "started" and r["waitS"] > 0,
      "container down → runs deploy/install-text-threads.sh as one VPS call")

ran.clear()
H.opener = http({})
H.site_probe()
r = H.autofix(vps_run)
check(not ran and r["state"] == "failed", "no re-install when the container isn't what is down")

ran.clear()
H.opener = http({INNER: OK})
H._last_up.clear()
r = H.autofix(vps_run)
check(not ran and r["state"] == "done", "already up → done, nothing run")

H.opener = http({PUB: T404})
H.site_probe()
check(H.autofix(None)["state"] == "failed", "no VPS route → failed with the command to run")
check(H.autofix(lambda c: (_ for _ in ()).throw(RuntimeError("x")))["state"] == "failed", "a failing VPS route never raises")

print("registration")
got: list[tuple[dict, str]] = []
reg = types.SimpleNamespace(register=lambda item, owner: got.append((item, owner)), vps_run=vps_run)
H._done = False
check(H.register(object()) is False and not got, "a services object without get() never raises")
check(H.register(types.SimpleNamespace(get=lambda cap: None)) is False and not got, "nothing registers before the systems check is up")
check(H.register(types.SimpleNamespace(get=lambda cap: reg if cap == "axf.health@1" else None)) is True, "registers once axf.health@1 is there")
ids = {i["id"]: i for i, _ in got}
check(set(ids) == {"text-threads.dns", "text-threads.up"} and all(o == "text-threads" for _, o in got), "both checks, owned by text-threads")
check(callable(ids["text-threads.up"]["autoFix"]["run"]) and "autoFix" not in ids["text-threads.dns"],
      "the site check carries the auto fix; DNS has none (it needs Brett's sign-in)")
check(any("overwrite false" in s for s in ids["text-threads.dns"]["instructions"]), "the DNS item's instructions carry the steps")
ran.clear()
H.opener = http({PUB: T404})
H.site_probe()
ids["text-threads.up"]["autoFix"]["run"]()
check(ran == [H.INSTALL], "the registered auto fix uses the registry's vps_run")
check(H.register(types.SimpleNamespace(get=lambda cap: reg)) is True and len(got) == 2, "registers only once")
H._done = False
bad = types.SimpleNamespace(get=lambda cap: types.SimpleNamespace(register=lambda *a, **k: (_ for _ in ()).throw(ValueError("x"))))
check(H.register(bad) is False, "a registry that refuses never raises")

print("PASS" if not fails else f"{fails} FAILED")
sys.exit(1 if fails else 0)
