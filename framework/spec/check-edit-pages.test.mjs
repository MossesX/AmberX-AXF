#!/usr/bin/env node
/**
 * check-edit-pages.test: the edit-pages check (framework/spec/check-edit-pages.mjs), on made-up apps and plugins in a
 * temp folder, never real ones.
 *
 *   node framework/spec/check-edit-pages.test.mjs
 *
 * - the template passes: a new plugin and a new app made by the create commands pass without being on the list
 * - a made-up new plugin with a tab without an id fails, with a plain message naming it, the piece and what to do
 * - a made-up plugin whose fixed piece has no place on its page fails; one on the list is skipped
 * - today's plugins pass: the check passes on the real repo, every app and plugin there is on the list
 * - adding a name to the list fails; taking one off, or a name no longer in the repo, does not
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, createPlugin } from '../cli/build-engine.mjs';
import { DEFAULT_ROOT, NOT_WIRED_YET, NOT_WIRED_YET_FROZEN, checkEditPages, findUnits, listProblems } from './check-edit-pages.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let failed = 0;
const ok = (cond, msg, more = '') => { if (cond) console.log(`  ✓ ${msg}`); else { failed++; console.error(`  ✗ ${msg}${more ? `\n      ${more}` : ''}`); } };
const words = (r) => JSON.stringify([...r.list, ...r.failures.flatMap((f) => [f.name, ...f.problems.map((p) => `${p.problem} | ${p.todo}`)])]);

/** The names on the list the day the check came in: the frozen record may lose a name, never gain one. */
const JAN_1_2027 = [
  'app:devconsole', 'plugin:build-studio', 'plugin:every-app', 'plugin:phone-connect', // axf-not-plugin:build-studio axf-not-plugin:phone-connect (the new console's own plugin folders)
  'plugin:pipeline', 'plugin:rules', 'plugin:sandbox', 'plugin:skins', 'plugin:users', 'plugin:xgallery', // axf-not-plugin:xgallery (the new console's own plugin folder)
];

/** A made-up plugin: its plugin.json and an index.ts whose screen answers `page` (TypeScript for the blocks). */
function madeUpPlugin(root, id, blocks, extra = {}) {
  const dir = join(root, 'plugins', id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({
    $axf: 'amberx-plugin@1', id, label: `Made up ${id}`, version: '0.1.0',
    commands: [{ id: 'screen', label: 'Its page', phrases: [`made up ${id}`] }], noSettings: 'A made-up plugin for the test.', ...extra,
  }, null, 2));
  writeFileSync(join(dir, 'index.ts'), `export const commands = {
  screen: async (args: any, ctx: any) => {
    const page = ctx.engines.get('page');
    return { $axf: page.PAGE_CONTRACT, kind: page.PAGE_KIND, screen: '${id}', title: 'Made up', address: 'view:${id}', narrow: page.pageNarrow(Number(args.width)), blocks: ${blocks} };
  },
};
`);
  return dir;
}

const tmp = mkdtempSync(join(tmpdir(), 'axf-edit-pages-test-'));
try {
  // ---- the template passes
  {
    const root = join(tmp, 'made');
    createPlugin({ dir: join(root, 'plugins', 'new-plugin'), name: 'New Plugin', log: () => {} });
    createApp({ dir: join(root, 'apps', 'new-app'), name: 'New App', log: () => {} });
    const units = findUnits(root).map((u) => u.name);
    ok(units.includes('plugin:new-plugin') && units.includes('app:new-app'), `the check finds a made plugin and a made app by their manifests (${units.join(', ')})`);
    const r = checkEditPages({ root, notWired: [], frozen: [] });
    ok(r.ok && r.skipped.length === 0, 'a new plugin and a new app made by the create commands pass without being on the list', words(r));
    ok(r.wired.find((w) => w.name === 'plugin:new-plugin')?.pages === 3 && r.wired.find((w) => w.name === 'app:new-app')?.pages === 2, `their pages were drawn in the states their own tests make (${r.wired.map((w) => `${w.name} ${w.pages}`).join(', ')})`);
  }

  // ---- a made-up new plugin with a tab without an id fails, in plain words
  {
    const root = join(tmp, 'tabby');
    madeUpPlugin(root, 'tabby', "[{ kind: 'nav', id: 'views', label: 'Views', items: [{ id: 'all', label: 'All', command: 'tabby.all' }, { label: 'Mine', command: 'tabby.mine' }] }]");
    const r = checkEditPages({ root, notWired: [], frozen: [] });
    const f = r.failures.find((x) => x.name === 'plugin:tabby');
    ok(!r.ok && !!f, 'a made-up new plugin with a tab without an id fails the check');
    const p = f?.problems.find((x) => /a tab needs an id/.test(x.problem));
    ok(!!p && /tab\[1\]/.test(p.problem) && p.todo === 'give this tab an id', 'the message names the plugin, the piece (the second tab of the nav) and what to do ("give this tab an id")', words(r));
    ok(!!p && p.states.length === 3, 'it says in which states it was seen (defaults on a phone and a computer, settings empty)');
    const cli = spawnSync(process.execPath, [join(HERE, 'check-edit-pages.mjs'), '--root', root], { encoding: 'utf8', timeout: 240_000 });
    ok(cli.status === 1 && /plugin:tabby .* is not wired for edit mode/.test(cli.stderr) && /what to do: give this tab an id/.test(cli.stderr), 'run from the command line it exits 1 and prints the plain message', `${cli.stdout}${cli.stderr}`.slice(0, 600));
    const listed = checkEditPages({ root, notWired: ['plugin:tabby'], frozen: ['plugin:tabby'] });
    ok(listed.ok && listed.skipped.includes('plugin:tabby'), 'the same plugin on the not-wired-yet list is skipped and does not fail', words(listed));
  }

  // ---- a fixed piece the manifest names and the page does not have
  {
    const root = join(tmp, 'fixedy');
    madeUpPlugin(root, 'fixedy', "[{ kind: 'head', id: 'head', title: 'Made up' }]", { edit: { fixed: [{ piece: 'gone', reason: 'It has to stay.' }] } });
    const r = checkEditPages({ root, notWired: [], frozen: [] });
    const p = r.failures[0]?.problems.find((x) => /fixed piece "gone" is not on the page/.test(x.problem));
    ok(!r.ok && !!p && /edit\.fixed/.test(p.todo), 'the fixed list is read from the manifest the way the contract gives it: a fixed piece not on the page fails', words(r));
  }

  // ---- today's plugins pass
  {
    const units = findUnits(DEFAULT_ROOT).map((u) => u.name);
    const r = checkEditPages();
    // one that is not on the list is a new app or plugin: it is checked like any other (the next line holds it)
    ok(units.length >= 2 && units.every((n) => NOT_WIRED_YET.includes(n) || !r.failures.some((f) => f.name === n)), `every app and plugin of the new console there is today is on the not-wired-yet list or wired (${units.length})`);
    ok(r.ok && r.failures.length === 0 && r.list.length === 0, 'the check passes on the real repo', words(r));
    ok(NOT_WIRED_YET.every((n) => NOT_WIRED_YET_FROZEN.includes(n)), 'the list holds only names from its frozen record');
    ok(NOT_WIRED_YET_FROZEN.every((n) => JAN_1_2027.includes(n)), 'the frozen record holds only the names there were on Jan 1 2027: it can lose a name, never gain one');
  }

  // ---- the list may only get shorter
  {
    const more = checkEditPages({ notWired: [...NOT_WIRED_YET, 'plugin:brand-new'] });
    ok(!more.ok && more.list.some((p) => /"plugin:brand-new" is on the not-wired-yet list, and it may only get shorter/.test(p)), 'adding a name to the list fails, in plain words', words(more));
    const twice = listProblems([...NOT_WIRED_YET, NOT_WIRED_YET[0]]);
    ok(twice.problems.some((p) => /twice/.test(p)), 'a name on the list twice fails');
    const shorter = checkEditPages({ notWired: NOT_WIRED_YET.slice(1) });
    ok(shorter.list.length === 0, 'taking a name off the list is fine (the one taken off is then checked like any other)');
    const gone = listProblems([...NOT_WIRED_YET, 'plugin:gone-now'], [...NOT_WIRED_YET_FROZEN, 'plugin:gone-now'], findUnits(DEFAULT_ROOT));
    ok(gone.problems.length === 0 && gone.notes.some((n) => /"plugin:gone-now" .* can be taken off/.test(n)), 'a name no longer in the repo does not fail; the check says it can be taken off');
    // the real file, with a name added to its list: fails from the command line
    const copy = join(HERE, `.check-edit-pages-copy-${process.pid}.mjs`);
    try {
      const text = readFileSync(join(HERE, 'check-edit-pages.mjs'), 'utf8');
      const edited = text.replace("export const NOT_WIRED_YET = Object.freeze([\n", "export const NOT_WIRED_YET = Object.freeze([\n  'plugin:brand-new',\n");
      writeFileSync(copy, edited);
      const cli = spawnSync(process.execPath, [copy], { encoding: 'utf8', timeout: 240_000 });
      ok(edited !== text && cli.status === 1 && /"plugin:brand-new" is on the not-wired-yet list/.test(cli.stderr), 'the check itself, with a new name on its list, exits 1', `${cli.stdout}${cli.stderr}`.slice(0, 600));
    } finally { rmSync(copy, { force: true }); }
  }
} catch (e) {
  failed++;
  console.error(`  ✗ ${e.stack ?? e.message}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(failed ? `check-edit-pages test: ${failed} failure(s)` : 'check-edit-pages test: made plugins and apps pass, a tab without an id fails in plain words, today\'s pass on the list, and the list only gets shorter');
process.exit(failed ? 1 : 0);
