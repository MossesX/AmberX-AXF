#!/usr/bin/env node
/**
 * ui-api@1 parity check: every UI is fully API-controllable (build ui-api-parity-rule, Nov 8 2026, Brett: "anything
 * with a UI must have API functions that can do everything the UI can (open, read state, every action, every setting).
 * Voice control is the app's main selling point and rides on this.").
 *
 * console-control@1 (check-console-control.mjs) proves every control has an address, so it can be pressed while it is
 * on screen. Parity asks more: a named operation that does the same job headless (an agent, a voice intent, a script),
 * plus a named read of what the screen shows. For every console plugin view and dialog, and for the console's and the
 * framework's own UI, this lists
 *
 *   open      its deep link: `?axf-open=view:<id>` (console-control@1 address, run on load by src/native/axfNative.ts)
 *   state     refs that read what is on screen (a read command, the setting keys that hold the selection)
 *   actions   every control in its files → a named op (a plugin command, a console action, a setting key), or `uiOnly`
 *             with the reason the API needs none (a scroll, a filter the read command already takes, …)
 *   settings  every settings control → a setting key or a settings command (the same map)
 *
 * The map lives in each plugin's plugin.json, and for the console's / framework's own UI in framework/spec/ui-api-map.json:
 *
 *   "ui": { "$axf": "ui-api@1", "views": { "<view or dialog id>": {
 *     "files": ["web/books.tsx"],                         the sources whose controls belong to it (plugin-relative)
 *     "state": ["book-outline", "value:glossary.books.open"],
 *     "actions": { "<control label>": "<ref>" | ["<ref>", …] },
 *     "uiOnly": { "<control label>": "<why the API needs no op>" } } } }
 *
 *   keys: a view id, a dialog id, or `settings:<tab id>` for a plugin settings sub-tab (Settings → Plugins → <tab>)
 *
 *   refs: <command id> (this plugin's plugin-commands@1 id) · <folder>/<command id> · action:<console action id>
 *         · value:<setting key> · view:<id> · dialog:<id> · settings:<tab id>
 *         · control:<address> (a console-control@1 target with a `state` read, registered in the area's own sources)
 *
 * Gaps: a control no map names (one per label and file), a view or dialog without a state ref. A ref that names nothing
 * (no such command or action) is an error. CI (`check`) fails on errors, on a UI area whose gaps grow past
 * framework/spec/ui-parity-baseline.json (the ratchet: it only comes down), on a new area with any gap, and on a mapped
 * view that isn't full.
 *
 *   node framework/cli/ui-parity.mjs                    summary per area (views, mapped, gaps vs baseline)
 *   node framework/cli/ui-parity.mjs gaps [area]        every gap: file, label, what to add
 *   node framework/cli/ui-parity.mjs show <area>        one area's views with open / state / actions
 *   node framework/cli/ui-parity.mjs audit              markdown table of every area lacking full parity
 *   node framework/cli/ui-parity.mjs links              the deep link of every plugin view, dialog and settings tab
 *   node framework/cli/ui-parity.mjs check              CI
 *   node framework/cli/ui-parity.mjs write-baseline     after a real reduction (never to hide a new gap)
 *   --json on any of them
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registry as pluginRegistry } from './plugin-commands.mjs';

export const ROOT = resolve(process.env.AXF_ROOT || join(dirname(fileURLToPath(import.meta.url)), '../..'));
export const FRAME = 'ui-api@1';
export const BASELINE = 'framework/spec/ui-parity-baseline.json';
export const SHARED_MAP = 'framework/spec/ui-api-map.json';
export const OPEN_PARAM = 'axf-open';
const PLUGINS = 'apps/console-web/plugins';
/** The console's and the framework's own UI (not in a plugin): held by the same ratchet, mapped in SHARED_MAP. */
const AREAS = [
  { area: 'console', dir: 'apps/console-web/src', skip: /(^|\/)(axf|assets|assets-overrides)(\/|$)|\.test\.|\.d\.ts$/ },
  { area: 'framework', dir: 'framework/react', skip: /\.test\.|\.d\.ts$|(^|\/)vendor\// },
  { area: 'framework', dir: 'framework/libs', skip: /\.test\.|\.d\.ts$|(^|\/)(vendor|python)\// },
];
const REF = /^(?:(action|value|view|dialog|settings|control):(.+)|([a-z0-9][a-z0-9-]*)\/([a-z0-9][a-z0-9._-]*)|([a-z0-9][a-z0-9._-]*))$/;

const read = (p) => readFileSync(p, 'utf8');
function files(dir, test) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const n of readdirSync(dir).sort()) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) { if (!['node_modules', 'vendor', 'dist', 'server'].includes(n) && !n.startsWith('.')) out.push(...files(p, test)); } else if (test(n, p)) out.push(p);
  }
  return out;
}
const srcTest = (n) => /\.(tsx|jsx)$/.test(n) && !/\.(test|spec)\./.test(n);

/** What `?axf-open=` takes to open each kind: a view address, the runtime's `dialog:<id>` action, a plugin settings sub-tab address. */
export const openTargetOf = (kind, id) => (kind === 'view' ? `view:${id}` : kind === 'dialog' ? `dialog:${id}` : `view:settings/tab:settings.tabs=plugins/subtab:settings.subtabs=${id}`);

/** The deep link that opens a console-control@1 address or runs an action id: `?axf-open=view:<id>` (base '' → the query alone). */
export function openLink(target, base = '') {
  const b = String(base ?? '').replace(/[?#].*$/, '');
  return `${b}${b && !b.endsWith('/') ? '/' : ''}?${OPEN_PARAM}=${encodeURIComponent(target).replace(/%3A/g, ':').replace(/%2F/g, '/').replace(/%3D/g, '=')}`;
}

/* ---------------------------------------------------------------- JSX control scan (text in, facts out) */

const lineOf = (src, i) => src.slice(0, i).split('\n').length;

/** The text of a JSX opening tag starting at `i` (the `<`): up to the `>` that closes it, braces and strings respected. */
export function tagAt(src, i, from = i + 1) {
  let depth = 0; let q = null;
  for (let j = from; j < src.length; j++) {
    const ch = src[j];
    if (q) { if (ch === '\\') { j++; continue; } if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { q = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    else if (ch === '>' && depth === 0) return { text: src.slice(i, j + 1), end: j + 1, selfClosing: src[j - 1] === '/' };
  }
  return null;
}

/** A prop's raw value in a tag (`label="x"` → "x", `label={…}` → "{…}"), or null. */
export function propOf(tag, name) {
  const re = new RegExp(`[\\s{]${name.replace(/[-]/g, '\\-')}=(?:"([^"]*)"|'([^']*)'|\\{)`, 'g');
  const m = re.exec(tag);
  if (!m) return null;
  if (m[1] !== undefined || m[2] !== undefined) return m[1] ?? m[2];
  let depth = 1; const start = m.index + m[0].length;
  for (let j = start; j < tag.length; j++) { if (tag[j] === '{') depth++; else if (tag[j] === '}' && --depth === 0) return `{${tag.slice(start, j)}}`; }
  return '{}';
}

/** Readable text of a label expression ("Save", {`Deny: ${x}`} → "Deny: ", {t('x')} → "{expr}"). */
const labelText = (v) => (v == null ? '' : v.startsWith('{') ? (v.match(/['"`]([^'"`$]{2,60})/)?.[1]?.trim() || '{expr}') : v.trim());

/** The children text of an element (inner tags dropped): its visible name when it has one; '{expr}' when made at run time. */
function childText(src, end, tag) {
  const close = src.indexOf(`</${tag}>`, end);
  const body = src.slice(end, close > end && close - end < 1500 ? close : end + 400);
  const text = body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const plain = text.replace(/\{[^}]*\}/g, ' ').replace(/[\s()?:&|!.,;'"`-]+/g, ' ').trim();
  if (/[A-Za-z]{2}/.test(plain)) return plain.slice(0, 60);
  if (/\{[^}]*[A-Za-z][^}]*\}/.test(text) && !/^\{\s*\}$/.test(text)) return '{expr}';
  return '';
}

/** Inside a <label> or a <Field> that isn't closed yet: a field named by what wraps it. */
function insideLabel(src, at) {
  const back = src.slice(Math.max(0, at - 600), at);
  if (back.lastIndexOf('<label') > back.lastIndexOf('</label>')) return true;
  return back.lastIndexOf('<Field') > back.lastIndexOf('</Field>');
}

/** JSX controls a person presses, flips or fills (framework components and raw elements). */
export const CONTROL_TAGS = ['Button', 'IconButton', 'Switch', 'Checkbox', 'TextField', 'SelectField', 'Slider', 'Segmented', 'TabGroup', 'SearchField', 'NumberField', 'ColorField', 'Toggle', 'MenuButton', 'button', 'input', 'select', 'textarea'];
const NAME_PROPS = ['aria-label', 'ariaLabel', 'label', 'title', 'tip', 'placeholder', 'data-axf-id', 'name', 'aria-labelledby', 'data-axf-toolbar'];

/**
 * Controls in one source: [{ file, label, tag, line }], one per label and file. The label is what a ui-api@1 map keys
 * on (its name prop, else its visible text; a name made at run time is "{expr}", a field wrapped in a <label> / <Field>
 * is "(its <label>)"). Not counted: hidden and file inputs, a control that spreads its props (its owner names it),
 * Brett's own taps (data-axf-person-only) and a framework primitive's inner element (data-axf-ui-parity="skip").
 * A control with no name at all is "(unlabelled <tag>)": give it an aria-label, then map it.
 */
export function scanControls(src, file = '') {
  const out = new Map();
  const re = /<([A-Z][A-Za-z]*|button|input|select|textarea)(?=[\s/><])/g;
  let m;
  while ((m = re.exec(src))) {
    const tag = m[1];
    if (!CONTROL_TAGS.includes(tag)) continue;
    // a generic component (`<Segmented<Kind> …>`): its type argument isn't the end of the tag
    let from = m.index + 1 + tag.length;
    if (src[from] === '<') { const close = src.indexOf('>', from); if (close < 0) continue; from = close + 1; }
    const t = tagAt(src, m.index, from);
    if (!t) continue;
    if (tag === 'input' && /type=["'](hidden|file)["']/.test(t.text)) continue;
    if (/data-axf-person-only|data-axf-ui-parity=["']skip["']/.test(t.text)) continue;
    let label = '';
    for (const p of NAME_PROPS) { const v = propOf(t.text, p); if (v != null && v !== '{}' && v !== '') { label = labelText(v); break; } }
    if (!label && !t.selfClosing) label = childText(src, t.end, tag);
    if (!label && ['input', 'select', 'textarea', 'Checkbox'].includes(tag) && insideLabel(src, m.index)) label = '(its <label>)';
    if (!label && ['input', 'select', 'textarea'].includes(tag) && /\sid=/.test(t.text) && /htmlFor=/.test(src)) label = '(its <label htmlFor>)';
    if (!label && /\{\s*\.\.\.[A-Za-z_]/.test(t.text)) continue;
    if (!label) label = `(unlabelled ${tag})`;
    if (!out.has(label)) out.set(label, { file, label, tag, line: lineOf(src, m.index) });
  }
  return [...out.values()];
}

/** Every console action id any web source registers (framework, console, plugins). */
export function scanActions(src) {
  const ids = [];
  for (const m of src.matchAll(/\b(?:actions|a|rt\.actions|reg)\.register\(\s*['"`]([a-z][a-z0-9._-]*)['"`]/g)) ids.push(m[1]);
  return ids;
}
function allActions() {
  const ids = new Set(['nav', 'settings.open', 'swap', 'dialog.open', 'search.open', 'app.settings']);
  const anySrc = (n) => /\.(tsx?|mjs)$/.test(n) && !/\.d\.m?ts$|\.test\./.test(n);
  for (const d of ['apps/console-web/src', 'framework/react', 'framework/libs', 'framework/core', PLUGINS]) {
    for (const f of files(join(ROOT, d), anySrc)) { if (f.includes('/src/axf/')) continue; for (const id of scanActions(read(f))) ids.add(id); }
  }
  return ids;
}

function loadPlugins() {
  const dir = join(ROOT, PLUGINS);
  let cmds = new Map();
  try { cmds = new Map(pluginRegistry({ apps: ['console-web'] }).plugins.map((p) => [p.folder, p])); } catch { /* registry unreadable: refs to commands will fail and say so */ }
  const out = [];
  for (const folder of existsSync(dir) ? readdirSync(dir).sort() : []) {
    if (folder.startsWith('_') || folder.startsWith('.')) continue;
    const pj = join(dir, folder, 'plugin.json');
    if (!existsSync(pj)) continue;
    let man; try { man = JSON.parse(read(pj)); } catch { continue; }
    const web = files(join(dir, folder, 'web'), srcTest).map((f) => relative(ROOT, f));
    const provides = man.provides ?? [];
    out.push({
      folder, name: man.name ?? folder, man, web,
      views: provides.filter((x) => /^view:/.test(x)).map((x) => x.slice(5)),
      dialogs: provides.filter((x) => /^dialog:/.test(x)).map((x) => x.slice(7)),
      settingsTabs: provides.filter((x) => /^settings-tab:/.test(x)).map((x) => x.slice(13)),
      commands: new Map((cmds.get(folder)?.commands ?? []).map((c) => [c.id, c])),
    });
  }
  return out;
}

/** Resolve one ref → '' (fine) or why it names nothing. */
export function refError(ref, ctx) {
  const m = REF.exec(String(ref ?? ''));
  if (!m) return `"${ref}" is not a ref (<command>, <plugin>/<command>, action:<id>, value:<key>, view:<id>, dialog:<id>, settings:<tab>, control:<address>)`;
  const [, kind, rest, folder, cmd, own] = m;
  if (own) return ctx.plugin?.commands.has(own) ? '' : `no command "${own}"${ctx.plugin ? ` in ${ctx.plugin.folder}` : ''} (plugin-commands@1; outside a plugin write <folder>/<command>)`;
  if (folder) { const p = ctx.byFolder.get(folder); return p?.commands.has(cmd) ? '' : `no command "${cmd}" in plugin ${folder}`; }
  if (kind === 'action') { const id = rest.split(':')[0]; return ctx.actions.has(id) ? '' : `no console action "${id}" is registered anywhere`; }
  if (kind === 'value') return /^[A-Za-z][A-Za-z0-9._:@/-]{0,159}$/.test(rest) ? '' : `"${rest}" is not a setting key`;
  if (kind === 'view') return ctx.views.has(rest) || rest === 'settings' ? '' : `no view "${rest}"`;
  if (kind === 'dialog') return ctx.dialogs.has(rest) ? '' : `no dialog "${rest}"`;
  if (kind === 'control') {
    if (!/^[a-z][a-z-]*:[^\s/]+(\/[a-z][a-z-]*:[^\s/]+)*$/.test(rest)) return `"${rest}" is not a console-control@1 address`;
    const src = ctx.sources?.() ?? '';
    return src.includes(rest) ? '' : `no source here registers the control target "${rest}" (controlRegistry(rt).register({ address, can: ['state'], state }))`;
  }
  return '';
}

/** One UI area against its map → { views, gaps, errors }. `prefix` makes map file names root-relative. */
function judge({ ids, maps, controls, prefix, ctx, errors }) {
  const claimed = new Set();
  const views = [];
  const keyOf = (id, kind) => (kind === 'settings' ? `settings:${id}` : id);
  for (const [id, kind] of ids) {
    const m = maps[keyOf(id, kind)];
    const v = { id, kind, open: openLink(openTargetOf(kind, id)), mapped: !!m, files: [], state: [], actions: 0, uiOnly: 0, gaps: [] };
    if (m) {
      v.files = (m.files ?? []).map((f) => `${prefix}${f}`);
      for (const f of v.files) if (!existsSync(join(ROOT, f))) errors.push(`${id}: files names ${f}, which doesn't exist`);
      v.state = Array.isArray(m.state) ? m.state : m.state ? [m.state] : [];
      for (const r of v.state) { const e = refError(r, ctx); if (e) errors.push(`${id} state: ${e}`); }
      const acts = m.actions && typeof m.actions === 'object' ? m.actions : {};
      const only = m.uiOnly && typeof m.uiOnly === 'object' ? m.uiOnly : {};
      for (const [label, refs] of Object.entries(acts)) for (const r of (Array.isArray(refs) ? refs : [refs])) { const e = refError(r, ctx); if (e) errors.push(`${id} "${label}": ${e}`); }
      for (const [label, why] of Object.entries(only)) if (String(why ?? '').trim().length < 8) errors.push(`${id} uiOnly "${label}": say why the API needs no op`);
      v.actions = Object.keys(acts).length; v.uiOnly = Object.keys(only).length;
      const own = controls.filter((c) => v.files.includes(c.file));
      for (const c of own) {
        if (c.label in acts || c.label in only) claimed.add(`${c.file}\u0000${c.label}`);
        else v.gaps.push({ what: 'action', file: c.file, label: c.label, line: c.line, fix: `map "${c.label}" in ui.views["${id}"].actions (or uiOnly with why)` });
      }
      for (const l of [...Object.keys(acts), ...Object.keys(only)]) if (!own.some((c) => c.label === l)) errors.push(`${id}: maps "${l}", but no control in its files has that label (renamed?)`);
    }
    if (!v.state.length) v.gaps.push({ what: 'state', label: id, fix: `name what reads ${id} in ui.views["${id}"].state (a read command, value:<key>)` });
    views.push(v);
  }
  for (const id of Object.keys(maps)) if (!ids.some(([x, k]) => keyOf(x, k) === id)) errors.push(`ui.views names "${id}", which isn't a view, dialog or settings:<tab> here`);
  const mappedFiles = new Set(views.filter((v) => v.mapped).flatMap((v) => v.files));
  const loose = controls.filter((c) => !claimed.has(`${c.file}\u0000${c.label}`) && !mappedFiles.has(c.file));
  const gaps = [...views.flatMap((v) => v.gaps.map((g) => ({ ...g, view: v.id }))), ...loose.map((c) => ({ what: 'action', file: c.file, label: c.label, line: c.line, view: '', fix: 'map the view this file draws (ui-api@1)' }))];
  return { views, gaps };
}

/** The whole picture: { areas: [{ id, kind: plugin|console|framework, views, controls, gaps, errors, full }] }. */
export function build() {
  const plugins = loadPlugins();
  const ctx = { byFolder: new Map(plugins.map((p) => [p.folder, p])), actions: allActions(), views: new Set(plugins.flatMap((p) => p.views)), dialogs: new Set(plugins.flatMap((p) => p.dialogs)) };
  const areas = [];
  for (const p of plugins) {
    if (!p.web.length) continue; // no UI
    const ui = p.man.ui && typeof p.man.ui === 'object' ? p.man.ui : null;
    const errors = [];
    if (ui && ui.$axf !== FRAME) errors.push(`plugin.json ui.$axf must be "${FRAME}"`);
    const controls = p.web.flatMap((rel) => scanControls(read(join(ROOT, rel)), rel));
    const ids = [...p.views.map((v) => [v, 'view']), ...p.dialogs.map((d) => [d, 'dialog']), ...p.settingsTabs.map((t) => [t, 'settings'])];
    let srcText = null; const sources = () => (srcText ??= p.web.map((rel) => read(join(ROOT, rel))).join('\n') + files(join(ROOT, PLUGINS, p.folder, 'web'), (n) => /\.(ts|mjs)$/.test(n) && !/\.d\./.test(n)).map(read).join('\n'));
    const { views, gaps } = judge({ ids, maps: ui?.views && typeof ui.views === 'object' ? ui.views : {}, controls, prefix: `${PLUGINS}/${p.folder}/`, ctx: { ...ctx, plugin: p, sources }, errors });
    areas.push({ id: p.folder, kind: 'plugin', name: p.name, views, settingsTabs: p.settingsTabs, controls: controls.length, gaps, errors, full: views.length > 0 && views.every((v) => v.mapped) && !gaps.length && !errors.length });
  }
  const shared = existsSync(join(ROOT, SHARED_MAP)) ? JSON.parse(read(join(ROOT, SHARED_MAP))) : { areas: {} };
  for (const a of ['console', 'framework']) {
    const controls = AREAS.filter((x) => x.area === a)
      .flatMap((x) => files(join(ROOT, x.dir), (n, f) => srcTest(n) && !x.skip.test(relative(join(ROOT, x.dir), f))))
      .flatMap((f) => scanControls(read(f), relative(ROOT, f)));
    const maps = shared.areas?.[a]?.views ?? {};
    const errors = [];
    const { views, gaps } = judge({ ids: Object.keys(maps).map((id) => [id, 'view']), maps, controls, prefix: '', ctx: { ...ctx, views: new Set([...ctx.views, ...Object.keys(maps)]) }, errors });
    areas.push({ id: a, kind: a, name: a === 'console' ? 'Dev Console (own screens)' : 'Framework (React layer, libs)', views, settingsTabs: [], controls: controls.length, gaps, errors, full: !gaps.length && !errors.length });
  }
  return { $axf: FRAME, areas };
}

export function loadBaseline() {
  const f = join(ROOT, BASELINE);
  return existsSync(f) ? JSON.parse(read(f)) : { $axf: 'ui-parity-baseline@1', areas: {} };
}

/** CI verdict: { ok, problems: [...] }. */
export function check(model = build(), base = loadBaseline()) {
  const problems = [];
  for (const a of model.areas) {
    for (const e of a.errors) problems.push(`${a.id}: ${e}`);
    const was = base.areas?.[a.id];
    if (was === undefined && a.gaps.length) problems.push(`${a.id}: new UI with ${a.gaps.length} gap(s); map it (ui-api@1): node framework/cli/ui-parity.mjs gaps ${a.id}`);
    else if (was !== undefined && a.gaps.length > was) problems.push(`${a.id}: ${a.gaps.length} gap(s), the baseline allows ${was}: node framework/cli/ui-parity.mjs gaps ${a.id}`);
    for (const v of a.views) if (v.mapped && v.gaps.length) problems.push(`${a.id}: ${v.kind} ${v.id} is mapped (ui-api@1) but not full: ${v.gaps.length} gap(s): ${v.gaps.slice(0, 3).map((g) => g.label).join(', ')}`);
  }
  return { ok: !problems.length, problems };
}

export function baselineOf(model = build()) {
  return { $axf: 'ui-parity-baseline@1', note: 'Gaps per UI area (framework/cli/ui-parity.mjs). Only ever lowered: write-baseline after a real reduction.', areas: Object.fromEntries(model.areas.filter((a) => a.gaps.length).map((a) => [a.id, a.gaps.length])) };
}

/** Every deep link: [{ area, kind, id, address, url }] for each plugin view, dialog and settings tab. */
export function links(model = build(), base = '') {
  const out = [];
  for (const a of model.areas) {
    if (a.kind !== 'plugin') continue;
    for (const v of a.views) out.push({ area: a.id, kind: v.kind, id: v.id, target: openTargetOf(v.kind, v.id), url: openLink(openTargetOf(v.kind, v.id), base) });
  }
  return out;
}

async function main(argv) {
  const json = argv.includes('--json');
  const baseArg = argv.find((a) => a.startsWith('--base='))?.slice(7) ?? '';
  const [cmd = 'summary', arg] = argv.filter((a) => !a.startsWith('--'));
  const model = build();
  const base = loadBaseline();
  const out = (o, text) => console.log(json ? JSON.stringify(o, null, 1) : text);
  if (cmd === 'check') {
    const r = check(model, base);
    const lowered = model.areas.filter((a) => base.areas?.[a.id] !== undefined && a.gaps.length < base.areas[a.id]);
    out(r, r.ok
      ? `ui-parity: ok, ${model.areas.filter((a) => a.full).length} UI area(s) at full parity, ${model.areas.reduce((n, a) => n + a.gaps.length, 0)} gap(s) held by the baseline${lowered.length ? ` (${lowered.map((a) => a.id).join(', ')} went down: write-baseline to lock it)` : ''}`
      : `ui-parity: ${r.problems.length} problem(s)\n${r.problems.map((p) => `  ✗ ${p}`).join('\n')}`);
    return r.ok ? 0 : 1;
  }
  if (cmd === 'write-baseline') {
    const next = baselineOf(model);
    const rose = Object.entries(next.areas).filter(([id, n]) => base.areas?.[id] !== undefined && base.areas[id] < n);
    if (rose.length && !argv.includes('--force')) { console.error(`ui-parity: gaps went UP in ${rose.map(([id]) => id).join(', ')}; fix them (the baseline only comes down).`); return 1; }
    writeFileSync(join(ROOT, BASELINE), `${JSON.stringify(next, null, 1)}\n`);
    console.log(`ui-parity: wrote ${BASELINE} (${Object.keys(next.areas).length} areas with gaps)`);
    return 0;
  }
  if (cmd === 'audit') {
    const rows = model.areas.filter((a) => !a.full && a.gaps.length).sort((x, y) => y.gaps.length - x.gaps.length);
    const lines = ['| UI area | Views / dialogs | Controls | Gaps (actions · state) | Mapped |', '|---|---|---|---|---|'];
    for (const a of rows) {
      const act = a.gaps.filter((g) => g.what === 'action').length; const st = a.gaps.filter((g) => g.what === 'state').length;
      lines.push(`| ${a.kind === 'plugin' ? `\`${a.id}\` ${a.name}` : `**${a.name}**`} | ${a.views.map((v) => v.id).join(', ') || '—'} | ${a.controls} | ${a.gaps.length} (${act} · ${st}) | ${a.views.filter((v) => v.mapped).length}/${a.views.length} |`);
    }
    const full = model.areas.filter((a) => a.full).map((a) => `\`${a.id}\``);
    out({ rows: rows.map((a) => ({ id: a.id, gaps: a.gaps.length })), full }, `${rows.length} UI areas lack full API parity (${rows.reduce((n, a) => n + a.gaps.length, 0)} gaps); at full parity: ${full.join(', ') || 'none'}.\n\n${lines.join('\n')}`);
    return 0;
  }
  if (cmd === 'links') {
    const l = links(model, baseArg);
    out(l, l.map((x) => `${x.kind.padEnd(8)} ${x.id.padEnd(40)} ${x.url}`).join('\n') + `\n${l.length} deep links`);
    return 0;
  }
  if (cmd === 'gaps') {
    const areas = model.areas.filter((a) => !arg || a.id === arg);
    out(areas.map((a) => ({ id: a.id, gaps: a.gaps })), areas.filter((a) => a.gaps.length).map((a) => `${a.id} (${a.gaps.length})\n${a.gaps.map((g) => `  ${g.what.padEnd(6)} ${g.view ? `[${g.view}] ` : ''}${g.label}${g.file ? `  ${g.file}:${g.line}` : ''}`).join('\n')}`).join('\n') || 'no gaps');
    return 0;
  }
  if (cmd === 'show') {
    const a = model.areas.find((x) => x.id === arg);
    if (!a) { console.error(`ui-parity: no UI area "${arg}"`); return 2; }
    out(a, [`${a.name} (${a.id}): ${a.full ? 'FULL parity' : `${a.gaps.length} gap(s)`}, ${a.controls} controls`, ...a.views.map((v) => `  ${v.kind} ${v.id}: open ${v.open} · state ${v.state.join(', ') || '—'} · ${v.actions} actions mapped, ${v.uiOnly} ui-only · ${v.gaps.length} gap(s)${v.mapped ? '' : ' (not mapped)'}`), ...a.errors.map((e) => `  ✗ ${e}`)].join('\n'));
    return 0;
  }
  const rows = model.areas.map((a) => ({ id: a.id, kind: a.kind, views: a.views.length, mapped: a.views.filter((v) => v.mapped).length, controls: a.controls, gaps: a.gaps.length, baseline: base.areas?.[a.id] ?? null, full: a.full, errors: a.errors.length }));
  out({ $axf: FRAME, areas: rows }, [...rows.map((r) => `${r.id.padEnd(28)} ${String(r.views).padStart(2)} views (${r.mapped} mapped) · ${String(r.controls).padStart(4)} controls · ${String(r.gaps).padStart(4)} gaps${r.baseline != null ? ` (baseline ${r.baseline})` : ''}${r.full ? ' · FULL' : ''}${r.errors ? ` · ${r.errors} error(s)` : ''}`), `${rows.filter((r) => r.full).length}/${rows.length} UI areas at full parity, ${rows.reduce((n, r) => n + r.gaps, 0)} gaps`].join('\n'));
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(`ui-parity: ${e.stack ?? e.message}`); process.exit(1); });
}
