/**
 * desktop-leave@1: leaving the desktop in the AXF Console app (a triple tap on empty desktop, Back, the hold menu,
 * voice), and desk-leave@1, the person's own "Triple tap leaves the desktop" setting.
 *
 *   npx -y tsx framework/core/desktop-leave.test.ts
 *
 * Pure: the tap counter (three quick taps close together; one or two, slow ones, far ones, a tap off empty desktop do
 * nothing), the order Back closes things in (menu, dialog, window on top, then leave), what the page makes of the
 * bridge (a plain browser, an older app, an app that can) and of the app's answer, when a leave asked elsewhere is
 * still news, the menu item and the setting (both only inside the app). Live: the commands by args and by voice, the
 * setting kept as one row on axHub only while it is off, Desktop settings and the desktop's menu carrying them, and a
 * second person's setting their own.
 */
import { DESKTOP_ADDRESS } from './amberx-desktop';
import { createAppSettings } from './amberx-settings';
import { SHELL_STORE_OWNER, createAmberxShell, type ShellStore } from './amberx-shell';
import {
  DESK_LEAVE_DEFAULTS, DESK_LEAVE_DOC, LEAVE_BRIDGE, LEAVE_FRESH_MS, LEAVE_WORDS, TRIPLE_TAP, backStep, createTapCounter, leaveAnswer, leaveIsNews,
  leaveMenuItem, leaveSettings, leaveSupport, normalizeDeskLeave, type DeskLeaveView, type LeaveAt,
} from './desktop-leave';
import { appearanceBox, desktopMenu, desktopSettingAddress, desktopSettingsButton, type DesktopMenuItem } from './desktop-settings';
import { createSettingsPages, type SettingsOwner } from './settings-page';

async function main() {
let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const flat = (items: DesktopMenuItem[]): DesktopMenuItem[] => items.flatMap((i) => [i, ...flat(i.items ?? [])]);

/* ------------------------------------------------------------------ pure: the triple tap */

const taps = (list: Array<[number, number, number, boolean?]>, o = {}) => { const c = createTapCounter(o); return list.map(([x, y, at, empty]) => c.tap({ x, y, at, empty: empty !== false })); };
check('three quick taps on an empty spot leave the desktop', same(taps([[10, 10, 0], [12, 11, 200], [11, 9, 400]]), [false, false, true]));
check('one or two taps do nothing', same(taps([[10, 10, 0]]), [false]) && same(taps([[10, 10, 0], [10, 10, 200]]), [false, false]));
check('slow taps do nothing: a gap over the limit starts the count again', same(taps([[10, 10, 0], [10, 10, 300], [10, 10, 300 + TRIPLE_TAP.gapMs + 1]]), [false, false, false])
  && same(taps([[10, 10, 0], [10, 10, 1000], [10, 10, 2000], [10, 10, 3000]]), [false, false, false, false]));
check('…and the slow one is the first of a new run', same(taps([[10, 10, 0], [10, 10, 2000], [10, 10, 2200], [10, 10, 2400]]), [false, false, false, true]));
check('taps far apart do not count together', same(taps([[10, 10, 0], [10 + TRIPLE_TAP.slop + 1, 10, 150], [10, 10, 300]]), [false, false, false]));
check('a tap on an icon, a window or the dock (not empty) breaks the run', same(taps([[10, 10, 0], [10, 10, 150, false], [10, 10, 300]]), [false, false, false])
  && same(taps([[10, 10, 0, false], [10, 10, 100, false], [10, 10, 200, false]]), [false, false, false]));
check('after it fires the count starts again (a fourth tap is not a second leave)', same(taps([[10, 10, 0], [10, 10, 100], [10, 10, 200], [10, 10, 300]]), [false, false, true, false]));
{
  const c = createTapCounter();
  c.tap({ x: 0, y: 0, at: 0, empty: true }); c.tap({ x: 0, y: 0, at: 100, empty: true });
  c.reset();
  check('a drag or a hold in between forgets the taps (reset)', c.count() === 0 && c.tap({ x: 0, y: 0, at: 200, empty: true }) === false && c.count() === 1);
  check('time that runs backwards starts again', createTapCounter().tap({ x: 0, y: 0, at: Number.NaN, empty: true }) === false);
}
check('the numbers a port counts with: three taps, a short gap, a finger\'s width', TRIPLE_TAP.taps === 3 && TRIPLE_TAP.gapMs > 200 && TRIPLE_TAP.gapMs < 700 && TRIPLE_TAP.slop > 0);

/* ------------------------------------------------------------------ pure: Back */

check('Back closes a menu first', backStep({ menu: true, dialog: true, windows: 3 }) === 'menu');
check('…then a dialog', backStep({ menu: false, dialog: true, windows: 3 }) === 'dialog');
check('…then puts the window on top away (one window, or several)', backStep({ menu: false, dialog: false, windows: 1 }) === 'window' && backStep({ menu: false, dialog: false, windows: 4 }) === 'window');
check('…then, with nothing left to close, leaves', backStep({ menu: false, dialog: false, windows: 0 }) === 'leave');

/* ------------------------------------------------------------------ pure: the bridge, from the page */

check('a plain browser: nothing to leave to, said plainly', (() => { const s = leaveSupport({ present: false, hasCall: false, info: null }); return !s.can && s.where === 'browser' && s.why === LEAVE_WORDS.browser; })());
check('an older app without feature leave: a clear answer to update it', (() => {
  const a = leaveSupport({ present: true, hasCall: false, info: { ok: true, features: ['overlay', 'tabs'] } });
  const b = leaveSupport({ present: true, hasCall: true, info: { ok: true, features: ['overlay'] } });
  const c = leaveSupport({ present: true, hasCall: false, info: null });
  return !a.can && a.where === 'old-app' && /too old/.test(a.why) && /Apps page on axHub/.test(a.why) && !b.can && !c.can;
})());
check('an app that has it can', leaveSupport({ present: true, hasCall: true, info: { ok: true, features: ['overlay', LEAVE_BRIDGE.feature] } }).can === true);
check('the app\'s answer: how it left', same(leaveAnswer('{"ok":true,"left":"fold"}'), { ok: true, left: 'fold' }) && same(leaveAnswer({ ok: true, left: 'away' }), { ok: true, left: 'away' }));
check('…or why it did not, in words', (() => { const r = leaveAnswer('{"ok":false,"error":"denied"}'); return !r.ok && /denied/.test(r.why) && /did not put the desktop away/.test(r.why); })()
  && !leaveAnswer('not json').ok && !leaveAnswer(null).ok && !leaveAnswer({ ok: true, left: 'sideways' }).ok);
check('a leave asked elsewhere is news once, and only while it is fresh', leaveIsNews({ n: 2, agoMs: 500 }, 1) && !leaveIsNews({ n: 2, agoMs: 500 }, 2)
  && !leaveIsNews({ n: 3, agoMs: LEAVE_FRESH_MS + 1 }, 1) && !leaveIsNews(null, 0) && !leaveIsNews({ n: 1, agoMs: -5 }, 0));
check('the bridge\'s names: feature and call "leave", the page\'s Back answer', LEAVE_BRIDGE.feature === 'leave' && LEAVE_BRIDGE.method === 'leave' && LEAVE_BRIDGE.backHook === 'axfDesktopBack');

/* ------------------------------------------------------------------ pure: what is kept, the menu item, the setting */

check('nothing kept = the triple tap is on', same(normalizeDeskLeave(null), DESK_LEAVE_DEFAULTS) && normalizeDeskLeave({}).tripleTap === true && normalizeDeskLeave({ tripleTap: 'no' }).tripleTap === true && normalizeDeskLeave({ tripleTap: false }).tripleTap === false);
const item = leaveMenuItem();
check('the hold menu\'s Leave the desktop: its command, a plain name and hint, only inside the app', item.label === 'Leave the desktop' && item.command === 'amberx.desktop.leave' && item.onlyIn === 'app' && item.hint.length > 20);
const at: LeaveAt = { setting: desktopSettingAddress, button: desktopSettingsButton, base: (key, level, section) => ({ key: `desktop.${key}`, level, shown: true, address: desktopSettingAddress(key), part: `settings-page:amberx.app-settings#desktop-${section}.${key}` }) };
const [onSet] = leaveSettings({ ...DESK_LEAVE_DEFAULTS }, at) as unknown as Array<Record<string, any>>;
const [offSet] = leaveSettings({ ...DESK_LEAVE_DEFAULTS, tripleTap: false }, at) as unknown as Array<Record<string, any>>;
check('the setting: a switch with a plain name, a default, a level and an address; only inside the app', onSet!.kind === 'switch' && onSet!.label === 'Triple tap leaves the desktop' && onSet!.default === 'On' && onSet!.level === 'basic'
  && onSet!.onlyIn === 'app' && onSet!.address === desktopSettingAddress('desktop.tripletap') && onSet!.value === true && !onSet!.changed && !onSet!.reset);
check('…its switch runs the command with on / off', onSet!.flip.command === 'amberx.desktop.tripletap' && same(onSet!.flip.args, { on: false }) && same(offSet!.flip.args, { on: true }));
check('…off shows it differs, with a Reset back to on, and says Back still works', offSet!.changed === true && same(offSet!.reset.args, { on: true }) && /Back/.test(offSet!.hint));
const m = desktopMenu({ appearance: appearanceBox(null), tiles: [], windows: 0, leave: true });
check('the desktop\'s menu ends with a line and Leave the desktop (both only inside the app)', same(m.items.slice(-2).map((i) => [i.id, i.onlyIn]), [['sep-leave', 'app'], ['leave', 'app']]) && m.items[m.items.length - 1]!.command === 'amberx.desktop.leave');
check('a desktop that cannot be left has no such item', !flat(desktopMenu({ appearance: appearanceBox(null), tiles: [], windows: 0 }).items).some((i) => i.id === 'leave'));
check('menu ids stay unique', new Set(flat(m.items).map((i) => i.id)).size === flat(m.items).length);

/* ------------------------------------------------------------------ live: one person's desktop */

function deskOf() {
  const data = new Map<string, unknown>();
  const store = (owner: string): ShellStore & { list(o?: { prefix?: string }): Promise<{ items: Array<{ path: string }>; next: string }> } => ({
    value: async (rel, fallback = null) => (data.has(`${owner}|${rel}`) ? JSON.parse(JSON.stringify(data.get(`${owner}|${rel}`))) : fallback),
    set: async (rel, v) => { data.set(`${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
    delete: async (rel) => { data.delete(`${owner}|${rel}`); },
    list: async (o2 = {}) => ({ items: [...data.keys()].filter((k) => k.startsWith(`${owner}|${o2.prefix ?? ''}`)).map((k) => ({ path: k.slice(owner.length + 1) })), next: '' }),
  });
  const shell = createAmberxShell({ store });
  const appSettings = createAppSettings({ shell, store });
  const owners: SettingsOwner[] = [];
  const pages = createSettingsPages({ shell, settings: appSettings, owners: () => owners, store });
  shell.install({ id: 'notes', label: 'Notes', kind: 'app' });
  owners.push({ id: 'notes', label: 'Notes', kind: 'app', manifest: { noSettings: 'Notes has nothing to choose.' } });
  const row = () => data.get(`${SHELL_STORE_OWNER}|${DESK_LEAVE_DOC}`) as Record<string, unknown> | undefined;
  return { shell, pages, row, data };
}

const A = deskOf();
const view = async () => (await A.pages.deskLeave()) as DeskLeaveView;
let v = await view();
check('as it starts: the triple tap is on, nothing asked, no row on axHub', v.tripleTap === true && v.asked.n === 0 && A.row() === undefined && v.bridge.feature === 'leave' && v.words.oldApp === LEAVE_WORDS.oldApp && v.tap.taps === 3);
const known = new Map(A.shell.commands().map((c) => [c.id, c]));
check('both commands are the shell\'s, each with an address and words to say', ['amberx.desktop.leave', 'amberx.desktop.tripletap'].every((id) => known.get(id)?.address?.startsWith(`${DESKTOP_ADDRESS}/function:`) && (known.get(id)?.phrases.length ?? 0) > 0));

let r = await A.shell.voice('leave the desktop');
check('by voice: "leave the desktop"', r.ok && (r as any).command === 'amberx.desktop.leave' && (r as any).leave?.n === 1, JSON.stringify(r).slice(0, 300));
v = await view();
check('…the page in the app hears it: asked once, just now', v.asked.n === 1 && v.asked.agoMs >= 0 && v.asked.agoMs < 5000 && leaveIsNews(v.asked, 0) && !leaveIsNews(v.asked, 1));
for (const said of ['exit the desktop', 'put the desktop away']) {
  r = await A.shell.voice(said);
  check(`by voice: "${said}"`, r.ok && (r as any).command === 'amberx.desktop.leave', JSON.stringify(r).slice(0, 200));
}
check('…every leave counts', (await view()).asked.n === 3);
r = await A.shell.run('amberx.desktop.leave');
check('by a press (the hold menu): the same command, it says what happens in the app and in a browser', r.ok && (r as any).leave.n === 4 && /AXF Console app/.test(String((r as any).message ?? (r as any).said)) && /browser/.test(String((r as any).message ?? (r as any).said)), JSON.stringify(r).slice(0, 300));

r = await A.shell.voice('turn off the triple tap');
check('by voice: "turn off the triple tap"', r.ok && (r as any).command === 'amberx.desktop.tripletap' && (r as any).tripleTap === false, JSON.stringify(r).slice(0, 300));
check('…kept on axHub as one row, only while it is off', same(A.row(), { $axf: 'desk-leave@1', tripleTap: false }) && (await view()).tripleTap === false);
r = await A.shell.voice('turn on the triple tap');
check('by voice: "turn on the triple tap" takes the row away', r.ok && (r as any).tripleTap === true && A.row() === undefined);
r = await A.shell.run('amberx.desktop.tripletap', { on: false });
check('by its switch (args on: false)', r.ok && (await view()).tripleTap === false);

await A.shell.run('amberx.desktop.settings');
const page = await A.pages.desktop();
const desk = page!.sections.find((s) => s.id === 'desktop-desktop')!;
const set = desk.settings.find((s) => s.key === 'desktop.desktop.tripletap') as unknown as Record<string, any> | undefined;
check('Desktop settings → Desktop has "Triple tap leaves the desktop", as kept, only inside the app', !!set && set.value === false && set.changed === true && set.onlyIn === 'app', JSON.stringify(desk.settings.map((s) => s.key)));
r = await A.shell.run(set!.reset.command, set!.reset.args);
check('…its Reset turns it back on', r.ok && (await view()).tripleTap === true && A.row() === undefined);
const menu = await A.pages.desktopMenu();
check('the desktop\'s menu has Leave the desktop, a command this desktop has', flat(menu.items).some((i) => i.id === 'leave' && i.onlyIn === 'app' && known.has(i.command!)));

const B = deskOf();
await B.shell.run('amberx.desktop.tripletap', { on: false });
check('a second person\'s setting and leaves are their own', (await view()).tripleTap === true && (await B.pages.deskLeave()).tripleTap === false && (await B.pages.deskLeave()).asked.n === 0 && (await view()).asked.n === 4);

console.log(`desktop-leave: ${passed} passed, ${failed} failed`);
if (failed) (globalThis as any).process.exitCode = 1;
}
void main();
