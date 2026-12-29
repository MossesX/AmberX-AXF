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
 *   a piece of the app's own   any row, section or part an app or one of its plugins draws on its own screen (`edit.screen`
 *   screen                     says what is there): its colours (background and text, from the skin's palette tokens, the
 *                              same in light and dark or one side each), its spacing and text size (steps of the skin's
 *                              density and type scale tokens), its name, making it collapse, and moving it: up or down,
 *                              or to another place on the screen (a region), by the move buttons, by voice, or by
 *                              dragging it there with a finger or a mouse (`drag` on the piece, `drop` on each region)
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
 *   container  `default-<app>-part-<piece>` a piece of the app's own screen: its name, colours, spacing, size, collapse
 *   layout     (`arrange`)                  where the pieces of the app's own screen sit, region by region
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
  color: 'edit.color', space: 'edit.space', size: 'edit.size', move: 'edit.move', screen: 'edit.screen',
  /** Edit this (a hold or right-click on a menu, a menu item, a nav section or entry): edit mode on with that piece picked */
  this: 'edit.this',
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
export const EDIT_CHANGE_KINDS = Object.freeze(['collapse', 'expand', 'earlier', 'later', 'rename', 'hide', 'show', 'nav', 'menubar', 'reset', 'reset-all', 'color', 'space', 'size', 'move'] as const);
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

/* ---- the look of a piece of an app's own screen: only the skin's tokens, never a value of its own ---- */

/** The two sides of every skin: a colour is picked for both at once, or for one side. */
export const EDIT_SCHEMES = Object.freeze(['light', 'dark'] as const);
export type EditScheme = (typeof EDIT_SCHEMES)[number];
export const EDIT_COLOR_ROLES = Object.freeze(['background', 'text'] as const);
export type EditColorRole = (typeof EDIT_COLOR_ROLES)[number];
export interface EditColor { id: string; label: string; token: string }
/** The colours a piece can take, by role: palette tokens of the framework's token map, so every skin fills them in light and dark. */
export const EDIT_COLORS: Readonly<Record<EditColorRole, ReadonlyArray<EditColor>>> = Object.freeze({
  background: Object.freeze([
    { id: 'bg', label: 'Page', token: '--fx-bg' }, { id: 'surface', label: 'Surface', token: '--fx-surface' },
    { id: 'surface2', label: 'Raised', token: '--fx-surface2' }, { id: 'surface3', label: 'Top', token: '--fx-surface3' },
    { id: 'accent-soft', label: 'Soft accent', token: '--fx-accent-soft' }, { id: 'accent', label: 'Accent', token: '--fx-accent' },
    { id: 'info', label: 'Info', token: '--fx-info' }, { id: 'success', label: 'Success', token: '--fx-success' },
    { id: 'warning', label: 'Warning', token: '--fx-warning' }, { id: 'danger', label: 'Danger', token: '--fx-danger' },
  ]),
  text: Object.freeze([
    { id: 'text', label: 'Text', token: '--fx-text' }, { id: 'muted', label: 'Muted', token: '--fx-muted' },
    { id: 'accent', label: 'Accent', token: '--fx-accent' }, { id: 'accent-text', label: 'On accent', token: '--fx-accent-text' },
    { id: 'info', label: 'Info', token: '--fx-info' }, { id: 'success', label: 'Success', token: '--fx-success' },
    { id: 'warning', label: 'Warning', token: '--fx-warning' }, { id: 'danger', label: 'Danger', token: '--fx-danger' },
  ]),
});
export interface EditStep { id: string; label: string; token: string }
const stepLabels: Record<string, string> = { '2xs': 'Smallest', xs: 'Extra small', sm: 'Small', md: 'Medium', lg: 'Large', xl: 'Extra large', '2xl': 'Huge', '3xl': 'Huger', '4xl': 'Hugest' };
const steps = (ids: readonly string[], token: (id: string) => string): ReadonlyArray<EditStep> => Object.freeze(ids.map((id) => Object.freeze({ id, label: stepLabels[id]!, token: token(id) })));
/** The spacing a piece can take: the skin's density gap tokens, smallest first. */
export const EDIT_SPACE_STEPS = steps(['2xs', 'xs', 'sm', 'md', 'lg', 'xl', '2xl', '3xl', '4xl'], (id) => `--fx-dens-gap-${id}`);
/** The text size a piece can take: the skin's type scale tokens, smallest first. */
export const EDIT_SIZE_STEPS = steps(['2xs', 'xs', 'sm', 'md', 'lg', 'xl', '2xl'], (id) => `--fx-type-scale-${id}`);
/** Where "more" and "less" start from on a piece that has no step of its own. */
export const EDIT_STEP_START = 'md';
/** What a piece of an app's own screen is called by: a row, a section, or a plain part. */
export const SCREEN_PART_KINDS = Object.freeze(['row', 'section', 'part'] as const);
export type ScreenPartKind = (typeof SCREEN_PART_KINDS)[number];
/** The region a screen has when it names none. */
export const SCREEN_MAIN_REGION = Object.freeze({ id: 'main', label: 'Screen' });
/** The pointers a piece can be dragged with (the move buttons and voice do the same without one). */
export const EDIT_DRAG_POINTERS = Object.freeze(['touch', 'mouse', 'pen'] as const);
const PART_ID_MAX = 64;

/** console-control@1 addresses: the button that flips edit mode, an app's edit bar and a button of it, its layout. */
export const EDIT_TOGGLE_ADDRESS = `${DOCK_ADDRESS}/button:edit-mode`;
export const editBarAddress = (appId: string) => `${windowAddress(appId)}/toolbar:edit`;
export const editButtonAddress = (appId: string, button: string) => `${editBarAddress(appId)}/button:${button}`;
export const layoutAddress = (appId: string) => `${windowAddress(appId)}/function:layout`;
export const editAssetIds = (appId: string) => Object.freeze({
  layout: `default-${appId}-layout`, menu: appMenuId(appId), nav: appNavId(appId), container: (key: string) => `default-${appId}-${key}`,
  part: (key: string) => partAssetId(appId, key),
});
/** The address of a region of an app's own screen (where a piece is dropped). */
export const regionAddress = (appId: string, region: string) => `${windowAddress(appId)}/function:region-${slug(region)}`;
/** The address of a piece of an app's own screen. */
export const partAddress = (appId: string, owner: string, id: string) => `${windowAddress(appId)}/button:part-${owner === appId ? '' : `${slug(owner)}-`}${slug(id)}`;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x';
const command = (id: string) => `amberx.${id}`;
/** A short, steady hash (FNV-1a, base 36): what keeps a long asset id unique once it is cut to fit. */
const hash = (s: string) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(36); };
/** The asset a piece of an app's own screen is saved in; it always fits the asset id pattern (48 characters). */
function partAssetId(appId: string, key: string): string {
  const id = `default-${appId}-part-${slug(key)}`;
  if (id.length <= 48) return id;
  const tail = `-${hash(key)}`;
  return `${id.slice(0, 48 - tail.length).replace(/-+$/, '')}${tail}`;
}

/* ================================================================== types */

/** The look of a piece of an app's own screen, by the ids of `EDIT_COLORS` and the step ids; only what is set. */
export interface PartLook { background?: Partial<Record<EditScheme, string>>; text?: Partial<Record<EditScheme, string>>; space?: string; size?: string }
/** A region of an app's own screen: a place pieces sit in and can be moved to (a main column, a sidebar, a footer). */
export interface ScreenRegion { id: string; label: string }
/** A piece an app or one of its plugins draws on its own screen, as it ships. */
export interface ScreenPart {
  id: string; label: string;
  /** who draws it: the app, or one of its plugins (none = the app) */
  owner?: string;
  /** the region it ships in (none = the first one) */
  region?: string;
  kind?: ScreenPartKind;
  /** it ships collapsed */
  collapsed?: boolean;
  /** the look it ships with (none = the skin's own) */
  look?: PartLook;
}
/** What is on an app's own screen: its regions and its pieces, in the order they ship. */
export interface EditScreen { regions: ScreenRegion[]; parts: ScreenPart[] }
/** What was changed on one piece of an app's own screen. Only what differs from how it ships is set. */
export interface PartEdit { label?: string; collapsed?: boolean; look?: PartLook }

/** What was changed on one piece of a list (a menu, a nav section, or an item of one). Only what differs is set. */
export interface PieceEdit {
  id: string; label?: string;
  /** set only where it differs from how the app ships it: `false` shows a piece a landed tweak hid */
  hidden?: boolean;
  /** set only where it differs from how the app ships it */
  collapsed?: boolean; items?: PieceEdit[];
}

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
  /** the pieces of the app's own screen that were changed, by `<owner>/<id>`; not there when there is none */
  parts?: Record<string, PartEdit>;
  /** the regions whose pieces were moved: every piece in each, in order, by `<owner>/<id>`; not there when there is none */
  arrange?: Record<string, string[]>;
}

/** An asset change as it is saved: an asset@1 document of one of the framework's types. */
export interface EditAsset { $axf: 'asset@1'; type: 'layout' | 'app-menu' | 'nav-menu' | 'container'; id: string; name: string; version: string; description: string; tags: string[]; data: Record<string, unknown> }

export type EditPieceKind = 'menu' | 'menu-item' | 'nav-section' | 'nav-item' | 'layout' | 'section' | 'part';

/** One pick of a choice (a colour, a step): the press sends the action's command with these args. */
export interface EditChoice { id: string; label: string; args: Record<string, unknown>; on: boolean; /** the skin token it stands for */ token: string }

/** Something on the edit bar that is pressed: the registered command it runs, and where it is addressed. */
export interface EditAction {
  id: string; label: string; hint?: string; command: string; args: Record<string, unknown>; address: string;
  /** a choice that is the one in force */
  on?: boolean;
  /** it takes typed words (a new name), sent as `args[input.arg]`; `value` is what is there now */
  input?: { arg: string; label: string; value: string };
  /** set on a press that removes something: what to ask first; the press is sent again with `confirm: true` */
  confirm?: string;
  /** a pick of one of these (a colour, a spacing or size step); each is the command with its own args */
  choices?: EditChoice[];
  /** the sides of the skin a pick may be made for alone, sent as `args.scheme`; none sent = both */
  schemes?: readonly EditScheme[];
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
  /** a piece of the app's own screen: the region it is in now */
  region?: string;
  /** a piece of the app's own screen: its look now (ids), and who draws it */
  look?: PartLook;
  owner?: string;
  /** it can be dragged to another place: on a drop the port sends `command` with `args` plus `region` and `index` */
  drag?: { command: string; args: Record<string, unknown>; regions: string[]; pointers: readonly string[] };
}

/** A piece of the app's own screen as edited, as a port draws it: its look as skin tokens, light and dark. */
export interface EditedScreenPart {
  id: string; owner: string; label: string; kind: ScreenPartKind; collapsed: boolean; piece: string; address: string;
  look: PartLook;
  /** the skin tokens it is drawn with (`var(<token>)`); a side with none set is drawn as the skin draws it */
  tokens: { light: Partial<Record<EditColorRole, string>>; dark: Partial<Record<EditColorRole, string>>; space?: string; size?: string };
}
export interface EditedScreenRegion {
  id: string; label: string; address: string; parts: EditedScreenPart[];
  /** a piece dropped here: the command, sent with `piece` and `index` */
  drop: { command: string; args: Record<string, unknown> };
}
export interface EditedScreen { regions: EditedScreenRegion[] }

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
  /** the app's own screen as edited, region by region (null where nothing says what is on it) */
  screen: EditedScreen | null;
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
  /** what is on the app's own screen (said by `edit.screen` or the host); none = nothing to edit there */
  screen?: EditScreen | null;
}

export interface EditLeftovers {
  id: string; clean: boolean; picked: boolean;
  /** a row still saved (null = no store here to hold one) */
  saved: boolean | null;
  /** logged changes still saved (null = no store here to hold any) */
  changes: number | null;
}

/** How a piece stood before or after a tweak: only what a tweak can change. */
export interface EditPieceState {
  label?: string; hidden?: boolean; collapsed?: boolean; /** where it stands among its siblings, from 1 */ position?: number; nav?: NavSide; showMenubar?: boolean;
  /** a piece of the app's own screen: the region it is in, and its look */
  region?: string; look?: PartLook;
}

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
  /**
   * Drop this console's own copy of an app's tweaks that went live: only when the host's `live` says the landed tweaks
   * this image ships are merged, and only what reads the same as the app now ships (`settledEdits`). A tweak not sent
   * yet is never touched, nor is the change log. `dropped` = the saved row was rewritten.
   */
  settle(appId: string): Promise<{ app: string; live: boolean; dropped: boolean; assets: EditAsset[] }>;
  leftovers(appId: string): Promise<EditLeftovers>;
  /** resolves once nothing is being removed in the background */
  idle(): Promise<void>;
  /** stop listening to the shell */
  dispose(): void;
}

/* ================================================================== edits (pure) */

export const emptyEdits = (): AppEdits => ({ layout: {}, menus: [], nav: [], containers: [] });
export const editsEmpty = (e: AppEdits): boolean => e.layout.nav === undefined && e.layout.showMenubar === undefined && !e.menus.length && !e.nav.length && !e.containers.length && !e.opened?.length
  && !Object.keys(e.parts ?? {}).length && !Object.keys(e.arrange ?? {}).length;

const cleanEdit = (e: PieceEdit): PieceEdit => ({
  id: e.id, ...(e.label ? { label: e.label } : {}), ...(typeof e.hidden === 'boolean' ? { hidden: e.hidden } : {}), ...(typeof e.collapsed === 'boolean' ? { collapsed: e.collapsed } : {}),
  ...(e.items?.length ? { items: e.items.map(cleanEdit) } : {}),
});
const bare = (e: PieceEdit) => !e.label && e.hidden === undefined && e.collapsed === undefined && !e.items?.length;

/** A menu, menu item or nav entry that ships hidden: a landed tweak hid it (only a landed base says so). */
const shipsHidden = (x: unknown): boolean => isObj(x) && x.hidden === true;

/** Any saved value as a list of piece edits: what is not one is dropped, an id named twice counts once. */
function editList(raw: unknown, deep = true): PieceEdit[] {
  const out: PieceEdit[] = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    if (!isObj(r) || typeof r.id !== 'string' || !r.id || out.some((e) => e.id === r.id)) continue;
    const label = typeof r.label === 'string' ? r.label.trim().slice(0, EDIT_LABEL_MAX) : '';
    out.push(cleanEdit({ id: r.id, label, hidden: typeof r.hidden === 'boolean' ? r.hidden : undefined, collapsed: typeof r.collapsed === 'boolean' ? r.collapsed : undefined, items: deep ? editList(r.items, false) : [] }));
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
const moved = (by: -1 | 1, ships: ReadonlySet<string> = new Set()) => (list: PieceEdit[], id: string) => {
  const ids = list.map((e) => e.id);
  const i = ids.indexOf(id);
  let j = i + by;
  // hidden by an edit, or shipped hidden (a landed tweak) and not shown again
  while (j >= 0 && j < list.length && (list[j]!.hidden ?? ships.has(list[j]!.id))) j += by;
  if (i < 0 || j < 0 || j >= list.length) throw new ShellError('invalid', by < 0 ? 'It is already the first one.' : 'It is already the last one.');
  const next = [...list];
  const [it] = next.splice(i, 1);
  next.splice(j, 0, it!);
  return next;
};

/* ================================================================== the app's own screen (pure) */

const text64 = (v: unknown, max = EDIT_LABEL_MAX) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');
const partIdOk = (v: string) => !!v && !v.includes('/') && v.length <= PART_ID_MAX;
/** A piece's key in the edits: `<owner>/<id>`. */
export const partKey = (p: { owner?: string; id: string }, appId: string) => `${p.owner || appId}/${p.id}`;
const keyParts = (key: string) => { const at = key.indexOf('/'); return { owner: key.slice(0, at), id: key.slice(at + 1) }; };

/** A look as saved: only colours of `EDIT_COLORS` and steps there are; nothing set = undefined. */
export function cleanLook(raw: unknown): PartLook | undefined {
  if (!isObj(raw)) return undefined;
  const out: PartLook = {};
  for (const role of EDIT_COLOR_ROLES) {
    const r = raw[role];
    if (!isObj(r)) continue;
    const sides: Partial<Record<EditScheme, string>> = {};
    for (const side of EDIT_SCHEMES) if (typeof r[side] === 'string' && EDIT_COLORS[role].some((c) => c.id === r[side])) sides[side] = r[side] as string;
    if (Object.keys(sides).length) out[role] = sides;
  }
  if (typeof raw.space === 'string' && EDIT_SPACE_STEPS.some((x) => x.id === raw.space)) out.space = raw.space;
  if (typeof raw.size === 'string' && EDIT_SIZE_STEPS.some((x) => x.id === raw.size)) out.size = raw.size;
  return Object.keys(out).length ? out : undefined;
}
/** One look over another: what `over` sets wins, side by side. */
function lookOver(under: PartLook | undefined, over: PartLook | undefined): PartLook {
  const out: PartLook = {};
  for (const role of EDIT_COLOR_ROLES) { const sides = { ...(under?.[role] ?? {}), ...(over?.[role] ?? {}) }; if (Object.keys(sides).length) out[role] = sides; }
  const space = over?.space ?? under?.space; if (space) out.space = space;
  const size = over?.size ?? under?.size; if (size) out.size = size;
  return out;
}
/** Only what `now` sets that `shipped` does not already have. */
function lookDiff(now: PartLook | undefined, shipped: PartLook | undefined): PartLook | undefined {
  const out: PartLook = {};
  for (const role of EDIT_COLOR_ROLES) {
    const sides: Partial<Record<EditScheme, string>> = {};
    for (const side of EDIT_SCHEMES) { const v = now?.[role]?.[side]; if (v && v !== shipped?.[role]?.[side]) sides[side] = v; }
    if (Object.keys(sides).length) out[role] = sides;
  }
  if (now?.space && now.space !== shipped?.space) out.space = now.space;
  if (now?.size && now.size !== shipped?.size) out.size = now.size;
  return Object.keys(out).length ? out : undefined;
}
/** A look as the skin tokens it is drawn with. */
export function lookTokens(look: PartLook): EditedScreenPart['tokens'] {
  const side = (s: EditScheme) => {
    const out: Partial<Record<EditColorRole, string>> = {};
    for (const role of EDIT_COLOR_ROLES) { const id = look[role]?.[s]; const c = id ? EDIT_COLORS[role].find((x) => x.id === id) : undefined; if (c) out[role] = c.token; }
    return out;
  };
  const space = EDIT_SPACE_STEPS.find((x) => x.id === look.space)?.token;
  const size = EDIT_SIZE_STEPS.find((x) => x.id === look.size)?.token;
  return { light: side('light'), dark: side('dark'), ...(space ? { space } : {}), ...(size ? { size } : {}) };
}

/**
 * What is on an app's own screen, made safe: regions with an id and a name (none = one main region), pieces with an
 * id, a name and a region there is (none named, or one that is not there = the first), each id once per owner.
 */
export function normalizeScreen(appId: string, raw: unknown, o: { /** keep a region a piece names even when this screen does not list it (one owner's part of a screen) */ loose?: boolean } = {}): EditScreen | null {
  if (!isObj(raw)) return null;
  const regions: ScreenRegion[] = [];
  for (const r of Array.isArray(raw.regions) ? raw.regions : []) {
    const id = isObj(r) ? text64(r.id, PART_ID_MAX) : '';
    if (id && partIdOk(id) && !regions.some((x) => x.id === id)) regions.push({ id, label: text64((r as Record<string, unknown>).label) || id });
  }
  const parts: ScreenPart[] = [];
  for (const p of Array.isArray(raw.parts) ? raw.parts : []) {
    if (!isObj(p)) continue;
    const id = text64(p.id, PART_ID_MAX);
    const owner = text64(p.owner, PART_ID_MAX) || appId;
    if (!partIdOk(id) || !partIdOk(owner) || parts.some((x) => x.id === id && x.owner === owner)) continue;
    const named = text64(p.region, PART_ID_MAX);
    const keep = regions.some((r) => r.id === named) || (o.loose === true && partIdOk(named));
    if (!keep && !regions.length) regions.push({ ...SCREEN_MAIN_REGION });
    const region = keep ? named : regions[0]!.id;
    const look = cleanLook(p.look);
    parts.push({
      id, owner, label: text64(p.label) || id, region, kind: (SCREEN_PART_KINDS as readonly unknown[]).includes(p.kind) ? (p.kind as ScreenPartKind) : 'part',
      ...(p.collapsed === true ? { collapsed: true } : {}), ...(look ? { look } : {}),
    });
  }
  return parts.length ? { regions, parts } : null;
}
/** Several screens said by several owners as one: the app's regions first, each piece once. */
export function mergeScreens(appId: string, list: ReadonlyArray<EditScreen | null | undefined>): EditScreen | null {
  return normalizeScreen(appId, { regions: list.flatMap((x) => x?.regions ?? []), parts: list.flatMap((x) => x?.parts ?? []) });
}

/** The pieces of each region as the app ships them, by key. */
const shippedOrder = (screen: EditScreen, appId: string, region: string) => screen.parts.filter((p) => p.region === region).map((p) => partKey(p, appId));
/**
 * The pieces of each region as edited, by key: a region that was arranged lists its pieces in its own order; a
 * piece no arranged region names stays where it ships, after the arranged ones.
 */
function arrangement(screen: EditScreen, appId: string, arrange: AppEdits['arrange']): Record<string, string[]> {
  const keys = new Set(screen.parts.map((p) => partKey(p, appId)));
  const out: Record<string, string[]> = Object.fromEntries(screen.regions.map((r) => [r.id, [] as string[]]));
  const used = new Set<string>();
  for (const r of screen.regions) for (const k of arrange?.[r.id] ?? []) if (keys.has(k) && !used.has(k)) { out[r.id]!.push(k); used.add(k); }
  for (const p of screen.parts) { const k = partKey(p, appId); if (!used.has(k)) out[p.region!]!.push(k); }
  return out;
}
/** An arrangement as it is saved: only the regions that differ from how they ship. */
function arrangedAs(screen: EditScreen, appId: string, lists: Record<string, string[]>): AppEdits['arrange'] {
  const out: Record<string, string[]> = {};
  for (const r of screen.regions) { const l = lists[r.id] ?? []; if (l.join('\u0000') !== shippedOrder(screen, appId, r.id).join('\u0000')) out[r.id] = l; }
  return Object.keys(out).length ? out : undefined;
}
const withArrange = (e: AppEdits, arrange: AppEdits['arrange']): AppEdits => { const { arrange: _a, ...rest } = e; return arrange ? { ...rest, arrange } : rest; };
const withParts = (e: AppEdits, parts: Record<string, PartEdit>): AppEdits => { const { parts: _p, ...rest } = e; return Object.keys(parts).length ? { ...rest, parts } : rest; };

/**
 * The screen and the piece a piece id names, or a ShellError when the app does not draw it. `base.screen` is as
 * `normalizeScreen` gives it (every piece names its owner), as every base edit mode makes is.
 */
function partOf(base: EditBase, pieceId: string): { screen: EditScreen; part: ScreenPart; key: string; appId: string } {
  const at = parsePiece(pieceId);
  const appId = at?.group ?? '';
  const screen = at && at.kind === 'part' ? normalizeScreen(appId, base.screen) : null;
  const part = screen?.parts.find((p) => p.owner === at!.group && p.id === at!.item);
  if (!screen || !part) throw new ShellError('not_available', 'That piece is not on the screen.');
  return { screen, part, key: partKey(part, appId), appId };
}
/** A change on one piece of the app's own screen; only what differs from how it ships is kept. */
function onPart(base: EditBase, e: AppEdits, pieceId: string, fn: (now: PartEdit, shipped: ScreenPart) => PartEdit): AppEdits {
  const { part, key } = partOf(base, pieceId);
  const next = fn({ ...(e.parts?.[key] ?? {}) }, part);
  const out: PartEdit = {};
  const label = text64(next.label);
  if (label && label !== part.label) out.label = label;
  if (typeof next.collapsed === 'boolean' && next.collapsed !== (part.collapsed === true)) out.collapsed = next.collapsed;
  const look = lookDiff(cleanLook(next.look), part.look);
  if (look) out.look = look;
  const parts = { ...(e.parts ?? {}) };
  if (Object.keys(out).length) parts[key] = out; else delete parts[key];
  return withParts(e, parts);
}
/** Put a piece of the app's own screen at `index` of `region` (none = the end; past the end = the end). */
function placed(base: EditBase, e: AppEdits, pieceId: string, region: string, index?: number): AppEdits {
  const { screen, key, appId } = partOf(base, pieceId);
  if (!screen.regions.some((r) => r.id === region)) throw new ShellError('not_available', 'There is no such place on the screen.');
  const lists = arrangement(screen, appId, e.arrange);
  for (const r of Object.keys(lists)) lists[r] = lists[r]!.filter((k) => k !== key);
  const list = lists[region]!;
  const at = index === undefined || !Number.isFinite(index) ? list.length : Math.max(0, Math.min(list.length, Math.floor(index)));
  list.splice(at, 0, key);
  return withArrange(e, arrangedAs(screen, appId, lists));
}
/** Move a piece of the app's own screen one place up (-1) or down (1) in its region. */
function partStepped(base: EditBase, e: AppEdits, pieceId: string, by: -1 | 1): AppEdits {
  const { screen, key, appId } = partOf(base, pieceId);
  const lists = arrangement(screen, appId, e.arrange);
  const region = Object.keys(lists).find((r) => lists[r]!.includes(key))!;
  const i = lists[region]!.indexOf(key);
  if (i + by < 0 || i + by >= lists[region]!.length) throw new ShellError('invalid', by < 0 ? 'It is already the first one.' : 'It is already the last one.');
  return placed(base, e, pieceId, region, i + by);
}
/** A piece of the app's own screen put back as it ships: its look, name and collapse, and its place. */
function partPutBack(base: EditBase, e: AppEdits, pieceId: string): AppEdits {
  const { screen, part, key, appId } = partOf(base, pieceId);
  const parts = { ...(e.parts ?? {}) };
  delete parts[key];
  const lists = arrangement(screen, appId, e.arrange);
  for (const r of Object.keys(lists)) lists[r] = lists[r]!.filter((k) => k !== key);
  // back where it ships: before the first piece that ships after it and is still in that region
  const shipped = shippedOrder(screen, appId, part.region!);
  const later = shipped.slice(shipped.indexOf(key) + 1);
  const list = lists[part.region!]!;
  const at = list.findIndex((k) => later.includes(k));
  list.splice(at < 0 ? list.length : at, 0, key);
  return withArrange(withParts(e, parts), arrangedAs(screen, appId, lists));
}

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
  if (edits.layout.nav !== undefined || edits.layout.showMenubar !== undefined || edits.arrange) {
    out.push(asset('layout', ids.layout, `${app.label} layout`, `The layout of ${app.label} as edited on screen (edit mode).`,
      { ...APP_LAYOUT, nav: edits.layout.nav ?? shippedLayout(base).nav, showMenubar: edits.layout.showMenubar ?? shippedLayout(base).showMenubar, ...(edits.arrange ? { arrange: edits.arrange } : {}) }));
  }
  if (edits.menus.length) out.push(asset('app-menu', ids.menu, `${app.label} menu`, `The menus of ${app.label} as edited on screen (edit mode): their order, names and what is hidden.`, { menus: edits.menus.map(cleanEdit) }));
  if (edits.nav.length) out.push(asset('nav-menu', ids.nav, `${app.label} navigation`, `The navigation of ${app.label} as edited on screen (edit mode): its order, names, collapsed sections and hidden entries.`, { style: 'list', sections: edits.nav.map(cleanEdit) }));
  for (const key of edits.containers) {
    out.push(asset('container', ids.container(key), `${app.label} ${key.replace(/-/g, ' ')}`, `A section of ${app.label} made to collapse on screen (edit mode).`, { ...APP_CONTAINER, collapsible: true, collapsed: true }));
  }
  for (const key of edits.opened ?? []) {
    out.push(asset('container', ids.container(key), `${app.label} ${key.replace(/-/g, ' ')}`, `A section of ${app.label} that ships collapsed, opened again on screen (edit mode).`, { ...APP_CONTAINER, collapsible: true, collapsed: false }));
  }
  for (const key of Object.keys(edits.parts ?? {}).sort()) {
    const e = edits.parts![key]!;
    const { owner, id } = keyParts(key);
    const look = cleanLook(e.look);
    out.push(asset('container', ids.part(key), `${app.label} ${e.label ?? id}`, `A piece of ${app.label}'s own screen as edited on screen (edit mode): its name, colours, spacing, size and collapse.`, {
      ...APP_CONTAINER, collapsible: e.collapsed !== undefined, ...(e.collapsed !== undefined ? { collapsed: e.collapsed } : {}),
      part: { owner, id }, edit: { ...(e.label ? { label: e.label } : {}), ...(e.collapsed !== undefined ? { collapsed: e.collapsed } : {}), ...(look ? { look } : {}) },
      ...(look ? { tokens: lookTokens(look) } : {}),
    }));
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
      if (isObj(d.arrange)) {
        const arrange: Record<string, string[]> = {};
        for (const [r, list] of Object.entries(d.arrange)) {
          const keys = (Array.isArray(list) ? list : []).filter((k): k is string => typeof k === 'string' && /^[^/]+\/[^/]+$/.test(k));
          if (keys.length) arrange[r] = [...new Set(keys)];
        }
        if (Object.keys(arrange).length) out.arrange = arrange;
      }
    } else if (a.type === 'container' && isObj(d.part) && typeof d.part.owner === 'string' && typeof d.part.id === 'string' && partIdOk(d.part.owner) && partIdOk(d.part.id) && isObj(d.edit) && a.id === ids.part(`${d.part.owner}/${d.part.id}`)) {
      const e: PartEdit = {};
      const label = text64(d.edit.label);
      if (label) e.label = label;
      if (typeof d.edit.collapsed === 'boolean') e.collapsed = d.edit.collapsed;
      const look = cleanLook(d.edit.look);
      if (look) e.look = look;
      if (Object.keys(e).length) out.parts = { ...(out.parts ?? {}), [`${d.part.owner}/${d.part.id}`]: e };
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
  layout: 'layout', section: (id: string) => `section:${id}`, part: (owner: string, id: string) => `part:${owner}/${id}`,
});
/** The key a collapsing section is saved under (the tail of its container asset's id). */
export const sectionKey = (sectionId: string) => `settings-${sectionId}`;
/** A piece id taken apart: its kind, its group (a menu, a nav section, a section) and its item. */
export function parsePiece(id: unknown): { kind: EditPieceKind; group: string; item: string | null } | null {
  if (id === pieceIds.layout) return { kind: 'layout', group: '', item: null };
  const m = typeof id === 'string' ? id.match(/^(menu|menu-item|nav-section|nav-item|section|part):(.+)$/) : null;
  if (!m) return null;
  const kind = m[1] as EditPieceKind;
  if (kind !== 'menu-item' && kind !== 'nav-item' && kind !== 'part') return { kind, group: m[2]!, item: null };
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
        return { ...it, label: ie?.label ?? it.label, hidden: ie?.hidden ?? shipsHidden(it), changed: !!ie && !bare(ie) };
      });
      return { id: m.id, label: e?.label ?? m.label, hidden: e?.hidden ?? shipsHidden(m), changed: !!e && (!!e.label || e.hidden !== undefined), items, address: `${win}/button:menu-${m.id}` };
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
        return { ...it, label: ie?.label ?? it.label, hidden: ie?.hidden ?? shipsHidden(it), changed: !!ie && !bare(ie) };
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

  /* ---- the app's own screen ---- */
  let screen: EditedScreen | null = null;
  const own = normalizeScreen(app.id, base.screen);
  if (own) {
    const lists = arrangement(own, app.id, edits.arrange);
    const kindWord: Record<ScreenPartKind, string> = { row: 'row', section: 'section', part: 'piece' };
    const drawn = (key: string): EditedScreenPart => {
      const p = own.parts.find((x) => partKey(x, app.id) === key)!;
      const e = edits.parts?.[key];
      const look = lookOver(p.look, e?.look);
      return {
        id: p.id, owner: p.owner!, label: e?.label ?? p.label, kind: p.kind ?? 'part', collapsed: e?.collapsed ?? p.collapsed === true,
        piece: pieceIds.part(p.owner!, p.id), address: partAddress(app.id, p.owner!, p.id), look, tokens: lookTokens(look),
      };
    };
    screen = {
      regions: own.regions.map((r) => ({
        id: r.id, label: r.label, address: regionAddress(app.id, r.id), parts: lists[r.id]!.map(drawn),
        drop: { command: command(EDIT_COMMANDS.move), args: { app: app.id, region: r.id } },
      })),
    };
    const shippedRegion = (key: string) => own.parts.find((x) => partKey(x, app.id) === key)!.region!;
    for (const r of screen.regions) {
      r.parts.forEach((part, i) => {
        const key = `${part.owner}/${part.id}`;
        const piece = part.piece;
        // like a nav entry: its own edits or another place count; standing one place over because another moved does not
        const changed = !!edits.parts?.[key] || shippedRegion(key) !== r.id;
        const colour = (role: EditColorRole, label: string): EditAction => {
          const now = part.look[role];
          return act(`color-${role}`, label, EDIT_COMMANDS.color, { piece, role }, {
            hint: 'Pick a colour of the skin. It is used in light and dark, or pick a side to change only that one.', schemes: EDIT_SCHEMES,
            choices: EDIT_COLORS[role].map((c) => ({ id: c.id, label: c.label, token: c.token, args: { app: app.id, piece, role, color: c.id }, on: now?.light === c.id && now?.dark === c.id })),
          });
        };
        const stepper = (id: 'space' | 'size', label: string, list: ReadonlyArray<EditStep>, hint: string): EditAction =>
          act(id, label, EDIT_COMMANDS[id], { piece }, { hint, choices: list.map((x) => ({ id: x.id, label: x.label, token: x.token, args: { app: app.id, piece, step: x.id }, on: part.look[id] === x.id })) });
        pieces.push({
          id: piece, kind: 'part', label: part.label, name: `${part.label} ${kindWord[part.kind]}`, address: part.address,
          asset: { type: 'container', id: ids.part(key) }, hidden: false, collapsed: part.collapsed, changed, region: r.id, look: part.look, owner: part.owner,
          drag: { command: command(EDIT_COMMANDS.move), args: { app: app.id, piece }, regions: own.regions.map((x) => x.id), pointers: EDIT_DRAG_POINTERS },
          actions: [
            part.collapsed ? act('expand', 'Expand', EDIT_COMMANDS.expand, { piece }, { hint: 'It opens again.' }) : act('collapse', 'Collapse', EDIT_COMMANDS.collapse, { piece }, { hint: 'It folds up under its name; a press on the name opens it.' }),
            ...moves(piece, { earlier: i > 0, later: i < r.parts.length - 1 }, 'Move up', 'Move down'),
            ...own.regions.filter((x) => x.id !== r.id).map((x) => act(`move-${slug(x.id)}`, `Move to ${x.label}`, EDIT_COMMANDS.move, { piece, region: x.id }, { hint: `It goes to the end of ${x.label}. Or drag it there.` })),
            renameOf(piece, part.label),
            colour('background', 'Background colour'), colour('text', 'Text colour'),
            stepper('space', 'Spacing', EDIT_SPACE_STEPS, 'The room around and inside it, in the skin\'s spacing steps.'),
            stepper('size', 'Text size', EDIT_SIZE_STEPS, 'Its text size, in the skin\'s type steps.'),
            ...(changed ? [resetOf(piece)] : []),
          ],
        });
      });
    }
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
    ...(changed ? { resetAll: act('reset-all', 'Reset every edit', EDIT_COMMANDS.resetAll, {}, { hint: `Every piece of ${app.label} goes back to how it shipped.`, confirm: `Reset every edit of ${app.label}? Its menus, navigation, layout, sections and screen go back to how they shipped.` }) } : {}),
    done: { id: 'done', label: 'Done', hint: 'Leave edit mode', command: command(EDIT_COMMANDS.off), args: {}, address: editButtonAddress(app.id, 'done') },
  } : null;

  return { $axf: EDIT_FRAME, app: app.id, changed, layout, nav, menu, menuPieces, sections, screen, pieces: state.on ? pieces : [], picked: picked?.id ?? null, bar };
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
  if (now.kind === 'part') {
    const mates = pieces.filter((p) => p.kind === 'part' && p.region === now.region);
    return { label: now.label, collapsed: now.collapsed, region: now.region, position: mates.findIndex((p) => p.id === now.id) + 1, look: now.look ?? {} };
  }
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
      case 'move': return `Moved ${name} to ${normalizeScreen(app.id, base.screen)?.regions.find((r) => r.id === to?.region)?.label ?? 'another place'}`;
      case 'color': {
        for (const role of EDIT_COLOR_ROLES) {
          const a = from?.look?.[role] ?? {};
          const b = to?.look?.[role] ?? {};
          const sides = EDIT_SCHEMES.filter((s) => a[s] !== b[s]);
          if (!sides.length) continue;
          const label = (id?: string) => EDIT_COLORS[role].find((c) => c.id === id)?.label ?? 'the skin\'s own';
          const said = sides.length === 2 && b.light === b.dark ? label(b.light) : sides.map((s) => `${label(b[s])} in ${s}`).join(', ');
          return `Gave ${name} the ${role} colour ${said}`;
        }
        return `Changed the colours of ${name}`;
      }
      case 'space': return `Set the spacing of ${name} to ${EDIT_SPACE_STEPS.find((x) => x.id === to?.look?.space)?.label ?? 'the skin\'s own'}`;
      case 'size': return `Set the text size of ${name} to ${EDIT_SIZE_STEPS.find((x) => x.id === to?.look?.size)?.label ?? 'the skin\'s own'}`;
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
  if (p.kind === 'part') return onPart(base, e, p.id, (now) => { const { collapsed: _c, ...rest } = now; return to === null ? rest : { ...rest, collapsed: to }; });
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
/** Hide a piece or show it again. Only what differs from how it ships is kept: showing what a landed tweak hid is an edit. */
function hiddenTo(base: EditBase, e: AppEdits, p: Pick<EditPiece, 'id' | 'kind'>, to: boolean): AppEdits {
  const at = parsePiece(p.id)!;
  const groups: ReadonlyArray<{ id: string; items: ReadonlyArray<Listed> }> = p.kind === 'menu' || p.kind === 'menu-item' ? base.menu?.menus ?? [] : base.nav?.sections ?? [];
  const g = groups.find((x) => x.id === at.group);
  const ships = shipsHidden(at.item === null ? g : g?.items.find((x) => x.id === at.item));
  return onList(base, e, p, patched({ hidden: to === ships ? undefined : to }));
}
/** A piece put back as the app ships it. */
function putBack(base: EditBase, e: AppEdits, p: Pick<EditPiece, 'id' | 'kind'>): AppEdits {
  if (p.kind === 'layout') return { ...e, layout: {} };
  if (p.kind === 'section') return collapsedTo(base, e, p, null);
  if (p.kind === 'part') return partPutBack(base, e, p.id);
  return onList(base, e, p, patched({ label: undefined, hidden: undefined, collapsed: undefined }));
}
/** A piece moved one place among the ones showing (-1 earlier, 1 later). */
function stepped(base: EditBase, e: AppEdits, p: Pick<EditPiece, 'id' | 'kind'>, by: -1 | 1): AppEdits {
  if (p.kind === 'part') return partStepped(base, e, p.id, by);
  const at = parsePiece(p.id)!;
  const groups: ReadonlyArray<{ id: string; items: ReadonlyArray<Listed> }> = p.kind === 'menu' || p.kind === 'menu-item' ? base.menu?.menus ?? [] : base.nav?.sections ?? [];
  const list: ReadonlyArray<Listed> = at.item === null ? groups : groups.find((g) => g.id === at.group)?.items ?? [];
  return onList(base, e, p, moved(by, new Set(list.filter(shipsHidden).map((x) => x.id))));
}
/** A piece given a name (undefined = the name it ships with). */
function labelled(base: EditBase, e: AppEdits, p: Pick<EditPiece, 'id' | 'kind'>, label: string | undefined): AppEdits {
  return p.kind === 'part' ? onPart(base, e, p.id, (now) => { const { label: _l, ...rest } = now; return label ? { ...rest, label } : rest; }) : onList(base, e, p, patched({ label }));
}
/** A piece of the app's own screen given a colour for a role, on both sides of the skin or one (`color` null = the skin's own). */
function coloured(base: EditBase, e: AppEdits, p: Pick<EditPiece, 'id' | 'kind'>, role: EditColorRole, color: string | null, sides: readonly EditScheme[]): AppEdits {
  return onPart(base, e, p.id, (now, shipped) => {
    const look = lookOver(shipped.look, now.look);
    const next = { ...(look[role] ?? {}) };
    for (const s of sides) { if (color) next[s] = color; else if (shipped.look?.[role]?.[s]) next[s] = shipped.look[role]![s]!; else delete next[s]; }
    return { ...now, look: { ...look, [role]: next } };
  });
}
/** A piece of the app's own screen given a spacing or a text size step (null = the skin's own). */
function stepTo(base: EditBase, e: AppEdits, p: Pick<EditPiece, 'id' | 'kind'>, what: 'space' | 'size', step: string | null): AppEdits {
  return onPart(base, e, p.id, (now, shipped) => {
    const look: PartLook = lookOver(shipped.look, now.look);
    const back = shipped.look?.[what];
    if (step) look[what] = step; else if (back) look[what] = back; else delete look[what];
    return { ...now, look };
  });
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
  if (at.kind === 'part') return normalizeScreen(at.group, base.screen)?.parts.find((x) => x.owner === at.group && x.id === at.item)?.label;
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
    case 'earlier': return stepped(base, e, piece, -1);
    case 'later': return stepped(base, e, piece, 1);
    case 'hide': return hiddenTo(base, e, piece, true);
    case 'show': return hiddenTo(base, e, piece, false);
    case 'rename': {
      const label = typeof to?.label === 'string' ? to.label.trim().slice(0, EDIT_LABEL_MAX) : '';
      if (!label) throw new ShellError('invalid', 'The change does not say the new name.');
      return labelled(base, e, piece, label === shippedLabel(base, piece.id) ? undefined : label);
    }
    case 'move': {
      if (typeof to?.region !== 'string') throw new ShellError('invalid', 'The change does not say where the piece went.');
      return placed(base, e, piece.id, to.region, typeof to.position === 'number' ? to.position - 1 : undefined);
    }
    case 'color': case 'space': case 'size': {
      const look = cleanLook(to?.look) ?? {};
      let next = e;
      if (change === 'color') for (const role of EDIT_COLOR_ROLES) for (const side of EDIT_SCHEMES) next = coloured(base, next, piece, role, look[role]?.[side] ?? null, [side]);
      else next = stepTo(base, next, piece, change, look[change] ?? null);
      return next;
    }
    case 'nav': return (NAV_SIDES as readonly unknown[]).includes(to?.nav) ? layoutTo(base, e, { nav: to!.nav }) : e;
    default: return typeof to?.showMenubar === 'boolean' ? layoutTo(base, e, { showMenubar: to.showMenubar }) : e;
  }
}

/**
 * What an app's screens are once its landed tweaks are in: the base every edit made here is made on. A landed tweak
 * is how the app ships: a menu it hid ships hidden (still a piece, so edit mode can show it again), a name it gave is
 * the name, a section it collapsed ships collapsed (and can be opened again by an edit).
 */
export function landedBase(app: { id: string; label: string }, raw: EditBase, landed: AppEdits): EditBase {
  if (editsEmpty(landed)) return raw;
  const v = appEditView(app, raw, landed);
  const hide = (h: boolean | undefined, was: unknown) => ((h ?? shipsHidden(was)) ? { hidden: true as const } : {});
  /** one list as it ships with the landed tweaks in: their order and names, what they hid marked hidden */
  const shipped = <T extends Listed & { label?: string }>(list: ReadonlyArray<T>, edits: ReadonlyArray<PieceEdit>): T[] => arranged(list, edits).map((x) => {
    const { hidden: _h, ...rest } = x as T & { hidden?: boolean };
    const e = edits.find((y) => y.id === x.id);
    return { ...rest, ...(e?.label ? { label: e.label } : {}), ...hide(e?.hidden, x) } as T;
  });
  return {
    nav: raw.nav ? {
      ...raw.nav,
      sections: arranged(raw.nav.sections, landed.nav).map(({ collapsed: ships, items, ...sec }) => {
        const e = landed.nav.find((y) => y.id === sec.id);
        const label = e?.label ?? sec.label;
        return { ...sec, ...(label !== undefined ? { label } : {}), ...((e?.collapsed ?? ships === true) ? { collapsed: true } : {}), items: shipped(items, e?.items ?? []) };
      }),
    } : null,
    menu: raw.menu ? { ...raw.menu, menus: shipped(raw.menu.menus, landed.menus).map((m) => ({ ...m, items: shipped(raw.menu!.menus.find((x) => x.id === m.id)!.items, landed.menus.find((y) => y.id === m.id)?.items ?? []) })) } : null,
    sections: raw.sections,
    ...(v.screen ? { screen: { regions: v.screen.regions.map(({ id, label }) => ({ id, label })), parts: v.screen.regions.flatMap((r) => r.parts.map((p) => ({
      id: p.id, owner: p.owner, label: p.label, region: r.id, kind: p.kind, ...(p.collapsed ? { collapsed: true } : {}), ...(Object.keys(p.look).length ? { look: p.look } : {}),
    }))) } } : raw.screen !== undefined ? { screen: raw.screen } : {}),
    layout: { nav: v.layout.nav, showMenubar: v.layout.showMenubar },
    collapsed: [...new Set([...(raw.collapsed ?? []).filter((k) => !landed.opened?.includes(k)), ...landed.containers])],
  };
}

/**
 * An app's own edits with what it already ships taken out: after its tweaks were landed and went live, the console
 * they were made on holds them twice (as its own edits and in the image). What reads the same as `base` (the app as it
 * ships, landed tweaks in) is dropped; everything else stays exactly as it was, so a tweak not sent yet is kept. A
 * piece the base does not know (a plugin's screen not said yet, a menu not loaded) is kept as it is too.
 */
export function settledEdits(appId: string, base: EditBase, e: AppEdits): AppEdits {
  const list = (ships: ReadonlyArray<Listed & { label?: string; hidden?: boolean; collapsed?: boolean; items?: ReadonlyArray<Listed> }>, edits: ReadonlyArray<PieceEdit>, deep: boolean): PieceEdit[] => {
    const out = edits.map((x): PieceEdit => {
      const b = ships.find((y) => y.id === x.id);
      if (!b) return x;
      return {
        id: x.id,
        ...(x.label && x.label !== b.label ? { label: x.label } : {}),
        ...(typeof x.hidden === 'boolean' && x.hidden !== shipsHidden(b) ? { hidden: x.hidden } : {}),
        ...(typeof x.collapsed === 'boolean' && x.collapsed !== (b.collapsed === true) ? { collapsed: x.collapsed } : {}),
        ...(deep && x.items?.length ? { items: list((b.items ?? []) as typeof ships, x.items, false) } : {}),
      };
    });
    return pruned(out, ships);
  };
  const { parts: _p, arrange: _a, opened: _o, ...rest } = e;
  const out: AppEdits = {
    ...rest,
    layout: layoutTo(base, e, {}).layout,
    menus: list(base.menu?.menus ?? [], e.menus, true),
    nav: list(base.nav?.sections ?? [], e.nav, true),
    containers: e.containers.filter((k) => base.collapsed?.includes(k) !== true),
  };
  const opened = (e.opened ?? []).filter((k) => base.collapsed?.includes(k) === true);
  if (opened.length) out.opened = opened;
  const screen = normalizeScreen(appId, base.screen);
  const known = (key: string) => !!screen?.parts.some((x) => partKey(x, appId) === key);
  const parts: Record<string, PartEdit> = {};
  for (const [key, pe] of Object.entries(e.parts ?? {})) {
    if (!known(key)) { parts[key] = pe; continue; }
    const part = screen!.parts.find((x) => partKey(x, appId) === key)!;
    const kept: PartEdit = {};
    if (pe.label && pe.label !== part.label) kept.label = pe.label;
    if (typeof pe.collapsed === 'boolean' && pe.collapsed !== (part.collapsed === true)) kept.collapsed = pe.collapsed;
    const look = lookDiff(pe.look, part.look);
    if (look) kept.look = look;
    if (Object.keys(kept).length) parts[key] = kept;
  }
  if (Object.keys(parts).length) out.parts = parts;
  // where the pieces sit: settled only when the base knows every piece the arrangement names (else kept whole)
  const named = Object.values(e.arrange ?? {}).flat();
  const arrange = screen && named.every(known) && Object.keys(e.arrange ?? {}).every((r) => screen.regions.some((x) => x.id === r)) ? arrangedAs(screen, appId, arrangement(screen, appId, e.arrange)) : e.arrange;
  if (arrange && Object.keys(arrange).length) out.arrange = arrange;
  return out;
}

/* ================================================================== edit mode */

export function createAppEdit(o: { shell: AmberxShell; apps?: AppRegistry | null; settings?: AppSettings | null; store?: ShellStoreSource; /** the clock a logged tweak is stamped by (the host's, unless a test hands one in) */ now?: () => Date; /** the landed tweaks an app ships with (asset@1 documents that came with the image); none = no app has any */ landed?: (appId: string) => unknown; /** what is on an app's own screen, where the host knows it (`edit.screen` adds what the app and its plugins say) */ screen?: (appId: string) => unknown;
  /**
   * Whether the landed tweaks this image ships for an app are live (merged into main, not a branch showing in the
   * sandbox): only then does `settle` drop this console's own copy of them. None = never (nothing is ever dropped).
   */
  live?: (appId: string) => boolean | Promise<boolean> }): AppEdit {
  const { shell } = o;
  const { cleanPhrase } = shell.engines.get('console-control-voice');

  let on = false;
  let picked: { app: string; piece: string } | null = null;
  /** every id this has seen installed as an app: what an uninstall has a row to clear for */
  const known = new Set<string>();
  /** what each app's own screen shows, as the app and each of its plugins said (`edit.screen`): app → owner → screen */
  const said = new Map<string, Map<string, EditScreen>>();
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
    const own = mergeScreens(app.id, [normalizeScreen(app.id, o.screen ? o.screen(app.id) : null), ...(said.get(app.id)?.values() ?? [])]);
    return { nav: o.apps?.nav(app.id) ?? null, menu: o.apps?.menu(app.id, w) ?? null, sections: (screen?.sections ?? []).map((s) => ({ id: s.id, label: s.label })), ...(own ? { screen: own } : {}) };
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
  /** the piece offers that change (`color` is offered as `color-background` and `color-text`) */
  const has = (action: string) => (p: EditPiece) => p.actions.some((a) => a.id === action || (action === 'color' && a.id.startsWith('color-')));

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
      // a hold or a right-click on a piece offers Edit this: edit mode comes on with that piece picked, in one press
      id: EDIT_COMMANDS.this, label: 'Edit this piece: edit mode on with it picked', group: 'Edit', address: at('this'),
      phrases: ['start editing the *', 'edit mode for the *', 'edit mode on the *'],
      run: async (args) => {
        const app = target(args.app);
        const base = await baseOf(app);
        const e = await editsOn(app.id, base);
        const p = pieceOf(app, allPieces(app, base, e), { piece: args.piece }, args.words ?? args.name, (x) => !x.hidden, 'be picked while it is hidden');
        const was = on;
        on = true;
        picked = { app: app.id, piece: p.id };
        return { app: app.id, piece: p.id, name: p.name, on, changes: p.actions.map((a) => a.label), edit: appEditView(app, base, e, stateOf(app.id)), message: `${was ? '' : 'Edit mode is on. '}${p.name} is picked: ${p.actions.map((a) => a.label).join(', ') || 'nothing to change on it'}.` };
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
      run: onPiece('earlier', 'move that way (it is the first one)', (base, e, p) => stepped(base, e, p, -1)),
    },
    {
      id: EDIT_COMMANDS.later, label: 'Move a piece down or right', group: 'Edit', address: at('later'),
      phrases: ['move it down', 'move it right', 'move it forward', 'move * down', 'move * right', 'move * forward'],
      run: onPiece('later', 'move that way (it is the last one)', (base, e, p) => stepped(base, e, p, 1)),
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
        const unnamed = labelled(base, e, p, undefined);
        const shipped = allPieces(app, base, unnamed).find((x) => x.id === p.id)?.label;
        return change(app, ctx, base, e, label === shipped ? unnamed : labelled(base, e, p, label), 'rename', p);
      },
    },
    {
      id: EDIT_COMMANDS.hide, label: 'Hide a piece', group: 'Edit', address: at('hide'),
      phrases: ['hide it', 'hide the * menu', 'hide the * item', 'hide the * entry'],
      run: async (args, ctx) => {
        const r = await onPiece('hide', 'be hidden (or it already is)', (base, e, p) => hiddenTo(base, e, p, true))(args, ctx);
        // what is hidden cannot stay picked: it is not on screen to be tapped
        picked = null;
        return r;
      },
    },
    {
      id: EDIT_COMMANDS.show, label: 'Show a hidden piece again', group: 'Edit', address: at('show'),
      phrases: ['show the * menu', 'show the * item', 'show the * entry', 'unhide *'],
      run: onPiece('show', 'be shown (it is not hidden)', (base, e, p) => hiddenTo(base, e, p, false)),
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
      // "color it accent", "colour it muted text", "paint it surface in dark": a colour of the skin for the piece picked
      id: EDIT_COMMANDS.color, label: 'Colour a piece', group: 'Edit', address: at('color'),
      phrases: ['color it *', 'colour it *', 'paint it *', 'change the color to *', 'change the colour to *'],
      run: async (args, ctx) => {
        let words = heard(args.words);
        const side = typeof args.scheme === 'string' ? cleanPhrase(args.scheme) : (words.match(/\b(light|dark)\b/)?.[1] ?? 'both');
        words = words.replace(/\b(in|for|on)?\s*(the\s+)?(light|dark)(\s+(mode|side|theme))?\b/g, ' ').trim();
        const role = typeof args.role === 'string' ? cleanPhrase(args.role) : /\b(text|words|writing)\b/.test(words) ? 'text' : 'background';
        words = words.replace(/\b(the\s+)?(text|words|writing|background|fill)(\s+colou?r)?\b/g, ' ').replace(/\s+/g, ' ').trim();
        if (!(EDIT_COLOR_ROLES as readonly string[]).includes(role)) throw new ShellError('invalid', `A piece has a ${EDIT_COLOR_ROLES.join(' and a ')} colour.`);
        if (side !== 'both' && !(EDIT_SCHEMES as readonly string[]).includes(side)) throw new ShellError('invalid', 'A colour is for light, dark or both.');
        const asked = typeof args.color === 'string' ? cleanPhrase(args.color) : words;
        const list = EDIT_COLORS[role as EditColorRole];
        const back = ['default', 'normal', 'none', 'the default', 'the skin', 'as it was'].includes(asked);
        const c = back ? null : list.find((x) => x.id === asked || cleanPhrase(x.label) === asked) ?? list.find((x) => cleanPhrase(x.label).startsWith(asked) || asked.startsWith(cleanPhrase(x.label)));
        if (!back && !c) throw new ShellError('invalid', `A ${role} colour is one of: ${list.map((x) => x.label).join(', ')}.`);
        const sides = side === 'both' ? EDIT_SCHEMES : [side as EditScheme];
        return onPiece('color', 'take a colour (only pieces of the app\'s own screen do)', (base, e, p) => coloured(base, e, p, role as EditColorRole, c?.id ?? null, sides))({ ...args, words: '' }, ctx);
      },
    },
    ...(['space', 'size'] as const).map((what): ShellCommandSpec => {
      const list = what === 'space' ? EDIT_SPACE_STEPS : EDIT_SIZE_STEPS;
      const more = what === 'space' ? ['more', 'more space', 'roomier', 'bigger', 'larger', 'up'] : ['bigger', 'larger', 'more', 'up'];
      const less = what === 'space' ? ['less', 'less space', 'tighter', 'smaller', 'down'] : ['smaller', 'less', 'down'];
      return {
        id: EDIT_COMMANDS[what], label: what === 'space' ? 'Change the spacing of a piece' : 'Change the text size of a piece', group: 'Edit', address: at(what),
        // the way to go is the phrase's `*`: "more space", "give it less space", "spacing large"; "make it bigger", "text size small"
        phrases: what === 'space' ? ['* space', 'give it * space', 'spacing *'] : ['make it *', 'make the text *', 'text size *'],
        run: async (args, ctx) => {
          const w = cleanPhrase(args.step ?? args.words ?? '').replace(/\s+(text|space)$/, '');
          const by = args.by === 1 || args.by === -1 ? args.by : more.includes(w) ? 1 : less.includes(w) ? -1 : 0;
          const step = list.find((x) => x.id === w || cleanPhrase(x.label) === w);
          const back = ['default', 'normal', 'the default', 'as it was'].includes(w);
          if (!by && !step && !back) throw new ShellError('invalid', `Say bigger or smaller, or a step: ${list.map((x) => x.label).join(', ')}.`);
          return onPiece(what, `change its ${what === 'space' ? 'spacing' : 'text size'} (only pieces of the app's own screen do)`, (base, e, p) => {
            if (back) return stepTo(base, e, p, what, null);
            if (step) return stepTo(base, e, p, what, step.id);
            const now = list.findIndex((x) => x.id === (p.look?.[what] ?? EDIT_STEP_START));
            const next = list[now + by];
            if (!next) throw new ShellError('invalid', by > 0 ? 'It is already the biggest step.' : 'It is already the smallest step.');
            return stepTo(base, e, p, what, next.id);
          })({ ...args, words: '' }, ctx);
        },
      };
    }),
    {
      // the move buttons, a drop after a drag (`region` + `index`), or "move it to the sidebar", "move it to the top"
      id: EDIT_COMMANDS.move, label: 'Move a piece to another place on the screen', group: 'Edit', address: at('move'),
      phrases: ['move it to the *', 'move it to *', 'put it in the *', 'put it at the *', 'drag it to the *'],
      run: async (args, ctx) => {
        editing();
        const app = target(args.app);
        const base = await baseOf(app);
        const e = await editsOn(app.id, base);
        const p = pieceOf(app, allPieces(app, base, e), args, '', (x) => x.kind === 'part', 'be moved to another place (only pieces of the app\'s own screen can)');
        const regions = base.screen?.regions ?? [];
        const w = heard(args.region ?? args.words).replace(/\s+(region|area|column|side)$/, '');
        const region = regions.find((r) => r.id === args.region) ?? regions.find((r) => cleanPhrase(r.label) === w || cleanPhrase(r.id) === w) ?? regions.find((r) => w && cleanPhrase(r.label).startsWith(w));
        const index = args.index === undefined || args.index === null || args.index === '' ? undefined : Number(args.index);
        if (index !== undefined && !Number.isFinite(index)) throw new ShellError('invalid', 'The place in the list is a number, from 0.');
        let next: AppEdits;
        if (region) next = placed(base, e, p.id, region.id, index);
        else if (['top', 'start', 'beginning', 'first'].includes(w)) next = placed(base, e, p.id, p.region!, 0);
        else if (['bottom', 'end', 'last'].includes(w)) next = placed(base, e, p.id, p.region!);
        else throw new ShellError('invalid', `Say where: ${regions.map((r) => r.label).join(', ')}, the top or the bottom.`);
        return change(app, ctx, base, e, next, 'move', p);
      },
    },
    {
      // what a screen shows: said by the app or one of its plugins when it draws it, so its pieces can be edited
      id: EDIT_COMMANDS.screen, label: 'Say what is on a screen', group: 'Edit', address: at('screen'),
      phrases: ['say what is on the screen'],
      run: async (args) => {
        const app = target(args.app);
        const owner = typeof args.owner === 'string' && args.owner.trim() ? args.owner.trim() : app.id;
        if (owner !== app.id && !shell.apps().some((x) => x.kind === 'plugin' && x.id === owner && x.app === app.id)) throw new ShellError('not_available', `${owner} is not ${app.label} or one of its plugins`);
        const screen = normalizeScreen(app.id, { regions: args.regions, parts: (Array.isArray(args.parts) ? args.parts : []).map((x) => (isObj(x) ? { ...x, owner } : x)) }, { loose: true });
        const by = said.get(app.id) ?? new Map<string, EditScreen>();
        if (screen) by.set(owner, screen); else by.delete(owner);
        if (by.size) said.set(app.id, by); else said.delete(app.id);
        // its pieces are known now: a screen tweak of it that went live is dropped from this console's own copy
        try { await settle(app.id); } catch { /* kept as it is: a later start settles it */ }
        return { app: app.id, owner, parts: screen?.parts.length ?? 0, regions: screen?.regions.map((r) => r.id) ?? [] };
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
      // what it said about a screen goes with it: its own screen, or its pieces on its app's screen
      said.delete(id);
      for (const [appId, by] of said) { by.delete(id); if (!by.size) said.delete(appId); }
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

  /** this console's own copy of what went live, dropped; everything else saved stays as it is */
  async function settle(appId: string): Promise<{ app: string; live: boolean; dropped: boolean; assets: EditAsset[] }> {
    const app = apps().find((a) => a.id === appId);
    const none = (live: boolean) => ({ app: appId, live, dropped: false, assets: [] as EditAsset[] });
    if (!app || !o.live || !landedOf(appId).length) return none(false);
    if (!(await o.live(appId))) return none(false);
    const base = await baseOf(app);
    let e: AppEdits;
    try { e = await editsOn(appId, base); } catch (err) { if (unavailable(err)) return none(true); throw err; }
    const was = editAssets(app, e, base);
    const next = settledEdits(appId, base, e);
    if (JSON.stringify(editAssets(app, next, base)) === JSON.stringify(was)) return { app: appId, live: true, dropped: false, assets: was };
    try { return { app: appId, live: true, dropped: true, assets: await write(app, next, base) }; } catch (err) { if (unavailable(err)) return { app: appId, live: true, dropped: false, assets: was }; throw err; }
  }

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
    settle,
    leftovers,
    idle: async () => { await clearing; },
    dispose: () => { for (const off of offs) off(); },
  });
}
