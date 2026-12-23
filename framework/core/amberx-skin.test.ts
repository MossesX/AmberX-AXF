/**
 * The AmberX shell ships one plain starter skin, and the default look is set on axHub (amberx-skin@1).
 *
 *   npx -y tsx framework/core/amberx-skin.test.ts
 *
 * Fails when:
 *   - the starter skin breaks the framework's skin rules, has no light or no dark mode, names an asset that
 *     `framework/assets` does not ship, or carries a colour, size or font of its own instead of asset ids
 *   - the shell wears anything but the starter skin while axHub names no skin, or one that is not shipped here
 *   - the default skin or mode is kept anywhere but the shell's part of the store on axHub, or a second shell on the
 *     same store does not read what the first one set
 *   - an app on the shell is told a different look than the shell
 *   - an action on the look is not a command with an address and spoken phrases, or cannot be run by voice
 *   - a missing store or skin breaks something instead of answering `not_available`
 *
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework and has
 * no Node types.
 */
import { ENGINE_HOST } from './amberx-engines';
import {
  AMBERX_SKIN_FRAME, SKIN_COMMANDS, SKIN_DEFAULT_MODE, SKIN_DOC, STARTER_SKIN, STARTER_SKIN_ID,
  findSkin, normalizeSkinDefault, skinAssetProblems, skinDefaultProblems, skinList, skinState, type SkinAsset, type SkinState,
} from './amberx-skin';
import { SHELL_EVENTS, SHELL_ID, SHELL_STORE_OWNER, createAmberxShell, type ShellContext, type ShellStore } from './amberx-shell';

/* eslint-disable @typescript-eslint/no-explicit-any */
const node = (name: string): Promise<any> => import(/* @vite-ignore */ `node:${name}`);

// one async function: a .ts file with no module package around it may not await at the top
async function main() {
const fs = await node('fs');
const path = await node('path');
const url = await node('url');
const here = path.dirname(url.fileURLToPath(import.meta.url));
const assetsDir = path.join(here, '..', 'assets');

let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const asset = (type: string, id: string): any => {
  try { return JSON.parse(fs.readFileSync(path.join(assetsDir, type, `${id}.json`), 'utf8')); } catch { return null; }
};

/* ------------------------------------------------------------------ the starter skin: plain, from the framework's assets */

const data = STARTER_SKIN.data as Record<string, any>;
check('the starter skin is an asset@1 skin', STARTER_SKIN.$axf === 'asset@1' && STARTER_SKIN.type === 'skin' && STARTER_SKIN.id === STARTER_SKIN_ID);
check('it keeps the framework\'s skin rules', same(skinAssetProblems(ENGINE_HOST, STARTER_SKIN), []), skinAssetProblems(ENGINE_HOST, STARTER_SKIN).join('; '));
check('it cannot be changed in place', Object.isFrozen(STARTER_SKIN) && Object.isFrozen(STARTER_SKIN.data) && Object.isFrozen(data.assets) && Object.isFrozen(data.colorThemes));

// every id is an asset the framework ships, of the right type
const named: Array<[string, string]> = [
  ['layout', data.layoutTheme], ['color-theme', data.colorThemes.light], ['color-theme', data.colorThemes.dark], ['color-theme', data.colorTheme],
  ['style-theme', data.styleTheme], ['behavior-theme', data.behaviorTheme], ...Object.entries(data.assets as Record<string, string>),
];
for (const [type, id] of named) {
  const a = asset(type, id);
  check(`${type} "${id}" is an asset the framework ships`, a && a.$axf === 'asset@1' && a.type === type && a.id === id);
}

// a light and a dark mode, each a colour theme of that scheme (the framework's own check for every skin)
const themes = [...new Set([data.colorThemes.light, data.colorThemes.dark])].map((id) => asset('color-theme', id)).filter(Boolean);
const { skinModeProblems } = ENGINE_HOST.get('skin-modes');
check('it has a light and a dark mode', same(skinModeProblems([STARTER_SKIN], themes), []), skinModeProblems([STARTER_SKIN], themes).join('; '));
check('light is a light theme and dark a dark one', asset('color-theme', data.colorThemes.light)?.data.scheme === 'light' && asset('color-theme', data.colorThemes.dark)?.data.scheme === 'dark');
check('its own colours are its light mode', data.colorTheme === data.colorThemes.light);

// plain: the Fresh look the framework starts every app on, and no value of its own
check('it is the framework\'s Fresh look', data.styleTheme === 'fresh' && data.colorThemes.light === 'fresh-light' && data.colorThemes.dark === 'fresh-dark' && data.behaviorTheme === 'standard' && data.assets['theme-switch'] === 'fresh-day-night');
check('it is compact', ['typography', 'density', 'sizing'].every((t) => data.assets[t] === 'compact') && data.extras.spacing === 'compact');
const text = JSON.stringify(STARTER_SKIN.data);
check('it carries no colour, size or font of its own', !/#[0-9a-f]{3,8}\b|\b\d+(\.\d+)?(px|rem|em|pt|%)\b|rgb|hsl|var\(|font/i.test(text), text);
check('it holds only asset ids and words', (function flat(v: unknown): boolean { return typeof v === 'string' || typeof v === 'boolean' || (!!v && typeof v === 'object' && Object.values(v).every(flat)); })(STARTER_SKIN.data));

/* ------------------------------------------------------------------ the look in force (pure) */

const none = skinState(ENGINE_HOST, null);
check('nothing saved: the starter skin, following the device', none.skin === STARTER_SKIN_ID && none.starter && none.from === 'starter' && none.mode === SKIN_DEFAULT_MODE && none.missing === undefined);
check('a device that does not say is light', none.scheme === 'light' && none.colorTheme === data.colorThemes.light);
check('a dark device gets the dark mode', skinState(ENGINE_HOST, null, [STARTER_SKIN], true).colorTheme === data.colorThemes.dark && skinState(ENGINE_HOST, null, [STARTER_SKIN], true).scheme === 'dark');
check('a saved mode beats the device', skinState(ENGINE_HOST, { mode: 'light' }, [STARTER_SKIN], true).scheme === 'light' && skinState(ENGINE_HOST, { mode: 'dark' }, [STARTER_SKIN], false).colorTheme === data.colorThemes.dark);
check('the state names every part of the look', none.styleTheme === data.styleTheme && none.layoutTheme === data.layoutTheme && none.behaviorTheme === data.behaviorTheme && same(none.assets, data.assets) && same(none.colorThemes, data.colorThemes));
check('a broken saved default reads as none', same(normalizeSkinDefault(ENGINE_HOST, 'junk'), { $axf: AMBERX_SKIN_FRAME, skin: '', mode: 'system' }) && same(normalizeSkinDefault(ENGINE_HOST, { skin: 'Bad Id', mode: 'purple' }), { $axf: AMBERX_SKIN_FRAME, skin: '', mode: 'system' }));
check('problems of a saved default are named', skinDefaultProblems(ENGINE_HOST, { $axf: AMBERX_SKIN_FRAME, skin: '', mode: 'dark' }).length === 0 && skinDefaultProblems(ENGINE_HOST, { skin: 7, mode: 'purple' }).length === 3 && skinDefaultProblems(ENGINE_HOST, null).length === 1);
const gone = skinState(ENGINE_HOST, { skin: 'not-shipped', mode: 'dark' });
check('a skin axHub names that is not shipped here: the starter, and it says which is missing', gone.skin === STARTER_SKIN_ID && gone.from === 'starter' && gone.missing === 'not-shipped' && gone.scheme === 'dark');

// a second skin, the way the sandbox skins will arrive: handed to the shell by its host
const paper: SkinAsset = {
  $axf: 'asset@1', type: 'skin', id: 'paper', name: 'Paper Trail', version: '1.0.0',
  data: { ...data, colorTheme: 'mono-paper', colorThemes: { light: 'mono-paper', dark: 'obsidian' } },
};
check('the test skin\'s themes ship too', asset('color-theme', 'mono-paper')?.data.scheme === 'light' && asset('color-theme', 'obsidian')?.data.scheme === 'dark');
check('the starter is always first in the list', same(skinList(ENGINE_HOST, [paper]).map((s) => s.id), [STARTER_SKIN_ID, 'paper']) && same(skinList(ENGINE_HOST).map((s) => s.id), [STARTER_SKIN_ID]));
const refused = (more: unknown[]) => { try { skinList(ENGINE_HOST, more); return ''; } catch (e) { return (e as Error).message; } };
check('a skin with no dark mode may not ship', /no dark colour theme/.test(refused([{ ...paper, data: { ...paper.data, colorThemes: { light: 'mono-paper' } } }])));
check('a skin that breaks the skin rules may not ship', refused([{ ...paper, data: { colorTheme: 'mono-paper' } }]) !== '' && refused([{ ...paper, type: 'button' }]) !== '' && refused(['junk']) !== '');
check('no skin ships twice, the starter included', /twice/.test(refused([paper, paper])) && /twice/.test(refused([STARTER_SKIN])));
check('a skin is found by id, name or the start of its name', findSkin([STARTER_SKIN, paper], 'the paper trail skin')?.id === 'paper' && findSkin([STARTER_SKIN, paper], 'Paper')?.id === 'paper' && findSkin([STARTER_SKIN, paper], 'starter')?.id === STARTER_SKIN_ID && findSkin([STARTER_SKIN, paper], 'AmberX Starter')?.id === STARTER_SKIN_ID && findSkin([STARTER_SKIN, paper], 'neon') === null && findSkin([STARTER_SKIN, paper], '') === null);

/* ------------------------------------------------------------------ the shell: the default is set on axHub and read from there */

const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `./data-store.${'mjs'}`);
const hub = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
const wrote: string[] = [];
const store = (owner: string): ShellStore => {
  const s = ownerStore(hub, owner);
  return {
    value: (rel, fallback) => s.value(rel, fallback),
    set: (rel, d) => { wrote.push(`set ${owner}/${rel}`); return s.set(rel, d); },
    delete: (rel) => { wrote.push(`delete ${owner}/${rel}`); return s.delete(rel); },
  };
};
const savedOnHub = () => ownerStore(hub, SHELL_STORE_OWNER).value(SKIN_DOC, null);
// the store answers a document with its keys in its own order
const savedIs = async (want: Record<string, unknown>) => {
  const got = await savedOnHub();
  return !!got && same(Object.keys(got).sort(), Object.keys(want).sort()) && Object.keys(want).every((k) => got[k] === want[k]);
};

const shell = createAmberxShell({ store, skins: [paper] });
const changes: SkinState[] = [];
shell.on('skin.changed', (d) => changes.push(d as SkinState));
check('the shell tells of a changed skin', (SHELL_EVENTS as readonly string[]).includes('skin.changed'));
check('the shell ships the starter skin, first', same(shell.skins().map((s) => s.id), [STARTER_SKIN_ID, 'paper']) && shell.skins()[0] === STARTER_SKIN);
check('until axHub names a skin the starter is the default', same(await shell.skin(), none) && (await savedOnHub()) === null);
check('reading the look writes nothing', wrote.length === 0);

// every action is a command with an address and words to say
const { parseAddress } = ENGINE_HOST.get('console-control');
const mine = shell.commands(SHELL_ID);
check('every skin action is a registered command of the shell', SKIN_COMMANDS.every((c) => mine.some((m) => m.id === c.id && m.address === c.address && m.group === c.group)));
check('skin command ids and addresses are unique and all the shell\'s', new Set(SKIN_COMMANDS.map((c) => c.id)).size === SKIN_COMMANDS.length && new Set(mine.map((m) => m.address)).size === mine.length && SKIN_COMMANDS.every((c) => c.id.startsWith(`${SHELL_ID}.`)));
check('every skin command has a console-control@1 address and phrases', SKIN_COMMANDS.every((c) => { try { parseAddress(c.address); return c.phrases.length > 0; } catch { return false; } }));
check('skin commands sit in one submenu', new Set(SKIN_COMMANDS.map((c) => c.group)).size === 1);
for (const c of SKIN_COMMANDS) {
  for (const p of c.phrases) {
    const said = p.replace('*', 'paper');
    check(`voice: "${said}" reaches ${c.id}`, shell.match(said)?.command === c.id, JSON.stringify(shell.match(said)));
  }
}

// by voice, the way the phone sends it
const dark = await shell.voice('Hey Amber, dark mode') as any;
check('voice: dark mode', dark.ok === true && dark.command === 'amberx.skin.dark' && dark.look.scheme === 'dark' && dark.look.colorTheme === data.colorThemes.dark && dark.look.skin === STARTER_SKIN_ID);
check('the mode is saved on axHub, in the shell\'s part of the store', await savedIs({ $axf: AMBERX_SKIN_FRAME, skin: '', mode: 'dark' }));
check('everyone was told once, with the look', changes.length === 1 && same(changes[0], dark.look));
check('the shell reads it back from axHub', same(await shell.skin(), dark.look));

const used = await shell.voice('use the paper trail skin') as any;
check('voice: use a skin', used.ok === true && used.command === 'amberx.skin.use' && used.look.skin === 'paper' && used.look.from === 'axhub' && used.look.starter === false && used.look.colorTheme === 'obsidian');
check('the skin is saved on axHub and the mode kept', await savedIs({ $axf: AMBERX_SKIN_FRAME, skin: 'paper', mode: 'dark' }));
check('a tap or REST runs the same command', ((await shell.run('amberx.skin.light')) as any).look.colorTheme === 'mono-paper' && ((await shell.run('amberx.skin.use', { skin: STARTER_SKIN_ID })) as any).look.colorTheme === data.colorThemes.light);
check('following the device is a mode too', ((await shell.run('amberx.skin.system', { prefersDark: true })) as any).look.scheme === 'dark' && (await shell.skin(false)).scheme === 'light' && (await shell.skin(true)).scheme === 'dark');
const listed = await shell.voice('list the skins') as any;
check('voice: list the skins', listed.ok === true && same(listed.skins.map((s: any) => [s.id, s.starter, s.on]), [[STARTER_SKIN_ID, true, true], ['paper', false, false]]));
const which = await shell.voice('what skin is on') as any;
check('voice: which skin is on', which.ok === true && which.look.skin === STARTER_SKIN_ID && which.look.name === STARTER_SKIN.name);
const noSuch = await shell.voice('use the neon skin') as any;
check('a skin that is not here is not available, and nothing changes', noSuch.ok === false && noSuch.code === 'not_available' && (await shell.skin()).skin === STARTER_SKIN_ID);

// every app reads the same look from the shell, and a second shell reads it from axHub, not from memory
let appCtx: ShellContext | null = null;
shell.install({ id: 'notes', label: 'Notes', start(ctx) { appCtx = ctx; } });
await shell.run('amberx.skin.use', { skin: 'paper' });
await shell.run('amberx.skin.dark');
check('an app is told the shell\'s look', appCtx !== null && same(await (appCtx as ShellContext).skin(), await shell.skin()) && (await (appCtx as ShellContext).skin()).skin === 'paper');
const second = createAmberxShell({ store, skins: [paper] });
check('another shell on the same axHub wears the same skin', same(await second.skin(), await shell.skin()) && (await second.skin()).colorTheme === 'obsidian');
const starterOnly = createAmberxShell({ store });
const fallback = await starterOnly.skin();
check('a shell without that skin falls back to the starter and keeps the mode', fallback.skin === STARTER_SKIN_ID && fallback.from === 'starter' && fallback.missing === 'paper' && fallback.colorTheme === data.colorThemes.dark);
check('uninstalling an app leaves the look and its commands', (await shell.uninstall('notes')).ok === true && (await shell.skin()).skin === 'paper' && SKIN_COMMANDS.every((c) => shell.commands().some((m) => m.id === c.id)));

const reset = await shell.voice('reset the skin') as any;
check('voice: back to the starter skin', reset.ok === true && reset.command === 'amberx.skin.reset' && same(reset.look, none));
check('nothing of the old default is left on axHub', (await savedOnHub()) === null && same(await second.skin(), none));

// the look is kept in one place: the shell's part of the store on axHub
check('every write went to the shell\'s skin document on axHub', wrote.length > 0 && wrote.every((w) => w === `set ${SHELL_STORE_OWNER}/${SKIN_DOC}` || w === `delete ${SHELL_STORE_OWNER}/${SKIN_DOC}`), [...new Set(wrote)].join(', '));
check('a failed command told nobody', changes.every((c) => c.$axf === AMBERX_SKIN_FRAME) && changes.length === wrote.length);

// no store: the shell still wears the starter skin, changing it answers not_available, nothing is kept in memory
const bare = createAmberxShell();
check('with no store the shell wears the starter skin', same(await bare.skin(), none));
check('with no store, changing the look is not available', ((await bare.run('amberx.skin.dark')) as any).code === 'not_available' && ((await bare.voice('reset the skin')) as any).code === 'not_available');
check('with no store, nothing was kept in memory', same(await bare.skin(), none));
check('with no store, reading still answers', ((await bare.voice('what skin is this')) as any).look?.skin === STARTER_SKIN_ID);

// the file itself: no storage, no engine of its own
const source: string = fs.readFileSync(path.join(here, 'amberx-skin.ts'), 'utf8');
check('amberx-skin.ts loads no engine by itself', !/from\s+['"]\.\/engines\//.test(source) && !/import\(\s*['"`]\.\/engines\//.test(source));
check('amberx-skin.ts stores nothing itself', !/\b(localStorage|sessionStorage|indexedDB|writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream)\b|document\s*\.\s*cookie|node:fs/.test(source));

console.log(`amberx-skin: ${passed} passed, ${failed} failed (${named.length} assets named by the starter skin)`);
if (failed) (globalThis as any).process.exit(1);
}

main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
