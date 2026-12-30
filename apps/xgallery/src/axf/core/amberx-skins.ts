/**
 * amberx-skin-preview@1: try a skin on, with every element on one screen.
 *
 * The shell ships ten preset skins (`PRESET_SKINS` in amberx-settings: the themes every app offers in its Appearance
 * settings), each with a light and a dark side. The preview is where they are looked at before one is picked:
 *
 *   the skin tried on   while the preview is open the whole page wears that skin as it ships (`previewLook`): the
 *                       desktop, the dock and every window that follows axHub. Closing the preview puts back the
 *                       look that is in force. Nothing is saved by looking.
 *   light / dark        Device (follow the device), Light or Dark: both sides of every skin can be seen from any device
 *   one screen          text, buttons, fields, a table, collapsible rows, menus, tabs, a dialog, a toolbar and cards
 *                       (`SKIN_SAMPLES`): the same specimens under every skin, drawn by a port with the framework's
 *                       own controls and nothing else
 *   the way out       Back to desktop stays on screen however far the preview is scrolled; it, the dock's Desktop and
 *                       "show the desktop" all close the preview and give the desktop its icons back
 *   the layout too      a skin changes how the settings page and the sample dialog are laid out, not only their colours
 *                       (skin-layout@1: its `arrange` names their refs in the map of maps). `screen.arrange` gives both
 *                       sides of the skin tried on, so a port lays them out from data, never from code
 *   Use this skin       picks it: the shell-wide skin in axHub's appearance@1 document (one row in Postgres, the
 *                       shell's part of the store). Back to the default takes the pick away again. What is picked is
 *                       what is on screen: the skin on the side it is shown in (Light or Dark pins that side; Device
 *                       follows the device), so the desktop looks the same after the preview is closed. `screen.pick`
 *                       is the same press for a port to draw beside Back to desktop, where it stays on screen: on a
 *                       phone the bar is wider than the screen, and a skin left without Use is not kept
 *   the log             every pick is logged as its own row (`amberx-skin-pick@1`, the shell's `skin-picks` table in
 *                       Postgres), like an edit-mode tweak: the selection matrix (amberx-edit-landing@1) lists it with
 *                       a checkbox and lands it as a skin asset (`skinPickAsset`). A host whose image ships a landed
 *                       pick wears it from its first start (`adopt`): once, so a later pick made there stays
 *
 * The screen is data (`SkinPreviewView`) a port draws; everything on it is a command of the shell (`amberx.skins.*`)
 * with an address and spoken phrases, so it works by voice, REST and MCP the way it works by a tap. Which skin is
 * tried on, which side, which sample tab, row, menu or dialog is open is the running shell's, like its windows: a
 * restart starts with the preview closed. Only a pick is saved, and only on axHub.
 *
 * Pure: no DOM, no React, no file system. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import skinsLibraryJson from '../libs/skins/library.json';
import { DESKTOP_ADDRESS } from './amberx-desktop';
import { LOOK_DOC, shellLook, skinShips, type LookAssets, type LookMode } from './amberx-look';
import { PRESET_SKINS } from './amberx-settings';
import { SHELL_STORE_OWNER, ShellError, type AmberxShell, type ShellCommandSpec, type ShellContext, type ShellStore, type ShellStoreSource } from './amberx-shell';
import { APPEARANCE_FRAME, mergeAppearance, normalizeAppearance } from './engines/appearance';
import { CONSOLE_ASSET_REFS, type SettingsLayout } from './engines/console-assets.mjs';
import { validateAsset } from './validate';
import { DESK_SKIN_PARTS } from './engines/desk-skin.mjs';
// @ts-ignore: a plain .mjs engine with no type declarations yet (its results are typed here: SkinArrangement)
import { skinArrangeErrors, skinArrangement, skinSettingsArrangement } from './engines/skin-assets.mjs';

export const SKIN_PREVIEW_FRAME = 'amberx-skin-preview@1';
/** The shell's commands for the preview (registered as `amberx.<id>`). */
export const SKIN_COMMANDS = Object.freeze({
  open: 'skins.open', close: 'skins.close', show: 'skins.show', next: 'skins.next', previous: 'skins.previous', scheme: 'skins.scheme',
  use: 'skins.use', reset: 'skins.reset', side: 'skins.side', list: 'skins.list', dialog: 'skins.dialog', tab: 'skins.tab', row: 'skins.row', menu: 'skins.menu', press: 'skins.press',
} as const);
/** The event told when a skin is picked or the pick is taken away (`amberx.skin.picked`: `{ skin }`, null = the default). */
export const SKIN_PICKED_EVENT = 'skin.picked';
/** A logged pick (a row of the shell's own, in Postgres on axHub), and the table the picks are logged in. */
export const SKIN_PICK_FRAME = 'amberx-skin-pick@1';
export const SKIN_PICKS_TABLE = 'skin-picks';
const PICKS_PREFIX = `tables/${SKIN_PICKS_TABLE}/`;
export const skinPickPath = (id: string) => `${PICKS_PREFIX}${id}.json`;
/** A pick's id: the time it was made to the millisecond, then a count; it sorts with the ids of edit-mode tweaks. */
export const SKIN_PICK_ID_RE = /^[0-9]{14}-[0-9]{4}$/;
/** How many picks the log keeps (the oldest go), and how many are read at most. */
export const SKIN_PICKS_MAX = 200;
export const SKIN_PICKS_LIMIT = 50;
/** Where the shell keeps which landed pick it has taken on (its own part of the store): each landed pick is adopted once. */
export const SKIN_LANDED_DOC = 'skin-landed.json';
/** The asset a landed pick of an app's matrix is: `skin/default-<app id>-skin.json`. */
export const skinLandId = (appId: string) => `default-${appId}-skin`;
/** The sides a skin can be looked at in: follow the device, or one of its two colour themes. */
export const SKIN_PREVIEW_SCHEMES: ReadonlyArray<{ id: LookMode; label: string; hint: string }> = Object.freeze([
  { id: 'system', label: 'Device', hint: 'Light or dark, whichever the device is in' },
  { id: 'light', label: 'Light', hint: 'The light side of the skin' },
  { id: 'dark', label: 'Dark', hint: 'The dark side of the skin' },
]);

/** console-control@1 addresses: the preview on the desktop, a button of it, a sample on it. */
export const SKIN_PREVIEW_ADDRESS = `${DESKTOP_ADDRESS}/tab:screen=skins`;
export const SKIN_TOGGLE_ADDRESS = `${DESKTOP_ADDRESS}/toolbar:dock/button:skins`;
export const skinButtonAddress = (button: string) => `${SKIN_PREVIEW_ADDRESS}/button:${button}`;
export const skinSampleAddress = (kind: string, id: string) => `${SKIN_PREVIEW_ADDRESS}/button:sample-${kind}-${id}`;

/* ================================================================== the specimens (the same under every skin) */

/**
 * What the preview shows of each kind of element. A port draws each with the framework's own control of that kind;
 * the words and rows here are only something to draw. The kinds are the sections of the screen, in this order.
 */
export const SKIN_SAMPLES = Object.freeze({
  text: {
    label: 'Text',
    heading: 'The quick brown fox',
    body: 'Body text sits on the page like this, with a link in it and a key to press.',
    muted: 'Muted text says the quieter things: hints, times, counts.',
    link: 'a link', key: 'Ctrl K', mono: 'npx -y tsx build.ts',
    chips: [{ id: 'plain', label: 'Plain', tone: '' }, { id: 'accent', label: 'Accent', tone: 'accent' }, { id: 'success', label: 'Passed', tone: 'success' }, { id: 'warning', label: 'Waiting', tone: 'warning' }, { id: 'danger', label: 'Failed', tone: 'danger' }],
  },
  buttons: {
    label: 'Buttons',
    items: [
      { id: 'primary', label: 'Save', tone: 'primary' }, { id: 'neutral', label: 'Cancel', tone: 'neutral' }, { id: 'ghost', label: 'Ghost', tone: 'ghost' },
      { id: 'quiet', label: 'Quiet', tone: 'quiet' }, { id: 'success', label: 'Approve', tone: 'success' }, { id: 'danger', label: 'Delete', tone: 'danger' },
      { id: 'small', label: 'Small', tone: 'neutral', small: true }, { id: 'icon', label: 'Add', tone: 'neutral', icon: 'plus' }, { id: 'disabled', label: 'Disabled', tone: 'primary', disabled: true },
    ],
  },
  fields: {
    label: 'Fields',
    items: [
      { id: 'name', kind: 'text', label: 'Name', value: 'Dev Console', hint: 'A text field with a hint under it.' },
      { id: 'search', kind: 'text', label: 'Search', value: '', placeholder: 'Type to search…' },
      { id: 'port', kind: 'text', label: 'Port', value: '99999', error: 'A port is 1 to 65535.' },
      { id: 'locked', kind: 'text', label: 'Locked', value: 'Cannot be changed', disabled: true },
      { id: 'branch', kind: 'select', label: 'Branch', value: 'main', options: ['main', 'sandbox', 'release'] },
      { id: 'notes', kind: 'area', label: 'Notes', value: 'A longer field\nfor more than one line.' },
      { id: 'notify', kind: 'check', label: 'Tell me when it is done', value: true },
      { id: 'nightly', kind: 'switch', label: 'Nightly deploy', hint: 'A switch row with its hint.', value: true },
      { id: 'density', kind: 'choice', label: 'Density', value: 'compact', options: ['compact', 'standard', 'roomy'] },
    ],
  },
  tables: {
    label: 'Tables',
    columns: ['Build', 'Owner', 'Status', 'Cost'],
    rows: [
      { id: 'b1', cells: ['Skins in the sandbox', 'Amber', 'Passed', '$1.20'], tone: 'success' },
      { id: 'b2', cells: ['Edit mode', 'Vinnie', 'Waiting', '$0.85'], tone: 'warning', selected: true },
      { id: 'b3', cells: ['Selection matrix', 'Angel', 'Failed', '$2.10'], tone: 'danger' },
      { id: 'b4', cells: ['Sandbox gate', 'Amber', 'Passed', '$0.40'], tone: 'success' },
      { id: 'b5', cells: ['Phone Connect', 'Molly', 'Queued', '$0.00'], tone: '' },
    ],
  },
  rows: {
    label: 'Collapsible rows',
    items: [
      { id: 'general', label: 'General', detail: 'An open row shows what it holds. Press its name to fold it.' },
      { id: 'network', label: 'Network', detail: 'Addresses, ports and proxies would sit in here.' },
      { id: 'danger', label: 'Danger zone', detail: 'The things asked twice before they run.' },
    ],
  },
  menus: {
    label: 'Menus',
    items: [
      { id: 'file', label: 'File', items: [{ id: 'new', label: 'New build', key: 'Ctrl N' }, { id: 'open', label: 'Open…', key: 'Ctrl O' }, { id: 'sep', separator: true }, { id: 'recent', label: 'Recent', submenu: true }, { id: 'export', label: 'Export', disabled: true }] },
      { id: 'view', label: 'View', items: [{ id: 'grid', label: 'Grid lines', checked: true }, { id: 'compact', label: 'Compact rows', checked: false }, { id: 'sep', separator: true }, { id: 'zoom', label: 'Zoom', submenu: true }] },
      { id: 'help', label: 'Help', items: [{ id: 'docs', label: 'Documentation' }, { id: 'about', label: 'About AmberX' }] },
    ],
  },
  tabs: {
    label: 'Tabs',
    items: [
      { id: 'overview', label: 'Overview', icon: 'home', body: 'The first tab is picked until another one is.' },
      { id: 'activity', label: 'Activity', icon: 'layers', badge: 3, body: 'A tab can carry a count of what is waiting in it.' },
      { id: 'settings', label: 'Settings', icon: 'settings', body: 'Every row of tabs is drawn with the skin\'s tab group.' },
      { id: 'archive', label: 'Archive', icon: 'package', disabled: true, body: '' },
    ],
  },
  dialogs: {
    label: 'Dialogs',
    title: 'Delete this build?',
    body: 'A dialog asks one thing and waits. This one is a specimen: nothing is deleted.',
    confirm: 'Delete', cancel: 'Keep it',
  },
  toolbars: {
    label: 'Toolbars',
    groups: [
      { id: 'edit', label: 'Edit', items: [{ id: 'add', label: 'Add', icon: 'plus' }, { id: 'pin', label: 'Pin', icon: 'star' }, { id: 'remove', label: 'Remove', icon: 'x' }] },
      { id: 'view', label: 'View', choices: [{ id: 'list', label: 'List', on: true }, { id: 'grid', label: 'Grid', on: false }, { id: 'board', label: 'Board', on: false }] },
    ],
  },
  cards: {
    label: 'Cards',
    items: [
      { id: 'plain', kind: 'card', title: 'A card', body: 'A card holds one thing with a heading over it.', action: 'Open' },
      { id: 'note', kind: 'note', title: 'A note', body: 'A note says something worth knowing before going on.' },
      { id: 'passed', kind: 'note', tone: 'success', title: 'Passed', body: 'Every check is green.' },
      { id: 'waiting', kind: 'note', tone: 'warning', title: 'Waiting', body: 'One build is waiting for an answer.' },
      { id: 'failed', kind: 'note', tone: 'danger', title: 'Failed', body: 'The last deploy did not finish.' },
      { id: 'empty', kind: 'empty', title: 'An empty state', body: 'Nothing here yet.' },
      { id: 'toast', kind: 'toast', title: 'A notice', body: 'Saved on axHub.' },
    ],
  },
} as const);
export type SkinSampleKind = keyof typeof SKIN_SAMPLES;
/** The kinds of element the preview shows, in the order of the screen. */
export const SKIN_SAMPLE_KINDS = Object.freeze(Object.keys(SKIN_SAMPLES) as SkinSampleKind[]);

/* ================================================================== types */

/** How one mapped asset is laid out under a skin (skin-layout@1). */
export interface SkinArrangement {
  $axf: 'skin-layout@1'; ref: string; scheme: '' | 'light' | 'dark';
  /** every part of the asset, in the order it is drawn */
  order: string[];
  direction: 'column' | 'row'; align: 'stretch' | 'start' | 'center' | 'end' | 'between'; columns: number;
  /** the skin changed it */
  skinned: boolean;
}
/** The settings page and the sample dialog as a skin lays them out on one side. */
export interface SkinScreenArrangement { settings: { layout: SettingsLayout; arrangement: SkinArrangement } | null; dialog: SkinArrangement | null; problems: string[] }
/** The asset-map@1 engine the arrangement is read through (createFrameworkMaps + registerConsoleAssets). */
export interface SkinMaps { resolve(ref: string): unknown; has(ref: string): boolean; types(): Array<{ id: string }> }

/** The mapped assets the preview lays out from the skin: the settings page every app has, and the sample dialog. */
export const SKIN_ARRANGED = Object.freeze({ settings: CONSOLE_ASSET_REFS.settings, dialog: CONSOLE_ASSET_REFS.skinSample });

/**
 * How a skin lays out the settings page and the sample dialog on one side (light or dark), read through the map of
 * maps. `skin` = the skin asset (its `data.arrange`); `problems` = what in it names nothing the maps list (that part
 * is ignored, the rest still applies).
 */
export function skinScreenArrangement(maps: SkinMaps, skin: { data?: Record<string, unknown> } | null | undefined, scheme: 'light' | 'dark' | ''): SkinScreenArrangement {
  const s = skin ?? {};
  return {
    settings: skinSettingsArrangement(maps, s, SKIN_ARRANGED.settings, scheme) as SkinScreenArrangement['settings'],
    dialog: skinArrangement(maps, s, SKIN_ARRANGED.dialog, scheme) as SkinArrangement | null,
    problems: skinArrangeErrors(maps, s) as string[],
  };
}

/** One part of the desktop a skin sets, as the preview says it: its name, what it is set to, and whose it is. */
export interface SkinDeskPart { id: string; label: string; says: string; from: 'skin' | 'framework' }

/** What each field of a part is called on screen. */
const DESK_FIELD_WORDS: Record<string, string> = {
  height: 'Height', fill: 'Fill', name: 'Name', weight: 'Weight', divider: 'Line', inactive: 'Behind', shape: 'Shape', hover: 'On hover', edge: 'Edge',
  corners: 'Corners', shadow: 'Shadow', glass: 'See-through', tile: 'Tile', depth: 'Depth', label: 'Names', style: 'Style', marks: 'Marks', bar: 'Bar',
  scrim: 'Behind it', width: 'Width', thumb: 'Thumb', badges: 'Badges', status: 'Status bar', nav: 'Navigation bar', tabs: 'Tab bar', light: 'Light', dark: 'Dark',
};

/** The desktop's parts a skin sets (desk-skin@1), in plain words: "Title bar: tall, tint, name in the middle". */
export function skinDeskWords(desk: { parts: Record<string, Record<string, string>>; from: Record<string, 'skin' | 'framework'> }): SkinDeskPart[] {
  return DESK_SKIN_PARTS.map((p) => ({
    id: p.id, label: p.label, from: desk.from[p.id] ?? 'framework',
    says: desk.from[p.id] === 'skin' ? Object.entries(desk.parts[p.id] ?? {}).map(([k, v]) => `${DESK_FIELD_WORDS[k] ?? k}: ${v}`).join(' · ') : 'the framework\'s own',
  }));
}

/** One logged pick: the skin picked and the side it was picked on, or `skin: null` for back to the default. */
export interface SkinPick {
  $axf: typeof SKIN_PICK_FRAME;
  /** sorts in the order the picks were made */
  id: string;
  /** when, ISO 8601 (UTC) */
  at: string;
  skin: string | null;
  /** the skin's name ('' for back to the default) */
  name: string;
  /** `system` follows the device; `light` or `dark` pins that side */
  side: LookMode;
  by: string;
  /** in plain words: "Picked the Coral skin, dark side" */
  summary: string;
}
/** A landed pick as the file it is in the repo: the preset skin whole, and the pick it came from. */
export interface SkinLandAsset { $axf: 'asset@1'; type: 'skin'; id: string; name: string; version: string; description: string; tags: string[]; data: Record<string, unknown> }

const isSide = (v: unknown): v is LookMode => v === 'system' || v === 'light' || v === 'dark';

/** A saved row read back as a pick, or null when it is not one. */
export function skinPickOf(raw: unknown): SkinPick | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.$axf !== SKIN_PICK_FRAME || typeof r.id !== 'string' || !SKIN_PICK_ID_RE.test(r.id) || typeof r.at !== 'string') return null;
  if (r.skin !== null && (typeof r.skin !== 'string' || !/^[a-z0-9][a-z0-9-]{1,47}$/.test(r.skin))) return null;
  return {
    $axf: SKIN_PICK_FRAME, id: r.id, at: r.at, skin: r.skin as string | null, name: typeof r.name === 'string' ? r.name : '', side: isSide(r.side) ? r.side : 'system',
    by: typeof r.by === 'string' ? r.by : '', summary: typeof r.summary === 'string' ? r.summary : '',
  };
}

/**
 * What landing a pick comes to for an app: a skin asset (`default-<app id>-skin`) holding the picked preset whole, as
 * the host ships it, and the pick itself (`data.pick`). Null for back to the default, or a skin the host does not
 * ship whole or the framework's validator does not pass. Pure: the same pick always gives the same file.
 */
export function skinPickAsset(assets: LookAssets, app: { id: string; label: string }, pick: SkinPick): SkinLandAsset | null {
  if (!pick.skin || !skinShips(assets, pick.skin)) return null;
  const preset = assets('skin', pick.skin)!;
  const name = preset.name ?? pick.skin;
  const asset: SkinLandAsset = {
    $axf: 'asset@1', type: 'skin', id: skinLandId(app.id), name: `${app.label}: ${name} skin`.slice(0, 80), version: '1.0.0',
    description: `The skin picked in the skin preview and landed from the selection matrix: ${name}${pick.side === 'system' ? ', following the device' : `, its ${pick.side} side`}.`,
    tags: ['amberx-edit', 'skin-pick'],
    data: { ...preset.data, pick: { $axf: SKIN_PICK_FRAME, id: pick.id, at: pick.at, skin: pick.skin, side: pick.side } },
  };
  return validateAsset(asset as never).ok ? asset : null;
}

/** The pick a landed skin asset holds, or null when it is not one a landing wrote. */
export function landedPickOf(asset: unknown): { pick: SkinPick; asset: SkinLandAsset } | null {
  if (!asset || typeof asset !== 'object' || Array.isArray(asset)) return null;
  const a = asset as Record<string, unknown>;
  if (a.$axf !== 'asset@1' || a.type !== 'skin' || typeof a.id !== 'string' || !/^default-[a-z0-9]+(?:-[a-z0-9]+)*-skin$/.test(a.id)) return null;
  const data = a.data as Record<string, unknown> | undefined;
  const p = data && typeof data === 'object' ? skinPickOf({ ...(data.pick as object), by: '', name: '', summary: '' }) : null;
  if (!p || !p.skin || !validateAsset(a as never).ok) return null;
  return { pick: p, asset: a as unknown as SkinLandAsset };
}

/** The latest pick among the landed assets an image ships (`<type>/<id>.json` documents, as they were read). */
export function landedSkinPick(landed: unknown): { pick: SkinPick; asset: SkinLandAsset } | null {
  let out: { pick: SkinPick; asset: SkinLandAsset } | null = null;
  for (const a of Array.isArray(landed) ? landed : []) {
    const hit = landedPickOf(a);
    if (hit && (!out || hit.pick.id.localeCompare(out.pick.id) > 0)) out = hit;
  }
  return out;
}

/** Something on the preview that is pressed: the registered command it runs, and where it is addressed. */
export interface SkinAction { id: string; label: string; hint?: string; command: string; args: Record<string, unknown>; address: string }
export interface SkinOption extends SkinAction { on: boolean }

/** A preset skin as the preview lists it. */
export interface SkinCard extends SkinOption { caption: string; /** the skin the shell wears when no preview is open */ inForce: boolean }

export interface SkinPreviewScreen {
  address: string;
  title: string;
  hint: string;
  /** the skin being tried on */
  skin: { id: string; name: string; caption: string; description: string; n: number; of: number; styleTheme: string; themes: { light: string; dark: string }; inForce: boolean; /** the desktop's parts it sets, in plain words, for the preview's sample desktop (desk-skin@1) */ desk: SkinDeskPart[] };
  /** every preset skin, the one tried on marked */
  skins: SkinCard[];
  scheme: LookMode;
  schemes: SkinOption[];
  /** the bar of the preview: step through the skins, pick the one shown, take the pick away, leave */
  bar: { address: string; previous: SkinAction; next: SkinAction; use: SkinAction | null; reset: SkinAction | null; close: SkinAction };
  /** Back to desktop: drawn where it stays on screen while the preview is scrolled; closes it, the icons come back */
  back: SkinAction;
  /**
   * Use this skin, drawn beside Back to desktop where it stays on screen (the bar scrolls sideways on a phone): the
   * same press as `bar.use`, at its own address. Null when the skin shown, on the side shown, is the one in force.
   */
  pick: SkinAction | null;
  /** what the specimens show, and which of them is open */
  samples: typeof SKIN_SAMPLES;
  tab: string;
  tabs: SkinOption[];
  /** each collapsible row: `on` = open */
  rows: SkinOption[];
  /** each sample menu: `on` = open (one at a time) */
  menus: SkinOption[];
  /** the sample dialog over the screen: `on` = showing */
  dialog: SkinOption;
  /** what a specimen button runs (it says what was pressed; nothing changes) */
  press: SkinAction;
  /** how the skin tried on lays out the settings page and the sample dialog, both sides; null = no maps handed in */
  arrange: { light: SkinScreenArrangement; dark: SkinScreenArrangement } | null;
}

export interface SkinPreviewView {
  $axf: typeof SKIN_PREVIEW_FRAME;
  open: boolean;
  /** the dock's Skins button */
  toggle: SkinOption;
  /** the skin in force when no preview is open: who named it, and whether it is a pick made here */
  inForce: { id: string; name: string; source: 'axhub' | 'starter'; picked: boolean; /** the side it is pinned to, or `system`: it follows the device */ mode: LookMode };
  /** the preview itself, while it is open */
  screen: SkinPreviewScreen | null;
}

export interface SkinPreview {
  readonly frame: typeof SKIN_PREVIEW_FRAME;
  /** the preset skins this host ships whole, in the order they are offered */
  skins(): Array<{ id: string; name: string; caption: string; group?: string }>;
  /** the skin being tried on and its side, or null while the preview is closed */
  trying(): { skin: string; mode: LookMode } | null;
  /** the dock button, the skin in force and, while it is open, the preview */
  view(): Promise<SkinPreviewView>;
  /** the logged picks, latest first (`SKIN_PICKS_LIMIT` at most unless asked); none where there is no store */
  picks(limit?: number): Promise<SkinPick[]>;
  /** what landing a pick comes to for an app (`skinPickAsset` with this host's assets) */
  landAsset(app: { id: string; label: string }, pick: SkinPick): SkinLandAsset | null;
  /** the landed skin asset of an app that came with the image, as it was read; null when it ships none */
  landed(appId: string): SkinLandAsset | null;
  /**
   * Wear the pick the image ships with (the latest landed one), once: true when it was taken on now. A pick that was
   * made on this host, or was taken on before, changes nothing, so a later pick made here stays.
   */
  adopt(): Promise<boolean>;
  /** stop listening to the shell */
  dispose(): void;
}

/* ================================================================== the preview */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const command = (id: string) => `amberx.${id}`;

export function createSkinPreview(o: {
  shell: AmberxShell; assets?: LookAssets; presets?: readonly string[]; store?: ShellStoreSource; now?: () => string; maps?: SkinMaps;
  /** the landed assets that came with the image (asset@1 documents, as they were read); none = it ships no landed pick */
  landed?: () => unknown;
  /**
   * the person's own skins (amberx-skin-library@1): their copies can be picked like a preset, the skins they hid are
   * left out of `skins()` (the Skin list in Appearance), and an account that picked nothing wears the starter skin
   * the owner chose. None = the presets alone.
   */
  library?: { readonly assets: LookAssets; listed(): Array<{ id: string; name: string; caption: string }>; starter(): Promise<string | null>; load(): Promise<void>; /** a skin was picked: whatever is being tried on there ends */ settle?(): void };
}): SkinPreview {
  const { shell } = o;
  const { cleanPhrase } = shell.engines.get('console-control-voice');
  const now = o.now ?? (() => new Date().toISOString());
  /** the assets a look is compiled from: the host's, with the person's copies on top when there is a library */
  const lookAssets: LookAssets | undefined = o.assets ? (type, id) => (o.library ? o.library.assets : o.assets!)(type, id) : undefined;
  /** the Skin Manager on the desktop (the plugin `skins`): the dock's Skins button and "skins" open it when it is there */
  const managerHere = () => shell.commands().some((c) => c.id === 'skins.screen');

  // the presets this host ships whole; one it lacks is never shown
  const skins: Array<{ id: string; name: string; caption: string; description: string; styleTheme: string; themes: { light: string; dark: string }; desk: SkinDeskPart[] }> = [];
  for (const id of o.presets ?? PRESET_SKINS) {
    if (!o.assets || skins.some((s) => s.id === id) || !skinShips(o.assets, id)) continue;
    const asset = o.assets('skin', id)!;
    const preview = isObj(asset.data.preview) ? asset.data.preview : {};
    const look = shellLook(o.assets, null, id);
    const themeName = (t: string) => o.assets!('color-theme', t)?.name ?? t;
    skins.push({
      id, name: asset.name ?? id, caption: typeof preview.caption === 'string' ? preview.caption : '',
      description: typeof (asset as { description?: unknown }).description === 'string' ? (asset as unknown as { description: string }).description : '',
      styleTheme: o.assets('style-theme', look.styleTheme)?.name ?? look.styleTheme,
      themes: { light: themeName(look.themes.light), dark: themeName(look.themes.dark) },
      desk: skinDeskWords(look.desk),
    });
  }

  /* ---------------- what is open (the running shell's; nothing of it is saved) ---------------- */

  let open = false;
  let shown = skins[0]?.id ?? '';
  let scheme: LookMode = 'system';
  let tab: string = SKIN_SAMPLES.tabs.items[0].id;
  const openRows = new Set<string>([SKIN_SAMPLES.rows.items[0].id]);
  let menu = '';
  let dialog = false;
  const closeAll = () => { open = false; menu = ''; dialog = false; };

  /* ---------------- the pick on axHub ---------------- */

  const store = (): ShellStore => {
    const s = o.store ? o.store(SHELL_STORE_OWNER) : shell.db ? shell.db.store(SHELL_STORE_OWNER) : null;
    if (!s) throw new ShellError('not_available', 'the store on axHub is not available here: a skin cannot be picked');
    return s;
  };
  const unavailable = (e: unknown) => (e instanceof ShellError && e.code === 'not_available') || (e as { code?: unknown } | null)?.code === 'unavailable';
  /** axHub's appearance@1 document as the shell's store holds it; no store or no document = none. */
  const appearance = async (): Promise<unknown> => {
    try { return await store().value(LOOK_DOC, null); } catch (e) {
      if (unavailable(e)) return null;
      throw e;
    }
  };
  /** The skin the shell wears when nothing is being tried on. */
  const inForce = async (): Promise<SkinPreviewView['inForce']> => {
    if (!o.assets || !lookAssets) return { id: '', name: '', source: 'starter', picked: false, mode: 'system' };
    if (o.library) { try { await o.library.load(); } catch { /* the rows held last time stand */ } }
    let doc = await appearance();
    // an account that picked nothing wears the skin the owner picked for new accounts (it is not a pick of its own)
    const starter = o.library && !normalizeAppearance(doc)?.skin ? await o.library.starter().catch(() => null) : null;
    if (starter) doc = { $axf: APPEARANCE_FRAME, skin: { id: starter } };
    const look = shellLook(lookAssets, doc);
    const source = look.source === 'axhub' ? 'axhub' : 'starter';
    return { id: look.skin.id, name: look.skin.name, source, picked: !starter && source === 'axhub' && normalizeAppearance(doc)?.skin?.id === look.skin.id, mode: look.mode };
  };
  /**
   * Write the shell-wide skin into axHub's document, or take it out; every other key of the document is kept. A side
   * (light or dark) is saved as that side's colour theme picked inside the skin, which pins the look to it: what was
   * on screen when it was picked is what the shell wears afterwards.
   */
  const pick = async (skinId: string | null, side: LookMode, by: string): Promise<void> => {
    const s = store();
    const base = normalizeAppearance(await s.value(LOOK_DOC, null));
    const theme = skinId && lookAssets && side !== 'system' ? shellLook(lookAssets, null, skinId).themes[side] : '';
    await s.set(LOOK_DOC, mergeAppearance(base ?? { $axf: APPEARANCE_FRAME }, { skin: skinId ? { id: skinId, ...(theme ? { colorTheme: theme } : {}) } : null }, by, now()));
  };

  /* ---------------- the log of picks (rows of the shell's own, on axHub) ---------------- */

  type Listing = ShellStore & { list?: (opts?: { prefix?: string; after?: string }) => Promise<{ items: Array<{ path: string }>; next: string }> };
  /** The path of every logged pick, oldest first; none where the store cannot list. */
  const pickPaths = async (s: Listing): Promise<string[]> => {
    if (typeof s.list !== 'function') return [];
    const out: string[] = [];
    let after = '';
    for (;;) {
      const page = await s.list({ prefix: PICKS_PREFIX, ...(after ? { after } : {}) });
      for (const i of page.items) out.push(i.path);
      if (!page.next || page.next === after) break;
      after = page.next;
    }
    return out.sort();
  };
  let seq = 0;
  /** Log a pick as its own row; the oldest rows past `SKIN_PICKS_MAX` go. A log that cannot be written does not undo the pick. */
  const logPick = async (skinId: string | null, side: LookMode, by: string): Promise<SkinPick | null> => {
    const at = now();
    const ms = Date.parse(at);
    seq = (seq + 1) % 10000;
    const name = skinId ? nameOf(skinId) : '';
    const row: SkinPick = {
      $axf: SKIN_PICK_FRAME, id: `${String(Number.isFinite(ms) ? ms : 0).padStart(14, '0')}-${String(seq).padStart(4, '0')}`, at, skin: skinId, name, side: skinId ? side : 'system', by,
      summary: skinId ? `Picked the ${name} skin${side === 'system' ? '' : `, ${side} side`}` : 'Went back to the default skin',
    };
    try {
      const s = store() as Listing;
      await s.set(skinPickPath(row.id), row);
      const paths = await pickPaths(s);
      for (const p of paths.slice(0, Math.max(0, paths.length - SKIN_PICKS_MAX))) await s.delete(p);
      return row;
    } catch { return null; }
  };
  const picks = async (limit: number = SKIN_PICKS_LIMIT): Promise<SkinPick[]> => {
    try {
      const s = store() as Listing;
      const out: SkinPick[] = [];
      for (const p of (await pickPaths(s)).reverse().slice(0, Math.max(0, Math.floor(limit)))) { const row = skinPickOf(await s.value(p, null)); if (row) out.push(row); }
      return out;
    } catch (e) {
      if (unavailable(e)) return [];
      throw e;
    }
  };

  /* ---------------- the pick the image ships with (landed from a selection matrix) ---------------- */

  let adopted = false;
  const adopt = async (): Promise<boolean> => {
    if (adopted) return false;
    const hit = landedSkinPick(o.landed ? o.landed() : null);
    if (!hit || !skins.some((x) => x.id === hit.pick.skin)) { adopted = true; return false; }
    let s: ShellStore;
    try { s = store(); } catch (e) { if (unavailable(e)) return false; throw e; }
    const mark = await s.value(SKIN_LANDED_DOC, null);
    // taken on before, or made on this very host (it was worn here already, and whatever was picked since stays)
    const known = (isObj(mark) && mark.id === hit.pick.id) || skinPickOf(await s.value(skinPickPath(hit.pick.id), null)) !== null;
    if (!known) await pick(hit.pick.skin, hit.pick.side, SKIN_PICK_FRAME);
    if (!isObj(mark) || mark.id !== hit.pick.id) await s.set(SKIN_LANDED_DOC, { $axf: SKIN_PICK_FRAME, id: hit.pick.id, skin: hit.pick.skin, side: hit.pick.side, at: now() });
    adopted = true;
    return !known;
  };

  /* ---------------- the screen (pure, from what is open) ---------------- */

  const action = (id: string, label: string, cmd: string, args: Record<string, unknown>, hint?: string): SkinAction =>
    ({ id, label, ...(hint ? { hint } : {}), command: command(cmd), args, address: skinButtonAddress(id) });
  const toggle = (): SkinOption => ({
    id: 'skins', label: 'Skins', hint: open ? 'Close the skin preview' : managerHere() ? 'Skins: every skin, try one on, use it' : 'Skins: try one on, with every element on one screen',
    command: command(open ? SKIN_COMMANDS.close : SKIN_COMMANDS.open), args: {}, address: SKIN_TOGGLE_ADDRESS, on: open,
  });

  const screen = (force: SkinPreviewView['inForce']): SkinPreviewScreen | null => {
    const at = skins.findIndex((s) => s.id === shown);
    const s = skins[at];
    if (!s) return null;
    // in force = this skin on this side: the same skin on its other side can still be picked
    const isForce = force.id === s.id && force.mode === scheme;
    const sideSaid = scheme === 'system' ? '' : `, its ${scheme} side`;
    const use = isForce ? null : action('use', scheme === 'system' ? `Use ${s.name}` : `Use ${s.name}, ${scheme}`, SKIN_COMMANDS.use, { skin: s.id, scheme }, `Pick ${s.name}${sideSaid}: the shell and every app that follows axHub wear it. Saved on axHub.`);
    return {
      address: SKIN_PREVIEW_ADDRESS,
      title: 'Skins',
      hint: `Trying on ${s.name}: the whole page wears it until the preview is closed. ${isForce ? '' : 'It is kept only when Use is pressed. '}${force.name ? `In force: ${force.name}.` : ''}`.trim(),
      skin: { id: s.id, name: s.name, caption: s.caption, description: s.description, n: at + 1, of: skins.length, styleTheme: s.styleTheme, themes: { ...s.themes }, inForce: isForce, desk: s.desk.map((d) => ({ ...d })) },
      skins: skins.map((x) => ({
        id: x.id, label: x.name, caption: x.caption, hint: x.caption, on: x.id === s.id, inForce: force.id === x.id,
        command: command(SKIN_COMMANDS.show), args: { skin: x.id }, address: skinButtonAddress(`skin-${x.id}`),
      })),
      scheme,
      schemes: SKIN_PREVIEW_SCHEMES.map((m) => ({ id: m.id, label: m.label, hint: m.hint, on: m.id === scheme, command: command(SKIN_COMMANDS.scheme), args: { scheme: m.id }, address: skinButtonAddress(`scheme-${m.id}`) })),
      bar: {
        address: `${SKIN_PREVIEW_ADDRESS}/toolbar:skins`,
        previous: action('previous', 'Previous', SKIN_COMMANDS.previous, {}, 'The skin before this one'),
        next: action('next', 'Next', SKIN_COMMANDS.next, {}, 'The skin after this one'),
        // one or the other: the skin shown is picked, or it already is the one in force
        use,
        reset: force.picked ? action('reset', 'Back to the default', SKIN_COMMANDS.reset, {}, 'Take the pick away: the shell wears its default skin again.') : null,
        close: action('close', 'Close', SKIN_COMMANDS.close, {}, 'Close the preview: the page wears the look in force again.'),
      },
      back: { id: 'desktop', label: 'Back to desktop', hint: 'Close the skin preview: the desktop and its icons come back.', command: 'amberx.desktop', args: {}, address: skinButtonAddress('desktop') },
      // the name alone: beside Back to desktop there is room for no more on a phone, and the side is what is on screen
      pick: use ? { ...use, id: 'pick', label: `Use ${s.name}`, address: skinButtonAddress('pick') } : null,
      samples: SKIN_SAMPLES,
      tab,
      tabs: SKIN_SAMPLES.tabs.items.map((t) => ({ id: t.id, label: t.label, on: t.id === tab, command: command(SKIN_COMMANDS.tab), args: { tab: t.id }, address: skinSampleAddress('tab', t.id) })),
      rows: SKIN_SAMPLES.rows.items.map((r) => ({ id: r.id, label: r.label, hint: openRows.has(r.id) ? 'Collapse' : 'Expand', on: openRows.has(r.id), command: command(SKIN_COMMANDS.row), args: { row: r.id, open: !openRows.has(r.id) }, address: skinSampleAddress('row', r.id) })),
      menus: SKIN_SAMPLES.menus.items.map((m) => ({ id: m.id, label: m.label, on: m.id === menu, command: command(SKIN_COMMANDS.menu), args: { menu: m.id === menu ? '' : m.id }, address: skinSampleAddress('menu', m.id) })),
      dialog: { id: 'dialog', label: dialog ? 'Close the dialog' : 'Open it as a dialog', hint: 'The sample dialog, over the screen the way a real one opens', on: dialog, command: command(SKIN_COMMANDS.dialog), args: { open: !dialog }, address: skinButtonAddress('dialog') },
      press: action('press', 'Press a sample', SKIN_COMMANDS.press, {}),
      arrange: o.maps && o.assets ? (() => {
        const asset = o.assets!('skin', s.id);
        return { light: skinScreenArrangement(o.maps!, asset, 'light'), dark: skinScreenArrangement(o.maps!, asset, 'dark') };
      })() : null,
    };
  };

  const view = async (): Promise<SkinPreviewView> => {
    // a landed pick the image ships that could not be taken on at the start (the store was away) is taken on now
    if (!adopted) { try { await adopt(); } catch { /* asked again on the next view */ } }
    // signed out the shell shows nothing; then nothing is tried on either
    if (open && shell.auth && !(await shell.auth.check()).signedIn) closeAll();
    const force = await inForce();
    return { $axf: SKIN_PREVIEW_FRAME, open, toggle: toggle(), inForce: force, screen: open ? screen(force) : null };
  };

  /* ---------------- commands ---------------- */

  /** The preset a command names: its id, its name, or the start of its name. */
  /** Every skin that can be picked: the presets, then the person's own copies and the ones shared with them. */
  const known = (): Array<{ id: string; name: string }> => [
    ...skins, ...(o.library ? o.library.listed().filter((x) => !skins.some((s) => s.id === x.id) && !!lookAssets && skinShips(lookAssets, x.id)) : []),
  ];
  const skinOf = (asked: unknown) => {
    const w = cleanPhrase(asked).replace(/\s+(?:skin|theme)$/, '').replace(/^the\s+/, '');
    const name = (s: { name: string }) => cleanPhrase(s.name);
    const list = known();
    const hit = list.find((s) => s.id === asked) ?? list.find((s) => name(s) === w || cleanPhrase(s.id) === w) ?? (w ? list.find((s) => name(s).startsWith(w)) : undefined);
    if (!hit) throw new ShellError('not_available', `no skin called "${String(asked ?? '')}" is here${list.length ? `: ${list.map((s) => s.name).join(', ')}` : ''}`);
    return hit;
  };
  /** A preset the preview can show (a copy is tried on in the Skin Manager, not here). */
  const presetOf = (asked: unknown) => {
    const hit = skinOf(asked);
    if (!skins.some((s) => s.id === hit.id)) throw new ShellError('invalid', `${hit.name} is tried on in the Skin Manager: say "try on ${hit.name}".`);
    return hit;
  };
  const named = (v: unknown) => v !== undefined && v !== null && String(v).trim() !== '';
  const need = () => { if (!skins.length) throw new ShellError('not_available', 'this host ships no preset skins'); };
  /** The preview must be open for what only it shows. */
  const whileOpen = () => { need(); if (!open) throw new ShellError('invalid', 'The skin preview is closed. Say "skins" to open it.'); };
  const step = (by: number) => { const at = Math.max(0, skins.findIndex((s) => s.id === shown)); shown = skins[(at + by + skins.length) % skins.length]!.id; };
  const yes = (v: unknown, fallback: boolean): boolean => {
    if (typeof v === 'boolean') return v;
    const w = cleanPhrase(v);
    return ['on', 'true', 'yes', 'show', 'open', 'expand'].includes(w) ? true : ['off', 'false', 'no', 'hide', 'close', 'collapse', 'fold'].includes(w) ? false : fallback;
  };
  /** One of a specimen's parts by id, label or the start of its label. */
  const partOf = <T extends { id: string; label: string }>(items: readonly T[], asked: unknown, what: string): T => {
    const w = cleanPhrase(asked);
    const hit = items.find((x) => x.id === asked) ?? items.find((x) => cleanPhrase(x.label) === w || x.id === w) ?? (w ? items.find((x) => cleanPhrase(x.label).startsWith(w)) : undefined);
    if (!hit) throw new ShellError('not_available', `no sample ${what} called "${String(asked ?? '')}": ${items.map((x) => x.label).join(', ')}`);
    return hit;
  };
  const answer = async (said: string) => ({ ...(await view()), said });
  /** Open the preview where it can be seen: it is drawn on the desktop, so every window is put away first. */
  const reveal = async (ctx: ShellContext) => {
    // it opens on the side the shell is wearing, not on the side the last preview was left on
    if (!open) { await ctx.run('amberx.desktop'); scheme = (await inForce()).mode; }
    open = true;
  };
  /** The side a command names: Device, Light or Dark; undefined when it names none. */
  const sideOf = (asked: unknown): LookMode | undefined => {
    const w = cleanPhrase(asked).replace(/\s+(?:mode|side)$/, '');
    return w ? SKIN_PREVIEW_SCHEMES.find((m) => m.id === w || cleanPhrase(m.label) === w)?.id : undefined;
  };
  const nameOf = (id: string) => known().find((s) => s.id === id)?.name ?? id;
  /**
   * A skin, a side or the default was picked, whichever way (Use on a card, in the bigger look, in the menu, the Skin
   * list in Settings, by voice): the try-on ends, so the desktop wears what was picked at once. The Skin Manager's
   * try-on is let go of; an open preview shows the look in force (it closes when that is a skin it cannot show).
   */
  const settle = async () => {
    o.library?.settle?.();
    if (!open) return;
    const f = await inForce();
    if (shown === f.id && scheme === f.mode) return;
    if (skins.some((s) => s.id === f.id)) { shown = f.id; scheme = f.mode; } else closeAll();
  };

  const at = (fn: string) => `${DESKTOP_ADDRESS}/function:skins-${fn}`;
  const specs: ShellCommandSpec[] = [
    {
      id: SKIN_COMMANDS.open, label: 'Open the skin preview', group: 'Skins', address: at('open'),
      phrases: ['skins', 'show the skins', 'skin preview', 'open the skin preview', 'preview the skins', 'try on a skin'],
      run: async (args, ctx) => {
        need();
        // with the Skin Manager on the desktop, its window is where the skins are (the preview stays for its other commands)
        if (managerHere() && !named(args.skin) && args.preview !== true) {
          closeAll();
          const r = await ctx.run('amberx.open', { app: 'skins' }) as { ok?: boolean; message?: string };
          if (r && r.ok === false) throw new ShellError('failed', r.message ?? 'The Skin Manager could not be opened.');
          return answer('The Skin Manager is open: every skin, try one on, use it.');
        }
        if (named(args.skin)) shown = presetOf(args.skin).id;
        await reveal(ctx);
        return answer(`Trying on ${nameOf(shown)}, skin ${skins.findIndex((s) => s.id === shown) + 1} of ${skins.length}.`);
      },
    },
    {
      id: SKIN_COMMANDS.close, label: 'Close the skin preview', group: 'Skins', address: at('close'),
      phrases: ['close the skins', 'close the skin preview', 'leave the skin preview', 'stop trying on skins'],
      run: async () => { closeAll(); const v = await view(); return { ...v, said: `The preview is closed. ${v.inForce.name} is in force.` }; },
    },
    {
      id: SKIN_COMMANDS.show, label: 'Try a skin on', group: 'Skins', address: at('show'),
      phrases: ['preview the * skin', 'show the * skin', 'try the * skin', 'try on the * skin', 'preview skin *'],
      run: async (args, ctx) => {
        need();
        // with the Skin Manager on the desktop (and the preview closed) a skin is tried on there: the real desktop and
        // every open window wear it, with Keep and Put it back
        if (managerHere() && !open && args.preview !== true) {
          const hit = skinOf(args.skin ?? args.words);
          const r = await ctx.run('amberx.skins.try', { skin: hit.id }) as { ok?: boolean; message?: string; said?: string };
          if (r && r.ok === false) throw new ShellError('failed', r.message ?? 'The skin could not be tried on.');
          return { ...(await view()), said: r?.said ?? `Trying on ${hit.name}.` };
        }
        shown = presetOf(args.skin ?? args.words).id;
        await reveal(ctx);
        return answer(`Trying on ${nameOf(shown)}.`);
      },
    },
    {
      id: SKIN_COMMANDS.next, label: 'Try the next skin on', group: 'Skins', address: at('next'),
      phrases: ['next skin', 'the next skin', 'show the next skin'],
      run: async (_args, ctx) => { need(); if (open) step(1); await reveal(ctx); return answer(`Trying on ${nameOf(shown)}.`); },
    },
    {
      id: SKIN_COMMANDS.previous, label: 'Try the previous skin on', group: 'Skins', address: at('previous'),
      phrases: ['previous skin', 'the previous skin', 'show the previous skin', 'the skin before'],
      run: async (_args, ctx) => { need(); if (open) step(-1); await reveal(ctx); return answer(`Trying on ${nameOf(shown)}.`); },
    },
    {
      id: SKIN_COMMANDS.scheme, label: 'Show a skin\'s light or dark side', group: 'Skins', address: at('scheme'),
      phrases: ['preview in *', 'show the skin in *', 'show it in *', 'skin side *'],
      run: async (args) => {
        whileOpen();
        const id = sideOf(args.scheme ?? args.words);
        const hit = SKIN_PREVIEW_SCHEMES.find((m) => m.id === id);
        if (!hit) throw new ShellError('invalid', `A skin is shown in: ${SKIN_PREVIEW_SCHEMES.map((m) => m.label).join(', ')}.`);
        scheme = hit.id;
        return answer(hit.id === 'system' ? `${nameOf(shown)} follows the device.` : `${nameOf(shown)}, its ${hit.id} side.`);
      },
    },
    {
      id: SKIN_COMMANDS.use, label: 'Pick a skin', group: 'Skins', address: at('use'),
      phrases: ['use this skin', 'pick this skin', 'use the skin', 'use the * skin', 'pick the * skin', 'wear the * skin'],
      run: async (args, ctx) => {
        need();
        const asked = args.skin ?? args.words;
        if (!named(asked) && !open) throw new ShellError('invalid', 'Say which skin, or open the preview first ("skins").');
        const s = named(asked) ? skinOf(asked) : skins.find((x) => x.id === shown)!;
        // what is picked is what is on screen: the side the skin is shown in. One named without being tried on follows the device
        const side = sideOf(args.scheme) ?? (open && s.id === shown ? scheme : 'system');
        const by = ctx.user()?.name ?? SKIN_PREVIEW_FRAME;
        await pick(s.id, side, by);
        const logged = await logPick(s.id, side, by);
        await settle();
        ctx.emit(SKIN_PICKED_EVENT, { skin: s.id, side });
        return { ...(await answer(`${s.name} is picked${side === 'system' ? '' : `, its ${side} side`}: the shell and every app that follows axHub wear it.`)), pick: logged?.id ?? null };
      },
    },
    {
      id: SKIN_COMMANDS.reset, label: 'Go back to the default skin', group: 'Skins', address: at('reset'),
      phrases: ['reset the skin', 'back to the default skin', 'use the default skin', 'stop using the skin'],
      run: async (_args, ctx) => {
        if (!(await inForce()).picked) { await settle(); return answer('No skin is picked: the shell wears its default.'); }
        const by = ctx.user()?.name ?? SKIN_PREVIEW_FRAME;
        await pick(null, 'system', by);
        const logged = await logPick(null, 'system', by);
        await settle();
        ctx.emit(SKIN_PICKED_EVENT, { skin: null, side: 'system' });
        const v = await view();
        return { ...v, said: `The pick is taken away. ${v.inForce.name} is in force.`, pick: logged?.id ?? null };
      },
    },
    {
      // the side the whole desktop wears, whatever skin is in force: Light or Dark pins it, Device follows the device.
      // With no skin picked, a side pins the default skin's side (and Device takes that away again)
      id: SKIN_COMMANDS.side, label: 'Wear the light or dark side, or follow the device', group: 'Skins', address: at('side'),
      phrases: ['wear the * side', 'use the * side of the skin', 'desktop in * mode'],
      run: async (args, ctx) => {
        const side = sideOf(args.side ?? args.scheme ?? args.words);
        if (!side) throw new ShellError('invalid', `It is one of: ${SKIN_PREVIEW_SCHEMES.map((m) => m.label).join(', ')}.`);
        const force = await inForce();
        if (!force.id) throw new ShellError('not_available', 'this host ships no skins: there is no side to pick');
        const label = SKIN_PREVIEW_SCHEMES.find((m) => m.id === side)!.label;
        if (force.mode === side && (side !== 'system' || !force.picked || known().some((s) => s.id === force.id))) { await settle(); return answer(side === 'system' ? 'The desktop follows the device already.' : `The desktop wears the ${side} side already.`); }
        const by = ctx.user()?.name ?? SKIN_PREVIEW_FRAME;
        // the default skin that was only pinned to a side goes back to being no pick at all
        const keep = force.picked && (side !== 'system' || known().some((s) => s.id === force.id));
        const skinId = keep || side !== 'system' ? force.id : null;
        await pick(skinId, side, by);
        const logged = await logPick(skinId, side, by);
        await settle();
        ctx.emit(SKIN_PICKED_EVENT, { skin: skinId, side });
        return { ...(await answer(side === 'system' ? `${force.name} follows the device.` : `${force.name}: ${label.toLowerCase()} side.`)), pick: logged?.id ?? null };
      },
    },
    {
      id: SKIN_COMMANDS.list, label: 'List the skins', group: 'Skins', address: at('list'),
      phrases: ['list the skins', 'what skins are there', 'which skins are there', 'which skin is this', 'what skin is this'],
      run: async () => {
        const v = await view();
        return { ...v, skins: skins.map((s) => ({ id: s.id, name: s.name, caption: s.caption, light: s.themes.light, dark: s.themes.dark })), said: `${skins.length} skins: ${skins.map((s) => s.name).join(', ')}. ${open ? `Trying on ${nameOf(shown)}. ` : ''}In force: ${v.inForce.name}.` };
      },
    },
    {
      id: SKIN_COMMANDS.dialog, label: 'Open or close the sample dialog', group: 'Skins', address: at('dialog'),
      phrases: ['* the sample dialog', 'sample dialog'],
      run: async (args) => { whileOpen(); dialog = yes(args.open ?? args.words, !dialog); return answer(dialog ? 'The sample dialog is open.' : 'The sample dialog is closed.'); },
    },
    {
      id: SKIN_COMMANDS.tab, label: 'Pick a sample tab', group: 'Skins', address: at('tab'),
      phrases: ['sample tab *', 'show the * sample tab', 'pick the * sample tab'],
      run: async (args) => {
        whileOpen();
        const t = partOf(SKIN_SAMPLES.tabs.items, args.tab ?? args.words, 'tab');
        if ('disabled' in t && t.disabled) throw new ShellError('invalid', `The ${t.label} tab is the disabled specimen: it cannot be picked.`);
        tab = t.id;
        return answer(`The ${t.label} tab is picked.`);
      },
    },
    {
      id: SKIN_COMMANDS.row, label: 'Expand or collapse a sample row', group: 'Skins', address: at('row'),
      phrases: ['sample row *', 'toggle the * sample row', 'expand the * sample row', 'collapse the * sample row'],
      run: async (args) => {
        whileOpen();
        const r = partOf(SKIN_SAMPLES.rows.items, args.row ?? args.words, 'row');
        const next = typeof args.open === 'boolean' ? args.open : !openRows.has(r.id);
        if (next) openRows.add(r.id); else openRows.delete(r.id);
        return answer(`${r.label} is ${next ? 'open' : 'folded'}.`);
      },
    },
    {
      id: SKIN_COMMANDS.menu, label: 'Open or close a sample menu', group: 'Skins', address: at('menu'),
      phrases: ['sample menu *', 'open the * sample menu', 'close the sample menu'],
      run: async (args) => {
        whileOpen();
        const asked = args.menu ?? args.words;
        if (!named(asked)) { menu = ''; return answer('The sample menu is closed.'); }
        const m = partOf(SKIN_SAMPLES.menus.items, asked, 'menu');
        menu = m.id;
        return answer(`The ${m.label} menu is open.`);
      },
    },
    {
      id: SKIN_COMMANDS.press, label: 'Press a sample', group: 'Skins', address: at('press'),
      phrases: ['press the sample button', 'press the * sample button', 'press sample *'],
      run: async (args) => {
        whileOpen();
        const what = cleanPhrase(args.what ?? args.words) || 'sample';
        // a specimen: it is pressed so the press can be seen and heard, and nothing changes
        return answer(`Pressed ${what} in ${nameOf(shown)}. It is a specimen: nothing changed.`);
      },
    },
  ];
  const extended = shell.extend(specs);
  if (!extended.ok) throw new ShellError(extended.code, `the skin preview could not add its commands: ${extended.message}`);

  // signed out of axHub nothing is tried on
  // the desktop asked for (the dock's Desktop, "show the desktop", Back to desktop) closes the preview: the icons
  // come back. Opening the preview shows the desktop first, while it is still closed, so that is not undone here.
  const offs = [
    shell.on('signed.out', () => closeAll()),
    shell.on('desktop.shown', (d) => { if ((d as { by?: unknown } | null)?.by === 'amberx.desktop') closeAll(); }),
  ];

  return Object.freeze({
    frame: SKIN_PREVIEW_FRAME,
    // the Skin list in Appearance: every skin the person has and did not hide, the same list the Skin Manager shows
    skins: () => (o.library ? o.library.listed() : skins.map((s) => ({ id: s.id, name: s.name, caption: s.caption, group: (skinsLibraryJson.skins.groups.fun as string[]).includes(s.id) ? 'Fun' : 'Professional' }))),
    trying: () => (open && shown ? { skin: shown, mode: scheme } : null),
    view,
    picks,
    landAsset: (app: { id: string; label: string }, p: SkinPick) => (o.assets ? skinPickAsset(o.assets, app, p) : null),
    landed: (appId: string) => {
      for (const a of (() => { const l = o.landed ? o.landed() : null; return Array.isArray(l) ? l : []; })()) { const hit = landedPickOf(a); if (hit && hit.asset.id === skinLandId(appId)) return hit.asset; }
      return null;
    },
    adopt,
    dispose: () => { for (const off of offs) off(); },
  });
}
