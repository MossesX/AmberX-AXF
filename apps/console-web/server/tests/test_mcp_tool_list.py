"""The MCP tool list is complete: nothing is cut at 500.

    python apps/console-web/server/tests/test_mcp_tool_list.py      (pytest picks up the test_* functions too)

Plugin commands reach MCP through control@1 (`control_list plugins.commands` / `plugins.reads`, then `control_act`).
The list pages at most listMax (500) per call and hands out `nextCursor` (cursor pagination, as MCP's own tools/list
does): following the cursors lists every registered command exactly once, and the total equals the registry's. The
console's own tools/list answers every registered tool in cursor pages too (500 a page, `nextCursor` for the rest):
a client that follows the cursors gets each tool once, also when tools come and go between two pages.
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


if __name__ == "__main__":
    test_plugin_commands_all_listed()
    test_mcp_tools_list_complete()
    test_mcp_tools_list_pages()
    print("✓ MCP tool list — every plugin command and read listed (cursor pages), tools/list complete")
