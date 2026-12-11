#!/usr/bin/env node
/**
 * Plan Studio 2.0 CLI + store (plan-tree@1). One file holds the whole tree, so every surface (console page, REST,
 * MCP, CLI, AmberX voice) reads and writes the same thing through the same pure core (web/tree-core.mjs):
 *
 *   <store>/tree.json          plan-tree@1 (items nested to any depth + the trash for undo)
 *
 * <store> is the hub's shared data where /projects is mounted (the console container): /projects/amberx-axf/_data/
 * plan-studio-2/, per project (projects@1). Elsewhere it is the plugin's data folder (.axf-console/plugins/plan-studio-2).
 * AXF_PLAN_TREE_DIR overrides (tests). plans.mjs is plans@1 over this tree (control@1 planner.plans, the project seed CLI).
 *
 *   node apps/console-web/plugins/plan-studio-2/tree.mjs tree [<item>] [--md]     the tree (indented), or one branch
 *   … list [--kind step] [--under <item>] [--q words]                            flat rows
 *   … show <item>                                                                one item with its path and progress
 *   … find <words> [--kind k] [--under <item>]                                   matches, best first (focus to open each)
 *   … add <kind> "<title>" [--in <item>] [--at n] [--body …] [--model Opus] [--minutes 20] [--priority P1] [--tags a,b]
 *   … rename <item> "<title>" · edit <item> --title … --status … --done true --priority … --model … --minutes … --kind …
 *   … move <item> [--in <item>|--top] [--at n] · up <item> · down <item> · indent <item> · outdent <item>
 *   … duplicate <item> · delete <item> · undo [<trash id>] · trash
 *   … link <item> <todo|build|note|shipped|plan|url> <ref> [--label …] · unlink <item> <type> <ref>
 *   … collapse [<item>|--all] · expand [<item>|--all]
 *   … export [<item>] [--json] [--out file] · import <file.json> [--in <item>]
 *   … say "<spoken sentence>"                                     one voice command (what AmberX and the page's mic send)
 *   … clear --yes                                                 everything gone (the trash too)
 *   … api '<json {op,…}>'                                         what the server calls (also reads stdin)
 *   … where
 *   --json on any command prints one JSON line.
 *
 * `<item>` is an id, or the title / words in it ("the step about deploy"): tree-core resolve().
 */
import { chmodSync, chownSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as tc from './web/tree-core.mjs';
import * as dataFiles from '../../../../framework/core/data-files.mjs';
import { persistRoot } from '../../../../framework/cli/persist.mjs';
import { projectDataDir } from '../../../../framework/cli/projects.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, '../../../..');
export const FOLDER = 'plan-studio-2';
export const FILE = 'tree.json';

// Through data-files (data-store@1): the hub copy maps to planner/v2/tree.json, so the tree follows the planner
// namespace's mode (local file, shadow copy, or axf-data only after the cut-over).
const readJson = (f, d = null) => { try { return dataFiles.readJsonSync(f, d); } catch { return d; } };
const writeJson = (f, v) => dataFiles.writeJsonSync(f, v, 1);

/** Where the tree lives: the hub's shared data per project, else the plugin's data folder; AXF_PLAN_TREE_DIR as given. */
export function storeDir() {
  if (process.env.AXF_PLAN_TREE_DIR) return process.env.AXF_PLAN_TREE_DIR;
  const root = persistRoot();
  return projectDataDir(root ? join(root, FOLDER) : join(ROOT, '.axf-console/plugins', FOLDER));
}
export const onHub = () => !process.env.AXF_PLAN_TREE_DIR && !!persistRoot();
const file = () => join(storeDir(), FILE);

export function load() { return tc.normalize(readJson(file(), tc.emptyState())); }
export function save(state) {
  const s = tc.normalize(tc.stored(state));
  writeJson(file(), s); handBack(file());
  return s;
}

/** Written as root (a VPS session's CLI): the file goes back to the folder's owner, group-writable, so the console can still write it. */
function handBack(f) {
  if (process.getuid?.() !== 0) return;
  try { const st = statSync(dirname(f)); if (st.uid !== 0) { chownSync(f, st.uid, st.gid); chmodSync(f, 0o664); } } catch { /* best effort */ }
}

/** tc.add (the tree makes the id). → { state, item } */
export function addItem(state, args = {}) {
  if (tc.kindFor(state, args) === 'plan' && !String(args.title ?? '').trim()) throw new tc.TreeError('validation', 'a plan needs a title');
  return tc.add(state, { ...args, id: undefined });
}
/** The titles of a group path: 'A > B' or ['A', 'B'] → ['A', 'B'] (blank parts dropped). */
export const groupPath = (under) => (Array.isArray(under) ? under : String(under ?? '').split('>')).map((p) => String(p ?? '').trim().slice(0, 200)).filter(Boolean);
const sameTitle = (a, b) => String(a ?? '').trim().replace(/\s+/g, ' ').toLowerCase() === String(b ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
/**
 * The group a new plan is filed in: each title of `under` is a plan found among the children of the one before it
 * (the first at the top level; title match, case and spacing aside), made as a plan when missing. → { state, parent }
 */
export function groupFor(state, under, { by = '' } = {}) {
  let s = state; let parent = null;
  for (const title of groupPath(under)) {
    const hit = tc.children(s, parent).find((i) => i.kind === 'plan' && sameTitle(i.title, title));
    if (hit) { parent = hit.id; continue; }
    const r = addItem(s, { kind: 'plan', parent, title, by });
    s = r.state; parent = r.item.id;
  }
  return { state: s, parent };
}
/** A new plan in one go (`under` files it in a group: 'Fixes > Watchdog fixes'). → { id, item } */
export function createPlan({ title = '', body = '', by = '', under = '' } = {}) {
  const g = groupFor(load(), under, { by });
  const res = addItem(g.state, { kind: 'plan', parent: g.parent, title, body, by });
  const st = save(res.state);
  return { id: res.item.id, item: { id: res.item.id, title: res.item.title, kind: 'plan', path: tc.pathOf(st, res.item.id) } };
}

/* ------------------------------------------------------------------ one op → one change (the server, the CLI, voice) */

const view = (s, it) => (it ? { ...it, path: tc.pathOf(s, it.id), depth: tc.depthOf(s, it.id), progress: tc.progress(s, it.id), children: tc.children(s, it.id).length } : null);

/** The whole tree as the page draws it. */
export function stateView(s) {
  return { ok: true, $axf: tc.SCHEMA, rev: s.rev,
    count: s.items.length, roots: tc.roots(s).length, trash: s.trash.map((t) => ({ id: t.id, title: t.title, at: t.at, items: t.items.length })), progress: tc.progress(s, null), store: storeDir(), onHub: onHub(), kinds: tc.KINDS, statuses: tc.STATUSES, priorities: tc.PRIORITIES, models: tc.MODELS, linkTypes: tc.LINK_TYPES, items: s.items };
}

/**
 * Run one operation on the store and save. `r` = { op, … }. Returns { ok, … } with the changed item when there is one.
 * Reads: state · tree · get · find · export · trash. Writes: add · rename · edit · move · nudge · indent · outdent ·
 * duplicate · delete · undo · link · unlink · collapse · import · say · clear.
 */
export function api(r, { by = '' } = {}) {
  const who = String(r.by ?? by ?? '');
  const s = load();
  const done = (res, msg) => { const st = save(res.state); const it = res.item ? view(st, tc.byId(st, res.item.id) ?? res.item) : null; return { ok: true, rev: st.rev, item: it, say: msg, ...Object.fromEntries(Object.entries(res).filter(([k]) => !['state', 'item'].includes(k))) }; };
  switch (r.op) {
    case 'state': return stateView(s);
    case 'tree': { const root = r.id ? tc.resolve(s, r.id) : null; if (r.id && !root) throw new tc.TreeError('not_found', `no item "${r.id}"`); return { ok: true, rev: s.rev, root: root ? view(s, root) : null, tree: tc.tree(s, root?.id ?? null) }; }
    case 'get': { const it = tc.resolve(s, r.id); if (!it) throw new tc.TreeError('not_found', `no item "${r.id}"`); return { ok: true, item: view(s, it), children: tc.children(s, it.id).map((c) => view(s, c)), ancestors: tc.ancestors(s, it.id).map((a) => ({ id: a.id, title: a.title, kind: a.kind })) }; }
    case 'find': { const under = r.under ? tc.resolve(s, r.under)?.id ?? '' : ''; return { ok: true, hits: tc.find(s, r.q ?? '', { kind: r.kind ?? '', limit: Math.max(1, Math.min(Number(r.limit) || 20, 200)), under }) }; }
    case 'export': { if (r.format === 'json') return { ok: true, format: 'json', data: tc.toJson(s, r.id || null) }; return { ok: true, format: 'md', markdown: tc.toMarkdown(s, r.id || null) }; }
    case 'trash': return { ok: true, trash: s.trash.map((t) => ({ id: t.id, title: t.title, at: t.at, by: t.by, items: t.items.length })) };
    case 'add': { const res = addItem(s, { parent: r.parent ?? r.in ?? null, kind: r.kind, title: r.title, body: r.body, index: r.index, by: who, status: r.status, priority: r.priority, model: r.model, minutes: r.minutes, tags: r.tags }); return done(res, `Added the ${tc.KIND_LABEL[res.item.kind].toLowerCase()} "${res.item.title}"${res.item.parent ? ` inside "${tc.byId(res.state, res.item.parent).title}"` : ''}.`); }
    case 'rename': { const res = tc.rename(s, r.id, r.title, who); return done(res, `Renamed to "${res.item.title}".`); }
    case 'edit': { const res = tc.edit(s, r.id, r.patch ?? r, who); return done(res, res.changed ? `Changed "${res.item.title}".` : 'Nothing changed.'); }
    case 'move': { const res = tc.move(s, r.id, { parent: r.parent ?? r.in ?? null, index: r.index }); return done(res, `Moved "${res.item.title}" ${res.item.parent ? `into "${tc.byId(res.state, res.item.parent).title}"` : 'to the top level'}.`); }
    case 'nudge': { const res = tc.nudge(s, r.id, Number(r.delta) || 0); return done(res, `Moved "${res.item.title}" ${Number(r.delta) < 0 ? 'up' : 'down'}.`); }
    case 'indent': { const res = tc.indent(s, r.id); return done(res, res.changed === false ? 'It is already first; nothing to indent into.' : `Indented "${res.item.title}".`); }
    case 'outdent': { const res = tc.outdent(s, r.id); return done(res, res.changed === false ? 'It is already at the top level.' : `Outdented "${res.item.title}".`); }
    case 'duplicate': { const res = tc.duplicate(s, r.id, who); return done(res, `Duplicated it as "${res.item.title}" (${res.count} items).`); }
    case 'delete': { const res = tc.remove(s, r.id, who); return done(res, `Deleted "${res.item.title}" (${res.removed} items). Say undo to bring it back.`); }
    case 'undo': { const res = tc.undo(s, r.trashId ?? ''); return done(res, res.item ? `Brought back "${res.item.title}".` : `Brought ${res.restored} items back.`); }
    case 'link': { const res = tc.link(s, r.id, { type: r.type, ref: r.ref, label: r.label }); return done(res, res.changed ? `Linked "${res.item.title}" to the ${r.type} ${r.label || r.ref}.` : 'That link is already there.'); }
    case 'unlink': { const res = tc.unlink(s, r.id, { type: r.type, ref: r.ref }); return done(res, res.changed ? 'Link removed.' : 'No such link.'); }
    case 'collapse': { const ids = r.all ? null : [tc.resolve(s, r.id)?.id].filter(Boolean); if (!r.all && !ids.length) throw new tc.TreeError('not_found', `no item "${r.id}"`); const res = tc.setCollapsed(s, ids, r.collapsed !== false); return done(res, `${r.collapsed === false ? 'Expanded' : 'Collapsed'} ${r.all ? 'everything' : 'it'}.`); }
    case 'import': { const res = tc.importItems(s, r.data, { parent: r.parent ?? r.in ?? null, by: who }); return done(res, `Imported ${res.imported} items.`); }
    case 'say': {
      const cmd = tc.parseVoice(r.text ?? '');
      if (!cmd) return { ok: false, understood: false, say: "I didn't catch a plan command. Try: new plan Launch, add a step Deploy to Launch, rename it, delete it, undo." };
      if (cmd.op === 'open') { const it = tc.resolve(s, cmd.id); if (!it) throw new tc.TreeError('not_found', `no item "${cmd.id}"`); return { ok: true, understood: true, command: cmd, item: view(s, it), focus: `plan-studio-2.focus:${it.id}`, say: `Opening "${it.title}".` }; }
      if (cmd.op === 'find') { const hits = tc.find(s, cmd.q, { limit: 5 }); return { ok: true, understood: true, command: cmd, hits, say: hits.length ? `Found ${hits.length}: ${hits.map((h) => h.title).join(', ')}.` : 'Nothing matches.' }; }
      if (cmd.op === 'export') { const it = tc.resolve(s, cmd.id); if (!it) throw new tc.TreeError('not_found', `no item "${cmd.id}"`); return { ok: true, understood: true, command: cmd, markdown: tc.toMarkdown(s, it.id), say: `Exported "${it.title}" as Markdown.` }; }
      if (cmd.op === 'send-to-build') return { ok: false, understood: true, command: cmd, say: 'Plans are not sent to build any more: there is no build pipeline.' };
      const map = { add: { op: 'add', kind: cmd.kind, title: cmd.title, parent: cmd.parent }, collapse: { op: 'collapse', id: cmd.id, all: !!cmd.all, collapsed: cmd.collapsed } };
      const out = api({ ...(map[cmd.op] ?? cmd), by: who, via: r.via ?? 'voice' });
      return { ...out, understood: true, command: cmd };
    }
    case 'clear': { if (r.confirm !== true && r.yes !== true) throw new tc.TreeError('confirm', 'clearing everything needs confirm: true'); const res = tc.clearAll(s); const st = save(res.state); return { ok: true, rev: st.rev, removed: res.removed, say: `Cleared ${res.removed} items.` }; }
    default: throw new tc.TreeError('validation', `unknown op "${r.op}"`);
  }
}

/* ------------------------------------------------------------------ CLI */

function parseArgs(argv) {
  const pos = []; const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const k = a.slice(2); const v = argv[i + 1]; if (v === undefined || v.startsWith('--')) flags[k] = true; else { flags[k] = v; i++; } } else pos.push(a);
  }
  return { pos, flags };
}
const indentTree = (rows, depth = 0, out = []) => { for (const r of rows) { const mark = tc.CHECKABLE.has(r.kind) ? (r.done ? '[x] ' : '[ ] ') : ''; out.push(`${'  '.repeat(depth)}${mark}${r.title}  (${r.kind}${r.model ? `, ${r.model}` : ''}${r.minutes ? `, ${r.minutes} min` : ''})  ${r.id}`); indentTree(r.children, depth + 1, out); } return out; };

export async function main(argv = process.argv.slice(2)) {
  const { pos, flags } = parseArgs(argv);
  const [cmd, ...a] = pos;
  const json = !!flags.json;
  const out = (v, text) => { if (json || text === undefined) console.log(JSON.stringify(v)); else console.log(text); };
  const bool = (v) => (v === undefined ? undefined : v === true || v === 'true' || v === 'yes' || v === '1');
  try {
    switch (cmd) {
      case 'where': return out({ store: storeDir(), onHub: onHub() }, storeDir());
      case 'tree': { const r = api({ op: 'tree', id: a[0] }); if (flags.md) return out(r, api({ op: 'export', id: a[0] }).markdown); return out(r, indentTree(r.tree).join('\n') || '(empty: nothing in Plan Studio 2.0 yet)'); }
      case 'list': { const s = load(); const under = flags.under ? tc.resolve(s, flags.under)?.id ?? '' : ''; const rows = tc.find(s, flags.q ?? '', { kind: flags.kind ?? '', limit: 1000, under }); return out({ ok: true, rows }, rows.map((h) => `${h.kind.padEnd(7)} ${h.id.padEnd(40)} ${h.path}`).join('\n')); }
      case 'show': { const r = api({ op: 'get', id: a[0] }); return out(r, `${r.item.path}\n${r.item.kind} · ${r.item.status || '-'} · ${r.item.priority || '-'} · ${r.item.model || '-'}${r.item.minutes ? ` · ${r.item.minutes} min` : ''} · ${r.item.progress.done}/${r.item.progress.total} done\n${r.item.body}\n${r.item.links.map((l) => `↳ ${l.type}: ${l.label || l.ref}`).join('\n')}`); }
      case 'find': { const r = api({ op: 'find', q: a.join(' '), kind: flags.kind, under: flags.under }); return out(r, r.hits.map((h) => `${h.kind.padEnd(7)} ${h.path}  →  ${h.focus}`).join('\n') || 'nothing matches'); }
      case 'add': { const r = api({ op: 'add', via: 'cli', kind: a[0], title: a.slice(1).join(' '), parent: flags.in, index: flags.at === undefined ? undefined : Number(flags.at), body: flags.body, model: flags.model, minutes: flags.minutes, priority: flags.priority, status: flags.status, tags: flags.tags ? String(flags.tags).split(',') : undefined }); return out(r, `${r.say} id ${r.item.id}`); }
      case 'rename': return out(api({ op: 'rename', id: a[0], title: a.slice(1).join(' ') }), 'renamed');
      case 'edit': { const patch = { title: flags.title, body: flags.body, status: flags.status, done: bool(flags.done), priority: flags.priority, model: flags.model, minutes: flags.minutes, kind: flags.kind, tags: flags.tags ? String(flags.tags).split(',') : undefined }; for (const k of Object.keys(patch)) if (patch[k] === undefined) delete patch[k]; const r = api({ op: 'edit', id: a[0], patch }); return out(r, r.say); }
      case 'move': { const r = api({ op: 'move', id: a[0], parent: flags.top ? null : flags.in ?? null, index: flags.at === undefined ? undefined : Number(flags.at) }); return out(r, r.say); }
      case 'up': return out(api({ op: 'nudge', id: a[0], delta: -1 }), 'moved up');
      case 'down': return out(api({ op: 'nudge', id: a[0], delta: 1 }), 'moved down');
      case 'indent': return out(api({ op: 'indent', id: a[0] }), 'indented');
      case 'outdent': return out(api({ op: 'outdent', id: a[0] }), 'outdented');
      case 'duplicate': { const r = api({ op: 'duplicate', id: a[0] }); return out(r, `${r.say} id ${r.item.id}`); }
      case 'delete': { const r = api({ op: 'delete', id: a[0] }); return out(r, `${r.say} (trash ${r.trashId})`); }
      case 'undo': { const r = api({ op: 'undo', trashId: a[0] }); return out(r, r.say); }
      case 'trash': { const r = api({ op: 'trash' }); return out(r, r.trash.map((t) => `${t.id}  ${t.at}  ${t.title} (${t.items})`).join('\n') || 'the trash is empty'); }
      case 'link': return out(api({ op: 'link', id: a[0], type: a[1], ref: a[2], label: flags.label }), 'linked');
      case 'unlink': return out(api({ op: 'unlink', id: a[0], type: a[1], ref: a[2] }), 'unlinked');
      case 'collapse': return out(api({ op: 'collapse', id: a[0], all: !!flags.all || !a[0], collapsed: true }), 'collapsed');
      case 'expand': return out(api({ op: 'collapse', id: a[0], all: !!flags.all || !a[0], collapsed: false }), 'expanded');
      case 'export': { const r = api({ op: 'export', id: a[0], format: flags.json ? 'json' : 'md' }); const text = r.format === 'json' ? JSON.stringify(r.data, null, 1) : r.markdown; if (flags.out) { writeFileSync(flags.out, text); return console.log(`wrote ${flags.out}`); } return console.log(text); }
      case 'import': { const data = JSON.parse(readFileSync(a[0] === '-' ? 0 : a[0], 'utf8')); return out(api({ op: 'import', data, parent: flags.in }), 'imported'); }
      case 'say': { const r = api({ op: 'say', text: a.join(' ') }); return out(r, r.say); }
      case 'clear': { if (!flags.yes) throw new tc.TreeError('confirm', 'add --yes to clear everything'); return out(api({ op: 'clear', yes: true }), 'cleared'); }
      case 'api': { const raw = a[0] ?? readFileSync(0, 'utf8'); const r = api(JSON.parse(raw)); return console.log(JSON.stringify(r)); }
      default: console.error('usage: tree.mjs tree|list|show|find|add|rename|edit|move|up|down|indent|outdent|duplicate|delete|undo|trash|link|unlink|collapse|expand|export|import|say|clear|api|where'); process.exitCode = 2;
    }
  } catch (e) {
    const err = { ok: false, error: e.message, code: e.code ?? 'error' };
    if (json || cmd === 'api') console.log(JSON.stringify(err)); else console.error(e.message);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
