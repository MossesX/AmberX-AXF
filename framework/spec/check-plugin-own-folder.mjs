#!/usr/bin/env node
/**
 * Framework rule "Plugins live in their own folder" (framework/schemas/framework-rules.json →
 * plugins-live-in-their-own-folder; Brett, Dec 15 2026, after Media Drop edited shared console files by hand).
 *
 * The shared files come from the rule itself (`sharedFiles`). A line in one of them that names a console plugin's
 * folder (`plugins/<folder>`) must carry the marker `axf-plugin:<folder>`: such a line is written by the plugin's
 * install.mjs and stripped by its uninstall.mjs (plugin-lifecycle@1). An unmarked line is a hand edit for a plugin.
 *
 *   node framework/spec/check-plugin-own-folder.mjs [--json]      fails on any unmarked plugin line in a shared file
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findRule, loadRules } from '../core/framework-rules.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const PLUGINS = join(ROOT, 'apps/console-web/plugins');
const RULE_ID = 'plugins-live-in-their-own-folder';

/** Console plugin folders: a folder holding plugin.json (templates such as `_template` are not plugins). */
export function pluginFolders(dir = PLUGINS) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('_') && !d.name.startsWith('.') && existsSync(join(dir, d.name, 'plugin.json')))
    .map((d) => d.name);
}

/** Unmarked plugin lines in one file's text: [{ line, folder, text }]. */
export function findingsIn(src, folders) {
  const out = [];
  src.split('\n').forEach((text, i) => {
    for (const f of folders) {
      const re = new RegExp(`plugins/${f.replace(/[-]/g, '\\-')}(?![\\w-])`);
      if (re.test(text) && !text.includes(`axf-plugin:${f}`)) out.push({ line: i + 1, folder: f, text: text.trim().slice(0, 160) });
    }
  });
  return out;
}

// Self-test: a marked line passes, an unmarked one and a longer folder name are told apart.
{
  const t = findingsIn('COPY plugins/demo-plug/x /x\nCOPY plugins/demo-plug/y /y  # axf-plugin:demo-plug\nplugins/demo-plug-two/z', ['demo-plug']);
  if (t.length !== 1 || t[0].line !== 1) { console.error('check-plugin-own-folder: self-test failed', t); process.exit(1); }
}

const rule = findRule(loadRules(), RULE_ID);
if (!rule || !Array.isArray(rule.sharedFiles) || !rule.sharedFiles.length) {
  console.error(`check-plugin-own-folder: rule ${RULE_ID} with sharedFiles is missing from framework/schemas/framework-rules.json`);
  process.exit(1);
}
const folders = pluginFolders();
const findings = [];
if (rule.on) {
  for (const rel of rule.sharedFiles) {
    const p = join(ROOT, rel);
    if (!existsSync(p)) { findings.push({ file: rel, line: 0, folder: '', text: 'shared file named by the rule does not exist' }); continue; }
    for (const f of findingsIn(readFileSync(p, 'utf8'), folders)) findings.push({ file: rel, ...f });
  }
}
if (process.argv.includes('--json')) console.log(JSON.stringify({ ok: !findings.length, findings }, null, 2));
else if (findings.length) {
  for (const f of findings) console.error(`${f.file}:${f.line}: ${f.folder ? `plugin ${f.folder} named without axf-plugin:${f.folder} (add it from the plugin's install.mjs, remove it in uninstall.mjs)` : f.text}\n    ${f.folder ? f.text : ''}`);
  console.error(`check-plugin-own-folder: ${findings.length} finding(s)`);
} else console.log(`check-plugin-own-folder: ok (${rule.sharedFiles.length} shared files, ${folders.length} plugins${rule.on ? '' : '; rule is off'})`);
if (findings.length) process.exitCode = 1;
