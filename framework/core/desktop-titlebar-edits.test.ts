/**
 * desktop-titlebar-edits@1: each person's own title bar of each app, kept on axHub, changed only by the shell's
 * commands (a tap in the app's Title bar section, voice, REST, MCP).
 *
 *   npx -y tsx framework/core/desktop-titlebar-edits.test.ts
 */
// @ts-nocheck -- node built-ins are typed by tsx at run time; the framework has no @types/node
import { SHELL_STORE_OWNER, createAmberxShell, type ShellStore } from './amberx-shell';
import { TITLE_BAR_EDITS_DOC, TITLE_BAR_SLOTS, mergeTitleBarEdits, titleBarModel, titleBarOwnLayout } from './desktop-titlebar';
import { TITLE_BAR_EDITS_MODULE, TITLE_BAR_EDIT_COMMANDS, createTitleBarEdits } from './desktop-titlebar-edits';

let failed = 0; let passed = 0;
function check(name: string, ok: unknown, detail: unknown = '') { if (ok) { passed++; return; } failed++; console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`); }

const rows = new Map<string, unknown>();
const storeOf = (person: string) => (owner: string): ShellStore => ({
  value: async (rel, fallback = null) => (rows.has(`${person}|${owner}|${rel}`) ? JSON.parse(JSON.stringify(rows.get(`${person}|${owner}|${rel}`))) : fallback),
  set: async (rel, v) => { rows.set(`${person}|${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
  delete: async (rel) => { rows.delete(`${person}|${owner}|${rel}`); },
});
function deskOf(person: string) {
  const shell = createAmberxShell({ store: storeOf(person) });
  for (const [id, label] of [['notes', 'Notes'], ['forecast', 'Forecast']] as const) shell.install({ id, label, kind: 'app', commands: [{ id: 'new', label: `New ${label.toLowerCase()} item`, run: () => ({}) }] } as never);
  const bars = createTitleBarEdits({ shell, store: storeOf(person) });
  return { shell, bars };
}
const C = (id: keyof typeof TITLE_BAR_EDIT_COMMANDS) => `amberx.${TITLE_BAR_EDIT_COMMANDS[id]}`;
const ids = (l: ReturnType<typeof titleBarOwnLayout>) => TITLE_BAR_SLOTS.map((s) => `${s}:${l[s].map((p) => `${p.id}${p.hidden ? '(hidden)' : ''}`).join(',')}`).join(' ');
const own = titleBarOwnLayout(null, null);

async function main() {
let brett = deskOf('brett');
check('every change is a registered command with an address, in the Title bar group', Object.keys(TITLE_BAR_EDIT_COMMANDS).every((k) => brett.shell.commands().some((c) => c.id === C(k as never) && c.address.includes('function:titlebar-') && c.group === 'Title bar')));
check('nothing is kept until something is changed', (await brett.bars.all()) && Object.keys(await brett.bars.all()).length === 0 && rows.size === 0);

// add, hide, move: each answers the edits as they are now
const added = await brett.shell.run(C('add'), { app: 'notes', piece: 'count', slot: 'left' });
const hidden = await brett.shell.run(C('hide'), { app: 'notes', id: 'clock' });
const moved = await brett.shell.run(C('move'), { app: 'notes', id: 'gear', slot: 'middle' });
check('add, hide and move each answer the edits as they are now', added.ok && hidden.ok && moved.ok && Array.isArray((moved as never as { titleBarEdits: Record<string, unknown[]> }).titleBarEdits.notes) && (moved as never as { titleBarEdits: Record<string, unknown[]> }).titleBarEdits.notes.length === 3, [added, hidden, moved]);
const kept = rows.get(`brett|${SHELL_STORE_OWNER}|${TITLE_BAR_EDITS_DOC}`) as { $axf?: string; apps?: Record<string, unknown[]> } | undefined;
check('kept in one row of the person\'s own store on axHub', kept?.$axf === TITLE_BAR_EDITS_MODULE && kept.apps?.notes?.length === 3 && rows.size === 1);
const notesNow = mergeTitleBarEdits(own, (await brett.bars.all()).notes);
check('the merged bar is what was asked', ids(notesNow) === 'left:logo-name,count middle:gear right:clock(hidden),account', ids(notesNow));

// the other app keeps its own bar
check('two apps keep different title bars', !(await brett.bars.all()).forecast && ids(mergeTitleBarEdits(own, (await brett.bars.all()).forecast)) === ids(own));
await brett.shell.run(C('add'), { app: 'forecast', piece: { kind: 'button', id: 'btn-new', label: 'New forecast item', command: 'forecast.new' }, slot: 'right' });
const both = await brett.bars.all();
check('each app\'s edits are its own', both.notes.length === 3 && both.forecast.length === 1 && ids(mergeTitleBarEdits(own, both.forecast)).includes('btn-new') && !ids(mergeTitleBarEdits(own, both.notes)).includes('btn-new'));

// after a reload (a new shell on the same store) the edits are there; the button puts the app's own back
brett = deskOf('brett');
check('the person\'s own change stays after a reload', ids(mergeTitleBarEdits(own, (await brett.bars.all()).notes)) === ids(notesNow));
const reset = await brett.shell.run(C('reset'), { app: 'notes' });
check('Back to the app\'s own puts its bar back, and leaves the other app\'s', reset.ok && !(await brett.bars.all()).notes && (await brett.bars.all()).forecast?.length === 1);

// by voice
const said = await brett.shell.voice('add the clock to the forecast title bar');
check('by voice: "add the clock to the forecast title bar" (it is there already: nothing twice)', said.ok && (said as never as { already?: boolean }).already === true && !(await brett.bars.all()).forecast?.some((e) => e.op === 'add' && e.piece === 'clock'), said);
const saidAdd = await brett.shell.voice('add the count to the forecast title bar');
check('by voice: "add the count to the forecast title bar"', saidAdd.ok && mergeTitleBarEdits(own, (await brett.bars.all()).forecast).right.some((p) => p.id === 'count'), saidAdd);
const saidHide = await brett.shell.voice('hide the clock in the forecast title bar');
check('by voice: "hide the clock in the forecast title bar"', saidHide.ok && mergeTitleBarEdits(own, (await brett.bars.all()).forecast).right.find((p) => p.id === 'clock')?.hidden === true, saidHide);
const saidReset = await brett.shell.voice('reset the forecast title bar');
check('by voice: "reset the forecast title bar"', saidReset.ok && Object.keys(await brett.bars.all()).length === 0 && !rows.has(`brett|${SHELL_STORE_OWNER}|${TITLE_BAR_EDITS_DOC}`), saidReset);

// the window's own buttons can never be a piece, moved or covered
const refusedAdd = await brett.shell.run(C('add'), { app: 'notes', piece: { kind: 'button', id: 'close', label: 'Close', command: 'notes.new' } });
check('no piece can take the place of a window button', !refusedAdd.ok);
for (const k of ['logo-name', 'title', 'badge', 'count', 'progress', 'clock', 'account', 'gear']) await brett.shell.run(C('add'), { app: 'notes', piece: k, slot: 'middle' });
await brett.shell.run(C('add'), { app: 'notes', piece: { kind: 'button', id: 'btn-new', label: 'New notes item', command: 'notes.new' }, slot: 'left' });
await brett.shell.run(C('add'), { app: 'notes', piece: { kind: 'menu', label: 'Notes', items: [{ id: 'new', label: 'New notes item', command: 'notes.new' }] }, slot: 'left' });
const everything = mergeTitleBarEdits(own, (await brett.bars.all()).notes);
const phone = titleBarModel({ app: { id: 'notes', name: 'Notes', titleBar: { left: everything.left as never, middle: everything.middle as never, right: everything.right as never } }, window: { width: 360, phone: true }, buttons: 'left', host: { close: { command: 'x' }, minimize: { command: 'x' }, maximize: { command: 'x' }, gear: { command: 'x' }, account: { command: 'x' } } });
check('with every piece added, on a phone the window buttons are all there and nothing covers them', phone.windowButtons.length === 3 && phone.windowButtons.every((b) => [...TITLE_BAR_SLOTS.flatMap((sl) => phone.slots[sl]), ...(phone.moreButton ? [phone.moreButton] : [])].every((p) => p.x >= b.x + b.width || p.x + p.width <= b.x)), phone.windowButtons);

// an uninstalled app takes the person's edits of its bar with it
await brett.shell.run(C('add'), { app: 'forecast', piece: 'count' });
await brett.shell.uninstall('forecast');
await new Promise((r) => setTimeout(r, 20));
check('an app that leaves takes its title bar edits with it', !(await brett.bars.all()).forecast && !!(await brett.bars.all()).notes);

// nobody else's bar changes
const sam = deskOf('sam');
check('another person has their own bars', Object.keys(await sam.bars.all()).length === 0);

console.log(`desktop-titlebar-edits: ${passed} passed, ${failed} failed`);
if (failed) (globalThis as { process?: { exitCode?: number } }).process!.exitCode = 1;
}
void main();
