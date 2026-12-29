/**
 * token-registry@1 + skin-snapshot@1 (build token-registry-skin-editor-live-sandbox, Brett Nov 13 2026: "list every
 * token in a registry; any time a new UI is made add its tokens to the registry; an editor that takes whatever UI you
 * pick and throws it in a sandbox with live preview, hot render as you edit; a default skin; every edit takes a snapshot,
 * you see the chain of edits like a disk snapshot and can revert to any point; at any point export current to a new skin").
 *
 * ONE registry of every `--fx-*` token the engines, the base stylesheet, the colour themes and the manifests define:
 * element type, area (layout / style / colour / behaviour), state, light / dark, level (basic / pro / advanced), a
 * plain-English description, the default and the source. The document is framework/schemas/token-registry.json, written
 * by framework/cli/token-registry.mjs (`sync`) from the same derivation check-theme.mjs uses, so a token the engines add
 * lands in the registry the next time it is synced, and the CI check (spec/check-token-registry.mjs) fails on a token
 * a UI reads that is not registered, and on a registered token nothing reads.
 *
 * A new UI, component or plugin registers its tokens through its manifest (plugin.json / axf.manifest.json):
 *   "tokens": { "$axf": "token-registry@1", "uses": [<the --fx-* ids its files read>], "defines": [{ "id": <a --fx-* id of its own>, "element": …, … }] }
 * `uses` = the tokens its own files read (the check compares it with what the files really read); `defines` = tokens of
 * its own, merged into the registry. The template carries the block.
 *
 * skin-snapshot@1 is the Skin Editor's history: every edit is a snapshot with a parent, the chain reads like disk
 * snapshots, a revert is a new snapshot whose state is the target's (nothing is ever lost), and any snapshot's state
 * exports as a skin asset (asset@1 `skin`): the mapped tokens ride the skin's `extras.settings` as control@1 token
 * overrides (engines/control-tokens.mjs), so applying the skin applies the edits everywhere.
 *
 * token-map@1 (Build Studio rule "Every theme covers every token in the map", Dec 22 2026) is the COMPLETE map: every
 * styling case of every UI element (alternating rows, header, hover, selected, focused, disabled, error, empty and
 * loading states, borders, dividers, scrollbars, shadows, focus rings, selection, tones), generated from one
 * declarative table (TOKEN_MAP: element → part → property × state) and merged with the registry document, so a theme
 * can be held to "fills every token, light and dark" and a UI to "styled only by tokens in the map" (tokenMap,
 * tokenMapGaps, tokenMapCoverage, tokenMapErrors below; engines/skin-coverage.mjs and the CI checks read them).
 *
 * Pure (no IO, no DOM); the CLI, the CI check, the console plugin (web + Python twin for voice) and the tests share it.
 * Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */

import { CONTROL_ELEMENTS } from './control-registry.mjs';

export const TOKEN_REGISTRY_FRAME = 'token-registry@1';
export const TOKEN_MAP_FRAME = 'token-map@1';
export const SKIN_SNAPSHOT_FRAME = 'skin-snapshot@1';
export const TOKEN_MANIFEST_FRAME = TOKEN_REGISTRY_FRAME;

/** Where a token acts. Append-only. */
export const TOKEN_AREAS = ['layout', 'style', 'colour', 'behaviour'];
/** Who should see it: basic = the handful everyone changes, pro = per-element looks, advanced = the engine's knobs. */
export const TOKEN_LEVELS = ['basic', 'pro', 'advanced'];
export const LEVEL_RANK = { basic: 0, pro: 1, advanced: 2 };
/** The interaction state a token styles (`any` = not state-bound). Append-only. */
export const TOKEN_STATES = ['any', 'idle', 'hover', 'active', 'selected', 'focus', 'pressed', 'disabled', 'open', 'on', 'off', 'checked', 'alt', 'error', 'empty', 'loading', 'readonly', 'dragging', 'drop', 'visited', 'indeterminate'];
/** Which scheme it is for: a colour theme is light or dark; most tokens are `both`. */
export const TOKEN_SCHEMES = ['both', 'light', 'dark'];
/** Snapshot kinds: the default skin at the root, an edit, a revert (a new snapshot that copies an old state), an import. */
export const SNAPSHOT_KINDS = ['default', 'edit', 'revert', 'import'];
export const SNAPSHOT_MAX = 1000;
export const TOKEN_ID = /^--fx-[a-z0-9]+(-[a-z0-9]+)*$/;
export const DEFAULT_SKIN_ID = 'default';
export const DEFAULT_SKIN_LABEL = 'Default skin';
/** The skin `extras.settings` key that keeps tokens no control@1 set can carry (component variables). */
export const SKIN_VARS_KEY = 'axf.skin-editor.vars';
export const SKIN_ID = /^[a-z0-9][a-z0-9-]{0,59}$/;

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v, max = 400) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const kebab = (s) => s.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
const camel = (s) => s.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
const SCALAR = (v) => typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));

/* ================================================================== classifying a token by its name */

/** Component / element prefixes → the element type (the asset type or control the token belongs to). */
export const TOKEN_ELEMENTS = {
  btn: 'button', iconbtn: 'icon-button', slider: 'slider', seg: 'segmented', chip: 'chip', tab: 'tab-group', tabs: 'tab-group',
  grid: 'grid', table: 'grid', row: 'grid', card: 'container', container: 'container', dialog: 'dialog', popover: 'popup', popup: 'popup',
  menu: 'context-menu', menubar: 'app-menu', nav: 'nav-menu', navs: 'nav-style', toolbar: 'toolbar', banner: 'banner', window: 'window',
  input: 'field', field: 'field', select: 'select', form: 'form-field', badge: 'badge', gauge: 'gauge', meter: 'meter', avatar: 'avatar', progress: 'progress',
  status: 'status', clock: 'clock', counter: 'counter', link: 'link', label: 'label', divider: 'divider', spacer: 'spacer', note: 'note',
  layout: 'layout', type: 'typography', dens: 'density', size: 'sizing', opacity: 'transparency', backdrop: 'transparency', shadow: 'surface',
  radius: 'surface', font: 'typography', heading: 'heading', tracking: 'typography', motion: 'motion', scrim: 'transparency', icon: 'icon',
  search: 'search-bar', logo: 'logo', toast: 'toast', settings: 'settings', agent: 'agent-card', help: 'help', focus: 'focus-ring',
  text: 'text', eyebrow: 'eyebrow', kbd: 'code', md: 'markdown', check: 'checkbox', switch: 'switch', colorfield: 'color-field', choice: 'choice-grid',
  section: 'section', dcard: 'card', list: 'list', tree: 'tree', tooltip: 'tooltip', scrollbar: 'scrollbar', selection: 'selection', skeleton: 'skeleton',
  spinner: 'spinner', waiting: 'waiting', blank: 'empty-state',
};
/** Plain words for the element types (the description reads "Button: …"). */
export const ELEMENT_LABELS = {
  button: 'Button', 'icon-button': 'Icon button', slider: 'Slider', segmented: 'Segmented control', chip: 'Chip', 'tab-group': 'Tab group', grid: 'Grid',
  container: 'Container', dialog: 'Dialog', popup: 'Popup', 'context-menu': 'Menu', 'app-menu': 'Menu bar', 'nav-menu': 'Navigation', 'nav-style': 'Navigation style',
  toolbar: 'Toolbar', banner: 'Banner', window: 'Window', field: 'Field', badge: 'Badge', gauge: 'Gauge', meter: 'Meter', avatar: 'Avatar', progress: 'Progress bar',
  status: 'Status', clock: 'Clock', counter: 'Counter', link: 'Link', label: 'Label', divider: 'Divider', spacer: 'Spacer', note: 'Note', layout: 'Layout',
  typography: 'Text', density: 'Density', sizing: 'Sizing', transparency: 'Transparency', surface: 'Surface', motion: 'Motion', icon: 'Icon', 'search-bar': 'Search bar',
  logo: 'Logo', toast: 'Toast', settings: 'Settings', 'agent-card': 'Agent card', help: 'Help', 'focus-ring': 'Focus ring', palette: 'Colour palette', page: 'Page',
  select: 'Select', 'form-field': 'Form field', text: 'Text', heading: 'Heading', eyebrow: 'Eyebrow', code: 'Keyboard key', markdown: 'Rich text', checkbox: 'Checkbox', switch: 'Switch', 'color-field': 'Colour field',
  'choice-grid': 'Choice grid', section: 'Section', card: 'Data card', list: 'List', tree: 'Tree', tooltip: 'Tooltip', scrollbar: 'Scrollbar', selection: 'Text selection',
  skeleton: 'Loading placeholder', spinner: 'Spinner', waiting: 'Waiting', 'empty-state': 'Empty state',
};
const STATE_WORDS = { hover: 'hover', active: 'active', selected: 'selected', focus: 'focus', pressed: 'pressed', disabled: 'disabled', open: 'open', on: 'on', off: 'off', checked: 'checked', idle: 'idle', alt: 'alt', error: 'error', empty: 'empty', loading: 'loading', readonly: 'readonly', dragging: 'dragging', drop: 'drop', visited: 'visited', indeterminate: 'indeterminate' };
/** How the states added with token-map@1 read in a sentence (the older ones read "when <state>"). */
const STATE_PHRASES = { alt: 'on alternating rows', error: 'when in error', empty: 'when empty', loading: 'while loading', readonly: 'when read-only', dragging: 'while dragged', drop: 'as a drop target', visited: 'when visited', indeterminate: 'when indeterminate' };
const COLOUR_WORDS = new Set(['bg', 'background', 'color', 'colour', 'text', 'ink', 'fill', 'stroke', 'border', 'accent', 'surface', 'surface2', 'surface3', 'muted', 'success', 'warning', 'danger', 'info', 'scrim', 'tint', 'glow', 'ring', 'line', 'lines', 'overlay', 'wash', 'soft', 'brand']);
/** Hand-written sentences for the tokens every skin touches (the name alone reads poorly for these). */
export const TOKEN_DESCRIPTIONS = {
  '--fx-bg': 'Page background behind everything.', '--fx-surface': 'Background of cards, panels and dialogs.', '--fx-surface2': 'Second surface level: raised rows, hover washes, inputs.',
  '--fx-surface3': 'Third surface level: menus and popovers above the panels.', '--fx-text': 'Main text colour.', '--fx-muted': 'Secondary text: captions, hints, de-emphasised labels.',
  '--fx-border': 'Border and divider colour.', '--fx-accent': 'Accent colour: primary buttons, links, selection.', '--fx-accent-text': 'Text drawn on the accent colour.',
  '--fx-accent-soft': 'Soft accent wash behind selected rows and chips.', '--fx-success': 'Success colour for done states and confirmations.', '--fx-warning': 'Warning colour for attention states.',
  '--fx-danger': 'Danger colour for errors and destructive actions.', '--fx-info': 'Information colour for neutral notices.', '--fx-font': 'Body font family.', '--fx-font-display': 'Display font for headings and brand text.',
  '--fx-font-mono': 'Monospace font for code and logs.', '--fx-font-size': 'Base text size everything scales from.', '--fx-space': 'Spacing unit every gap and padding multiplies.',
  '--fx-radius-sm': 'Small corner radius: chips, inputs, small buttons.', '--fx-radius-md': 'Medium corner radius: buttons, cards.', '--fx-radius-lg': 'Large corner radius: dialogs, windows.',
  '--fx-border-w': 'Border width of controls and frames.', '--fx-shadow-sm': 'Small shadow under raised controls.', '--fx-shadow-md': 'Medium shadow under cards and popovers.', '--fx-shadow-lg': 'Large shadow under dialogs and windows.',
  '--fx-motion': 'Duration of transitions and animations.', '--fx-ease': 'Easing curve of transitions.', '--fx-blur': 'Blur behind translucent surfaces.', '--fx-heading-weight': 'Font weight of headings.',
  '--fx-tracking': 'Letter spacing of text.', '--fx-row-h': 'Height of list and table rows.', '--fx-density-k': 'Density factor the spacing and row heights multiply.', '--fx-scrim': 'Dimming layer behind dialogs and sheets.',
  '--fx-content-max': 'Maximum width of page content.', '--fx-focus': 'Focus ring colour.', '--fx-opacity-disabled': 'Transparency of disabled controls.', '--fx-opacity-muted': 'Transparency of de-emphasised content.',
  '--fx-opacity-hover': 'Strength of the hover wash over a surface.', '--fx-opacity-tint': 'Strength of soft status and accent backgrounds.', '--fx-opacity-scrim': 'Darkness of the scrim behind dialogs.',
  '--fx-opacity-glass': 'How much surface colour a glass panel keeps.', '--fx-opacity-dialog': 'Transparency of dialogs, drawers and sheets.', '--fx-opacity-settings': 'Transparency of settings and tool windows.',
  '--fx-opacity-panel': 'Transparency of cards and panels.', '--fx-opacity-menu': 'Transparency of menus and popovers.', '--fx-opacity-toolbar': 'Transparency of toolbars and the menu bar.', '--fx-opacity-banner': 'Transparency of banners.',
  '--fx-backdrop-dialog': 'Backdrop blur behind translucent dialogs.', '--fx-backdrop-settings': 'Backdrop blur behind translucent settings windows.', '--fx-backdrop-panel': 'Backdrop blur behind translucent panels.',
  '--fx-backdrop-menu': 'Backdrop blur behind translucent menus.', '--fx-backdrop-toolbar': 'Backdrop blur behind translucent toolbars.', '--fx-backdrop-banner': 'Backdrop blur behind translucent banners.',
  '--fx-grid-areas': 'Layout grid areas of the app frame.', '--fx-grid-cols': 'Layout grid columns of the app frame.', '--fx-grid-rows': 'Layout grid rows of the app frame.',
  '--fx-grid-areas-m': 'Layout grid areas of the app frame on a phone.', '--fx-grid-rows-m': 'Layout grid rows of the app frame on a phone.',
};
const LAYOUT_WORDS = new Set(['areas', 'cols', 'rows', 'width', 'height', 'side', 'sides', 'max', 'min', 'content', 'nav', 'inspector', 'edge', 'cut', 'cutoff', 'region', 'orientation', 'per', 'columns', 'span', 'm']);
const BEHAVIOUR_WORDS = new Set(['motion', 'ease', 'easing', 'duration', 'transition', 'delay', 'speed', 'anim', 'animation', 'blur']);
const BASIC_TOKENS = new Set(['--fx-bg', '--fx-surface', '--fx-text', '--fx-muted', '--fx-border', '--fx-accent', '--fx-accent-text', '--fx-accent-soft', '--fx-success', '--fx-warning', '--fx-danger', '--fx-font', '--fx-font-size', '--fx-space', '--fx-radius-md', '--fx-border-w']);
const ADVANCED_RE = /^--fx-(layout-|backdrop-|density-k$|tracking$|shadow-|motion|type-scale-|dens-|size-|navs-|grid-areas|grid-cols|grid-rows|content-max)/;
const PLAIN = {
  bg: 'background', background: 'background', color: 'colour', colour: 'colour', text: 'text colour', fg: 'text colour', ink: 'ink colour', fill: 'fill', border: 'border', 'border-w': 'border width',
  radius: 'corner radius', pad: 'padding', padding: 'padding', px: 'horizontal padding', py: 'vertical padding', gap: 'gap', h: 'height', w: 'width', height: 'height', width: 'width',
  font: 'font', size: 'size', weight: 'font weight', shadow: 'shadow', opacity: 'transparency', backdrop: 'backdrop blur', blur: 'blur', motion: 'motion', ease: 'easing', duration: 'duration',
  areas: 'grid areas', cols: 'grid columns', rows: 'grid rows', sm: 'small', md: 'medium', lg: 'large', xl: 'extra large', xs: 'extra small', m: 'phone', scale: 'scale', line: 'line', k: 'factor',
  indicator: 'active indicator', ring: 'focus ring', surface: 'surface', surface2: 'second surface', surface3: 'third surface', muted: 'muted text', accent: 'accent', soft: 'soft wash', scrim: 'scrim',
  success: 'success colour', warning: 'warning colour', danger: 'danger colour', info: 'info colour', display: 'display font', mono: 'monospace font', tracking: 'letter spacing', heading: 'heading',
  row: 'row', per: 'per', max: 'maximum', min: 'minimum', content: 'content', nav: 'navigation', inspector: 'inspector', edge: 'edge', dens: 'density', type: 'type',
  case: 'letter case', decoration: 'underline', offset: 'offset', indent: 'indent', opt: 'option', sep: 'separator', btn: 'button', alt: 'alternating',
};

/** The part of a name after `--fx-`, split into words. */
export const tokenWords = (name) => String(name ?? '').replace(/^--fx-/, '').split('-').filter(Boolean);

/** What a token is for, read from its name alone. `colourKeys` = the colour theme token keys (kebab) so palette tokens are known. */
export function classifyToken(name, colourKeys = []) {
  const words = tokenWords(name);
  const [head, ...rest] = words;
  const paletteSet = new Set(colourKeys.map((k) => kebab(k)));
  const bare = words.join('-');
  // `text` alone is the palette's text colour; with more words it is the Text control's own token
  let element = (head === 'text' && (!rest.length || paletteSet.has(bare)) ? undefined : TOKEN_ELEMENTS[head]) ?? (paletteSet.has(bare) || COLOUR_WORDS.has(head) ? 'palette' : 'page');
  if (head === 'opacity' || head === 'backdrop') element = 'transparency';
  if (head === 'grid' && (rest[0] === 'areas' || rest[0] === 'cols' || rest[0] === 'rows')) element = 'layout';
  // area
  let area = 'style';
  if (element === 'palette' || element === 'transparency' || words.some((w) => COLOUR_WORDS.has(w) && !['border', 'line', 'lines'].includes(w)) || /-(bg|text|color|colour|border-color|fill|ink|tint)$/.test(bare)) area = 'colour';
  if (element === 'layout' || (head === 'layout') || words.some((w) => LAYOUT_WORDS.has(w) && !['max', 'min', 'content', 'm'].includes(w)) && element !== 'palette') area = 'layout';
  if (words.some((w) => BEHAVIOUR_WORDS.has(w))) area = 'behaviour';
  if (/^--fx-(border|border-w)$/.test(name)) area = 'style';
  if (/-shadow(-|$)/.test(bare) && element !== 'palette') area = 'style';
  if (/^--fx-(grid-(cols|rows|areas)|layout-)/.test(name)) area = 'layout';
  // state and scheme
  const state = words.map((w) => STATE_WORDS[w]).find(Boolean) ?? 'any';
  const scheme = words.includes('light') ? 'light' : words.includes('dark') ? 'dark' : 'both';
  // level
  let level = 'pro';
  if (BASIC_TOKENS.has(name) || (element === 'palette' && paletteSet.has(bare) && !/-(hover|active|soft|2|3)$/.test(bare) && words.length === 1)) level = 'basic';
  if (ADVANCED_RE.test(name)) level = 'advanced';
  return { element, area, state, scheme, level, description: describeToken(name, element, state) };
}

/** A plain sentence for a token from its name: "Button: background on hover." */
export function describeToken(name, element, state = 'any') {
  if (TOKEN_DESCRIPTIONS[name]) return TOKEN_DESCRIPTIONS[name];
  const words = tokenWords(name);
  const el = ELEMENT_LABELS[element] ?? 'Page';
  let body = words.filter((w) => !(w in TOKEN_ELEMENTS && words[0] === w) && !STATE_WORDS[w]).map((w) => PLAIN[w] ?? w).join(' ');
  if (!body) body = PLAIN[words[0]] ?? words[0] ?? 'value';
  const when = state !== 'any' ? ` ${STATE_PHRASES[state] ?? `when ${state}`}` : '';
  return `${el}: ${body}${when}.`.replace(/\s+/g, ' ');
}

/* ================================================================== the registry document */

/** One registry entry, shaped and bounded; null when the id is not a token. `fallback` fills what `raw` leaves out. */
export function normalizeToken(raw, fallback = {}) {
  const id = str(raw?.id ?? raw?.token ?? fallback.id, 80);
  if (!TOKEN_ID.test(id)) return null;
  const guess = classifyToken(id, fallback.colourKeys ?? []);
  const pick = (k, list) => { const v = str(raw?.[k] ?? fallback[k], 40); return list.includes(v) ? v : guess[k]; };
  const out = {
    id,
    element: str(raw?.element ?? fallback.element, 40) || guess.element,
    area: pick('area', TOKEN_AREAS),
    state: pick('state', TOKEN_STATES),
    scheme: pick('scheme', TOKEN_SCHEMES),
    level: pick('level', TOKEN_LEVELS),
    description: str(raw?.description ?? fallback.description, 400) || guess.description,
    default: SCALAR(raw?.default) ? raw.default : SCALAR(fallback.default) ? fallback.default : '',
    source: str(raw?.source ?? fallback.source, 120) || 'unknown',
  };
  if (Array.isArray(raw?.sources ?? fallback.sources)) out.sources = [...new Set((raw?.sources ?? fallback.sources).map((s) => str(s, 200)).filter(Boolean))].slice(0, 50);
  if (raw?.set && typeof raw.set === 'object') out.set = { target: str(raw.set.target, 40), path: str(raw.set.path, 80) };
  if (raw?.deprecated === true) out.deprecated = true;
  return out;
}

/** The registry document, shaped: tokens sorted by id, duplicates merged (the later entry wins field by field). */
export function normalizeRegistry(raw) {
  const byId = new Map();
  for (const t of Array.isArray(raw?.tokens) ? raw.tokens : []) {
    const n = normalizeToken(t);
    if (!n) continue;
    byId.set(n.id, byId.has(n.id) ? { ...byId.get(n.id), ...n } : n);
  }
  return { $axf: TOKEN_REGISTRY_FRAME, version: Number.isInteger(raw?.version) && raw.version > 0 ? raw.version : 1, updatedAt: str(raw?.updatedAt, 40), tokens: [...byId.values()].sort((a, b) => a.id.localeCompare(b.id)) };
}

/** What is wrong with a registry document (empty = valid). */
export function registryErrors(raw) {
  const errors = [];
  if (!isObj(raw)) return ['the registry must be an object'];
  if (raw.$axf !== TOKEN_REGISTRY_FRAME) errors.push(`$axf must be ${TOKEN_REGISTRY_FRAME}`);
  if (!Array.isArray(raw.tokens)) return [...errors, 'tokens must be an array'];
  const seen = new Set();
  raw.tokens.forEach((t, i) => {
    const at = `tokens[${i}]`;
    if (!isObj(t)) { errors.push(`${at}: not an object`); return; }
    if (!TOKEN_ID.test(t.id ?? '')) errors.push(`${at}: id "${t.id}" is not a --fx-* token`);
    else if (seen.has(t.id)) errors.push(`${at}: duplicate id ${t.id}`);
    seen.add(t.id);
    if (!TOKEN_AREAS.includes(t.area)) errors.push(`${at} ${t.id}: area must be one of ${TOKEN_AREAS.join(', ')}`);
    if (!TOKEN_LEVELS.includes(t.level)) errors.push(`${at} ${t.id}: level must be one of ${TOKEN_LEVELS.join(', ')}`);
    if (!TOKEN_STATES.includes(t.state)) errors.push(`${at} ${t.id}: state must be one of ${TOKEN_STATES.join(', ')}`);
    if (!TOKEN_SCHEMES.includes(t.scheme)) errors.push(`${at} ${t.id}: scheme must be light, dark or both`);
    if (!str(t.element)) errors.push(`${at} ${t.id}: element missing`);
    if (!str(t.description) || !/[.!?]$/.test(str(t.description))) errors.push(`${at} ${t.id}: description must be a plain sentence ending with a full stop`);
    if (!str(t.source)) errors.push(`${at} ${t.id}: source missing`);
  });
  return errors;
}

/** The tokens a level shows: basic = basic only; pro = basic + pro; advanced = everything. */
export const tokensAtLevel = (tokens, level) => tokens.filter((t) => (LEVEL_RANK[t.level] ?? 2) <= (LEVEL_RANK[level] ?? 2));

/** Search and filter: words match the id, element, description, area, state and source (every word must hit). */
export function searchTokens(tokens, { q = '', area = '', element = '', level = '', state = '', scheme = '', source = '' } = {}) {
  const words = String(q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  return tokens.filter((t) => {
    if (area && t.area !== area) return false;
    if (element && t.element !== element) return false;
    if (level && (LEVEL_RANK[t.level] ?? 2) > (LEVEL_RANK[level] ?? 2)) return false;
    if (state && t.state !== state) return false;
    if (scheme && t.scheme !== scheme && t.scheme !== 'both') return false;
    if (source && !String(t.source).includes(source) && !(t.sources ?? []).some((s) => s.includes(source))) return false;
    if (!words.length) return true;
    const hay = `${t.id} ${t.element} ${t.description} ${t.area} ${t.state} ${t.source} ${t.level}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Counts by element, area and level (the registry page's summary). */
export function registrySummary(tokens) {
  const count = (k) => tokens.reduce((m, t) => ((m[t[k]] = (m[t[k]] ?? 0) + 1), m), {});
  return { total: tokens.length, elements: count('element'), areas: count('area'), levels: count('level'), states: count('state') };
}

/* ================================================================== manifests (plugin.json / axf.manifest.json) */

/** The `tokens` block of a manifest, shaped: `uses` (ids the UI reads) and `defines` (its own registry entries). */
export function manifestTokens(manifest, source = 'manifest') {
  const b = manifest?.tokens;
  if (!isObj(b)) return null;
  const uses = [...new Set((Array.isArray(b.uses) ? b.uses : []).map((s) => str(s, 80)).filter((s) => TOKEN_ID.test(s)))].sort();
  const defines = (Array.isArray(b.defines) ? b.defines : []).map((d) => normalizeToken(d, { source })).filter(Boolean);
  return { uses, defines };
}

/** What is wrong with a manifest's `tokens` block (empty = valid; a missing block is reported only when `required`). */
export function manifestTokenErrors(manifest, { required = false } = {}) {
  const b = manifest?.tokens;
  if (b === undefined) return required ? [`no "tokens" block (${TOKEN_MANIFEST_FRAME}): list the --fx-* tokens the UI reads under "uses"`] : [];
  if (!isObj(b)) return ['"tokens" must be an object'];
  const errors = [];
  if (b.$axf !== TOKEN_MANIFEST_FRAME) errors.push(`tokens.$axf must be ${TOKEN_MANIFEST_FRAME}`);
  if (b.uses !== undefined && !Array.isArray(b.uses)) errors.push('tokens.uses must be an array of --fx-* ids');
  for (const u of Array.isArray(b.uses) ? b.uses : []) if (!TOKEN_ID.test(String(u))) errors.push(`tokens.uses: "${u}" is not a --fx-* token`);
  if (b.defines !== undefined && !Array.isArray(b.defines)) errors.push('tokens.defines must be an array of registry entries');
  for (const d of Array.isArray(b.defines) ? b.defines : []) {
    if (!isObj(d) || !TOKEN_ID.test(String(d.id))) { errors.push(`tokens.defines: "${d?.id}" is not a --fx-* token`); continue; }
    if (!str(d.description)) errors.push(`tokens.defines ${d.id}: a plain-English description is required`);
  }
  return errors;
}

/**
 * Coverage: `registered` = registry ids; `used` = { id → [files] } from the sources; `prefixes` = engine prefixes that
 * build names at run time (a used name under one is known even if not listed). Answers the two CI failures.
 */
export function registryCoverage(registered, used, prefixes = []) {
  const reg = new Set(registered);
  const under = (id) => prefixes.some((p) => id.startsWith(p));
  const unregistered = Object.entries(used).filter(([id]) => !reg.has(id) && !under(id)).map(([id, files]) => ({ id, files: [...files].slice(0, 5) })).sort((a, b) => a.id.localeCompare(b.id));
  const unused = [...reg].filter((id) => !used[id]).sort();
  return { unregistered, unused };
}

/** A manifest's `uses` against what its files read: tokens read but not listed, listed but not read. */
export function manifestUsesDiff(listed, read) {
  const l = new Set(listed); const r = new Set(read);
  return { missing: [...r].filter((x) => !l.has(x)).sort(), stale: [...l].filter((x) => !r.has(x)).sort() };
}

/* ================================================================== token → control@1 set (how an edit applies) */

/**
 * Which control@1 token set carries a token, and under which path (engines/control-tokens.mjs), or null for a variable
 * only the stylesheet reads. `colourKeys` = the colour theme's token keys; `styleFields` / `layoutFields` /
 * `scaleFields` = { kebab var suffix → field } maps the caller derives from the engines.
 */
export function tokenSet(name, { colourKeys = [], styleFields = {}, layoutFields = {}, scaleFields = {} } = {}) {
  const bare = String(name).replace(/^--fx-/, '');
  if (colourKeys.some((k) => kebab(k) === bare)) return { target: 'tokens.theme', path: camel(bare) };
  if (bare.startsWith('layout-')) return { target: 'tokens.layout', path: layoutFields[bare.slice(7)] ?? camel(bare.slice(7)) };
  if (styleFields[bare]) return { target: 'tokens.style', path: styleFields[bare] };
  const sc = scaleFields[bare];
  if (sc) return { target: `tokens.${sc.type}`, path: sc.path };
  return null;
}

/* ================================================================== token-map@1: every styling case of every element */

/**
 * The properties a map token can style: the area it acts in, the value kind (component-tokens@1 kinds plus `font`,
 * `time` and `keyword`) and the plain words the description uses. Append-only.
 */
export const TOKEN_MAP_PROPS = Object.freeze({
  bg: { area: 'colour', kind: 'colour', plain: 'background' },
  text: { area: 'colour', kind: 'colour', plain: 'text colour' },
  border: { area: 'colour', kind: 'colour', plain: 'border colour' },
  color: { area: 'colour', kind: 'colour', plain: 'colour' },
  fill: { area: 'colour', kind: 'colour', plain: 'fill colour' },
  ring: { area: 'colour', kind: 'colour', plain: 'focus ring colour' },
  'border-w': { area: 'style', kind: 'length', plain: 'border width' },
  radius: { area: 'style', kind: 'length', plain: 'corner radius' },
  shadow: { area: 'style', kind: 'shadow', plain: 'shadow' },
  opacity: { area: 'style', kind: 'opacity', plain: 'transparency' },
  font: { area: 'style', kind: 'font', plain: 'font' },
  'font-size': { area: 'style', kind: 'length', plain: 'text size' },
  weight: { area: 'style', kind: 'number', plain: 'font weight' },
  'line-height': { area: 'style', kind: 'number', plain: 'line height' },
  tracking: { area: 'style', kind: 'length', plain: 'letter spacing' },
  case: { area: 'style', kind: 'keyword', plain: 'letter case' },
  decoration: { area: 'style', kind: 'keyword', plain: 'underline' },
  offset: { area: 'style', kind: 'length', plain: 'offset' },
  px: { area: 'layout', kind: 'length', plain: 'horizontal padding' },
  py: { area: 'layout', kind: 'length', plain: 'vertical padding' },
  pad: { area: 'layout', kind: 'length', plain: 'padding' },
  gap: { area: 'layout', kind: 'length', plain: 'gap' },
  h: { area: 'layout', kind: 'length', plain: 'height' },
  w: { area: 'layout', kind: 'length', plain: 'width' },
  size: { area: 'layout', kind: 'length', plain: 'size' },
  indent: { area: 'layout', kind: 'length', plain: 'indent' },
  motion: { area: 'behaviour', kind: 'time', plain: 'transition time' },
});

/** Which asset fills a map token, by its area: what "every theme fills every token" is checked against. */
export const TOKEN_MAP_FILLS = Object.freeze({ colour: 'color-theme', style: 'style-theme', layout: 'style-theme', behaviour: 'behavior-theme' });

/** The tones a status-bearing element comes in (parts of that name carry the tone's colours). */
export const TOKEN_MAP_TONES = Object.freeze(['accent', 'success', 'warning', 'danger', 'info']);

/** What a state restyles unless a part says otherwise (`hover(bg,text)`): only the properties the part itself has, plus the ones in STATE_ADDS. */
const STATE_PROPS = {
  alt: ['bg', 'text'], empty: ['text', 'color'], visited: ['text'], focus: ['border'], loading: ['bg', 'text'],
  disabled: ['bg', 'text', 'border', 'color', 'fill'],
};
const STATE_DEFAULT = ['bg', 'text', 'border', 'color', 'fill'];
/** Properties a state always brings, whatever the part has. */
const STATE_ADDS = { focus: ['ring'], disabled: ['opacity'], dragging: ['shadow', 'opacity'], loading: ['opacity'] };

/** What every selectable row (grid, list, tree) answers to. */
const ROW_STATES = 'alt hover pressed selected focus disabled dragging drop error';
const TONES = Object.fromEntries(TOKEN_MAP_TONES.map((t) => [t, 'bg text border']));
const tones = (props, list = TOKEN_MAP_TONES) => Object.fromEntries(list.map((t) => [t, props]));

/**
 * THE MAP. element → { prefix, parts, rename? }. A part is "<properties> | <states>"; the part '' is the element itself,
 * a named part is a piece of it (header, row, thumb…) or a variant / tone (primary, danger…). A state is a name from
 * TOKEN_STATES, restyling the part's own colour properties, or `state(prop,prop)` to say which. The token of a case is
 *
 *     --fx-<prefix>[-<part>][-<state>]-<property>
 *
 * the same shape the grid and tab families already use (row + alt + bg, header + bg, active + text). `rename` keeps a
 * name that was registered before the map under another spelling. Adding an element, a part, a state or a property
 * here adds its tokens to the map: nothing else lists them.
 */
export const TOKEN_MAP = Object.freeze({
  // ---- text
  text: { prefix: 'text', parts: { '': 'font font-size weight line-height tracking | disabled(text,opacity)', muted: 'text', strong: 'text weight', ...tones('text') } },
  heading: { prefix: 'heading', parts: { '': 'text font tracking line-height', sub: 'text' } },
  label: { prefix: 'label', parts: { '': 'text font-size weight tracking | disabled error', required: 'text' } },
  eyebrow: { prefix: 'eyebrow', parts: { '': 'text font-size weight tracking case' } },
  link: { prefix: 'link', parts: { '': 'text weight decoration | hover pressed visited focus disabled' } },
  code: { prefix: 'kbd', parts: { '': 'bg text border border-w radius shadow font font-size px py' } },
  markdown: { prefix: 'md', parts: { '': 'text gap', heading: 'text', link: 'text | hover', code: 'bg text border radius', quote: 'bg text border', rule: 'color', table: 'border', 'table-header': 'bg text', 'table-row': 'bg | alt' } },
  icon: { prefix: 'icon', parts: { '': 'color size | active disabled', ...tones('color') } },
  // ---- actions
  button: {
    prefix: 'btn',
    parts: {
      '': 'bg text border border-w radius shadow px py gap h font font-size weight tracking case motion | hover pressed selected focus disabled loading',
      primary: 'bg text border | hover pressed disabled', danger: 'bg text border | hover pressed disabled', ghost: 'bg text border | hover pressed disabled',
      icon: 'color size', spinner: 'color',
    },
  },
  'icon-button': { prefix: 'iconbtn', parts: { '': 'bg text border border-w radius size | hover pressed selected focus disabled loading', icon: 'size' } },
  segmented: { prefix: 'seg', parts: { '': 'bg border border-w radius pad gap | disabled', opt: 'bg text border radius px py font-size weight | hover pressed selected focus disabled' } },
  chip: { prefix: 'chip', parts: { '': 'bg text border border-w radius px py gap h font-size weight | hover pressed selected focus disabled', ...TONES, close: 'color | hover' } },
  // ---- inputs
  field: {
    prefix: 'input',
    parts: {
      '': 'bg text border border-w radius shadow px py h font font-size | hover focus disabled readonly error',
      placeholder: 'text', caret: 'color', icon: 'color', clear: 'color | hover',
    },
  },
  select: { prefix: 'select', parts: { '': 'bg text border | hover focus open disabled error', arrow: 'color', list: 'bg border radius shadow pad', opt: 'bg text px py | hover selected focus disabled', group: 'text font-size' } },
  checkbox: { prefix: 'check', parts: { '': 'bg border border-w radius size | hover checked indeterminate focus disabled error', mark: 'color | disabled', label: 'text | disabled' } },
  switch: { prefix: 'switch', parts: { '': 'bg border border-w radius | on off hover focus disabled', thumb: 'bg border shadow size | on disabled' } },
  slider: { prefix: 'slider', parts: { '': 'gap | disabled(opacity)', track: 'bg h radius', fill: 'bg | disabled', thumb: 'bg border border-w shadow radius size | hover pressed focus disabled', tick: 'color', value: 'text font-size' } },
  'color-field': { prefix: 'colorfield', parts: { '': 'gap | focus disabled(opacity)', swatch: 'border border-w radius size' } },
  'form-field': { prefix: 'form', parts: { '': 'gap | disabled(opacity)', label: 'text font-size weight', hint: 'text font-size', message: 'text font-size | error', required: 'text' } },
  'choice-grid': { prefix: 'choice', parts: { '': 'gap', opt: 'bg text border border-w radius shadow pad | hover pressed selected focus disabled', check: 'color' } },
  // ---- layout
  container: { prefix: 'card', parts: { '': 'bg text border border-w radius shadow pad gap | hover selected focus disabled dragging drop loading empty', header: 'bg text border px py font-size weight', title: 'text', footer: 'bg text border px py' } },
  section: { prefix: 'section', parts: { '': 'bg text border pad gap', header: 'text border font-size weight | hover open', hint: 'text' } },
  divider: { prefix: 'divider', parts: { '': 'color size gap', label: 'text font-size' } },
  card: { prefix: 'dcard', parts: { '': 'bg text border border-w radius shadow pad gap | hover pressed selected focus disabled loading empty', title: 'text font-size weight', meta: 'text font-size', value: 'text font-size weight' } },
  // ---- data
  grid: {
    prefix: 'grid',
    rename: { 'row-hover-bg': 'hover-bg', 'row-hover-text': 'hover-text', 'row-selected-bg': 'selected-bg', 'row-selected-text': 'selected-text', 'row-selected-border': 'selected-border', 'row-focus-ring': 'focus-ring', 'row-disabled-opacity': 'disabled-opacity', 'row-h': 'row-height', 'cell-px': 'cell-pad-x', 'cell-py': 'cell-pad-y' },
    parts: {
      '': 'bg text border border-w radius shadow font-size opacity | empty(bg,text,color) loading(bg,text,opacity) error(bg,text,border)',
      header: 'bg text border border-w weight font-size h px py | hover pressed active focus',
      row: `bg text border h | ${ROW_STATES} open`,
      cell: 'px py border | hover selected(bg,text,border) active(bg,border) focus error(bg,text,border) disabled(text) readonly(bg,text)',
      line: 'color size', 'group-header': 'bg text weight | hover', footer: 'bg text border weight', summary: 'bg text',
      sort: 'color | active', resize: 'color | hover dragging(color)', sticky: 'bg shadow', skeleton: 'bg', check: 'color', pager: 'bg text border',
    },
  },
  list: { prefix: 'list', parts: { '': 'bg text border radius gap | empty loading error(text)', row: `bg text border h px py | ${ROW_STATES}`, divider: 'color', meta: 'text font-size', header: 'bg text font-size weight', icon: 'color' } },
  tree: { prefix: 'tree', parts: { '': 'bg text indent | empty loading', row: `bg text h px | ${ROW_STATES} open`, twisty: 'color | hover', guide: 'color', icon: 'color' } },
  badge: { prefix: 'badge', parts: { '': 'bg text border border-w radius px py font-size weight', ...TONES } },
  gauge: { prefix: 'gauge', parts: { '': 'size', track: 'bg', fill: 'bg', value: 'text font-size weight', label: 'text', ...tones('fill', ['success', 'warning', 'danger']) } },
  meter: { prefix: 'meter', parts: { '': 'h radius', track: 'bg', fill: 'bg', value: 'text', label: 'text', ...tones('fill', ['success', 'warning', 'danger']) } },
  progress: { prefix: 'progress', parts: { '': 'h radius | indeterminate(fill)', track: 'bg', fill: 'bg', value: 'text', ...tones('fill', ['success', 'warning', 'danger']) } },
  avatar: { prefix: 'avatar', parts: { '': 'bg text border border-w radius size font-size', status: 'border', ...tones('fill', ['success', 'warning', 'danger']) } },
  // ---- chrome
  'tab-group': {
    prefix: 'tab',
    parts: {
      '': 'bg text border px py gap font-size weight opacity | hover pressed active focus disabled dragging',
      bar: 'bg border', indicator: 'color size', badge: 'bg text | active', close: 'text | hover(bg,text)', more: 'text | hover(bg,text) open(bg,text)', panel: 'bg border pad',
    },
  },
  toolbar: { prefix: 'toolbar', parts: { '': 'bg text border border-w shadow radius h px py gap', btn: 'bg text border radius | hover pressed selected active focus disabled', sep: 'color', label: 'text font-size' } },
  'context-menu': {
    prefix: 'menu',
    parts: {
      '': 'bg text border border-w radius shadow pad gap',
      item: 'bg text radius h px font-size | hover pressed selected checked open focus disabled',
      danger: 'text | hover(bg,text)', sep: 'color', header: 'text font-size', shortcut: 'text', icon: 'color', check: 'color', arrow: 'color',
    },
  },
  'app-menu': { prefix: 'menubar', parts: { '': 'bg text border h gap', item: 'bg text radius px | hover open focus disabled' } },
  'nav-menu': {
    prefix: 'nav',
    parts: {
      '': 'bg text border w pad gap',
      item: 'bg text border radius h px py font-size weight | hover pressed active open focus disabled',
      icon: 'color size | active', badge: 'bg text', group: 'text font-size', indicator: 'color size', sub: 'bg indent',
    },
  },
  banner: { prefix: 'banner', parts: { '': 'bg text border border-w shadow h px gap', title: 'text weight', ...TONES } },
  status: { prefix: 'status', parts: { '': 'bg text border h px gap font-size', item: 'bg text | hover', ...tones('text', ['success', 'warning', 'danger', 'info']) } },
  'search-bar': {
    prefix: 'search',
    parts: {
      '': 'bg text border border-w radius shadow h px font-size | hover focus open disabled loading empty',
      placeholder: 'text', icon: 'color', clear: 'color | hover', results: 'bg border radius shadow', result: 'bg text | hover selected', match: 'bg text',
    },
  },
  window: { prefix: 'window', parts: { '': 'bg border border-w radius shadow | active(border,shadow) dragging', title: 'bg text h font-size | active', controls: 'color | hover(bg,color)', handle: 'color | hover' } },
  settings: { prefix: 'settings', parts: { '': 'bg text gap', group: 'bg border radius pad', 'group-title': 'text font-size weight', row: 'bg text border py gap | hover focus disabled', hint: 'text', value: 'text' } },
  // ---- overlays
  dialog: { prefix: 'dialog', parts: { '': 'bg text border border-w radius shadow w pad gap | dragging', header: 'bg text border px py', title: 'text font-size weight', footer: 'bg border px py gap', close: 'color | hover(bg,color)' } },
  popup: { prefix: 'popover', parts: { '': 'bg text border border-w radius shadow pad', arrow: 'bg border', title: 'text weight' } },
  tooltip: { prefix: 'tooltip', parts: { '': 'bg text border radius shadow px py font-size w' } },
  toast: { prefix: 'toast', parts: { '': 'bg text border border-w radius shadow px py gap w', title: 'text weight', action: 'text | hover', close: 'color | hover', ...TONES } },
  // ---- feedback
  note: { prefix: 'note', parts: { '': 'bg text border border-w radius px py gap', title: 'text weight', icon: 'color', ...TONES } },
  waiting: { prefix: 'waiting', parts: { '': 'bg text gap' } },
  spinner: { prefix: 'spinner', parts: { '': 'color size motion', track: 'color' } },
  skeleton: { prefix: 'skeleton', parts: { '': 'bg radius motion', shine: 'color' } },
  'empty-state': { prefix: 'blank', parts: { '': 'text pad gap', icon: 'color size', title: 'text font-size weight', action: 'text' } },
  // ---- everywhere
  scrollbar: { prefix: 'scrollbar', rename: { w: 'width' }, parts: { '': 'color w', track: 'bg border', thumb: 'bg border radius | hover pressed', corner: 'bg' } },
  'focus-ring': { prefix: 'focus', parts: { '': 'w offset shadow' } },
  selection: { prefix: 'selection', parts: { '': 'bg text' } },
  // ---- widgets (banner / status / toolbar attachables)
  clock: { prefix: 'clock', parts: { '': 'bg text border radius font font-size' } },
  counter: { prefix: 'counter', parts: { '': 'bg text border radius font-size weight' } },
  logo: { prefix: 'logo', parts: { '': 'color size' } },
  'agent-card': { prefix: 'agent', parts: { '': 'bg text border radius shadow pad | hover selected focus disabled', name: 'text weight', role: 'text' } },
  help: { prefix: 'help', parts: { '': 'bg text border radius shadow pad', title: 'text weight', link: 'text | hover' } },
});

/** Control kinds (control-registry@1) drawn by another element's tokens: the three table controls share the grid's. */
export const TOKEN_MAP_CONTROL_ELEMENTS = Object.freeze({ table: 'grid', 'table-row': 'grid', 'table-cell': 'grid', 'text-field': 'field', field: 'form-field', menu: 'context-menu', menubar: 'app-menu', 'status-bar': 'status', search: 'search-bar' });

/** The map element whose tokens style a control kind. */
export const mapElementOf = (controlKind) => { const e = TOKEN_MAP_CONTROL_ELEMENTS[controlKind] ?? controlKind; return TOKEN_MAP[e] ? e : null; };

/** The cases a data element (grid, list, tree) must cover, and what any element that reacts to the pointer must also have. */
export const TOKEN_MAP_REQUIRED = Object.freeze({ data: ['alt', 'hover', 'selected', 'focus', 'disabled', 'empty', 'loading'], interactive: ['focus', 'disabled'] });
const DATA_ELEMENTS = ['grid', 'list', 'tree'];

const words = (s) => String(s ?? '').trim().split(/\s+/).filter(Boolean);

/** One part's spec, parsed: { props, states: { state → props } }. */
export function parseMapPart(spec) {
  const [base, statePart = ''] = String(spec ?? '').split('|');
  const props = words(base);
  const states = {};
  for (const m of statePart.matchAll(/([a-z]+)(?:\(([^)]*)\))?/g)) {
    const own = m[2] !== undefined ? m[2].split(',').map((x) => x.trim()).filter(Boolean) : null;
    let list = own ?? (STATE_PROPS[m[1]] ?? STATE_DEFAULT).filter((p) => props.includes(p));
    if (!own && !list.length) list = props.filter((p) => TOKEN_MAP_PROPS[p]?.area === 'colour');
    states[m[1]] = [...new Set([...list, ...(own ? [] : STATE_ADDS[m[1]] ?? [])])];
  }
  return { props, states };
}

/** The token of one case: `--fx-<prefix>[-<part>][-<state>]-<prop>` (the element's `rename` keeps an older spelling). */
export function mapTokenId(element, part, state, prop) {
  const spec = TOKEN_MAP[element];
  if (!spec) return '';
  const suffix = [part, state === 'any' ? '' : state, prop].filter(Boolean).join('-');
  return `--fx-${spec.prefix}-${spec.rename?.[suffix] ?? suffix}`;
}

/**
 * Where a theme generator starts a token from: `token` = a core token (bare name) and `mix` = the transparency token
 * it is mixed with when it is a wash. A hint for drafting a theme's own value, never a fallback: a theme fills the token.
 */
export function mapTokenSeed(part, state, prop) {
  const kind = TOKEN_MAP_PROPS[prop];
  if (!kind) return null;
  const tone = TOKEN_MAP_TONES.includes(part) ? part : part === 'primary' ? 'accent' : '';
  if (kind.area === 'colour') {
    if (prop === 'ring') return { token: 'focus' };
    if (state === 'error') return prop === 'bg' ? { token: 'danger', mix: 'opacity-tint' } : { token: 'danger' };
    if (state === 'disabled') return prop === 'bg' ? { token: 'surface2' } : prop === 'border' ? { token: 'border' } : { token: 'muted' };
    if (state === 'focus' && prop === 'border') return { token: 'focus' };
    if (tone) {
      if (part === 'primary') return prop === 'text' ? { token: 'accent-text' } : { token: 'accent' };
      return prop === 'bg' ? { token: tone, mix: 'opacity-tint' } : { token: tone };
    }
    if (prop === 'bg') {
      if (['selected', 'active', 'checked', 'on', 'drop', 'open'].includes(state)) return { token: 'accent-soft' };
      if (state === 'pressed') return { token: 'surface3' };
      if (['hover', 'alt', 'readonly', 'loading', 'dragging'].includes(state) || ['header', 'footer', 'track', 'skeleton'].includes(part)) return { token: 'surface2' };
      if (part === 'fill' || part === 'match') return { token: 'accent' };
      return { token: 'surface' };
    }
    if (prop === 'border') return ['selected', 'active', 'checked', 'on', 'drop'].includes(state) ? { token: 'accent' } : { token: 'border' };
    if (prop === 'fill') return { token: 'accent' };
    if (prop === 'text' || prop === 'color') {
      if (state === 'visited' || part === 'link' || part === 'action' || part === 'indicator') return { token: 'accent' };
      if (state === 'empty' || state === 'loading' || ['muted', 'placeholder', 'hint', 'meta', 'shortcut', 'group', 'label', 'sep', 'line', 'divider', 'guide', 'rule', 'tick'].includes(part)) return prop === 'color' && ['sep', 'line', 'divider', 'guide', 'rule'].includes(part) ? { token: 'border' } : { token: 'muted' };
      if (part === 'danger' || part === 'required') return { token: 'danger' };
      return { token: 'text' };
    }
  }
  const STYLE = { 'border-w': 'border-w', radius: 'radius-md', shadow: 'shadow-sm', font: 'font', 'font-size': 'font-size', tracking: 'tracking', motion: 'motion', px: 'space', py: 'space', pad: 'space', gap: 'space', indent: 'space' };
  if (prop === 'opacity') return state === 'disabled' ? { token: 'opacity-disabled' } : state === 'loading' ? { token: 'opacity-muted' } : null;
  return STYLE[prop] ? { token: STYLE[prop] } : null;
}

const PART_WORDS = { opt: 'option', sep: 'separator', btn: 'button', sub: 'submenu', 'group-header': 'group header', 'group-title': 'group title', 'table-header': 'table header', 'table-row': 'table row', twisty: 'expander', blank: '' };

let MAP_CACHE = null;

/** Every case the table generates, sorted by id: the map before the registry is merged in. */
function generatedMap() {
  if (MAP_CACHE) return MAP_CACHE;
  const out = new Map();
  for (const [element, spec] of Object.entries(TOKEN_MAP)) {
    const label = ELEMENT_LABELS[element] ?? element;
    for (const [part, raw] of Object.entries(spec.parts)) {
      const { props, states } = parseMapPart(raw);
      const cases = [...props.map((prop) => ['any', prop]), ...Object.entries(states).flatMap(([state, list]) => list.map((prop) => [state, prop]))];
      for (const [state, prop] of cases) {
        const id = mapTokenId(element, part, state, prop);
        const kind = TOKEN_MAP_PROPS[prop] ?? { area: 'style', kind: 'keyword', plain: prop };
        const when = state === 'any' ? '' : ` ${STATE_PHRASES[state] ?? `when ${state}`}`;
        const seed = mapTokenSeed(part, state, prop);
        out.set(id, Object.freeze({
          id, element, part, prop, state, area: kind.area, kind: kind.kind, scheme: 'both',
          level: (part === '' && state === 'any') || ['hover', 'selected', 'active', 'alt'].includes(state) ? 'pro' : 'advanced',
          description: `${label}: ${[PART_WORDS[part] ?? part.replace(/-/g, ' '), kind.plain].filter(Boolean).join(' ')}${when}.`,
          fills: TOKEN_MAP_FILLS[kind.area], ...(seed ? { seed: Object.freeze(seed) } : {}), source: TOKEN_MAP_FRAME,
        }));
      }
    }
  }
  MAP_CACHE = Object.freeze([...out.values()].sort((a, b) => a.id.localeCompare(b.id)));
  return MAP_CACHE;
}

/**
 * THE COMPLETE MAP: every generated case plus every token the registry document lists (`registered` = its `tokens`),
 * one entry per id, sorted. A registered token keeps its own classification, description, default and source and
 * gains the map's part / property / kind when the table generates it too; `registered` / `generated` say where an
 * entry comes from. With no registry the map is the generated cases alone.
 */
export function tokenMap({ registered = [] } = {}) {
  const gen = generatedMap();
  if (!registered.length) return gen.map((e) => ({ ...e, generated: true, registered: false }));
  const byId = new Map(gen.map((e) => [e.id, { ...e, generated: true, registered: false }]));
  for (const raw of registered) {
    const t = normalizeToken(raw);
    if (!t) continue;
    const g = byId.get(t.id);
    const kind = t.area === 'colour' ? 'colour' : t.area === 'behaviour' ? 'time' : 'length';
    byId.set(t.id, g ? { ...g, ...t, registered: true } : { ...t, part: '', prop: '', kind, fills: TOKEN_MAP_FILLS[t.area], generated: false, registered: true });
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** The ids of the map (generated cases, plus the registry's when given). */
export const tokenMapIds = (opts) => tokenMap(opts).map((e) => e.id);

/** Is this token in the map? `entries` = a tokenMap() result (default: the generated cases). */
export function inTokenMap(id, entries) {
  return (entries ?? generatedMap()).some((e) => e.id === id);
}

/** One element's cases, grouped the way an editor lists them: part → state → entries. */
export function tokenMapOf(element, entries) {
  const out = {};
  for (const e of entries ?? generatedMap()) if (e.element === element) ((out[e.part ?? ''] ??= {})[e.state] ??= []).push(e);
  return out;
}

/** Counts by element, area, state and filling asset. */
export function tokenMapSummary(entries) {
  const list = entries ?? generatedMap();
  const count = (k) => list.reduce((m, t) => ((m[t[k]] = (m[t[k]] ?? 0) + 1), m), {});
  return { total: list.length, elements: count('element'), areas: count('area'), states: count('state'), fills: count('fills') };
}

/** A theme's values keyed any way they are written (`--fx-grid-row-alt-bg`, `grid-row-alt-bg`, `gridRowAltBg`) → by token id. */
export function themeTokenIds(values) {
  const out = {};
  for (const [k, v] of Object.entries(isObj(values) ? values : {})) {
    const id = k.startsWith('--fx-') ? k : `--fx-${kebab(k)}`;
    if (TOKEN_ID.test(id)) out[id] = v;
  }
  return out;
}

/**
 * What a theme leaves open. `values` = the tokens it fills (any key spelling); `fills` narrows the map to the tokens
 * that kind of asset must fill (`color-theme`, `style-theme`, `behavior-theme`); `entries` = a tokenMap() result
 * (default: the generated cases). `missing` = map tokens with no value (an empty string is no value: no gaps, no
 * fallbacks, so a `var(…, fallback)` value is reported under `fallbacks`); `unknown` = tokens the theme sets that the
 * map does not have. Run it once for the light and once for the dark theme of a skin.
 */
export function tokenMapGaps(values, { fills = '', entries } = {}) {
  const have = themeTokenIds(values);
  const list = (entries ?? generatedMap()).filter((e) => !fills || e.fills === fills);
  const ids = new Set((entries ?? generatedMap()).map((e) => e.id));
  const filled = (v) => SCALAR(v) && String(v).trim() !== '';
  const missing = list.filter((e) => !filled(have[e.id])).map((e) => e.id);
  const fallbacks = list.filter((e) => filled(have[e.id]) && /var\(\s*--[a-z0-9-]+\s*,/.test(String(have[e.id]))).map((e) => e.id);
  const unknown = Object.keys(have).filter((id) => !ids.has(id)).sort();
  return { ok: !missing.length && !fallbacks.length && !unknown.length, total: list.length, filled: list.length - missing.length, missing, fallbacks, unknown };
}

/** The registry against the map: `unmapped` = registered tokens the map does not have, `unregistered` = map tokens the registry does not list yet. */
export function tokenMapCoverage(registeredIds, entries) {
  const reg = new Set(registeredIds);
  const map = new Set((entries ?? generatedMap()).map((e) => e.id));
  return { unmapped: [...reg].filter((id) => !map.has(id)).sort(), unregistered: [...map].filter((id) => !reg.has(id)).sort() };
}

/** Tokens a UI reads that are not in the map (`used` = { id → [files] }, `prefixes` = run-time name prefixes, as registryCoverage). */
export function tokenMapStrays(used, entries, prefixes = []) {
  const map = new Set((entries ?? generatedMap()).map((e) => e.id));
  return Object.entries(used).filter(([id]) => !map.has(id) && !prefixes.some((p) => id.startsWith(p))).map(([id, files]) => ({ id, files: [...files].slice(0, 5) })).sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * What is wrong with the map itself (empty = sound): a bad id, an unknown property or state, two cases on one token,
 * two elements on one prefix, a name the classifier reads as another element or state, a control kind
 * (control-registry@1) with no element in the map, a data element without its required cases, an element that
 * itself answers to the pointer with no focus or disabled case.
 */
export function tokenMapErrors({ controls = CONTROL_ELEMENTS.map((c) => c.kind) } = {}) {
  const errors = [];
  const seen = new Map(); const prefixes = new Map();
  for (const [element, spec] of Object.entries(TOKEN_MAP)) {
    if (prefixes.has(spec.prefix)) errors.push(`${element}: prefix "${spec.prefix}" is ${prefixes.get(spec.prefix)}'s`);
    prefixes.set(spec.prefix, element);
    if (TOKEN_ELEMENTS[spec.prefix] !== element) errors.push(`${element}: TOKEN_ELEMENTS does not read the prefix "${spec.prefix}" as ${element}`);
    if (!ELEMENT_LABELS[element]) errors.push(`${element}: no plain label in ELEMENT_LABELS`);
    const all = new Set(); const root = Object.keys(parseMapPart(spec.parts[''] ?? '').states);
    for (const [part, raw] of Object.entries(spec.parts)) {
      const { props, states } = parseMapPart(raw);
      if (!/^([a-z0-9]+(-[a-z0-9]+)*)?$/.test(part)) errors.push(`${element}: part "${part}" is not lower-case kebab`);
      if (part in STATE_WORDS) errors.push(`${element}: part "${part}" reads as a state`);
      if (!props.length && !Object.keys(states).length) errors.push(`${element}${part ? `.${part}` : ''}: no properties`);
      for (const p of [...props, ...Object.values(states).flat()]) if (!TOKEN_MAP_PROPS[p]) errors.push(`${element}${part ? `.${part}` : ''}: unknown property "${p}"`);
      for (const [state, list] of Object.entries(states)) {
        all.add(state);
        if (!TOKEN_STATES.includes(state)) errors.push(`${element}${part ? `.${part}` : ''}: unknown state "${state}"`);
        if (!list.length) errors.push(`${element}${part ? `.${part}` : ''}: state "${state}" restyles nothing`);
      }
      for (const [state, prop] of [...props.map((p) => ['any', p]), ...Object.entries(states).flatMap(([s, l]) => l.map((p) => [s, p]))]) {
        const id = mapTokenId(element, part, state, prop);
        const key = `${element}${part ? `.${part}` : ''}${state === 'any' ? '' : `:${state}`} ${prop}`;
        if (!TOKEN_ID.test(id)) errors.push(`${key}: "${id}" is not a --fx-* token`);
        else if (seen.has(id)) errors.push(`${key}: ${id} is also ${seen.get(id)}`);
        seen.set(id, key);
      }
    }
    if (DATA_ELEMENTS.includes(element)) for (const s of TOKEN_MAP_REQUIRED.data) if (!all.has(s)) errors.push(`${element}: a data element needs the "${s}" case`);
    if (root.includes('hover') || root.includes('pressed')) for (const s of TOKEN_MAP_REQUIRED.interactive) if (!root.includes(s)) errors.push(`${element}: reacts to the pointer but has no "${s}" case`);
  }
  for (const kind of controls) if (!mapElementOf(kind)) errors.push(`control "${kind}" (control-registry@1) has no element in the token map`);
  return errors;
}

/* ================================================================== skin-snapshot@1 */

/** The root of every chain: the default skin, no edits. */
export function rootSnapshot(ui, by = 'skin-editor', at = new Date().toISOString()) {
  return { $axf: SKIN_SNAPSHOT_FRAME, id: DEFAULT_SKIN_ID, parent: null, at, by, label: DEFAULT_SKIN_LABEL, kind: 'default', ui: normalizeUi(ui), edits: [], state: {} };
}

export function normalizeUi(ui) {
  const kind = ['view', 'dialog', 'plugin', 'element', 'screen'].includes(ui?.kind) ? ui.kind : 'view';
  return { kind, id: str(ui?.id, 80) || 'home', label: str(ui?.label, 120) };
}

const snapshotId = (at, n) => `s${Date.parse(at).toString(36)}${n.toString(36)}`;

/** One snapshot, shaped; null when unusable. */
export function normalizeSnapshot(raw) {
  if (!isObj(raw) || !str(raw.id, 80)) return null;
  const state = {};
  for (const [k, v] of Object.entries(isObj(raw.state) ? raw.state : {})) if (TOKEN_ID.test(k) && SCALAR(v)) state[k] = v;
  const edits = (Array.isArray(raw.edits) ? raw.edits : []).filter((e) => isObj(e) && TOKEN_ID.test(e.token ?? '')).map((e) => ({ token: e.token, from: SCALAR(e.from) ? e.from : null, to: SCALAR(e.to) ? e.to : null })).slice(0, 500);
  return {
    $axf: SKIN_SNAPSHOT_FRAME, id: str(raw.id, 80), parent: raw.parent === null || raw.parent === undefined ? null : str(raw.parent, 80),
    at: str(raw.at, 40) || new Date(0).toISOString(), by: str(raw.by, 80) || 'skin-editor', label: str(raw.label, 160),
    kind: SNAPSHOT_KINDS.includes(raw.kind) ? raw.kind : 'edit', ui: normalizeUi(raw.ui), edits, state,
  };
}

/** The state after `edits` on `state` (to = null drops the token back to the default skin). */
export function applyEdits(state, edits) {
  const out = { ...state };
  for (const e of edits) { if (e.to === null || e.to === undefined || e.to === '') delete out[e.token]; else out[e.token] = e.to; }
  return out;
}

/** The edits that turn state `a` into state `b`. */
export function diffStates(a, b) {
  const out = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)]).values()) if (a[k] !== b[k]) out.push({ token: k, from: a[k] ?? null, to: b[k] ?? null });
  return out.sort((x, y) => x.token.localeCompare(y.token));
}

/** The label of an edit snapshot: the token(s) changed. */
export const editLabel = (edits) => (edits.length === 1 ? `${edits[0].token} → ${edits[0].to === null ? 'default' : edits[0].to}` : `${edits.length} tokens changed`);

/**
 * A new snapshot after one edit (or a batch) on `head`. `chain` = every snapshot so far (for the id and the cap).
 * Edits that change nothing are dropped; no change = null.
 */
export function editSnapshot(chain, head, rawEdits, { by = 'skin-editor', at = new Date().toISOString(), label = '' } = {}) {
  const edits = (Array.isArray(rawEdits) ? rawEdits : [rawEdits]).filter((e) => isObj(e) && TOKEN_ID.test(e.token ?? '')).map((e) => ({ token: e.token, from: head.state[e.token] ?? null, to: SCALAR(e.to) && e.to !== '' ? e.to : null })).filter((e) => e.from !== e.to);
  if (!edits.length) return null;
  if (chain.length >= SNAPSHOT_MAX) throw new Error(`snapshot chain is full (${SNAPSHOT_MAX}): export a skin and start again`);
  return { $axf: SKIN_SNAPSHOT_FRAME, id: snapshotId(at, chain.length), parent: head.id, at, by, label: str(label, 160) || editLabel(edits), kind: 'edit', ui: head.ui, edits, state: applyEdits(head.state, edits) };
}

/** The snapshots from the root down to `id` (the visible chain), oldest first; [] when the id is unknown. */
export function chainTo(chain, id) {
  const byId = new Map(chain.map((s) => [s.id, s]));
  const out = []; let cur = byId.get(id); const seen = new Set();
  while (cur && !seen.has(cur.id)) { out.unshift(cur); seen.add(cur.id); cur = cur.parent ? byId.get(cur.parent) : null; }
  return out;
}

/** Every snapshot as a tree row (depth, whether it is on the head's chain), oldest first: what the history panel draws. */
export function snapshotRows(chain, headId) {
  const onPath = new Set(chainTo(chain, headId).map((s) => s.id));
  const byId = new Map(chain.map((s) => [s.id, s]));
  const depth = (s, seen = new Set()) => { let d = 0; let cur = s; while (cur?.parent && byId.has(cur.parent) && !seen.has(cur.id)) { seen.add(cur.id); cur = byId.get(cur.parent); d++; } return d; };
  return [...chain].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)).map((s) => ({ id: s.id, parent: s.parent, at: s.at, by: s.by, label: s.label, kind: s.kind, edits: s.edits.length, tokens: Object.keys(s.state).length, depth: depth(s), onPath: onPath.has(s.id), head: s.id === headId }));
}

/**
 * Revert: a new snapshot (kind `revert`) whose state is `targetId`'s, as a child of `head`, so the history keeps
 * everything (like a disk snapshot you roll back to). Null when the target is the head's state already.
 */
export function revertSnapshot(chain, head, targetId, { by = 'skin-editor', at = new Date().toISOString() } = {}) {
  const target = chain.find((s) => s.id === targetId);
  if (!target) throw new Error(`no snapshot "${targetId}"`);
  const edits = diffStates(head.state, target.state);
  if (!edits.length) return null;
  return { $axf: SKIN_SNAPSHOT_FRAME, id: snapshotId(at, chain.length), parent: head.id, at, by, label: `Reverted to ${target.label || target.id}`, kind: 'revert', ui: head.ui, edits, state: { ...target.state } };
}

/** The last snapshot on the head's chain at or before `iso` ("the skin as it was 10 minutes ago"); the root when none. */
export function snapshotBefore(chain, headId, iso) {
  const path = chainTo(chain, headId);
  const t = Date.parse(iso);
  let pick = path[0] ?? null;
  for (const s of path) if (Date.parse(s.at) <= t) pick = s;
  return pick;
}

/** What is wrong with a stored chain (empty = valid): one root, no dangling parent, no duplicate id, bounded. */
export function chainErrors(chain) {
  const errors = [];
  if (!Array.isArray(chain)) return ['the chain must be an array'];
  const ids = new Set();
  const roots = chain.filter((s) => s.parent === null);
  if (chain.length && roots.length !== 1) errors.push(`a chain has exactly one root (found ${roots.length})`);
  if (roots[0] && roots[0].kind !== 'default') errors.push('the root snapshot is the default skin');
  for (const s of chain) {
    if (ids.has(s.id)) errors.push(`duplicate snapshot id ${s.id}`);
    ids.add(s.id);
  }
  for (const s of chain) if (s.parent !== null && !ids.has(s.parent)) errors.push(`snapshot ${s.id} has an unknown parent ${s.parent}`);
  if (chain.length > SNAPSHOT_MAX) errors.push(`more than ${SNAPSHOT_MAX} snapshots`);
  return errors;
}

/* ================================================================== export: a snapshot's state → a skin asset */

/**
 * A skin asset (asset@1 `skin`) that carries `state`. `base` = the skin data to start from (the app's skin in force or
 * a starter): its themes and asset slots are kept; the mapped tokens become control@1 overrides under
 * `extras.settings['axf.tokens.<set>']['*']`, the rest ride `extras.settings[SKIN_VARS_KEY]` so nothing is lost.
 */
export function exportSkin(state, { id, name, base, description = '', author = 'Skin editor', tags = [], sets = {} } = {}) {
  const sid = str(id, 60).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!SKIN_ID.test(sid)) throw new Error('a skin id is 1–60 lowercase letters, digits and dashes');
  if (!isObj(base) || !str(base.layoutTheme) || !str(base.colorTheme) || !str(base.styleTheme) || !isObj(base.assets)) throw new Error('a base skin with layoutTheme, colorTheme, styleTheme and assets is required');
  const settings = { ...(isObj(base.extras?.settings) ? base.extras.settings : {}) };
  const mapped = []; const unmapped = {};
  for (const [token, value] of Object.entries(state)) {
    const set = sets[token];
    if (set?.target && set?.path) {
      const key = `axf.tokens.${set.target.replace(/^tokens\./, '')}`;
      settings[key] = { ...(isObj(settings[key]) ? settings[key] : {}), '*': { ...(isObj(settings[key]?.['*']) ? settings[key]['*'] : {}), [set.path]: value } };
      mapped.push(token);
    } else unmapped[token] = value;
  }
  if (Object.keys(unmapped).length) settings[SKIN_VARS_KEY] = { ...(isObj(settings[SKIN_VARS_KEY]) ? settings[SKIN_VARS_KEY] : {}), ...unmapped };
  const data = {
    layoutTheme: base.layoutTheme, colorTheme: base.colorTheme, styleTheme: base.styleTheme,
    ...(str(base.behaviorTheme) ? { behaviorTheme: base.behaviorTheme } : {}),
    assets: { ...base.assets },
    preview: { caption: str(description, 160) || `${str(name, 120) || sid}: exported from the Skin editor.` },
    extras: { ...(isObj(base.extras) ? base.extras : {}), settings },
    ...(str(base.iconPack) ? { iconPack: base.iconPack } : {}),
    ...(isObj(base.parts) ? { parts: base.parts } : {}),
  };
  const asset = { $axf: 'asset@1', type: 'skin', id: sid, name: str(name, 120) || sid, version: '1.0.0', description: str(description, 500) || `Exported from the Skin editor with ${Object.keys(state).length} token edit(s).`, author: str(author, 80) || 'Skin editor', tags: [...new Set(['skin', 'exported', ...tags.map((t) => str(t, 40)).filter(Boolean)])], data };
  return { asset, mapped: mapped.sort(), unmapped: Object.keys(unmapped).sort() };
}

/** The state a skin asset carries (the inverse of exportSkin): the overrides under axf.tokens.* plus the raw vars. */
export function skinState(skinData, sets = {}) {
  const settings = isObj(skinData?.extras?.settings) ? skinData.extras.settings : {};
  const state = {};
  const byTarget = {};
  for (const [token, set] of Object.entries(sets)) if (set?.target && set?.path) byTarget[`axf.tokens.${set.target.replace(/^tokens\./, '')}|${set.path}`] = token;
  for (const [key, val] of Object.entries(settings)) {
    if (!key.startsWith('axf.tokens.') || !isObj(val?.['*'])) continue;
    for (const [path, v] of Object.entries(val['*'])) { const token = byTarget[`${key}|${path}`]; if (token && SCALAR(v)) state[token] = v; }
  }
  for (const [k, v] of Object.entries(isObj(settings[SKIN_VARS_KEY]) ? settings[SKIN_VARS_KEY] : {})) if (TOKEN_ID.test(k) && SCALAR(v)) state[k] = v;
  return state;
}

/* ================================================================== voice (AmberX) */

export const SKIN_VOICE_FRAME = 'skin-editor-voice@1';
const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, half: 0.5 };
const UNIT_MIN = { second: 1 / 60, seconds: 1 / 60, minute: 1, minutes: 1, min: 1, mins: 1, hour: 60, hours: 60, day: 1440, days: 1440 };

/** Lower case, no punctuation or politeness, single spaces (the same shape AmberX hands over). */
export function cleanSkinPhrase(text) {
  return String(text ?? '').toLowerCase().replace(/[“”"'’,!?;:]+/g, ' ').replace(/^\s*(hey |ok |okay )?(amber|amberx)\b[\s,]*/, ' ').replace(/\b(please|can you|could you|would you|for me|now)\b/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * A phrase → a Skin editor intent, or null when it is not one:
 *   "revert the skin to 10 minutes ago" → { verb: 'revert', minutes: 10 }
 *   "revert the skin to the default" → { verb: 'revert', snapshot: 'default' }
 *   "revert the skin to snapshot s12" → { verb: 'revert', snapshot: 's12' }
 *   "export this as a new skin called Midnight" / "save this skin as Midnight" → { verb: 'export', name: 'Midnight' }
 *   "undo the last skin edit" → { verb: 'undo' }
 *   "open the skin editor" / "open plan studio in the skin editor" → { verb: 'open', ui? }
 *   "set the accent to #ff8800 in the skin" / "skin: set --fx-accent to red" → { verb: 'set', token, value }
 *   "show the token registry" / "search the token registry for hover" → { verb: 'registry', q? }
 */
export function skinVoiceIntent(text) {
  const p = cleanSkinPhrase(text);
  if (!p) return null;
  let m;
  const REVERT = '(?:revert|roll back|rollback|roll|go back|take|put|reset)(?: the)?(?: skin| look| theme)?(?: back)?';
  if ((m = p.match(new RegExp(`^${REVERT} to (?:about |around |roughly )?(\\d+(?:\\.\\d+)?|[a-z]+)(?: and a half)? (seconds?|minutes?|mins?|hours?|days?) ago$`)))) {
    const n = /^\d/.test(m[1]) ? Number(m[1]) : NUM[m[1]];
    if (n !== undefined && UNIT_MIN[m[2]]) return { verb: 'revert', minutes: Math.round(n * UNIT_MIN[m[2]] * 1000) / 1000 };
  }
  if ((m = p.match(new RegExp(`^${REVERT} to (?:the )?(default|start|beginning|original)(?: skin)?$`)))) return { verb: 'revert', snapshot: DEFAULT_SKIN_ID };
  if ((m = p.match(new RegExp(`^${REVERT} to (?:the )?(?:snapshot |point |edit )?([a-z0-9]+)$`)))) return { verb: 'revert', snapshot: m[1] };
  if ((m = p.match(/^(?:export|save)(?: this| the current| the| current)?(?: skin| look)?(?: as(?: a)?(?: new)?(?: skin)?)?(?: called| named| as)? ([a-z0-9][a-z0-9 -]{0,59})$/)) && !/^(skin|look)$/.test(m[1].trim())) {
    return { verb: 'export', name: m[1].trim().split(/\s+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') };
  }
  if (/^undo(?: the)?(?: last)?(?: skin)?(?: edit| change)?$/.test(p) || /^undo the last skin (edit|change)$/.test(p)) return { verb: 'undo' };
  if ((m = p.match(/^(?:open|show|load|put) (?:the )?(.+?) in the skin editor$/))) return { verb: 'open', ui: m[1].replace(/^(the|a|an) /, '').trim() };
  if (/^(?:open|show|go to|launch)(?: the)? skin editor$/.test(p)) return { verb: 'open' };
  if ((m = p.match(/^(?:in the skin editor )?(?:skin(?: editor)?[ :]+)?set (?:the )?(--fx-[a-z0-9-]+|[a-z][a-z0-9 -]*?) to (.+?)(?: in the skin(?: editor)?)?$/))) {
    const token = m[1].startsWith('--fx-') ? m[1] : `--fx-${m[1].trim().replace(/\s+/g, '-')}`;
    if (TOKEN_ID.test(token) && (p.includes('skin') || m[1].startsWith('--fx-'))) return { verb: 'set', token, value: m[2].trim() };
  }
  if ((m = p.match(/^(?:search|find|look up)(?: in)?(?: the)? token registry for (.+)$/))) return { verb: 'registry', q: m[1].trim() };
  if ((m = p.match(/^(?:find|search for|look up) (.+?) in the token registry$/))) return { verb: 'registry', q: m[1].trim() };
  if (/^(?:open|show|list|go to)(?: me)?(?: the)? token registry$/.test(p) || /^(?:list|show) (?:every|all)(?: the)? tokens$/.test(p)) return { verb: 'registry' };
  return null;
}
