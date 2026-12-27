/**
 * desktop-tips@1: tips when the desktop opens, and desk-tips@1, the person's own row.
 *
 *   npx -y tsx framework/core/desktop-tips.test.ts
 *
 * Pure: whether a tip works for a person on a device (who it is for, where, what it needs), the line it says with a
 * touch screen or without, the order (important, not seen, the rest), five at a time, what is kept, the tips a
 * manifest ships, the check (a tip that names a command that does not exist fails), the dialog, the menu item and the
 * two settings. Live: a first sign-in, later opens (within the hour and after it), something open over the desktop,
 * both switches, a phone and a computer, More tips, Got it, Don't show tips and its undo, Show me, every command by
 * voice, a plugin's own tip, a user who never sees the owner's tips, and a second person's tips their own.
 */
import { SHELL_COMMANDS, shellCommandWho, userMayRunShell } from './amberx-access';
import { APP_MANIFEST_KEYS, appManifestProblems } from './amberx-apps';
import { MANIFEST_KEYS, pluginManifestFindings } from './amberx-plugin-contract';
import { createAppSettings } from './amberx-settings';
import { SHELL_STORE_OWNER, createAmberxShell, type ShellStore } from './amberx-shell';
import {
  DESK_TIPS, DESK_TIPS_ADDRESS, DESK_TIPS_ASSET, DESK_TIPS_COMMANDS, DESK_TIPS_DEFAULTS, DESK_TIPS_DOC, DESK_TIPS_USERS_DOC, TIPS_PER_PAGE, TIPS_QUIET_MS, TIPS_WORDS, TIP_DEVICE_DEFAULT, TIP_ICONS,
  createTipsPolicy, manifestTipProblems, normalizeDeskTips, normalizeTipDevice, normalizeTipsForUsers, orderTips, pickTips, shippedTips, tipFindings, tipText, tipWorks, tipsMenuItem, tipsScreen, tipsSettings,
  type DeskTip, type DeskTipsView, type TipContext, type TipDevice, type TipPerson, type TipsAt, type TipsPolicy, type TipsScreen,
} from './desktop-tips';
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

const PHONE: TipDevice = { where: 'app', touch: true, features: ['overlay', 'tabs', 'opens', 'leave'] };
const OLD_PHONE: TipDevice = { where: 'app', touch: true, features: ['overlay', 'tabs'] };
const LAPTOP: TipDevice = { where: 'browser', touch: false, features: [] };
const PHONE_BROWSER: TipDevice = { where: 'browser', touch: true, features: [] };

/* ------------------------------------------------------------------ pure: whether a tip works here */

const everything = new Set<string>([...DESK_TIPS.flatMap((t) => [...(t.needs?.commands ?? []), ...(t.show && 'command' in t.show ? [t.show.command] : [])])]);
const ctx = (who: TipPerson, device: TipDevice, more: Partial<TipContext> = {}): TipContext => ({ who, device, commands: everything, apps: new Set(['desk-app']), settings: { tripleTap: true }, ...more });
const ids = (list: readonly DeskTip[]) => list.map((t) => t.id);
const tip = (id: string) => DESK_TIPS.find((t) => t.id === id)!;

check('the triple tap tip is the first one, and one of the few that always come first', DESK_TIPS[0]!.id === 'leave' && DESK_TIPS[0]!.important === true && /three times/.test(DESK_TIPS[0]!.text));
check('…it shows in the phone app that can leave', tipWorks(tip('leave'), ctx('owner', PHONE)) && tipWorks(tip('leave'), ctx('user', PHONE)));
check('…not in a browser, where there is nothing to leave to', !tipWorks(tip('leave'), ctx('owner', LAPTOP)) && !tipWorks(tip('leave'), ctx('owner', PHONE_BROWSER)));
check('…not in an older app that cannot leave', !tipWorks(tip('leave'), ctx('owner', OLD_PHONE)));
check('…and not while the person has the triple tap off', !tipWorks(tip('leave'), ctx('owner', PHONE, { settings: { tripleTap: false } })) && !tipWorks(tip('leave'), ctx('owner', PHONE, { settings: {} })));
check('a tip for the owner is never a user\'s', ['voice', 'edit-entry', 'opens'].every((id) => tip(id).for === 'owner' && tipWorks(tip(id), ctx('owner', PHONE)) && !tipWorks(tip(id), ctx('user', PHONE))));
check('going between the new desktop and the old console: the owner\'s, in the app that has it', !tipWorks(tip('opens'), ctx('owner', LAPTOP)) && !tipWorks(tip('opens'), ctx('owner', OLD_PHONE)));
check('a tip that needs a command the desktop does not have is not shown', !tipWorks(tip('dock'), ctx('owner', LAPTOP, { commands: new Set([...everything].filter((c) => c !== 'amberx.dock.settings')) })));
check('…nor one whose Show me runs a command the desktop does not have', !tipWorks({ id: 'x', text: 'X', icon: 'star', show: { command: 'notes.new' } }, ctx('owner', LAPTOP)));
check('a tip can need an app, a touch screen or none', !tipWorks({ id: 'x', text: 'X', icon: 'star', needs: { apps: ['notes'] } }, ctx('owner', LAPTOP)) && tipWorks({ id: 'x', text: 'X', icon: 'star', needs: { apps: ['notes'] } }, ctx('owner', LAPTOP, { apps: new Set(['notes']) }))
  && !tipWorks({ id: 'x', text: 'X', icon: 'star', needs: { touch: true } }, ctx('owner', LAPTOP)) && tipWorks({ id: 'x', text: 'X', icon: 'star', needs: { touch: false } }, ctx('owner', LAPTOP)));
check('a tip about icons needs an app on the desktop: an empty desktop does not get it', (() => { const t = DESK_TIPS.find((x) => x.id === 'icon-menu')!; return tipWorks(t, ctx('user', LAPTOP)) && !tipWorks(t, ctx('user', LAPTOP, { apps: new Set() })) && tipWorks(DESK_TIPS.find((x) => x.id === 'desktop-menu')!, ctx('user', LAPTOP, { apps: new Set() })); })());
check('a tip an app shipped shows only while that app is installed', !tipWorks({ id: 'notes.new', text: 'X', icon: 'star', owner: 'notes' }, ctx('user', LAPTOP)) && tipWorks({ id: 'notes.new', text: 'X', icon: 'star', owner: 'notes' }, ctx('user', LAPTOP, { apps: new Set(['notes']) })));
check('with a touch screen a tip says hold; without one, right-click', /^Hold /.test(tipText(tip('desktop-menu'), PHONE)) && /^Right-click /.test(tipText(tip('desktop-menu'), LAPTOP)) && /^Hold /.test(tipText(tip('desktop-menu'), PHONE_BROWSER)) && tipText(tip('look'), LAPTOP) === tip('look').text);
check('what a page sends as its device is read plainly', same(normalizeTipDevice({ where: 'app', touch: true, features: ['leave', 7, ''] }), { where: 'app', touch: true, features: ['leave'] }) && same(normalizeTipDevice('nonsense'), TIP_DEVICE_DEFAULT) && same(normalizeTipDevice({ where: 'tv', touch: 'yes' }), TIP_DEVICE_DEFAULT));

/* ------------------------------------------------------------------ pure: the order, five at a time */

const ownerPhone = orderTips(DESK_TIPS, ctx('owner', PHONE), []);
const userLaptop = orderTips(DESK_TIPS, ctx('user', LAPTOP), []);
check('the owner on the phone gets every tip, the important ones first', same(ids(ownerPhone), ids(DESK_TIPS)) && ownerPhone[0]!.id === 'leave' && ownerPhone[1]!.id === 'desktop-menu');
check('a user on a computer: nothing of the phone app, nothing of the owner\'s', same(ids(userLaptop), ['desktop-menu', 'look', 'icon-menu', 'dock', 'wallpaper', 'app-settings', 'password', 'tips-again']));
check('the ones already seen go behind the ones that were not; the important stay first', same(ids(orderTips(DESK_TIPS, ctx('user', LAPTOP), ['desktop-menu', 'look', 'icon-menu'])), ['desktop-menu', 'dock', 'wallpaper', 'app-settings', 'password', 'tips-again', 'look', 'icon-menu']));
{
  const p0 = pickTips(userLaptop, 0);
  const p1 = pickTips(userLaptop, 1);
  check(`at most ${TIPS_PER_PAGE} at a time`, TIPS_PER_PAGE === 5 && p0.tips.length === 5 && p0.pages === 2 && p0.total === 8 && p0.from === 0);
  check('More tips is the next ones, and after the last it starts again', same(ids(p1.tips), ['app-settings', 'password', 'tips-again']) && p1.from === 5 && same(ids(pickTips(userLaptop, 2).tips), ids(p0.tips)) && pickTips(userLaptop, -1).page === 1);
  check('no tip at all is one empty page', same(pickTips([], 3), { tips: [], page: 0, pages: 1, from: 0, total: 0 }));
}

/* ------------------------------------------------------------------ pure: what is kept */

check('nothing kept = tips on, none seen, never shown', same(normalizeDeskTips(null), DESK_TIPS_DEFAULTS) && normalizeDeskTips({ on: 'no' }).on === true && normalizeDeskTips({ on: false }).on === false);
check('…what was seen and when, read plainly', same(normalizeDeskTips({ seen: ['a', 'a', 7, 'b'], shownAt: 'yesterday-ish' }), { $axf: 'desk-tips@1', on: true, seen: ['a', 'b'], shownAt: '' }) && normalizeDeskTips({ shownAt: '2026-12-27T10:00:00.000Z' }).shownAt === '2026-12-27T10:00:00.000Z');
check('the owner\'s say for everybody else: each chooses unless it says off', normalizeTipsForUsers(null) === 'choice' && normalizeTipsForUsers({ users: 'off' }) === 'off' && normalizeTipsForUsers({ users: 'maybe' }) === 'choice');

/* ------------------------------------------------------------------ pure: tips an app or plugin ships */

const manifest = { tips: [
  { id: 'new-note', text: 'Start a note from anywhere.', icon: 'plus', show: { command: 'notes.new' }, important: true, for: 'everybody', where: ['browser', 'tv'] },
  { id: 'Bad Id', text: 'Nope', icon: 'plus' }, { id: 'no-words', icon: 'plus' }, 'nonsense',
] };
const shipped = shippedTips('notes', manifest);
check('a manifest\'s tips become the desktop\'s: named after their owner, marked as theirs, never among the first', shipped.length === 1 && shipped[0]!.id === 'notes.new-note' && shipped[0]!.owner === 'notes' && shipped[0]!.important === undefined && same(shipped[0]!.where, ['browser']) && same(shipped[0]!.show, { command: 'notes.new' }));
check('a manifest with no tips ships none', shippedTips('notes', {}).length === 0 && shippedTips('notes', null).length === 0 && shippedTips('notes', { tips: 'many' }).length === 0);

/* ------------------------------------------------------------------ pure: the check */

const problems = (tips: unknown[], commands: string[] = [...everything], answers?: (s: string) => boolean) => tipFindings(tips, { commands, ...(answers ? { answers } : {}) }).map((f) => `${f.tip}: ${f.problem}`);
check('the desktop\'s own tips pass: plain short lines, icons every pack has, commands that are named', problems([...DESK_TIPS]).length === 0, problems([...DESK_TIPS]).join(' | '));
check('…every one has an id of its own and at most 160 characters a line', new Set(ids(DESK_TIPS)).size === DESK_TIPS.length && DESK_TIPS.every((t) => t.text.length <= 160 && (t.mouse ?? '').length <= 160 && (TIP_ICONS as readonly string[]).includes(t.icon)));
check('MUST FAIL: a tip that names a command that does not exist', problems([{ id: 'ghost', text: 'Do the thing.', icon: 'star', show: { command: 'amberx.ghost' } }]).some((p) => /"amberx\.ghost", which does not exist/.test(p))
  && problems([{ id: 'ghost', text: 'Do the thing.', icon: 'star', needs: { commands: ['amberx.nope'] } }]).some((p) => /"amberx\.nope", which does not exist/.test(p)));
check('MUST FAIL: one of the desktop\'s own tips, once its command is gone', problems([...DESK_TIPS], [...everything].filter((c) => c !== 'amberx.appearance')).some((p) => /^look: it names the command "amberx\.appearance"/.test(p)));
check('MUST FAIL: no words, two lines, a line too long', problems([{ id: 'a', text: '', icon: 'star' }]).some((p) => /one plain line/.test(p)) && problems([{ id: 'a', text: 'One.\nTwo.', icon: 'star' }]).some((p) => /one line/.test(p)) && problems([{ id: 'a', text: 'x'.repeat(161), icon: 'star' }]).some((p) => /160 at most/.test(p)));
check('MUST FAIL: an icon the packs do not all have, a bad id, the same id twice', problems([{ id: 'a', text: 'A.', icon: 'rocket' }]).some((p) => /not a glyph/.test(p)) && problems([{ id: 'Not Good', text: 'A.', icon: 'star' }]).some((p) => /lower case/.test(p))
  && problems([{ id: 'a', text: 'A.', icon: 'star' }, { id: 'a', text: 'B.', icon: 'star' }]).some((p) => /twice/.test(p)));
check('MUST FAIL: a spoken example nothing answers to, or one that is not in the tip\'s words', problems([{ id: 'a', text: 'Say "fly away".', icon: 'star', say: ['fly away'] }], [], () => false).some((p) => /nothing answers/.test(p))
  && problems([{ id: 'a', text: 'Say something.', icon: 'star', say: ['fly away'] }], [], () => true).some((p) => /not in its words/.test(p)));
check('MUST FAIL: a shipped tip that runs somebody else\'s command, or opens the desktop\'s menu', problems([{ id: 'notes.x', owner: 'notes', text: 'A.', icon: 'star', show: { command: 'amberx.people.remove' } }], ['amberx.people.remove']).some((p) => /not a command of notes/.test(p))
  && problems([{ id: 'notes.x', owner: 'notes', text: 'A.', icon: 'star', show: { menu: 'desktop' } }]).some((p) => /Show me runs a command/.test(p)));
check('a shipped tip that runs its own command passes', problems(shipped, ['notes.new']).length === 0, problems(shipped, ['notes.new']).join(' | '));

/* ------------------------------------------------------------------ pure: a manifest's tips, as its own check sees them */

check('a manifest that lists no tips, or good ones, has nothing wrong', manifestTipProblems('notes', {}).length === 0 && manifestTipProblems('notes', { tips: [{ id: 'new-note', text: 'Start a note.', icon: 'plus', show: { command: 'notes.new' } }] }, ['notes.new']).length === 0);
check('MUST FAIL: a manifest tip that names a command the plugin does not list', manifestTipProblems('notes', { tips: [{ id: 'new-note', text: 'Start a note.', icon: 'plus', show: { command: 'notes.new' } }] }, ['notes.open']).some((p) => /"notes\.new", which does not exist/.test(p)));
check('MUST FAIL: tips that is not a list, a tip without words, one that says it is important, a Show me that is no command', manifestTipProblems('notes', { tips: 'yes' })[0] === 'tips is a list'
  && manifestTipProblems('notes', { tips: [{ id: 'a', icon: 'plus' }] }).some((p) => /^tip 1:/.test(p)) && manifestTipProblems('notes', { tips: [{ id: 'a', text: 'A.', icon: 'plus', important: true }] }).some((p) => /come first/.test(p))
  && manifestTipProblems('notes', { tips: [{ id: 'a', text: 'A.', icon: 'plus', show: { menu: 'desktop' } }] }).some((p) => /command of its own/.test(p)));
check('an app\'s tip may run a command of one of its own plugins, and no other', manifestTipProblems('office', { plugins: ['notes'], tips: [{ id: 'a', text: 'A.', icon: 'plus', show: { command: 'notes.new' } }] }, ['notes.new']).length === 0
  && manifestTipProblems('office', { plugins: ['notes'], tips: [{ id: 'a', text: 'A.', icon: 'plus', show: { command: 'mail.send' } }] }, ['mail.send']).some((p) => /not a command of office/.test(p)));
check('tips is a key of both manifests', (MANIFEST_KEYS as readonly string[]).includes('tips') && (APP_MANIFEST_KEYS as readonly string[]).includes('tips'));
{
  const { readFileSync } = await import(['node', 'fs'].join(':')) as any;
  const pc = JSON.parse(readFileSync(new URL('../../apps/devconsole/plugins/phone-connect/plugin.json', import.meta.url), 'utf8')); // axf-not-plugin:phone-connect (the new console's own plugin of that name)
  check('Phone Connect ships a tip of its own, and its manifest keeps the contract', Array.isArray(pc.tips) && pc.tips.length === 1 && pluginManifestFindings(pc, 'phone-connect').length === 0 && shippedTips('phone-connect', pc)[0]!.id === 'phone-connect.test-notice', pluginManifestFindings(pc, 'phone-connect').map((f) => f.message).join(' | '));
  check('MUST FAIL: the plugin contract refuses a tip whose command the plugin does not have', pluginManifestFindings({ ...pc, tips: [{ ...pc.tips[0], show: { command: 'phone-connect.ghost' } }] }, 'phone-connect').some((f) => /"phone-connect\.ghost", which does not exist/.test(f.message)));
  check('an app manifest with a tip is taken; one with a bad tip is refused', appManifestProblems({ $axf: 'amberx-app@1', id: 'office', name: 'Office', plugins: [], tips: [{ id: 'a', text: 'A.', icon: 'star' }] }).length === 0
    && appManifestProblems({ $axf: 'amberx-app@1', id: 'office', name: 'Office', plugins: [], tips: [{ id: 'a', text: 'A.', icon: 'rocket' }] }).some((p) => /not a glyph/.test(p)));
}

/* ------------------------------------------------------------------ pure: the dialog, the menu item, the settings */

{
  const s = tipsScreen(userLaptop, 0, LAPTOP, { on: true });
  check('the dialog: an asset, five lines, each with its icon and address; which ones they are', s.asset === DESK_TIPS_ASSET && s.address === DESK_TIPS_ADDRESS && s.tips.length === 5 && s.count === '1 to 5 of 8' && s.tips.every((t) => t.text && t.icon && t.address.startsWith(`${DESK_TIPS_ADDRESS}/row:`)));
  check('…Got it, More tips and Don\'t show tips, each a command', s.close.label === 'Got it' && s.close.command === 'amberx.tips.close' && s.more?.label === 'More tips' && s.more.command === 'amberx.tips.more' && s.off?.label === 'Don\'t show tips' && same(s.off.args, { on: false }));
  check('…Show me only where it helps: it runs the tip, or opens the menu the tip is about', s.tips.find((t) => t.id === 'look')!.show?.label === 'Show me' && same(s.tips.find((t) => t.id === 'look')!.show?.args, { tip: 'look' }) && s.tips.find((t) => t.id === 'desktop-menu')!.show?.menu === 'desktop' && !s.tips.find((t) => t.id === 'icon-menu')!.show);
  check('…the words follow the device', /^Right-click/.test(s.tips[0]!.text) && /^Hold/.test(tipsScreen(userLaptop, 0, PHONE_BROWSER).tips[0]!.text));
  const few = tipsScreen(userLaptop.slice(0, 3), 0, LAPTOP, { on: false });
  check('with every tip on one page there is no More tips; with tips already off, no Don\'t show tips', !few.more && !few.off && few.count === '1 to 3 of 3');
  const none = tipsScreen([], 0, LAPTOP, { on: true });
  check('no tip for this device: it says so, and Got it still closes', none.tips.length === 0 && none.empty === TIPS_WORDS.empty && none.count === '' && none.close.command === 'amberx.tips.close');
}
const at: TipsAt = { setting: desktopSettingAddress, button: desktopSettingsButton, base: (key, level, section) => ({ key: `desktop.${key}`, level, shown: true, address: desktopSettingAddress(key), part: `settings-page:amberx.app-settings#desktop-${section}.${key}` }) };
{
  const mine = tipsSettings({ on: true, who: 'user', users: 'choice' }, at) as unknown as Array<Record<string, any>>;
  check('a user\'s settings: one switch, Show tips when the desktop opens, Simple level, on by default', mine.length === 1 && mine[0]!.kind === 'switch' && mine[0]!.label === 'Show tips when the desktop opens' && mine[0]!.level === 'simple' && mine[0]!.default === 'On' && mine[0]!.value === true && !mine[0]!.changed && same(mine[0]!.flip.args, { on: false }));
  const off = tipsSettings({ on: false, who: 'user', users: 'choice' }, at) as unknown as Array<Record<string, any>>;
  check('…off shows it differs, with a Reset back to on', off[0]!.value === false && off[0]!.changed === true && same(off[0]!.reset.args, { on: true }) && /desktop's menu/.test(off[0]!.hint));
  const locked = tipsSettings({ on: true, who: 'user', users: 'off' }, at) as unknown as Array<Record<string, any>>;
  check('…greyed out, with why, while the owner has tips off for everybody', locked[0]!.locked === TIPS_WORDS.lockedByOwner && locked[0]!.value === false && !locked[0]!.reset);
  const boss = tipsSettings({ on: true, who: 'owner', users: 'choice' }, at) as unknown as Array<Record<string, any>>;
  check('the owner\'s: his own switch, and Tips for users at the Administrator level', boss.length === 2 && boss[0]!.label === 'Show tips when the desktop opens' && boss[1]!.label === 'Tips for users' && boss[1]!.level === 'administrator' && boss[1]!.kind === 'segmented'
    && same(boss[1]!.options.map((o: any) => [o.id, o.on, o.command]), [['choice', true, 'amberx.tips.users'], ['off', false, 'amberx.tips.users']]) && !boss[1]!.changed);
  const bossOff = tipsSettings({ on: true, who: 'owner', users: 'off' }, at) as unknown as Array<Record<string, any>>;
  check('…off for everybody does not grey his own, shows it differs, and resets to each chooses', !bossOff[0]!.locked && bossOff[0]!.value === true && bossOff[1]!.changed === true && same(bossOff[1]!.reset.args, { users: 'choice' }));
}
{
  const item = tipsMenuItem();
  const m = desktopMenu({ appearance: appearanceBox(null), tiles: [], windows: 0, leave: true, tips: true });
  check('the hold menu has Tips, after the settings and before the way out', item.label === 'Tips' && item.command === 'amberx.tips.show' && same(m.items.map((i) => i.id), ['desktop-settings', 'all-settings', 'tips', 'sep-leave', 'leave']) && !('onlyIn' in m.items[2]!));
  check('a desktop without tips has no such item; menu ids stay unique', !flat(desktopMenu({ appearance: appearanceBox(null), tiles: [], windows: 0 }).items).some((i) => i.id === 'tips') && new Set(flat(m.items).map((i) => i.id)).size === flat(m.items).length);
}

/* ------------------------------------------------------------------ live: one person's desktop */

/** A store every desktop of a test shares, with rows per person (`who|owner|path`), as Postgres keeps them. */
const data = new Map<string, unknown>();
const storeOf = (person: string) => (owner: string): ShellStore => ({
  value: async (rel, fallback = null) => (data.has(`${person}|${owner}|${rel}`) ? JSON.parse(JSON.stringify(data.get(`${person}|${owner}|${rel}`))) : fallback),
  set: async (rel, v) => { data.set(`${person}|${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
  delete: async (rel) => { data.delete(`${person}|${owner}|${rel}`); },
});
/** The owner's say for everybody else is the console's (the owner's) row: his desktop sets it, a user's only reads it. */
const policyOf = (): TipsPolicy => createTipsPolicy({ store: () => storeOf('brett')(SHELL_STORE_OWNER), now: () => 0 + ++tick * 60_000 });
let tick = 0;

function deskOf(person: string, who: TipPerson, o: { notes?: boolean } = {}) {
  const store = storeOf(person);
  const shell = createAmberxShell({ store });
  const appSettings = createAppSettings({ shell, store });
  const owners: SettingsOwner[] = [];
  const policy = policyOf();
  const pages = createSettingsPages({ shell, settings: appSettings, owners: () => owners, store, tips: { who, policy: who === 'owner' ? policy : { get: () => policy.get() }, hub: () => 'https://axhub.example.com' } });
  if (o.notes !== false) {
    shell.install({ id: 'notes', label: 'Notes', kind: 'app', commands: [{ id: 'new', label: 'New note', phrases: ['new note'], run: async () => ({ made: true, message: 'A new note.' }) }] });
    owners.push({ id: 'notes', label: 'Notes', kind: 'app', manifest: { noSettings: 'Notes has nothing to choose.', tips: [{ id: 'new-note', text: 'Start a note from anywhere: say "new note".', icon: 'plus', show: { command: 'notes.new' }, say: ['new note'] }] } });
  }
  const row = () => data.get(`${person}|${SHELL_STORE_OWNER}|${DESK_TIPS_DOC}`) as Record<string, any> | undefined;
  const setRow = (v: Record<string, unknown>) => { data.set(`${person}|${SHELL_STORE_OWNER}|${DESK_TIPS_DOC}`, v); };
  const view = async () => (await pages.deskTips()) as DeskTipsView;
  const run = async (id: string, args: Record<string, unknown> = {}) => (await shell.run(id, args)) as Record<string, any>;
  const arrive = (device: TipDevice, more: Record<string, unknown> = {}) => run('amberx.tips.arrive', { device, page: 'page-1', ...more });
  return { shell, pages, row, setRow, view, run, arrive, owners };
}
const shownIds = (s: TipsScreen | null) => (s?.tips ?? []).map((t) => t.id);
const hoursAgo = (h: number) => new Date(Date.now() - h * 60 * 60_000).toISOString();

const A = deskOf('brett', 'owner');
const known = new Map(A.shell.commands().map((c) => [c.id, c]));
check('the commands are the shell\'s, each with an address and words to say', Object.values(DESK_TIPS_COMMANDS).every((id) => known.get(`amberx.${id}`)?.address?.startsWith('view:') !== false && (known.get(`amberx.${id}`)?.phrases.length ?? 0) > 0), Object.values(DESK_TIPS_COMMANDS).filter((id) => !known.get(`amberx.${id}`)).join());
check('the check on this desktop: every tip it has names commands it has, and its spoken examples are answered', tipFindings([...DESK_TIPS].filter((t) => !(t.needs?.commands ?? []).includes('amberx.edit.this')), { commands: [...known.keys()], answers: (s) => A.shell.match(s) !== null }).length === 0
  && tipFindings(shippedTips('notes', A.owners[0]!.manifest), { commands: [...known.keys()], answers: (s) => A.shell.match(s) !== null }).length === 0,
  JSON.stringify(tipFindings([...DESK_TIPS], { commands: [...known.keys()], answers: (s) => A.shell.match(s) !== null })));

let v = await A.view();
check('before the desktop opened: no dialog, tips on, no row on axHub', v.screen === null && v.on === true && v.auto === true && A.row() === undefined);

/* first sign-in, on the phone */
let r = await A.arrive(PHONE);
v = await A.view();
check('first sign-in on the phone: the tips come up', r.ok && r.tips.shown === true && !!v.screen && v.screen.for === 'page-1', JSON.stringify(r).slice(0, 300));
check('…five of them, the triple tap first, then the desktop\'s menu', shownIds(v.screen).length === 5 && shownIds(v.screen)[0] === 'leave' && shownIds(v.screen)[1] === 'desktop-menu' && /^Hold/.test(v.screen!.tips[1]!.text), shownIds(v.screen).join());
check('…kept on axHub: when it came up and which ones were seen', typeof A.row()?.shownAt === 'string' && same(A.row()?.seen, shownIds(v.screen)) && A.row()?.on === undefined);
r = await A.arrive(PHONE);
check('the same desktop opened again while they are up: nothing more', r.ok && r.tips.shown === false && r.tips.why === 'open');

/* More tips, Got it */
r = await A.run('amberx.tips.more');
v = await A.view();
const second = shownIds(v.screen);
check('More tips: the next ones, none of the first five', r.ok && second.length > 0 && !second.includes('leave') && !second.includes('desktop-menu') && /of/.test(v.screen!.count), second.join());
check('…a plugin\'s or app\'s own tip is among them while it is installed', [...shownIds((await (async () => { await A.run('amberx.tips.show'); return (await A.view()).screen; })())), ...second, ...(await (async () => { await A.run('amberx.tips.more'); await A.run('amberx.tips.more'); return shownIds((await A.view()).screen); })())].includes('notes.new-note'));
r = await A.shell.voice('got it') as Record<string, any>;
check('Got it (by voice too) closes them', r.ok && r.command === 'amberx.tips.close' && (await A.view()).screen === null);

/* later opens */
r = await A.arrive(PHONE);
check('a reload within the hour does not bring them back', r.ok && r.tips.shown === false && r.tips.why === 'recent' && (await A.view()).screen === null);
A.setRow({ ...A.row()!, shownAt: hoursAgo(0.9) });
check('…nor 54 minutes later', (await A.arrive(PHONE)).tips.why === 'recent' && TIPS_QUIET_MS === 60 * 60_000);
A.setRow({ ...A.row()!, shownAt: hoursAgo(1.1), seen: ['leave', 'desktop-menu', 'look', 'icon-menu', 'dock'] });
r = await A.arrive(PHONE);
v = await A.view();
check('an hour later they come up again: the important first, then ones not seen yet', r.tips.shown === true && same(shownIds(v.screen).slice(0, 2), ['leave', 'desktop-menu']) && !shownIds(v.screen).slice(2).some((id) => ['look', 'icon-menu', 'dock'].includes(id)), shownIds(v.screen).join());
await A.run('amberx.tips.close');

/* never over something open */
A.setRow({ ...A.row()!, shownAt: hoursAgo(3) });
r = await A.arrive(PHONE, { covered: true });
check('never over an approval, a dialog or a menu the page has open', r.tips.shown === false && r.tips.why === 'covered' && (await A.view()).screen === null);
check('…and that does not count as shown: the next open brings them', Date.parse(A.row()!.shownAt) < Date.now() - 2 * 60 * 60_000);
await A.run('amberx.open', { app: 'notes' });
r = await A.arrive(PHONE);
check('never over work that is open (a window)', r.tips.shown === false && r.tips.why === 'covered');
await A.run('amberx.window.minimize', { app: 'notes' });
await A.run('amberx.desktop.settings');
r = await A.arrive(PHONE);
check('never over Desktop settings', r.tips.shown === false && r.tips.why === 'covered');
await A.run('amberx.desktop.settings.close');
await A.run('amberx.settings.all');
r = await A.arrive(PHONE);
check('never over the Settings place', r.tips.shown === false && r.tips.why === 'covered', JSON.stringify(r.tips));
await A.run('amberx.desktop');
r = await A.arrive(PHONE);
check('with nothing open they come up', r.tips.shown === true, JSON.stringify(r.tips));

/* Show me */
r = await A.run('amberx.tips.do', { tip: 'desktop-menu' });
check('Show me on the desktop\'s menu tip: the tips close and the page is told to open that menu', r.ok && r.tipsMenu === 'desktop' && (await A.view()).screen === null, JSON.stringify(r).slice(0, 200));
await A.run('amberx.tips.show');
r = await A.run('amberx.tips.do', { tip: 'app-settings' });
check('Show me on a tip with a command: the tips close and the command ran', r.ok && (await A.view()).screen === null && r.place?.toggle?.on === true, JSON.stringify(r).slice(0, 200));
await A.run('amberx.desktop');
r = await A.run('amberx.tips.do', { tip: 'notes.new-note' });
check('Show me on an app\'s own tip runs the app\'s command', r.ok && r.made === true);
r = await A.run('amberx.tips.do', { tip: 'icon-menu' });
check('a tip with nothing to show says so; a tip that is not there is not available', !r.ok && r.code === 'invalid' && (await A.run('amberx.tips.do', { tip: 'ghost' })).code === 'not_available');
r = await A.run('amberx.tips.password');
check('how to change your password: said plainly, and axHub opens', r.ok && /axHub, under Account/.test(r.message) && r.openUrl === 'https://axhub.example.com');

/* by voice */
r = await A.shell.voice('show me the tips') as Record<string, any>;
v = await A.view();
check('by voice: "show me the tips" opens them, on every page of the person, and reads them out', r.ok && r.command === 'amberx.tips.show' && !!v.screen && v.screen.for === '' && /three times/.test(r.message), JSON.stringify(r).slice(0, 200));
for (const [said, id] of [['tips', 'show'], ['more tips', 'more'], ['close the tips', 'close'], ['how do i change my password', 'password'], ['change my password', 'password']] as const) {
  const m = A.shell.match(said);
  check(`by voice: "${said}"`, m?.command === `amberx.tips.${id}`, JSON.stringify(m));
}
r = await A.shell.voice('turn off the tips') as Record<string, any>;
check('by voice: "turn off the tips"', r.ok && r.command === 'amberx.tips.on' && r.tipsOn === false && (await A.view()).on === false && (await A.view()).screen === null, JSON.stringify(r).slice(0, 200));
check('…kept on axHub in the person\'s own row, with an Undo', A.row()?.on === false && r.undo?.command === 'tips.on' && same(r.undo.args, { on: true }) && r.said === TIPS_WORDS.offSaid);
for (const said of ['stop showing tips', 'do not show tips', "don't show tips", 'stop the tips', 'tips off']) {
  await A.run('amberx.tips.on', { on: true });
  r = await A.shell.voice(said) as Record<string, any>;
  check(`by voice: "${said}" turns them off`, r.ok && r.command === 'amberx.tips.on' && r.tipsOn === false, JSON.stringify(r).slice(0, 160));
}

/* the person's own switch */
A.setRow({ ...A.row()!, shownAt: hoursAgo(5) });
r = await A.arrive(PHONE);
check('with the person\'s own switch off nothing comes up when the desktop opens', r.tips.shown === false && r.tips.why === 'off' && (await A.view()).auto === false);
r = await A.run('amberx.tips.show');
check('…asked for (the hold menu\'s Tips), they still open, without Don\'t show tips', r.ok && !!(await A.view()).screen && !(await A.view()).screen!.off);
await A.run('amberx.tips.close');
await A.run('amberx.desktop.settings');
let page = await A.pages.desktop();
let set = page!.sections.find((s) => s.id === 'desktop-desktop')!.settings.find((s) => s.key === 'desktop.desktop.tips') as unknown as Record<string, any> | undefined;
check('Desktop settings → Desktop has "Show tips when the desktop opens", as kept', !!set && set.value === false && set.changed === true && set.level === 'simple', JSON.stringify(page!.sections.find((s) => s.id === 'desktop-desktop')!.settings.map((s) => s.key)));
r = await A.run(set!.reset.command, set!.reset.args);
check('…its Reset turns them back on', r.ok && (await A.view()).on === true && A.row()?.on === undefined);
r = await A.shell.voice('turn on the tips') as Record<string, any>;
check('by voice: "turn on the tips"', r.ok && r.tipsOn === true);
await A.run('amberx.desktop.settings.close');
const menu = await A.pages.desktopMenu();
check('the desktop\'s menu has Tips, a command this desktop has', flat(menu.items).some((i) => i.id === 'tips' && known.has(i.command!)));
r = await A.arrive(PHONE);
check('Don\'t show tips in the dialog is that same switch', r.tips.shown === true && (await A.run((await A.view()).screen!.off!.command, (await A.view()).screen!.off!.args)).tipsOn === false && (await A.view()).screen === null);
await A.run('amberx.tips.on', { on: true });

/* a phone and a computer */
A.setRow({ $axf: 'desk-tips@1' });
r = await A.arrive(LAPTOP, { page: 'page-2' });
v = await A.view();
check('on a computer: nothing about the phone app, and right-click in place of hold', r.tips.shown === true && v.screen!.for === 'page-2' && !shownIds(v.screen).includes('leave') && shownIds(v.screen)[0] === 'desktop-menu' && /^Right-click/.test(v.screen!.tips[0]!.text), shownIds(v.screen).join());
{
  const every: string[] = [];
  for (let i = 0; i < 4; i++) { every.push(...shownIds((await A.view()).screen)); await A.run('amberx.tips.more'); }
  check('…through every page: never the triple tap or the old console there', !every.includes('leave') && !every.includes('opens') && every.includes('voice') && every.includes('password'), [...new Set(every)].join());
}
await A.run('amberx.tips.close');
A.setRow({ $axf: 'desk-tips@1' });
r = await A.arrive(OLD_PHONE);
check('in an older phone app that cannot leave: no triple tap tip', r.tips.shown === true && !shownIds((await A.view()).screen).includes('leave'));
await A.run('amberx.tips.close');
await A.run('amberx.desktop.tripletap', { on: false });
A.setRow({ $axf: 'desk-tips@1' });
r = await A.arrive(PHONE);
check('with the triple tap switched off the tip about it is not shown', r.tips.shown === true && !shownIds((await A.view()).screen).includes('leave'));
await A.run('amberx.tips.close');
await A.run('amberx.desktop.tripletap', { on: true });

/* a tip of an app that left */
const C = deskOf('carol', 'user', { notes: false });
{
  const every: string[] = [];
  await C.arrive(PHONE);
  for (let i = 0; i < 4; i++) { every.push(...shownIds((await C.view()).screen)); await C.run('amberx.tips.more'); }
  check('a desktop without the app does not have its tip', !every.includes('notes.new-note'));
  check('a user never sees a tip about something only the owner has', !['voice', 'edit-entry', 'opens'].some((id) => every.includes(id)) && every.includes('leave') && every.includes('password'), [...new Set(every)].join());
  await C.run('amberx.tips.close');
}

/* the owner's switch for everybody else */
const B = deskOf('ben', 'user');
check('a user\'s shell has no Tips for users command, and may run every tips command it has', !B.shell.commands().some((c) => c.id === 'amberx.tips.users') && B.shell.commands().filter((c) => c.id.startsWith('amberx.tips.')).every((c) => userMayRunShell(c.id)) && shellCommandWho('amberx.tips.users') === 'owner' && SHELL_COMMANDS.tips === 'everyone');
check('a second person\'s tips are their own: nothing seen, nothing shown yet', B.row() === undefined && (await B.view()).on === true && (await B.view()).screen === null);
r = await B.arrive(PHONE);
check('a user\'s first sign-in: the tips come up', r.tips.shown === true && shownIds((await B.view()).screen)[0] === 'leave' && typeof B.row()?.shownAt === 'string');
await B.run('amberx.tips.close');
r = await A.shell.voice('tips for users off') as Record<string, any>;
check('the owner: "tips for users off"', r.ok && r.command === 'amberx.tips.users' && r.tipsForUsers === 'off', JSON.stringify(r).slice(0, 200));
check('…one row of the console\'s own on axHub, only while off', same(data.get(`brett|${SHELL_STORE_OWNER}|${DESK_TIPS_USERS_DOC}`), { $axf: 'desk-tips-users@1', users: 'off' }));
{
  // said as a switch (`on`), it is never read as "the other one": on is each chooses, off is off for everybody, twice the same
  const on1 = await A.run('amberx.tips.users', { on: true }) as Record<string, any>;
  const on2 = await A.run('amberx.tips.users', { on: true }) as Record<string, any>;
  const off1 = await A.run('amberx.tips.users', { on: false }) as Record<string, any>;
  const off2 = await A.run('amberx.tips.users', { on: false }) as Record<string, any>;
  check('…as a switch: on is each chooses and off is off for everybody, however often it is said', on1.tipsForUsers === 'choice' && on2.tipsForUsers === 'choice' && off1.tipsForUsers === 'off' && off2.tipsForUsers === 'off', JSON.stringify([on1.tipsForUsers, on2.tipsForUsers, off1.tipsForUsers, off2.tipsForUsers]));
}
B.setRow({ ...B.row()!, shownAt: hoursAgo(2) });
r = await B.arrive(PHONE);
check('…a user\'s desktop opens with no tips', r.tips.shown === false && r.tips.why === 'off' && (await B.view()).auto === false && (await B.view()).on === true);
await B.run('amberx.desktop.settings');
page = await B.pages.desktop();
const bens = page!.sections.find((s) => s.id === 'desktop-desktop')!.settings.filter((s) => s.key.startsWith('desktop.desktop.tips')) as unknown as Array<Record<string, any>>;
check('…their own switch is greyed out and says why; they have no Tips for users', bens.length === 1 && bens[0]!.locked === TIPS_WORDS.lockedByOwner && bens[0]!.value === false);
r = await B.run('amberx.tips.on', { on: true });
check('…turning it on says why it cannot be', !r.ok && r.message === TIPS_WORDS.lockedByOwner);
await B.run('amberx.desktop.settings.close');
r = await B.run('amberx.tips.show');
check('…tips a user asks for still open', r.ok && !!(await B.view()).screen);
await B.run('amberx.tips.close');
A.setRow({ $axf: 'desk-tips@1' });
r = await A.arrive(LAPTOP);
check('…the owner\'s own tips follow his own switch', r.tips.shown === true);
await A.run('amberx.tips.close');
await A.run('amberx.desktop.settings');
await A.run('amberx.desktop.settings.level', { level: 'administrator' });
page = await A.pages.desktop();
set = page!.sections.find((s) => s.id === 'desktop-desktop')!.settings.find((s) => s.key === 'desktop.desktop.tips.users') as unknown as Record<string, any> | undefined;
check('the owner\'s Desktop settings have Tips for users at the Administrator level, as kept', !!set && set.value === 'off' && set.shown === true && set.level === 'administrator' && set.changed === true);
await A.run('amberx.desktop.settings.level', { level: 'basic' });
page = await A.pages.desktop();
check('…not shown at the Basic level', (page!.sections.find((s) => s.id === 'desktop-desktop')!.settings.find((s) => s.key === 'desktop.desktop.tips.users') as any)?.shown === false);
r = await A.run(set!.reset.command, set!.reset.args);
check('…Reset lets each user choose again, and the row is gone', r.ok && r.tipsForUsers === 'choice' && !data.has(`brett|${SHELL_STORE_OWNER}|${DESK_TIPS_USERS_DOC}`));
await A.run('amberx.desktop.settings.close');
r = await B.arrive(PHONE);
check('…and a user\'s desktop opens with tips again', r.tips.shown === true, JSON.stringify(r.tips));
await B.run('amberx.tips.on', { on: false });
check('a user\'s own switch is their own: the owner\'s and another user\'s stay on', (await B.view()).on === false && (await A.view()).on === true && (await C.view()).on === true);

/* signing out */
await A.run('amberx.tips.show');
A.pages.dispose();
check('a desktop with no store still shows its tips (nothing is kept)', await (async () => {
  const shell = createAmberxShell({});
  const pages = createSettingsPages({ shell, settings: createAppSettings({ shell }), owners: () => [] });
  const x = (await shell.run('amberx.tips.arrive', { device: LAPTOP })) as Record<string, any>;
  return x.ok && x.tips.shown === true && !!(await pages.deskTips()).screen;
})());

console.log(`desktop-tips: ${passed} passed, ${failed} failed`);
if (failed) (globalThis as any).process.exitCode = 1;
}
void main();
