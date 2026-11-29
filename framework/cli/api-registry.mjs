#!/usr/bin/env node
/**
 * The API registry (api-registry@1; build full-api-control addendum, Nov 7 2026, Brett: "A real, polished API Browser
 * plugin in the console listing EVERY API path … from one generated registry").
 *
 * One list of every way in, made from the sources that already define them, so nothing is written twice:
 *   control@1        every target × op (and act verb) from core/engines/control-rules.mjs: REST POST /api/control,
 *                    MCP control_<op> (+ the console_* shortcuts), CLI axf control … / axf console …
 *                    The console.control target is console-control@1 (spec/CONSOLE-CONTROL.md): its verbs also carry
 *                    REST POST /api/console-control/do, MCP console_control_* and CLI axf console do <verb> <address>.
 *   plugins          every plugin read and command (plugin-commands@1 registry): REST /api/control/<plugin>/<command>,
 *                    MCP <plugin>_<command>, CLI axf <plugin> <command>
 *   mcp              every other tool the console's MCP server publishes (apps/console-web/server/mcp_server.py)
 *   rest             every route the console server answers itself: main.py, and every server module that mounts an
 *                    APIRouter with a literal prefix (console_control_api.py, alerts.py, …)
 *   cli              every axf CLI command (framework/cli/axf.mjs)
 * Each entry: id, group, title, doc, effect (read | navigate | write | destructive | person), policy (instant | veto |
 * confirm | approve | person: what axHub does with a remote call), input schema, rest / mcp / cli names, and `ui` = the
 * UI elements it stands for.
 *
 * Coverage comes from console-control@1, not a second scan: every target of the console inventory
 * (apps/console-web/scripts/control-inventory.mjs) is a covered row with its address, and every finding of
 * framework/cli/check-console-control.mjs (a control with no address) is a gap row, red in the API Browser.
 *
 *   node framework/cli/api-registry.mjs [--json]      summary (or the whole registry)
 *   node framework/cli/api-registry.mjs find <words>  entries matching
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTROL_TARGETS, CONTROL_EFFECT, controlEffectOf, controlPermission } from '../core/engines/control-rules.mjs';
import { CONSOLE_TOOLS } from '../core/engines/console-commands.mjs';
import { pluginCommandTools } from '../core/engines/plugin-commands.mjs';
import { registry as pluginRegistry } from './plugin-commands.mjs';

export const ROOT = resolve(process.env.AXF_ROOT || join(dirname(fileURLToPath(import.meta.url)), '../..'));
export const FRAME = 'api-registry@1';
export const COVERAGE_FRAME = 'api-coverage@1';
export const GROUPS = ['control', 'plugins', 'mcp', 'rest', 'cli'];
export const POLICIES = ['instant', 'veto', 'confirm', 'approve', 'person'];
export const COVERAGE_STATUS = ['covered', 'person-only', 'gap'];
const INVENTORY = 'apps/console-web/src/control/inventory.json';
const read = (p) => { try { return readFileSync(join(ROOT, p), 'utf8'); } catch { return ''; } };

/** What axHub does with a remote call of this effect (framework/spec/CONTROL.md → Recommended axHub policy). */
export function policyOf(effect) {
  switch (effect) {
    case 'read': case 'navigate': return 'instant';
    case 'destructive': return 'confirm';
    case 'person': return 'person';
    case 'approve': return 'approve';
    default: return 'veto';
  }
}

/** Which console_* / console_control_* tool stands for a control@1 command (the MCP names Claude sessions use most). */
const SHORTCUT = {
  'console.screens/act/open': 'console_open', 'console.dialogs/act/open': 'console_dialog', 'console.dialogs/act/close': 'console_dialog',
  'console.settings/act/open': 'console_settings', 'console.actions/act/run': 'console_action', 'console.nav/act/back': 'console_back',
  'console.nav/act/home': 'console_back', 'console.nav/act/close': 'console_back', 'console.nav/act/refresh': 'console_refresh',
  'console.nav/act/screenshot': 'console_screenshot', 'console.nav/get': 'console_where',
  'console.clients/list': 'console_clients', 'console.screens/list': 'console_list', 'console.dialogs/list': 'console_list', 'console.settings/list': 'console_list',
  'console.actions/list': 'console_list',
  'console.control/list': 'console_control_targets', 'console.control/get': 'console_control_state', 'console.control/act/state': 'console_control_state',
  'console.control/act/search': 'console_control_search', 'console.control/act/focus': 'console_control_focus', 'console.control/act/scroll': 'console_control_scroll',
  'console.control/act/plugin.enable': 'console_control_plugin', 'console.control/act/plugin.disable': 'console_control_plugin',
  'console.toolbars/list': 'console_control_toolbar', 'console.toolbars/get': 'console_control_toolbar', 'console.toolbars/act/press': 'console_control_toolbar', 'console.toolbars/act/open': 'console_control_toolbar',
  'console.pluginsettings/list': 'console_control_plugin_settings', 'console.pluginsettings/get': 'console_control_plugin_settings',
  ...Object.fromEntries(['open', 'set', 'enable', 'disable'].map((v) => [`console.pluginsettings/act/${v}`, 'console_control_plugin_settings'])),
};

const fieldSchema = (decl) => (decl === 'object' ? { type: 'object' } : decl === 'object[]' ? { type: 'array', items: { type: 'object' } } : decl === 'string[]' ? { type: 'array', items: { type: 'string' } } : typeof decl === 'string' && decl.startsWith('enum:') ? { enum: decl.slice(5).split(',') } : { type: String(decl ?? 'string').replace('|null', '') });

/** control@1: one entry per target × op (act: per verb). */
export function controlEntries() {
  const out = [];
  for (const [target, t] of Object.entries(CONTROL_TARGETS)) {
    for (const op of t.ops) {
      const verbs = op === 'act' ? Object.keys(t.acts ?? {}) : [null];
      for (const verb of verbs) {
        const effect = controlEffectOf(target, op, verb ?? undefined) ?? CONTROL_EFFECT[op];
        const key = verb ? `${target}/act/${verb}` : `${target}/${op}`;
        const props = { op: { const: op }, target: { const: target } };
        const required = ['op', 'target'];
        if (['get', 'set', 'remove', 'act'].includes(op) || (op === 'reset' && t.paths !== 'entity')) { props.path = { type: 'string', description: t.paths === 'entity' ? 'the record id' : t.pathShape ?? 'the id, key or name' }; if (op !== 'reset') required.push('path'); }
        if (op === 'set' || op === 'add') { props.value = t.fields ? { type: 'object', properties: Object.fromEntries(Object.entries(t.fields).map(([k, d]) => [k, fieldSchema(d)])) } : { description: 'the new value' }; required.push('value'); }
        if (op === 'list' && t.select) props.select = { type: 'object', properties: Object.fromEntries(Object.entries(t.select).map(([k, d]) => [k, fieldSchema(d)])) };
        if (verb) { props.action = { const: verb }; required.push('action'); const want = t.acts[verb] ?? {}; props.input = { type: 'object', properties: { ...Object.fromEntries(Object.entries(want).map(([k, d]) => [k, fieldSchema(d)])), ...(t.domain === 'console' ? { to: { type: 'string', description: 'recent | all | a client id' } } : {}) } }; }
        if (effect === 'destructive') props.confirm = { type: 'string', description: 'the confirm token the first try answered with' };
        props.reason = { type: 'string' }; props.by = { type: 'string' };
        const shortcut = SHORTCUT[key];
        const cc = target === 'console.control';
        out.push({
          id: `control/${key}`, group: 'control', area: t.domain, title: `${verb ?? op} · ${t.label}`, doc: t.doc, target, op, ...(verb ? { verb } : {}),
          effect, policy: policyOf(effect), permission: controlPermission(target, op, verb ?? undefined),
          input: { type: 'object', properties: props, required },
          rest: { method: 'POST', path: '/api/control', body: { op, target, ...(verb ? { action: verb } : {}) } },
          ...(cc && verb ? { alt: { method: 'POST', path: '/api/console-control/do', body: { verb } } } : {}),
          mcp: [`control_${op}`, ...(cc && verb ? ['console_control_do'] : []), ...(shortcut ? [shortcut] : [])],
          cli: cc ? (verb ? `axf console do ${verb} <address>` : op === 'list' ? 'axf console targets' : 'axf console state <address>')
            : op === 'act' ? `axf control act ${target} <path> ${verb} [json input]` : `axf control ${op} ${target}${['get', 'set', 'remove', 'reset'].includes(op) ? ' <path>' : ''}${op === 'set' ? ' <value>' : ''}`,
          docs: cc ? 'framework/spec/CONSOLE-CONTROL.md' : 'framework/spec/CONTROL.md',
        });
      }
    }
  }
  return out;
}

/** Every plugin read and command (plugin-commands@1). */
export function pluginEntries() {
  const reg = pluginRegistry({ apps: ['console-web'] });
  const tools = new Map(pluginCommandTools(reg).map((x) => [`${x.plugin}/${x.command}`, x.name]));
  const out = [];
  for (const p of reg.plugins) {
    for (const c of p.commands ?? []) {
      const effect = c.effect ?? (c.kind === 'read' ? 'read' : 'write');
      const route = c.run?.route ? `${c.run.route.method} ${c.run.route.path}` : c.run?.action ? `action ${c.run.action}` : c.run?.data ? 'data folder' : 'info';
      out.push({
        id: `plugins/${p.folder}/${c.id}`, group: 'plugins', area: p.folder, plugin: p.folder, title: c.title || c.id, doc: c.description ?? '', command: c.id, runs: route,
        effect, policy: policyOf(effect), permission: `control.plugins.${effect === 'read' ? 'read' : effect === 'destructive' ? 'delete' : 'write'}`,
        input: c.input ?? { type: 'object' }, ...(c.output ? { output: c.output } : {}),
        rest: { method: effect === 'read' ? 'GET' : effect === 'destructive' ? 'DELETE' : 'POST', path: `/api/control/${p.folder}/${c.id}` },
        mcp: [tools.get(`${p.folder}/${c.id}`) ?? `${p.folder}_${c.id}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)],
        cli: `axf ${p.folder} ${c.id}`, docs: `apps/console-web/plugins/${p.folder}/README.md`,
      });
    }
    for (const s of p.skipped ?? []) {
      const why = String(s.why ?? s.skip ?? '');
      const person = /person|tap|brett|signed-in/i.test(why);
      out.push({ id: `plugins/${p.folder}/~${String(s.route ?? s.id ?? '').replace(/\s+/g, ' ')}`, group: 'plugins', area: p.folder, plugin: p.folder, title: String(s.route ?? s.id ?? ''), doc: why,
        effect: person ? 'person' : 'read', policy: person ? 'person' : 'instant', skipped: true, input: { type: 'object' }, rest: null, mcp: [], cli: '' });
    }
  }
  return out;
}

/** MCP tools of the console's own server (mcp_server.py), with their annotation and doc. */
export function mcpEntries(exclude = new Set()) {
  const src = read('apps/console-web/server/mcp_server.py');
  const out = [];
  for (const m of src.matchAll(/@mcp\.tool\(([^)]*)\)\s*\n\s*async def ([a-z_0-9]+)\(([^]*?)\)\s*(?:->[^:]*)?:\s*\n\s*"""([^]*?)"""/g)) {
    const name = m[2];
    if (exclude.has(name)) continue;
    const ann = m[1];
    const effect = /DESTRUCT/.test(ann) ? 'destructive' : /NAVIGATE/.test(ann) ? 'navigate' : /READ/.test(ann) ? 'read' : 'write';
    // split the parameters on top-level commas only (Literal["a", "b"] holds commas of its own)
    const params = []; let depth = 0; let cur = '';
    for (const ch of m[3]) { if ('[('.includes(ch)) depth++; if ('])'.includes(ch)) depth--; if (ch === ',' && depth === 0) { params.push(cur); cur = ''; } else cur += ch; }
    params.push(cur);
    const list = params.map((x) => x.trim()).filter((x) => x && x !== 'self' && !x.startsWith('*'));
    const props = Object.fromEntries(list.map((x) => {
      const [n, rest = ''] = x.split(/:(.*)/s); const [typ, ...def] = rest.split('=');
      const lit = typ.match(/Literal\[([^\]]*)\]/);
      const schema = lit ? { enum: lit[1].split(',').map((v) => v.trim().replace(/^["']|["']$/g, '')) } : { type: /int|float/.test(typ) ? 'number' : /bool/.test(typ) ? 'boolean' : /list/.test(typ) ? 'array' : /dict/.test(typ) ? 'object' : 'string' };
      if (def.length) { const d = def.join('=').trim(); const py = { None: null, True: true, False: false }; schema.default = d in py ? py[d] : /^-?\d+(\.\d+)?$/.test(d) ? Number(d) : d.replace(/^["']|["']$/g, ''); }
      return [n.trim(), schema];
    }));
    const required = list.filter((x) => !x.includes('=')).map((x) => x.split(':')[0].trim());
    const doc = m[4].replace(/\s+/g, ' ').trim();
    out.push({ id: `mcp/${name}`, group: 'mcp', area: name.split('_')[0], title: name, doc, effect, policy: policyOf(effect), input: { type: 'object', properties: props, required }, rest: null, mcp: [name], cli: '', docs: 'apps/console-web/server/mcp_server.py' });
  }
  return out;
}

/** Routes in one server module: `@<obj>.<method>("<path>")` with the docstring under the def. */
function routesIn(src, obj, prefix, file) {
  const out = [];
  const re = new RegExp(`@${obj}\\.(get|post|put|patch|delete)\\(\\s*"([^"]*)"`, 'g');
  for (const m of src.matchAll(re)) {
    const method = m[1].toUpperCase();
    const path = `${prefix}${m[2]}` || '/';
    const after = src.slice(m.index, m.index + 3000);
    const doc = after.match(/\n\s*(?:async )?def [a-z_0-9]+\([^]*?\)[^:\n]*:\s*\n\s*"""([^]*?)"""/)?.[1] ?? '';
    const effect = method === 'GET' ? 'read' : method === 'DELETE' ? 'destructive' : 'write';
    out.push({ id: `rest/${method} ${path}`, group: 'rest', area: path.split('/')[2] ?? 'api', title: `${method} ${path}`, doc: doc.replace(/\s+/g, ' ').trim(), effect, policy: policyOf(effect), input: { type: 'object' }, rest: { method, path }, mcp: [], cli: '', docs: file });
  }
  return out;
}

/** Routes the console server answers itself: main.py, and every server module mounting an APIRouter with a literal prefix. */
export function restEntries() {
  const dir = 'apps/console-web/server';
  const out = routesIn(read(`${dir}/main.py`), 'app', '', `${dir}/main.py`);
  const files = existsSync(join(ROOT, dir)) ? readdirSync(join(ROOT, dir)).filter((f) => f.endsWith('.py') && f !== 'main.py' && !f.startsWith('test_')) : [];
  for (const f of files) {
    const src = read(`${dir}/${f}`);
    for (const m of src.matchAll(/\b([a-z_]+)\s*=\s*APIRouter\(\s*prefix="(\/api\/[^"]+)"/g)) out.push(...routesIn(src, m[1], m[2], `${dir}/${f}`));
  }
  const seen = new Set();
  return out.filter((x) => (seen.has(x.id) ? false : (seen.add(x.id), true)));
}

/** axf CLI commands (axf.mjs's own; plugin and control commands are listed with their entries). */
export function cliEntries() {
  const src = read('framework/cli/axf.mjs');
  const out = [];
  const seen = new Set();
  for (const m of src.matchAll(/case '([a-z][a-z0-9-]*)':/g)) {
    if (seen.has(m[1])) continue; seen.add(m[1]);
    const near = src.slice(m.index, m.index + 600);
    const usage = near.match(/usage:? ?([^'`"\n]{4,160})/i)?.[1] ?? '';
    out.push({ id: `cli/${m[1]}`, group: 'cli', area: 'axf', title: `axf ${m[1]}`, doc: usage.trim(), effect: /^(list|validate|schemas|libraries|modules|templates|boilerplates|ported-kits|library-templates)$/.test(m[1]) ? 'read' : 'write', policy: 'instant', input: { type: 'object' }, rest: null, mcp: [], cli: `axf ${m[1]}`, local: true, docs: 'framework/cli/axf.mjs' });
  }
  return out;
}

/** The console-control inventory (written when missing: it is generated, never committed). */
export function loadInventory() {
  const file = join(ROOT, INVENTORY);
  if (!existsSync(file)) {
    try { execFileSync(process.execPath, [join(ROOT, 'apps/console-web/scripts/control-inventory.mjs')], { cwd: ROOT, stdio: 'ignore', timeout: 120000 }); } catch { /* no inventory: no covered rows */ }
  }
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return {}; }
}

/** Where an inventory item lives, for grouping: its plugin, its screen, else the console shell. */
const whereOf = (x, kind) => (x.plugin ? `plugin:${x.plugin}` : kind === 'plugin' ? `plugin:${x.folder}` : x.view ? `view:${x.view}` : String(x.address ?? '').startsWith('view:') ? String(x.address).split('/')[0] : x.source ? String(x.source).split('/')[0] : 'console');

/**
 * UI coverage (api-coverage@1): every element of the console with the API path that reaches it. Covered = it has a
 * console-control@1 address (so REST, MCP, CLI and voice all reach it); person-only = only Brett's tap; gap = a control
 * check-console-control.mjs finds without an address.
 */
export async function coverageRows() {
  const inv = loadInventory();
  const rows = [];
  const add = (kind, list, verb) => {
    for (const x of list ?? []) {
      if (!x.address) continue;
      const person = x.personOnly === true;
      rows.push({ kind, id: x.address, label: x.label || x.id || x.key || x.address, where: whereOf(x, kind), file: x.file ?? '', api: `console.control ${verb} ${x.address}`,
        status: person ? 'person-only' : 'covered', mcp: verb === 'press' ? 'console_control_do' : verb === 'set' ? 'console_control_do' : 'console_control_focus', cli: `axf console do ${verb} '${x.address}'` });
    }
  };
  add('screen', inv.views, 'open');
  add('nav', inv.nav, 'open');
  add('tab-row', inv.tabGroups, 'set');
  add('tab', (inv.tabGroups ?? []).flatMap((g) => (g.tabs ?? []).map((t) => ({ ...t, file: g.file, plugin: g.plugin, view: g.view, label: t.label ?? t.value }))), 'open');
  add('settings-tab', inv.settingsTabs, 'open');
  add('setting', inv.settings, 'set');
  add('function', inv.functions, 'press');
  add('button', inv.buttons, 'press');
  add('plugin', inv.plugins, 'plugin.enable');
  let where = {};
  try { ({ where } = (await import('./check-console-control.mjs')).coverage()); } catch { /* the scan needs the inventory; none → no gap rows */ }
  const FIX = { rawButtons: 'add data-axf-target, or draw it with the framework Button', toolbars: 'give the toolbar an aria-label', dataGrids: 'give the DataGrid an id', tabGroups: 'give the TabGroup a static id', views: 'register the view', nav: 'point the nav entry at a view', settings: 'declare the setting in a settings group', plugins: 'regenerate the inventory' };
  for (const [kind, list] of Object.entries(where ?? {})) {
    for (const w of list ?? []) {
      const [file, line] = String(w).split(/:(?=\d+$)/);
      rows.push({ kind: kind.replace(/s$/, ''), id: String(w), label: line ? `${file.split('/').pop()}:${line}` : String(w), where: file.includes('/plugins/') ? `plugin:${file.split('/plugins/')[1].split('/')[0]}` : file.split('/').slice(0, 3).join('/'), file, api: '', status: 'gap', fix: FIX[kind] ?? 'give it a console-control@1 address' });
    }
  }
  const summary = { elements: rows.length, ...Object.fromEntries(COVERAGE_STATUS.map((s) => [s, rows.filter((r) => r.status === s).length])) };
  return { $axf: COVERAGE_FRAME, summary, items: rows };
}

/** Which UI kinds each control@1 entry reaches (so an entry can show the elements it stands for). */
const UI_OF = {
  'control/console.control/act/open': ['screen', 'nav', 'tab', 'settings-tab'], 'control/console.control/act/focus': ['screen', 'tab', 'setting', 'button'],
  'control/console.control/act/set': ['setting', 'tab-row'], 'control/console.control/act/press': ['button', 'function'],
  'control/console.control/act/plugin.enable': ['plugin'], 'control/console.control/act/plugin.disable': ['plugin'],
  'control/console.screens/act/open': ['screen', 'nav'], 'control/console.settings/act/open': ['settings-tab'], 'control/console.actions/act/run': ['function'],
};

/** The whole registry: every entry, with the UI elements each stands for. */
export async function buildRegistry() {
  const control = controlEntries();
  const plugins = pluginEntries();
  const mcp = mcpEntries(new Set([...CONSOLE_TOOLS, 'control_list', 'control_get', 'control_set', 'control_reset', 'control_add', 'control_remove', 'control_act']));
  const rest = restEntries();
  const cli = cliEntries();
  const entries = [...control, ...plugins, ...mcp, ...rest, ...cli];
  const coverage = await coverageRows();
  for (const en of entries) {
    const kinds = UI_OF[en.id];
    if (!kinds) continue;
    const ui = coverage.items.filter((x) => x.status !== 'gap' && kinds.includes(x.kind));
    if (ui.length) { en.uiCount = ui.length; en.ui = ui.slice(0, 40).map((x) => ({ kind: x.kind, label: x.label, where: x.where, file: x.file, path: x.id })); }
  }
  const count = (f) => entries.reduce((m, x) => { const k = f(x); m[k] = (m[k] ?? 0) + 1; return m; }, {});
  return {
    $axf: FRAME, generatedAt: new Date().toISOString(),
    summary: { entries: entries.length, byGroup: count((x) => x.group), byPolicy: count((x) => x.policy), mcpTools: new Set(entries.flatMap((x) => x.mcp ?? [])).size, uiElements: coverage.summary.elements, uiGaps: coverage.summary.gap },
    entries,
    coverage: coverage.items,
    coverageSummary: coverage.summary,
  };
}

async function main(argv) {
  const json = argv.includes('--json');
  const [cmd = 'summary', ...rest] = argv.filter((a) => a !== '--json');
  const reg = await buildRegistry();
  if (cmd === 'find') {
    const words = rest.join(' ').toLowerCase().split(/\s+/).filter(Boolean);
    const hits = reg.entries.filter((x) => words.every((w) => `${x.id} ${x.title} ${x.doc} ${x.mcp.join(' ')} ${x.cli}`.toLowerCase().includes(w)));
    console.log(json ? JSON.stringify(hits, null, 1) : hits.map((x) => `${x.policy.padEnd(8)} ${x.id.padEnd(48)} ${x.title}`).join('\n') || 'nothing matches');
    return 0;
  }
  if (json) { process.stdout.write(JSON.stringify(reg)); return 0; }
  const s = reg.summary;
  console.log(`${s.entries} API paths (${Object.entries(s.byGroup).map(([k, v]) => `${k} ${v}`).join(', ')}); ${s.mcpTools} MCP tools; policy ${Object.entries(s.byPolicy).map(([k, v]) => `${k} ${v}`).join(', ')}; UI ${s.uiElements} elements, ${s.uiGaps} gaps`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(e?.stack ?? e); process.exitCode = 1; });
