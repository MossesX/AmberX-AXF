/**
 * amberx-edit@1: edit mode on the AmberX shell. Flip it on, tap any piece of a screen and change it right there.
 *
 * With edit mode on, every piece of an open app's screen can be tapped (or named by voice) and changed where it is:
 *
 *   a menu of the menu bar     move it left or right, rename it, hide it
 *   an item of a menu          move it up or down, rename it, hide it
 *   a section of the nav       make it collapse, move it up or down, rename it
 *   an entry of the nav        move it up or down, rename it, hide it
 *   the layout (the screen)    put the navigation on the left, the right or the top; show or hide the menu bar
 *   a section of a screen      make it collapse (the app's settings sections today)
 *
 * The change shows at once: the next thing the shell says about the app (`views`) already has it. Nothing is built.
 *
 * Every change is saved as an asset change: an asset@1 document of the framework's own types, in the app's part of the
 * store on axHub (`apps/<app id>`, one row in Postgres, `EDIT_DOC`) and nowhere else:
 *
 *   layout     `default-<app>-layout`       where the nav is, whether the menu bar shows
 *   app-menu   `default-<app>-appmenu`      the order, names and hidden parts of the app's menus
 *   nav-menu   `default-<app>-nav`          the order, names, collapsed sections and hidden entries of its nav
 *   container  `default-<app>-<section>`    a section that collapses
 *
 * Only what was changed is in them, so an app that gains a menu item later still shows it. Every one passes the
 * framework's asset validator before it is saved. A piece put back as it was has no asset; an app with no change has
 * no row. Uninstalling the app removes its row (`leftovers` says what stayed).
 *
 * Every tweak is also logged as its own change (`amberx-edit-change@1`): one row per tweak in the app's `changes`
 * table in the same part of Postgres (`apps/<app id>`, `tables/changes/<id>.json`), saying what changed (the piece,
 * the change, how it was and how it is), on which screen, and when. A press that changes nothing logs nothing. The
 * log is read with `amberx.edit.changes` (latest first) and goes with the app when it is uninstalled.
 *
 * Everything is a command of the shell (`amberx.edit.*`) with an address and spoken phrases, so it works by voice,
 * REST and MCP the same way it works by a tap. A command that names no app means the app on top; one that names no
 * piece means the piece picked. Whether edit mode is on and which piece is picked is the running shell's, like its
 * windows.
 *
 * Pure: no DOM, no React, no file system. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { appMenuId, appNavId, type AppMenu, type AppNav, type AppNavSection, type AppRegistry } from './amberx-apps';
import { DESKTOP_ADDRESS, DOCK_ADDRESS, findApp, windowAddress } from './amberx-desktop';
import { appSettingsOwner, settingsAddress, type AppSettings } from './amberx-settings';
import { ShellError, type AmberxShell, type ShellApp, type ShellCommandSpec, type ShellContext, type ShellStore, type ShellStoreSource } from './amberx-shell';
import { validateAsset } from './validate';

export const EDIT_FRAME = 'amberx-edit@1';
/** Where an app's asset changes are kept, relative to its part of the store on axHub (`apps/<app id>`). */
export const EDIT_DOC = 'assets.json';
/** The shell's commands for edit mode (registered as `amberx.<id>`). */
export const EDIT_COMMANDS = Object.freeze({
  on: 'edit.on', off: 'edit.off', pick: 'edit.pick', pieces: 'edit.pieces', collapse: 'edit.collapse', expand: 'edit.expand',
  earlier: 'edit.earlier', later: 'edit.later', rename: 'edit.rename', hide: 'edit.hide', show: 'edit.show',
  nav: 'edit.nav', menubar: 'edit.menubar', reset: 'edit.reset', resetAll: 'edit.reset-all', changes: 'edit.changes',
} as const);
/** One logged tweak: its own row in the app's `changes` table on axHub. */
export const EDIT_CHANGE_FRAME = 'amberx-edit-change@1';
/** The table an app's tweaks are logged in, in its part of the store (`apps/<app id>`). */
export const EDIT_CHANGES_TABLE = 'changes';
const CHANGES_PREFIX = `tables/${EDIT_CHANGES_TABLE}/`;
/** Where one logged tweak is kept, relative to the app's part of the store. */
export const editChangePath = (id: string) => `${CHANGES_PREFIX}${id}.json`;
/** How many changes `amberx.edit.changes` answers when no number is asked for, and the most it answers. */
export const EDIT_CHANGES_LIMIT = 50;
export const EDIT_CHANGES_MAX = 500;
/** The tweaks that are logged (the edit commands that change something). */
export const EDIT_CHANGE_KINDS = Object.freeze(['collapse', 'expand', 'earlier', 'later', 'rename', 'hide', 'show', 'nav', 'menubar', 'reset', 'reset-all'] as const);
export type EditChangeKind = (typeof EDIT_CHANGE_KINDS)[number];
/** The event told when an app's screen was edited (`amberx.app.edited`: `{ app, assets }`). */
export const EDIT_EVENT = 'app.edited';
/** Where an app's nav may sit (the layout asset's own `nav` values). */
export const NAV_SIDES = Object.freeze(['left', 'right', 'top'] as const);
export type NavSide = (typeof NAV_SIDES)[number];
/** The layout of an app's window until it is edited: the nav on the left, the menu bar showing, nothing else. */
export const APP_LAYOUT = Object.freeze({
  nav: 'left' as NavSide, navWidth: 224, showMenubar: true, showToolbar: false, toolbarPosition: 'top', showStatusbar: false,
  inspector: 'none', inspectorWidth: 0, contentMaxWidth: 920,
});
/** The container a section is until it is edited; one made to collapse is this with `collapsible` and `collapsed` on. */
export const APP_CONTAINER = Object.freeze({ variant: 'card', header: 'plain', padding: 'md', elevation: 1, collapsible: false });
/** Words that confirm a reset of every edit when said in front of it ("confirm reset the edits"). */
export const EDIT_CONFIRM_WORDS = Object.freeze(['confirm', 'yes', 'really'] as const);
export const EDIT_LABEL_MAX = 64;

/** console-control@1 addresses: the button that flips edit mode, an app's edit bar and a button of it, its layout. */
export const EDIT_TOGGLE_ADDRESS = `${DOCK_ADDRESS}/button:edit-mode`;
export const editBarAddress = (appId: string) => `${windowAddress(appId)}/toolbar:edit`;
export const editButtonAddress = (appId: string, button: string) => `${editBarAddress(appId)}/button:${button}`;
export const layoutAddress = (appId: string) => `${windowAddress(appId)}/function:layout`;
export const editAssetIds = (appId: string) => Object.freeze({
  layout: `default-${appId}-layout`, menu: appMenuId(appId), nav: appNavId(appId), container: (key: string) => `default-${appId}-${key}`,
});

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x';
const command = (id: string) => `amberx.${id}`;

/* ================================================================== types */

/** What was changed on one piece of a list (a menu, a nav section, or an item of one). Only what differs is set. */
export interface PieceEdit { id: string; label?: string; hidden?: boolean; /** set only where it differs from how the app ships it */ collapsed?: boolean; items?: PieceEdit[] }

/** Everything changed on one app's screens. */
export interface AppEdits {
  layout: { nav?: NavSide; showMenubar?: boolean };
  /** the app menu: its menus in their edited order, each with its items */
  menus: PieceEdit[];
  /** the nav: its sections in their edited order, each with its entries */
  nav: PieceEdit[];
  /** the sections made to collapse, by key (`settings-<section id>`) */
  containers: string[];
  /** the sections that ship collapsed and were opened again, by key; not there when there is none */
  opened?: string[];
}

/** An asset change as it is saved: an asset@1 document of one of the framework's types. */
export interface EditAsset { $axf: 'asset@1'; type: 'layout' | 'app-menu' | 'nav-menu' | 'container'; id: string; name: string; version: string; description: string; tags: string[]; data: Record<string, unknown> }

export type EditPieceKind = 'menu' | 'menu-item' | 'nav-section' | 'nav-item' | 'layout' | 'section';

/** Something on the edit bar that is pressed: the registered command it runs, and where it is addressed. */
export interface EditAction {
  id: string; label: string; hint?: string; command: string; args: Record<string, unknown>; address: string;
  /** a choice that is the one in force */
  on?: boolean;
  /** it takes typed words (a new name), sent as `args[input.arg]`; `value` is what is there now */
  input?: { arg: string; label: string; value: string };
  /** set on a press that removes something: what to ask first; the press is sent again with `confirm: true` */
  confirm?: string;
}

export interface EditPiece {
  /** `menu:<id>`, `menu-item:<menu>/<id>`, `nav-section:<id>`, `nav-item:<section>/<id>`, `layout`, `section:<id>` */
  id: string;
  kind: EditPieceKind;
  /** what it reads on screen now */
  label: string;
  /** what it is called on the edit bar and by voice: "Tools section", "Window menu" */
  name: string;
  /** console-control@1 address of the piece on screen */
  address: string;
  /** the asset a change to it is saved in */
  asset: { type: EditAsset['type']; id: string };
  hidden: boolean;
  collapsed: boolean;
  /** it differs from how the app shipped it */
  changed: boolean;
  /** the changes that work on this piece, and only those */
  actions: EditAction[];
}

export interface EditedNavItem { id: string; label: string; icon?: string; command: string; address: string; plugin: string; piece: string }
export interface EditedNavSection { id: string; label?: string; items: EditedNavItem[]; collapsed: boolean; piece: string }
export interface EditedNav extends Omit<AppNav, 'sections'> { sections: EditedNavSection[] }

export interface EditBar {
  address: string;
  /** "Edit mode", or "Editing: <piece>" */
  title: string;
  hint: string;
  /** the picked piece's changes */
  actions: EditAction[];
  /** a "Show …" for every hidden piece: what is hidden cannot be tapped */
  hidden: EditAction[];
  /** put every piece of the app back as it shipped; there only when something was changed */
  resetAll?: EditAction;
  done: EditAction;
}

/** One app's screen as edited, and (edit mode on) what can be tapped and changed on it. */
export interface AppEditView {
  $axf: typeof EDIT_FRAME;
  app: string;
  /** something of this app is edited */
  changed: boolean;
  layout: { nav: NavSide; showMenubar: boolean; address: string; piece: string };
  /** the app's nav and app menu as edited (null where the app has none) */
  nav: EditedNav | null;
  menu: AppMenu | null;
  /** piece id of every menu and menu item drawn, by its address */
  menuPieces: Record<string, string>;
  /** the sections made to collapse: section id → its piece id */
  sections: Record<string, { piece: string; collapsed: boolean; address: string }>;
  /** every piece, the hidden ones too; empty while edit mode is off */
  pieces: EditPiece[];
  picked: string | null;
  /** the edit bar; null while edit mode is off */
  bar: EditBar | null;
}

export interface EditViews {
  $axf: typeof EDIT_FRAME;
  on: boolean;
  /** the button that flips edit mode */
  toggle: EditAction;
  picked: { app: string; piece: string } | null;
  apps: Record<string, AppEditView>;
}

/** What an app's screens are before any edit: what the app registry and the settings made of its manifest. */
export interface EditBase {
  nav: (Omit<AppNav, 'sections'> & { sections: Array<AppNavSection & { /** it ships collapsed */ collapsed?: boolean }> }) | null;
  menu: AppMenu | null;
  sections: Array<{ id: string; label: string }>;
  /** where the nav sits and whether the menu bar shows as the app ships (none = `APP_LAYOUT`) */
  layout?: { nav: NavSide; showMenubar: boolean };
  /** the sections that ship collapsed, by key */
  collapsed?: string[];
}

export interface EditLeftovers {
  id: string; clean: boolean; picked: boolean;
  /** a row still saved (null = no store here to hold one) */
  saved: boolean | null;
  /** logged changes still saved (null = no store here to hold any) */
  changes: number | null;
}

/** How a piece stood before or after a tweak: only what a tweak can change. */
export interface EditPieceState { label?: string; hidden?: boolean; collapsed?: boolean; /** where it stands among its siblings, from 1 */ position?: number; nav?: NavSide; showMenubar?: boolean }

/** The layout an app ships with: its own (tweaks that were landed), else the framework's. */
export const shippedLayout = (base?: Pick<EditBase, 'layout'> | null): { nav: NavSide; showMenubar: boolean } => base?.layout ?? { nav: APP_LAYOUT.nav, showMenubar: APP_LAYOUT.showMenubar };

/** One logged tweak: what changed, on which screen, when. */
export interface EditChange {
  $axf: typeof EDIT_CHANGE_FRAME;
  /** the row's id: sorts in the order the tweaks were made */
  id: string;
  /** when, ISO 8601 (UTC) */
  at: string;
  app: string;
  /** the screen the piece is on: the app's own screen, or its settings */
  screen: { id: 'app' | 'settings'; label: string; address: string };
  /** the piece that was changed; null for a reset of every edit */
  piece: { id: string; kind: EditPieceKind; name: string; address: string } | null;
  change: EditChangeKind;
  /** in plain words: "Renamed Tools section to Utilities" */
  summary: string;
  from: EditPieceState | null;
  to: EditPieceState | null;
  /** the asset changes this tweak wrote or removed */
  assets: Array<{ type: EditAsset['type']; id: string; saved: boolean }>;
}

export interface AppEdit {
  readonly frame: typeof EDIT_FRAME;
  /** whether edit mode is on */
  on(): boolean;
  /** an app's edits as saved on axHub; an app never edited has none */
  edits(appId: string): Promise<AppEdits>;
  /** the asset changes saved for an app */
  assets(appId: string): Promise<EditAsset[]>;
  /** what an app's screens are before any edit here (`raw`: before the landed tweaks too), or null for no such app */
  base(appId: string, o?: { raw?: boolean }): Promise<EditBase | null>;
  /** the landed tweaks an app ships with: asset changes that came in with the image, never from the store */
  landed(appId: string): EditAsset[];
  /** one app's screen as edited, or null for something that is not an installed app */
  view(appId: string): Promise<AppEditView | null>;
  /** every open app's screen as edited, as a port draws it */
  views(windows: ReadonlyArray<{ app: string; pinned?: boolean; maximized?: boolean }>): Promise<EditViews>;
  /** an app's logged tweaks, latest first (`limit`: the latest so many; none given = all of them) */
  changes(appId: string, limit?: number): Promise<EditChange[]>;
  leftovers(appId: string): Promise<EditLeftovers>;
  /** resolves once nothing is being removed in the background */
  idle(): Promise<void>;
  /** stop listening to the shell */
  dispose(): void;
}

/* ================================================================== edits (pure) */

export const emptyEdits = (): AppEdits => ({ layout: {}, menus: [], nav: [], containers: [] });
export const editsEmpty = (e: AppEdits): boolean => e.layout.nav === undefined && e.layout.showMenubar === undefined && !e.menus.length && !e.nav.length && !e.containers.length && !e.opened?.length;

const cleanEdit = (e: PieceEdit): PieceEdit => ({
  id: e.id, ...(e.label ? { label: e.label } : {}), ...(e.hidden ? { hidden: true } : {}), ...(typeof e.collapsed === 'boolean' ? { collapsed: e.collapsed } : {}),
  ...(e.items?.length ? { items: e.items.map(cleanEdit) } : {}),
});
const bare = (e: PieceEdit) => !e.label && !e.hidden && e.collapsed === undefined && !e.items?.length;

/** Any saved value as a list of piece edits: what is not one is dropped, an id named twice counts once. */
function editList(raw: unknown, deep = true): PieceEdit[] {
  const out: PieceEdit[] = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    if (!isObj(r) || typeof r.id !== 'string' || !r.id || out.some((e) => e.id === r.id)) continue;
    const label = typeof r.label === 'string' ? r.label.trim().slice(0, EDIT_LABEL_MAX) : '';
    out.push(cleanEdit({ id: r.id, label, hidden: r.hidden === true, collapsed: typeof r.collapsed === 'boolean' ? r.collapsed : undefined, items: deep ? editList(r.items, false) : [] }));
  }
  return out;
}

type Listed = { id: string };
type Group = { id: string; items: ReadonlyArray<Listed> };

/** A list in its edited order: what the edits name first, in their order, then what they have not seen. */
function arranged<T extends Listed>(base: ReadonlyArray<T>, edits: ReadonlyArray<PieceEdit>): T[] {
  const by = new Map(base.map((b) => [b.id, b]));
  const first = edits.flatMap((e) => (by.has(e.id) ? [by.get(e.id)!] : []));
  return [...first, ...base.filter((b) => !edits.some((e) => e.id === b.id))];
}
/** One edit entry per thing there is, in the edited order: what a change is made on. */
const materialized = (base: ReadonlyArray<Listed>, edits: ReadonlyArray<PieceEdit>): PieceEdit[] =>
  arranged(base, edits).map((b) => ({ ...(edits.find((e) => e.id === b.id) ?? { id: b.id }) }));
/** The list as it is saved: nothing when it says nothing (the shipped order, no entry changed), else all of it. */
function pruned(list: PieceEdit[], base: ReadonlyArray<Listed>): PieceEdit[] {
  const clean = list.map(cleanEdit);
  const order = clean.map((e) => e.id);
  const shipped = base.map((b) => b.id).filter((id) => order.includes(id));
  return clean.every(bare) && order.join('\u0000') === shipped.join('\u0000') ? [] : clean;
}

/** Change one group (`item` null) or one item of a group; answers the whole list as it is saved now. */
function changeTree(base: ReadonlyArray<Group>, edits: ReadonlyArray<PieceEdit>, group: string, item: string | null, fn: (list: PieceEdit[], id: string) => PieceEdit[]): PieceEdit[] {
  let groups = materialized(base, edits);
  if (item === null) groups = fn(groups, group);
  else {
    const items = base.find((g) => g.id === group)?.items ?? [];
    groups = groups.map((g) => (g.id === group ? { ...g, items: pruned(fn(materialized(items, g.items ?? []), item), items) } : g));
  }
  return pruned(groups, base);
}

const patched = (patch: Partial<PieceEdit>) => (list: PieceEdit[], id: string) => list.map((e) => (e.id === id ? { ...e, ...patch } : e));
/** Move a piece one place among the ones showing (`by` -1 earlier, 1 later); a hidden neighbour is stepped over. */
const moved = (by: -1 | 1) => (list: PieceEdit[], id: string) => {
  const ids = list.map((e) => e.id);
  const i = ids.indexOf(id);
  let j = i + by;
  while (j >= 0 && j < list.length && list[j]!.hidden) j += by;
  if (i < 0 || j < 0 || j >= list.length) throw new ShellError('invalid', by < 0 ? 'It is already the first one.' : 'It is already the last one.');
  const next = [...list];
  const [it] = next.splice(i, 1);
  next.splice(j, 0, it!);
  return next;
};

/* ================================================================== the assets (pure) */

/**
 * An app's edits as the asset changes that are saved: one asset@1 document per thing that was changed, of the
 * framework's own types. Nothing changed = no asset.
 */
export function editAssets(app: { id: string; label: string }, edits: AppEdits, base?: Pick<EditBase, 'layout'> | null): EditAsset[] {
  const ids = editAssetIds(app.id);
  const asset = (type: EditAsset['type'], id: string, name: string, description: string, data: Record<string, unknown>): EditAsset =>
    ({ $axf: 'asset@1', type, id, name, version: '1.0.0', description, tags: ['amberx-edit', app.id], data });
  const out: EditAsset[] = [];
  if (edits.layout.nav !== undefined || edits.layout.showMenubar !== undefined) {
    out.push(asset('layout', ids.layout, `${app.label} layout`, `The layout of ${app.label} as edited on screen (edit mode).`,
      { ...APP_LAYOUT, nav: edits.layout.nav ?? shippedLayout(base).nav, showMenubar: edits.layout.showMenubar ?? shippedLayout(base).showMenubar }));
  }
  if (edits.menus.length) out.push(asset('app-menu', ids.menu, `${app.label} menu`, `The menus of ${app.label} as edited on screen (edit mode): their order, names and what is hidden.`, { menus: edits.menus.map(cleanEdit) }));
  if (edits.nav.length) out.push(asset('nav-menu', ids.nav, `${app.label} navigation`, `The navigation of ${app.label} as edited on screen (edit mode): its order, names, collapsed sections and hidden entries.`, { style: 'list', sections: edits.nav.map(cleanEdit) }));
  for (const key of edits.containers) {
    out.push(asset('container', ids.container(key), `${app.label} ${key.replace(/-/g, ' ')}`, `A section of ${app.label} made to collapse on screen (edit mode).`, { ...APP_CONTAINER, collapsible: true, collapsed: true }));
  }
  for (const key of edits.opened ?? []) {
    out.push(asset('container', ids.container(key), `${app.label} ${key.replace(/-/g, ' ')}`, `A section of ${app.label} that ships collapsed, opened again on screen (edit mode).`, { ...APP_CONTAINER, collapsible: true, collapsed: false }));
  }
  return out;
}

/** Saved asset changes as an app's edits. Anything that is not one of this app's edit assets is left out. */
export function editsOfAssets(appId: string, raw: unknown, base?: Pick<EditBase, 'layout' | 'collapsed'> | null): AppEdits {
  const ids = editAssetIds(appId);
  const shipped = shippedLayout(base);
  const out = emptyEdits();
  const prefix = ids.container('');
  for (const a of Array.isArray(raw) ? raw : []) {
    if (!isObj(a) || a.$axf !== 'asset@1' || typeof a.id !== 'string' || !isObj(a.data)) continue;
    const d = a.data;
    if (a.type === 'layout' && a.id === ids.layout) {
      if ((NAV_SIDES as readonly unknown[]).includes(d.nav) && d.nav !== shipped.nav) out.layout.nav = d.nav as NavSide;
      if (typeof d.showMenubar === 'boolean' && d.showMenubar !== shipped.showMenubar) out.layout.showMenubar = d.showMenubar;
    } else if (a.type === 'app-menu' && a.id === ids.menu) out.menus = editList(d.menus);
    else if (a.type === 'nav-menu' && a.id === ids.nav) out.nav = editList(d.sections);
    else if (a.type === 'container' && a.id.startsWith(prefix) && a.id.length > prefix.length && typeof d.collapsed === 'boolean') {
      const key = a.id.slice(prefix.length);
      const ships = base?.collapsed?.includes(key) === true;
      // only what differs from how the section ships is an edit
      if (d.collapsed && !ships && !out.containers.includes(key)) out.containers.push(key);
      else if (!d.collapsed && ships && !out.opened?.includes(key)) out.opened = [...(out.opened ?? []), key];
    }
  }
  return out;
}

/* ================================================================== the screen as edited (pure) */

export const pieceIds = Object.freeze({
  menu: (id: string) => `menu:${id}`, menuItem: (menu: string, id: string) => `menu-item:${menu}/${id}`,
  navSection: (id: string) => `nav-section:${id}`, navItem: (section: string, id: string) => `nav-item:${section}/${id}`,
  layout: 'layout', section: (id: string) => `section:${id}`,
});
/** The key a collapsing section is saved under (the tail of its container asset's id). */
export const sectionKey = (sectionId: string) => `settings-${sectionId}`;
/** A piece id taken apart: its kind, its group (a menu, a nav section, a section) and its item. */
export function parsePiece(id: unknown): { kind: EditPieceKind; group: string; item: string | null } | null {
  if (id === pieceIds.layout) return { kind: 'layout', group: '', item: null };
  const m = typeof id === 'string' ? id.match(/^(menu|menu-item|nav-section|nav-item|section):(.+)$/) : null;
  if (!m) return null;
  const kind = m[1] as EditPieceKind;
  if (kind !== 'menu-item' && kind !== 'nav-item') return { kind, group: m[2]!, item: null };
  const at = m[2]!.indexOf('/');
  return at > 0 && at < m[2]!.length - 1 ? { kind, group: m[2]!.slice(0, at), item: m[2]!.slice(at + 1) } : null;
}

/**
 * One app's screen as edited. With edit mode on it also says every piece that can be tapped, the changes that work
 * on each, and the edit bar. Pure: the same base, edits and state always give the same view.
 */
export function appEditView(app: { id: string; label: string }, base: EditBase, edits: AppEdits, state: { on: boolean; picked: string | null } = { on: false, picked: null }): AppEditView {
  const ids = editAssetIds(app.id);
  const win = windowAddress(app.id);
  const pieces: EditPiece[] = [];
  const act = (id: string, label: string, cmd: string, args: Record<string, unknown>, more: Partial<EditAction> = {}): EditAction =>
    ({ id, label, command: command(cmd), args: { app: app.id, ...args }, address: editButtonAddress(app.id, id), ...more });
  const renameOf = (piece: string, label: string) => act('rename', 'Rename', EDIT_COMMANDS.rename, { piece }, { hint: 'Type the new name, then press Rename.', input: { arg: 'label', label: 'New name', value: label } });
  const resetOf = (piece: string) => act('reset', 'Put it back', EDIT_COMMANDS.reset, { piece }, { hint: 'This piece goes back to how the app shipped it.' });
  /** where a piece stands among the ones showing: whether it can go earlier and later */
  const room = (list: ReadonlyArray<{ id: string; hidden: boolean }>, id: string) => {
    const shown = list.filter((x) => !x.hidden || x.id === id).map((x) => x.id);
    return { earlier: shown.indexOf(id) > 0, later: shown.indexOf(id) < shown.length - 1 };
  };
  const moves = (piece: string, r: { earlier: boolean; later: boolean }, back: string, on: string) => [
    ...(r.earlier ? [act('earlier', back, EDIT_COMMANDS.earlier, { piece })] : []),
    ...(r.later ? [act('later', on, EDIT_COMMANDS.later, { piece })] : []),
  ];
  const hideOf = (piece: string, hidden: boolean) => (hidden ? act('show', 'Show', EDIT_COMMANDS.show, { piece }) : act('hide', 'Hide', EDIT_COMMANDS.hide, { piece }));

  /* ---- the app menu ---- */
  let menu: AppMenu | null = null;
  const menuPieces: Record<string, string> = {};
  if (base.menu) {
    const all = arranged(base.menu.menus, edits.menus).map((m) => {
      const e = edits.menus.find((x) => x.id === m.id);
      const items = arranged(m.items, e?.items ?? []).map((it) => {
        const ie = e?.items?.find((x) => x.id === it.id);
        return { ...it, label: ie?.label ?? it.label, hidden: ie?.hidden === true, changed: !!ie && !bare(ie) };
      });
      return { id: m.id, label: e?.label ?? m.label, hidden: e?.hidden === true, changed: !!e && (!!e.label || !!e.hidden), items, address: `${win}/button:menu-${m.id}` };
    });
    for (const m of all) {
      const piece = pieceIds.menu(m.id);
      menuPieces[m.address] = piece;
      pieces.push({
        id: piece, kind: 'menu', label: m.label, name: `${m.label} menu`, address: m.address, asset: { type: 'app-menu', id: ids.menu }, hidden: m.hidden, collapsed: false, changed: m.changed,
        actions: [...(m.hidden ? [] : moves(piece, room(all, m.id), 'Move left', 'Move right')), renameOf(piece, m.label), hideOf(piece, m.hidden), ...(m.changed ? [resetOf(piece)] : [])],
      });
      for (const it of m.items) {
        const ip = pieceIds.menuItem(m.id, it.id);
        menuPieces[it.address] = ip;
        pieces.push({
          id: ip, kind: 'menu-item', label: it.label, name: `${it.label} item`, address: it.address, asset: { type: 'app-menu', id: ids.menu }, hidden: it.hidden || m.hidden, collapsed: false, changed: it.changed,
          actions: [...(it.hidden ? [] : moves(ip, room(m.items, it.id), 'Move up', 'Move down')), renameOf(ip, it.label), hideOf(ip, it.hidden), ...(it.changed ? [resetOf(ip)] : [])],
        });
      }
    }
    menu = {
      ...base.menu,
      // a menu with nothing left showing in it is not drawn, like one that never had anything
      menus: all.filter((m) => !m.hidden).map((m) => ({ id: m.id, label: m.label, items: m.items.filter((it) => !it.hidden).map(({ hidden: _h, changed: _c, ...it }) => it) })).filter((m) => m.items.length),
    };
  }

  /* ---- the nav ---- */
  let nav: EditedNav | null = null;
  if (base.nav) {
    const all = arranged(base.nav.sections, edits.nav).map((s) => {
      const e = edits.nav.find((x) => x.id === s.id);
      const items = arranged(s.items, e?.items ?? []).map((it) => {
        const ie = e?.items?.find((x) => x.id === it.id);
        return { ...it, label: ie?.label ?? it.label, hidden: ie?.hidden === true, changed: !!ie && !bare(ie) };
      });
      return { id: s.id, label: e?.label ?? s.label, collapsed: e?.collapsed ?? s.collapsed === true, hidden: false, changed: !!e && (!!e.label || e.collapsed !== undefined), items };
    });
    for (const s of all) {
      const piece = pieceIds.navSection(s.id);
      const said = s.label ?? 'Main';
      pieces.push({
        id: piece, kind: 'nav-section', label: said, name: `${said} section`, address: `${win}/button:nav-section-${slug(s.id)}`, asset: { type: 'nav-menu', id: ids.nav }, hidden: false, collapsed: s.collapsed, changed: s.changed,
        actions: [
          s.collapsed ? act('expand', 'Expand', EDIT_COMMANDS.expand, { piece }, { hint: 'The section opens again.' }) : act('collapse', 'Collapse', EDIT_COMMANDS.collapse, { piece }, { hint: 'The section folds up; a press on its name opens it.' }),
          ...moves(piece, room(all, s.id), 'Move up', 'Move down'), renameOf(piece, said), ...(s.changed ? [resetOf(piece)] : []),
        ],
      });
      for (const it of s.items) {
        const ip = pieceIds.navItem(s.id, it.id);
        pieces.push({
          id: ip, kind: 'nav-item', label: it.label, name: `${it.label} entry`, address: it.address, asset: { type: 'nav-menu', id: ids.nav }, hidden: it.hidden, collapsed: false, changed: it.changed,
          actions: [...(it.hidden ? [] : moves(ip, room(s.items, it.id), 'Move up', 'Move down')), renameOf(ip, it.label), hideOf(ip, it.hidden), ...(it.changed ? [resetOf(ip)] : [])],
        });
      }
    }
    const sections = all.map((s): EditedNavSection => ({
      id: s.id, ...(s.label ? { label: s.label } : {}), collapsed: s.collapsed, piece: pieceIds.navSection(s.id),
      items: s.items.filter((it) => !it.hidden).map(({ hidden: _h, changed: _c, ...it }) => ({ ...it, piece: pieceIds.navItem(s.id, it.id) })),
    })).filter((s) => s.items.length);
    nav = { ...base.nav, sections, empty: sections.length === 0 };
  }

  /* ---- the layout ---- */
  const layout = { nav: edits.layout.nav ?? shippedLayout(base).nav, showMenubar: edits.layout.showMenubar ?? shippedLayout(base).showMenubar, address: layoutAddress(app.id), piece: pieceIds.layout };
  const layoutChanged = edits.layout.nav !== undefined || edits.layout.showMenubar !== undefined;
  const layoutActions = [
    ...(base.nav ? NAV_SIDES.map((side) => act(`nav-${side}`, `Navigation ${side}`, EDIT_COMMANDS.nav, { side }, { on: layout.nav === side, hint: `The navigation sits on the ${side} of the screen.` })) : []),
    ...(base.menu ? [act('menubar', layout.showMenubar ? 'Hide the menu bar' : 'Show the menu bar', EDIT_COMMANDS.menubar, { show: !layout.showMenubar })] : []),
    ...(layoutChanged ? [resetOf(pieceIds.layout)] : []),
  ];
  // an app with no nav and no menu bar has no layout to change
  if (layoutActions.length) pieces.push({ id: pieceIds.layout, kind: 'layout', label: 'Layout', name: 'Layout', address: layout.address, asset: { type: 'layout', id: ids.layout }, hidden: false, collapsed: false, changed: layoutChanged, actions: layoutActions });

  /* ---- sections that collapse ---- */
  const sections: AppEditView['sections'] = {};
  for (const s of base.sections) {
    const piece = pieceIds.section(s.id);
    const ships = base.collapsed?.includes(sectionKey(s.id)) === true;
    const opened = ships && edits.opened?.includes(sectionKey(s.id)) === true;
    const collapsed = ships ? !opened : edits.containers.includes(sectionKey(s.id));
    const address = `${settingsAddress(app.id)}/button:section-${slug(s.id)}`;
    sections[s.id] = { piece, collapsed, address };
    pieces.push({
      id: piece, kind: 'section', label: s.label, name: `${s.label} section`, address, asset: { type: 'container', id: ids.container(sectionKey(s.id)) }, hidden: false, collapsed, changed: ships ? opened : collapsed,
      actions: [collapsed ? act('expand', 'Expand', EDIT_COMMANDS.expand, { piece }, { hint: 'The section opens again.' }) : act('collapse', 'Collapse', EDIT_COMMANDS.collapse, { piece }, { hint: 'The section folds up under its heading.' })],
    });
  }

  /* ---- the edit bar ---- */
  const changed = !editsEmpty(edits);
  const picked = state.on ? pieces.find((p) => p.id === state.picked && !p.hidden) ?? null : null;
  const bar: EditBar | null = state.on ? {
    address: editBarAddress(app.id),
    title: picked ? `Editing: ${picked.name}` : 'Edit mode',
    hint: picked ? (picked.changed ? 'Changed. Saved as an asset change on axHub.' : 'Pick a change. It shows at once and is saved as an asset change.') : `Tap any piece of ${app.label} to change it.`,
    actions: picked ? picked.actions : [],
    hidden: pieces.filter((p) => p.hidden && p.actions.some((a) => a.id === 'show')).map((p) => ({ ...p.actions.find((a) => a.id === 'show')!, id: `show-${slug(p.id)}`, label: `Show ${p.name}`, address: editButtonAddress(app.id, `show-${slug(p.id)}`) })),
    ...(changed ? { resetAll: act('reset-all', 'Reset every edit', EDIT_COMMANDS.resetAll, {}, { hint: `Every piece of ${app.label} goes back to how it shipped.`, confirm: `Reset every edit of ${app.label}? Its menus, navigation, layout and sections go back to how they shipped.` }) } : {}),
    done: { id: 'done', label: 'Done', hint: 'Leave edit mode', command: command(EDIT_COMMANDS.off), args: {}, address: editButtonAddress(app.id, 'done') },
  } : null;

  return { $axf: EDIT_FRAME, app: app.id, changed, layout, nav, menu, menuPieces, sections, pieces: state.on ? pieces : [], picked: picked?.id ?? null, bar };
}

/** Every piece of an app's screen, whatever edit mode says (what commands work on). */
const allPieces = (app: { id: string; label: string }, base: EditBase, edits: AppEdits) => appEditView(app, base, edits, { on: true, picked: null }).pieces;

/* ================================================================== one logged tweak (pure) */

/** How a piece stands under some edits: only what a tweak can change. */
export function pieceState(pieces: ReadonlyArray<EditPiece>, piece: EditPiece, edits: AppEdits, base?: Pick<EditBase, 'layout'> | null): EditPieceState | null {
  if (piece.kind === 'layout') return { nav: edits.layout.nav ?? shippedLayout(base).nav, showMenubar: edits.layout.showMenubar ?? shippedLayout(base).showMenubar };
  const now = pieces.find((p) => p.id === piece.id);
  if (!now) return null;
  if (now.kind === 'section') return { label: now.label, collapsed: now.collapsed };
  const at = parsePiece(now.id)!;
  const siblings = pieces.filter((p) => p.kind === now.kind && (at.item === null || parsePiece(p.id)?.group === at.group));
  return { label: now.label, hidden: now.hidden, collapsed: now.collapsed, position: siblings.findIndex((p) => p.id === now.id) + 1 };
}

const assetsDiffer = (a: EditAsset[], b: EditAsset[]) => JSON.stringify(a) !== JSON.stringify(b);

/**
 * The log row of one tweak, or null when the tweak changed nothing. Pure: `id` and `at` are handed in.
 */
export function editChange(o: { id: string; at: string; app: { id: string; label: string }; base: EditBase; was: AppEdits; now: AppEdits; change: EditChangeKind; piece?: EditPiece | null }): EditChange | null {
  const { app, base, was, now, change } = o;
  const before = editAssets(app, was, base);
  const after = editAssets(app, now, base);
  if (!assetsDiffer(before, after)) return null;
  const text = (a?: EditAsset) => (a ? JSON.stringify(a) : '');
  const ids = [...new Set([...before, ...after].map((a) => a.id))];
  const assets = ids.filter((id) => text(before.find((a) => a.id === id)) !== text(after.find((a) => a.id === id)))
    .map((id) => { const a = after.find((x) => x.id === id); return { type: (a ?? before.find((x) => x.id === id)!).type, id, saved: !!a }; });
  const piece = o.piece ?? null;
  const from = piece ? pieceState(allPieces(app, base, was), piece, was, base) : null;
  const to = piece ? pieceState(allPieces(app, base, now), piece, now, base) : null;
  const name = piece?.name ?? app.label;
  const summary = ((): string => {
    switch (change) {
      case 'collapse': return `Made ${name} collapse`;
      case 'expand': return `Opened ${name} again`;
      case 'earlier': case 'later': return `Moved ${name} ${piece?.kind === 'menu' ? (change === 'earlier' ? 'left' : 'right') : change === 'earlier' ? 'up' : 'down'}`;
      case 'rename': return `Renamed ${name} to ${to?.label ?? ''}`.trim();
      case 'hide': return `Hid ${name}`;
      case 'show': return `Showed ${name} again`;
      case 'nav': return `Put the navigation of ${app.label} on the ${to?.nav ?? shippedLayout(base).nav}`;
      case 'menubar': return `${to?.showMenubar === false ? 'Hid' : 'Showed'} the menu bar of ${app.label}`;
      case 'reset': return `Put ${name} back as it shipped`;
      default: return `Reset every edit of ${app.label}`;
    }
  })();
  const settings = piece?.kind === 'section';
  return {
    $axf: EDIT_CHANGE_FRAME, id: o.id, at: o.at, app: app.id,
    screen: settings ? { id: 'settings', label: `${app.label} settings`, address: settingsAddress(app.id) } : { id: 'app', label: app.label, address: windowAddress(app.id) },
    piece: piece ? { id: piece.id, kind: piece.kind, name: piece.name, address: piece.address } : null,
    change, summary, from, to, assets,
  };
}

/** A saved row read back as a logged tweak, or null when it is not one. */
export function editChangeOf(raw: unknown): EditChange | null {
  if (!isObj(raw) || raw.$axf !== EDIT_CHANGE_FRAME || typeof raw.id !== 'string' || typeof raw.at !== 'string' || typeof raw.app !== 'string') return null;
  if (!isObj(raw.screen) || !(EDIT_CHANGE_KINDS as readonly unknown[]).includes(raw.change)) return null;
  return raw as unknown as EditChange;
}

/* ================================================================== one tweak on the edits (pure) */

/** A change on one piece of a list (a menu, a nav section, or an item of one). */
function onList(base: EditBase, e: AppEdits, p: Pick<EditPiece, 'id' | 'kind'>, fn: (list: PieceEdit[], id: string) => PieceEdit[]): AppEdits {
  const at = parsePiece(p.id)!;
  if (p.kind === 'menu' || p.kind === 'menu-item') return { ...e, menus: changeTree(base.menu?.menus ?? [], e.menus, at.group, at.item, fn) };
  return { ...e, nav: changeTree(base.nav?.sections ?? [], e.nav, at.group, at.item, fn) };
}
/** Collapse a piece or open it again. Only what differs from how it ships is kept as an edit. */
function collapsedTo(base: EditBase, e: AppEdits, p: Pick<EditPiece, 'id' | 'kind'>, to: boolean | null): AppEdits {
  const group = parsePiece(p.id)!.group;
  if (p.kind !== 'section') {
    const ships = base.nav?.sections.find((s) => s.id === group)?.collapsed === true;
    return onList(base, e, p, patched({ collapsed: to === null || to === ships ? undefined : to }));
  }
  const key = sectionKey(group);
  const ships = base.collapsed?.includes(key) === true;
  const containers = e.containers.filter((k) => k !== key);
  const opened = (e.opened ?? []).filter((k) => k !== key);
  if (to !== null && to !== ships) (to ? containers : opened).push(key);
  const { opened: _was, ...rest } = e;
  return { ...rest, containers, ...(opened.length ? { opened } : {}) };
}
/** A piece put back as the app ships it. */
function putBack(base: EditBase, e: AppEdits, p: Pick<EditPiece, 'id' | 'kind'>): AppEdits {
  if (p.kind === 'layout') return { ...e, layout: {} };
  if (p.kind === 'section') return collapsedTo(base, e, p, null);
  return onList(base, e, p, patched({ label: undefined, hidden: false, collapsed: undefined }));
}
/** The layout with one of its two values set; a value the app ships with is no edit. */
function layoutTo(base: EditBase, e: AppEdits, set: { nav?: NavSide; showMenubar?: boolean }): AppEdits {
  const shipped = shippedLayout(base);
  const layout = { ...e.layout, ...set };
  if (layout.nav === shipped.nav) delete layout.nav;
  if (layout.showMenubar === shipped.showMenubar) delete layout.showMenubar;
  return { ...e, layout };
}
/** What a piece is called as the app ships it. */
function shippedLabel(base: EditBase, pieceId: string): string | undefined {
  const at = parsePiece(pieceId);
  if (!at) return undefined;
  if (at.kind === 'menu' || at.kind === 'menu-item') {
    const m = base.menu?.menus.find((x) => x.id === at.group);
    return at.item === null ? m?.label : m?.items.find((x) => x.id === at.item)?.label;
  }
  const sec = base.nav?.sections.find((x) => x.id === at.group);
  return at.item === null ? (sec ? sec.label ?? 'Main' : undefined) : sec?.items.find((x) => x.id === at.item)?.label;
}

/**
 * One logged tweak made again on some edits: what landing a pick does (amberx-edit-land.ts). `to` is how the piece
 * stood after the tweak (its new name, where the nav went). Throws a `ShellError` when the tweak cannot be made here
 * (the piece is already the first one). A reset is not a tweak that can be made again: it answers the edits as given.
 */
export function tweaked(base: EditBase, e: AppEdits, piece: Pick<EditPiece, 'id' | 'kind'> | null, change: EditChangeKind, to?: EditPieceState | null): AppEdits {
  if (!piece || change === 'reset' || change === 'reset-all') return e;
  switch (change) {
    case 'collapse': return collapsedTo(base, e, piece, true);
    case 'expand': return collapsedTo(base, e, piece, false);
    case 'earlier': return onList(base, e, piece, moved(-1));
    case 'later': return onList(base, e, piece, moved(1));
    case 'hide': return onList(base, e, piece, patched({ hidden: true }));
    case 'show': return onList(base, e, piece, patched({ hidden: false }));
    case 'rename': {
      const label = typeof to?.label === 'string' ? to.label.trim().slice(0, EDIT_LABEL_MAX) : '';
      if (!label) throw new ShellError('invalid', 'The change does not say the new name.');
      return onList(base, e, piece, patched({ label: label === shippedLabel(base, piece.id) ? undefined : label }));
    }
    case 'nav': return (NAV_SIDES as readonly unknown[]).includes(to?.nav) ? layoutTo(base, e, { nav: to!.nav }) : e;
    default: return typeof to?.showMenubar === 'boolean' ? layoutTo(base, e, { showMenubar: to.showMenubar }) : e;
  }
}

/**
 * What an app's screens are once its landed tweaks are in: the base every edit made here is made on. A landed tweak
 * is how the app ships: a menu it hid is not there, a name it gave is the name, a section it collapsed ships
 * collapsed (and can be opened again by an edit).
 */
export function landedBase(app: { id: string; label: string }, raw: EditBase, landed: AppEdits): EditBase {
  if (editsEmpty(landed)) return raw;
  const v = appEditView(app, raw, landed);
  return {
    nav: v.nav ? { ...v.nav, sections: v.nav.sections.map(({ piece: _p, collapsed, items, ...sec }) => ({ ...sec, ...(collapsed ? { collapsed: true } : {}), items: items.map(({ piece: _i, ...it }) => it) })) } : null,
    menu: v.menu,
    sections: raw.sections,
    layout: { nav: v.layout.nav, showMenubar: v.layout.showMenubar },
    collapsed: [...new Set([...(raw.collapsed ?? []).filter((k) => !landed.opened?.includes(k)), ...landed.containers])],
  };
}

/* ================================================================== edit mode */

export function createAppEdit(o: { shell: AmberxShell; apps?: AppRegistry | null; settings?: AppSettings | null; store?: ShellStoreSource; /** the clock a logged tweak is stamped by (the host's, unless a test hands one in) */ now?: () => Date; /** the landed tweaks an app ships with (asset@1 documents that came with the image); none = no app has any */ landed?: (appId: string) => unknown }): AppEdit {
  const { shell } = o;
  const { cleanPhrase } = shell.engines.get('console-control-voice');

  let on = false;
  let picked: { app: string; piece: string } | null = null;
  /** every id this has seen installed as an app: what an uninstall has a row to clear for */
  const known = new Set<string>();
  let clearing: Promise<void> = Promise.resolve();

  const apps = (): ShellApp[] => shell.apps().filter((a) => a.kind === 'app');
  for (const a of apps()) known.add(a.id);

  /* ---------------- the row on axHub ---------------- */

  const store = (appId: string): ShellStore => {
    const owner = appSettingsOwner(appId);
    const s = o.store ? o.store(owner) : shell.db ? shell.db.store(owner) : null;
    if (!s) throw new ShellError('not_available', 'the store on axHub is not available here: an edit cannot be saved');
    return s;
  };
  const unavailable = (e: unknown) => (e instanceof ShellError && e.code === 'not_available') || (e as { code?: unknown } | null)?.code === 'unavailable';

  /** An app's edits as saved, read against what it ships (`base`). */
  const editsOn = async (appId: string, base: EditBase | null): Promise<AppEdits> => {
    await clearing;
    try {
      const doc = await store(appId).value(EDIT_DOC, null);
      return editsOfAssets(appId, isObj(doc) ? doc.assets : null, base);
    } catch (e) {
      if (unavailable(e)) return emptyEdits();
      throw e;
    }
  };
  /** Save an app's edits as asset changes; none left = no row at all. Each asset passes the framework's validator first. */
  const write = async (app: ShellApp, next: AppEdits, base: EditBase): Promise<EditAsset[]> => {
    await clearing;
    const assets = editAssets(app, next, base);
    for (const a of assets) {
      const v = validateAsset(a);
      if (!v.ok) throw new ShellError('invalid', `that change is not a valid ${a.type} asset: ${v.errors.join('; ')}`);
    }
    const s = store(app.id);
    if (assets.length) await s.set(EDIT_DOC, { $axf: EDIT_FRAME, app: app.id, assets });
    else if ((await s.value(EDIT_DOC, null)) !== null) await s.delete(EDIT_DOC);
    return assets;
  };

  /* ---------------- the log: one row per tweak ---------------- */

  const clock = o.now ?? (() => new Date());
  let seq = 0;
  /** A row id that sorts in the order tweaks are made: the time to the millisecond, then a count for the same one. */
  const stamp = () => {
    const when = clock();
    seq = (seq + 1) % 10000;
    return { at: when.toISOString(), id: `${String(when.getTime()).padStart(14, '0')}-${String(seq).padStart(4, '0')}` };
  };
  /** The path of every logged tweak of an app, oldest first; none where the store cannot list. */
  const changePaths = async (appId: string): Promise<string[]> => {
    const s = store(appId) as ShellStore & { list?: (opts?: { prefix?: string; after?: string }) => Promise<{ items: Array<{ path: string }>; next: string }> };
    if (typeof s.list !== 'function') return [];
    const out: string[] = [];
    let after = '';
    for (;;) {
      const page = await s.list({ prefix: CHANGES_PREFIX, ...(after ? { after } : {}) });
      for (const i of page.items) out.push(i.path);
      if (!page.next || page.next === after) break;
      after = page.next;
    }
    return out.sort();
  };
  const changes = async (appId: string, limit?: number): Promise<EditChange[]> => {
    await clearing;
    try {
      const paths = (await changePaths(appId)).reverse();
      const n = limit === undefined ? paths.length : Math.max(0, Math.floor(limit));
      const s = store(appId);
      const out: EditChange[] = [];
      for (const p of paths.slice(0, n)) { const c = editChangeOf(await s.value(p, null)); if (c) out.push(c); }
      return out;
    } catch (e) {
      if (unavailable(e)) return [];
      throw e;
    }
  };

  /* ---------------- what an app's screens are before any edit ---------------- */

  /** What the app's manifest makes of its screens: before the landed tweaks and before any edit. */
  const rawBaseOf = async (app: ShellApp, win?: { pinned?: boolean; maximized?: boolean }): Promise<EditBase> => {
    let w = win;
    if (!w && o.apps) { const have = (await shell.workspace()).windows.find((x) => x.app === app.id); w = have ? { pinned: have.pinned, maximized: have.maximized } : {}; }
    const screen = o.settings ? await o.settings.screen(app.id) : null;
    return { nav: o.apps?.nav(app.id) ?? null, menu: o.apps?.menu(app.id, w) ?? null, sections: (screen?.sections ?? []).map((s) => ({ id: s.id, label: s.label })) };
  };
  /** The landed tweaks the app ships with: only documents the framework's validator passes count. */
  const landedOf = (appId: string): EditAsset[] => {
    const raw = o.landed ? o.landed(appId) : null;
    const mine = editAssetIds(appId);
    return (Array.isArray(raw) ? raw : []).filter((a): a is EditAsset => isObj(a) && typeof a.id === 'string' && (a.id === mine.layout || a.id === mine.menu || a.id === mine.nav || a.id.startsWith(mine.container(''))) && validateAsset(a).ok);
  };
  /** What an edit is made on: the app as it ships, its landed tweaks in. */
  const baseOf = async (app: ShellApp, win?: { pinned?: boolean; maximized?: boolean }): Promise<EditBase> => {
    const raw = await rawBaseOf(app, win);
    const landed = landedOf(app.id);
    return landed.length ? landedBase(app, raw, editsOfAssets(app.id, landed)) : raw;
  };
  const edits = async (appId: string): Promise<AppEdits> => {
    const app = apps().find((a) => a.id === appId);
    return editsOn(appId, app ? await baseOf(app) : null);
  };
  const stateOf = (appId: string) => ({ on, picked: picked?.app === appId ? picked.piece : null });
  const viewOf = async (app: ShellApp, win?: { pinned?: boolean; maximized?: boolean }) => { const base = await baseOf(app, win); return appEditView(app, base, await editsOn(app.id, base), stateOf(app.id)); };

  /* ---------------- commands ---------------- */

  /** The app a command is about: the one named, else the one on top. */
  const target = (named: unknown): ShellApp => {
    if (named !== undefined && named !== null && String(named).trim()) {
      const app = findApp(apps(), named);
      if (!app) throw new ShellError('not_available', `no app called "${String(named)}" is installed`);
      return app;
    }
    const top = shell.state().app;
    const app = top ? apps().find((a) => a.id === top) : undefined;
    if (!app) throw new ShellError('invalid', 'Say which app: no app is open on top.');
    return app;
  };
  const editing = () => { if (!on) throw new ShellError('invalid', 'Edit mode is off. Switch it on first ("edit mode").'); };

  /** What a piece answers to when it is named: "tools section", "the tools section", "tools". */
  const heard = (words: unknown) => cleanPhrase(words).replace(/^the\s+/, '');
  /**
   * The piece a command is about: the one named by id, else the one said (among the pieces the command works on),
   * else the one picked.
   */
  const pieceOf = (app: ShellApp, list: EditPiece[], args: Record<string, unknown>, words: unknown, can: (p: EditPiece) => boolean, what: string): EditPiece => {
    if (typeof args.piece === 'string' && args.piece) {
      const p = list.find((x) => x.id === args.piece);
      if (!p) throw new ShellError('not_available', `${app.label} has no piece "${args.piece}"`);
      if (!can(p)) throw new ShellError('invalid', `${p.name} cannot ${what}.`);
      return p;
    }
    const w = heard(words);
    if (w && w !== 'it' && w !== 'this' && w !== 'that') {
      const able = list.filter(can);
      const kinds: Record<string, EditPieceKind[]> = { menu: ['menu'], item: ['menu-item'], section: ['nav-section', 'section'], entry: ['nav-item'] };
      const tail = w.match(/^(.*)\s+(menu|item|section|entry)$/);
      const p = able.find((x) => cleanPhrase(x.name) === w) ?? able.find((x) => cleanPhrase(x.label) === w)
        ?? (tail ? able.find((x) => kinds[tail[2]!]!.includes(x.kind) && cleanPhrase(x.label).startsWith(tail[1]!)) : undefined)
        ?? able.find((x) => cleanPhrase(x.label).startsWith(w));
      if (!p) throw new ShellError('not_available', `nothing in ${app.label} called "${String(words)}" can ${what}`);
      return p;
    }
    const p = picked?.app === app.id ? list.find((x) => x.id === picked!.piece) : undefined;
    if (!p) throw new ShellError('invalid', `Say which piece, or tap one first: nothing is picked in ${app.label}.`);
    if (!can(p)) throw new ShellError('invalid', `${p.name} cannot ${what}.`);
    return p;
  };
  const has = (action: string) => (p: EditPiece) => p.actions.some((a) => a.id === action);

  /**
   * Change an app's edits, save them as asset changes, log the tweak as its own row, tell everyone, and answer the
   * screen as it is now. A tweak that changed nothing is not logged.
   */
  const change = async (app: ShellApp, ctx: ShellContext, base: EditBase, was: AppEdits, next: AppEdits, what: EditChangeKind, piece?: EditPiece) => {
    const assets = await write(app, next, base);
    const logged = editChange({ ...stamp(), app, base, was, now: next, change: what, piece });
    if (logged) await store(app.id).set(editChangePath(logged.id), logged);
    if (piece) picked = { app: app.id, piece: piece.id };
    ctx.emit(EDIT_EVENT, { app: app.id, assets, ...(logged ? { change: logged } : {}) });
    return { app: app.id, ...(piece ? { piece: piece.id } : {}), assets, ...(logged ? { change: logged } : {}), edit: appEditView(app, base, next, stateOf(app.id)) };
  };
  /** A command that changes the piece named, said or picked. */
  const onPiece = (action: EditChangeKind, what: string, apply: (base: EditBase, e: AppEdits, p: EditPiece, args: Record<string, unknown>) => AppEdits): ShellCommandSpec['run'] => async (args, ctx) => {
    editing();
    const app = target(args.app);
    const base = await baseOf(app);
    const e = await editsOn(app.id, base);
    const p = pieceOf(app, allPieces(app, base, e), args, args.words, has(action), what);
    return change(app, ctx, base, e, apply(base, e, p, args), action, p);
  };
  const yes = (v: unknown, fallback: boolean): boolean => {
    if (typeof v === 'boolean') return v;
    const w = cleanPhrase(v);
    return ['on', 'true', 'yes', 'show', 'shown'].includes(w) ? true : ['off', 'false', 'no', 'hide', 'hidden'].includes(w) ? false : fallback;
  };

  const at = (fn: string) => `${DESKTOP_ADDRESS}/function:edit-${fn}`;
  const specs: ShellCommandSpec[] = [
    {
      id: EDIT_COMMANDS.on, label: 'Switch edit mode on', group: 'Edit', address: at('on'),
      phrases: ['edit mode', 'edit mode on', 'turn on edit mode', 'switch on edit mode', 'start editing'],
      run: () => { on = true; return { on, message: 'Edit mode is on. Tap any piece of a screen, or say "edit the …", to change it.' }; },
    },
    {
      id: EDIT_COMMANDS.off, label: 'Switch edit mode off', group: 'Edit', address: at('off'),
      phrases: ['edit mode off', 'turn off edit mode', 'switch off edit mode', 'stop editing', 'done editing'],
      run: () => { on = false; picked = null; return { on }; },
    },
    {
      id: EDIT_COMMANDS.pick, label: 'Pick a piece to edit', group: 'Edit', address: at('pick'),
      phrases: ['edit the *', 'pick the *', 'change the *'],
      run: async (args) => {
        editing();
        const app = target(args.app);
        const base = await baseOf(app);
        const e = await editsOn(app.id, base);
        const p = pieceOf(app, allPieces(app, base, e), { piece: args.piece }, args.words ?? args.name, (x) => !x.hidden, 'be picked while it is hidden');
        picked = { app: app.id, piece: p.id };
        return { app: app.id, piece: p.id, name: p.name, changes: p.actions.map((a) => a.label), edit: appEditView(app, base, e, stateOf(app.id)) };
      },
    },
    {
      id: EDIT_COMMANDS.pieces, label: 'List what can be edited', group: 'Edit', address: at('pieces'),
      phrases: ['what can i edit', 'list the pieces', 'what did i change'],
      run: async (args) => {
        const app = target(args.app);
        const base = await baseOf(app);
        const e = await editsOn(app.id, base);
        return {
          app: app.id, on,
          pieces: allPieces(app, base, e).map((p) => ({ id: p.id, kind: p.kind, name: p.name, address: p.address, asset: p.asset, hidden: p.hidden, collapsed: p.collapsed, changed: p.changed, changes: p.actions.map((a) => a.label) })),
          assets: editAssets(app, e, base),
        };
      },
    },
    {
      id: EDIT_COMMANDS.collapse, label: 'Make a piece collapse', group: 'Edit', address: at('collapse'),
      phrases: ['collapse it', 'collapse *', 'collapse the * section', 'make * collapse', 'fold *'],
      run: onPiece('collapse', 'collapse (or it already does)', (base, e, p) => collapsedTo(base, e, p, true)),
    },
    {
      id: EDIT_COMMANDS.expand, label: 'Open a collapsed piece again', group: 'Edit', address: at('expand'),
      phrases: ['expand it', 'expand *', 'expand the * section', 'unfold *'],
      run: onPiece('expand', 'expand (it is not collapsed)', (base, e, p) => collapsedTo(base, e, p, false)),
    },
    {
      id: EDIT_COMMANDS.earlier, label: 'Move a piece up or left', group: 'Edit', address: at('earlier'),
      phrases: ['move it up', 'move it left', 'move it back', 'move * up', 'move * left', 'move * back'],
      run: onPiece('earlier', 'move that way (it is the first one)', (base, e, p) => onList(base, e, p, moved(-1))),
    },
    {
      id: EDIT_COMMANDS.later, label: 'Move a piece down or right', group: 'Edit', address: at('later'),
      phrases: ['move it down', 'move it right', 'move it forward', 'move * down', 'move * right', 'move * forward'],
      run: onPiece('later', 'move that way (it is the last one)', (base, e, p) => onList(base, e, p, moved(1))),
    },
    {
      id: EDIT_COMMANDS.rename, label: 'Rename a piece', group: 'Edit', address: at('rename'),
      phrases: ['rename it to *', 'call it *', 'rename *'],
      run: async (args, ctx) => {
        editing();
        const app = target(args.app);
        const base = await baseOf(app);
        const e = await editsOn(app.id, base);
        // typed: `label`. Said: "rename tools to utilities", or "rename it to utilities" for the piece picked
        let name: unknown = args.label;
        let which: unknown = '';
        if (name === undefined && typeof args.words === 'string') {
          const cut = args.words.toLowerCase().indexOf(' to ');
          which = cut > 0 ? args.words.slice(0, cut) : '';
          name = cut > 0 ? args.words.slice(cut + 4) : args.words;
        }
        let label = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
        // a name that was said arrives in lower case: it starts with a capital, like the names apps ship
        if (args.label === undefined && label) label = label[0]!.toUpperCase() + label.slice(1);
        if (!label || label.length > EDIT_LABEL_MAX) throw new ShellError('invalid', `A name is 1 to ${EDIT_LABEL_MAX} characters.`);
        const p = pieceOf(app, allPieces(app, base, e), args, which, has('rename'), 'be renamed');
        // the name it shipped with is no change: the rename is forgotten instead of saved
        const unnamed = onList(base, e, p, patched({ label: undefined }));
        const shipped = allPieces(app, base, unnamed).find((x) => x.id === p.id)?.label;
        return change(app, ctx, base, e, label === shipped ? unnamed : onList(base, e, p, patched({ label })), 'rename', p);
      },
    },
    {
      id: EDIT_COMMANDS.hide, label: 'Hide a piece', group: 'Edit', address: at('hide'),
      phrases: ['hide it', 'hide the * menu', 'hide the * item', 'hide the * entry'],
      run: async (args, ctx) => {
        const r = await onPiece('hide', 'be hidden (or it already is)', (base, e, p) => onList(base, e, p, patched({ hidden: true })))(args, ctx);
        // what is hidden cannot stay picked: it is not on screen to be tapped
        picked = null;
        return r;
      },
    },
    {
      id: EDIT_COMMANDS.show, label: 'Show a hidden piece again', group: 'Edit', address: at('show'),
      phrases: ['show the * menu', 'show the * item', 'show the * entry', 'unhide *'],
      run: onPiece('show', 'be shown (it is not hidden)', (base, e, p) => onList(base, e, p, patched({ hidden: false }))),
    },
    {
      id: EDIT_COMMANDS.nav, label: 'Move the navigation', group: 'Edit', address: at('nav'),
      phrases: ['navigation on the *', 'put the navigation on the *', 'move the navigation to the *', 'move the menu to the *'],
      run: async (args, ctx) => {
        editing();
        const app = target(args.app);
        const base = await baseOf(app);
        const side = cleanPhrase(args.side ?? args.words).replace(/\s+side$/, '');
        if (!(NAV_SIDES as readonly string[]).includes(side)) throw new ShellError('invalid', `The navigation goes on the ${NAV_SIDES.join(', the ')}.`);
        if (!base.nav) throw new ShellError('not_available', `${app.label} has no navigation to move`);
        const e = await editsOn(app.id, base);
        return change(app, ctx, base, e, layoutTo(base, e, { nav: side as NavSide }), 'nav', allPieces(app, base, e).find((p) => p.kind === 'layout'));
      },
    },
    {
      id: EDIT_COMMANDS.menubar, label: 'Show or hide the menu bar', group: 'Edit', address: at('menubar'),
      phrases: ['* the menu bar'],
      run: async (args, ctx) => {
        editing();
        const app = target(args.app);
        const base = await baseOf(app);
        if (!base.menu) throw new ShellError('not_available', `${app.label} has no menu bar`);
        const e = await editsOn(app.id, base);
        const show = yes(args.show ?? args.words, !(e.layout.showMenubar ?? shippedLayout(base).showMenubar));
        return change(app, ctx, base, e, layoutTo(base, e, { showMenubar: show }), 'menubar', allPieces(app, base, e).find((p) => p.kind === 'layout'));
      },
    },
    {
      id: EDIT_COMMANDS.reset, label: 'Put a piece back as it shipped', group: 'Edit', address: at('reset'),
      phrases: ['put it back', 'reset it', 'reset this piece', 'put * back the way it was'],
      run: onPiece('reset', 'be put back (it was not changed)', putBack),
    },
    {
      // removing every edit is asked twice: by a press with `confirm`, or by saying "confirm reset the edits"
      id: EDIT_COMMANDS.resetAll, label: 'Reset every edit of an app', group: 'Edit', address: at('reset-all'),
      phrases: ['reset the edits', 'reset every edit', 'undo every edit', '* reset the edits', '* reset every edit'],
      run: async (args, ctx) => {
        const app = target(args.app);
        const confirmed = args.confirm === true || (EDIT_CONFIRM_WORDS as readonly string[]).includes(cleanPhrase(args.words));
        if (!confirmed) return { app: app.id, needsConfirm: true, message: `Resetting puts every menu, the navigation, the layout and the sections of ${app.label} back as they shipped. Say "confirm reset the edits" to do it.` };
        if (picked?.app === app.id) picked = null;
        const base = await baseOf(app);
        return change(app, ctx, base, await editsOn(app.id, base), emptyEdits(), 'reset-all');
      },
    },
    {
      id: EDIT_COMMANDS.changes, label: 'List the changes made in edit mode', group: 'Edit', address: at('changes'),
      phrases: ['what changed', 'list the changes', 'show the change log', 'change log', 'edit history'],
      run: async (args) => {
        const app = target(args.app);
        const asked = Number(args.limit);
        const limit = Number.isFinite(asked) && asked > 0 ? Math.min(Math.floor(asked), EDIT_CHANGES_MAX) : EDIT_CHANGES_LIMIT;
        const list = await changes(app.id, limit);
        return { app: app.id, changes: list, message: list.length ? `Last change to ${app.label}: ${list[0]!.summary}.` : `Nothing in ${app.label} was changed in edit mode.` };
      },
    },
  ];
  const extended = shell.extend(specs);
  if (!extended.ok) throw new ShellError(extended.code, `edit mode could not add its commands: ${extended.message}`);

  /* ---------------- an app that leaves takes its edits with it ---------------- */

  const idOf = (d: unknown) => (isObj(d) && typeof d.id === 'string' ? d.id : '');
  const offs = [
    shell.on('app.installed', (d) => { const id = idOf(d); if (apps().some((a) => a.id === id)) known.add(id); }),
    shell.on('app.uninstalled', (d) => {
      const id = idOf(d);
      if (picked?.app === id) picked = null;
      if (!known.delete(id)) return;
      // its row goes; with no store there was nothing saved to clear
      clearing = clearing.then(async () => {
        try {
          const s = store(id);
          await s.delete(EDIT_DOC);
          for (const p of await changePaths(id)) await s.delete(p);
        } catch { /* no store, or it is away: leftovers says what stayed */ }
      });
    }),
    // signed out of axHub nobody is editing anything
    shell.on('signed.out', () => { on = false; picked = null; }),
  ];

  async function leftovers(appId: string): Promise<EditLeftovers> {
    await clearing;
    let saved: boolean | null = null;
    let logged: number | null = null;
    try { saved = (await store(appId).value(EDIT_DOC, null)) !== null; logged = (await changePaths(appId)).length; } catch (e) {
      if (!unavailable(e)) throw e;
    }
    return { id: appId, clean: picked?.app !== appId && !saved && !logged, picked: picked?.app === appId, saved, changes: logged };
  }

  const toggle = (): EditAction => ({
    id: 'edit-mode', label: 'Edit', hint: on ? 'Leave edit mode' : 'Edit mode: tap any piece of a screen to change it',
    command: command(on ? EDIT_COMMANDS.off : EDIT_COMMANDS.on), args: {}, address: EDIT_TOGGLE_ADDRESS, on,
  });

  return Object.freeze({
    frame: EDIT_FRAME,
    on: () => on,
    edits,
    assets: async (appId: string) => { const app = apps().find((a) => a.id === appId); if (!app) return []; const base = await baseOf(app); return editAssets(app, await editsOn(appId, base), base); },
    base: async (appId: string, opts?: { raw?: boolean }) => { const app = apps().find((a) => a.id === appId); return app ? (opts?.raw ? rawBaseOf(app) : baseOf(app)) : null; },
    landed: landedOf,
    view: async (appId: string) => { const app = apps().find((a) => a.id === appId); return app ? viewOf(app) : null; },
    views: async (windows: ReadonlyArray<{ app: string; pinned?: boolean; maximized?: boolean }>): Promise<EditViews> => {
      const out: Record<string, AppEditView> = {};
      for (const w of windows) {
        const app = apps().find((a) => a.id === w.app);
        if (app) out[app.id] = await viewOf(app, { pinned: w.pinned, maximized: w.maximized });
      }
      // a piece that is gone (its window closed, or it was hidden) is not picked any more
      if (picked && !out[picked.app]?.picked) picked = null;
      return { $axf: EDIT_FRAME, on, toggle: toggle(), picked: picked ? { ...picked } : null, apps: out };
    },
    changes,
    leftovers,
    idle: async () => { await clearing; },
    dispose: () => { for (const off of offs) off(); },
  });
}
