#!/usr/bin/env python3
"""Self-test for James's landing page: defaults, partial saves, theme colours only, links, pictures, reset, the page\nhe edited before the split, and the page with Files turned off.

    python3 apps/console-web/plugins/hub-landing/test.py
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
DATA = Path(tempfile.mkdtemp(prefix="axf-hub-landing-"))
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
landing_pkg = load("hub-landing")
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

app = FastAPI()
app.include_router(files_pkg.router, prefix="/p")
app.include_router(landing_pkg.router, prefix="/p")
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

print("moved from the MCP client plugin's data folder")
L = "/p/landing"
seed_old("landing.json", {"$axf": "mcp-landing@1", "title": "James before the split"})
check(c.get(L).json()["landing"]["title"] == "James before the split", "the landing page he edited before the split is kept")
c.post(L + "/reset")

# ── James's landing page (server/landing.py): defaults, partial saves, theme colours only, links, pictures, reset ──
print("landing page")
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

# ── the desktop launcher: home switch, icons he arranges, renames, recolours and pins, the wallpaper ───────────────
print("desktop")
g = c.get(L).json()
d0 = g["landing"]["desktop"]
check(g["landing"]["home"] == "landing", "the landing page shows by default")
check([x["id"] for x in d0["icons"]] == ["files", "photos", "videos", "chatgpt", "settings"], "default icons: Files, Photos, Videos, ChatGPT setup, Settings")
check(d0["wallpaper"] == {"kind": "theme", "tone": "accent", "picture": ""}, "the default wallpaper is the theme colour")
check(c.put(L, json={"home": "desktop"}).json()["landing"]["home"] == "desktop" and c.get(L).json()["landing"]["home"] == "desktop", "the switch flips to the desktop and it stays")
check(c.put(L, json={"home": "start-menu"}).status_code == 400, "home is landing, desktop or shell")
check(c.put(L, json={"home": "shell"}).json()["landing"]["home"] == "shell" and c.get(L).json()["landing"]["home"] == "shell", "the same switch picks the shell and it stays")
check(c.get(L).json()["choices"]["homes"] == ["landing", "desktop", "shell"], "the switch offers the landing page, the desktop and the shell")
c.put(L, json={"home": "desktop"})
icons = list(reversed(d0["icons"]))
icons[0] = {**icons[0], "label": "My settings", "color": "danger", "pinned": False}
icons.append({"id": "site", "label": "My site", "icon": "star", "to": "https://example.com", "pinned": True})
r = c.put(L, json={"desktop": {"icons": icons}}).json()["landing"]
check([x["id"] for x in r["desktop"]["icons"]] == ["settings", "chatgpt", "videos", "photos", "files", "site"], "the order he dragged them into is kept")
check(r["desktop"]["icons"][0]["label"] == "My settings" and r["desktop"]["icons"][0]["color"] == "danger" and r["desktop"]["icons"][0]["pinned"] is False, "rename, recolour and unpin saved")
check(r["desktop"]["icons"][-1] == {"id": "site", "label": "My site", "icon": "star", "color": "accent", "to": "https://example.com", "pinned": True}, "a link icon added and pinned to the dock")
check(r["desktop"]["wallpaper"] == d0["wallpaper"] and r["title"] == "James's hub", "saving the icons leaves the wallpaper and the landing page alone")
check(c.put(L, json={"desktop": {"icons": [{**icons[0], "color": "#00ff00"}]}}).status_code == 400, "an icon colour value is refused: theme colours only")
check(c.put(L, json={"desktop": {"icons": [{**icons[0], "to": "javascript:alert(1)"}]}}).status_code == 400, "an icon opens a screen, a command or an https address only")
check(c.put(L, json={"desktop": {"icons": [icons[0], icons[0]]}}).status_code == 400, "icon ids are unique")
check(c.put(L, json={"desktop": {"icons": [{**icons[0], "label": " "}]}}).status_code == 400, "an icon needs a name")
check(c.put(L, json={"desktop": {"icons": [{**icons[0], "id": f"i{n}"} for n in range(25)]}}).status_code == 400, "at most 24 icons")
check(c.put(L, json={"desktop": {"dock": []}}).status_code == 400, "unknown desktop key → 400")
check(c.put(L, json={"desktop": {"wallpaper": {"kind": "picture"}}}).status_code == 400, "a picture wallpaper needs a picture")
check(c.put(L, json={"desktop": {"wallpaper": {"kind": "picture", "picture": "clip.mp4"}}}).status_code == 400, "the wallpaper is a picture file")
r = c.put(L, json={"desktop": {"wallpaper": {"kind": "theme", "tone": "info"}}}).json()["landing"]
check(r["desktop"]["wallpaper"]["tone"] == "info" and [x["id"] for x in r["desktop"]["icons"]][0] == "settings", "a theme-colour wallpaper saved, icons kept")
check(c.put(L, json={"desktop": {"wallpaper": {"tone": "#123456"}}}).status_code == 400, "a wallpaper colour value is refused")
check(c.put(L, json={"desktop": {"wallpaper": {"kind": "picture", "picture": "me.png"}}}).status_code == 200, "a picture from Files as the wallpaper")
wp = c.get(L + "/picture?which=wallpaper")
check(wp.status_code == 200 and wp.content == b"\x89PNG", "the wallpaper is read from Files")
r = c.post(L + "/reset").json()["landing"]
check(r["home"] == "landing" and r["desktop"] == d0, "reset puts the landing page and the default desktop back")
check(c.put(L, json={"home": "landing"}).json()["landing"]["home"] == "landing" and c.get(L).json()["landing"]["home"] == "landing", "the switch flips back to the landing page and it stays")

# ── every default icon opens a page that really exists, the way desktop.tsx opens it ───────────────────────────────
print("icons open the right pages")
import re as _re  # noqa: E402

PLUGINS = HERE.parent
provided = {p for f in ("hub-files", "hub-gallery", "hub-chatgpt", "hub-landing") for p in json.loads((PLUGINS / f / "plugin.json").read_text())["provides"]}
gallery_src = (PLUGINS / "hub-gallery" / "web" / "gallery.tsx").read_text()
want = {"files": ("view:mcp-files", "Files"), "photos": ("action:mcpgallery.photos", "the photos"), "videos": ("action:mcpgallery.videos", "the videos"),
        "chatgpt": ("view:mcp-chatgpt", "the ChatGPT setup"), "settings": ("action:settings.open:hub-landing", "its own settings tab")}
for x in d0["icons"]:
    to, what = want[x["id"]]
    check(x["to"] == to, f"the {x['label']} icon opens {what}")
    if to.startswith("view:"):
        check(to in provided, f"  …and {to} is a screen a hub plugin provides")
    elif to.startswith("action:settings.open:"):
        check("settings-tab:" + to.rsplit(":", 1)[1] in provided, "  …and that settings tab is one the landing page provides")
    else:
        check(f"rt.actions.register('{to[7:]}'" in gallery_src, f"  …and {to[7:]} is a command the gallery registers")
desk = (HERE / "web" / "desktop.tsx").read_text()
check("if (to.startsWith('view:')) rt.navigate(to.slice(5));" in desk and "rt.dispatch(to.slice(7))" in desk and "window.open(to, '_blank', 'noopener,noreferrer')" in desk, "a tap opens a screen, runs a command, or opens an https address in a new tab")
check("else launch(rt, x.to);" in desk and "if (editing) setDesk({ selected:" in desk, "tapping an icon opens it, except while editing, where it selects it to rename")
check("d.icons.filter((i) => s.editing || iconWorks(rt, i.to))" in desk, "an icon whose page is off is hidden (no dead icons), and still shown while editing")

# ── phone and wide layouts: the desktop reflows by itself, the shell switches top bar ↔ drawer ────────────────────────
print("phone and wide layouts")
dcss = (HERE / "web" / "desktop.css").read_text()
check("repeat(auto-fill, minmax(calc(var(--fx-row-h) * 3), 1fr))" in dcss, "the icon grid fills as many columns as fit: a few on the phone, many on a wide screen")
check(".axp-hub-landing-desk-dock { display: flex; flex-wrap: wrap" in dcss, "the dock wraps on a narrow screen instead of running off it")
check("overflow-wrap: anywhere" in dcss and "min-width: 0" in dcss, "long icon names wrap and never push the grid wider than the screen")
check(".axp-hub-landing-desk-cell.is-editing { touch-action: none }" in dcss, "on the phone dragging an icon while editing doesn't scroll the page")
check(not _re.search(r"\d+(px|rem|em)\b", dcss + (HERE / "web" / "shell.css").read_text()), "no fixed sizes in the layout: everything follows the theme's tokens")
shell_src = (HERE / "web" / "shell.tsx").read_text()
check("const narrow = 'data-fx-narrow' in rt.viewportAttrs();" in shell_src and "narrow ? <Drawer" in shell_src and ": <TopBar" in shell_src, "the shell picks the drawer on the phone and the top bar on wide screens from the framework's viewport")

# ── the shell and "no app menu" (Brett, Dec 18 2026): the web side, read the way CI reads it ─────────────────────
print("shell and no application menu")
WEB = HERE / "web"
shell = (WEB / "shell.tsx").read_text()
css = (WEB / "shell.css").read_text()
pages = [m for m in __import__("re").findall(r"\{ id: '([a-z]+)', label: '[^']+', icon: '[^']+'(?:, view: '([a-z-]+)')?", shell)]
check([p[0] for p in pages] == ["files", "photos", "videos", "chatgpt", "settings"], "the shell's nav: Files, Photos, Videos, ChatGPT setup, Settings")
check("group: 'media'" in shell and "media: { label: 'Media'" in shell, "Photos and Videos sit under Media (a dropdown on wide screens, a submenu in the drawer)")
check("data-fx-narrow" in shell and "Drawer" in shell and "TopBar" in shell, "a top bar on wide screens, a drawer on the phone")
check("hidden={k !== showing}" in shell, "pages stay mounted while another shows, so each keeps its state")
check("captureInShell" in shell and "rt.navigate(LANDING_VIEW)" in shell, "a page that opens one of the shell's screens stays in the shell")
launchers = {"landing": (WEB / "landing.tsx").read_text(), "desktop": (WEB / "desktop.tsx").read_text(), "shell": shell}
for name, src in launchers.items():
    check(f"[LAUNCHER_ATTR]: '{name}'" in src, f"the {name} launcher marks its root as a launcher")
check(".fx-frame:has([data-axp-hub-launcher]) > .fx-frame__menubar { display: none }" in css, "while a launcher is on screen the console's application menu bar is off")
check("LAUNCHER_ATTR = 'data-axp-hub-launcher'" in shell and "import './shell.css'" in shell, "the marker and the rule are the same name, and the rule is loaded with the plugin")
for name, src in launchers.items():
    check("MenuBar" not in src and "fx-menubar" not in src and "AppMenuDropdown" not in src, f"the {name} launcher draws no application menu of its own")

# ── his files on the page come from Files through its capability; with Files off the page still opens ──────────────
print("with Files off and on")
lf = c.get(L + "/files?sort=name").json()
check([f["name"] for f in lf["files"]] == ["me.png"] and lf["storage"]["files"] == 1, "the page's files and storage line come from Files")
OFF.add("hub-files")
check(c.get(L).status_code == 200 and c.put(L, json={"title": "Still here"}).status_code == 200, "Files off: the landing page still opens and saves")
check(c.get(L + "/files").status_code == 503 and "Files is turned off" in c.get(L + "/files").json()["detail"], "Files off: its files part says Files is off")
check(c.get(L + "/picture?which=logo").status_code in (404, 503), "Files off: no picture is read")
OFF.discard("hub-files")
check(c.get(L + "/files").status_code == 200, "Files on again: the files are back")
OFF.add("hub-landing")
check(plugin_services.get("axf.hub-files@1") is not None, "turning the landing page off leaves Files on")

# ── uninstalling it leaves nothing behind (plugin-lifecycle@1: a dry run of uninstall --all, nothing changed) ─────────
print("uninstall leaves nothing behind")
import json as _j, subprocess as _sp  # noqa: E401,E402

_u = _sp.run(["node", str(HERE / "uninstall.mjs"), "--all", "--dry-run", "--json"], capture_output=True, text=True, cwd=REPO, timeout=300)
_r = _j.loads(_u.stdout.strip().splitlines()[-1]) if _u.returncode == 0 and _u.stdout.strip() else {}
check(_r.get("ok") is True and _r.get("dry") is True and _r.get("stale") == [], "uninstalling hub-landing would leave no stale reference anywhere")
check(any("would delete apps/console-web/plugins/hub-landing/" in line for line in _r.get("log", [])), "and would take its whole folder (its page, nav and menu entries, commands, help and settings)")

# ── James's pages container (assets/james-hub.compose.yml): his own, wired only to his hub ─────────────────────────
print("james's pages container")
_c = (HERE / "assets" / "james-hub.compose.yml").read_text(encoding="utf-8")
check("../../../docker-compose.james.yml" in _c and "name: axhub-james\n" in _c, "one stack with James's hub (his compose is included, same project)")
check("container_name: axhub-james-web" in _c and "name: axhub-james-web-data" in _c, "its own container and its own data volume")
check("AXF_WALL_HUB: https://${JAMES_DOMAIN" in _c and "AXF_MCP_HUB_URL: https://${JAMES_DOMAIN}" in _c and "${AXHUB_WALL_SECRET:?" in _c, "its wall, look and password page are James's hub, signed with his hub's wall secret")
check("${JAMES_WEB_TOKEN:?" in _c, "it never runs without a console token")
_lower = _c.lower()
check(all(x not in _lower for x in ("axhub.amberxai.com", "console.amberxai.com", "axf_data_url", "jghx", "/var/run/docker.sock", "ports:", "/root/hub", "github_token")),
      "nothing points at Brett's hub, console, data server or volumes; no host port, no Docker socket, no GitHub token")
check("PathPrefix(`/api/`)" in _c and "Path(`/`)" in _c and "PathPrefix(`/auth" not in _c and "PathPrefix(`/oauth" not in _c and "PathPrefix(`/data" not in _c,
      "it takes the console's paths on his domain and leaves /auth, /oauth and /data to the hub")
check("axhub-james-web-device.middlewares: axhub-james-web-strip\n" in _c, "share links and the ChatGPT connector skip the wall but still strip X-Auth-*")
_d = _sp.run(["node", str(HERE / "install.mjs"), "--james-web", "--dry-run"], capture_output=True, text=True, cwd=REPO, timeout=60,
             env={**os.environ, "JAMES_ENV_FILE": "/nonexistent/james.env"})
check(_d.returncode == 0 and "james-hub.compose.yml --env-file /nonexistent/james.env up -d --build" in _d.stderr, "install.mjs --james-web --dry-run names the one command that brings both containers up")

print(f"ok: {ok} checks")
