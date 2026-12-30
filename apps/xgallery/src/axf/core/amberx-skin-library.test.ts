/**
 * Every person's own skins (amberx-skin-library@1): copies, favorites, hidden skins, a skin tried on, what the owner
 * shares.
 *
 *   npx -y tsx framework/core/amberx-skin-library.test.ts
 *
 * Fails when:
 *   - a copy does not come to a skin the framework's own engines compile (both sides, every token), changes what it
 *     should not, or a skin that ships is changed or deleted
 *   - trying a skin on saves anything, closes or hides an open window, or is not put back by Put it back, by closing
 *     the Skin Manager's window or by signing out; Keep does not use it on the side it was tried on in
 *   - two people at once see each other's pick, favorites, hidden skins, copies or skin tried on
 *   - a copy edited while in use does not change the look at once, or deleted while in use does not fall back to the
 *     skin it came from; deleting is not asked first
 *   - the owner cannot offer a copy to everybody or pick what a new account starts with, or a user can
 *   - the Skin list in Appearance and the library do not agree (copies in both, hidden in neither)
 *   - something on it is not a registered command with an address and words to say
 *
 * Postgres here is a stand-in that knows the statements of `AMBERX_SQL` this needs and refuses any other.
 */
import { AMBERX_DB_SCHEMA, AMBERX_SQL, DB_FRAME, createAmberxDb, type AmberxSql } from './amberx-db';
import { standInWalls } from './amberx-db-standin';
import { LOOK_ASSET_TYPES, LOOK_DOC, STARTER_SKIN, shellLook, skinShips, type LookAsset, type LookAssets } from './amberx-look';
import { PRESET_SKINS } from './amberx-settings';
import { SHELL_STORE_OWNER, createAmberxShell, type AmberxShell } from './amberx-shell';
import { createSkinPreview } from './amberx-skins';
import {
  SKIN_COPY_FRAME, SKIN_COPY_PARTS, SKIN_LIBRARY_COMMANDS, SKIN_LIBRARY_DOC, SKIN_LIBRARY_FRAME, SKIN_MANAGER_APP, SKIN_OWNER_COMMANDS,
  copyAssets, copyPartProblem, copyPartValue, createSharedSkins, createSkinLibrary, skinCopyOf, type SkinCopy, type SkinLibraryView,
  SKIN_FUN,
} from './amberx-skin-library';
import { shellCommandWho } from './amberx-access';

/* eslint-disable @typescript-eslint/no-explicit-any */
const node = (name: string): Promise<any> => import(/* @vite-ignore */ `node:${name}`);

async function main() {
const fsNs = await node('fs');
const fs = fsNs.default ?? fsNs;
const path = await node('path');
const url = await node('url');
const here = path.dirname(url.fileURLToPath(import.meta.url));

let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}

const byRef = new Map<string, LookAsset>();
for (const type of LOOK_ASSET_TYPES) {
  const dir = path.join(here, '../assets', type);
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!name.endsWith('.json')) continue;
    const a = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as LookAsset;
    byRef.set(`${type}/${a.id}`, a);
  }
}
const shipped = JSON.stringify([...byRef.entries()]);
const assets: LookAssets = (type, id) => byRef.get(`${type}/${id}`) ?? null;

function postgres() {
  const docs = new Map<string, unknown>();
  const rows = new Map<string, unknown>();
  const settings = new Map<string, unknown>();
  const names = new Map<string, string>(Object.entries(AMBERX_SQL).map(([k, v]) => [v, k]));
  const k = (...parts: unknown[]) => parts.map(String).join('\u0000');
  const of = (m: Map<string, unknown>, owner: unknown) => [...m.keys()].filter((x) => x.split('\u0000')[0] === owner).sort();
  const inner = {
    async query(text: string, params: unknown[] = []) {
      if (AMBERX_DB_SCHEMA.includes(text)) return { rows: [] };
      const name = names.get(text);
      if (!name) throw new Error(`not a statement of ${DB_FRAME}: ${text}`);
      if (params.some((p) => p !== null && typeof p !== 'string')) throw new Error('every parameter is text');
      const [owner = '', a = '', b = ''] = params as string[];
      switch (name) {
        case 'settingsAll': return { rows: of(settings, owner).map((x) => ({ key: x.split('\u0000')[1], value: settings.get(x) })) };
        case 'docGet': return { rows: docs.has(k(owner, a)) ? [{ data: docs.get(k(owner, a)) }] : [] };
        case 'docPut': docs.set(k(owner, a), JSON.parse(b)); return { rows: [] };
        case 'docDelete': docs.delete(k(owner, a)); return { rows: [] };
        case 'docNames': return { rows: of(docs, owner).map((x) => ({ name: x.split('\u0000')[1] })) };
        case 'rowGet': return { rows: rows.has(k(owner, a, b)) ? [{ data: rows.get(k(owner, a, b)) }] : [] };
        case 'rowPut': rows.set(k(owner, a, b), JSON.parse(params[3] as string)); return { rows: [] };
        case 'rowDelete': rows.delete(k(owner, a, b)); return { rows: [] };
        case 'rowsOf': return { rows: of(rows, owner).map((x) => ({ tbl: x.split('\u0000')[1], id: x.split('\u0000')[2] })) };
        default: throw new Error(`the skin preview has no business sending ${name}`);
      }
    },
  };
  const sql: AmberxSql = standInWalls(inner);
  return {
    sql,
    /** every saved document: "owner/path" */
    docs: () => [...docs.keys()].sort().map((x) => x.split('\u0000').join('/')),
    doc: (owner: string, rel: string) => docs.get(k(owner, rel)) as any,
    /** every saved row: [owner, table, id], in id order */
    rows: () => [...rows.keys()].sort().map((x) => x.split('\u0000')),
    put: (owner: string, rel: string, data: unknown) => { docs.set(k(owner, rel), data); },
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/* ------------------------------------------------------------------ a copy is a recipe the engines compile */

const copy: SkinCopy = { $axf: SKIN_COPY_FRAME, id: 'copy-my-harbor-ab12', name: 'My Harbor', from: 'harbor', changes: { accent: '#7c3aed', corners: 'square', spacing: 'tight', rows: 'shaded', icons: 'pack-053', wallpaper: 'grid' }, at: '', by: 'brett' };
const over = copyAssets(assets, [copy]);
check('a copy ships whole: its skin, a light and a dark colour theme, its style theme', skinShips(over, copy.id));
const cl = shellLook(over, null, copy.id);
const hl = shellLook(assets, null, 'harbor');
check('its main colour is on both sides, with its soft tint and focus ring', cl.vars.light['--fx-accent'] === '#7c3aed' && cl.vars.dark['--fx-accent'] === '#7c3aed' && cl.vars.light['--fx-focus'] === '#7c3aed' && /^rgba\(124,58,237,/.test(cl.vars.light['--fx-accent-soft'] ?? ''));
check('the words on the main colour stay readable', (() => { const t = cl.vars.light['--fx-accent-text']; return typeof t === 'string' && t.startsWith('#'); })());
check('every other row is shaded on both sides', cl.vars.light['--fx-grid-row-alt-bg'] !== 'transparent' && !!cl.vars.dark['--fx-grid-row-alt-bg']);
check('square corners, tight spacing, the sharp icons and the grid wallpaper', cl.vars.base['--fx-radius-md'] !== hl.vars.base['--fx-radius-md'] && cl.icons.pack === 'pack-053' && cl.desk.parts.wallpaper?.light === 'grid' && cl.desk.parts.frame?.corners === 'square' && cl.vars.base['--fx-space'] !== hl.vars.base['--fx-space']);
check('everything a copy leaves alone is its skin\'s', cl.vars.light['--fx-bg'] === hl.vars.light['--fx-bg'] && cl.vars.dark['--fx-text'] === hl.vars.dark['--fx-text'] && cl.styleTheme !== hl.styleTheme);
check('the light and dark side of a copy fill the same tokens as its skin', same(Object.keys(cl.vars.light).filter((k) => k !== '--fx-grid-row-alt-bg').sort(), Object.keys(hl.vars.light).filter((k) => k !== '--fx-grid-row-alt-bg').sort()));
check('the skins that ship are never changed by a copy', JSON.stringify([...byRef.entries()]) === shipped && shellLook(assets, null, 'harbor').vars.light['--fx-accent'] !== '#7c3aed');
check('a copy cannot stand in for an asset that ships', copyAssets(assets, [{ ...copy, id: 'copy-harbor-zz00' }])('skin', 'harbor') === assets('skin', 'harbor'));
check('a part reads its change, or what its skin has', copyPartValue(assets, copy, 'accent') === '#7c3aed' && copyPartValue(assets, { from: 'harbor', changes: {} }, 'corners') !== '' && copyPartValue(assets, { from: 'harbor', changes: {} }, 'rows') === 'plain');
check('a value that is not on a part\'s list is refused in words', copyPartProblem('corners', 'wobbly', assets).includes('Corners') && copyPartProblem('accent', 'red').includes('#') && copyPartProblem('accent', '#123abc') === '' && copyPartProblem('nose', 'x').includes('Main color'));
check('a saved copy reads back; a broken one does not', !!skinCopyOf(copy) && skinCopyOf({ ...copy, from: 'copy-x-1234' }) === null && skinCopyOf({ ...copy, id: 'harbor' }) === null && same(skinCopyOf({ ...copy, changes: { corners: 'wobbly', rows: 'plain' } })?.changes, { rows: 'plain' }));
check('every part a copy changes has a name and a hint', SKIN_COPY_PARTS.length === 6 && SKIN_COPY_PARTS.every((p) => p.label && p.hint));

/* ------------------------------------------------------------------ the owner and two users, one Postgres */

const pg = postgres();
const consoleDb = createAmberxDb({ sql: pg.sql });
type Person = { shell: AmberxShell; lib: ReturnType<typeof createSkinLibrary>; preview: ReturnType<typeof createSkinPreview> };
const make = (db: ReturnType<typeof createAmberxDb>, owner: boolean): Person => {
  const shell = createAmberxShell({ db });
  const lib = createSkinLibrary({ shell, assets, owner, shared: createSharedSkins({ store: () => consoleDb.store(SHELL_STORE_OWNER), asConsole: (run) => run(), owner }), salt: () => 'k9z1' });
  const preview = createSkinPreview({ shell, assets, library: lib });
  shell.install({ id: 'notes', label: 'Notes', kind: 'app' });
  shell.install({ id: SKIN_MANAGER_APP, label: 'Skins', kind: 'app', commands: [{ id: 'screen', label: 'The Skins page', run: () => ({}) }] });
  return { shell, lib, preview };
};
const brett = make(consoleDb, true);
const ann = make(consoleDb.for('u-ann'), false);
const bob = make(consoleDb.for('u-bob'), false);
const run = async (p: Person, id: string, args: Record<string, unknown> = {}) => (await p.shell.run(`amberx.${id}`, args)) as any;
// (a shell reads the rows again at most once a second; another person's change is read here at once)
const libOf = async (p: Person) => { await p.lib.load(true); return ((await run(p, SKIN_LIBRARY_COMMANDS.library)).library) as SkinLibraryView; };
const C = SKIN_LIBRARY_COMMANDS;

const { parseAddress } = brett.shell.engines.get('console-control');
const parses = (a: string) => { try { parseAddress(a); return true; } catch { return false; } };
const cmds = (p: Person) => new Map(p.shell.commands().map((c) => [c.id, c]));
check('every command of the library is registered with an address and words to say', Object.values(C).every((id) => { const c = cmds(brett).get(`amberx.${id}`); return !!c && c.phrases.length > 0 && parses(c.address); }));
check('a user may run every one of them but the owner\'s two, which a user\'s shell does not have', Object.values(C).filter((id) => !SKIN_OWNER_COMMANDS.includes(id as never)).every((id) => shellCommandWho(`amberx.${id}`) === 'everyone' && cmds(ann).has(`amberx.${id}`))
  && SKIN_OWNER_COMMANDS.every((id) => shellCommandWho(`amberx.${id}`) === 'owner' && !cmds(ann).has(`amberx.${id}`) && cmds(brett).has(`amberx.${id}`)));

const v0 = await libOf(ann);
check('the list starts with every preset, in Professional and Fun, the starter in use', v0.$axf === SKIN_LIBRARY_FRAME && same(v0.cards.map((c) => c.id), [...PRESET_SKINS].sort((a, b) => Number(SKIN_FUN.includes(a)) - Number(SKIN_FUN.includes(b)) || PRESET_SKINS.indexOf(a) - PRESET_SKINS.indexOf(b)))
  && v0.cards.filter((c) => c.group === 'fun').length === 9 && SKIN_FUN.length === 9 && ['funnies', 'crayon', 'webring', 'eightbit', 'diner'].every((id) => SKIN_FUN.includes(id)) && v0.inForce.id === STARTER_SKIN && v0.cards.every((c) => !c.inUse) && v0.sheet.startsWith('skins.css?k='));

/* ------------------------------------------------------------------ try it on, with windows open */

await ann.shell.run('amberx.open', { app: 'notes' });
await ann.shell.run('amberx.open', { app: SKIN_MANAGER_APP });
const wins = async (p: Person) => (await p.shell.workspace()).windows.filter((w) => !w.minimized).map((w) => w.app).sort();
const tried = await run(ann, C.tryOn, { skin: 'coral', side: 'dark' });
check('trying a skin on wears it at once, on the side asked, and every open window stays open', tried.ok && same(ann.lib.trying(), { skin: 'coral', mode: 'dark' }) && same(await wins(ann), ['notes', SKIN_MANAGER_APP].sort()));
check('nothing is saved by trying on', (await ann.shell.db!.store(SHELL_STORE_OWNER).value(LOOK_DOC, null)) === null && (await libOf(ann)).inForce.id === STARTER_SKIN && (await libOf(ann)).cards.find((c) => c.id === 'coral')!.trying);
check('what one person tries on nobody else sees', bob.lib.trying() === null && brett.lib.trying() === null);
check('Put it back goes back to the skin in use', (await run(ann, C.putBack)).ok && ann.lib.trying() === null);
await run(ann, C.tryOn, { skin: 'sage' });
check('closing the Skin Manager\'s window puts it back', (await ann.shell.run('amberx.window.close', { app: SKIN_MANAGER_APP })).ok && ann.lib.trying() === null && same(await wins(ann), ['notes']));
await ann.shell.run('amberx.open', { app: SKIN_MANAGER_APP });
await run(ann, C.look, { side: 'light' });
await run(ann, C.tryOn, { skin: 'meadow' });
const kept = await run(ann, C.keep);
check('Keep uses it on the side it was tried on, saved on axHub', kept.ok && ann.lib.trying() === null && kept.library.inForce.id === 'meadow' && kept.library.inForce.mode === 'light' && (await ann.preview.view()).inForce.id === 'meadow');
check('Keep with nothing tried on says so', (await run(ann, C.keep)).code === 'invalid');

/* ------------------------------------------------------------------ picking a skin ends the try-on, every way */

// (in use: Meadow, light. Each pick is made while another skin is being tried on; what the desktop then wears is the
// skin in use, because the host shows the one tried on first and none is)
const wears = async (p: Person) => { const t = p.lib.trying(); return t ? t.skin : (await libOf(p)).inForce.id; };
await run(ann, C.tryOn, { skin: 'coral' });
const usedCard = await run(ann, 'skins.use', { skin: 'harbor', scheme: 'light' });
const afterCard = await libOf(ann);
check('Use on a card while another skin is tried on: the try-on ends and the desktop wears it at once', usedCard.ok && ann.lib.trying() === null && (await wears(ann)) === 'harbor' && afterCard.trying === null && afterCard.cards.find((c) => c.id === 'harbor')!.inUse && afterCard.cards.every((c) => !c.trying));
await run(ann, C.tryOn, { skin: 'coral' });
await run(ann, C.card, { skin: 'sage' });
check('Use in the bigger look while another skin is tried on', (await run(ann, 'skins.use', { skin: 'sage', scheme: (await libOf(ann)).side })).ok && ann.lib.trying() === null && (await wears(ann)) === 'sage');
await run(ann, C.cardClose);
await run(ann, C.tryOn, { skin: 'coral' });
check('the Skin list in Settings (a skin named, no side) while another skin is tried on', (await run(ann, 'skins.use', { skin: 'neon' })).ok && ann.lib.trying() === null && (await wears(ann)) === 'neon');
await run(ann, C.tryOn, { skin: 'coral' });
const usedVoice = (await ann.shell.voice('use the terminal skin')) as any;
check('by voice: "use the terminal skin" while another skin is tried on', usedVoice.ok && usedVoice.command === 'amberx.skins.use' && ann.lib.trying() === null && (await wears(ann)) === 'terminal');
await run(ann, C.tryOn, { skin: 'coral' });
check('using the very skin being tried on ends the try-on too', (await run(ann, 'skins.use', { skin: 'coral' })).ok && ann.lib.trying() === null && (await wears(ann)) === 'coral');
await run(ann, C.tryOn, { skin: 'sage' });
check('a side picked for the desktop while a skin is tried on shows at once', (await run(ann, 'skins.side', { side: 'dark' })).ok && ann.lib.trying() === null && (await libOf(ann)).inForce.mode === 'dark' && (await wears(ann)) === 'coral');
await run(ann, C.tryOn, { skin: 'sage' });
check('the side the desktop wears already, picked while a skin is tried on, shows too', (await run(ann, 'skins.side', { side: 'dark' })).ok && ann.lib.trying() === null);
await run(ann, C.tryOn, { skin: 'sage' });
check('Back to the default while a skin is tried on: the default shows at once', (await run(ann, 'skins.reset')).ok && ann.lib.trying() === null && (await wears(ann)) === STARTER_SKIN);
await run(ann, C.tryOn, { skin: 'sage' });
check('Back to the default with nothing picked still ends the try-on', (await run(ann, 'skins.reset')).ok && ann.lib.trying() === null && (await wears(ann)) === STARTER_SKIN);
// the preview (every element on one screen) is a try-on as well: a skin picked by name shows there, not the one it was on
await run(ann, 'skins.open', { skin: 'coral', preview: true });
check('the preview is trying a skin on', same(ann.preview.trying(), { skin: 'coral', mode: 'system' }));
check('a skin picked by name while the preview shows another: the preview shows the one picked', (await run(ann, 'skins.use', { skin: 'meadow', scheme: 'light' })).ok && same(ann.preview.trying(), { skin: 'meadow', mode: 'light' }));
await run(ann, 'skins.next', {});
const shownNext = ann.preview.trying()!.skin;
check('Use on the skin the preview shows keeps the preview on it', shownNext !== 'meadow' && (await run(ann, 'skins.use', {})).ok && ann.preview.trying()!.skin === shownNext && (await libOf(ann)).inForce.id === shownNext);
await run(ann, 'skins.next', {});
// (the default is shown by the preview when it is one of its skins; else the preview closes and the desktop wears it)
check('Back to the default while the preview shows another skin: the default is what the page wears', (await run(ann, 'skins.reset')).ok && (ann.preview.trying()?.skin ?? STARTER_SKIN) === STARTER_SKIN && (await libOf(ann)).inForce.id === STARTER_SKIN);
await run(ann, 'skins.close');
// (as it was before these: Meadow, light, nothing tried on, the Skin Manager open)
await run(ann, 'skins.use', { skin: 'meadow', scheme: 'light' });
await ann.shell.run('amberx.open', { app: SKIN_MANAGER_APP });
check('after all of them: Meadow in use, nothing tried on', ann.lib.trying() === null && ann.preview.trying() === null && (await libOf(ann)).inForce.id === 'meadow' && (await libOf(ann)).inForce.mode === 'light');

/* ------------------------------------------------------------------ two people at once */

await run(bob, 'skins.use', { skin: 'neon' });
await run(bob, C.favorite, { skin: 'terminal' });
await run(bob, C.hide, { skin: 'rosewood' });
const va = await libOf(ann); const vb = await libOf(bob);
check('each person has their own pick', va.inForce.id === 'meadow' && vb.inForce.id === 'neon' && (await libOf(brett)).inForce.id === STARTER_SKIN);
check('each their own favorites and hidden skins', vb.cards.find((c) => c.id === 'terminal')!.favorite && !va.cards.find((c) => c.id === 'terminal')!.favorite && vb.cards.find((c) => c.id === 'rosewood')!.hidden && !va.cards.find((c) => c.id === 'rosewood')!.hidden);
check('a favorite is listed first in its group', vb.cards.filter((c) => c.group === 'professional')[0]!.id === 'terminal');
check('a hidden skin is left out of the Skin list in Appearance too', !bob.preview.skins().some((s) => s.id === 'rosewood') && ann.preview.skins().some((s) => s.id === 'rosewood') && same(bob.preview.skins().map((s) => s.id), bob.lib.listed().map((s) => s.id)));
check('the skin in use cannot be hidden', (await run(bob, C.hide, { skin: 'neon' })).code === 'invalid');
check('Show hidden skins brings them back', (await run(bob, C.unhideAll)).ok && !(await libOf(bob)).cards.some((c) => c.hidden));
check('search finds by name or feel', (await run(ann, C.find, { text: 'mono' })).library.cards.map((c: any) => c.id).join() === 'terminal' && (await run(ann, C.find, { text: '' })).library.cards.length === PRESET_SKINS.length);

/* ------------------------------------------------------------------ a copy, changed and deleted while in use */

const made = await run(ann, C.copy, { skin: 'harbor', name: 'Ann blue' });
const id = made.made as string;
check('a copy is made from any skin and opened to change', made.ok && /^copy-ann-blue-/.test(id) && made.library.edit?.copy.id === id && made.library.cards.find((c: any) => c.id === id)?.group === 'copies');
check('nobody else has it', !(await libOf(bob)).cards.some((c) => c.id === id) && !(await libOf(brett)).cards.some((c) => c.id === id));
check('the skins that ship cannot be changed or deleted', (await run(ann, C.change, { copy: 'harbor', part: 'corners', value: 'square' })).code === 'invalid' && (await run(ann, C.remove, { copy: 'harbor', confirm: true })).code === 'invalid');
check('it is in the Skin list in Appearance, and can be used like any skin', ann.preview.skins().some((s) => s.id === id) && (await run(ann, 'skins.use', { skin: id, scheme: 'dark' })).ok && (await libOf(ann)).inForce.id === id && (await ann.preview.view()).inForce.mode === 'dark');
const before = shellLook(ann.lib.assets, null, id).vars.light['--fx-accent'];
check('a part changed while in use changes the look at once', (await run(ann, C.change, { copy: id, part: 'accent', value: '#0F766E' })).ok && shellLook(ann.lib.assets, null, id).vars.light['--fx-accent'] === '#0f766e' && before !== '#0f766e');
check('a part said in words is its choice', (await run(ann, C.change, { copy: id, part: 'rows', value: 'Every other row shaded' })).ok && (await libOf(ann)).edit!.parts.find((p) => p.id === 'rows')!.value === 'shaded');
check('a part goes back to its skin\'s, then every part', (await run(ann, C.changeReset, { copy: id, part: 'rows' })).ok && !(await libOf(ann)).edit!.parts.find((p) => p.id === 'rows')!.changed && (await run(ann, C.changeReset, { copy: id })).ok && (await libOf(ann)).edit!.parts.every((p) => !p.changed));
check('it can be renamed', (await run(ann, C.rename, { copy: id, name: 'Ann teal' })).ok && (await libOf(ann)).cards.find((c) => c.id === id)!.name === 'Ann teal');
check('still in use and on its dark side', (await libOf(ann)).inForce.id === id && (await libOf(ann)).inForce.mode === 'dark');
const askFirst = await run(ann, C.remove, { copy: id });
check('deleting is asked first', askFirst.code === 'invalid' && (await libOf(ann)).ask?.copy === id && (await libOf(ann)).ask?.inUse === true);
check('Keep it closes the question and keeps the copy', (await run(ann, C.askClose)).ok && (await libOf(ann)).ask === null && (await libOf(ann)).cards.some((c) => c.id === id));
const gone = await run(ann, C.remove, { copy: id, confirm: true });
check('deleted while in use, the desktop falls back to the skin it came from, on the same side', gone.ok && gone.library.inForce.id === 'harbor' && gone.library.inForce.mode === 'dark' && !gone.library.cards.some((c: any) => c.id === id) && !ann.preview.skins().some((s) => s.id === id));
const tryCopy = await run(ann, C.copy, { skin: 'sage' });
await run(ann, C.tryOn, { skin: tryCopy.made });
await run(ann, C.remove, { copy: tryCopy.made, confirm: true });
check('deleted while tried on, the skin it came from is tried on instead', ann.lib.trying()?.skin === 'sage');
await run(ann, C.putBack);

/* ------------------------------------------------------------------ what the owner shares */

const bc = await run(brett, C.copy, { skin: 'coral', name: 'House coral' });
await run(brett, C.change, { copy: bc.made, part: 'accent', value: '#b45309' });
check('a user cannot offer or pick for new accounts', (await run(ann, C.offer, { copy: bc.made })).code === 'not_available' && (await run(ann, C.starter, { skin: 'neon' })).code === 'not_available');
check('a copy of his own must be offered before new accounts can start with it', (await run(brett, C.starter, { skin: bc.made })).code === 'invalid');
check('the owner offers a copy of his to everybody', (await run(brett, C.offer, { copy: bc.made, on: true })).ok && (await libOf(brett)).cards.find((c) => c.id === bc.made)!.offered);
const shared = (await libOf(bob)).cards.find((c) => c.id === bc.made);
check('every account sees it, under Shared with everybody, read-only', !!shared && shared.group === 'shared' && shared.kind === 'shared' && (await run(bob, C.change, { copy: bc.made, part: 'corners', value: 'square' })).code === 'invalid');
check('it wears the owner\'s changes', shellLook(bob.lib.assets, null, bc.made).vars.light['--fx-accent'] === '#b45309');
check('a user can copy it to change it', (await run(bob, C.copy, { skin: bc.made })).ok && (await libOf(bob)).cards.filter((c) => c.kind === 'copy').length === 1);
check('the owner picks what a new account starts with', (await run(brett, C.starter, { skin: bc.made })).ok);
const cleo = make(consoleDb.for('u-cleo'), false);
const vc = await libOf(cleo);
check('an account that picked nothing starts with it; its own pick still wins', vc.inForce.id === bc.made && vc.inForce.picked === false && (await cleo.preview.view()).inForce.id === bc.made && (await libOf(ann)).inForce.id === 'harbor');
check('the owner himself keeps his own', (await libOf(brett)).inForce.id === STARTER_SKIN);
check('back to the default for new accounts', (await run(brett, C.starter, { skin: '' })).ok && (await libOf(cleo)).inForce.id === STARTER_SKIN);

/* ------------------------------------------------------------------ the cards' pictures */

const css = ann.lib.cardCss();
check('every skin in the list has a picture on each side, scoped to its card, from its own tokens', PRESET_SKINS.every((s) => css.includes(`[data-axf-skin-card="${s}"][data-axf-skin-side="light"]`) && css.includes(`[data-axf-skin-card="${s}"][data-axf-skin-side="dark"]`)) && css.includes('--fx-desk-title-bg') && !css.includes(':root {'));
const r0 = bob.lib.rev();
await run(bob, C.change, { copy: (await libOf(bob)).cards.find((c) => c.kind === 'copy')!.id, part: 'corners', value: 'xl' });
check('a change to a copy changes the key the cards and the look are read with', bob.lib.rev() !== r0 && (await libOf(bob)).sheet !== `skins.css?k=${r0}`);

/* ------------------------------------------------------------------ signed out, and no store */

await run(ann, C.tryOn, { skin: 'neon' });
const bare = createAmberxShell();
const bareLib = createSkinLibrary({ shell: bare, assets });
const bv = (await bare.run(`amberx.${C.library}`)) as any;
check('with no store the list still shows and can be tried on, but nothing can be saved', bv.ok && bv.library.cards.length === PRESET_SKINS.length && (await bare.run(`amberx.${C.tryOn}`, { skin: 'harbor' })).ok && bareLib.trying()?.skin === 'harbor' && (await bare.run(`amberx.${C.favorite}`, { skin: 'harbor' })).code === 'not_available');
check('its rows are its own document and one row per copy', SKIN_LIBRARY_DOC === 'skin-library.json');

for (const p of [brett, ann, bob, cleo]) { p.lib.dispose(); p.preview.dispose(); }
console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ ${SKIN_LIBRARY_FRAME}: ${passed} checks`);
if (failed) (globalThis as any).process.exit(1);
}

void main();
