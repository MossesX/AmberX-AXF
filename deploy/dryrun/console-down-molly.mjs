// The axf-molly side of the console-down drill (runs in a node:22 container on the axf-data network):
// seed | write | read-through-hub. Prints one JSON line per step.
const [cmd] = process.argv.slice(2);
const hub = process.env.HUB_URL || 'http://axhub-route:8080/mcp';
const out = (v) => console.log(JSON.stringify(v));
const tool = async (name, args = {}) => {
  const r = await fetch(hub, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  const j = await r.json(); const res = j.result; return { ok: r.ok && res && !res.isError, data: res ? JSON.parse(res.content[0].text) : j };
};
const note = (text) => new TextEncoder().encode(text);
if (cmd === 'seed') {
  const { remoteStore } = await import('/axf/framework/core/data-files.mjs');
  await remoteStore().put('notes/handoffs/console-down-drill.md', note('# Drill\n\nThis note must be readable with the console down.\n'), { create: true, contentType: 'text/markdown' });
  out({ step: 'seed', ok: true });
} else if (cmd === 'write') {
  const { remoteStore } = await import('/axf/framework/core/data-files.mjs');
  const r = await remoteStore().put('notes/handoffs/from-molly.md', note('# Written by axf-molly with the console down\n'), { create: true, contentType: 'text/markdown' });
  out({ step: 'note write (axf-molly)', ok: true, rev: r.rev });
} else if (cmd === 'read-through-hub') {
  const status = await tool('data_status');
  const notes = await tool('notes_list', { folder: 'handoffs' });
  const one = await tool('note_read', { path: 'handoffs/console-down-drill.md' });
  const paths = notes.ok ? (notes.data?.notes ?? []).map((n) => n.path) : [];
  out({ step: 'through the axHub route', ok: status.ok && notes.ok && one.ok, healthOk: status.data?.health?.ok, notes: paths, noteText: one.data?.text?.slice(0, 40),
    mollyWriteLanded: paths.some((p) => p.endsWith('from-molly.md')) });
}
