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
 *                       shell's part of the store). Back to the default takes the pick away again
 *
 * The screen is data (`SkinPreviewView`) a port draws; everything on it is a command of the shell (`amberx.skins.*`)
 * with an address and spoken phrases, so it works by voice, REST and MCP the way it works by a tap. Which skin is
 * tried on, which side, which sample tab, row, menu or dialog is open is the running shell's, like its windows: a
 * restart starts with the preview closed. Only a pick is saved, and only on axHub.
 *
 * Pure: no DOM, no React, no file system. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { DESKTOP_ADDRESS } from './amberx-desktop';
import { LOOK_DOC, shellLook, skinShips, type LookAssets, type LookMode } from './amberx-look';
import { PRESET_SKINS } from './amberx-settings';
import { SHELL_STORE_OWNER, ShellError, type AmberxShell, type ShellCommandSpec, type ShellContext, type ShellStore, type ShellStoreSource } from './amberx-shell';
import { APPEARANCE_FRAME, mergeAppearance, normalizeAppearance } from './engines/appearance';
import { CONSOLE_ASSET_REFS, type SettingsLayout } from './engines/console-assets.mjs';
// @ts-ignore: a plain .mjs engine with no type declarations yet (its results are typed here: SkinArrangement)
import { skinArrangeErrors, skinArrangement, skinSettingsArrangement } from './engines/skin-assets.mjs';

export const SKIN_PREVIEW_FRAME = 'amberx-skin-preview@1';
/** The shell's commands for the preview (registered as `amberx.<id>`). */
export const SKIN_COMMANDS = Object.freeze({
  open: 'skins.open', close: 'skins.close', show: 'skins.show', next: 'skins.next', previous: 'skins.previous', scheme: 'skins.scheme',
  use: 'skins.use', reset: 'skins.reset', list: 'skins.list', dialog: 'skins.dialog', tab: 'skins.tab', row: 'skins.row', menu: 'skins.menu', press: 'skins.press',
} as const);
/** The event told when a skin is picked or the pick is taken away (`amberx.skin.picked`: `{ skin }`, null = the default). */
export const SKIN_PICKED_EVENT = 'skin.picked';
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
  skin: { id: string; name: string; caption: string; description: string; n: number; of: number; styleTheme: string; themes: { light: string; dark: string }; inForce: boolean };
  /** every preset skin, the one tried on marked */
  skins: SkinCard[];
  scheme: LookMode;
  schemes: SkinOption[];
  /** the bar of the preview: step through the skins, pick the one shown, take the pick away, leave */
  bar: { address: string; previous: SkinAction; next: SkinAction; use: SkinAction | null; reset: SkinAction | null; close: SkinAction };
  /** Back to desktop: drawn where it stays on screen while the preview is scrolled; closes it, the icons come back */
  back: SkinAction;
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
  inForce: { id: string; name: string; source: 'axhub' | 'starter'; picked: boolean };
  /** the preview itself, while it is open */
  screen: SkinPreviewScreen | null;
}

export interface SkinPreview {
  readonly frame: typeof SKIN_PREVIEW_FRAME;
  /** the preset skins this host ships whole, in the order they are offered */
  skins(): Array<{ id: string; name: string; caption: string }>;
  /** the skin being tried on and its side, or null while the preview is closed */
  trying(): { skin: string; mode: LookMode } | null;
  /** the dock button, the skin in force and, while it is open, the preview */
  view(): Promise<SkinPreviewView>;
  /** stop listening to the shell */
  dispose(): void;
}

/* ================================================================== the preview */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const command = (id: string) => `amberx.${id}`;

export function createSkinPreview(o: { shell: AmberxShell; assets?: LookAssets; presets?: readonly string[]; store?: ShellStoreSource; now?: () => string; maps?: SkinMaps }): SkinPreview {
  const { shell } = o;
  const { cleanPhrase } = shell.engines.get('console-control-voice');
  const now = o.now ?? (() => new Date().toISOString());

  // the presets this host ships whole; one it lacks is never shown
  const skins: Array<{ id: string; name: string; caption: string; description: string; styleTheme: string; themes: { light: string; dark: string } }> = [];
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
    if (!o.assets) return { id: '', name: '', source: 'starter', picked: false };
    const doc = await appearance();
    const look = shellLook(o.assets, doc);
    const source = look.source === 'axhub' ? 'axhub' : 'starter';
    return { id: look.skin.id, name: look.skin.name, source, picked: source === 'axhub' && normalizeAppearance(doc)?.skin?.id === look.skin.id };
  };
  /** Write the shell-wide skin into axHub's document, or take it out; every other key of the document is kept. */
  const pick = async (skinId: string | null, by: string): Promise<void> => {
    const s = store();
    const base = normalizeAppearance(await s.value(LOOK_DOC, null));
    await s.set(LOOK_DOC, mergeAppearance(base ?? { $axf: APPEARANCE_FRAME }, { skin: skinId ? { id: skinId } : null }, by, now()));
  };

  /* ---------------- the screen (pure, from what is open) ---------------- */

  const action = (id: string, label: string, cmd: string, args: Record<string, unknown>, hint?: string): SkinAction =>
    ({ id, label, ...(hint ? { hint } : {}), command: command(cmd), args, address: skinButtonAddress(id) });
  const toggle = (): SkinOption => ({
    id: 'skins', label: 'Skins', hint: open ? 'Close the skin preview' : 'Skins: try one on, with every element on one screen',
    command: command(open ? SKIN_COMMANDS.close : SKIN_COMMANDS.open), args: {}, address: SKIN_TOGGLE_ADDRESS, on: open,
  });

  const screen = (force: SkinPreviewView['inForce']): SkinPreviewScreen | null => {
    const at = skins.findIndex((s) => s.id === shown);
    const s = skins[at];
    if (!s) return null;
    const isForce = force.id === s.id;
    return {
      address: SKIN_PREVIEW_ADDRESS,
      title: 'Skins',
      hint: `Trying on ${s.name}: the whole page wears it until the preview is closed. ${force.name ? `In force: ${force.name}.` : ''}`.trim(),
      skin: { id: s.id, name: s.name, caption: s.caption, description: s.description, n: at + 1, of: skins.length, styleTheme: s.styleTheme, themes: { ...s.themes }, inForce: isForce },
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
        use: isForce ? null : action('use', `Use ${s.name}`, SKIN_COMMANDS.use, { skin: s.id }, `Pick ${s.name}: the shell and every app that follows axHub wear it. Saved on axHub.`),
        reset: force.picked ? action('reset', 'Back to the default', SKIN_COMMANDS.reset, {}, 'Take the pick away: the shell wears its default skin again.') : null,
        close: action('close', 'Close', SKIN_COMMANDS.close, {}, 'Close the preview: the page wears the look in force again.'),
      },
      back: { id: 'desktop', label: 'Back to desktop', hint: 'Close the skin preview: the desktop and its icons come back.', command: 'amberx.desktop', args: {}, address: skinButtonAddress('desktop') },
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
    // signed out the shell shows nothing; then nothing is tried on either
    if (open && shell.auth && !(await shell.auth.check()).signedIn) closeAll();
    const force = await inForce();
    return { $axf: SKIN_PREVIEW_FRAME, open, toggle: toggle(), inForce: force, screen: open ? screen(force) : null };
  };

  /* ---------------- commands ---------------- */

  /** The preset a command names: its id, its name, or the start of its name. */
  const skinOf = (asked: unknown) => {
    const w = cleanPhrase(asked).replace(/\s+(?:skin|theme)$/, '').replace(/^the\s+/, '');
    const name = (s: { name: string }) => cleanPhrase(s.name);
    const hit = skins.find((s) => s.id === asked) ?? skins.find((s) => name(s) === w || cleanPhrase(s.id) === w) ?? (w ? skins.find((s) => name(s).startsWith(w)) : undefined);
    if (!hit) throw new ShellError('not_available', `no skin called "${String(asked ?? '')}" is here${skins.length ? `: ${skins.map((s) => s.name).join(', ')}` : ''}`);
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
  const reveal = async (ctx: ShellContext) => { if (!open) await ctx.run('amberx.desktop'); open = true; };
  const nameOf = (id: string) => skins.find((s) => s.id === id)?.name ?? id;

  const at = (fn: string) => `${DESKTOP_ADDRESS}/function:skins-${fn}`;
  const specs: ShellCommandSpec[] = [
    {
      id: SKIN_COMMANDS.open, label: 'Open the skin preview', group: 'Skins', address: at('open'),
      phrases: ['skins', 'show the skins', 'skin preview', 'open the skin preview', 'preview the skins', 'try on a skin'],
      run: async (args, ctx) => {
        need();
        if (named(args.skin)) shown = skinOf(args.skin).id;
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
        shown = skinOf(args.skin ?? args.words).id;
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
        const w = cleanPhrase(args.scheme ?? args.words).replace(/\s+(?:mode|side)$/, '');
        const hit = SKIN_PREVIEW_SCHEMES.find((m) => m.id === w || cleanPhrase(m.label) === w);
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
        await pick(s.id, ctx.user()?.name ?? SKIN_PREVIEW_FRAME);
        ctx.emit(SKIN_PICKED_EVENT, { skin: s.id });
        return answer(`${s.name} is picked: the shell and every app that follows axHub wear it.`);
      },
    },
    {
      id: SKIN_COMMANDS.reset, label: 'Go back to the default skin', group: 'Skins', address: at('reset'),
      phrases: ['reset the skin', 'back to the default skin', 'use the default skin', 'stop using the skin'],
      run: async (_args, ctx) => {
        if (!(await inForce()).picked) return answer('No skin is picked: the shell wears its default.');
        await pick(null, ctx.user()?.name ?? SKIN_PREVIEW_FRAME);
        ctx.emit(SKIN_PICKED_EVENT, { skin: null });
        const v = await view();
        return { ...v, said: `The pick is taken away. ${v.inForce.name} is in force.` };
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
    skins: () => skins.map((s) => ({ id: s.id, name: s.name, caption: s.caption })),
    trying: () => (open && shown ? { skin: shown, mode: scheme } : null),
    view,
    dispose: () => { for (const off of offs) off(); },
  });
}
