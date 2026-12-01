"""The MCP tool list is complete: nothing is cut at 500.

    python apps/console-web/server/tests/test_mcp_tool_list.py      (pytest picks up the test_* functions too)

Plugin commands reach MCP through control@1 (`control_list plugins.commands` / `plugins.reads`, then `control_act`).
The list pages at most listMax (500) per call and hands out `nextCursor` (cursor pagination, as MCP's own tools/list
does): following the cursors lists every registered command exactly once, and the total equals the registry's. The
console's own tools/list answers every registered tool (FastMCP lists them in one page).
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


if __name__ == "__main__":
    test_plugin_commands_all_listed()
    test_mcp_tools_list_complete()
    print("✓ MCP tool list — every plugin command and read listed (cursor pages), tools/list complete")
