#!/usr/bin/env python3
"""Self-test for James's landing page: defaults, partial saves, theme colours only, links, pictures, reset, the page\nhe edited before the split, the page with Files turned off, and (after James's first login) Brett's admin login and password reset, the login slow-down,\nfiles on disk, the storage cap, a real backup restore and James's hub as its own app (no Dev Console application menu, assets, plugins or settings; its own settings interface with a tab per installed plugin and no admin password).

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
_d = _sp.run(["node", str(HERE / "install.mjs"), "--james-web", "--no-cache", "--dry-run"], capture_output=True, text=True, cwd=REPO, timeout=60,
             env={**os.environ, "JAMES_ENV_FILE": "/nonexistent/james.env"})
check(_d.returncode == 0 and "--env-file /nonexistent/james.env build --no-cache --pull" in _d.stderr
      and "--env-file /nonexistent/james.env up -d --force-recreate" in _d.stderr
      and _d.stderr.index("build --no-cache") < _d.stderr.index("up -d --force-recreate"),
      "install.mjs --james-web --no-cache builds the pages image from nothing first, then starts both containers again")

# ── James's hub is its own app (assets/james-app.json, hub-app@1): no Dev Console application menu ───────────────────
print("james's hub is its own app")
_app = json.loads((HERE / "assets" / "james-app.json").read_text(encoding="utf-8"))
_menu = _app["appMenu"]["asset"]
check(_app["$axf"] == "hub-app@1" and _app["id"] == "axhub-james-web", "the app config names James's pages container as its own app")
check(_app["appMenu"]["show"] is False and _app["appMenu"]["contributions"] is False, "no application menu bar and no plugin's application-menu items")
check(_menu["type"] == "app-menu" and _menu["id"] != "default-console-web-appmenu" and _menu["data"]["menus"] == [], "its application menu is its own asset, with no menus and no items")
check(_app["navMenu"] == "kept" and _app["contextMenu"]["own"] is True, "the nav menu stays, and the right-click (long-press) menu is the app's own")
check(_app["console"] is None and all(x not in json.dumps(_app).lower() for x in ("console.amberxai.com", "axhub.amberxai.com", "nav:", "settings.open")),
      "nothing in it points at Brett's console or opens one of its screens")
check(_app["admin"]["panel"] == "mcplanding.admin-home" and 'data-axf-target="panel:mcplanding.admin-home"' in (WEB / "adminLog.tsx").read_text()
      and "if (step === 'admin') return <AdminHome done={check} />;" in (WEB / "landing.tsx").read_text(), "Brett's admin panel is where the admin sign-in lands, on the landing page (no settings tab needed)")
check("      AXF_HUB_APP: james-app\n" in _c, "James's pages container names that app config")
# the open route the page reads it from: the config in James's container, null in Brett's console
_dapp = FastAPI()
_dapp.include_router(landing_pkg.device_router, prefix="/api/plugins/hub-landing/device")
_dc = TestClient(_dapp)
os.environ.pop("AXF_HUB_APP", None)
check(_dc.get("/api/plugins/hub-landing/device/app").json() == {"app": None}, "a console with no app config (Brett's) answers null and stays the Dev Console")
os.environ["AXF_HUB_APP"] = "james-app"
_r = _dc.get("/api/plugins/hub-landing/device/app")
check(_r.status_code == 200 and _r.json()["app"] == _app and _r.headers["cache-control"] == "no-store", "James's container hands the page its app config, with no token and no session")
for _bad in ("../plugin", "james-hub.compose", "nope", "JAMES-APP"):
    os.environ["AXF_HUB_APP"] = _bad
    check(_dc.get("/api/plugins/hub-landing/device/app").json() == {"app": None}, f"a name that is not an app config in assets/ ({_bad}) is no app, never another file")
os.environ.pop("AXF_HUB_APP", None)
# the web side, read the way CI reads it
_appts = (WEB / "app.ts").read_text()
check("startHubApp(rt)" in (WEB / "index.tsx").read_text() and "'/api/plugins/hub-landing/device/app'" in _appts, "the plugin asks which app it is when it starts")
check("for (const c of rt.appMenuContributed()) rt.removeAppMenuItems(c.id)" in _appts and "rt.subscribe(hold)" in _appts,
      "every plugin's application-menu items are taken off, also ones added later")
check("rt.registry.register(menu, 'app', 'hub-landing')" in _appts and "['app-menu'] = menu.id" in _appts and "rt.swapAll({ 'app-menu': menu.id })" in _appts,
      "the app's own application menu is its default and its pick, so the Dev Console's is never the one in use")
check("picks < MAX_PICKS" in _appts, "putting it back is capped, so it can never loop")
check("APP_ATTR = 'data-axp-hub-app'" in _appts and ":root[data-axp-hub-app] .fx-frame > .fx-frame__menubar { display: none }" in css and "import './shell.css'" in _appts,
      "no application menu bar on any page of James's app, launcher or not")
check("nav-menu" not in _appts and "context-menu" not in _appts and "removeContextItems" not in _appts and "removeNavSection" not in _appts,
      "app.ts itself only takes the application menu off (the rest of James's app is jamesContextMenu.tsx)")
check("if (!app) " not in _appts and "if (app) applyHubApp(rt, app)" in _appts, "with no app config nothing is changed: Brett's console keeps its application menu")
# the installer refuses to bring the pages up as the Dev Console
_js = ("import { jamesAppProblem, JAMES_APP } from " + json.dumps((HERE / "install.mjs").as_uri()) + ";"
       "import { writeFileSync, mkdtempSync } from 'node:fs'; import { join } from 'node:path'; import { tmpdir } from 'node:os';"
       "const d = mkdtempSync(join(tmpdir(), 'hub-app-')); const bad = join(d, 'bad.json'); const yml = join(d, 'c.yml');"
       "writeFileSync(bad, JSON.stringify({ $axf: 'hub-app@1', appMenu: { show: true, contributions: false, asset: { data: { menus: [] } } } })); writeFileSync(yml, 'services:\\n');"
       "console.log(JSON.stringify({ name: JAMES_APP, ok: jamesAppProblem(), menu: !!jamesAppProblem({ appFile: bad }), missing: !!jamesAppProblem({ appFile: join(d, 'none.json') }), compose: !!jamesAppProblem({ compose: yml }) }));")
_d = _sp.run(["node", "--input-type=module", "-e", _js], capture_output=True, text=True, cwd=REPO, timeout=60)
check(_d.returncode == 0 and json.loads(_d.stdout) == {"name": "james-app", "ok": "", "menu": True, "missing": True, "compose": True},
      "install.mjs --james-web stops when the app config is missing, has an application menu, or the compose file doesn't name it")

# ── James's app uses none of the Dev Console's assets (Brett, Dec 20 2026): no banner, widgets or toolbar, its own ──
# ── right-click menu and its own look ──────────────────────────────────────────────────────────────────────────────
print("james's app uses none of the dev console's assets")
_jx = (WEB / "jamesContextMenu.tsx").read_text()
_jcss = (WEB / "james.css").read_text()
_idx = (WEB / "index.tsx").read_text()
_ctx = _app["contextMenu"]["asset"]
_look = _app["look"]
_las = {(a["type"], a["id"]): a for a in _look["assets"]}
check(_app["banner"] == {"show": False, "plugins": False} and _app["widgets"] is False and _app["toolbar"] == {"show": False},
      "the app config switches the top banner, plugin banners, widgets and the toolbar off")
check(set(_app["hidden"]) == {"app-menu", "toolbar", "context-menu", "banner"}, "the Dev Console's application menu, toolbar, context menu and banner are hidden slots of the app")
check(_ctx["type"] == "context-menu" and _ctx["id"] == "james-hub-context" and _ctx["data"]["contributions"] is False and _ctx["data"]["search"] is False,
      "its right-click menu is its own asset: no plugin contributions, no search of the console")


def _actions_items(items):
    for i in items:
        yield i
        if i.get("items"):
            yield from _actions_items(i["items"])


def _actions(items):
    for i in items:
        if i.get("items"):
            yield from _actions(i["items"])
        elif i.get("action"):
            yield i["action"]


_acts = sorted({a for t in _ctx["data"]["targets"].values() for a in _actions(t)})
# every item is a command of one of James's own plugins (or, for a banner item, a press on that item's own button)
_OWNER = {"mcplanding.": "hub-landing", "mcpdesktop.": "hub-landing", "mcpshell.": "hub-landing", "mcpfiles.": "hub-files", "mcpgallery.": "hub-gallery", "mcpshare.": "hub-gallery"}
_owner = lambda a: next((f for pre, f in _OWNER.items() if a.startswith(pre)), None)  # noqa: E731
_banner_acts = [a for a in _acts if a.startswith("control.press:")]
check(_acts and all(_owner(a) or a.startswith("control.press:button:hubbanner-") for a in _acts),
      "every item of the menu is an action of James's own plugins (landing page, desktop, shell, files, gallery, banner): nothing of the Dev Console")
_reg_of = {f: "".join(x.read_text() for x in sorted((HERE.parent / f / "web").glob("*.ts*"))) for f in set(_OWNER.values())}
check(all(f"rt.actions.register('{a.split(':')[0]}'" in _reg_of[_owner(a)] for a in _acts if _owner(a)),
      "every item runs a registered command of the plugin that owns it (voice, REST and MCP reach the same ones)")
_bsrc = (HERE.parent / "hub-banner" / "web" / "banner.tsx").read_text()
check(sorted(_banner_acts) == ["control.press:button:hubbanner-dismiss-{slug}", "control.press:button:hubbanner-fix-{slug}"]
      and "id={`hubbanner-fix-${slug(item.id)}`}" in _bsrc and "id={`hubbanner-dismiss-${slug(item.id)}`}" in _bsrc,
      "a banner item's Fix / Open and Dismiss press that item's own framework buttons (console-control press, a voice command too)")
_reg = "".join((WEB / f).read_text() for f in ("landing.tsx", "desktop.tsx", "shell.tsx"))
check(set(_ctx["data"]["targets"]) == {"default", "landing", "desktop", "shell", "file", "media", "album", "viewer", "icon", "banner", "files-page", "gallery-page", "shares-page"}
      and all(f"[LAUNCHER_ATTR]: '{t}'" in _reg for t in ("landing", "desktop", "shell")),
      "each kind of spot has its own items: a file, a photo or video, an album, the viewer, a desktop icon, a banner item, each page and each launcher")
check(all(i.get("items") for i in _ctx["data"]["targets"]["default"]) and any(i.get("items") for i in _ctx["data"]["targets"]["album"]) and any(i.get("items") for i in _ctx["data"]["targets"]["gallery-page"]),
      "related items are grouped in submenus (Open, Start screen, an album's Move, the gallery's Show)")
_icons_src = (REPO / "apps" / "console-web" / "src" / "axf" / "react" / "components" / "Icon.tsx").read_text()
check(all(_re.search(rf"^\s*'?{_re.escape(i['icon'])}'?\s*:", _icons_src, _re.M) for t in _ctx["data"]["targets"].values() for i in _actions_items(t)),
      "every item's icon is one the framework draws")
# its own look: a skin with a light and a dark colour theme, a style theme and a layout, made for this app only
_skin = _las[("skin", _look["skin"])]["data"]
_fw = REPO / "framework" / "assets"
_cw = REPO / "apps" / "console-web" / "src"
for (_t, _i), _a in list(_las.items()) + [(("context-menu", _ctx["id"]), _ctx)]:
    check(_a["$axf"] == "asset@1" and "james" in _a["tags"] and not any((d / _t / f"{_i}.json").exists() for d in (_fw, _cw / "assets", _cw / "axf" / "assets")),
          f"{_t}/{_i} is a new asset made for James's app only (not one the framework or the Dev Console ships)")
check(("color-theme", _skin["colorThemes"]["light"]) in _las and ("color-theme", _skin["colorThemes"]["dark"]) in _las
      and _las[("color-theme", _skin["colorThemes"]["light"])]["data"]["scheme"] == "light" and _las[("color-theme", _skin["colorThemes"]["dark"])]["data"]["scheme"] == "dark",
      "the skin ships a light and a dark colour theme of its own")
check(("style-theme", _skin["styleTheme"]) in _las and ("layout", _skin["layoutTheme"]) in _las and _skin["assets"] == {"app-menu": _menu["id"], "context-menu": _ctx["id"]},
      "the skin's style, layout, application menu and right-click menu are the app's own assets, and it names no banner, toolbar or widget")
check(_skin["extras"]["hidden"] == {"banner": True, "toolbar": True, "app-menu": True, "context-menu": True}, "the skin hides the banner, the toolbar, the application menu and the Dev Console's context menu")
_lay = _las[("layout", _skin["layoutTheme"])]["data"]
check(_lay["showMenubar"] is False and _lay["showToolbar"] is False and _lay["showStatusbar"] is False and _lay["inspector"] == "none", "its layout has no menu bar, no toolbar, no status bar and no side panel")
check(all((t, i) in _las or (t, i) == ("context-menu", _ctx["id"]) for t, i in _look["defaults"].items()), "every default of the look is one of the app's own assets")


def _lum(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    c = [x / 12.92 if x <= 0.03928 else ((x + 0.055) / 1.055) ** 2.4 for x in c]
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]


def _ratio(a, b):
    la, lb = sorted((_lum(a), _lum(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)


_need = {"bg", "surface", "surface2", "surface3", "text", "muted", "border", "accent", "accentText", "accentSoft", "danger", "success", "warning", "info", "focus", "shadow"}
for _mode in ("light", "dark"):
    _tk = _las[("color-theme", _skin["colorThemes"][_mode])]["data"]["tokens"]
    check(set(_tk) == _need, f"the {_mode} colour theme carries the full token set")
    check(all(_ratio(_tk[f], _tk[b]) >= 4.5 for f in ("text", "muted", "danger", "success", "warning", "info") for b in ("bg", "surface")) and _ratio(_tk["accentText"], _tk["accent"]) >= 4.5,
          f"every text colour of the {_mode} theme reads at WCAG AA on the background and the surface")
# the framework's own validator takes every one of them (the same check the registry runs when the page registers them)
_js = ("import { validateAsset } from " + json.dumps((REPO / "framework" / "cli" / "build-engine.mjs").as_uri()) + ";"
       "import { readFileSync } from 'node:fs';"
       "const app = JSON.parse(readFileSync(" + json.dumps(str(HERE / "assets" / "james-app.json")) + ", 'utf8'));"
       "const bad = [app.appMenu.asset, app.contextMenu.asset, ...app.look.assets].map((a) => [a.type + '/' + a.id, validateAsset(a)]).filter(([, r]) => !r.ok);"
       "console.log(JSON.stringify(bad));")
_d = _sp.run(["node", "--input-type=module", "-e", _js], capture_output=True, text=True, cwd=REPO, timeout=60)
check(_d.returncode == 0 and json.loads(_d.stdout) == [], "every asset of James's app is a valid asset@1 of its type")
# the web side: applied only on a page app.ts marked as James's app, from the same app config
check("import jamesApp from '../assets/james-app.json'" in _jx and "root.getAttribute(APP_ATTR) !== jamesApp.id" in _jx and "startHubApp(rt); startJamesApp(rt);" in _idx,
      "the page applies it only once it is marked as James's app (never in Brett's console)")
check("rt.detachFromHost(host, `${w.type}:${w.id}`)" in _jx and "WIDGET_HOSTS = ['banner', 'toolbar']" in _jx and "rt.subscribe(hold)" in _jx,
      "every widget a plugin attaches to the banner or the toolbar is taken off, also ones attached later")
check("manifest.hidden = [...new Set([...(manifest.hidden ?? []), ...jamesApp.hidden])]" in _jx and "rt.setSlotHidden(t as AssetType, true)" in _jx,
      "the banner, toolbar, application menu and the Dev Console's context menu are hidden by the app's own default, and a saved choice to show one is put back")
check("rt.registry.register(a, 'app', 'hub-landing')" in _jx and "defaults[t] = id" in _jx and "rt.useSkin(true, skin)" in _jx and "rt.swapAll(back)" in _jx,
      "its own skin, themes, style and layout are registered, are its defaults and its picks: a Dev Console skin or asset picked instead is put back")
check(all(f"{n} < MAX_FIXES" in _jx for n in ("skins", "picks", "hides")) and "detaches >= MAX_DETACHES" in _jx, "putting things back is capped, so it can never loop")
check("document.addEventListener('contextmenu', onCtx, true)" in _jx and "e.stopPropagation();" in _jx and "interaction.longPressMs" in _jx,
      "right-click and long-press open James's menu only: the click never reaches the Dev Console's menu or a plugin's")
check("rt.contributedContext" not in _jx and "contextExtras" not in _jx and "useAsset" not in _jx and "ContextMenuHost" not in _jx,
      "the menu reads only the app's own asset: no plugin contributions, no Dev Console extras")
_jsp = (WEB / "jamesSpots.ts").read_text()
check("if (!ctx.known.has(name)) return false;" in _jsp and "return ctx.pages.has(args.join(':'));" in _jsp and "return args[0] !== spot.launcher;" in _jsp,
      "only items that work on what was clicked are listed (no unregistered action, no page that is off, not the start screen already showing)")
# clicking each kind of spot (spots-check.mts: a page drawn the way the real ones are) shows only its own actions
print("james's right-click menu shows only what works at the spot clicked")
import shutil as _shutil  # noqa: E402
_npx = _shutil.which("npx")
_r = _sp.run([_npx, "-y", "tsx", str(HERE / "spots-check.mts")], capture_output=True, text=True, cwd=REPO, timeout=300) if _npx else None
_sc = json.loads(_r.stdout) if _r and _r.returncode == 0 else {}
check(bool(_sc), "the spot check runs" + ("" if _sc else f": {(_r.stderr if _r else 'no npx')[-400:]}"))
_on = _sc.get("on", {})
_its = lambda k, m=_on: m.get(k, {}).get("items", [])  # noqa: E731
_acts_at = lambda k, m=_on: [x.split(" = ")[1].split(" (")[0] for x in _its(k, m) if " = " in x]  # noqa: E731
_THINGS = {"file": "mcpfiles.file-", "photo": "mcpgallery.", "video": "mcpgallery.", "viewer": "mcpgallery.", "private-photo": "mcpgallery.", "album": "mcpgallery.",
           "private-album": "mcpgallery.", "desk-icon": "mcpdesktop.", "dock-icon": "mcpdesktop.", "editing-icon": "mcpdesktop.", "banner-broken": "control.press:button:hubbanner-",
           "banner-new": "control.press:button:hubbanner-", "banner-plain": "control.press:button:hubbanner-"}
check(all(_acts_at(k) and all(a.startswith(pre) for a in _acts_at(k)) and "|" not in _its(k) and not any(x.endswith(">") and x.startswith(("Open>", "Start screen>")) for x in _its(k)) for k, pre in _THINGS.items()),
      "on a thing (a file, a photo or video, an album, the viewer, a desktop icon, a banner item) the menu is that thing's actions only: no page items, no Open or Start screen")
check(_acts_at("file") == ["mcpfiles.file-download:report: final.pdf", "mcpfiles.file-delete:report: final.pdf"] and "Delete = mcpfiles.file-delete:report: final.pdf (asks)" in _its("file"),
      "on a file: Download and Delete for that very file (its full name, a colon included), and Delete asks first")
check(_acts_at("photo") == ["mcpgallery.view:beach.jpg", "mcpgallery.share-file:beach.jpg", "mcpgallery.select"] and _acts_at("video")[0] == "mcpgallery.view:party.mp4"
      and _acts_at("private-photo") == ["mcpgallery.view:secret.jpg", "mcpgallery.select"],
      "on a photo or video: its gallery actions; in a private album there is no Share link (it can't run there)")
check(_acts_at("viewer") == ["mcpgallery.previous", "mcpgallery.next", "mcpgallery.share-file:beach.jpg", "mcpgallery.close-viewer"],
      "in the full-screen viewer: previous, next, share and close for the one on screen")
check("mcpgallery.share-album:Summer" in _acts_at("album") and not any("share" in a for a in _acts_at("private-album")) and "  Earlier in the list = mcpgallery.album-earlier:Summer" in _its("album"),
      "on an album: open, share (not a private one), move in a submenu, delete")
check(_acts_at("desk-icon") == ["mcpdesktop.launch:files", "mcpdesktop.pin:files", "mcpdesktop.edit-icon:files", "mcpdesktop.remove:files"]
      and "mcpdesktop.unpin:photos" in _acts_at("dock-icon") and "mcpdesktop.pin:photos" not in _acts_at("dock-icon") and _acts_at("editing-icon") == ["mcpdesktop.edit-icon:videos"],
      "on a desktop icon: open, pin or unpin (whichever it isn't), edit, remove; while editing only Edit this icon")
check(_its("banner-broken") == ["Try again = control.press:button:hubbanner-fix-hub-banner-server", "Dismiss = control.press:button:hubbanner-dismiss-hub-banner-server"]
      and _its("banner-new")[0].startswith("Open = ") and _acts_at("banner-plain") == ["control.press:button:hubbanner-dismiss-hub-banner-storage"],
      "on a banner item: its own Fix / Try again / Open (named as its button) and Dismiss; an item with no fix offers Dismiss only")
check(_on.get("banner-gap", {}).get("target") == "default" and _on.get("nowhere", {}).get("target") == "default", "between banner items and on nothing in particular, the app-wide items only")
check(_acts_at("files-page")[:2] == ["mcpfiles.upload", "mcpfiles.refresh"] and "|" in _its("files-page") and "Open>" in _its("files-page")
      and "mcpgallery.albums" in _acts_at("gallery-album") and "mcpgallery.new-album" not in _acts_at("gallery-album") and "mcpgallery.new-album" in _acts_at("gallery-albums") and "mcpgallery.albums" not in _acts_at("gallery-albums")
      and _acts_at("shell")[:2] == ["mcpshell.menu", "mcpshell.where"] and _acts_at("desktop")[0] == "mcpdesktop.edit" and _acts_at("landing")[0] == "mcplanding.edit",
      "on empty space: the page's own actions (Files, Gallery with an album open or the album list, shell, desktop, landing page), then his pages and his start screen")
check("mcpdesktop.home:desktop" not in _acts_at("desktop") and "mcpdesktop.home:landing" not in _acts_at("landing") and "mcpdesktop.home:shell" not in _acts_at("shell"),
      "the start screen already showing is not offered")
_off = _sc.get("filesOff", {})
_goff = _sc.get("galleryOff", {})
check(_its("file", _off) == [] and not any(a.startswith("mcpfiles.") or a == "mcpshell.go:files" for k in _off for a in _acts_at(k, _off)),
      "the Files plugin off takes its items with it: nothing on a file, no Files actions or Files page anywhere")
check(all(_its(k, _goff) == [] for k in ("photo", "video", "viewer", "album")) and not any(a.startswith("mcpgallery.") for k in _goff for a in _acts_at(k, _goff)),
      "the Gallery plugin off takes its items with it")
_menu_tsx = (WEB / "jamesContextMenu.tsx").read_text()
check("spot: spotAt(t)" in _menu_tsx and "menuForSpot(CTX_DATA.targets, spot, { known, pages })" in _menu_tsx and "rt.confirmDelete()" in _menu_tsx and f"rt.actions.register(ASK_ACTION" in _menu_tsx,
      "the page's menu reads the spot under the pointer and the same menu; a delete asks first when the behaviour theme says deletes ask")
check("rt.actions.register('mcpdesktop.edit-icon'" in _reg and "[DESK_ICON_ATTR]: x.id, [DESK_EDITING_ATTR]: editing ? 'yes' : 'no'" in _reg,
      "a desktop icon says which icon it is and whether the desktop is being edited; Edit this icon is a command too")
check("<MenuList items={items}" in _jx and 'className="fx-ctx fx-popover"' in _jx, "the menu is drawn with the framework's menu list in the engine's context-menu box")
check("if (!on || !box) return null;" in _jx and "if (!on) return;" in _jx, "outside James's app the menu draws nothing and listens to nothing")
check("slots: { [JAMES_CTX_SLOT]: [{ id: 'hub-landing.james-context'" in _idx, "the menu is a contribution of this plugin (a slot), so turning the plugin off takes it away")
for _sel, _what in ((".fx-frame > .fx-banner", "top banner"), (".fx-frame > .fx-frame-banners", "plugin banners"), (".fx-shell > .fx-region--toolbar", "toolbar"), (".fx-ctx:not([data-axp-hub-ctx])", "Dev Console context menu")):
    check(f":root[data-axp-hub-app] {_sel}" in _jcss, f"no {_what} on any page of James's app, whatever a saved choice says")
check("import './james.css'" in _jx and not _re.search(r"\d+(px|rem|em)\b|#[0-9a-fA-F]{3,8}\b|var\(", _jcss) and set(_re.findall(r"\{([^}]*)\}", _jcss)) == {" display: none "},
      "james.css only hides: no sizes, no colours, no restyled control")
# the installer refuses to bring the pages up with any of the Dev Console's chrome
_js = ("import { jamesAppProblem, JAMES_APP_FILE } from " + json.dumps((HERE / "install.mjs").as_uri()) + ";"
       "import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'; import { join } from 'node:path'; import { tmpdir } from 'node:os';"
       "const d = mkdtempSync(join(tmpdir(), 'hub-app-')); const good = () => JSON.parse(readFileSync(JAMES_APP_FILE, 'utf8')); let n = 0;"
       "const bad = (edit) => { const a = good(); edit(a); const f = join(d, `${n++}.json`); writeFileSync(f, JSON.stringify(a)); return !!jamesAppProblem({ appFile: f }); };"
       "console.log(JSON.stringify({ ok: jamesAppProblem(),"
       " banner: bad((a) => { a.banner.show = true; }), plugins: bad((a) => { a.banner.plugins = true; }), widgets: bad((a) => { a.widgets = true; }), toolbar: bad((a) => { a.toolbar.show = true; }),"
       " kept: bad((a) => { a.contextMenu = 'kept'; }), contributions: bad((a) => { a.contextMenu.asset.data.contributions = true; }), search: bad((a) => { a.contextMenu.asset.data.search = 'Search anywhere'; }),"
       " noLook: bad((a) => { delete a.look; }), oneTheme: bad((a) => { a.look.assets = a.look.assets.filter((x) => x.id !== 'james-hub-day'); }),"
       " consoleTheme: bad((a) => { a.look.defaults['color-theme'] = 'hub-night'; }), shown: bad((a) => { a.hidden = ['app-menu']; }) }));")
_d = _sp.run(["node", "--input-type=module", "-e", _js], capture_output=True, text=True, cwd=REPO, timeout=60)
_res = json.loads(_d.stdout) if _d.returncode == 0 else {}
check(_res.pop("ok", None) == "" and len(_res) == 11 and all(_res.values()),
      "install.mjs --james-web stops when the app config shows a banner, widgets or a toolbar, keeps the Dev Console's context menu, or has no look of its own")
check("no application menu, banner, widgets or toolbar; its own look, right-click menu and settings; no Dev Console plugin" in (HERE / "install.mjs").read_text(), "the installer says what the pages run as")

# ── James's app runs no Dev Console plugin and none of its settings interface (Brett, Dec 20 2026) ─────────────────
print("james's app has only its own plugins and its own settings")
_own = _app["plugins"]["own"]
check(_app["plugins"]["others"] is False and _own == ["hub-landing", "hub-files", "hub-gallery", "hub-chatgpt", "hub-themes", "hub-banner", "hub-widgets", "hub-amber", "mcp-client"],
      "the app config names James's own plugins (landing / desktop / shell, files, gallery, ChatGPT setup, themes, banner, widgets, Follow Amber, change password) and switches every other one off")
check(all((HERE.parent / f / "plugin.json").exists() for f in _own), "every one of them is a plugin in the image")
_views = {v for f in _own for v in json.loads((HERE.parent / f / "plugin.json").read_text())["provides"] if v.startswith("view:")}
check({"view:mcp-landing", "view:mcp-files", "view:mcp-gallery", "view:mcp-shares", "view:mcp-chatgpt", "view:mcp-account"} <= _views,
      "his landing page, files, gallery, share links, ChatGPT setup and change password are all pages of those plugins")
# the container switches the others off: the console's own switch, driven by the app config
import console_context as _cx  # noqa: E402
_acfg = sys.modules["axf_console_plugins.hub_landing.app_config"]
_all = sorted(d.name for d in HERE.parent.iterdir() if (d / "plugin.json").exists() and not d.name.startswith("_"))
_state = {f: True for f in _all}
_logs: list[str] = []
_was = (_cx.PLUGINS, _cx.plugin_enabled, _cx.set_plugin_enabled, _cx.log)
_cx.PLUGINS = {f: {"folder": f} for f in _all}
_cx.plugin_enabled = lambda f: _state.get(f, False)
_cx.set_plugin_enabled = lambda f, on: _state.__setitem__(f, bool(on))
_cx.log = lambda ch, text, *a, **k: _logs.append(text)
check(len(_all) > len(_own) and all(x in _all for x in ("build-studio", "theme-manager", "console-terminal", "phone-connect", "plugin-manager", "skin-gallery")),
      "the image holds the Dev Console's plugins too (Build Studio, skins, assets, terminal, Phone Connect and the rest)")
os.environ.pop("AXF_HUB_APP", None)
check(_dc.get("/api/plugins/hub-landing/device/app").json() == {"app": None} and all(_state.values()), "Brett's console (no app config) switches nothing off: every plugin stays as it is")
check(_acfg.hold_plugins(None) is None and _acfg.hold_plugins({**_app, "plugins": {"own": _own, "others": True}}) is None and all(_state.values()),
      "an app config that doesn't limit plugins touches none")
os.environ["AXF_HUB_APP"] = "james-app"
_r = _dc.get("/api/plugins/hub-landing/device/app").json()
check(sorted(f for f, on in _state.items() if on) == sorted(_own), "in James's container the plugin list shows only his own hub plugins switched on")
check(_r["plugins"]["on"] == _own and sorted(_r["plugins"]["switchedOff"]) == sorted(set(_all) - set(_own)) and _r["app"] == _app,
      "the container says which plugins run and which Dev Console plugins it switched off just now")
check(len(_logs) == 1 and "switched off" in _logs[0] and "build-studio" in _logs[0], "it is logged once, in plain words")
_r = _dc.get("/api/plugins/hub-landing/device/app").json()
check(_r["plugins"] == {"on": _own, "switchedOff": []} and len(_logs) == 1, "asked again, nothing more is switched (and nothing logged)")
_state["build-studio"] = True
_state["hub-gallery"] = False
_r = _dc.get("/api/plugins/hub-landing/device/app").json()
check(_r["plugins"]["switchedOff"] == ["build-studio"] and _state["build-studio"] is False, "a Dev Console plugin switched on again is switched off the next time a page opens")
check("hub-gallery" not in _r["plugins"]["on"] and _state["hub-gallery"] is False, "one of his own that he switched off stays off (nothing is switched on for him)")
_state["hub-gallery"] = True
# the real plugin routes: a plugin that is off answers 404 like any plugin that is off, his own keep working
_guard = FastAPI()
def _on(folder):  # the console's own guard (main.py _plugin_guard)
    def dep():
        if not _cx.plugin_enabled(folder):
            raise __import__("fastapi").HTTPException(404, f"plugin {folder} is disabled")
    return dep
from fastapi import Depends as _Dep  # noqa: E402
_other = sorted(set(_all) - set(_own))[0]  # any Dev Console plugin
_guard.include_router(files_pkg.router, prefix="/g/files", dependencies=[_Dep(_on(_own[1]))])
_guard.include_router(landing_pkg.router, prefix="/api/plugins/hub-landing", dependencies=[_Dep(_on("hub-landing"))])
_guard.include_router(landing_pkg.device_router, prefix="/api/plugins/hub-landing/device", dependencies=[_Dep(_on("hub-landing"))])
_gr = __import__("fastapi").APIRouter()
_gr.add_api_route("/builds", lambda: {"ok": True})
_guard.include_router(_gr, prefix="/g/other", dependencies=[_Dep(_on(_other))])
_gc = TestClient(_guard)
check(_state[_other] is False and _gc.get("/g/other/builds").status_code == 404, "a Dev Console plugin's routes (so its commands and data) are gone in James's container")
check(_gc.get("/g/files/files").status_code == 200 and _gc.get("/api/plugins/hub-landing/landing").status_code == 200, "his files and his landing page still answer")
check(_gc.get("/api/plugins/hub-landing/landing/admin").status_code == 200 and _gc.post("/api/plugins/hub-landing/device/wall/login", data={}).status_code != 404,
      "the admin login and the sign-in wall still answer")
_cx.PLUGINS, _cx.plugin_enabled, _cx.set_plugin_enabled, _cx.log = _was
os.environ.pop("AXF_HUB_APP", None)
# its own settings interface (Brett, Dec 20 2026: "Build its own settings interface with stuff that's only relative to his
# app. But the settings interface will have a section for plugins that has a tab for every plugin."), none of the Dev Console's
_st = _app["settings"]
_sa = _las[("settings", _st["asset"])]
check(_st["console"] is False and _st["tab"]["id"] == "james-hub" and _look["defaults"]["settings"] == _st["asset"] and _sa["data"]["builtFor"] == "app",
      "the app config carries the app's own settings: its own tab, its own settings asset (built for the app's settings page) as the default, no Dev Console settings")
check(_sa["data"].get("levels") is True and _sa["data"].get("defaultLevel") == "simple" and _sa["data"]["levelOf"] == {} and _sa["data"]["hide"] == [],
      "its settings asset turns the level toolbar on (Simple / Basic / Developer / Administrator), and everything of his shows at Simple")
_tabs_everywhere = {"appearance", "plugins", "general", "hub-landing", "theme-manager", "console"}
_sp_ = _st["plugins"]
# the only colours in his settings are his own Themes plugin's tab (hub-themes), never the Dev Console's pickers
_st_but_themes = {**_st, "plugins": {**_st["plugins"], "tabs": {f: t for f, t in _st["plugins"]["tabs"].items() if f != "hub-themes"}}}
check(_st["tab"]["id"] not in _tabs_everywhere and _sp_["tab"]["id"] not in _tabs_everywhere and all(x not in json.dumps(_st_but_themes).lower() for x in ("theme", "appearance", "skin", "console.amberxai")),
      "its tab and its Plugins section are not the Dev Console's and name no theme, appearance or skin (but his own Themes plugin's tab)")
_tt = _st["plugins"]["tabs"]["hub-themes"]
check(_tt["from"] == "hub-themes" and _tt["panels"] == ["hub-themes.picker"] and "open" not in _tt,
      "his Themes tab takes only the plugin's colour theme picker (no install and uninstall, no Dev Console theme manager)")
_lf = _app["look"]["from"]
check(list(_lf) == ["color-theme"] and _lf["color-theme"]["plugins"] == ["hub-themes"] and _lf["color-theme"]["tag"] == "app:axhub-james-web",
      "the app takes only colour themes from its own plugins: tagged for his app, from the Themes plugin")
check(sorted(_sp_["tabs"]) == sorted(_own) and all(t["label"] and t["icon"] and t["about"] and t["from"] and isinstance(t["panels"], list) for t in _sp_["tabs"].values()),
      "the Plugins section names one tab for every one of his plugins (what it is called, what it is for), and no other")
# the plugin sections it takes are real ones, and none is Brett's (admin login and password, backups, deploy, install)
_web_of = {f: "".join(x.read_text() for x in sorted((HERE.parent / f / "web").glob("*.tsx"))) for f in _own}
_named = [(f, pid) for f, t in _sp_["tabs"].items() for pid in t["panels"]]
check(all(f"id: '{pid}'" in _web_of[f] for f, pid in _named), "every plugin section named for James is a section that plugin really has")
_not_his = ("admin", "lifecycle", "backup", "hub-landing.james", "storage", "servers")
check(_named == [("hub-themes", "hub-themes.picker"), ("hub-banner", "hub-banner.settings"), ("hub-widgets", "hub-widgets.settings"), ("hub-amber", "hub-amber.settings"), ("mcp-client", "mcp-client.account")] and not any(x in pid for _, pid in _named for x in _not_his),
      "the only plugin sections taken are his colour theme picker, his banner's, widgets' and Follow Amber's settings and his own change-password form: no admin login or admin password, no backups, no install or uninstall")
check(all(not t.get("open") or t["open"].split(":")[0] in ("mcplanding.edit", "mcpshell.go") for t in _sp_["tabs"].values()) and "admin" not in json.dumps([_st["tab"], _sp_["tab"], _sp_["tabs"]]).lower(),
      "a plugin tab's button runs one of James's own commands, and nothing James reads there says admin")
_js_ = (WEB / "jamesSettings.tsx").read_text()
_idx = (WEB / "index.tsx").read_text()
check("startJamesApp(rt); startJamesSettings(rt); }" in _idx and "root.getAttribute(APP_ATTR) === jamesApp.id" in _js_ and "import jamesApp from '../assets/james-app.json'" in _js_,
      "the page applies it only once it is marked as James's app (never in Brett's console)")
check("removeGroup" not in _js_ and "settings.clear(" not in _js_ and _js_.count("settings.set(") == 1 and "rt.settings.set(LAST_TAB, tab)" in _js_,
      "only the interface goes: no engine default is changed (the one value written is which tab the settings last showed)")
check("post(" not in _js_ and "/enabled" not in _js_ and "adminLog" not in _js_.split("*/", 1)[1] and "AdminPanel" not in _js_ and "LandingSettingsPanel" not in _js_,
      "his settings switch no plugin on or off and draw nothing of the admin login or of the console's landing-page settings")
check("reloads >= MAX_RELOADS" in _js_ and "globalThis.dispatchEvent(new Event(PLUGINS_CHANGED))" in _js_ and "await fetch(APP_URL" in _js_,
      "a page that started with a Dev Console plugin installed has the container switch them off and reads the list again, once")
check(not _re.search(r"style=|\d+(px|rem|em)\b|#[0-9a-fA-F]{3,8}\b|var\(|<button|<input|<select", _js_), "its settings are framework controls and engine classes only: no sizes, colours or raw controls")
check(all(f'id="{b}"' in _js_ for b in ("mcpjames-edit-landing", "mcpjames-edit-desktop")) and "id={`mcpjames-plugin-${p.folder}`}" in _js_ and "id={`mcpjames-plugin-open-${folder}`}" in _js_
      and all(f"'{a}'" in (WEB / "landing.tsx").read_text() + (WEB / "desktop.tsx").read_text() + (WEB / "shell.tsx").read_text() for a in ("mcplanding.edit", "mcpdesktop.edit", "mcpshell.go")),
      "every button in his settings has an id and runs a registered command (also by voice, REST and MCP)")
# the real thing: jamesSettings.tsx itself, run over the framework's own settings registry (bundled with the console's
# esbuild; only what draws is stubbed), on a registry filled the way Brett's console fills it
_harness = r"""import { build } from 'esbuild';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const web = resolve('plugins/hub-landing/web');
const core = resolve('src/axf/core');
const virtual = {
  entry: `export * from ${JSON.stringify(join(web, 'jamesSettings.tsx'))}; export { SettingsRegistry } from ${JSON.stringify(join(core, 'settings.ts'))}; export { validateAsset } from ${JSON.stringify(join(core, 'validate.ts'))}; export { normalizeSettingsUi } from ${JSON.stringify(join(core, 'engines/settingsui.ts'))};`,
  '@console/axf/core': `export { SETTINGS_ALL_DIALOG } from ${JSON.stringify(join(core, 'engines/settingsopen.ts'))};`,
  '@console/axf/react': 'export const Button = () => null; export const Note = () => null; export const useRuntime = () => globalThis.__rt;',
  '@console/emptyState': 'export const LoadingSkeleton = () => null;',
  '@console/plugins': "export const PLUGINS_CHANGED = 'axf:plugins-changed'; export const fetchPluginStatus = async () => globalThis.__status;",
  './app': "export const APP_ATTR = 'data-axp-hub-app';",
  './desktop': 'export const HomeSwitch = () => null;',
  './landing': 'export const landingPage = { load: async () => null };',
};
const out = join(mkdtempSync(join(tmpdir(), 'james-settings-')), 'bundle.mjs');
await build({
  entryPoints: ['entry'], bundle: true, format: 'esm', platform: 'node', jsx: 'automatic', outfile: out, logLevel: 'silent',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  plugins: [{ name: 'stubs', setup(b) {
    b.onResolve({ filter: /.*/ }, (a) => (a.path in virtual ? { path: a.path, namespace: 'stub' } : null));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: virtual[a.path], loader: 'ts', resolveDir: process.cwd() }));
  } }],
});
const m = await import(pathToFileURL(out).href);
const bus = new EventTarget();
globalThis.addEventListener = bus.addEventListener.bind(bus);
globalThis.dispatchEvent = bus.dispatchEvent.bind(bus);
globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });
const own = m.JAMES_PLUGINS;
const status = (off = []) => [...own.map((folder) => ({ folder, id: `id.${folder}`, enabled: !off.includes(folder), version: '1.0.0' })), { folder: 'build-studio', id: 'id.build-studio', enabled: false }];
const s = new m.SettingsRegistry('james-settings-test');
const opened = [];
const actions = new Map();
const rt = { settings: s, libraries: [], terminal: { log() {} }, actions: { register: (id, fn) => actions.set(id, fn) }, openDialog: (id, p) => opened.push([id, p]), closeDialog() {}, dispatch() { return true; } };
// the settings Brett's console has: its own tabs, and every plugin's console tab with all of its sections
const consoleSettings = () => {
  for (const [id, order] of [['appearance', 10], ['general', 20], ['account', 30], ['plugins', 40], ['about', 90]]) s.addTab({ id, label: id, icon: 'settings', order, module: 'ai.amberx.axf.settings' });
  s.addPanel({ id: 'axf.plugins.libraries', tab: 'plugins', title: 'Installed plugins and libraries', module: 'ai.amberx.axf.settings', render: () => null });
  s.addPanel({ id: 'axf.appearance.design', tab: 'appearance', title: 'Skin', module: 'ai.amberx.axf.settings', render: () => null });
  const plugin = (tab, panels) => { s.addTab({ id: tab, label: tab, icon: 'box', order: 60, parent: 'plugins', module: `id.${tab}` }); for (const [id, title] of panels) s.addPanel({ id, tab, title, module: `id.${tab}`, render: () => null }); };
  plugin('hub-landing', [['hub-landing.page', 'Landing page'], ['hub-landing.admin', 'Admin login'], ['hub-landing.james', "James's hub"], ['hub-landing.backups', "James's backups"], ['hub-landing.lifecycle', 'Install & uninstall']]);
  plugin('hub-files', [['hub-files.storage', 'File storage'], ['hub-files.lifecycle', 'Install & uninstall']]);
  plugin('hub-gallery', [['hub-gallery.lifecycle', 'Install & uninstall']]);
  plugin('hub-chatgpt', [['hub-chatgpt.lifecycle', 'Install & uninstall']]);
  plugin('hub-themes', [['hub-themes.picker', 'Colour theme'], ['hub-themes.lifecycle', 'Install & uninstall']]);
  plugin('hub-banner', [['hub-banner.settings', 'Banner'], ['hub-banner.lifecycle', 'Install & uninstall']]);
  plugin('hub-widgets', [['hub-widgets.settings', 'Widgets'], ['hub-widgets.lifecycle', 'Install & uninstall']]);
  plugin('hub-amber', [['hub-amber.settings', 'Follow Amber'], ['hub-amber.lifecycle', 'Install & uninstall']]);
  plugin('mcp', [['mcp.servers', 'MCP servers'], ['mcp-client.account', 'Your account: change password'], ['mcp-client.lifecycle', 'Install & uninstall']]);
  plugin('build-studio', [['build-studio.rules', 'Rules']]);
};
const snap = () => {
  const tabs = s.listTabs();
  return { top: s.topTabs().map((t) => t.id), sub: Object.fromEntries(s.topTabs().map((t) => [t.id, s.subTabs(t.id).map((x) => x.id)])), labels: Object.fromEntries(tabs.map((t) => [t.id, t.label])),
    panels: Object.fromEntries(tabs.map((t) => [t.id, s.panelsIn(t.id).map((p) => p.id)])), titles: tabs.flatMap((t) => s.panelsIn(t.id).map((p) => p.title)) };
};
const tick = () => new Promise((r) => setTimeout(r, 5));
const res = { own, section: m.JAMES_PLUGINS_TAB, appTab: m.JAMES_SETTINGS_TAB, tabOf: Object.fromEntries(own.map((f) => [f, m.jamesPluginTab(f)])) };
consoleSettings();
globalThis.__status = status();
m.applyJamesSettings(rt);
res.before = snap(); // the plugin list has not answered yet
await tick();
res.all = snap();
consoleSettings(); // the libraries install again (plugins install after the first paint): everything comes back, and goes again
res.again = snap();
s.addPanel({ id: 'late.admin', tab: m.jamesPluginTab('hub-landing'), title: 'Admin password', module: 'id.someone', render: () => null });
res.late = snap();
globalThis.__status = status(['hub-gallery']);
globalThis.dispatchEvent(new Event('axf:plugins-changed'));
await tick();
res.off = snap();
globalThis.__status = status();
globalThis.dispatchEvent(new Event('axf:plugins-changed'));
await tick();
res.on = snap();
const st = status(); const stOff = status(['hub-files']);
res.pure = { all: m.jamesTabs(st).map((t) => [t.id, t.parent ?? '']), none: m.jamesTabs(null).map((t) => t.id), installed: m.installedPlugins(st).map((p) => p.folder) };
res.tabFor = { none: m.jamesTabFor(undefined, st), console: m.jamesTabFor('appearance', st), consolePlugins: m.jamesTabFor('plugins', st), folder: m.jamesTabFor('hub-files', st), consoleTab: m.jamesTabFor('mcp', st), admin: m.jamesTabFor('hub-landing.admin', st), off: m.jamesTabFor('hub-files', stOff), section: m.jamesTabFor(m.JAMES_PLUGINS_TAB, st) };
actions.get('settings.open')(['hub-landing']);
actions.get('settings.open')(['appearance']);
actions.get('mcpjames.settings')([]);
const app = JSON.parse(readFileSync(join(web, '../assets/james-app.json'), 'utf8'));
res.invalid = [app.appMenu.asset, app.contextMenu.asset, ...app.look.assets].map((a) => [`${a.type}/${a.id}`, m.validateAsset(a)]).filter(([, r]) => !r.ok).map(([id, r]) => [id, r.errors]);
const ui = m.normalizeSettingsUi(app.look.assets.find((a) => a.type === 'settings').data);
res.ui = { levels: ui.levels, defaultLevel: ui.defaultLevel, layout: ui.layout, search: ui.search };
res.opened = opened; res.lastTab = s.get('axf.settings.lastTab'); res.actions = [...actions.keys()];
console.log(JSON.stringify(res));
"""
_d = _sp.run(["node", "--input-type=module", "-e", _harness], capture_output=True, text=True, cwd=REPO / "apps" / "console-web", timeout=180)
check(_d.returncode == 0, "jamesSettings.tsx runs over the framework's settings registry" + ("" if _d.returncode == 0 else f": {_d.stderr[-600:]}"))
_r = json.loads(_d.stdout)
check(_r["invalid"] == [], "every asset of his app (menus, colours, style, layout, skin, settings) passes the framework's own validator, so the page can register it" + (f": {_r['invalid']}" if _r["invalid"] else ""))
check(_r["ui"] == {"levels": True, "defaultLevel": "simple", "layout": "tabs-top", "search": False}, "the settings engine reads his settings asset as: level toolbar on, starting at Simple, tabs on top")
_sec, _apptab, _tab_of = _r["section"], _r["appTab"], _r["tabOf"]
_every = [_tab_of[f] for f in _own]
def _admin_free(s):  # nothing James can reach in settings is the admin login or sets its password
    ids = [pid for ps in s["panels"].values() for pid in ps]
    return not any("admin" in x.lower() for x in ids + s["titles"] + list(s["labels"].values()) + list(s["labels"]))
check(_r["before"]["top"] == [_apptab, _sec] and _r["before"]["sub"][_sec] == [] and _r["before"]["panels"] == {_apptab: ["hub-landing.james.start"], _sec: ["hub-landing.james.plugins"]},
      "at once, before the plugin list answers: only his own tab and the Plugins section; every Dev Console tab and section is gone")
check(_r["all"]["top"] == [_apptab, _sec] and _r["all"]["sub"] == {_apptab: [], _sec: _every} and len(set(_every)) == len(_own),
      "every installed plugin has exactly one tab, under Plugins, in his plugins' order; no other tab exists")
check(all(_r["all"]["panels"][_tab_of[f]] == [f"hub-landing.james.plugin.{f}"] + _sp_["tabs"][f]["panels"] for f in _own),
      "each plugin's tab shows what the plugin is for and only the sections named for James (his change-password form waited for its tab)")
check(_r["all"]["labels"] == {_apptab: _st["tab"]["label"], _sec: "Plugins", **{_tab_of[f]: _sp_["tabs"][f]["label"] for f in _own}}, "the tabs carry the names the app config gives them")
check(all(_admin_free(_r[k]) for k in ("before", "all", "again", "late", "off", "on")) and "Your account: change password" in _r["all"]["titles"],
      "no admin password setting is reachable from James's settings at any point (his own password still is)")
check(_r["again"] == _r["all"], "when the libraries install again (every console tab and section comes back) they all go again, and nothing is doubled")
check(_r["late"] == _r["all"], "a section someone adds to one of his tabs later (an admin password section) is taken off too")
_less = [t for t in _every if t != _tab_of["hub-gallery"]]
check(_r["off"]["sub"][_sec] == _less and _tab_of["hub-gallery"] not in _r["off"]["panels"] and _tab_of["hub-gallery"] not in _r["off"]["labels"],
      "turning a plugin off removes its tab (and its sections); every other plugin keeps its one tab")
check(_r["on"] == _r["all"], "turning it on again brings its one tab back")
check(_r["pure"]["all"] == [[_apptab, ""], [_sec, ""]] + [[t, _sec] for t in _every] and _r["pure"]["none"] == [_apptab, _sec] and _r["pure"]["installed"] == _own,
      "the tab list is worked out from the plugin list alone: a plugin that is not his (or is off) never gets a tab")
_tf = _r["tabFor"]
check(_tf == {"none": _apptab, "console": _apptab, "consolePlugins": _sec, "folder": _tab_of["hub-files"], "consoleTab": _tab_of["mcp-client"], "admin": _apptab, "off": _apptab, "section": _sec},
      "asked for a tab: one of his plugins (by name or by its console tab) opens that plugin's tab, the console's Plugins opens his, anything else (Appearance, the admin login) his own tab")
check(_r["actions"] == ["settings.open", "mcplanding.settings", "mcpjames.settings"] and _r["opened"] == [["axf.settings.all", {}]] * 3 and _r["lastTab"] == _apptab,
      "every way into settings (a command, voice, a plugin page's gear) opens James's settings interface, the framework's own with its level toolbar")
check(":root[data-axp-hub-app] .cw-plugin-host__bar { display: none }" in _jcss, "no Dev Console settings gear above his pages")
# the installer: refuses an app config that lets Dev Console plugins or settings in, and checks the running container
_js = ("import { jamesAppProblem, jamesPluginsProblem, holdJamesPlugins, JAMES_APP_FILE, JAMES_APP_URL } from " + json.dumps((HERE / "install.mjs").as_uri()) + ";"
       "import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'; import { join } from 'node:path'; import { tmpdir } from 'node:os';"
       "const d = mkdtempSync(join(tmpdir(), 'hub-app-')); const good = () => JSON.parse(readFileSync(JAMES_APP_FILE, 'utf8')); let n = 0;"
       "const bad = (edit) => { const a = good(); edit(a); const f = join(d, `${n++}.json`); writeFileSync(f, JSON.stringify(a)); return !!jamesAppProblem({ appFile: f }); };"
       "const own = good().plugins.own; const app = { $axf: 'hub-app@1' }; const calls = [];"
       "const answers = [{ status: 1, stdout: '' }, { status: 0, stdout: JSON.stringify({ app, plugins: { on: [...own, 'build-studio'], switchedOff: [] } }) }, { status: 0, stdout: JSON.stringify({ app, plugins: { on: own, switchedOff: ['build-studio'] } }) }];"
       "const held = holdJamesPlugins({ tries: 5, waitMs: 0, run: (args) => { calls.push(args.join(' ')); return answers[calls.length - 1]; } });"
       "console.log(JSON.stringify({ ok: jamesAppProblem(),"
       " others: bad((a) => { a.plugins.others = true; }), noPlugins: bad((a) => { delete a.plugins; }), stranger: bad((a) => { a.plugins.own.push('no-such-plugin'); }), noLanding: bad((a) => { a.plugins.own = a.plugins.own.filter((f) => f !== 'hub-landing'); }),"
       " console: bad((a) => { a.settings.console = true; }), noSettings: bad((a) => { delete a.settings; }), noTab: bad((a) => { delete a.settings.tab; }),"
       " noAsset: bad((a) => { a.look.assets = a.look.assets.filter((x) => x.type !== 'settings'); }), notDefault: bad((a) => { delete a.look.defaults.settings; }),"
       " dev: jamesPluginsProblem({ app, plugins: { on: [...own, 'theme-manager'], switchedOff: [] } }, own), silent: !!jamesPluginsProblem({ app: null }, own), clean: jamesPluginsProblem({ app, plugins: { on: own, switchedOff: [] } }, own),"
       " held, calls: calls.length, call: calls[0] === `exec axhub-james-web curl -fs ${JAMES_APP_URL}`,"
       " never: holdJamesPlugins({ tries: 2, waitMs: 0, run: () => ({ status: 1, stdout: '' }) }) }));")
_d = _sp.run(["node", "--input-type=module", "-e", _js], capture_output=True, text=True, cwd=REPO, timeout=60)
_o = json.loads(_d.stdout) if _d.returncode == 0 else {"err": _d.stderr[-400:]}
check(_o.get("ok") == "" and all(_o[k] is True for k in ("others", "noPlugins", "stranger", "noLanding")),
      "install.mjs --james-web stops when the app config lets other plugins run, names a plugin that isn't there, or leaves the landing page out" + (f": {_o['err']}" if "err" in _o else ""))
check(all(_o[k] is True for k in ("console", "noSettings", "noTab", "noAsset", "notDefault")), "and when it has no settings of its own (its tab, its settings asset as the default) or keeps the Dev Console's")
check("theme-manager" in _o["dev"] and _o["silent"] is True and _o["clean"] == "", "a container that still runs a Dev Console plugin, or doesn't say which app it is, fails the installer's check")
check(_o["held"] == {"ok": True, "on": _own, "switchedOff": ["build-studio"]} and _o["calls"] == 3 and _o["call"] is True and _o["never"] == {"ok": False, "why": "no answer"},
      "after the pages are up the installer asks the container (waiting until it answers) and passes only when just James's own plugins are on")
_d = _sp.run(["node", str(HERE / "install.mjs"), "--james-web", "--dry-run"], capture_output=True, text=True, cwd=REPO, timeout=60)
check(_d.returncode == 0 and "no Dev Console plugin" in _d.stderr and "docker exec axhub-james-web curl -fs http://127.0.0.1:7090/api/plugins/hub-landing/device/app" in _d.stderr,
      "the dry run says the pages run no Dev Console plugin and how that is checked")

# ── Brett's admin login (Dec 20 2026): admin / admin, a new password right then, an access log only admin sees ─────
print("admin login and access log")
A = L + "/admin"
james = TestClient(app)  # James's own browser: never signs in as admin
st = c.get(A).json()
check(st["firstLogin"] is True and st["signedIn"] is False, "before the first sign-in the admin login is on its starting password")
check(c.get(A + "/log").status_code == 403, "signed out, the access log is refused")
r = c.post(A + "/login", json={"username": "admin", "password": "wrong"})
check(r.status_code == 401, "a wrong password is refused")
r = c.post(A + "/login", json={"username": "admin", "password": "admin"}).json()
check(r["mustChange"] is True and r["signedIn"] is False and r["ticket"], "first sign-in with admin / admin asks for a new password right then")
check(c.get(A + "/log").status_code == 403, "admin / admin alone doesn't open the log: the new password comes first")
check(c.post(A + "/password", json={"ticket": r["ticket"], "password": "admin", "confirm": "admin"}).status_code == 400, "the new password can't be admin")
check(c.post(A + "/password", json={"ticket": r["ticket"], "password": "short", "confirm": "short"}).status_code == 400, "the new password is long enough")
check(c.post(A + "/password", json={"ticket": "forged.x", "password": "brett-admin-pw", "confirm": "brett-admin-pw"}).status_code == 401, "a forged ticket is refused")
s = c.post(A + "/password", json={"ticket": r["ticket"], "password": "brett-admin-pw", "confirm": "brett-admin-pw"})
check(s.status_code == 200 and s.json()["signedIn"] is True, "the new admin password is set and signs him in")
check(c.get(A).json()["signedIn"] is True and c.get(A).json()["firstLogin"] is False, "he is signed in as admin")
stored = (DATA / "plugins" / "hub-landing" / "admin.json").read_text()
check("brett-admin-pw" not in stored and '"hash"' in stored, "the password is stored only as a hash")
c.post(A + "/logout")
check(c.get(A).json()["signedIn"] is False, "sign out ends the admin session")
check(c.post(A + "/login", json={"username": "admin", "password": "admin"}).status_code == 401, "admin / admin stops working once his password is set")
r = c.post(A + "/login", json={"username": "admin", "password": "brett-admin-pw"}).json()
check(r["signedIn"] is True and r["mustChange"] is False, "admin gets in with his own password after that, any time")
c.put(L, json={"title": "Fixed by Brett"})
log = c.get(A + "/log")
check(log.status_code == 200, "signed in as admin, the access log opens")
rows = log.json()["log"]
events = [x["event"] for x in rows]
check(events.count("login") >= 2 and "login-failed" in events and "password-set" in events and "logout" in events, "every admin sign-in, failed try, password change and sign-out is in the log")
check(any(x["event"] == "action" and "PUT" in x["detail"] for x in rows), "an admin change to the page is logged as an admin action")
check(all("brett-admin-pw" not in json.dumps(x) and "\"admin\"" not in x["detail"] for x in rows), "no password is ever written to the log")
check(james.get(A).json()["signedIn"] is False and james.get(A + "/log").status_code == 403, "James's own view never gets the log")
jg = james.get(L).json()
check(isinstance(jg["access"]["admin"]["log"], str) and "admin-access" not in json.dumps(jg) and "login-failed" not in json.dumps(jg), "James's page says the log exists but carries none of its lines")
check(c.get(L).json()["access"]["admin"]["login"] == "admin", "the admin login is disclosed on the access policy")
j = c.put(L, json={"title": "James's hub"})
check(j.status_code == 200, "and admin can still edit the page")
c.post(A + "/logout")
c.post(A + "/login", json={"username": "admin", "password": "brett-admin-pw"})
n = len(c.get(A + "/log").json()["log"])
james.put(L, json={"title": "James edits"})
check(len(c.get(A + "/log").json()["log"]) == n + 1, "James's own edits aren't admin actions (only the log-viewed line is new)")
web_admin = (HERE / "web" / "adminLog.tsx").read_text()
check("{changing && <NewPassword" in web_admin and "<AccessLog />" in web_admin and web_admin.index("if (!st.signedIn)") < web_admin.index("<AccessLog />"),
      "the web panel draws the log only once signed in as admin")
check(not any(r in __import__("re").sub(r"\s+", " ", (HERE / "server" / "access_log.py").read_text()) for r in ("def clear", "def delete", "def remove", "@router")),
      "the access log has no clear, delete or route of its own")
c.post(A + "/logout")

print("Brett's console reaching James's hub (james_router):")
import http.server  # noqa: E402
import threading  # noqa: E402

JAMES_TOKEN = "james-web-token-for-tests"
FILES_AT = f"/api/plugins/{Path(files_pkg.__file__).parent.parent.name}/"  # Files' routes on James's container
seen: list[tuple[str, str, str]] = []
FAKE_STORAGE = {"files": 3, "stored": 300, "pending": 0, "used": 300, "quota": 1000, "warnPercent": 80, "left": 700, "level": "ok", "free": 5000}


class FakeJames(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):  # noqa: D401
        pass

    def _answer(self, code, body):
        raw = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _go(self):
        n = int(self.headers.get("content-length") or 0)
        body = json.loads(self.rfile.read(n)) if n else None
        seen.append((self.command, self.path, self.headers.get("authorization", "")))
        if self.headers.get("authorization") != f"Bearer {JAMES_TOKEN}":
            return self._answer(401, {"detail": "console token required"})
        p = self.path.split("?")[0].replace(FILES_AT, "files:", 1)
        if p == "files:files/storage":
            return self._answer(200, FAKE_STORAGE)
        if p == "files:files":
            return self._answer(200, {"files": [{"name": "a.jpg", "size": 100, "modified": "", "type": "image/jpeg"}], "storage": FAKE_STORAGE})
        if p == "files:files/settings" and self.command == "PUT":
            FAKE_STORAGE["quota"] = body.get("quotaBytes", FAKE_STORAGE["quota"])
            return self._answer(200, {"quotaBytes": FAKE_STORAGE["quota"], "warnPercent": 80})
        if p.startswith("/api/plugins/") and p.endswith("/gallery"):  # the gallery plugin's overview
            return self._answer(200, {"albums": [{"id": "x", "name": "Trip", "count": 2, "locked": False}], "unsorted": {"id": "unsorted", "name": "Unsorted", "count": 1}})
        if p == "/api/plugins/hub-landing/landing":
            return self._answer(200, {"landing": {"title": (body or {}).get("title", "James's hub"), "home": "desktop"}})
        return self._answer(404, {"detail": "no such route"})

    do_GET = do_PUT = _go


srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeJames)
threading.Thread(target=srv.serve_forever, daemon=True).start()
JB = "/p/james"
for k in ("AXF_JAMES_WEB_TOKEN", "AXF_JAMES_WEB_TOKEN_FILE"):
    os.environ.pop(k, None)
os.environ["AXF_JAMES_WEB_URL"] = f"http://127.0.0.1:{srv.server_address[1]}"
r = c.get(JB).json()
check(r["configured"] is False and "AXF_JAMES_WEB_TOKEN" in r["error"] and r["url"] == "https://james.amberxai.com", "with no token it says how to connect, and names his hub's address")
check(c.get(JB + "/files").status_code == 503 and not seen, "with no token nothing is sent to James's hub")
tokfile = DATA / "james.env"
tokfile.write_text(f"JAMES_DOMAIN=james.amberxai.com\nJAMES_WEB_TOKEN={JAMES_TOKEN}\n")
os.environ["AXF_JAMES_WEB_TOKEN_FILE"] = str(tokfile)
r = c.get(JB).json()
check(r["configured"] and r["reachable"] and r["storage"]["quota"] == 1000 and r["storage"]["free"] == 5000, "connected: his storage cap and free disk come from his own Files")
check(all(a == f"Bearer {JAMES_TOKEN}" for _, _, a in seen), "every call carries his container's token (no password or code from James)")
check(JAMES_TOKEN not in json.dumps(r), "the token never comes back to the browser")
check(c.get(JB + "/files?sort=name").json()["files"][0]["name"] == "a.jpg" and "sort=name" in seen[-1][1], "Brett sees his files")
check(c.get(JB + "/gallery").json()["albums"][0]["name"] == "Trip", "Brett sees his galleries")
check(c.get(JB + "/landing").json()["landing"]["home"] == "desktop", "Brett reads his page")
check(c.put(JB + "/landing", json={"title": "Fixed"}).json()["landing"]["title"] == "Fixed", "Brett updates his page")
r = c.put(JB + "/storage", json={"quotaBytes": 2000, "ignored": 1})
check(r.status_code == 200 and r.json()["storage"]["quota"] == 2000, "Brett sets his storage cap and gets the new storage line back")
check(c.put(JB + "/storage", json={}).status_code == 400, "a cap change with nothing in it is refused")
hf = sys.modules["axf_console_plugins.hub_landing.hub_files"]
try:
    hf._relay("POST", "hub-files/files/one")
    check(False, "an unlisted path is refused")
except Exception as e:  # noqa: BLE001
    check(getattr(e, "status_code", 0) == 400, "an unlisted path (deletes, uploads, anything else) is never relayed")
os.environ["AXF_JAMES_WEB_TOKEN"] = "wrong"
r = c.get(JB).json()
check(r["reachable"] and "doesn't match" in r["error"], "a wrong token says so in plain words")
os.environ["AXF_JAMES_WEB_URL"] = "http://127.0.0.1:1"
os.environ["AXF_JAMES_WEB_TOKEN"] = JAMES_TOKEN
r = c.get(JB).json()
check(r["reachable"] is False and "axhub-james-web" in r["error"], "his container down says so, with what to check")
srv.shutdown()
for k in ("AXF_JAMES_WEB_TOKEN", "AXF_JAMES_WEB_TOKEN_FILE", "AXF_JAMES_WEB_URL"):
    os.environ.pop(k, None)

print("James's nightly backups (server/backup.py + install.mjs), not encrypted:")
bk = sys.modules["axf_console_plugins.hub_landing.backup"]
BDIR = DATA / "backups"
(BDIR / "requests").mkdir(parents=True)
for n in ("james-20261218-033000-nightly.tar.gz", "james-20261219-033000-nightly.tar.gz", "james-20261219-120000-manual.tar.gz", "not-a-backup.tar.gz"):
    (BDIR / n).write_bytes(b"x" * 10)
(BDIR / "backup.log").write_text("2026-12-19T03:30:05Z ok backup nightly james-20261219-033000-nightly.tar.gz 0.0 MB\n")
BTOKEN = "james-backup-token-for-tests"
bsrv = bk.make_server(BDIR, BTOKEN, host="127.0.0.1", port=0)
threading.Thread(target=bsrv.serve_forever, daemon=True).start()
JK = "/p/james/backups"
for k in ("AXF_JAMES_BACKUP_TOKEN", "AXF_JAMES_BACKUP_TOKEN_FILE", "AXF_JAMES_WEB_TOKEN_FILE"):
    os.environ.pop(k, None)
os.environ["AXF_JAMES_BACKUP_URL"] = f"http://127.0.0.1:{bsrv.server_address[1]}"
r = c.get(JK).json()
check(r["configured"] is False and "--james-backups" in r["error"] and r["encrypted"] is False, "with no token it says how to set backups up")
check(c.post(JK + "/run").status_code == 503 and not (BDIR / "requests" / "request-backup").exists(), "with no token nothing is asked for")
bfile = DATA / "backup.env"
bfile.write_text(f"JAMES_BACKUP_TOKEN={BTOKEN}\n")
os.environ["AXF_JAMES_BACKUP_TOKEN_FILE"] = str(bfile)
r = c.get(JK).json()
check(r["reachable"] and [b["name"] for b in r["backups"]] == ["james-20261219-120000-manual.tar.gz", "james-20261219-033000-nightly.tar.gz", "james-20261218-033000-nightly.tar.gz"],
      "Brett sees every backup, newest first (other files ignored)")
check(r["backups"][0]["kind"] == "manual" and r["backups"][0]["at"] == "2026-12-19T12:00:00Z" and r["backups"][0]["size"] == 10 and r["encrypted"] is False, "with its kind, time and size; plain, not encrypted")
check(r["log"][0].startswith("2026-12-19T03:30:05Z ok backup nightly") and BTOKEN not in json.dumps(r), "the VPS's last lines show; the token never comes back")
check(c.post(JK + "/run").status_code == 200 and (BDIR / "requests" / "request-backup").exists() and c.get(JK).json()["pending"]["backup"] is True, "Back up now queues one for the VPS")
check(c.post(JK + "/restore", json={"name": "james-20261219-033000-nightly.tar.gz"}).status_code == 428, "a restore without confirm = its name is refused")
check(c.post(JK + "/restore", json={"name": "../etc/passwd", "confirm": "../etc/passwd"}).status_code == 400, "a restore of something that isn't a backup name is refused")
check(c.post(JK + "/restore", json={"name": "james-20200101-000000-nightly.tar.gz", "confirm": "james-20200101-000000-nightly.tar.gz"}).status_code == 404, "a backup that isn't there → 404")
nm = "james-20261219-033000-nightly.tar.gz"
r = c.post(JK + "/restore", json={"name": nm, "confirm": nm})
check(r.status_code == 200 and (BDIR / "requests" / "request-restore").read_text().strip() == nm and r.json()["pending"]["restore"] == nm, "a confirmed restore is queued for the VPS (the sidecar never restores itself)")
check(c.post(JK + "/restore", json={"name": nm, "confirm": nm}).status_code == 409, "a second restore while one waits is refused")
os.environ["AXF_JAMES_BACKUP_TOKEN"] = "wrong"
check("doesn't match" in c.get(JK).json()["error"], "a wrong token says so")
os.environ.pop("AXF_JAMES_BACKUP_TOKEN")
os.environ["AXF_JAMES_BACKUP_URL"] = "http://127.0.0.1:1"
r = c.get(JK).json()
check(r["reachable"] is False and "axhub-james-backup" in r["error"], "the sidecar down says so, with what to check")
bsrv.shutdown()
for k in ("AXF_JAMES_BACKUP_TOKEN_FILE", "AXF_JAMES_BACKUP_URL"):
    os.environ.pop(k, None)
_bsrc = (HERE / "server" / "backup.py").read_text()
check(not any(x in _bsrc for x in ("subprocess", "import shutil", "unlink(", "rmtree", "os.remove", "Fernet", "cryptography")),
      "the sidecar/console side runs nothing and deletes nothing (only install.mjs on the VPS does), and nothing is encrypted")
_bp = _sp.run([sys.executable, "-I", "-c", "import sys, runpy; sys.modules['fastapi'] = None; m = runpy.run_path(sys.argv[1]); assert m['APIRouter'] is None and callable(m['make_server'])",
               str(HERE / "server" / "backup.py")], capture_output=True, text=True, timeout=60)
check(_bp.returncode == 0, "backup.py loads with the standard library alone (the sidecar's python image, no FastAPI)" + ("" if _bp.returncode == 0 else f": {_bp.stderr[-300:]}"))
_js = r"""
const m = await import(process.argv[1]);
const at = new Date('2026-12-20T03:31:00Z');
const names = [...Array(16)].map((_, i) => `james-202612${String(i + 1).padStart(2, '0')}-033000-nightly.tar.gz`).concat(['james-20261219-120000-manual.tar.gz']);
const said = [];
const err = console.error; console.error = (x) => said.push(String(x));
m.removeJamesBackups({ dryRun: true, cronFile: '/nonexistent/cron' });
m.installJamesBackups({ dryRun: true, env: { JAMES_BACKUP_DIR: '/b', JAMES_BACKUP_ENV_FILE: '/b.env' } });
console.error = err;
console.log(JSON.stringify({
  name: m.backupName('nightly', at), due: m.nightlyDue([], at), early: m.nightlyDue([], new Date('2026-12-20T03:00:00Z')),
  done: m.nightlyDue(['james-20261220-033100-nightly.tar.gz'], new Date('2026-12-20T09:00:00Z')),
  prune: m.pruneList(names), ok: m.archiveMembersOk(['./', './hub-data/', './hub-data/axhub.db', './web-data/x']),
  bad: [m.archiveMembersOk(['./etc/passwd']), m.archiveMembersOk(['./hub-data/../../etc']), m.archiveMembersOk(['/hub-data/x']), m.archiveMembersOk([])],
  cron: m.cronFileText('/opt/axf/x'), sidecar: m.sidecarArgs({ dir: '/b', envFile: '/b.env', network: 'coolify', here: '/h' }), said,
}));
"""
_jr = _sp.run(["node", "--input-type=module", "-e", _js, (HERE / "install.mjs").as_uri()], capture_output=True, text=True, timeout=60, cwd=REPO)
check(_jr.returncode == 0, "install.mjs's backup helpers load" + ("" if _jr.returncode == 0 else f": {_jr.stderr[-400:]}"))
J = json.loads(_jr.stdout)
check(J["name"] == "james-20261220-033100-nightly.tar.gz" and J["due"] and not J["early"] and not J["done"], "one nightly a day, from 03:30 UTC, named like backup.py reads")
check(J["prune"] == ["james-20261202-033000-nightly.tar.gz", "james-20261201-033000-nightly.tar.gz"], "14 nightly are kept, the oldest go; a manual one isn't counted with them")
check(J["ok"] and not any(J["bad"]), "a restore takes only archives whose every member is one of James's three parts (no .., no absolute paths)")
check("* * * * * root flock -n" in J["cron"] and "/opt/axf/x/install.mjs --james-backup-tick" in J["cron"], "cron runs the tick every minute, one at a time")
_sa = J["sidecar"]
check("axf.plugin=hub-landing" in _sa and "/b:/backups:ro" in _sa and "/b/requests:/backups/requests" in _sa and "--read-only" in _sa
      and not any("docker.sock" in a for a in _sa) and _sa[-4:] == ["python", "-I", "/app/backup.py", "serve"],
      "the sidecar: labelled as this plugin's, backups read-only, only requests/ writable, no Docker socket")
check(any("would remove /nonexistent/cron and container axhub-james-backup" in x and "kept" in x for x in J["said"]), "uninstall --all removes the cron file and the sidecar (backups kept unless --james-backups-data)")
_ui = (HERE / "web" / "backups.tsx").read_text()
check("confirm={`Restore James's hub" in _ui and "backupApi.restore" in _ui and "confirm: name" in _ui, "the console's Restore button asks first and sends confirm = the name")
_un = (HERE / "uninstall.mjs").read_text()
check("removeJamesBackups(" in _un and "--james-backups-data" in _un, "uninstall.mjs --all calls removeJamesBackups")

# ── after James's first login: Brett keeps his admin login and resets James's password (no lockout) ───────────────
print("after James's first login (a stand-in for axHub's accounts):")
HUB_USERS = {
    "u-brett": {"id": "u-brett", "username": "brett", "name": "Brett", "role": "admin", "password": "brett-hub-pw", "mustChangePassword": False},
    "u-james": {"id": "u-james", "username": "james", "name": "James", "role": "user", "password": "temp-james", "mustChangePassword": True},
}
HUB_SESSIONS = {"brett-hub-cookie": "u-brett"}
hub_calls: list[tuple[str, str, dict]] = []


class FakeHub(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):  # noqa: D401
        pass

    def _answer(self, code, body):
        raw = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _go(self):
        n = int(self.headers.get("content-length") or 0)
        if self.path == "/auth/login" and self.command == "POST":  # the hub's own sign-in form (front door)
            f = {k: v[0] for k, v in __import__("urllib.parse").parse.parse_qs(self.rfile.read(n).decode()).items()}
            hub_calls.append(("POST", "/auth/login", {"username": f.get("username", ""), "origin": self.headers.get("origin", ""), "host": self.headers.get("host", ""),
                                                      "for": self.headers.get("x-forwarded-for", ""), "relay": self.headers.get("x-axf-wall-relay", ""), "rd": f.get("rd", "")}))
            u = next((x for x in HUB_USERS.values() if x["username"] == f.get("username", "").lower() and x["password"] == f.get("password")), None)
            self.send_response(303)
            if u:
                HUB_SESSIONS[f"front-{u['id']}"] = u["id"]
                self.send_header("set-cookie", f"axhub_session=front-{u['id']}; Path=/; HttpOnly; SameSite=Lax")
            self.send_header("location", ("/auth/first" if u.get("mustChangePassword") else "/") if u else "/auth/login?err=bad")
            self.send_header("content-length", "0")
            self.end_headers()
            return
        body = json.loads(self.rfile.read(n)) if n else {}
        cookie = (self.headers.get("cookie") or "").split("axhub_session=", 1)[-1].split(";")[0]
        uid = HUB_SESSIONS.get(cookie)
        me = HUB_USERS.get(uid or "")
        hub_calls.append((self.command, self.path, {**body, "csrf": self.headers.get("x-axhub-csrf", "")}))
        if self.path.startswith("/auth/verify"):  # the hub's own wall: its signed-in answer, or the way to its sign-in page
            self.send_response(200 if me else 302)
            if me:
                self.send_header("x-auth-user", me["username"])
                self.send_header("x-auth-role", me["role"])
                self.send_header("x-auth-sig", f"hub-signed-{uid}")
            else:
                self.send_header("location", "/auth/login?rd=" + __import__("urllib.parse").parse.quote(self.headers.get("x-forwarded-uri") or "/", safe=""))
            self.send_header("content-length", "0")
            self.end_headers()
            return
        if self.path == "/auth/api/session":
            return self._answer(200, {"signedIn": bool(me), "user": {"username": me["username"]} if me else None, "csrf": f"csrf-{uid}"})
        if not me:
            return self._answer(401, {"error": {"message": "sign in"}})
        if self.path == "/auth/api/users" and self.command == "GET":
            if me["role"] != "admin":
                return self._answer(403, {"error": {"message": "admins only"}})
            return self._answer(200, {"users": [{k: v for k, v in u.items() if k != "password"} for u in HUB_USERS.values()], "you": uid, "tempPasswordMin": 8})
        if self.path.startswith("/auth/api/users/") and self.command == "POST":
            if me["role"] != "admin" or self.headers.get("x-axhub-csrf") != f"csrf-{uid}":
                return self._answer(403, {"error": {"message": "admins only, from the hub's own page"}})
            u = HUB_USERS[self.path.rsplit("/", 1)[1]]
            u["password"], u["mustChangePassword"] = body["password"], True
            return self._answer(200, {"ok": True})
        return self._answer(404, {"error": {"message": "no such route"}})

    do_GET = do_POST = _go


hsrv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeHub)
threading.Thread(target=hsrv.serve_forever, daemon=True).start()
os.environ["AXF_MCP_HUB_URL"] = f"http://127.0.0.1:{hsrv.server_address[1]}"
# James signs in for the first time with the temporary password and picks his own (axHub's flow): a hub session of his.
HUB_USERS["u-james"].update(password="james-own-pw", mustChangePassword=False)
HUB_SESSIONS["james-hub-cookie"] = "u-james"
jb = TestClient(app)
jb.cookies.set("axhub_session", "james-hub-cookie")
check(jb.get(L).status_code == 200 and jb.get(L + "/access").json()["admin"] is False, "James is signed in on his hub: his page opens, and he isn't a hub admin")
brett = TestClient(app)  # Brett's own browser
r = brett.post(A + "/login", json={"username": "admin", "password": "brett-admin-pw"})
check(r.status_code == 200 and r.json()["signedIn"] is True and brett.get(A + "/log").status_code == 200, "after James's first login Brett's admin login still works, log included")
check(HUB_USERS["u-brett"]["role"] == "admin" and HUB_USERS["u-brett"]["password"] == "brett-hub-pw" and not any(c[0] == "POST" and "u-brett" in c[1] for c in hub_calls),
      "nothing touched Brett's hub account: still an admin, same password")
pol = jb.get(L).json()["access"]
check(pol["lockout"] is False and pol["firstLoginLock"] is False and pol["encryption"] is False and {k["who"] for k in pol["keeps"]} == {"brett", "axhub", "console"},
      "the page's policy: no lockout, no first-login lock, no encryption; Brett, axHub and the console keep access")
brett.cookies.set("axhub_session", "brett-hub-cookie")
acc = brett.get(L + "/access").json()
rows = {a["username"]: a for a in acc["accounts"]}
check(acc["admin"] is True and rows["james"]["resettable"] is True and rows["brett"]["resettable"] is False and acc["admins"] == ["brett"],
      "Brett, as a hub admin, sees the accounts: James's can be reset, admin ones can't")
RP = L + "/access/reset-password"
check(jb.post(RP, json={"username": "james", "password": "new-temp-pw", "confirm": "new-temp-pw"}).status_code == 403, "James can't reset passwords (only a hub admin)")
check(TestClient(app).post(RP, json={"username": "james", "password": "new-temp-pw", "confirm": "new-temp-pw"}).status_code == 401, "signed out of the hub, a reset is refused")
check(brett.post(RP, json={"username": "brett", "password": "new-temp-pw", "confirm": "new-temp-pw"}).status_code == 400, "Brett's own account isn't reset from here (nobody locks Brett out)")
check(brett.post(RP, json={"username": "james", "password": "new-temp-pw", "confirm": "other-pw-x"}).status_code == 400, "the two passwords must match")
check(brett.post(RP, json={"username": "james", "password": "short", "confirm": "short"}).status_code == 400, "the temporary password is at least the hub's minimum")
check(brett.post(RP, json={"username": "nobody", "password": "new-temp-pw", "confirm": "new-temp-pw"}).status_code == 404, "an account that isn't there → 404")
r = brett.post(RP, json={"username": "James", "password": "new-temp-pw", "confirm": "new-temp-pw"})
check(r.status_code == 200 and r.json()["username"] == "james" and HUB_USERS["u-james"]["password"] == "new-temp-pw" and HUB_USERS["u-james"]["mustChangePassword"] is True,
      "Brett resets James's password: a temporary one he changes at his next sign-in")
check(hub_calls[-1][2]["csrf"] == "csrf-u-brett" and "new-temp-pw" not in json.dumps(r.json()), "the reset goes to the hub with Brett's own session and CSRF; the password isn't echoed back")
check(all("new-temp-pw" not in json.dumps(x) for x in brett.get(A + "/log").json()["log"]), "no reset password is written to the access log")
check(brett.post(A + "/login", json={"username": "admin", "password": "brett-admin-pw"}).json()["signedIn"] is True, "after the reset Brett's admin login still works")

# James turns on his two-step code: his own page waits for it, Brett's admin login never does and can turn it off.
lg = sys.modules["axf_console_plugins.hub_landing.login_guard"]
TS = L + "/two-step"
sec = jb.post(TS + "/start").json()["secret"]
import time as _time  # noqa: E402
on = jb.post(TS + "/turn-on", json={"code": lg.code_at(sec, int(_time.time() // lg.STEP_S))})
check(on.status_code == 200 and on.json()["on"] is True and len(on.json()["recovery"]) == lg.RECOVERY, "James turns on two-step sign-in and gets his recovery codes")
j2 = TestClient(app)
j2.cookies.set("axhub_session", "james-hub-cookie")
check(j2.get(L).status_code == 403 and j2.get(TS).json()["verified"] is False, "a new browser of James's waits for his code")
check(j2.post(TS + "/verify", json={"code": on.json()["recovery"][0]}).status_code == 200 and j2.get(L).status_code == 200, "a recovery code lets him in")
b2 = TestClient(app)
r = b2.post(A + "/login", json={"username": "admin", "password": "brett-admin-pw"})
check(r.json()["signedIn"] is True and b2.get(L).status_code == 200, "with James's two-step on, Brett's admin login still gets in without any code")
check(b2.post(TS + "/turn-off", json={"username": "james"}).json()["on"] is False and not lg.is_on("james"), "Brett's admin login turns James's two-step off (lost phone)")
# One front-door sign-in box (Dec 20 2026, "I just want it to work in the same field."): James's and Brett's admin login.
FD = L + "/front-door"
lg.throttle.ok("front-door|testclient")
d = TestClient(app)
check(d.get(FD).json()["signedIn"] is False, "a new browser at the front door is signed in as nobody")
r = d.post(FD + "/login", json={"username": "admin", "password": "brett-admin-pw"})
check(r.status_code == 200 and r.json()["as"] == "admin" and r.json()["signedIn"] is True and d.get(FD).json()["as"] == "admin",
      "the admin login typed in the same box signs Brett in as admin")
check(not any(x[1] == "/auth/login" for x in hub_calls), "the admin login is never sent to the hub")
check(d.get(A + "/log").status_code == 200 and d.get(L).status_code == 200, "signed in from the front door, the admin log and the page open")
# Walled (Dec 20 2026): the admin login alone never reaches James's files, pictures, galleries, storage or backups.
walled = [d.get(L + "/files"), d.get(L + "/picture"), d.get("/p/james"), d.get("/p/james/files"), d.get("/p/james/gallery"),
          d.get("/p/james/backups"), d.put("/p/james/storage", json={"quotaBytes": 0})]
check(all(x.status_code == 403 and "admin panel" in x.json()["detail"] for x in walled),
      "signed in only as admin, James's files, pictures, galleries, storage and backups are refused")
check(d.get(L + "/access").status_code == 200 and d.post(L + "/access/reset-password", json={"username": "james", "password": "x" * 9, "confirm": "x" * 9}).status_code == 401,
      "the admin panel's reset form reaches the hub, which still decides (no hub session here = refused)")
check(TestClient(app).get(L + "/files").status_code != 403 and jb.get(L + "/files").status_code != 403,
      "without the admin login (console token, James's own hub session) nothing is walled")
web_landing = (HERE / "web" / "landing.tsx").read_text()
check("if (d.as === 'admin') setStep('admin')" in web_landing and "if (step === 'admin') return <AdminHome" in web_landing
      and "<LandingPageBody" not in (HERE / "web" / "adminLog.tsx").read_text(),
      "the page lands the admin login on the admin panel, never James's page")
check("if (walled) return" in (HERE / "web" / "shell.tsx").read_text(), "the shell draws none of James's pages for the admin login")
HUB_USERS["u-james"].update(password="james-own-pw", mustChangePassword=False)  # he picked his own after the reset
jd = TestClient(app)
r = jd.post(FD + "/login", json={"username": "James", "password": "james-own-pw"})
check(r.status_code == 200 and r.json()["as"] == "hub" and r.json()["user"] == "james" and r.json()["next"] == "", "James's own login in the same box signs him in on his hub")
fd = jd.get(FD).json()
check(jd.cookies.get("axhub_session") == "front-u-james" and fd["as"] == "hub" and fd["user"] == "james", "this browser carries the hub's own session after it")
check(any(x[1] == "/auth/login" and x[2]["username"] == "James" and x[2]["origin"] == os.environ["AXF_MCP_HUB_URL"] for x in hub_calls),
      "James's sign-in is posted to the hub's own form with the hub's Origin")
check(TestClient(app).post(FD + "/login", json={"username": "james", "password": "wrong"}).status_code == 401, "a wrong password for James is refused")
check(TestClient(app).post(FD + "/login", json={"username": "admin", "password": "wrong"}).status_code == 401, "a wrong admin password is refused")
check(TestClient(app).post(FD + "/login", json={"username": "", "password": ""}).status_code == 400, "an empty box asks for the name and password")
HUB_USERS["u-james"]["mustChangePassword"] = True
r = TestClient(app).post(FD + "/login", json={"username": "james", "password": "james-own-pw"}).json()
check(r["as"] == "hub" and r["next"].endswith("/auth/first"), "a temporary password sends James on to the hub's own choose-a-password page")
HUB_USERS["u-james"]["mustChangePassword"] = False
rows = d.get(A + "/log").json()["log"]
check(any(x["event"] == "login-failed" and "front door" in x["detail"] for x in rows) and all("james-own-pw" not in json.dumps(x) for x in rows),
      "a wrong front-door try is in the access log, never the password")
web_landing = (HERE / "web" / "landing.tsx").read_text()
check("landing/front-door/login" in web_landing and "mcplanding.sign-in" in web_landing and "if (step === 'door') return <FrontDoor" in web_landing,
      "the page draws the one sign-in box and registers its Sign in as a command")
# The front door end to end: a brand-new admin login (admin / admin) forces a new password from the same box, a wrong
# name is refused, the admin answer stays walled, and the landing page itself is unchanged by any of it.
print("front door end to end")
lg.throttle.ok("front-door|testclient")
admin_file = DATA / "plugins" / "hub-landing" / "admin.json"
admin_saved = admin_file.read_text()
admin_file.unlink()
f1 = TestClient(app)
calls_before = len(hub_calls)
check(f1.get(FD).json()["firstLogin"] is True, "a fresh admin login is on its starting password at the front door")
r = f1.post(FD + "/login", json={"username": "admin", "password": "admin"})
check(r.status_code == 200 and r.json()["as"] == "admin" and r.json()["mustChange"] is True and r.json()["signedIn"] is False and r.json()["ticket"],
      "admin / admin in the front-door box asks for a new admin password right then")
check(f1.get(FD).json()["signedIn"] is False and f1.get(A + "/log").status_code == 403, "admin / admin alone signs nobody in until the new password is set")
check(not any(x[1] == "/auth/login" for x in hub_calls[calls_before:]), "admin / admin is never sent to the hub")
s = f1.post(A + "/password", json={"ticket": r.json()["ticket"], "password": "front-door-pw", "confirm": "front-door-pw"})
check(s.status_code == 200 and s.json()["signedIn"] is True and f1.get(FD).json()["as"] == "admin", "the forced new password signs him in as admin")
check(TestClient(app).post(FD + "/login", json={"username": "admin", "password": "admin"}).status_code == 401, "admin / admin stops working at the front door once his password is set")
f2 = TestClient(app)
r = f2.post(FD + "/login", json={"username": "admin", "password": "front-door-pw"})
check(r.status_code == 200 and r.json()["as"] == "admin" and r.json()["mustChange"] is False and r.json()["signedIn"] is True, "his own admin password signs in from the same box after that")
check(all(f2.get(p).status_code == 403 for p in (L + "/files", L + "/picture", "/p/james/files", "/p/james/gallery")),
      "signed in as admin from the front door, James's files and galleries stay out of reach")
lg.throttle.ok("front-door|testclient")
bad = TestClient(app)
check(bad.post(FD + "/login", json={"username": "nobody", "password": "nothing"}).status_code == 401 and bad.get(FD).json()["signedIn"] is False
      and not bad.cookies.get("axhub_session"), "a name nobody has is refused and leaves the browser signed in as nobody")
admin_file.write_text(admin_saved)  # back to the admin login the earlier checks set
lg.throttle.ok("front-door|testclient")
page_console = TestClient(app).get(L).json()
j2 = TestClient(app)
check(j2.post(FD + "/login", json={"username": "james", "password": "james-own-pw"}).json()["as"] == "hub" and j2.get(L).json() == page_console,
      "James signed in through the front door gets the same landing page as before")
check("<LandingPageBody" in web_landing or "LandingPageBody" in (HERE / "web" / "shell.tsx").read_text(), "the landing page body is still drawn for James")
# The first page on James's domain is the hub's sign-in wall, not the landing page: Brett's admin login works from it.
# The proxy hands the hub's form (POST /auth/login) and the wall question of an admin-cookie browser to the plugin's
# device routes; the console then sees the admin login as a signed wall *user* holding this plugin only.
print("admin login from the hub's sign-in wall")
import wall as _wall  # noqa: E402

aa = sys.modules["axf_console_plugins.hub_landing.admin_auth"]
from fastapi import Depends, HTTPException, Request  # noqa: E402

WALL_HOST = "james.example.test"
fake_hub = os.environ["AXF_MCP_HUB_URL"]
os.environ.update(AXF_TRUST_WALL="1", AXF_WALL_SECRET="w" * 40, AXF_WALL_HUB_DIRECT=fake_hub, AXF_MCP_HUB_URL=f"https://{WALL_HOST}")


def console_auth(request: Request) -> None:
    """The console's own plugin auth (main.py _plugin_auth) for a browser behind the wall: signed headers or nothing."""
    who = _wall.wall_caller(request.headers)
    if not who or not _wall.plugin_granted(who, "hub-landing", frozenset(), frozenset({"hub-landing"}) if manifest.get("userGrantable") else frozenset()):
        raise HTTPException(401, "console token required")
    request.state.axf_user = who


manifest = json.loads((HERE / "plugin.json").read_text())
check(manifest.get("deviceRoutes") is True and manifest.get("userGrantable") is True, "the plugin's sign-in routes need no console token, and its routes can be opened for one wall user")
wapp = FastAPI()
wapp.include_router(landing_pkg.router, prefix="/api/plugins/hub-landing", dependencies=[Depends(console_auth)])
wapp.include_router(landing_pkg.device_router, prefix="/api/plugins/hub-landing/device")
WL, WV, WP = "/api/plugins/hub-landing/device/wall/login", "/api/plugins/hub-landing/device/wall/verify", "/api/plugins/hub-landing/landing"
FORM = {"content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "203.0.113.44", "x-forwarded-proto": "https"}


def browser():
    return TestClient(wapp, base_url=f"https://{WALL_HOST}", follow_redirects=False)


def through_wall(b, method, path, **kw):
    """One request the way the proxy sends it: ask the wall first, pass its signed headers on (a client's own are stripped)."""
    v = b.get(WV, headers={"x-forwarded-host": WALL_HOST, "x-forwarded-uri": path, "x-forwarded-method": method})
    if v.status_code != 200:
        return v
    return b.request(method, path, headers={**{k: v.headers[k] for k in ("x-auth-user", "x-auth-role", "x-auth-perms", "x-auth-via", "x-auth-sig")},
                                            "origin": f"https://{WALL_HOST}"}, **kw)


lg.throttle.ok("front-door|203.0.113.44")
admin_file.unlink()  # a brand-new admin login again
w1 = browser()
v = w1.get(WV, headers={"x-forwarded-host": WALL_HOST, "x-forwarded-uri": "/api/me?x=1"})
check(v.status_code == 302 and v.headers["location"] == "/auth/login?rd=%2Fapi%2Fme%3Fx%3D1", "without the admin login the wall sends the browser to the hub's sign-in page")
check(w1.get(WP).status_code == 401, "and the console itself answers nothing without signed wall headers")
calls_before = len(hub_calls)
r = w1.post(WL, content="username=admin&password=admin&rd=%2F", headers=FORM)
check(r.status_code == 303 and r.headers["location"] == "/" and w1.cookies.get("axp_hub_landing_admin_first") and not w1.cookies.get("axp_hub_landing_admin"),
      "admin / admin on the hub's sign-in page is taken and sent to the page, with no admin session yet")
check(len(hub_calls) == calls_before, "admin / admin typed there is never sent to the hub")
v = w1.get(WV, headers={"x-forwarded-host": WALL_HOST, "x-forwarded-uri": "/"})
who = _wall.wall_caller({**{k: v.headers.get(k, "") for k in ("x-auth-user", "x-auth-role", "x-auth-perms", "x-auth-via", "x-auth-sig")}, "host": WALL_HOST})
check(v.status_code == 200 and who is not None and who.name == "admin" and who.admin is False and who.perms == frozenset({"console.plugin.hub-landing"}),
      "the wall lets that browser in as a signed wall user holding this plugin only, never a console admin")
check(_wall.wall_caller({**{k: v.headers.get(k, "") for k in ("x-auth-user", "x-auth-role", "x-auth-perms", "x-auth-via", "x-auth-sig")}, "host": "other.example.test"}) is None,
      "its signature is for James's domain only")
fd1 = through_wall(w1, "GET", WP + "/front-door").json()
check(fd1["signedIn"] is False and fd1["mustChange"] is True and fd1["ticket"], "the page that opens knows the new admin password is owed right now")
check(through_wall(w1, "GET", WP).status_code == 200 and all(through_wall(w1, "GET", p).status_code == 403 for p in (WP + "/admin/log", WP + "/files", WP + "/access", "/api/plugins/hub-landing/james/files"))
      and through_wall(w1, "PUT", WP, json={"title": "x"}).status_code == 403,
      "before the new password is set it reaches the sign-in routes and the page document, nothing else")
check(through_wall(w1, "POST", WP + "/admin/password", json={"ticket": fd1["ticket"], "password": "admin", "confirm": "admin"}).status_code == 400, "admin is refused as the new password")
s = through_wall(w1, "POST", WP + "/admin/password", json={"ticket": fd1["ticket"], "password": "wall-admin-pw", "confirm": "wall-admin-pw"})
check(s.status_code == 200 and s.json()["signedIn"] is True and w1.cookies.get("axp_hub_landing_admin") and not w1.cookies.get("axp_hub_landing_admin_first"),
      "the forced new password signs him in as admin and the first-sign-in ticket is gone")
check(through_wall(w1, "GET", WP + "/front-door").json()["as"] == "admin" and through_wall(w1, "GET", WP + "/admin/log").status_code == 200,
      "he lands on the admin panel: the access log opens")
r = browser().post(WL, content="username=admin&password=admin", headers=FORM)
check(r.status_code == 303 and r.headers["location"] == "/auth/login?err=bad" and hub_calls[-1][2]["username"] == "admin",
      "admin / admin stops working there once his password is set (the hub, which has no such account, refuses it)")
w2 = browser()
r = w2.post(WL, content="username=Admin&password=wall-admin-pw&rd=%2Fsomewhere", headers=FORM)
check(r.status_code == 303 and r.headers["location"] == "/" and w2.cookies.get("axp_hub_landing_admin"), "his own password on the hub's sign-in page signs him straight in")
check(through_wall(w2, "GET", WP + "/front-door").json()["as"] == "admin" and through_wall(w2, "GET", WP + "/admin/log").status_code == 200
      and through_wall(w2, "GET", WP + "/access").status_code == 200, "and opens the admin panel: access log and accounts")
check(all(through_wall(w2, "GET", p).status_code == 403 for p in (WP + "/files", WP + "/picture", "/api/plugins/hub-landing/james/files", "/api/plugins/hub-landing/james/backups")),
      "walled: from the hub's sign-in page too, the admin login never reaches James's files, galleries or backups")
rows = through_wall(w2, "GET", WP + "/admin/log").json()["log"]
check(any(x["event"] == "login" and x["ok"] and x["ip"] == "203.0.113.44" for x in rows) and any(x["event"] == "login-failed" and "hub sign-in page" in x["detail"] for x in rows)
      and "wall-admin-pw" not in json.dumps(rows), "every sign-in there, good or bad, is in the access log with its address, never the password")
check(through_wall(w2, "POST", WP + "/admin/logout").status_code == 200 and w2.get(WV, headers={"x-forwarded-host": WALL_HOST}).status_code == 302,
      "signing out ends it: the wall sends that browser back to the hub's sign-in page")
# everyone else's sign-in on that page is the hub's, untouched
wj = browser()
r = wj.post(WL, content="username=james&password=james-own-pw&rd=%2Fgallery", headers={**FORM, "cookie": "pref=1"})
last = hub_calls[-1][2]
check(r.status_code == 303 and r.headers["location"] == "/" and "axhub_session=front-u-james" in r.headers["set-cookie"],
      "James's sign-in on the same page gets the hub's own answer: its redirect and its session cookie")
check(last == {"username": "james", "origin": f"https://{WALL_HOST}", "host": WALL_HOST, "for": "203.0.113.44", "relay": "1", "rd": "/gallery"},
      "it reached the hub's container as the form sent it, under the hub's own address, with James's address and the no-loop mark")
r = browser().post(WL, content="username=james&password=wrong", headers=FORM)
check(r.status_code == 303 and r.headers["location"] == "/auth/login?err=bad" and "set-cookie" not in r.headers, "a wrong password for James is the hub's to refuse, shown on its own page")
# a hub user who was granted the plugin is not the admin login
import axf_server.wall as _fw  # noqa: E402
_sig = lambda name, perms: {"x-auth-user": name, "x-auth-role": "user", "x-auth-perms": perms, "x-auth-via": "session", "host": WALL_HOST,  # noqa: E731
                            "x-auth-sig": _fw.sign("w" * 40, name, "user", perms, WALL_HOST, int(__import__("time").time()))}
check(browser().get(WP, headers=_sig("sam", "console.plugin.hub-landing")).status_code == 403 and browser().get(WP, headers=_sig("admin", "console.plugin.hub-landing")).status_code == 403,
      "a hub user granted this plugin, even one named admin, gets nothing without the admin login's own session")
stale = browser()
stale.cookies.set("axp_hub_landing_admin", "not.a-real-session")
v = stale.get(WV, headers={"x-forwarded-host": WALL_HOST, "x-forwarded-uri": "/"})
check(v.status_code == 302 and "axp_hub_landing_admin=" in v.headers["set-cookie"] and "Max-Age=0" in v.headers["set-cookie"], "a dead admin cookie is dropped and the browser goes back to the hub's sign-in page")
both = browser()
both.post(WL, content="username=admin&password=wall-admin-pw", headers=FORM)
both.cookies.set("axhub_session", "james-hub-cookie")
v = both.get(WV, headers={"x-forwarded-host": WALL_HOST, "x-forwarded-uri": "/"})
check(v.status_code == 200 and v.headers["x-auth-user"] == "james" and v.headers["x-auth-sig"] == "hub-signed-u-james" and both.cookies.get("axp_hub_landing_admin"),
      "with a session on this hub in the browser the wall answer is the hub's own, fetched and passed back as it came")
gone = browser()
gone.cookies.set("axhub_session", "ended-hub-session")
gone.cookies.set("axp_hub_landing_admin", "not.a-real-session")
v = gone.get(WV, headers={"x-forwarded-host": WALL_HOST, "x-forwarded-uri": "/api/me"})
check(v.status_code == 302 and v.headers["location"] == "/auth/login?rd=%2Fapi%2Fme" and "axp_hub_landing_admin=" in v.headers["set-cookie"],
      "a dead hub cookie with a dead admin cookie gets the hub's way to its sign-in page, and the dead admin cookie is dropped")

# The real cause of admin / admin bouncing back to the sign-in page on Brett's phone (Dec 20 2026): his own hub sets its
# session cookie for every amberxai.com name, so his browser carries an axhub_session to James's domain that James's
# hub has never heard of. It is no session here and must not close the admin path anywhere on the way.
lg.throttle.ok("front-door|203.0.113.44")
admin_file.unlink()  # a brand-new admin login again
ph = browser()
ph.cookies.set("axhub_session", "bretts-own-hub-session")  # from Brett's hub, unknown to this one
v = ph.get(WV, headers={"x-forwarded-host": WALL_HOST, "x-forwarded-uri": "/"})
check(v.status_code == 302 and v.headers["location"].startswith("/auth/login"), "that browser is signed in nowhere here: it gets the hub's sign-in page")
r = ph.post(WL, content="username=admin&password=admin&rd=%2F", headers=FORM)
check(r.status_code == 303 and r.headers["location"] == "/" and ph.cookies.get("axp_hub_landing_admin_first"), "admin / admin from that box is taken with the other hub's cookie in the browser")
v = ph.get(WV, headers={"x-forwarded-host": WALL_HOST, "x-forwarded-uri": "/"})
check(v.status_code == 200 and v.headers["x-auth-user"] == "admin" and v.headers["x-auth-perms"] == "console.plugin.hub-landing",
      "and the wall lets it in: another hub's cookie is not a session on this hub")
session_asks = sum(1 for c in hub_calls if c[1] == "/auth/api/session")
for _ in range(5):
    ph.get(WV, headers={"x-forwarded-host": WALL_HOST, "x-forwarded-uri": "/assets/x.js"})
check(sum(1 for c in hub_calls if c[1] == "/auth/api/session") == session_asks, "the hub is asked about that cookie once, not on every request")
fdp = through_wall(ph, "GET", WP + "/front-door").json()
check(fdp["signedIn"] is False and fdp["mustChange"] is True and fdp["ticket"] and fdp["passwordMin"] == 10, "the page opens on the new-password form right away")

# The same two cookies on James's sign-in (Dec 21 2026): after james / password his browser carries this hub's own session
# and Brett's hub's cookie under the one name, in either order. The page reads the one that is a session here, so he is
# signed in, never sent back to the sign-in page.
HUB_SESSIONS["james-beside-brett"] = "u-james"
_wall_origin, os.environ["AXF_MCP_HUB_URL"] = os.environ["AXF_MCP_HUB_URL"], fake_hub  # the session is asked of the hub itself
for order in (("bretts-own-hub-session", "james-beside-brett"), ("james-beside-brett", "bretts-own-hub-session")):
    two = TestClient(app)
    d = two.get(FD, headers={"cookie": "; ".join(f"axhub_session={c}" for c in order)}).json()
    check(d["signedIn"] is True and d["as"] == "hub" and d["user"] == "james",
          f"James is signed in with another hub's cookie beside his own ({'that one' if order[0].startswith('brett') else 'his own'} first)")
os.environ["AXF_MCP_HUB_URL"] = _wall_origin
check(through_wall(ph, "GET", WP).status_code == 200 and through_wall(ph, "GET", WP + "/files").status_code == 403, "with the page document and nothing of James's")
for bad, why in (("short", "10 characters"), ("admin", "10 characters"), ("Admin     ", "space"), ("    admin ", "space"), (" long-enough-pw", "space")):
    x = through_wall(ph, "POST", WP + "/admin/password", json={"ticket": fdp["ticket"], "password": bad, "confirm": bad})
    check(x.status_code == 400 and why in x.json()["detail"] and not ph.cookies.get("axp_hub_landing_admin"), f"a new password like {bad!r} is refused in plain words")
x = through_wall(ph, "POST", WP + "/admin/password", json={"ticket": fdp["ticket"], "password": "phone-admin-pw", "confirm": "phone-admin-pX"})
check(x.status_code == 400 and "don't match" in x.json()["detail"], "two different new passwords are refused in plain words")
s = through_wall(ph, "POST", WP + "/admin/password", json={"ticket": fdp["ticket"], "password": "phone admin+pw&1", "confirm": "phone admin+pw&1"})
check(s.status_code == 200 and s.json()["signedIn"] is True and ph.cookies.get("axp_hub_landing_admin") and not ph.cookies.get("axp_hub_landing_admin_first"),
      "setting it signs him in as admin")
check(through_wall(ph, "GET", WP + "/front-door").json()["as"] == "admin" and through_wall(ph, "GET", WP + "/admin/log").status_code == 200
      and through_wall(ph, "GET", WP + "/admin").json()["signedIn"] is True, "straight into the admin panel: the access log opens")
check(all(through_wall(ph, "GET", q).status_code == 403 for q in (WP + "/files", WP + "/picture", "/api/plugins/hub-landing/james/files", "/api/plugins/hub-landing/james/backups")),
      "walled all the same: the other hub's cookie opens none of James's files, galleries or backups")
check(through_wall(ph, "POST", WP + "/admin/logout").status_code == 200, "he signs out")
ph2 = browser()
ph2.cookies.set("axhub_session", "bretts-own-hub-session")
r = ph2.post(WL, content="username=admin&password=phone+admin%2Bpw%261&rd=%2F", headers=FORM)
check(r.status_code == 303 and r.headers["location"] == "/" and ph2.cookies.get("axp_hub_landing_admin"), "after that his own admin password signs him in from the same box")
check(ph2.get(WV, headers={"x-forwarded-host": WALL_HOST, "x-forwarded-uri": "/"}).status_code == 200
      and through_wall(ph2, "GET", WP + "/front-door").json()["as"] == "admin" and through_wall(ph2, "GET", WP + "/admin/log").status_code == 200,
      "and lands on the admin panel again")
r = browser().post(WL, content="username=admin&password=admin", headers=FORM)
check(r.status_code == 303 and r.headers["location"] == "/auth/login?err=bad", "admin / admin no longer works once his own password is set")
admin_file.unlink()
through_wall(w1, "GET", WP + "/front-door")  # (re-made below with the password the rest of this file uses)
_n = browser()
_n.post(WL, content="username=admin&password=admin", headers=FORM)
check(through_wall(_n, "POST", WP + "/admin/password", json={"password": "wall-admin-pw", "confirm": "wall-admin-pw"}).status_code == 200, "the ticket in the browser's cookie is enough to set the password")

# ── View as James: the admin panel's button opens his app as he sees it, read-only ──────────────────────────────────
print("view as James (read-only):")
XA = ("x-auth-user", "x-auth-role", "x-auth-perms", "x-auth-via", "x-auth-sig")
ask = lambda b, method, path, **h: b.get(WV, headers={"x-forwarded-host": WALL_HOST, "x-forwarded-uri": path, "x-forwarded-method": method, **h})  # noqa: E731
caller = lambda v: _wall.wall_caller({**{k: v.headers.get(k, "") for k in XA}, "host": WALL_HOST})  # noqa: E731
HF = "/api/plugins/any-other-plugin/files"  # the wall asks no plugin: any plugin's routes are refused the same way
check(TestClient(app).post(A + "/view-as").status_code == 403 and through_wall(browser(), "POST", WP + "/admin/view-as").status_code == 302,
      "only the admin login can start it: anyone else is refused, or sent to the hub's sign-in page")
va = browser()
va.post(WL, content="username=admin&password=wall-admin-pw", headers=FORM)
page_before = through_wall(va, "GET", WP).json()["landing"]
calls_before = len(hub_calls)
check(through_wall(va, "GET", WP + "/files").status_code == 403 and caller(ask(va, "GET", "/")).admin is False, "before it starts the admin login is walled as ever")
r = through_wall(va, "POST", WP + "/admin/view-as")
check(r.status_code == 200 and r.json() == {"viewing": True, "readOnly": True, "seconds": aa.VIEW_S} and "HttpOnly" in r.headers["set-cookie"]
      and va.cookies.get(aa.VIEW_COOKIE), "View as James starts from the admin panel: a signed view cookie the page's scripts can't read")
who = caller(ask(va, "GET", "/"))
check(who is not None and who.admin is True and who.name == "admin", "the wall now lets that browser in the way it lets James in, so every page of his app opens")
fd = through_wall(va, "GET", WP + "/front-door").json()
check(fd["as"] == "hub" and fd["signedIn"] is True and fd["viewing"] is True and through_wall(va, "GET", WP + "/admin").json()["viewing"] is True,
      "the page draws James's page, not the admin panel, and knows it is a view")
f = through_wall(va, "GET", WP + "/files")
check(f.status_code == 200 and any(x["name"] == "me.png" for x in f.json()["files"]) and through_wall(va, "GET", WP).json()["landing"] == page_before
      and through_wall(va, "GET", WP + "/picture").status_code != 403, "it reads what James reads: his page, his files and storage line, his pictures")
changes = [("PUT", WP, {"title": "Changed by the admin"}), ("POST", WP + "/reset", {}), ("POST", WP + "/two-step/turn-off", {"username": "james"}),
           ("POST", WP + "/access/reset-password", {"username": "james", "password": "x" * 12, "confirm": "x" * 12}),
           ("PUT", HF + "/settings", {"quotaBytes": 1}), ("POST", HF + "/uploads", {"name": "x.txt", "size": 1}), ("DELETE", HF + "/me.png", None),
           ("PATCH", "/api/plugins/any-other-plugin/albums/a1", {"name": "x"}), ("POST", "/api/plugins/any-other-plugin/setup", {}), ("POST", "/api/ws-ticket", {})]
got = [through_wall(va, m, path, **({"json": body} if body is not None else {})) for m, path, body in changes]
check(all(x.status_code == 403 and x.json()["detail"] == aa.READ_ONLY for x in got),
      "every request that would change something is refused at the wall, in this plugin and every other one (Files, any other plugin, the console itself)")
check(ask(va, "GET", HF + "/ws", upgrade="websocket").status_code == 403 and va.get(WV, headers={"x-forwarded-host": WALL_HOST, "x-forwarded-uri": "/"}).status_code == 403,
      "a live socket is not a read, and a request the proxy names no method for is taken as a change")
signed = {**{k: ask(va, "GET", "/").headers[k] for k in XA}, "origin": f"https://{WALL_HOST}"}
direct = [va.put(WP, headers=signed, json={"title": "Changed by the admin"}), va.post(WP + "/reset", headers=signed, json={}),
          va.put("/api/plugins/hub-landing/james/storage", headers=signed, json={"quotaBytes": 1})]
check(all(x.status_code == 403 and x.json()["detail"] == aa.READ_ONLY for x in direct), "past the wall the page's own routes refuse a change too")
check(through_wall(va, "GET", WP).json()["landing"] == page_before and (DATA / "files" / "me.png").read_bytes() == b"\x89PNG", "nothing of James's changed")
check(len(hub_calls) == calls_before and not va.cookies.get(lg.HUB_COOKIE) and "axhub_session" not in json.dumps([dict(x.headers) for x in got + [r]]),
      "James's own sign-in is never used, made or ended: nothing here can sign him out")
check(through_wall(va, "GET", WP + "/admin/log").status_code == 200, "the access log still opens for the admin login")
r = through_wall(va, "POST", WP + "/admin/view-as/stop")
check(r.status_code == 200 and r.json() == {"viewing": False} and not va.cookies.get(aa.VIEW_COOKIE), "Back to admin ends the view")
check(through_wall(va, "GET", WP + "/front-door").json()["as"] == "admin" and through_wall(va, "GET", WP + "/files").status_code == 403
      and caller(ask(va, "GET", "/")).admin is False and caller(ask(va, "GET", "/")).perms == frozenset({"console.plugin.hub-landing"}),
      "and he is on the admin panel again, walled as before")
details = [x["detail"] for x in through_wall(va, "GET", WP + "/admin/log").json()["log"] if x["event"] == "action"]
check("view as James: started (read-only)" in details and "view as James: back to admin" in details
      and any(d.startswith(f"view as James: refused PUT {HF}/settings") for d in details)
      and any(d.startswith("view as James: refused PUT /api/plugins/hub-landing/landing") for d in details),
      "starting it, leaving it and every refused change is in the admin access log")
through_wall(va, "POST", WP + "/admin/view-as")
old_view = va.cookies.get(aa.VIEW_COOKIE)
check(through_wall(va, "POST", WP + "/admin/logout").status_code == 200 and not va.cookies.get(aa.VIEW_COOKIE) and ask(va, "GET", "/").status_code == 302,
      "signing the admin login out while viewing is allowed and ends both")
lone = browser()
lone.cookies.set(aa.VIEW_COOKIE, old_view)
check(ask(lone, "GET", "/").status_code == 302, "a view cookie without the admin session opens nothing")
forged = browser()
forged.post(WL, content="username=admin&password=wall-admin-pw", headers=FORM)
forged.cookies.set(aa.VIEW_COOKIE, "bm90LXJlYWw.0000")
check(caller(ask(forged, "GET", "/")).admin is False and through_wall(forged, "GET", WP + "/files").status_code == 403, "a made-up view cookie is not a view: still walled")
again = browser()
again.post(WL, content="username=admin&password=wall-admin-pw", headers=FORM)
check(through_wall(again, "POST", WP + "/admin/view-as").status_code == 200 and again.cookies.get(aa.VIEW_COOKIE)
      and again.post(WL, content="username=admin&password=wall-admin-pw", headers=FORM).status_code == 303 and not again.cookies.get(aa.VIEW_COOKIE)
      and through_wall(again, "GET", WP + "/front-door").json()["as"] == "admin", "a new admin sign-in starts on the admin panel, not in the view")
_view = (HERE / "web" / "viewAsJames.tsx").read_text()
_index = (HERE / "web" / "index.tsx").read_text()
_admin = (HERE / "web" / "adminLog.tsx").read_text()
check("<ViewAsJamesPanel />" in _admin.split("export function AdminHome")[1] and 'id="mcplanding-view-as-james"' in _view and ">View as James</Button>" in _view,
      "the admin panel has the View as James button")
check("[VIEW_AS_SLOT]: [{ id: 'hub-landing.view-as-james', render: () => <ViewAsJamesBar /> }]" in _index and "VIEW_AS_SLOT = 'app.frame.top'" in _view
      and 'id="mcplanding-back-to-admin"' in _view and ">Back to admin</Button>" in _view and "if (!on) return null;" in _view,
      "while viewing, Back to admin sits above every page of his app, and nowhere else")
check("registerViewAsActions(rt)" in _index and "rt.actions.register('mcplanding.view-as-james'" in _view and "rt.actions.register('mcplanding.back-to-admin'" in _view,
      "both are commands too (voice, REST, MCP)")
check("ViewAsJames" not in (HERE / "web" / "jamesSettings.tsx").read_text() and "view-as" not in (HERE / "assets" / "james-app.json").read_text(),
      "nothing of it is in James's own settings or menus")

# ── Desktop and Shell open after a fresh login (Brett, Dec 20 2026, on James's site: "Click on desktop or shell. It
# says landing token required."). The words were the page's own for a 401: the browser's sign-in was gone (the admin
# login had signed out) and the page kept in memory still drew the Show switch, so the wall refused every pick. ─────
print("desktop and shell open after a fresh login:")
_desk = (HERE / "web" / "desktop.tsx").read_text()
_land = (HERE / "web" / "landing.tsx").read_text()


def as_james(b, method, path, **kw):
    """One request of James's browser the way his hub's wall passes it on: signed in on the hub, let in as his hub's admin."""
    signed = {"x-auth-user": "james", "x-auth-role": "admin", "x-auth-perms": "", "x-auth-via": "session",
              "x-auth-sig": _fw.sign("w" * 40, "james", "admin", "", WALL_HOST, int(__import__("time").time())), "origin": f"https://{WALL_HOST}"}
    return b.request(method, path, headers=signed, **kw)


home_before = through_wall(again, "GET", WP).json()["landing"]["home"]
fresh = browser()
r = fresh.post(WL, content="username=james&password=james-own-pw&rd=%2F", headers=FORM)
check(r.status_code == 303 and r.headers["location"] == "/" and "axhub_session=" in r.headers["set-cookie"], "James signs in afresh on his hub's sign-in page")
fresh.cookies.set("axhub_session", r.headers["set-cookie"].split("axhub_session=", 1)[1].split(";")[0])
check(as_james(fresh, "GET", WP).status_code == 200 and as_james(fresh, "GET", WP + "/front-door").json()["as"] == "hub", "his page opens: no token asked")
for pick, name in (("desktop", "Desktop"), ("shell", "Shell"), ("landing", "the landing page")):
    r = as_james(fresh, "PUT", WP, json={"home": pick})
    check(r.status_code == 200 and r.json()["landing"]["home"] == pick and as_james(fresh, "GET", WP).json()["landing"]["home"] == pick,
          f"James picks {name} on the Show switch: it opens and stays picked (no token error)" + ("" if r.status_code == 200 else f": {r.status_code} {r.text[:200]}"))
as_james(fresh, "PUT", WP, json={"home": "desktop"})  # what James left picked
# the admin login, through View as James: both open in his browser, read-only (nothing of James's is saved)
vj = browser()
r = vj.post(WL, content="username=admin&password=wall-admin-pw", headers=FORM)
check(r.status_code == 303 and through_wall(vj, "POST", WP + "/admin/view-as").status_code == 200, "the admin login signs in afresh and opens View as James")
seen_page = through_wall(vj, "GET", WP)
check(seen_page.status_code == 200 and seen_page.json()["landing"]["home"] == "desktop" and through_wall(vj, "GET", WP + "/admin").json()["viewing"] is True,
      "the view opens on what James picked (the desktop), and the page knows it is a view")
tries = [through_wall(vj, "PUT", WP, json={"home": pick}) for pick in ("shell", "landing", "desktop")]
check(all(x.status_code == 403 and x.json()["detail"] == aa.READ_ONLY for x in tries) and as_james(fresh, "GET", WP).json()["landing"]["home"] == "desktop",
      "a pick saved from the view would be refused as read-only (never a token error), and James's own pick is untouched")
_set_home = _desk.split("export async function setHome")[1].split("\nasync function")[0]
check("if (await viewingAs.load())" in _set_home and "landingPage.show(home)" in _set_home and _set_home.index("landingPage.show(home)") < _set_home.index("saveNow(")
      and "import { viewingAs } from './viewAsJames';" in _desk,
      "so while viewing as James the Show switch opens Desktop and Shell in that browser only: nothing is sent, nothing is refused")
check("let shownHome: Home | null = null;" in _land and "const l = shown(r.landing);" in _land and "show(home: Home): boolean {" in _land
      and "saved: (l: Landing, keepEditing = false) => { shownHome = null;" in _land,
      "the launcher picked in the view stays on screen when the page is read again, and a real save ends it")
check("onChange={(v) => { setBusy(true); void setHome(rt, v as Home).finally(() => setBusy(false)); }}" in _desk
      and all(f"<HomeSwitch where={w} />" in t for w, t in (('"landing"', _land), ("{where}", _land), ('"desktop"', _desk))),
      "the Show switch is still on the landing page, the desktop and in settings, and still picks among the three")
# signed out (the sign-in ended, or the admin login signed out): the sign-in page, never "Console token required"
check(through_wall(vj, "POST", WP + "/admin/logout").status_code == 200 and ask(vj, "PUT", WP).status_code == 302 and vj.put(WP, json={"home": "shell"}).status_code == 401
      and as_james(fresh, "GET", WP).json()["landing"]["home"] == "desktop",
      "after the admin login signs out that browser is let in nowhere: a pick from a page still on screen is refused")
check("(e as { status?: number } | null)?.status === 401 && typeof document !== 'undefined' && document.documentElement.hasAttribute(APP_ATTR)" in _land
      and "import { APP_ATTR } from './app';" in _land and "export const APP_ATTR = 'data-axp-hub-app';" in (HERE / "web" / "app.ts").read_text(),
      "in a hub's own app a 401 is a sign-in that ended, not a missing console token (Brett's console keeps its own words)")
_save_now = _land.split("export async function saveNow")[1].split("\nexport async function saveDraft")[0]
check("if (signInEnded(e)) { rt.toast(SIGNED_OUT, 'warning', SIGN_IN_TITLE); signInAgain(); return false; }" in _save_now
      and _save_now.index("signInEnded(e)") < _save_now.index("couldn\\'t be saved") and "window.location.assign('/');" in _land.split("export function signInAgain")[1].split("\n}")[0],
      "a pick made after the sign-in ended says so and opens the sign-in page")
_check_fn = _land.split("export function LandingPage()")[1].split("function LandingPageBody")[0]
check("if (signInEnded(e)) { adminOnly.set(false); setStep('ended'); signInAgain(); return; }" in _check_fn and "if (step === 'ended') return <SignedOut />;" in _check_fn
      and _check_fn.index("if (step === 'ended')") < _check_fn.index("return <LandingPageBody />"),
      "signed out, the page kept in memory is not drawn again (no Show switch to be refused): the sign-in page opens")
check("REOPEN_EVERY_MS" in _land.split("export function signInAgain")[1].split("\n}")[0] and 'id="mcplanding-sign-in-again"' in _land
      and "rt.actions.register('mcplanding.sign-in-again'" in _land and "rt.dispatch('mcplanding.sign-in-again')" in _land,
      "opening the sign-in page can never loop, and Sign in again is a button and a command (voice, REST, MCP)")
as_james(fresh, "PUT", WP, json={"home": home_before})
lg.throttle.ok("front-door|203.0.113.44")

async def _skip_wait(_s):
    return None


lg.asyncio = types.SimpleNamespace(sleep=_skip_wait)  # the slow-down's waits, skipped here (timed further down)
where = [browser().post(WL, content="username=admin&password=guess", headers=FORM).headers["location"] for _ in range(lg.PAUSE_AT + 1)]
lg.asyncio = __import__("asyncio")
check(where[:lg.PAUSE_AT] == ["/auth/login?err=bad"] * lg.PAUSE_AT and where[-1] == "/auth/login?err=busy",
      "wrong admin passwords typed there are slowed down, then that address is paused; the account is never locked")
lg.throttle.ok("front-door|203.0.113.44")
r = browser().post(WL, content="username=admin&password=wall-admin-pw", headers=FORM)
check(r.status_code == 303 and r.headers["location"] == "/", "and the right password still gets in afterwards")
_c = (HERE / "assets" / "james-hub.compose.yml").read_text(encoding="utf-8")
check("Path(`/auth/login`) && Method(`POST`) && !HeaderRegexp(`X-Axf-Wall-Relay`" in _c and "replacepath.path: /api/plugins/hub-landing/device/wall/login\n" in _c
      and "axhub-james-web-login.middlewares: axhub-james-web-strip,axhub-james-web-login\n" in _c,
      "the proxy hands only the hub's sign-in form to the pages container, X-Auth-* stripped, and never a sign-in the container passed on")
check(f"HeaderRegexp(`Cookie`, `(^|; *){aa.COOKIE}(_first)?=`)" in _c and not any(lg.HUB_COOKIE in l for l in _c.splitlines() if ".rule:" in l) and aa.FIRST_COOKIE == aa.COOKIE + "_first"
      and "adminwall.forwardauth.address: http://axhub-james-web:7090/api/plugins/hub-landing/device/wall/verify\n" in _c
      and "axhub-james-web-admin.middlewares: axhub-james-web-strip,axhub-james-web-adminwall\n" in _c
      and "axhub-james-web-wall.forwardauth.address: https://${JAMES_DOMAIN}/auth/verify" in _c,
      "a browser with the admin cookie asks the pages container at the wall, whatever hub cookie it carries (never judged by the proxy); everyone else keeps the hub's wall")
_look = next(l for l in _c.splitlines() if "routers.axhub-james-web-look.rule:" in l)
check("Method(`GET`)" in _look and "Path(`/data/shared/settings/appearance.json`)" in _look and "QueryRegexp(`watch`, `^shared/settings/(appearance|looks/[a-z0-9-]+)\\.json$$`)" in _look
      and f"HeaderRegexp(`Cookie`, `(^|; *){aa.COOKIE}(_first)?=`)" in _look and "axhub_session" not in _look
      and "PathPrefix" not in _look and "axhub-james-web-look.service: axhub-james\n" in _c
      and "axhub-james-web-look.middlewares: axhub-james-web-strip,axhub-james-web-lookwall,axhub-james-web-looktoken\n" in _c
      and "lookwall.forwardauth.address: http://axhub-james-web:7090/api/plugins/hub-landing/device/wall/verify\n" in _c
      and "lookwall.forwardauth.authResponseHeaders" not in _c
      and "looktoken.headers.customrequestheaders.Authorization: Bearer ${AXHUB_MCP_TOKEN:?" in _c
      and "AXHUB_MCP_TOKEN" not in _c.split("    environment:")[1].split("    volumes:")[0],
      "the admin login's pages get the hub's look: read only, the look documents only, after the pages container said the admin session is good; the hub's token stays in the proxy")
check("AXF_WALL_HUB_DIRECT: http://axhub-james:8080\n" in _c and "container_name: axhub-james\n" in (HERE.parents[1] / "docker-compose.james.yml").read_text()
      and 'PORT: "8080"' in (HERE.parents[1] / "docker-compose.james.yml").read_text(), "sign-ins passed on go straight to James's hub container")
web_landing = (HERE / "web" / "landing.tsx").read_text()
check("useState(first)" in web_landing and "d.mustChange" in web_landing, "the page opens on the new-password form when admin / admin came from the hub's sign-in page")
for k in ("AXF_TRUST_WALL", "AXF_WALL_SECRET", "AXF_WALL_HUB_DIRECT"):
    os.environ.pop(k, None)
admin_file.write_text(admin_saved)  # back to the admin login the earlier checks set
hsrv.shutdown()
os.environ.pop("AXF_MCP_HUB_URL", None)

# ── wrong passwords slow down, then pause that address; never the account ─────────────────────────────────────────
print("wrong passwords slow down:")
waits: list[float] = []


async def _no_wait(s):
    waits.append(s)


lg.asyncio = types.SimpleNamespace(sleep=_no_wait)  # record the waits instead of sitting through them
lg.throttle.ok("admin|203.0.113.7")
bad = {"X-Forwarded-For": "203.0.113.7"}
codes = [TestClient(app).post(A + "/login", json={"username": "admin", "password": "wrong-guess"}, headers=bad).status_code for _ in range(5)]
check(codes == [401] * 5 and waits == [1.0, 2.0], "the first 3 wrong passwords cost nothing, then each waits longer (1 s, 2 s, …)")
r = TestClient(app).post(A + "/login", json={"username": "admin", "password": "wrong-guess"}, headers=bad)
check(r.status_code == 429 and waits[-1] == 4.0, "after that this address is told to wait, and still waits before the answer")
r = TestClient(app).post(A + "/login", json={"username": "admin", "password": "brett-admin-pw"}, headers={"X-Forwarded-For": "198.51.100.9"})
check(r.status_code == 200 and r.json()["signedIn"] is True, "Brett from his own address gets straight in: the account is never locked")
check(any(x["event"] == "login-failed" and x["ip"] == "203.0.113.7" for x in brett.get(A + "/log").json()["log"]), "the wrong tries are in the access log with their address")
clock = [1000.0]
t = lg.Throttle(clock=lambda: clock[0])
for _ in range(lg.PAUSE_AT):
    t.fail("k")
try:
    t.check("k")
    check(False, "paused after PAUSE_AT wrong tries")
except lg.GuardError as e:
    check(e.status == 429 and e.retry_after > 0, f"after {lg.PAUSE_AT} wrong tries the address is paused (429 with Retry-After)")
clock[0] += lg.PAUSE_S + 1
check(t.check("k") == 0.0, "the pause ends by itself")
for _ in range(4):
    t.fail("k")
check(t.delay("k") == 2.0 and (t.ok("k") or t.delay("k") == 0.0), "a right answer clears the count")
lg.asyncio = __import__("asyncio")

# ── files on disk are plain files Brett can open; the storage cap still holds ─────────────────────────────────────
print("files on disk and the storage cap:")
u = c.post(F + "/uploads", json={"name": "notes.txt", "size": 11}).json()
c.put(f"{F}/uploads/{u['id']}?offset=0", content=b"hello james")
check((DATA / "files" / "notes.txt").read_bytes() == b"hello james" and (DATA / "files" / "me.png").read_bytes() == b"\x89PNG",
      "James's files are normal files on disk, readable as they were uploaded (no encryption)")
check(c.put(F + "/settings", json={"quotaBytes": 20, "warnPercent": 50}).json() == {"quotaBytes": 20, "warnPercent": 50}, "a storage cap is set")
s = c.get(F + "/storage").json()
check(s["used"] == 15 and s["quota"] == 20 and s["left"] == 5 and s["level"] == "warn", "the storage line counts what is used and warns past the warning point")
r = c.post(F + "/uploads", json={"name": "big.bin", "size": 6})
check(r.status_code == 507, "a file bigger than what is left under the cap is refused")
check(c.post(F + "/uploads", json={"name": "tiny.bin", "size": 5}).status_code == 200, "one that fits is taken")
check(c.get(F + "/storage").json()["level"] == "full", "at the cap the storage line says full")
check(c.put(F + "/settings", json={"quotaBytes": -1}).status_code == 400, "a negative cap is refused")
check(c.put(F + "/settings", json={"quotaBytes": 0}).status_code == 200 and c.post(F + "/uploads", json={"name": "big.bin", "size": 6}).status_code == 200, "0 = no cap")

# ── a backup really restores: install.mjs's tick, run against a stand-in docker that runs tar on local folders ────────
print("a backup restores (install.mjs --james-backup-tick):")
FAKE = DATA / "fakebin"
FAKE.mkdir()
VOLS = DATA / "vols"
DOCKER_LOG = DATA / "docker.log"
(FAKE / "docker").write_text(f"""#!{sys.executable}
import os, re, shutil, subprocess, sys, tempfile
VOLS, LOG = {str(VOLS)!r}, {str(DOCKER_LOG)!r}
a = sys.argv[1:]
open(LOG, "a").write(" ".join(a) + "\\n")
if a[:2] == ["volume", "inspect"]:
    sys.exit(0 if os.path.isdir(os.path.join(VOLS, a[2])) else 1)
if a[:2] == ["container", "inspect"]:
    print("true"); sys.exit(0)
if a[0] in ("pause", "unpause", "stop", "start", "rm"):
    sys.exit(0)
if a[0] != "run":
    sys.exit(2)
i, mounts = 1, []
while a[i].startswith("-"):
    if a[i] == "-v":
        src, dst, *ro = a[i + 1].split(":")
        mounts.append((src if src.startswith("/") else os.path.join(VOLS, src), dst, bool(ro)))
        i += 2
    elif a[i] in ("--network",):
        i += 2
    else:
        i += 1
cmd = a[i + 1:]
root = tempfile.mkdtemp()
for src, dst, ro in mounts:
    shutil.copytree(src, root + dst, dirs_exist_ok=True)
fix = lambda s: re.sub(r"(?<![\\w.])/(src|dst|in|out)(?=/|\\b)", lambda m: root + m.group(0), s)
r = subprocess.run([fix(x) for x in cmd], capture_output=True, text=True)
sys.stdout.write(r.stdout.replace(root, "")); sys.stderr.write(r.stderr.replace(root, ""))
for src, dst, ro in mounts:
    if not ro:
        for x in os.listdir(src):
            p = os.path.join(src, x); shutil.rmtree(p) if os.path.isdir(p) else os.remove(p)
        shutil.copytree(root + dst, src, dirs_exist_ok=True)
sys.exit(r.returncode)
""")
(FAKE / "docker").chmod(0o755)
for vol, rel, text in (("axhub-james-data", "axhub.db", "accounts v1"), ("axhub-james-projects", "notes/today.md", "note v1"), ("axhub-james-web-data", "files/store/me.png", "photo v1")):
    (VOLS / vol / rel).parent.mkdir(parents=True, exist_ok=True)
    (VOLS / vol / rel).write_text(text)
RDIR = DATA / "restore-backups"
benv = {**os.environ, "PATH": f"{FAKE}:{os.environ['PATH']}", "JAMES_BACKUP_DIR": str(RDIR)}
tick = lambda: _sp.run(["node", str(HERE / "install.mjs"), "--james-backup-tick"], capture_output=True, text=True, cwd=REPO, timeout=120, env=benv)  # noqa: E731
(RDIR / "requests").mkdir(parents=True)
(RDIR / "requests" / "request-backup").write_text("")
t1 = tick()
made = sorted(p.name for p in RDIR.glob("james-*-manual.tar.gz"))
check(t1.returncode == 0 and len(made) == 1, "Back up now: the tick makes one manual backup" + ("" if t1.returncode == 0 else f": {t1.stderr[-400:]}"))
for vol, rel, text in (("axhub-james-data", "axhub.db", "accounts v2"), ("axhub-james-projects", "notes/today.md", "note v2"), ("axhub-james-web-data", "files/store/me.png", "photo v2")):
    (VOLS / vol / rel).write_text(text)
(VOLS / "axhub-james-web-data" / "files" / "store" / "later.txt").write_text("made after the backup")
rsrv = bk.make_server(RDIR, BTOKEN, host="127.0.0.1", port=0)
threading.Thread(target=rsrv.serve_forever, daemon=True).start()
os.environ["AXF_JAMES_BACKUP_URL"] = f"http://127.0.0.1:{rsrv.server_address[1]}"
os.environ["AXF_JAMES_BACKUP_TOKEN"] = BTOKEN
check(c.post(JK + "/restore", json={"name": made[0], "confirm": made[0]}).status_code == 200, "Brett's console queues the restore")
open(DOCKER_LOG, "w").close()
t2 = tick()
check(t2.returncode == 0 and not (RDIR / "requests" / "request-restore").exists(), "the tick restores it" + ("" if t2.returncode == 0 else f": {t2.stderr[-400:]}"))
check((VOLS / "axhub-james-data" / "axhub.db").read_text() == "accounts v1" and (VOLS / "axhub-james-projects" / "notes" / "today.md").read_text() == "note v1"
      and (VOLS / "axhub-james-web-data" / "files" / "store" / "me.png").read_text() == "photo v1", "his accounts, notes and files are back as they were in the backup")
check(not (VOLS / "axhub-james-web-data" / "files" / "store" / "later.txt").exists(), "a file made after the backup is gone (each part is replaced, not merged)")
before = sorted(p.name for p in RDIR.glob("james-*-before-restore.tar.gz"))
check(len(before) == 1, "what was there before the restore was backed up first")
dl = DOCKER_LOG.read_text()
check(dl.index("stop -t 25 axhub-james-web") < dl.index("tar xzf") < dl.index("start axhub-james-web"), "his containers are stopped for the restore and started again")
ov = c.get(JK).json()
check(ov["pending"]["restore"] is None, "the console sees no restore waiting any more")
check(any(" ok restore " + made[0] in x for x in ov["log"]), "and the VPS's log line says it restored")
rsrv.shutdown()
for k in ("AXF_JAMES_BACKUP_URL", "AXF_JAMES_BACKUP_TOKEN"):
    os.environ.pop(k, None)


# ── everything in James's app is voice controlled (Brett, Dec 20 2026: "Make sure everything is voice controlled.") ──
print("everything in James's app can be said (jamesCommands.ts):")
import re as _vre  # noqa: E402
_VOICE_OWN = ("hub-landing", "hub-files", "hub-gallery", "hub-chatgpt", "hub-themes", "hub-banner", "hub-widgets", "hub-amber", "mcp-client")
check(set(_VOICE_OWN) == set(json.loads((HERE / "assets" / "james-app.json").read_text())["plugins"]["own"]), "the sweep covers every plugin of James's app")
_vsrc = {f: "".join(x.read_text() for x in sorted((HERE.parent / f / "web").glob("*.ts*"))) for f in _VOICE_OWN}
# every command his plugins register, read from their code: id, label, whether it takes words, what it does
_vacts = []
for _f, _text in _vsrc.items():
    _parts = _vre.split(r"(?=actions\.register\()", _text)
    for _chunk in _parts[1:]:
        _m = _vre.match(r"actions\.register\('([a-z0-9.-]+)'", _chunk)
        if not _m:
            continue
        _lab = _vre.search(r"label: (?:'((?:[^'\\]|\\.)*)'|\"((?:[^\"\\]|\\.)*)\")", _chunk)
        _eff = _vre.search(r"effect: '(\w+)'", _chunk)
        _vacts.append({"id": _m.group(1), "meta": {"label": (_lab.group(1) or _lab.group(2)) if _lab else "", "params": "params: true" in _chunk.split("\n  rt.actions.register(")[0][:900], "effect": _eff.group(1) if _eff else ""}})
check(len(_vacts) > 100 and {"mcpfiles.file-delete", "mcpgallery.share-album", "hubbanner.fix", "hubthemes.pick", "mcpdesktop.home", "mcplanding.view-as-james", "mcplanding.back-to-admin", "mcpjames.say"} <= {a["id"] for a in _vacts},
      f"the commands of his plugins are read from their code ({len(_vacts)})")
_voice_mts = r"""
import { readFileSync } from 'node:fs';
import * as V from '__WEB__/jamesCommands.ts';
type N = V.VoiceNode & { children: N[]; parentElement: N | null; clicks: number; focused: number };
function el(tagName: string, attrs: Record<string, string> = {}, kids: (N | string)[] = []): N {
  const n: N = {
    tagName: tagName.toUpperCase(), id: attrs.id ?? '', children: [], parentElement: null, clicks: 0, focused: 0,
    getAttribute: (a) => (a in attrs ? attrs[a]! : null),
    get textContent() { return kids.map((k) => (typeof k === 'string' ? k : k.textContent)).join(''); },
    click() { n.clicks++; }, focus() { n.focused++; },
  };
  for (const k of kids) if (typeof k !== 'string') { k.parentElement = n; n.children.push(k); }
  return n;
}
const btn = (label: string, attrs: Record<string, string> = {}) => el('button', attrs, [el('span', {}, [label])]);
// his app, drawn the way the real pages draw: the same addresses, ids and framework controls
const file = (name: string, slug: string) => el('li', { 'data-axf-target': `row:mcpfiles/${slug}` }, [el('strong', {}, [name]), btn('Download', { id: `mcpfiles-download-${slug}` }), btn('Delete', { id: `mcpfiles-delete-${slug}`, class: 'fx-btn fx-btn--danger' })]);
const filesPage = el('div', { 'data-axf-target': 'panel:mcpfiles.page' }, [btn('Upload files', { id: 'mcpfiles-upload' }), el('label', {}, ['Find files', el('input', { type: 'search' })]), el('input', { type: 'hidden', name: 'csrf' }),
  el('ul', {}, [file('report: final.pdf', 'report-final-pdf'), file('notes.txt', 'notes-txt')])]);
const photo = el('li', { 'data-axf-target': 'row:mcpgallery/beach-jpg' }, [el('button', { 'aria-label': 'Show beach.jpg' }, [el('img', { alt: 'beach.jpg' })]), btn('Share link')]);
const album = el('li', { 'data-axf-target': 'row:mcpgallery/album-a1' }, [el('button', { 'aria-label': 'Summer: 3 photos' }, [el('strong', {}, ['Summer'])])]);
const galleryPage = el('div', { 'data-axf-target': 'panel:mcpgallery.page' }, [btn('Albums', { id: 'mcpgallery-back' }), btn('Select', { id: 'mcpgallery-select' }), el('ul', {}, [photo, album])]);
const bannerItem = (slug: string, title: string, fix: string) => el('div', {}, [el('strong', {}, [title]), ...(fix ? [btn(fix, { id: `hubbanner-fix-${slug}` })] : []), btn('Dismiss', { id: `hubbanner-dismiss-${slug}` })]);
const banner = el('div', { 'data-axf-target': 'panel:hubbanner.items' }, [bannerItem('server', "The server isn't answering", 'Try again'), bannerItem('gallery', 'New: Gallery', 'Open'), bannerItem('storage', 'Storage is almost full', '')]);
const tabs = el('div', { role: 'tablist', 'aria-label': 'Settings' }, ["James's hub", 'Plugins', 'Files', 'Gallery', 'Themes', 'Banner'].map((t) => el('button', { role: 'tab' }, [t])));
const launcher = el('div', { role: 'radiogroup', 'aria-label': 'Your hub opens on' }, ['Landing page', 'Desktop', 'Shell'].map((t) => el('button', { role: 'radio' }, [t])));
const themes = el('div', { 'data-axf-target': 'panel:hubthemes.picker' }, ['Ocean', 'Forest', 'Paper'].map((t) => el('button', { 'aria-pressed': 'false', 'aria-label': `Use the ${t} theme` }, [el('span', { 'aria-hidden': 'true' }, ['Aa'])])));
const settings = el('div', { role: 'dialog' }, [tabs, launcher, themes, el('label', {}, ['Announce new things', el('input', { type: 'checkbox', role: 'switch' })]), btn('Edit the landing page', { id: 'mcpjames-edit-landing' }), btn('Files', { id: 'mcpjames-plugin-hub-files' })]);
const desk = el('div', { 'data-axp-hub-launcher': 'desktop' }, [el('ul', { 'data-axp-desk-area': 'grid' }, [el('li', { 'data-axp-desk-icon': 'photos', 'data-axp-desk-editing': 'no' }, [el('button', {}, [el('span', { class: 'axp-hub-landing-desk-label' }, ['Photos'])])])])]);
const admin = el('div', { 'data-axf-target': 'panel:mcplanding.view-as' }, [btn('View as James', { id: 'mcplanding-view-as-james' })]);
const bar = el('div', { role: 'region', 'aria-label': 'Viewing as James' }, [btn('Back to admin', { id: 'mcplanding-back-to-admin' })]);
const ask = el('div', { 'data-axp-hub-ctx': 'ask', role: 'alertdialog' }, [el('button', { role: 'menuitem' }, ['Yes, do it']), el('button', { role: 'menuitem' }, ['No, keep it'])]);
const hiddenBtn = el('div', { hidden: '' }, [btn('Secret')]);
const page = el('body', {}, [bar, banner, el('div', { 'data-axp-hub-launcher': 'shell' }, [el('a', { href: '#files' }, ['Files page']), filesPage, galleryPage]), desk, settings, admin, ask, hiddenBtn]);

const res: Record<string, unknown> = {};
const all = V.clickables(page) as N[];
const pc = V.pageCommands(page);
res.clickable = all.length;
res.unnamed = pc.unnamed.length;
res.names = pc.commands.map((c) => c.say[0]);
res.aliases = pc.commands.flatMap((c) => c.say.slice(1));
res.everyClickableHasOne = all.every((n) => pc.commands.some((c) => c.node === n));
res.uniqueNames = new Set(pc.commands.map((c) => V.norm(c.say[0]!))).size === pc.commands.length && new Set(pc.commands.map((c) => c.id)).size === pc.commands.length;
// saying each command presses that very thing, once: the same as tapping it
res.sayPresses = pc.commands.every((c) => {
  const m = V.match(c.say[0]!, pc.commands);
  if (!m || m.command.node !== c.node) return false;
  const n = c.node as N; const before = n.clicks + n.focused;
  return V.press(n) && n.clicks + n.focused === before + 1;
});
res.onlyThatOne = all.reduce((sum, n) => sum + n.clicks + n.focused, 0) === pc.commands.length;
res.risky = pc.commands.filter((c) => c.risky).map((c) => c.say[0]);
res.confirms = pc.commands.filter((c) => c.confirms).map((c) => c.say[0]);
const said = (t: string) => { const m = V.match(t, pc.commands); return m ? m.command.say[0] : null; };
res.loose = [said('Hey Amber, download the report'), said('dismiss storage'), said('try again'), said('please open Summer'), said('back to admin'), said('view as james'), said('use the ocean theme'), said('desktop'), said('announce new things'), said('find files')];
// something clickable with no name is what the sweep finds
const bad = el('body', {}, [btn('Fine'), el('button', { id: 'icon-only' }, [el('svg', {}, [])]), el('a', {}, ['not a link'])]);
res.sweepFinds = V.pageCommands(bad).unnamed.map((n) => n.id);
// his own plugins' commands
const acts = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as V.ActionInfo[];
const chat = (await import('__CHATGPT__')).VOICE_COMMANDS as V.Declared[];
const ctx: V.ListContext = { themes: [{ id: 'hub-ocean', name: 'Ocean' }, { id: 'james-hub-night', name: 'Night' }], tabs: [{ id: 'james-plugin-hub-files', label: 'Files' }, { id: 'james-hub', label: "James's hub" }], widgets: [{ id: 'hubclock', label: 'Clock' }], declared: { 'hub-chatgpt': chat } };
const console_ = [{ id: 'nav', meta: { label: 'Go to a view', params: true } }, { id: 'builds.open', meta: { label: 'Open builds' } }, { id: 'app.settings', meta: { label: 'Settings' } }, { id: 'control.press', meta: { label: 'Press a button', params: true } }, { id: 'settings.open', meta: { label: 'Open settings', params: true } }];
const list = V.commandList([...acts, ...console_], ctx);
res.commands = list.length;
res.notOwn = list.map((c) => (c.run ?? '').split(':')[0]!).filter((id) => !V.isOwn(id) && id !== 'settings.open');
res.unnamedCommands = V.unnamedCommands(acts, ctx);
res.unnamedWithoutPlugin = V.unnamedCommands(acts, { ...ctx, declared: {} });
const run = (t: string) => { const m = V.match(t, list, ctx); return m ? `${V.runOf(m)}${m.command.risky ? ' (asks)' : ''}` : null; };
res.run = Object.fromEntries(['open builds', 'what can I say', 'view as James', 'back to admin', 'start on the desktop', 'use theme Ocean', 'ocean theme', 'open settings files', 'files settings',
  'rename file a.txt to b.txt', 'delete file report: final.pdf', 'set title to Hello there', 'move beach.jpg to album Summer', 'hide the clock widget', 'reset the landing page', 'connect chatgpt', 'disconnect Work laptop',
  'dismiss everything', 'next photo', 'check again', 'Hey Amber, please pin photos', 'follow amber off', 'use theme Nope'].map((t) => [t, run(t)]));
// a plugin that is off: its commands are not in the list
const off = V.commandList(acts.filter((a) => !a.id.startsWith('mcpfiles.')), ctx);
res.filesOff = off.filter((c) => (c.run ?? '').startsWith('mcpfiles.')).length;
res.keys = [V.keyOf('Turn it off'), V.keyOf('Delete report.pdf'), V.keyOf('Lock')];
console.log(JSON.stringify(res));
"""
_vdir = Path(tempfile.mkdtemp(prefix="james-voice-"))
(_vdir / "acts.json").write_text(json.dumps(_vacts))
# the ChatGPT plugin's declared commands, without its page: the list only (the constant, as the plugin wrote it)
_chat_src = (HERE.parent / "hub-chatgpt" / "web" / "index.tsx").read_text()
_vc = _vre.search(r"export const VOICE_COMMANDS = \[.*?\n\];", _chat_src, _vre.S)
check(bool(_vc), "the ChatGPT plugin declares what James can say for it")
(_vdir / "chatgpt.ts").write_text(_vc.group(0) if _vc else "export const VOICE_COMMANDS = [];")
(_vdir / "voice.mts").write_text(_voice_mts.replace("__WEB__", str(HERE / "web")).replace("__CHATGPT__", str(_vdir / "chatgpt.ts")))
_vr = _sp.run([_npx, "-y", "tsx", str(_vdir / "voice.mts"), str(_vdir / "acts.json")], capture_output=True, text=True, cwd=REPO, timeout=300) if _npx else None
_v = json.loads(_vr.stdout) if _vr and _vr.returncode == 0 else {}
check(bool(_v), "the voice sweep runs" + ("" if _v else f": {(_vr.stderr if _vr else 'no npx')[-600:]}"))
check(_v["unnamed"] == 0 and _v["everyClickableHasOne"] and _v["clickable"] == len(_v["names"]) >= 30,
      f"the sweep finds no clickable thing in James's app without a voice command ({_v['clickable']} things: buttons, tabs, switches, links, fields, menu items)")
check(_v["uniqueNames"], "every command on the page has its own name and its own key")
check(_v["sayPresses"] and _v["onlyThatOne"], "saying each command presses that very thing, once: the same as tapping it (a field gets the cursor)")
for _n in ("Download report: final.pdf", "Delete notes.txt", "Show beach.jpg", "Summer: 3 photos", "Try again The server isn't answering", "Open New: Gallery", "Dismiss Storage is almost full",
           "Plugins", "Themes", "Desktop", "Use the Ocean theme", "Announce new things", "Find files", "View as James", "Back to admin", "Photos", "Files page", "Yes, do it"):
    check(_n in _v["names"], f"can be said: {_n}")
check("Secret" not in _v["names"] and "csrf" not in _v["names"], "nothing hidden is in the list")
check(_v["names"].count("Dismiss The server isn't answering") == 1 and "Dismiss" not in _v["names"] + _v["aliases"] and "Try again" in _v["aliases"],
      "inside a thing the name carries the thing (each banner item's own Dismiss); a short name alone stays only while one thing has it")
check(_v["loose"] == ["Download report: final.pdf", "Dismiss Storage is almost full", "Try again The server isn't answering", "Summer: 3 photos", "Back to admin", "View as James", "Use the Ocean theme", "Desktop", "Announce new things", "Find files"],
      f"said loosely it is still the right one: {_v['loose']}")
check(set(_v["risky"]) == {"Delete report: final.pdf", "Delete notes.txt"} and _v["confirms"] == ["Yes, do it", "No, keep it"], "a delete asks first; the question's Yes is pressed as it is")
check(_v["sweepFinds"] == ["icon-only"], "a button with no name is what the sweep finds (a link that goes nowhere is not a control)")
check(_v["unnamedCommands"] == [], f"every command of his own plugins can be said: {_v['unnamedCommands']}")
check(_v["unnamedWithoutPlugin"] == ["mcpchatgpt.disconnect"], "a plugin's commands that take words are named by the plugin itself (ChatGPT declares its own)")
check(_v["notOwn"] == [] and _v["run"]["open builds"] is None, "his list holds only his own plugins' commands: none of the Dev Console's can be said")
_run = _v["run"]
check(_run["view as James"] == "mcplanding.view-as-james" and _run["back to admin"] == "mcplanding.back-to-admin", "View as James and Back to admin can be said")
check(_run["start on the desktop"] == "mcpdesktop.home:desktop" and _run["use theme Ocean"] == "hubthemes.pick:hub-ocean" == _run["ocean theme"] and _run["use theme Nope"] is None
      and _run["open settings files"] == "settings.open:james-plugin-hub-files" == _run["files settings"] and _run["hide the clock widget"] == "hubwidgets.hide:hubclock",
      "the launcher switch, a theme by its name, a settings tab by its name and a widget by its name can be said")
check(_run["rename file a.txt to b.txt"] == "mcpfiles.file-rename:a.txt:b.txt" and _run["set title to Hello there"] == "mcplanding.set-title:Hello there" and _run["move beach.jpg to album Summer"] == "mcpgallery.move:beach.jpg:Summer"
      and _run["Hey Amber, please pin photos"] == "mcpdesktop.pin:photos", "commands that take words get exactly the words he said")
check(_run["delete file report: final.pdf"] == "mcpfiles.file-delete:report: final.pdf (asks)" and _run["reset the landing page"] == "mcplanding.reset (asks)" and _run["disconnect Work laptop"] == "mcpchatgpt.disconnect:Work laptop (asks)",
      "what deletes, resets or disconnects asks first")
check(_run["connect chatgpt"] == "mcpchatgpt.code" and _run["what can I say"] == "mcpjames.commands" and _run["dismiss everything"] == "hubbanner.dismiss" and _run["next photo"] == "mcpgallery.next"
      and _run["check again"] == "hubbanner.check" and _run["follow amber off"] == "hubamber.off", "short names run his plugins' commands")
check(_v["filesOff"] == 0, "a plugin that is off takes its commands out of the list")
check(all(_vre.fullmatch(r"k[0-9a-f]+", k) for k in _v["keys"]), "a command's key is hex: it never spells a word")
_jc = (WEB / "jamesCommands.ts").read_text()
_jx2 = (WEB / "jamesContextMenu.tsx").read_text()
check("startJamesCommands(rt, { ask: askFirst })" in _jx2 and _jx2.index("startJamesCommands(rt") > _jx2.index("export function applyJamesApp"), "the command list starts with James's app only: nothing of it in Brett's console")
check("host.ask(" in _jc and "effect: c.confirms ? 'destructive' : c.risky ? 'navigate' : 'write'" in _jc and "export function askFirst(" in _jx2,
      "by voice a delete asks in his app's own question box, and its Yes is marked destructive so the mic never presses it")
check("rt.actions.register(`${SAY_PREFIX}${key}`" in _jc and "new MutationObserver(soon)" in _jc, "every name that can be said right now is a command for the mic, and the list follows the page")
check(not _vre.search(r"from '(?!\./jamesSpots')[^']+'", _vre.sub(r"import type [^\n]+\n", "", _jc)), "the command list imports nothing of the Dev Console's")
check("rt.actions.register('mcpchatgpt.voice-commands'" in _chat_src and "rt.dispatch('mcpjames.voice'" in _chat_src and "hub-landing" not in _chat_src.split("registerVoiceCommands")[1][:600],
      "a plugin registers its commands through the list's one call (never by folder name), so a plugin he builds does the same")
# every framework button in his plugins has words or a label, so the page sweep can name it
_nameless = [f"{f}: {m.group(0)[:70]}" for f, t in _vsrc.items() for m in _vre.finditer(r"<IconButton\b[^>]*?>", t, _vre.S) if "label=" not in m.group(0)]
check(_nameless == [], f"every icon button in his plugins carries a label: {_nameless}")

# ── no application menu on any page of James's app, for James or the admin login; nothing links to Brett's console ──
# james-web.test.mts runs the console's real runtime with James's app config in force and fails when a menu shows.
print("no application menu shows in James's app (james-web.test.mts):")
_jw = _sp.run([_npx, "-y", "tsx", str(HERE / "james-web.test.mts")], capture_output=True, text=True, cwd=REPO, timeout=300) if _npx else None
_jw_out = (_jw.stdout if _jw else "").strip().splitlines()
check(bool(_jw) and _jw.returncode == 0 and bool(_jw_out) and _jw_out[-1].startswith("ok: "),
      "no application menu shows, none comes back, and nothing links to Brett's console" + ("" if _jw and _jw.returncode == 0 else f": {((_jw.stdout + _jw.stderr) if _jw else 'no npx')[-900:]}"))
for _line in ("the probe would see one in James's app", "no application menu shows", "does not bring it back", "its menu is what the probe reports: the check above would fail", "none names Brett's console or hub"):
    check(any(_line in x and "✓" in x for x in _jw_out), f"it checked: {_line}")
# James and the admin login are handed the same app config: the route reads no session, so the admin's pages have no menu either
os.environ["AXF_HUB_APP"] = "james-app"
_as = {"james": {"axhub_session": "s"}, "admin": {"axp_hub_landing_admin": "a"}, "viewing as James": {"axp_hub_landing_admin": "a", "axp_hub_landing_view": "v"}, "nobody": {}}
for _who, _cookies in _as.items():
    _r = _dc.get("/api/plugins/hub-landing/device/app", headers={"cookie": "; ".join(f"{k}={v}" for k, v in _cookies.items())} if _cookies else {})
    check(_r.status_code == 200 and _r.json()["app"]["appMenu"] == _app["appMenu"] and "app-menu" in _r.json()["app"]["hidden"], f"the app config with no application menu is the same for {_who}")
os.environ.pop("AXF_HUB_APP", None)

print(f"ok: {ok} checks")
