/**
 * desktop-titlebar@1: the banner that is a window's title bar (the `title-bar` asset type and the one shared piece).
 *
 *   npx -y tsx framework/core/desktop-titlebar.test.ts
 *
 * The asset type like every other; an app that says nothing; two apps that show different things; only-for-looks
 * account icon and gear; the window's buttons on the side the person picked and never pushed off or covered, at every
 * width from a phone's to a very wide one; a full-screen window; the skin's title bar part for all 25 skins, light and
 * dark, and the skins check itself; the person's own edits and the way back; and, on a stand-in document, a live value
 * that changes while a menu is open (the menu stays open) and while the cursor is in the search box (it stays there).
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework.
 */
import {
  TITLE_BAR_DEFAULT, TITLE_BAR_DEFAULT_ASSET, TITLE_BAR_HEIGHT_SCALE, TITLE_BAR_KINDS, TITLE_BAR_LIMITS, TITLE_BAR_MAP, TITLE_BAR_MORE, TITLE_BAR_PHONE_BELOW, TITLE_BAR_SLOTS, TITLE_BAR_TYPE,
  drawTitleBar, mergeTitleBarEdits, normalizeTitleBarEdits, titleBarAssetErrors, titleBarAssetName, titleBarBoxes, titleBarEdited, titleBarLayoutProblems, titleBarManifestErrors,
  titleBarModel, titleBarMoreItems, titleBarOf, titleBarOwnLayout, titleBarSkin, titleBarTitleText, updateTitleBar, windowTitleText, withTitleBarEdit, withoutTitleBarEdits,
  type TitleBarDoc, type TitleBarEdits, type TitleBarHandlers, type TitleBarInput, type TitleBarManifest, type TitleBarMenuItem, type TitleBarModel, type TitleBarNode,
} from './desktop-titlebar';
import { shellLook, type LookAssets } from './amberx-look';
import { createFrameworkMaps, mapForAssetType } from './engines/asset-maps.mjs';
import { CONSOLE_OWN_MAPS, consoleAsset, registerConsoleAssets } from './engines/console-assets.mjs';
import { DESK_SKIN_PARTS, deskSkinProblems } from './engines/desk-skin.mjs';
import { AssetRegistry } from './registry';
import { validateAsset } from './validate';
import { ASSET_TYPES } from './types';

/* ------------------------------------------------------------------ a stand-in document (just what a bar touches) */

class FakeNode implements TitleBarNode {
  className = '';
  value = '';
  parent: FakeNode | null = null;
  kids: FakeNode[] = [];
  attrs = new Map<string, string>();
  listeners = new Map<string, Array<(e: { stopPropagation?: () => void; target?: unknown }) => void>>();
  writes = 0;
  private own = '';
  style = { set: new Map<string, string>(), setProperty: (n: string, v: string) => { this.style.set.set(n, v); } };
  constructor(readonly tag: string, readonly doc: FakeDoc) {}
  get textContent(): string { return this.kids.length ? this.kids.map((k) => k.textContent).join('') : this.own; }
  set textContent(v: string | null) { this.writes += 1; for (const k of this.kids) k.parent = null; this.kids = []; this.own = v ?? ''; }
  setAttribute(n: string, v: string) { this.attrs.set(n, String(v)); }
  removeAttribute(n: string) { this.attrs.delete(n); }
  getAttribute(n: string) { return this.attrs.has(n) ? this.attrs.get(n)! : null; }
  private take(n: FakeNode) { if (n.parent) n.parent.kids = n.parent.kids.filter((k) => k !== n); n.parent = this; }
  append(...nodes: TitleBarNode[]) { for (const n of nodes as FakeNode[]) { this.take(n); this.kids.push(n); } }
  insertBefore(node: TitleBarNode, before: TitleBarNode | null) {
    const n = node as FakeNode;
    this.take(n);
    const i = before ? this.kids.indexOf(before as FakeNode) : -1;
    if (i >= 0) this.kids.splice(i, 0, n); else this.kids.push(n);
    return n;
  }
  removeChild(node: TitleBarNode) {
    const n = node as FakeNode;
    if (n.parent !== this) throw new Error('removeChild: not a child');
    this.kids = this.kids.filter((k) => k !== n); n.parent = null;
    // a node taken out of the page loses the focus, as in a browser
    if (this.doc.activeElement && (this.doc.activeElement === n || n.all().includes(this.doc.activeElement as FakeNode))) this.doc.activeElement = null;
    return n;
  }
  addEventListener(type: string, fn: (e: { stopPropagation?: () => void; target?: unknown }) => void) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  fire(type: string) { for (const fn of this.listeners.get(type) ?? []) fn({ stopPropagation() {}, target: this }); }
  click() { this.fire('click'); }
  focus() { this.doc.activeElement = this; }
  type(text: string) { this.focus(); this.value = text; this.fire('input'); }
  all(): FakeNode[] { return this.kids.flatMap((k) => [k, ...k.all()]); }
  get connected(): boolean { let top: FakeNode = this; while (top.parent) top = top.parent; return top === this.doc.body; }
  find(attr: string, value?: string): FakeNode | undefined { return this.all().find((n) => (value === undefined ? n.attrs.has(attr) : n.attrs.get(attr) === value)); }
}
class FakeDoc implements TitleBarDoc {
  activeElement: unknown = null;
  body: FakeNode = new FakeNode('body', this);
  createElement(tag: string) { return new FakeNode(tag, this); }
}
const piece = (bar: TitleBarNode, id: string) => (bar as FakeNode).find('data-axf-titlebar-piece', id);
/** The pieces of a drawn bar, left to right as they are in the page. */
const drawnOrder = (bar: TitleBarNode) => (bar as FakeNode).all().map((n) => n.attrs.get('data-axf-titlebar-piece') ?? (n.attrs.has('data-axf-window-button') ? n.attrs.get('data-axf-window-button')! : '')).filter(Boolean);

async function main() {
const fs = await import('node:' + 'fs');
const path = await import('node:' + 'path');
const url = await import('node:' + 'url');
const cp = await import('node:' + 'child_process');
let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail: unknown = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const here = path.dirname(url.fileURLToPath(import.meta.url));
const json = (rel: string) => JSON.parse(fs.readFileSync(path.join(here, '..', rel), 'utf8'));
const ids = (m: TitleBarModel, slot: 'left' | 'middle' | 'right') => m.slots[slot].map((p) => p.id);
const onBar = (m: TitleBarModel) => TITLE_BAR_SLOTS.flatMap((s) => ids(m, s));

/* ------------------------------------------------------------------ the asset type, like every other */

const registry = json('schemas/asset-types.json');
const own = json('schemas/asset-types.amberx.json');
const type = own.types[TITLE_BAR_TYPE];
check('title-bar is an asset type of its own, in the registry of the types only the AmberX shell draws', !!type && TITLE_BAR_TYPE === 'title-bar' && own.$id === 'axf/asset-types.amberx');
check('…so the shared registry, and every list and fixture made from it, is as it was', !(TITLE_BAR_TYPE in registry.types) && !(ASSET_TYPES as readonly string[]).includes(TITLE_BAR_TYPE));
check('…never rolled, never shared, not a banner widget; a skin reaches it through the title bar and window buttons parts', type.widget !== true && type.attachable !== true && type.roll.slot === false && type.roll.asset === false && type.shared === false && type.skin?.by === 'none' && /title bar and window buttons parts/.test(type.skin.why));
const schema = json('schemas/json/title-bar.schema.json');
check('its schema is generated: the slots are required, like the registry says', same(schema.properties?.data?.required, ['slots']) && !!schema.properties?.data?.properties?.slots && same(type.required, ['slots']) && same(type.enums.overflow, ['menu', 'hide']) && same(type.enums.windowButtons, ['person', 'left', 'right']));
const iface = json('assets/settings/default-title-bar.json');
check('its default settings interface ships, built for it', iface.type === 'settings' && iface.data.builtFor === 'asset:title-bar');
const maps = createFrameworkMaps({ assetTypes: registry.types, tokens: json('schemas/token-registry.json').tokens }).maps;
const reg = registerConsoleAssets(maps);
check('it has its own map in the map of maps, defined with the shell\'s own maps', reg.ok && same(CONSOLE_OWN_MAPS.find((m: { id: string }) => m.id === TITLE_BAR_TYPE), TITLE_BAR_MAP) && maps.mapOfMaps().maps.some((m: any) => m.id === TITLE_BAR_TYPE && m.assetTypes.includes(TITLE_BAR_TYPE)) && mapForAssetType(maps, TITLE_BAR_TYPE) === TITLE_BAR_TYPE, reg.problems);
check('…the bar every window is drawn from is in it, with a part for every kind of piece, the slots, the window buttons and More', maps.has('title-bar:amberx.titlebar') && ['bar', 'window-buttons', 'left', 'middle', 'right', 'logo', 'name', 'title', 'badge', 'count', 'progress', 'clock', 'search', 'button', 'menu', 'widget', 'account', 'gear', 'more'].every((p) => maps.has(`title-bar:amberx.titlebar#${p}`)));
check('…held by the window', ((consoleAsset('page:amberx.window') as { holds?: string[] } | null)?.holds ?? []).includes('title-bar:amberx.titlebar'));

const shipped = json('assets/title-bar/default.json');
check('the default title bar asset ships: a valid asset of the type', shipped.$axf === 'asset@1' && shipped.type === TITLE_BAR_TYPE && shipped.id === TITLE_BAR_DEFAULT_ASSET && validateAsset(shipped).ok && titleBarAssetErrors(shipped.data).length === 0, validateAsset(shipped).errors);
check('…an app\'s asset registry takes it, though it is not one of the shared types (a runtime handed every framework asset still starts)', (() => { const r = new AssetRegistry(); return r.register(shipped).ok && (r.get(TITLE_BAR_TYPE as never, 'default') as { id?: string } | undefined)?.id === 'default' && !r.register({ ...shipped, type: 'no-such-type' }).ok; })());
check('…and it says what the framework\'s own default says (an app with no asset to read gets the same bar)', same(shipped.data, TITLE_BAR_DEFAULT));
check('…every kind of piece has a priority', TITLE_BAR_KINDS.every((k) => Number.isInteger(shipped.data.priority[k]) && shipped.data.priority[k] >= 1 && shipped.data.priority[k] <= 9));
check('a broken asset is said in plain words', ['data.slots.top is no slot', '"rocket" is no kind of piece', 'data.overflow is one of', 'data.windowButtons is one of', 'data.priority.rocket'].every((w) => titleBarAssetErrors({ slots: { top: [], left: ['rocket'] }, overflow: 'wrap', windowButtons: 'top', priority: { rocket: 3 } }).some((e) => e.includes(w))), titleBarAssetErrors({ slots: { top: [], left: ['rocket'] }, overflow: 'wrap', windowButtons: 'top', priority: { rocket: 3 } }));
check('…and the validators refuse one', !validateAsset({ ...shipped, data: { ...shipped.data, overflow: 'wrap' } }).ok && !validateAsset({ ...shipped, data: {} }).ok);

/* ------------------------------------------------------------------ apps */

const host: NonNullable<TitleBarInput['host']> = {
  close: { command: 'amberx.window.close', args: { window: 'x' } }, minimize: { command: 'amberx.window.minimize', args: { window: 'x' } }, maximize: { command: 'amberx.window.maximize', args: { window: 'x' } },
  gear: { command: 'amberx.settings.open', args: { app: 'x' }, label: 'Open settings' }, account: { command: 'amberx.account.open', label: 'Account' },
  extras: [{ kind: 'button', id: 'pin', label: 'Pin to the dock', icon: 'star', command: 'amberx.pin', args: { app: 'x' }, priority: 3 }],
};
const now = { year: 2026, month: 12, day: 31, weekday: 4, hour: 18, minute: 5, second: 9 };
const plain = { id: 'notes', name: 'Notes', icon: 'file' };
const photosBar: TitleBarManifest = {
  left: ['logo-name', { kind: 'title', value: 'No photo open' }],
  middle: [{ kind: 'search', command: 'photos.search', label: 'Search photos' }],
  right: [
    { kind: 'badge', id: 'sync', label: 'Sync', value: 'Synced', tone: 'success' }, { kind: 'count', id: 'picked', label: 'picked', value: 0 }, { kind: 'progress', id: 'upload', label: 'Upload', value: 0 },
    { kind: 'menu', id: 'view', label: 'View', icon: 'grid', items: [{ id: 'grid', label: 'Grid', command: 'photos.view', args: { as: 'grid' } }, { id: 'list', label: 'List', command: 'photos.view', args: { as: 'list' } }] },
    { kind: 'button', id: 'share', label: 'Share', icon: 'link', command: 'photos.share' }, 'clock', 'account', 'gear',
  ],
};
const photos = { id: 'photos', name: 'Photos', icon: 'image', titleBar: photosBar };
const replay = { id: 'replay', name: 'Replay', icon: 'play', titleBar: { looksOnly: ['account', 'gear'] } as TitleBarManifest };
const model = (app: TitleBarInput['app'], width: number, more: Partial<TitleBarInput> = {}, win: Partial<TitleBarInput['window']> = {}) =>
  titleBarModel({ app, window: { width, address: `window:${app.id}`, ...win }, host, now, ...more });

// an app that says nothing
const m0 = model(plain, 1200);
check('an app that says nothing gets its logo and name on the left', same(ids(m0, 'left'), ['logo-name']) && m0.slots.left[0]!.text === 'Notes' && m0.slots.left[0]!.size === 'full');
check('…then the clock, the account icon and the gear on the right (and what the title bar had that works: pin)', same(ids(m0, 'right'), ['clock', 'account', 'gear', 'pin']) && same(ids(m0, 'middle'), []) && m0.slots.right[0]!.text === '18:05');
check('…the gear and the account icon run what the window gives them, at the address the gear always had', m0.slots.right[2]!.command === 'amberx.settings.open' && m0.slots.right[2]!.address === 'window:notes/button:settings' && m0.slots.right[1]!.command === 'amberx.account.open' && !m0.slots.right[1]!.looksOnly);
check('…it uses the default asset, and its title is its name', m0.asset === 'default' && titleBarAssetName(plain) === 'default' && m0.title === 'Notes' && m0.more.length === 0 && m0.moreButton === null);
check('one bar: the window\'s own three buttons are part of it, Close in the corner', same(m0.windowButtons.map((b) => b.id), ['close', 'minimize', 'maximize']) && m0.windowButtons[0]!.x < m0.slots.left[0]!.x && m0.windowButtons.every((b) => b.command?.startsWith('amberx.window.')));
check('nothing dead: a window with no settings and no account to open has no gear and no account icon', same(onBar(titleBarModel({ app: plain, window: { width: 1200 }, now })), ['logo-name', 'clock']));
check('an app names another title bar asset in its manifest, and gets what that one gives', (() => {
  const m = titleBarModel({ app: { ...plain, titleBar: { asset: 'quiet' } }, asset: { slots: { left: ['logo-name'], right: ['gear'] }, windowButtons: 'right' }, window: { width: 900 }, host, now });
  return m.asset === 'quiet' && same(onBar(m), ['logo-name', 'gear', 'pin']) && m.side === 'right';
})());

// two apps show different things
const m1 = model(photos, 1400, { values: { title: 'beach.jpg', sync: { text: 'Syncing', tone: 'warning' }, picked: 3, upload: { value: 42 } } });
check('two apps show different things: each its own slots', same(ids(m1, 'left'), ['logo-name', 'title']) && same(ids(m1, 'middle'), ['search']) && same(ids(m1, 'right'), ['sync', 'picked', 'upload', 'view', 'share', 'clock', 'account', 'gear', 'pin']) && !same(onBar(m1), onBar(m0)));
check('…with its own live values: a title, a status as a word with its tone, a count, progress', m1.slots.left[1]!.text === 'beach.jpg' && m1.slots.right[0]!.text === 'Syncing' && m1.slots.right[0]!.tone === 'warning' && m1.slots.right[0]!.label === 'Sync: Syncing' && m1.slots.right[1]!.count === 3 && m1.slots.right[1]!.label === '3 picked' && m1.slots.right[2]!.percent === 42 && m1.slots.right[2]!.text === '42%');
check('…until a value comes, a piece shows what the manifest gave it', model(photos, 1400).slots.left[1]!.text === 'No photo open' && model(photos, 1400).slots.right[0]!.text === 'Synced');
check('the window\'s current title is the name and the changing title', m1.title === 'Photos: beach.jpg' && titleBarTitleText(photos, { title: 'beach.jpg' }) === 'Photos: beach.jpg' && titleBarTitleText(photos, null) === 'Photos: No photo open' && titleBarTitleText(plain) === 'Notes' && windowTitleText('Plans', '  ') === 'Plans' && windowTitleText('Plans', 'Plans') === 'Plans');
check('every piece has its own slot, its own address and its own room: nothing overlaps', titleBarLayoutProblems(m1).length === 0 && new Set(titleBarBoxes(m1).map((b) => b.id)).size === titleBarBoxes(m1).length && new Set(TITLE_BAR_SLOTS.flatMap((s) => m1.slots[s].map((p) => p.address))).size === onBar(m1).length, titleBarLayoutProblems(m1));

// only for looks (Replay)
const m2 = model(replay, 1200);
const looks = m2.slots.right.filter((p) => p.looksOnly);
check('an app may say its account icon and gear are only for looks: they are drawn and run nothing', same(looks.map((p) => p.id), ['account', 'gear']) && looks.every((p) => !p.command) && same(ids(m2, 'right'), ['clock', 'account', 'gear', 'pin']));
check('…drawn even where the window has nothing for them to open', same(ids(titleBarModel({ app: replay, window: { width: 1200 }, now }), 'right'), ['clock', 'account', 'gear']));
check('…and only those two can be', titleBarManifestErrors({ looksOnly: ['clock'] }).some((e) => e.includes('looksOnly')) && titleBarOwnLayout({ looksOnly: ['account'] }).right.filter((p) => p.looksOnly).map((p) => p.id).join() === 'account');

// the manifest
check('a manifest\'s titleBar is checked in plain words', titleBarManifestErrors(photosBar).length === 0 && titleBarManifestErrors(undefined).length === 0
  && ['is no kind of piece', 'a button names the command', 'a menu lists its items', 'is in the bar twice', 'titleBar.top is no field', 'a widget names the banner widget', 'priority is a number from 1 to 9'].every((w) => titleBarManifestErrors({ top: [], left: ['rocket', { kind: 'button', label: 'Go' }, { kind: 'menu', label: 'M' }, 'clock', 'clock', { kind: 'widget' }, { kind: 'title', priority: 12 }] }).some((e) => e.includes(w))),
  titleBarManifestErrors({ top: [], left: ['rocket', { kind: 'button', label: 'Go' }, { kind: 'menu', label: 'M' }, 'clock', 'clock', { kind: 'widget' }, { kind: 'title', priority: 12 }] }));
check('a piece can be any banner widget the framework has, by its type and id', (() => {
  const m = model({ id: 'radio', name: 'Radio', titleBar: { left: ['logo-name'], right: [{ kind: 'widget', id: 'now-playing', widget: 'status:now-playing', label: 'Now playing', hint: { size: 'compact' } }] } }, 900, { values: { 'now-playing': 'Blue in Green' } });
  return m.slots.right[0]!.widget === 'status:now-playing' && m.slots.right[0]!.text === 'Blue in Green' && titleBarLayoutProblems(m).length === 0;
})());

/* ------------------------------------------------------------------ the window's buttons */

const left = model(photos, 1400, { buttons: 'left' });
const right = model(photos, 1400, { buttons: 'right' });
check('the window\'s buttons are on the side the person picked: left, Close first in the corner', left.side === 'left' && same(left.windowButtons.map((b) => b.id), ['close', 'minimize', 'maximize']) && Math.max(...left.windowButtons.map((b) => b.x + b.width)) < Math.min(...onBar(left).map((id) => titleBarBoxes(left).find((b) => b.id === id)!.x)));
check('…right: after everything else, Close last in the corner', right.side === 'right' && same(right.windowButtons.map((b) => b.id), ['maximize', 'minimize', 'close']) && Math.min(...right.windowButtons.map((b) => b.x)) > Math.max(...onBar(right).map((id) => { const b = titleBarBoxes(right).find((x) => x.id === id)!; return b.x + b.width; })) && right.windowButtons[2]!.x + right.windowButtons[2]!.width <= right.width);
check('…the pieces are the same on either side', same(onBar(left), onBar(right)) && titleBarLayoutProblems(left).length === 0 && titleBarLayoutProblems(right).length === 0);
check('a dialog is only closed; a tab is closed or minimized', same(model(plain, 700, {}, { placement: 'dialog' }).windowButtons.map((b) => b.id), ['close']) && same(model(plain, 700, {}, { placement: 'tab' }).windowButtons.map((b) => b.id), ['close', 'minimize']));

// a full-screen window
const full = model(photos, 1920, { buttons: 'right', values: { title: 'beach.jpg' } }, { fullScreen: true, maximized: true });
const floating = model(photos, 1920, { buttons: 'right', values: { title: 'beach.jpg' } });
check('a window that fills the whole screen shows the same banner, window buttons included', full.fullScreen && same(onBar(full), onBar(floating)) && same(full.windowButtons.map((b) => b.id), floating.windowButtons.map((b) => b.id)) && full.windowButtons.length === 3 && titleBarLayoutProblems(full).length === 0);
check('…its Maximize button says Restore, pressed', full.windowButtons[0]!.pressed === true && full.windowButtons[0]!.title === 'Restore' && floating.windowButtons[0]!.pressed === false && floating.windowButtons[0]!.title === 'Maximize');
const fullPhone = model(photos, 390, {}, { fullScreen: true });
check('…on a phone too', fullPhone.phone && fullPhone.windowButtons.length === 3 && titleBarLayoutProblems(fullPhone).length === 0);

/* ------------------------------------------------------------------ narrow windows and phones */

const wide = model(photos, 1400);
const laptop = model(photos, 760);
const narrow = model(photos, 520);
const phone = model(photos, 360);
check('on a very wide window everything is whole', onBar(wide).length === 12 && TITLE_BAR_SLOTS.every((s) => wide.slots[s].every((p) => p.size === 'full')) && wide.more.length === 0);
check('as a window narrows the pieces shrink first: small forms, the lowest priority first', laptop.slots.right.some((p) => p.size === 'compact') && onBar(laptop).includes('logo-name') && titleBarLayoutProblems(laptop).length === 0, { on: onBar(laptop), more: laptop.more.map((p) => p.id) });
check('…then they go into the More menu by their priority: the clock and progress leave before the gear, the name stays longest', narrow.more.length > 0 && narrow.moreButton !== null && narrow.more.every((p) => onBar(narrow).every((id) => (TITLE_BAR_SLOTS.flatMap((s) => narrow.slots[s]).find((x) => x.id === id)!.priority >= p.priority))) && narrow.more[0]!.id === 'clock' && onBar(narrow).includes('logo-name'), { on: onBar(narrow), more: narrow.more.map((p) => p.id) });
check('…the More menu lists what left, with what each shows now and what it runs', (() => {
  const items = titleBarMoreItems(model(photos, 360, { values: { picked: 7 } }));
  return items.some((i) => i.id === 'clock' && i.label === '18:05') && items.some((i) => i.id === 'picked' && i.label === '7 picked') && items.some((i) => i.id === 'share' && i.command === 'photos.share') && items.some((i) => i.id === 'gear' && i.command === 'amberx.settings.open');
})(), titleBarMoreItems(model(photos, 360, { values: { picked: 7 } })));
check('on a phone the window\'s buttons are all there, whole, a finger\'s size, and nothing is under them', phone.phone && phone.windowButtons.length === 3 && phone.windowButtons.every((b) => b.width >= TITLE_BAR_LIMITS.tapPx) && titleBarLayoutProblems(phone).length === 0 && phone.moreButton !== null && phone.moreButton.width >= TITLE_BAR_LIMITS.tapPx, { boxes: titleBarBoxes(phone), problems: titleBarLayoutProblems(phone) });
check('…nothing is lost: every piece is on the bar, in the menu, or was only for looks', [photos, replay, plain].every((app) => [300, 360, 520, 760].every((w) => { const m = model(app, w); return onBar(m).length + m.more.length + m.dropped.length === onBar(model(app, 3000)).length && m.dropped.every((id) => id === 'account' || id === 'gear' ? app === replay : false); })));
check('an asset may say what does not fit is left out instead: no More menu then', (() => { const m = model(photos, 360, { asset: { ...TITLE_BAR_DEFAULT, overflow: 'hide' } }); return m.moreButton === null && m.more.length === 0 && m.dropped.length > 0 && titleBarLayoutProblems(m).length === 0; })());
// every width, both sides, every kind of app: nothing overlaps, nothing is off the bar, the window's buttons whole
{
  const bad: string[] = [];
  let n = 0;
  for (const app of [plain, photos, replay]) for (const side of ['left', 'right'] as const) for (const placement of ['window', 'tab', 'dialog'] as const) {
    for (let w = 200; w <= 2600; w += w < 900 ? 7 : 53) {
      const m = model(app, w, { buttons: side, values: { title: 'A very long name of a photo that somebody took on a beach in the summer of 2026.jpg', picked: 12345, upload: 77 } }, { placement });
      n += 1;
      const p = titleBarLayoutProblems(m);
      const want = placement === 'dialog' ? 1 : placement === 'tab' ? 2 : 3;
      if (p.length || m.windowButtons.length !== want || m.windowButtons.some((b) => !b.command || b.width < (m.phone ? TITLE_BAR_LIMITS.tapPx : 1))) bad.push(`${app.id} ${side} ${placement} ${w}: ${p.join('; ') || 'window buttons'}`);
    }
  }
  check(`at every width from 200 to 2600 px (${n} bars: three apps, both sides, window, tab and dialog) nothing overlaps or is off the bar, and the window's buttons are never pushed off or covered`, bad.length === 0, bad.slice(0, 5));
}
check('a very long title is squeezed, never pushing anything off', (() => { const m = model(photos, 900, { values: { title: 'x'.repeat(400) } }); return titleBarLayoutProblems(m).length === 0 && m.slots.left[1]!.text.length === TITLE_BAR_LIMITS.text; })());
check(`a window under ${TITLE_BAR_PHONE_BELOW} px is taken for a phone's, unless the page says which it is`, model(plain, TITLE_BAR_PHONE_BELOW - 1).phone && !model(plain, TITLE_BAR_PHONE_BELOW).phone && !model(plain, 400, {}, { phone: false }).phone && model(plain, 400, {}, { phone: false }).windowButtons[0]!.width < TITLE_BAR_LIMITS.tapPx && titleBarLayoutProblems(model(photos, 400, {}, { phone: false })).length === 0 && model(plain, 900, {}, { phone: true }).windowButtons[0]!.width >= TITLE_BAR_LIMITS.tapPx);

/* ------------------------------------------------------------------ the skin's part: all 25 skins, light and dark */

const lib = json('libs/skins/library.json');
const presets: string[] = lib.skins.presets;
const assetFile = (t: string, id: string) => path.join(here, '..', 'assets', t, `${id}.json`);
const assets: LookAssets = (t, id) => (id && fs.existsSync(assetFile(t, id)) ? JSON.parse(fs.readFileSync(assetFile(t, id), 'utf8')) : null);
check('the skins library ships 25 skins', presets.length === 25, presets.length);
const titlePart = DESK_SKIN_PARTS.find((p: { id: string }) => p.id === 'titlebar')!;
const seen = { height: new Set<string>(), fill: new Set<string>(), name: new Set<string>(), shape: new Set<string>() };
for (const id of presets) {
  const skin = assets('skin', id) as any;
  const d = skin.data.desktop;
  const s = titleBarSkin(skin);
  check(`${id}: height, fill, name position and window buttons come from the skin's title bar and window buttons parts`, s.height === d.titlebar.height && s.fill === d.titlebar.fill && s.name === d.titlebar.name && s.buttons.shape === d.buttons.shape && s.buttons.hover === d.buttons.hover && s.weight === d.titlebar.weight && s.font === d.titlebar.font, s);
  seen.height.add(s.height); seen.fill.add(s.fill); seen.name.add(s.name); seen.shape.add(s.buttons.shape);
  const m = model(photos, 1400, { skin, buttons: 'right' });
  const framework = model(photos, 1400, { buttons: 'right' });
  check(`${id}: the bar is as tall as the skin says, and the name sits where it says`, m.skin.height === d.titlebar.height && Math.abs(m.height - Math.round(28 * TITLE_BAR_HEIGHT_SCALE[s.height] + 8)) <= 1 && (d.titlebar.name === 'center' ? m.slots.middle[0]?.id === 'logo-name' && !ids(m, 'left').includes('logo-name') : m.slots.left[0]?.id === 'logo-name') && (s.height === 'standard' || m.height !== framework.height));
  const widths = [320, 390, 600, 820, 1280, 1920].map((w) => titleBarLayoutProblems(model(photos, w, { skin, buttons: 'left' })).concat(titleBarLayoutProblems(model(plain, w, { skin, buttons: 'right' }))));
  check(`${id}: from a phone to a very wide window nothing overlaps and the window's buttons are whole`, widths.every((p) => p.length === 0), widths.flat().slice(0, 3));
  // light and dark: the bar sets no colour of its own, so it reads wherever the skin's title bar part reads (the skins check)
  const look = shellLook(assets, null, id);
  const themes = { light: assets('color-theme', look.themes.light), dark: assets('color-theme', look.themes.dark) };
  const problems = deskSkinProblems(skin, { themes: themes as never, strict: true });
  check(`${id}: light and dark, the title bar's name and the window buttons read on the bar's fill (the skins check passes)`, !!themes.light && !!themes.dark && problems.length === 0, problems);
}
check('the 25 skins really differ in the bar: more than one height, fill, name position and button shape', seen.height.size > 1 && seen.fill.size > 2 && seen.name.size === 2 && seen.shape.size > 3, { h: [...seen.height], f: [...seen.fill], n: [...seen.name], b: [...seen.shape] });
check('every choice of the skin\'s title bar part is one the bar knows', titlePart.fields.height!.every((h: string) => h in TITLE_BAR_HEIGHT_SCALE) && same(titlePart.fields.name, ['start', 'center']));
check('no skin (the framework\'s own) is the first choice of each', same(titleBarSkin(null), { height: 'standard', fill: 'surface2', name: 'start', weight: 'strong', divider: 'line', inactive: 'dim', font: 'ui', case: 'asis', buttons: { shape: 'lights', hover: 'tint' } }));
const src = fs.readFileSync(path.join(here, 'desktop-titlebar.ts'), 'utf8');
check('the piece sets no colour and no size of its own (the look is the skin\'s tokens, in the page\'s stylesheet)', !/#[0-9a-f]{3,8}\b/i.test(src.replace(/`[^`]*`/g, '')) && !/rgb\(|hsl\(|--fx-/.test(src) && (src.match(/setProperty\(/g) ?? []).length === 2);
check('…and draws only the framework\'s own controls: no drop-down, picker or question of the browser\'s', !/createElement\('select'|<select|datalist|alert\(|confirm\(|prompt\(/.test(src) && /fx-iconbtn/.test(src) && /fx-btn fx-btn--quiet/.test(src) && /fx-chip/.test(src) && /fx-input/.test(src));
if (!(globalThis as any).process.env.AXF_TITLEBAR_QUICK) {
  const run = cp.spawnSync('npx', ['-y', 'tsx', path.join(here, '..', 'spec', 'check-skins-library.mts')], { encoding: 'utf8', cwd: path.join(here, '..', '..') });
  check('all 25 skins still pass the skins check (framework/spec/check-skins-library.mts)', run.status === 0 && /✓ skins library \(desk-skin@1\): \d+ checks, 25 presets/.test(run.stdout), `${run.stdout}${run.stderr}`.slice(-600));
}

/* ------------------------------------------------------------------ the person's own edits */

const ownLayout = titleBarOwnLayout(photosBar);
let edits: TitleBarEdits = {};
edits = withTitleBarEdit(edits, 'photos', { op: 'hide', id: 'clock' });
edits = withTitleBarEdit(edits, 'photos', { op: 'remove', id: 'share' });
edits = withTitleBarEdit(edits, 'photos', { op: 'add', slot: 'right', before: 'sync', piece: { kind: 'button', id: 'print', label: 'Print', icon: 'file', command: 'photos.print' } });
edits = withTitleBarEdit(edits, 'photos', { op: 'move', id: 'search', slot: 'left' });
edits = withTitleBarEdit(edits, 'photos', { op: 'move', id: 'gear', before: 'account' });
const mine = model(photos, 1600, { edits: edits.photos });
check('the person\'s own edits: hide, take off, add, and reorder, over the app\'s own', !onBar(mine).includes('clock') && mine.hidden.includes('clock') && !onBar(mine).includes('share') && same(ids(mine, 'left'), ['logo-name', 'title', 'search']) && same(ids(mine, 'right'), ['print', 'sync', 'picked', 'upload', 'view', 'gear', 'account', 'pin']) && mine.slots.right[0]!.from === 'person' && mine.slots.right[0]!.command === 'photos.print', { l: ids(mine, 'left'), r: ids(mine, 'right') });
check('…they are one app\'s: another app\'s bar is as it was', same(onBar(model(plain, 1200, { edits: edits.notes })), onBar(m0)) && titleBarEdited(edits, 'photos') && !titleBarEdited(edits, 'notes'));
const reloaded = normalizeTitleBarEdits(JSON.parse(JSON.stringify(edits)));
check('…they stay after a reload: what is kept reads back the same', same(reloaded, edits) && same(onBar(model(photos, 1600, { edits: reloaded.photos })), onBar(mine)));
check('…what is kept is only edits: anything else is dropped', same(normalizeTitleBarEdits({ photos: [{ op: 'explode' }, { op: 'hide', id: 'BAD ID' }, { op: 'add', slot: 'top', piece: 'clock' }, { op: 'add', slot: 'left', piece: 'rocket' }, { op: 'show', id: 'clock' }], 'Not An App': [{ op: 'hide', id: 'clock' }] }), { photos: [{ op: 'show', id: 'clock' }] }));
check('…show takes a hide back', (() => { const e = withTitleBarEdit(withTitleBarEdit({}, 'photos', { op: 'hide', id: 'clock' }), 'photos', { op: 'show', id: 'clock' }); return !titleBarEdited(e, 'photos') && onBar(model(photos, 1600, { edits: e.photos })).includes('clock'); })());
check('…an edit that names a piece the app no longer has does nothing, and the rest still hold', (() => { const l = mergeTitleBarEdits(ownLayout, [{ op: 'hide', id: 'gone' }, { op: 'move', id: 'gone', slot: 'left' }, { op: 'hide', id: 'clock' }]); return l.right.find((p) => p.id === 'clock')?.hidden === true && TITLE_BAR_SLOTS.reduce((n, s) => n + l[s].length, 0) === 11; })());
check('…the app\'s own is never changed by them', same(ownLayout, titleBarOwnLayout(photosBar)));
const back = withoutTitleBarEdits(edits, 'photos');
check('back to the app\'s own: the person\'s edits of that app are gone, and its bar is the app\'s again', !titleBarEdited(back, 'photos') && same(onBar(model(photos, 1600, { edits: back.photos })), onBar(model(photos, 1600))) && same(withoutTitleBarEdits({ ...edits, notes: [{ op: 'hide', id: 'clock' }] }, 'photos'), { notes: [{ op: 'hide', id: 'clock' }] }));
check('the window\'s own buttons cannot be edited away: they are not pieces', (() => { const m = model(photos, 1600, { edits: [{ op: 'remove', id: 'close' }, { op: 'hide', id: 'minimize' }, { op: 'add', slot: 'left', piece: { kind: 'button', id: 'close', label: 'X', command: 'x' } }] }); return m.windowButtons.length === 3 && !onBar(m).includes('close'); })());
check('the name sits where the skin says unless the person moved it', (() => { const coral = assets('skin', 'coral'); return model(photos, 1400, { skin: coral }).slots.middle[0]!.id === 'logo-name' && model(photos, 1400, { skin: coral, edits: [{ op: 'move', id: 'logo-name', slot: 'left', before: 'title' }] }).slots.left[0]!.id === 'logo-name'; })());

/* ------------------------------------------------------------------ drawn, and updated in place (a stand-in document) */

{
  const doc = new FakeDoc();
  const ran: Array<{ command: string; args: Record<string, unknown>; id: string }> = [];
  const typed: string[] = [];
  let menu = null as { id: string; node: FakeNode; items: () => TitleBarMenuItem[]; closed: () => void } | null;
  const on: TitleBarHandlers = {
    run: (command, args, from) => { ran.push({ command, args, id: from.id }); },
    // the page's own menu: a list under the button; here a node in the page that is there while the menu is open
    menu: (mn) => { const node = doc.createElement('div'); node.setAttribute('role', 'menu'); doc.body.append(node); menu = { id: mn.id, node, items: mn.items, closed: mn.closed }; },
    search: (text) => { typed.push(text); },
    icon: (name) => { const n = doc.createElement('svg'); n.setAttribute('data-icon', name); return n; },
  };
  const closeMenu = () => { if (menu) { doc.body.removeChild(menu.node); menu.closed(); menu = null; } };
  const input = (values: TitleBarInput['values'], width = 1500, more: Partial<TitleBarInput> = {}) => model(photos, width, { values, buttons: 'right', ...more });
  const bar = drawTitleBar(doc, input({ title: 'beach.jpg', picked: 1, upload: 10 }), on) as FakeNode;
  doc.body.append(bar);

  check('one bar is drawn: a header with the three slots and the window\'s buttons, Close last on the right', bar.tag === 'header' && /fx-window__title/.test(bar.className) && same(bar.kids.map((k) => k.attrs.get('data-axf-titlebar-slot') ?? k.className), ['left', 'middle', 'right', 'amberx-lights']) && same(drawnOrder(bar).slice(-3), ['maximize', 'minimize', 'close']) && bar.attrs.get('data-amberx-buttons') === 'right');
  check('…every piece in its slot, in order, with its address', same(drawnOrder(bar), ['logo-name', 'title', 'search', 'sync', 'picked', 'upload', 'view', 'share', 'clock', 'account', 'gear', 'pin', 'maximize', 'minimize', 'close']) && piece(bar, 'gear')!.attrs.get('data-axf-target') === 'window:photos/button:settings' && piece(bar, 'share')!.attrs.get('data-axf-command') === 'photos.share');
  check('…from the framework\'s own controls, each named for a screen reader', piece(bar, 'gear')!.tag === 'button' && piece(bar, 'gear')!.className === 'fx-iconbtn' && piece(bar, 'gear')!.attrs.get('aria-label') === 'Open settings' && piece(bar, 'share')!.className === 'fx-btn fx-btn--quiet' && /fx-chip--success/.test(piece(bar, 'sync')!.className) && piece(bar, 'sync')!.textContent === 'Synced' && piece(bar, 'upload')!.attrs.get('role') === 'progressbar' && piece(bar, 'upload')!.attrs.get('aria-valuenow') === '10' && bar.find('data-axf-window-button', 'close')!.attrs.get('aria-label') === 'Close Photos' && bar.find('role', 'group')!.attrs.get('aria-label') === 'Window');
  check('it still closes, minimizes and maximizes like a title bar: each button runs the window\'s command', (() => { for (const b of ['close', 'minimize', 'maximize']) bar.find('data-axf-window-button', b)!.click(); return same(ran.splice(0).map((r) => r.command), ['amberx.window.close', 'amberx.window.minimize', 'amberx.window.maximize']); })());
  check('…and it still drags: the bar says so, and every button on it says it is not a handle', bar.attrs.has('data-axf-titlebar-drag') && ['gear', 'share', 'view', 'pin'].every((id) => piece(bar, id)!.attrs.has('data-axf-nodrag')) && bar.find('data-axf-window-button', 'close')!.attrs.has('data-axf-nodrag'));
  check('the buttons the title bar had that work keep working: settings and pin', (() => { piece(bar, 'gear')!.click(); piece(bar, 'pin')!.click(); piece(bar, 'share')!.click(); piece(bar, 'account')!.click(); return same(ran.splice(0), [{ command: 'amberx.settings.open', args: { app: 'x' }, id: 'gear' }, { command: 'amberx.pin', args: { app: 'x' }, id: 'pin' }, { command: 'photos.share', args: {}, id: 'share' }, { command: 'amberx.account.open', args: {}, id: 'account' }]); })());

  // a live value changes while a menu is open: the menu stays open
  const view = piece(bar, 'view')!;
  view.click();
  check('a menu opens under its button, with the app\'s items', menu !== null && menu!.id === 'view' && view.attrs.get('aria-expanded') === 'true' && same(menu!.items().map((i) => i.id), ['grid', 'list']) && menu!.node.connected);
  const nodesBefore = new Map(['logo-name', 'title', 'search', 'sync', 'picked', 'upload', 'view', 'share', 'clock', 'account', 'gear', 'pin'].map((id) => [id, piece(bar, id)!]));
  const openMenuNode = menu!.node;
  const r1 = updateTitleBar(bar, input({ title: 'sunset.jpg', picked: 2, upload: 55, sync: { text: 'Syncing', tone: 'warning' } }, 1500, { now: { ...now, minute: 6 } }));
  check('a live value changes in the title bar while a menu is open: the new values show', r1.ok && piece(bar, 'title')!.textContent === 'sunset.jpg' && piece(bar, 'picked')!.textContent === '2' && piece(bar, 'upload')!.attrs.get('aria-valuenow') === '55' && piece(bar, 'upload')!.textContent === '55%' && piece(bar, 'sync')!.textContent === 'Syncing' && /fx-chip--warning/.test(piece(bar, 'sync')!.className) && piece(bar, 'clock')!.textContent === '18:06' && bar.attrs.get('aria-label') === 'Photos: sunset.jpg' && titleBarOf(bar)!.title === 'Photos: sunset.jpg');
  check('…and the menu stays open: no node was made again, its button is the same one and still says it is open', r1.remade.length === 0 && [...nodesBefore].every(([id, n]) => piece(bar, id) === n && n.connected) && menu !== null && menu!.node === openMenuNode && openMenuNode.connected && view.attrs.get('aria-expanded') === 'true');
  check('…a value that did not change is not written again', (() => { const t = piece(bar, 'title')!; const w = t.writes; updateTitleBar(bar, input({ title: 'sunset.jpg', picked: 2, upload: 55, sync: { text: 'Syncing', tone: 'warning' } }, 1500, { now: { ...now, minute: 6 } })); return t.writes === w; })());
  check('…the open menu reads its items fresh, so what an app changed in it shows', (() => { updateTitleBar(bar, input({ title: 'sunset.jpg', view: { items: [{ id: 'grid', label: 'Grid' }, { id: 'list', label: 'List' }, { id: 'map', label: 'Map' }] } })); return same(menu!.items().map((i) => i.id), ['grid', 'list', 'map']) && view.attrs.get('aria-expanded') === 'true'; })());
  closeMenu();
  check('…closing it says so on its button, and it opens again', view.attrs.get('aria-expanded') === 'false' && (() => { view.click(); const ok = menu !== null; closeMenu(); return ok; })());

  // the cursor stays in the search box
  const box = piece(bar, 'search')!.kids[0]!;
  box.type('bea');
  check('what is typed in the search box goes to the app', box.tag === 'input' && box.className === 'fx-input fx-input--sm' && same(typed, ['bea']) && box.attrs.get('aria-label') === 'Search photos');
  const r2 = updateTitleBar(bar, input({ title: 'beach-2.jpg', picked: 9, upload: 99 }));
  check('a live value changes while the cursor is in the search box: the cursor stays, and so does what was typed', r2.remade.length === 0 && doc.activeElement === box && box.value === 'bea' && piece(bar, 'search')!.kids[0] === box && piece(bar, 'title')!.textContent === 'beach-2.jpg');
  check('…an app\'s own text for the box never lands under the cursor', (() => { updateTitleBar(bar, input({ search: 'sunsets' })); const kept = box.value === 'bea'; doc.activeElement = null; updateTitleBar(bar, input({ search: 'sunsets' })); return kept && box.value === 'sunsets'; })());

  // a button's state is live too
  updateTitleBar(bar, input({ title: 'beach-2.jpg' }, 1500, { host: { ...host, extras: [{ kind: 'button', id: 'pin', label: 'Unpin from the dock', icon: 'star', command: 'amberx.unpin', args: { app: 'x' }, priority: 3 }] }, values: { title: 'beach-2.jpg', share: { pressed: true } } }));
  check('a button\'s own state changes in place: pin becomes unpin on the same button, pressed is said', piece(bar, 'pin') === nodesBefore.get('pin') && piece(bar, 'pin')!.attrs.get('aria-label') === 'Unpin from the dock' && (() => { piece(bar, 'pin')!.click(); return ran.splice(0)[0]?.command === 'amberx.unpin'; })() && piece(bar, 'share')!.attrs.get('aria-pressed') === 'true' && / is-active/.test(piece(bar, 'share')!.className));

  // a narrower window: pieces leave for the More menu, the rest keep their nodes
  view.click();
  const r3 = updateTitleBar(bar, input({ title: 'beach-2.jpg', picked: 9 }, 520));
  const m520 = titleBarOf(bar)!;
  check('the window is made narrow: what does not fit goes into More, what stays keeps its node', r3.ok && r3.remade.length > 0 && piece(bar, TITLE_BAR_MORE) !== undefined && piece(bar, 'logo-name') === nodesBefore.get('logo-name') && same(drawnOrder(bar).filter((id) => !['close', 'minimize', 'maximize', TITLE_BAR_MORE].includes(id)), onBar(m520)) && same(drawnOrder(bar).slice(-4), [TITLE_BAR_MORE, 'maximize', 'minimize', 'close']), drawnOrder(bar));
  closeMenu();
  piece(bar, TITLE_BAR_MORE)!.click();
  check('…the More menu opens with what left, and a value that changes while it is open shows in it', menu !== null && menu!.id === TITLE_BAR_MORE && menu!.items().some((i) => i.id === 'picked' && i.label === '9 picked') && (() => { const r = updateTitleBar(bar, input({ title: 'beach-2.jpg', picked: 10 }, 520)); return r.remade.length === 0 && menu!.items().some((i) => i.label === '10 picked') && piece(bar, TITLE_BAR_MORE)!.attrs.get('aria-expanded') === 'true' && menu!.node.connected; })(), menu ? menu.items() : null);
  closeMenu();
  updateTitleBar(bar, input({ title: 'beach-2.jpg', picked: 10 }, 1500));
  check('…wide again, everything is back on the bar and More is gone', piece(bar, TITLE_BAR_MORE) === undefined && same(drawnOrder(bar).slice(0, 12), ['logo-name', 'title', 'search', 'sync', 'picked', 'upload', 'view', 'share', 'clock', 'account', 'gear', 'pin']));

  // the side the person picked, changed while it is open
  updateTitleBar(bar, model(photos, 1500, { buttons: 'left', values: { title: 'beach-2.jpg' } }));
  check('the person moves the window\'s buttons to the left: they lead the bar, Close first, and still work', same(drawnOrder(bar).slice(0, 3), ['close', 'minimize', 'maximize']) && bar.attrs.get('data-amberx-buttons') === 'left' && bar.kids[0]!.className === 'amberx-lights' && (() => { bar.find('data-axf-window-button', 'close')!.click(); return ran.splice(0)[0]?.command === 'amberx.window.close'; })() && piece(bar, 'title') === nodesBefore.get('title'));

  // only for looks, drawn
  const rb = drawTitleBar(doc, model(replay, 1200), on) as FakeNode;
  const before = ran.length;
  piece(rb, 'gear')!.click(); piece(rb, 'account')!.click();
  check('only-for-looks account icon and gear are drawn, are not buttons, and a press does nothing', piece(rb, 'gear')!.tag === 'span' && piece(rb, 'account')!.tag === 'span' && piece(rb, 'gear')!.attrs.has('data-axf-looks-only') && piece(rb, 'gear')!.attrs.get('aria-hidden') === 'true' && !piece(rb, 'gear')!.attrs.has('data-axf-command') && ran.length === before && piece(rb, 'gear')!.kids[0]!.attrs.get('data-icon') === 'settings');
  check('…where an app without that line has real ones', piece(drawTitleBar(doc, model(plain, 1200), on), 'gear')!.tag === 'button');

  // two apps, two bars
  const nb = drawTitleBar(doc, model(plain, 1200), on);
  check('two apps drawn side by side show different things, each from the same one piece', !same(drawnOrder(nb), drawnOrder(bar)) && same(drawnOrder(nb), ['close', 'minimize', 'maximize', 'logo-name', 'clock', 'account', 'gear', 'pin']) && piece(nb, 'logo-name')!.textContent === 'Notes' && piece(bar, 'logo-name')!.textContent === 'Photos');
  check('a node this piece did not draw is not updated', updateTitleBar(doc.createElement('header'), model(plain, 1200)).ok === false);
}

console.log(`desktop-titlebar: ${passed} passed, ${failed} failed`);
if (failed) (globalThis as any).process.exit(1);
}
main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
