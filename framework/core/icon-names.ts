/**
 * icon-names@1: the one list of icon names every icon pack draws, and the icon-pack@1 format a pack is written in.
 *
 * READ THIS FIRST IF YOU DRAW A PACK
 * ==================================
 *
 * 1. The list. `ICON_LIST` below holds every name (ICON_COUNT of them, at least 100). Every pack in
 *    `framework/assets/icon-pack/` draws EVERY name. A pack that misses one fails
 *    `node framework/spec/check-icon-packs.mjs`, so an icon never falls back to another pack's style.
 *    A name is a lowercase word with dashes. Names are only ever added at the end of their group, never renamed.
 *
 * 2. The file. One pack = one asset@1 file `framework/assets/icon-pack/<id>.json`:
 *
 *      { "$axf": "asset@1", "type": "icon-pack", "id": "<id>", "name": "…", "version": "1.0.0", "description": "…",
 *        "data": {
 *          "style":  "outline" | "filled" | "duotone" | "sharp" | "rounded",     (as before; old readers use it)
 *          "grid":   24,                    (16-48: every path is drawn on a grid × grid square)
 *          "stroke": 1.75,                  (0.5-4, in grid units: the line width of stroked shapes)
 *          "linecap": "round" | "square" | "butt",
 *          "fallback": "none",              (new packs say "none": a full pack never borrows another style)
 *
 *          "look":   "line" | "solid" | "two-tone" | "neon" | "glass" | "sticker",   (new; left out = from style)
 *          "colors": { "main": "current", "second": "accent", "glow": "accent", "edge": "border" },
 *                    (new: which THEME color each named color part takes. A value is "current" = the color of the
 *                     text the icon sits in, or a theme token: text, muted, accent, accentText, accentSoft, bg,
 *                     surface, surface2, surface3, border, danger, success, warning, info, focus. Never a color.)
 *          "glow":   { "blur": 1.2, "auto": true, "opacity": "muted" },
 *                    (new: blur in grid units, 0.2-6. auto = every icon's main shapes are drawn once more
 *                     underneath, blurred, in the glow color, so a neon pack need not repeat its paths.)
 *          "edge":   { "width": 1.5, "auto": true },
 *                    (new: auto = every icon's main shapes get an outline of this width, in grid units 0.25-6,
 *                     underneath, in the edge color: the white rim of a sticker.)
 *          "tokens": { "stroke": true, "corners": true },
 *                    (new: may the theme's line width / corner softness tokens restyle this pack. Left out = yes for
 *                     line width, and yes for corners unless style is "sharp". A pack whose style would break says
 *                     false. Size is always the caller's.)
 *          "license": { "set": "Lucide", "name": "ISC", "source": "https://…", "text": "<the whole license text>" },
 *                    (new, required by the check: the open set the pack started from, its license (MIT, ISC,
 *                     Apache-2.0 or CC0-1.0, checked at the source), the address it came from, and the license
 *                     text itself. A pack drawn from nothing says name "own", set "Drawn for AmberX".)
 *
 *          "glyphs": {
 *            "<name>": {
 *              "d": "M3 11 12 3l9 8…",      (required, always: the icon's main shape as ONE path. Old readers draw
 *                                            only this, so it must read as the icon by itself.)
 *              "fill": true,                (old: fill `d` instead of stroking it)
 *              "secondary": "M…",           (old: a soft second shape under `d`; read as a filled "second" part)
 *              "parts": [                   (new: when present, the new drawer draws THESE, in order, bottom first,
 *                                            and ignores d / fill / secondary. At most ICON_PART_MAX parts.)
 *                { "d": "M…", "part": "second", "fill": true, "opacity": "tint" },
 *                { "d": "M…", "part": "main" },
 *                { "d": "M…", "part": "main", "fill": true, "line": true }
 *              ]
 *            }
 *          }
 *        } }
 *
 *    A part: `d` (path commands and numbers only, at most 2000 characters), `part` = main | second | glow | edge
 *    (which named color it takes; left out = main), `fill` (true = a filled shape; left out = a line),
 *    `line` (true on a filled part = also stroke it), `opacity` = a theme transparency token: disabled | muted |
 *    hover | tint | scrim | glass (left out = solid). Nothing else: no fill color, no stroke color, no hex, no
 *    rgb(), no color name, no style, no class, no gradient. The check fails any of them, in a part or anywhere in
 *    the pack: every icon is drawn in the theme's colors, never its own.
 *
 * 3. Reading, drawing and loading a pack: `framework/core/icon-pack.ts` (readIconPack, drawIcon, createIconLoader).
 *    The check: `node framework/spec/check-icon-packs.mjs [pack id …]` (no id = every pack in the folder).
 *
 * 4. CI. The two tests run in CI already (framework/cli/ci-checks.d/icon-packs-test.json). The check on the real
 *    packs is NOT in CI yet, because the packs of before are not filled and it would be red: the step that fills
 *    (or removes) the last unfilled pack adds `framework/cli/ci-checks.d/icon-packs.json`:
 *      { "id": "icon-packs", "job": "engine", "what": "every icon pack draws every name of the one list, in the
 *        theme's colors only, with its license", "run": "node framework/spec/check-icon-packs.mjs",
 *        "paths": ["framework/assets/icon-pack/", "framework/core/icon-names.ts", "framework/spec/check-icon-packs.mjs"] }
 *
 * The check reads this file as text: keep one `['name', 'Plain name', 'group'],` row per line between the two
 * marker lines, with nothing else there.
 */

export const ICON_NAMES_FRAME = 'icon-names@1';

export type IconGroup = 'app' | 'desktop' | 'action' | 'state' | 'arrow' | 'window' | 'layout';

/** The groups, in the order a picker shows them, with their plain names. */
export const ICON_GROUPS: ReadonlyArray<{ id: IconGroup; label: string }> = Object.freeze([
  { id: 'app', label: 'What an app is about' },
  { id: 'desktop', label: 'The desktop' },
  { id: 'action', label: 'Actions' },
  { id: 'state', label: 'States' },
  { id: 'arrow', label: 'Arrows' },
  { id: 'window', label: 'Window buttons' },
  { id: 'layout', label: 'Layout' },
]);

/** Every icon name: [name, plain name (what a screen reader and a picker say), group]. */
export const ICON_LIST: ReadonlyArray<readonly [name: string, label: string, group: IconGroup]> = Object.freeze([
  // icon-names:start
  ['home', 'Home', 'app'],
  ['settings', 'Settings', 'app'],
  ['bell', 'Notices', 'app'],
  ['layers', 'Layers', 'app'],
  ['package', 'Package', 'app'],
  ['build-studio', 'Build Studio', 'app'],
  ['pipeline', 'Pipeline', 'app'],
  ['users', 'Users', 'app'],
  ['user', 'One person', 'app'],
  ['skins', 'Skins', 'app'],
  ['palette', 'Colors', 'app'],
  ['rules', 'Rules', 'app'],
  ['sandbox', 'Sandbox', 'app'],
  ['gallery', 'Gallery', 'app'],
  ['photo', 'Photo', 'app'],
  ['video', 'Video', 'app'],
  ['camera', 'Camera', 'app'],
  ['phone', 'Phone', 'app'],
  ['phone-connect', 'Phone Connect', 'app'],
  ['automations', 'Automations', 'app'],
  ['audit', 'Audit', 'app'],
  ['chat', 'Chat', 'app'],
  ['mail', 'Mail', 'app'],
  ['calendar', 'Calendar', 'app'],
  ['clock', 'Clock', 'app'],
  ['map', 'Map', 'app'],
  ['globe', 'Web', 'app'],
  ['money', 'Money', 'app'],
  ['chart', 'Chart', 'app'],
  ['music', 'Music', 'app'],
  ['mic', 'Microphone', 'app'],
  ['code', 'Code', 'app'],
  ['terminal', 'Terminal', 'app'],
  ['database', 'Database', 'app'],
  ['server', 'Server', 'app'],
  ['cloud', 'Cloud', 'app'],
  ['robot', 'Robot', 'app'],
  ['key', 'Key', 'app'],
  ['lock', 'Lock', 'app'],
  ['shield', 'Shield', 'app'],
  ['files', 'Files', 'app'],
  ['folder', 'Folder', 'app'],
  ['file', 'File', 'app'],
  ['book', 'Book', 'app'],
  ['checklist', 'Checklist', 'app'],
  ['approvals', 'Approvals', 'app'],
  ['plugin', 'Plugin', 'app'],
  ['library', 'Library', 'app'],
  ['bug', 'Bug', 'app'],
  ['rocket', 'Launch', 'app'],
  ['sparkles', 'Sparkles', 'app'],
  ['tag', 'Tag', 'app'],
  ['desktop', 'Desktop', 'desktop'],
  ['dock', 'Dock', 'desktop'],
  ['toolbar', 'Toolbar', 'desktop'],
  ['edit-mode', 'Edit mode', 'desktop'],
  ['more', 'More', 'desktop'],
  ['dock-desktop', 'Dock button: show the desktop', 'desktop'],
  ['dock-edit', 'Dock button: edit mode', 'desktop'],
  ['dock-skins', 'Dock button: skins', 'desktop'],
  ['dock-settings', 'Dock button: settings', 'desktop'],
  ['widget', 'Widget', 'desktop'],
  ['wallpaper', 'Wallpaper', 'desktop'],
  ['window', 'Window', 'desktop'],
  ['search', 'Search', 'action'],
  ['star', 'Star', 'action'],
  ['check', 'Check', 'action'],
  ['x', 'Close', 'action'],
  ['plus', 'Add', 'action'],
  ['minus', 'Take away', 'action'],
  ['edit', 'Edit', 'action'],
  ['trash', 'Delete', 'action'],
  ['copy', 'Copy', 'action'],
  ['cut', 'Cut', 'action'],
  ['paste', 'Paste', 'action'],
  ['save', 'Save', 'action'],
  ['share', 'Share', 'action'],
  ['download', 'Download', 'action'],
  ['upload', 'Upload', 'action'],
  ['undo', 'Undo', 'action'],
  ['redo', 'Redo', 'action'],
  ['refresh', 'Refresh', 'action'],
  ['play', 'Play', 'action'],
  ['pause', 'Pause', 'action'],
  ['stop', 'Stop', 'action'],
  ['send', 'Send', 'action'],
  ['link', 'Link', 'action'],
  ['external', 'Open outside', 'action'],
  ['attach', 'Attach', 'action'],
  ['filter', 'Filter', 'action'],
  ['sort', 'Sort', 'action'],
  ['pin', 'Pin', 'action'],
  ['heart', 'Like', 'action'],
  ['eye', 'Show', 'action'],
  ['eye-off', 'Hide', 'action'],
  ['drag', 'Drag', 'action'],
  ['move', 'Move', 'action'],
  ['zoom-in', 'Zoom in', 'action'],
  ['zoom-out', 'Zoom out', 'action'],
  ['unlock', 'Unlock', 'action'],
  ['sign-in', 'Sign in', 'action'],
  ['sign-out', 'Sign out', 'action'],
  ['print', 'Print', 'action'],
  ['done', 'Done', 'state'],
  ['failed', 'Failed', 'state'],
  ['warning', 'Warning', 'state'],
  ['waiting', 'Waiting', 'state'],
  ['running', 'Running', 'state'],
  ['info', 'Information', 'state'],
  ['help', 'Help', 'state'],
  ['offline', 'Offline', 'state'],
  ['online', 'Online', 'state'],
  ['arrow-up', 'Arrow up', 'arrow'],
  ['arrow-down', 'Arrow down', 'arrow'],
  ['arrow-left', 'Arrow left', 'arrow'],
  ['arrow-right', 'Arrow right', 'arrow'],
  ['chevron-up', 'Small arrow up', 'arrow'],
  ['chevron-down', 'Small arrow down', 'arrow'],
  ['chevron-left', 'Small arrow left', 'arrow'],
  ['chevron-right', 'Small arrow right', 'arrow'],
  ['expand', 'Open out', 'arrow'],
  ['collapse', 'Fold in', 'arrow'],
  ['window-close', 'Close the window', 'window'],
  ['window-minimize', 'Minimize the window', 'window'],
  ['window-maximize', 'Maximize the window', 'window'],
  ['window-restore', 'Window back to its size', 'window'],
  ['window-fullscreen', 'Full screen', 'window'],
  ['menu', 'Menu', 'layout'],
  ['grid', 'Grid', 'layout'],
  ['list', 'List', 'layout'],
  ['table', 'Table', 'layout'],
  ['columns', 'Columns', 'layout'],
  ['rows', 'Rows', 'layout'],
  ['sidebar', 'Side panel', 'layout'],
  ['tabs', 'Tabs', 'layout'],
  ['split', 'Split view', 'layout'],
  ['sliders', 'Controls', 'layout'],
  // icon-names:end
]);

/** Every name, in list order. */
export const ICON_NAMES: readonly string[] = Object.freeze(ICON_LIST.map((row) => row[0]));
export const ICON_COUNT = ICON_NAMES.length;
/** The fewest names the list may ever hold. */
export const ICON_NAMES_MIN = 100;
/** The 12 names the packs had before the list: they stay in it for good. */
export const ICON_NAMES_FIRST: readonly string[] = Object.freeze(['home', 'settings', 'search', 'bell', 'star', 'check', 'x', 'plus', 'menu', 'grid', 'layers', 'package']);
/** How a name is written: a lowercase word with dashes, at most 48 characters (the pack rules' own limit). */
export const ICON_NAME = /^[a-z][a-z0-9-]{0,47}$/;

const BY_NAME = new Map(ICON_LIST.map((row) => [row[0], row] as const));

export function isIconName(name: unknown): name is string {
  return typeof name === 'string' && BY_NAME.has(name);
}

/** The plain name of an icon ("Build Studio"), or '' for a name that is not in the list. */
export function iconLabel(name: string): string {
  return BY_NAME.get(name)?.[1] ?? '';
}

export function iconGroup(name: string): IconGroup | '' {
  return BY_NAME.get(name)?.[2] ?? '';
}

export function iconsIn(group: IconGroup): string[] {
  return ICON_LIST.filter((row) => row[2] === group).map((row) => row[0]);
}

/** The names of the list a set of glyphs lacks, in list order. */
export function missingIcons(glyphs: unknown): string[] {
  const have = glyphs && typeof glyphs === 'object' ? (glyphs as Record<string, unknown>) : {};
  return ICON_NAMES.filter((name) => !Object.prototype.hasOwnProperty.call(have, name));
}

/** What is wrong with the list itself; empty = fine. (The test runs it; a build that edits the list runs the test.) */
export function iconListProblems(list: ReadonlyArray<readonly [string, string, string]> = ICON_LIST): string[] {
  const out: string[] = [];
  const names = list.map((row) => row[0]);
  if (names.length < ICON_NAMES_MIN) out.push(`the list has ${names.length} names; it needs at least ${ICON_NAMES_MIN}`);
  const seen = new Set<string>();
  for (const [name, label, group] of list) {
    if (seen.has(name)) out.push(`"${name}" is in the list twice`);
    seen.add(name);
    if (!ICON_NAME.test(name)) out.push(`"${name}" is not a lowercase word with dashes`);
    if (!String(label ?? '').trim()) out.push(`"${name}" has no plain name`);
    if (!ICON_GROUPS.some((g) => g.id === group)) out.push(`"${name}" is in "${group}", which is not a group`);
  }
  for (const name of ICON_NAMES_FIRST) if (!seen.has(name)) out.push(`"${name}" was in the first packs and must stay in the list`);
  return out;
}

/**
 * The icon each part of the new desktop draws by default, so no two of them share one (the star once meant Skins,
 * Pipeline and Users). An app or plugin not named here keeps the icon its manifest names.
 */
export const DESKTOP_ICONS: Readonly<Record<string, string>> = Object.freeze({
  'build-studio': 'build-studio',
  pipeline: 'pipeline',
  users: 'users',
  skins: 'skins',
  rules: 'rules',
  sandbox: 'sandbox',
  xgallery: 'gallery',
  'phone-connect': 'phone-connect',
  'every-app': 'checklist',
  approvals: 'approvals',
  files: 'files',
  settings: 'settings',
  desktop: 'desktop',
  'edit-mode': 'edit-mode',
  dock: 'dock',
  toolbar: 'toolbar',
  more: 'more',
  'dock:desktop': 'dock-desktop',
  'dock:edit': 'dock-edit',
  'dock:skins': 'dock-skins',
  'dock:settings': 'dock-settings',
});

/** Icons more than one of the given apps draw: [{ icon, apps }] (empty = every app has an icon of its own). */
export function sharedIcons(apps: ReadonlyArray<{ id: string; icon?: string }>): Array<{ icon: string; apps: string[] }> {
  const by = new Map<string, string[]>();
  for (const app of apps) {
    const icon = String(app.icon ?? '').trim();
    if (!icon) continue;
    by.set(icon, [...(by.get(icon) ?? []), app.id]);
  }
  return [...by].filter(([, ids]) => ids.length > 1).map(([icon, ids]) => ({ icon, apps: ids }));
}
