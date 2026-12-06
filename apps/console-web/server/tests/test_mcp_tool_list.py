"""The MCP tool list is complete: nothing is cut at 500.

    python apps/console-web/server/tests/test_mcp_tool_list.py      (pytest picks up the test_* functions too)

Plugin commands reach MCP through control@1 (`control_list plugins.commands` / `plugins.reads`, then `control_act`).
The list pages at most listMax (500) per call and hands out `nextCursor` (cursor pagination, as MCP's own tools/list
does): following the cursors lists every registered command exactly once, and the total equals the registry's. The
console's own tools/list answers every registered tool in cursor pages too (500 a page, `nextCursor` for the rest):
a client that follows the cursors gets each tool once, also when tools come and go between two pages.

The list is mostly real commands: the reads every plugin gets (info, data, data-file) are no tools of their own, on
the console's real plugins. Their old names (<plugin>_info, _data, _data_file) are not listed and still answer through
plugin_read; plugin_run carries `_meta "axhub.policy": "by-command"` so axHub takes the policy of the command it
runs; and real commands (plan_studio_2_build, plan_studio_2_add, gate_auto_lander_settings_set) are in the list a
client pages through, however far down they sit.
"""
from __future__ import annotations

import asyncio
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
APP = HERE.parents[1]
RUNNER = APP / "plugins" / "plugin-commands" / "commands.mjs"

PAGE = """
import { plan, registry } from %s;
const reg = registry({});
const out = {};
for (const target of ['plugins.commands', 'plugins.reads']) {
  const registered = reg.plugins.flatMap((p) => p.commands.filter((x) => (target === 'plugins.reads' ? x.kind === 'read' : x.kind === 'command')).map((x) => `${p.folder}/${x.id}`));
  const seen = []; const pages = []; let cursor; let total = null;
  for (let i = 0; i < 100; i++) {
    const r = plan({ $axf: 'control@1', op: 'list', target, select: { ...(cursor ? { cursor } : {}), ...(process.env.PAGE_LIMIT ? { limit: Number(process.env.PAGE_LIMIT) } : {}) } }, { reg });
    if (!r.ok) { out[target] = { error: r }; break; }
    total = r.total; pages.push(r.items.length); seen.push(...r.items.map((x) => x.id));
    if (!r.nextCursor) break;
    cursor = r.nextCursor;
  }
  const bad = plan({ $axf: 'control@1', op: 'list', target, select: { cursor: 'nope' } }, { reg });
  out[target] = out[target] ?? { registered: registered.length, total, listed: seen.length, unique: new Set(seen).size, pages, missing: registered.filter((x) => !seen.includes(x)).slice(0, 5), badCursor: bad.code };
}
console.log(JSON.stringify(out));
"""


def _page(limit: int | None = None) -> dict:
    env = None
    if limit:
        import os
        env = {**os.environ, "PAGE_LIMIT": str(limit)}
    p = subprocess.run(["node", "--input-type=module", "-e", PAGE % json.dumps(RUNNER.as_uri())], capture_output=True, text=True, timeout=120, env=env, cwd=str(APP))
    assert p.returncode == 0, p.stderr[-2000:]
    return json.loads(p.stdout.strip().splitlines()[-1])


def test_plugin_commands_all_listed() -> None:
    for limit in (None, 97):
        got = _page(limit)
        for target, r in got.items():
            assert "error" not in r, (target, r)
            assert r["total"] == r["registered"], (target, r)
            assert r["listed"] == r["registered"] == r["unique"], f"{target}: listed {r['listed']} of {r['registered']} (missing {r['missing']})"
            assert all(n <= 500 for n in r["pages"]), r["pages"]
            assert r["badCursor"] == "validation", r


def test_mcp_tools_list_complete() -> None:
    import mcp_server
    srv = mcp_server.build_server(lambda op, **a: {}, console=lambda c: {"ok": True}, console_control=lambda b: {"ok": True})
    listed = asyncio.run(srv.list_tools())
    registered = srv._tool_manager.list_tools()  # noqa: SLF001
    assert len(listed) == len(registered), (len(listed), len(registered))
    assert len({t.name for t in listed}) == len(listed), "tool names are unique"
    for name in mcp_server.CONSOLE_CONTROL_TOOLS:
        assert name in {t.name for t in listed}, name


def _pages(srv, size: int | None = None) -> tuple[list[str], list[int]]:
    """Every tool name tools/list hands out, following nextCursor (the handler a client's request reaches)."""
    import os
    from mcp.types import PaginatedRequestParams
    if size:
        os.environ["AXF_MCP_TOOLS_PAGE"] = str(size)
    try:
        names: list[str] = []
        sizes: list[int] = []
        cursor = None
        for _ in range(1000):
            r = asyncio.run(srv._handle_list_tools(None, PaginatedRequestParams(cursor=cursor) if cursor else None))  # noqa: SLF001
            names += [t.name for t in r.tools]
            sizes.append(len(r.tools))
            cursor = r.next_cursor
            if not cursor:
                break
        return names, sizes
    finally:
        os.environ.pop("AXF_MCP_TOOLS_PAGE", None)


def test_mcp_tools_list_pages() -> None:
    import mcp_server
    from mcp.shared.exceptions import MCPError
    from mcp.types import PaginatedRequestParams
    srv = mcp_server.build_server(lambda op, **a: {}, console=lambda c: {"ok": True}, console_control=lambda b: {"ok": True})

    async def filler() -> dict:
        return {}

    for i in range(620):  # a service with more than 500 tools
        srv.add_tool(filler, name=f"zz_filler_{i:03d}", description="filler")
    registered = [t.name for t in srv._tool_manager.list_tools()]  # noqa: SLF001
    assert len(registered) > 500
    names, sizes = _pages(srv)
    assert names == registered, "following nextCursor lists every tool once, in order"
    assert sizes[0] == 500 and len(sizes) == 2, sizes
    names, sizes = _pages(srv, 97)
    assert names == registered and max(sizes) == 97, sizes
    # tools removed between two pages: the ones that stayed are neither repeated nor skipped
    first = asyncio.run(srv._handle_list_tools(None, None))  # noqa: SLF001
    gone = registered[10:20]
    for n in gone:
        srv.remove_tool(n)
    rest = asyncio.run(srv._handle_list_tools(None, PaginatedRequestParams(cursor=first.next_cursor)))  # noqa: SLF001
    seen = [t.name for t in first.tools] + [t.name for t in rest.tools]
    assert len(set(seen)) == len(seen) and set(registered) - set(gone) <= set(seen)
    assert rest.next_cursor is None
    try:
        asyncio.run(srv._handle_list_tools(None, PaginatedRequestParams(cursor="nope")))  # noqa: SLF001
        raise AssertionError("a made-up cursor must be refused")
    except MCPError as e:
        assert e.error.code == -32602, e


# ---------------------------------------------------------------------- the console's real plugins

REAL_COMMANDS = ("plan_studio_2_build", "plan_studio_2_add", "gate_auto_lander_settings_set")  # cut off axHub's list on Dec 5 2026
FILLER = ("info", "data", "data-file")  # the reads every plugin gets: plugin_read's, never tools of their own
_console: dict = {}


def _real_console() -> dict:
    """The console's MCP server with the tools of every plugin in this checkout, as the running console builds it:
    build_server's own tools, then the plugin-commands@1 provider's sync. Built once per run."""
    if _console:
        return _console
    import importlib.util
    import os
    import tempfile
    import console_context as cx
    import mcp_server
    import plugin_services
    os.environ.setdefault("AXF_PLUGIN_COMMANDS_DATA_DIR", tempfile.mkdtemp(prefix="axf-tool-list-"))
    os.environ.setdefault("AXF_CONTROL_DATA_DIR", tempfile.mkdtemp(prefix="axf-tool-list-"))
    os.environ["AXF_PLUGIN_COMMANDS_SYNC"] = "0"  # no background sync: the test syncs once
    plugins_dir = APP / "plugins"
    folders = sorted(f.parent.name for f in plugins_dir.glob("*/plugin.json") if not f.parent.name.startswith(("_", ".")))
    owner = next(f for f in folders if "service:plugin-commands@1" in (json.loads((plugins_dir / f / "plugin.json").read_text(encoding="utf-8")).get("provides") or []))
    srv = mcp_server.build_server(lambda op, **a: {}, console=lambda c: {"ok": True}, console_control=lambda b: {"ok": True})
    core = [t.name for t in asyncio.run(srv.list_tools())]
    cx.set_context(ROOT=APP.parents[1], PLUGINS={f: {} for f in folders}, plugin_enabled=lambda f: True, asgi_app=None, mcp_server=srv)
    had = plugin_services._services.get("plugin-commands@1")  # noqa: SLF001
    spec = importlib.util.spec_from_file_location("axf_tool_list_plugin_commands", plugins_dir / owner / "server" / "__init__.py")
    pc = importlib.util.module_from_spec(spec)  # type: ignore[arg-type]
    sys.modules[spec.name] = pc  # type: ignore[union-attr]
    spec.loader.exec_module(pc)  # type: ignore[union-attr]
    pc.sync_mcp(force=True)
    _console.update(srv=srv, pc=pc, core=core, folders=folders, had=had, bundle=pc.bundle())
    return _console


def _text(result) -> str:
    return json.dumps(result, default=str)


def test_no_filler_tools_listed() -> None:
    con = _real_console()
    listed = [t.name for t in asyncio.run(con["srv"].list_tools())]
    names = set(listed)
    reg, tools, aliases = con["bundle"]["registry"], con["bundle"]["tools"], con["bundle"]["aliases"]
    plugins = [p for p in reg["plugins"] if p.get("app") == "console-web" and p.get("enabled", True)]
    assert len(plugins) >= 50, len(plugins)
    auto = {f"{p['folder']}/{c['id']}" for p in plugins for c in p["commands"] if c.get("source") == "auto"}
    assert {a.split("/", 1)[1] for a in auto} == set(FILLER), "the reads every plugin gets are info, data and data-file"
    assert all(f"{p['folder']}/info" in auto for p in plugins), "every plugin has its info read"
    made = {f"{t['plugin']}/{t['command']}" for t in tools}
    assert not auto & made, f"no tool is generated for them: {sorted(auto & made)[:5]}"
    # the old names: one per filler read, none of them listed
    assert sorted(aliases.values()) == sorted(auto), "every one of them keeps its old tool name as an alias"
    assert not set(aliases) & names, f"an old name is not listed: {sorted(set(aliases) & names)[:5]}"
    for p in plugins:
        slug = p["folder"].replace("-", "_")
        assert aliases.get(f"{slug}_info") == f"{p['folder']}/info", p["folder"]
        own = {c["id"] for c in p["commands"] if c.get("source") != "auto"}
        for kind in FILLER:  # a plugin's own command that happens to be called info or data stays a tool
            if kind not in own:
                assert f"{slug}_{kind.replace('-', '_')}" not in names, f"{slug}_{kind} is listed"
    # what is listed is the console's own tools, the three general ones and real plugin commands
    plugin_tools = names - set(con["core"])
    assert {"plugin_commands", "plugin_read", "plugin_run"} <= plugin_tools
    generated = {t["name"] for t in tools} - set(con["core"])  # a plugin command named like one of the console's own tools: the console's stays
    assert plugin_tools - {"plugin_commands", "plugin_read", "plugin_run"} == generated, "nothing else is listed"
    assert len(listed) == len(names) == len(con["core"]) + len(generated) + 3, (len(listed), len(con["core"]), len(generated))
    assert not set(aliases) & set(con["core"]), "an old name never shadows one of the console's own tools"
    _console["counts"] = {"listed": len(listed), "core": len(con["core"]), "pluginTools": len(generated), "aliases": len(aliases), "plugins": len(plugins)}


def test_old_names_answer_through_plugin_read() -> None:
    con = _real_console()
    srv, pc, aliases = con["srv"], con["pc"], con["bundle"]["aliases"]
    import mcp_server
    assert "plan_studio_2_info" in aliases and srv._tool_manager.get_tool("plan_studio_2_info") is None  # noqa: SLF001
    assert mcp_server.tool_alias("plan_studio_2_info") == pc.tool_alias("plan_studio_2_info") == "plan-studio-2/info"
    old = asyncio.run(srv.call_tool("plan_studio_2_info", {}))
    new = asyncio.run(srv.call_tool("plugin_read", {"path": "plan-studio-2/info"}))
    assert _text(old) == _text(new), "the old name answers what plugin_read answers"
    assert "plugins.reads" in _text(old) and "plan-studio-2/info" in _text(old) and "plan-studio-2/build" in _text(old), _text(old)[:400]
    for name, path in (("plan_studio_2_data", "plan-studio-2/data"), ("systems_check_info", "systems-check/info")):
        assert aliases.get(name) == path, (name, aliases.get(name))
        out = _text(asyncio.run(srv.call_tool(name, {})))
        assert "plugins.reads" in out and path in out, (name, out[:300])
    assert aliases.get("gate_data_file") == "gate/data-file"
    try:  # the input reaches plugin_read too: a file that isn't there is plugin_read's own answer, not "unknown tool"
        asyncio.run(srv.call_tool("gate_data_file", {"input": {"file": "no-such-file.json"}}))
        raise AssertionError("a missing file must be refused")
    except AssertionError:
        raise
    except Exception as e:  # noqa: BLE001
        assert "plugin_read" in str(e) and "no-such-file.json" in str(e), e
    # an alias is a read, never a way to a command; a name nobody has is still unknown
    for name in (*REAL_COMMANDS, "plugin_run", "plugin_read"):
        assert mcp_server.tool_alias(name) is None, name
    for path in aliases.values():
        assert path.split("/", 1)[1] in FILLER, path
    assert mcp_server.tool_alias("no_such_plugin_info") is None
    try:
        asyncio.run(srv.call_tool("no_such_plugin_info", {}))
        raise AssertionError("an unknown tool name must stay unknown")
    except AssertionError:
        raise
    except Exception as e:  # noqa: BLE001 — the SDK's unknown-tool error
        assert "no_such_plugin_info" in str(e) or "nknown" in str(e), e


def test_plugin_run_policy_by_command() -> None:
    con = _real_console()
    tools = {t.name: t for t in asyncio.run(con["srv"].list_tools())}
    run = tools["plugin_run"]
    assert (run.meta or {}).get("axhub.policy") == "by-command", run.meta
    assert run.annotations.destructive_hint and not run.annotations.read_only_hint, "it keeps its destructive hint for clients that read only that"
    wire = run.model_dump(by_alias=True, exclude_none=True)
    assert wire["_meta"] == {"axhub.policy": "by-command"}, "the mark is in the tool as tools/list sends it (_meta)"
    page = asyncio.run(con["srv"]._handle_list_tools(None, None))  # noqa: SLF001
    sent = {t.name: t for t in page.tools}
    if "plugin_run" in sent:
        assert (sent["plugin_run"].meta or {}).get("axhub.policy") == "by-command"
    by_command = [n for n, t in tools.items() if (t.meta or {}).get("axhub.policy")]
    assert by_command == ["plugin_run"], f"only the general door is by-command: {by_command}"
    for name in ("plugin_read", "plugin_commands"):
        assert tools[name].annotations.read_only_hint and not (tools[name].meta or {}).get("axhub.policy"), name
    # what axHub asks for a plugin_run call (POST /api/command-policy/resolve) answers for the commands behind the real tools
    import command_policy
    reg = con["bundle"]["registry"]
    for path, tool in (("plan-studio-2/build", "plan_studio_2_build"), ("plan-studio-2/add", "plan_studio_2_add"), ("gate/auto-lander-settings-set", "gate_auto_lander_settings_set")):
        r = command_policy.resolve("", path, registry=reg)
        assert r["known"] and r["tool"] == tool and r["effect"] == "write" and r["policy"] == "at-once", r
        assert command_policy.resolve("", tool, registry=reg)["policy"] == "at-once", tool
    counts = command_policy.listing(registry=reg)["counts"]
    assert counts["effect"]["unknown"] == 0, "every registered command can be read: none asks only because it is unknown"
    assert counts["policy"]["confirm"] == counts["effect"]["delete"] + counts["effect"]["irreversible"], counts
    _console["policy"] = counts


def test_real_commands_listed_and_paged() -> None:
    con = _real_console()
    srv = con["srv"]
    registered = [t.name for t in srv._tool_manager.list_tools()]  # noqa: SLF001
    for name in REAL_COMMANDS:
        assert name in registered, f"{name} is a tool"
    tools = {t.name: t for t in asyncio.run(srv.list_tools())}
    build = tools["plan_studio_2_build"]
    assert not build.annotations.read_only_hint and not build.annotations.destructive_hint, "send-to-build is a plain write: no approval from its hints"
    # tools/list as a client gets it: a first page with a cursor, every tool once by following it
    first = asyncio.run(srv._handle_list_tools(None, None))  # noqa: SLF001
    names, sizes = _pages(srv)
    assert names == registered and len(set(names)) == len(names), "following nextCursor lists every tool once, in order"
    assert sizes[0] == len(first.tools) == min(500, len(registered)) and all(n <= 500 for n in sizes), sizes
    if len(registered) > 500:
        assert first.next_cursor and len(sizes) == -(-len(registered) // 500), sizes
        past = [n for n in REAL_COMMANDS if registered.index(n) >= 500]
        assert all(n not in {t.name for t in first.tools} for n in past) and set(past) <= set(names), "a tool past the first page is reached through the cursor"
    else:
        assert first.next_cursor is None
    names, sizes = _pages(srv, 97)
    assert names == registered and max(sizes) == 97 and len(sizes) == -(-len(registered) // 97), sizes
    for name in REAL_COMMANDS:
        assert name in names, name
    _console["position"] = {n: registered.index(n) + 1 for n in REAL_COMMANDS}


def _restore() -> None:
    """Give the plugin-commands@1 capability back to whoever had it before the real console was built."""
    if not _console:
        return
    import plugin_services
    if _console.get("had"):
        plugin_services._services["plugin-commands@1"] = _console["had"]  # noqa: SLF001


if __name__ == "__main__":
    test_plugin_commands_all_listed()
    test_mcp_tools_list_complete()
    test_mcp_tools_list_pages()
    test_no_filler_tools_listed()
    test_old_names_answer_through_plugin_read()
    test_plugin_run_policy_by_command()
    test_real_commands_listed_and_paged()
    _restore()
    n, pol = _console["counts"], _console["policy"]["policy"]
    print(f"  {n['listed']} tools listed: {n['core']} of the console's own, 3 general, {n['pluginTools']} plugin commands from {n['plugins']} plugins; "
          f"{n['aliases']} old info / data / data-file names answer through plugin_read")
    print(f"  through plugin_run: {pol['allow']} allow, {pol['at-once']} at once, {pol['veto']} veto, {pol['confirm']} approval; positions {_console['position']}")
    print("✓ MCP tool list — every plugin command and read listed (cursor pages), tools/list complete, no filler tools, old names answer, plugin_run by-command")
