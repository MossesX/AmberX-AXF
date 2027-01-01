#!/usr/bin/env node
/**
 * settings-check@1: the CI check of the rule "every app and plugin has a full settings page, built by the framework
 * from its settings list" (Brett, Dec 24 2026).
 *
 * It reads every app and plugin of the new console (amberx-app@1 `apps/<app>/app.manifest.json`, amberx-plugin@1
 * `apps/<app>/plugins/<folder>/plugin.json` and `apps/<app>/src/plugins/<folder>/plugin.json`) and fails one that:
 *
 *   no-list     lists no settings and does not say why it has none (`noSettings`), or does both
 *   entry       has a setting without a plain name or a default of its kind (a level is not asked for: there are
 *               none any more, and one an old manifest still names is ignored)
 *   own-page    draws a settings page of its own: a command of its own named settings, preferences or options, or
 *               code that draws a settings screen instead of listing settings
 *   desktop-look  puts the shared look back on a page on the desktop (Brett, Dec 26 2026: no app or plugin shows an
 *               Appearance section there; the look is set once, in the box at the top of the desktop's Settings):
 *               a manifest that lists a setting in a section called Appearance, or one that is the skin or light
 *               or dark itself; or a host of the desktop (`apps/<app>/server/`) that makes the app settings without
 *               saying they are the desktop's (`createAppSettings({ … desktop: true … })`). A setting of an app's
 *               own that only happens to be about looks (a row height, a chart's colours) is not one.
 *
 * The rules of the list are settings-list@1 (`settings-list.ts`, `framework/schemas/settings-list.json`), never a
 * copy. A finding names the rule, what broke it, where, and how to fix it. A check that crashes counts as failed.
 *
 *   npx -y tsx framework/core/settings-check.mjs            check this checkout (exit 1 = a manifest broke the rule)
 *   npx -y tsx framework/core/settings-check.mjs --json     the same, as JSON
 *   npx -y tsx framework/core/settings-check.mjs --list     every app and plugin with what it lists
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NO_SETTINGS_KEY, OWN_PAGE_SIGNS, SETTINGS_LIST_KEY, settingsListOf, settingsListProblems } from './settings-list.ts';

export const FRAME = 'settings-check@1';
export const RULE = 'settings-page-from-the-list';
export const RULE_TITLE = 'Every app and plugin has a full settings page, built by the framework from its settings list';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const APP_FRAME = 'amberx-app@1';
const PLUGIN_FRAME = 'amberx-plugin@1';
const CODE = /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/;
const TEST = /(^|\/)(test\.[^/]+|[^/]+[._-](test|bench|drill)\.[^/]+)$|\.d\.(ts|mts|cts)$/;

const FIX = Object.freeze({
  'no-list': `List its settings in "${SETTINGS_LIST_KEY}" (key, label, type, default), or say in "${NO_SETTINGS_KEY}", in one plain sentence, why it has none. The framework makes the page.`,
  entry: 'Give the setting a plain name (label) and a default of its kind.',
  'own-page': `Take the settings screen out and list the settings in "${SETTINGS_LIST_KEY}": the framework makes the page, with search and reset.`,
  'desktop-look': 'Take it out: on the desktop the skin and light or dark are set once, in the Appearance box at the top of Settings, and no app or plugin has them. A host of the desktop makes its app settings with `desktop: true`. A setting of the app\'s own that is only about looks (a row height, a chart\'s colours) goes in a section of its own name.',
});

/** What makes a listed setting the shared look itself: its section, its key, or its plain name. */
const LOOK_SECTION = /^appearance$/i;
const LOOK_KEY = /^(appearance\.|skin$|theme$|colou?rScheme$|darkMode$|lightOrDark$)/;
const LOOK_LABEL = /^(skin|theme|light or dark|dark mode|light mode|colou?r scheme)$/i;
/** A host of the desktop makes app settings: every call says they are the desktop's. */
const MAKES_SETTINGS = /createAppSettings\(\{/g;
const DESKTOP_SETTINGS = /createAppSettings\(\{[^;]*?\bdesktop: true\b/;

/**
 * What a host's code breaks: app settings made for the desktop without `desktop: true`. `code` is the text of the
 * host's files by path. Pure.
 */
export function hostFindings(where, code = {}) {
  const out = [];
  for (const [file, text] of Object.entries(code)) {
    if (!CODE.test(file) || TEST.test(file)) continue;
    const src = bare(String(text));
    for (const m of src.matchAll(MAKES_SETTINGS)) {
      // the call's own arguments: up to the statement's end
      const call = src.slice(m.index, src.indexOf(';', m.index) + 1 || undefined);
      if (DESKTOP_SETTINGS.test(call)) continue;
      const line = src.slice(0, m.index).split('\n').length;
      out.push({ rule: RULE, kind: 'desktop-look', where: `${where}${file}:${line}`, what: 'it makes app settings that are not the desktop\'s: every app and plugin page would show Appearance on the desktop', fix: FIX['desktop-look'] });
    }
  }
  return out;
}

/* ================================================================== what is checked */

/** Comments and strings taken out, so a word in a comment is not a finding. */
const bare = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

/**
 * What one manifest breaks. `code` is the text of its code files by path (a plugin's folder).
 * Pure: the same manifest and code always give the same findings.
 */
export function manifestFindings(where, manifest, code = {}) {
  const out = [];
  const add = (kind, what, at = where) => out.push({ rule: RULE, kind, where: at, what, fix: FIX[kind] });
  for (const p of settingsListProblems(manifest, { strict: true })) add(/^setting "/.test(p) && !/the framework's own/.test(p) ? 'entry' : 'no-list', p);
  for (const st of Array.isArray(manifest?.[SETTINGS_LIST_KEY]) ? manifest[SETTINGS_LIST_KEY] : []) {
    if (!st || typeof st !== 'object') continue;
    const key = typeof st.key === 'string' ? st.key : '';
    const label = typeof st.label === 'string' ? st.label.trim() : '';
    const section = typeof st.section === 'string' ? st.section.trim() : '';
    if (LOOK_SECTION.test(section)) add('desktop-look', `setting "${key}" is in a section called Appearance: no page on the desktop has one`);
    else if (LOOK_KEY.test(key) || LOOK_LABEL.test(label)) add('desktop-look', `setting "${key}" (${label || 'no name'}) is the shared look itself: the skin and light or dark are the desktop's`);
  }
  const own = new Set(OWN_PAGE_SIGNS.commands);
  for (const c of Array.isArray(manifest?.commands) ? manifest.commands : []) {
    const id = typeof c?.id === 'string' ? c.id : '';
    if (own.has(id) || own.has(id.split('.')[0]) || own.has(id.split('.').pop())) add('own-page', `command "${id}" is a settings screen of its own`);
  }
  const signs = OWN_PAGE_SIGNS.code.map((s) => new RegExp(s));
  for (const [file, text] of Object.entries(code)) {
    if (!CODE.test(file) || TEST.test(file)) continue;
    const lines = bare(String(text)).split('\n');
    for (const re of signs) {
      const n = lines.findIndex((l) => re.test(l));
      if (n >= 0) add('own-page', `it draws a settings page of its own (${lines[n].trim().slice(0, 80)})`, `${where.replace(/[^/]+$/, '')}${file}:${n + 1}`);
    }
  }
  return out;
}

const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
function codeOf(dir, rel = '', out = {}) {
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue;
    const at = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) codeOf(dir, at, out);
    else if (CODE.test(e.name) && !TEST.test(e.name)) out[at] = readFileSync(join(dir, at), 'utf8');
  }
  return out;
}

/** The hosts of the desktop in a checkout (an app's `server/` folder beside its amberx-app@1 manifest): `{ where, code }`. */
export function repoHosts(root = ROOT) {
  const out = [];
  const apps = join(root, 'apps');
  if (!existsSync(apps)) return out;
  for (const app of readdirSync(apps).sort()) {
    const dir = join(apps, app, 'server');
    const m = existsSync(join(apps, app, 'app.manifest.json')) ? readJson(join(apps, app, 'app.manifest.json')) : null;
    if (m?.$axf !== APP_FRAME || !existsSync(dir)) continue;
    out.push({ where: `apps/${app}/server/`, code: codeOf(dir) });
  }
  return out;
}

/** Every app and plugin of the new console in a checkout: `{ where, kind, id, manifest, code }`. */
export function repoOwners(root = ROOT) {
  const out = [];
  const apps = join(root, 'apps');
  if (!existsSync(apps)) return out;
  for (const app of readdirSync(apps).sort()) {
    const file = join(apps, app, 'app.manifest.json');
    if (existsSync(file)) {
      const m = readJson(file);
      // a manifest that is not JSON is a finding, never skipped
      if (m === null || m?.$axf === APP_FRAME) out.push({ where: `apps/${app}/app.manifest.json`, kind: 'app', id: m?.id ?? app, manifest: m, code: {} });
    }
    for (const sub of ['plugins', join('src', 'plugins')]) {
      const dir = join(apps, app, sub);
      if (!existsSync(dir)) continue;
      for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const pf = join(dir, e.name, 'plugin.json');
        if (!e.isDirectory() || !existsSync(pf)) continue;
        const m = readJson(pf);
        if (m !== null && m?.$axf !== PLUGIN_FRAME) continue; // a plugin of another contract (the old console's) is not this rule's
        out.push({ where: `apps/${app}/${sub.replace(/\\/g, '/')}/${e.name}/plugin.json`, kind: 'plugin', id: m?.id ?? e.name, manifest: m, code: codeOf(join(dir, e.name)) });
      }
    }
  }
  return out;
}

/** The whole check over a list of owners. */
export function check(owners, hosts = []) {
  const findings = [];
  for (const h of hosts) findings.push(...hostFindings(h.where, h.code));
  for (const o of owners) {
    if (o.manifest === null || typeof o.manifest !== 'object') { findings.push({ rule: RULE, kind: 'no-list', where: o.where, what: 'the manifest is not JSON, so its settings cannot be read', fix: 'Make the manifest valid JSON.' }); continue; }
    findings.push(...manifestFindings(o.where, o.manifest, o.code));
  }
  return { $axf: FRAME, rule: RULE, ok: !findings.length, checked: owners.length, findings };
}

/** A result in plain words: the rule, what broke it, where, and how to fix it. */
export function resultWords(r) {
  if (r.ok) return `settings-check: ${r.checked} app(s) and plugin(s) of the new console list their settings, or say why they have none; none puts Appearance on a page on the desktop.`;
  const lines = [`Rule broken: ${RULE_TITLE}.`];
  for (const f of r.findings) lines.push(`  ${f.where}: ${f.what}\n    Fix: ${f.fix}`);
  lines.push(`${r.findings.length} finding(s) in ${r.checked} app(s) and plugin(s).`);
  return lines.join('\n');
}

/* ================================================================== CLI */

function main(argv) {
  const rootAt = argv.indexOf('--root');
  const root = rootAt >= 0 && argv[rootAt + 1] ? argv[rootAt + 1] : ROOT;
  const owners = repoOwners(root);
  if (argv.includes('--list')) {
    for (const o of owners) {
      const l = settingsListOf(o.manifest);
      console.log(`${o.kind.padEnd(6)} ${String(o.id).padEnd(20)} ${l.settings.length ? `${l.settings.length} setting(s): ${l.settings.map((s) => `${s.key} (${s.type})`).join(', ')}` : l.none ? `none: ${l.none}` : 'lists none and does not say why'}`);
    }
    return 0;
  }
  const r = check(owners, repoHosts(root));
  console.log(argv.includes('--json') ? JSON.stringify(r, null, 2) : resultWords(r));
  return r.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let code = 1;
  // a check that crashes counts as failed, never as passed
  try { code = main(process.argv.slice(2)); } catch (e) { console.error(`settings-check crashed, which counts as failed: ${e?.stack ?? e}`); code = 1; }
  process.exit(code);
}
