/**
 * control-registry@1 (Build Studio rule "Every UI element is an asset, down to a text span", Dec 22 2026).
 *
 * The ONE list of UI element kinds and the framework control that draws each: buttons, fields, labels, text spans,
 * headings, links, dividers, badges, icons, tables / rows / cells, menus, dialogs, toolbars and the rest. Every entry
 * names
 *
 *   web       the React control (`component`, exported from framework/react) and the engine-styled class it renders
 *             (`className`, defined in framework/ui/axf.css, reading only --fx-* tokens);
 *   kotlin    the Compose twin in axf-ui (`Axf…`), or null while it is a deferred gap (framework/spec/PORTING.md;
 *             Android work is on hold);
 *   style     where its look comes from, so swapping the skin restyles it with no code edits:
 *               `customize:<target>`  a style target in framework/schemas/customize.json (per-type editable tokens)
 *               `tokens:<family>`     a component-tokens@1 family (grid, tabs)
 *               `theme`               the class reads the theme / style / scale tokens only (check-theme holds it there)
 *   replaces  the raw HTML tags (and ARIA roles) an app or plugin would otherwise write by hand; RAW_ELEMENT_CONTROLS
 *             is the reverse map: tag → the control to use instead.
 *
 * Pure: no IO, no DOM. Read by framework/spec/check-control-registry.mjs (CI: every component exported, every class
 * defined, every style target real, every Kotlin twin present, every raw tag covered), and open for the checks and
 * the plugin designer that follow. Adding a control = one entry here + the component + its class.
 */

export const CONTROL_REGISTRY_CONTRACT = 'control-registry@1';

/** How an element's look reaches it from the skin. */
export const CONTROL_STYLE_SOURCES = ['customize', 'tokens', 'theme'];

/** Element groups, in the order a picker lists them. */
export const CONTROL_GROUPS = ['text', 'action', 'input', 'layout', 'data', 'chrome', 'overlay', 'feedback'];

const c = (kind, group, label, web, kotlin, style, replaces = []) =>
  Object.freeze({ kind, group, label, web: Object.freeze(web), kotlin, style, replaces: Object.freeze(replaces) });

export const CONTROL_ELEMENTS = Object.freeze([
  // text: down to a text span
  c('text', 'text', 'Text span', { component: 'Text', className: 'fx-text' }, 'AxfText', 'theme', ['span', 'p', 'strong', 'em', 'small', 'b', 'i']),
  c('heading', 'text', 'Heading', { component: 'Heading', className: 'fx-heading' }, 'AxfHeading', 'theme', ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']),
  c('label', 'text', 'Label', { component: 'Label', className: 'fx-label' }, null, 'theme', ['label']),
  c('eyebrow', 'text', 'Eyebrow', { component: 'Eyebrow', className: 'fx-eyebrow' }, 'AxfEyebrow', 'theme'),
  c('link', 'text', 'Link', { component: 'Link', className: 'fx-link' }, null, 'theme', ['a']),
  c('code', 'text', 'Keyboard key', { component: 'Kbd', className: 'fx-kbd' }, 'AxfKbd', 'theme', ['kbd']),
  c('markdown', 'text', 'Rich text', { component: 'Markdown', className: 'fx-md' }, 'AxfMarkdown', 'theme'),
  c('icon', 'text', 'Icon', { component: 'Icon', className: 'fx-icon' }, 'AxfIcon', 'theme', ['svg']),
  // actions
  c('button', 'action', 'Button', { component: 'Button', className: 'fx-btn' }, 'AxfButton', 'customize:button', ['button', 'role=button']),
  c('icon-button', 'action', 'Icon button', { component: 'IconButton', className: 'fx-iconbtn' }, 'AxfIconButton', 'customize:button'),
  c('segmented', 'action', 'Segmented choice', { component: 'Segmented', className: 'fx-seg' }, 'AxfSegmented', 'theme', ['role=radiogroup']),
  c('chip', 'action', 'Chip', { component: 'Chip', className: 'fx-chip' }, 'AxfChip', 'theme'),
  // inputs
  c('text-field', 'input', 'Text field', { component: 'TextField', className: 'fx-input' }, 'AxfTextField', 'theme', ['input', 'textarea', 'role=textbox']),
  c('select', 'input', 'Select', { component: 'SelectField', className: 'fx-input' }, 'AxfSelectField', 'theme', ['select', 'role=listbox']),
  c('checkbox', 'input', 'Checkbox', { component: 'Checkbox', className: 'fx-check' }, 'AxfCheckbox', 'theme', ['input[type=checkbox]', 'role=checkbox']),
  c('switch', 'input', 'Switch', { component: 'Switch', className: 'fx-switch' }, 'AxfSwitch', 'theme', ['role=switch']),
  c('slider', 'input', 'Slider', { component: 'Slider', className: 'fx-slider' }, 'AxfSlider', 'customize:slider', ['input[type=range]', 'role=slider']),
  c('color-field', 'input', 'Colour field', { component: 'ColorField', className: 'fx-colorfield__row' }, null, 'theme', ['input[type=color]']),
  c('field', 'input', 'Field (label + hint + error)', { component: 'Field', className: 'fx-field' }, 'AxfField', 'theme', ['fieldset']),
  c('choice-grid', 'input', 'Choice grid', { component: 'ChoiceGrid', className: 'fx-choices' }, 'AxfChoiceGrid', 'theme'),
  // layout
  c('container', 'layout', 'Container', { component: 'Container', className: 'fx-card' }, 'AxfContainer', 'customize:container', ['div', 'section', 'article', 'aside']),
  c('section', 'layout', 'Section', { component: 'Section', className: 'fx-section' }, 'AxfSection', 'theme'),
  c('divider', 'layout', 'Divider', { component: 'Divider', className: 'fx-divider' }, 'AxfDivider', 'customize:divider', ['hr', 'role=separator']),
  c('card', 'layout', 'Data card', { component: 'DataCard', className: 'fx-dcard' }, 'AxfCard', 'theme'),
  // data
  c('table', 'data', 'Table', { component: 'Table', className: 'fx-table' }, null, 'tokens:grid', ['table', 'thead', 'tbody', 'role=table', 'role=grid']),
  c('table-row', 'data', 'Table row', { component: 'TableRow', className: 'fx-table' }, null, 'tokens:grid', ['tr', 'role=row']),
  c('table-cell', 'data', 'Table cell', { component: 'TableCell', className: 'fx-table' }, null, 'tokens:grid', ['td', 'th', 'role=cell', 'role=gridcell', 'role=columnheader']),
  c('badge', 'data', 'Badge', { component: 'Badge', className: 'fx-badge' }, 'AxfBadge', 'customize:badge'),
  c('gauge', 'data', 'Gauge', { component: 'Gauge', className: 'fx-gauge' }, null, 'customize:gauge'),
  c('meter', 'data', 'Meter', { component: 'Meter', className: 'fx-meter' }, null, 'customize:meter', ['meter', 'progress', 'role=progressbar']),
  // chrome
  c('tab-group', 'chrome', 'Tab group', { component: 'TabGroup', className: 'fx-tabgroup' }, null, 'tokens:tabs', ['role=tablist', 'role=tab']),
  c('toolbar', 'chrome', 'Toolbar', { component: 'PageToolbar', className: 'fx-toolbar' }, 'AxfToolbar', 'customize:toolbar', ['role=toolbar']),
  c('menu', 'chrome', 'Menu', { component: 'MenuList', className: 'fx-menu' }, 'AxfMenuList', 'customize:context-menu', ['menu', 'ul', 'ol', 'li', 'role=menu', 'role=menuitem']),
  c('menubar', 'chrome', 'Menu bar', { component: 'MenuBar', className: 'fx-menubar' }, 'AxfMenubar', 'customize:app-menu', ['role=menubar']),
  c('nav-menu', 'chrome', 'Navigation menu', { component: 'NavMenu', className: 'fx-nav' }, 'AxfNav', 'customize:nav-menu', ['nav', 'role=navigation']),
  c('banner', 'chrome', 'Banner', { component: 'Banner', className: 'fx-banner' }, 'AxfBanner', 'customize:banner', ['header', 'role=banner']),
  c('status-bar', 'chrome', 'Status bar', { component: 'StatusBar', className: 'fx-status' }, 'AxfStatusBar', 'theme', ['footer', 'role=status']),
  c('search', 'chrome', 'Search bar', { component: 'LiveSearch', className: 'fx-search' }, 'AxfLiveSearch', 'customize:search-bar', ['input[type=search]', 'role=search']),
  // overlays
  c('dialog', 'overlay', 'Dialog', { component: 'DialogHost', className: 'fx-dialog' }, 'AxfDialogHost', 'customize:dialog', ['dialog', 'role=dialog']),
  c('popup', 'overlay', 'Popup', { component: 'ContextMenuHost', className: 'fx-popover' }, 'AxfPopover', 'customize:popup', ['role=tooltip']),
  c('toast', 'overlay', 'Toast', { component: 'ToastHost', className: 'fx-toast' }, 'AxfToastHost', 'theme', ['role=alert']),
  // feedback
  c('note', 'feedback', 'Note', { component: 'Note', className: 'fx-note' }, 'AxfNote', 'theme', ['role=note']),
  c('waiting', 'feedback', 'Waiting', { component: 'WaitingForHub', className: 'fx-waiting' }, 'AxfWaitingForHub', 'theme'),
]);

const BY_KIND = new Map(CONTROL_ELEMENTS.map((e) => [e.kind, e]));

/** Raw tag / role → the element kind whose control replaces it. */
export const RAW_ELEMENT_CONTROLS = Object.freeze(Object.fromEntries(CONTROL_ELEMENTS.flatMap((e) => e.replaces.map((r) => [r, e.kind]))));

/** The registry entry for an element kind, or null. */
export const controlElement = (kind) => BY_KIND.get(kind) ?? null;

/**
 * The control to use instead of a raw tag (`'span'`, `'input'`, `'input[type=range]'`) or role (`'role=switch'`).
 * An `input` with a type falls back to the plain input entry when its type has none of its own. Null = not a known tag.
 */
export function controlForRaw(tagOrRole, type) {
  const key = String(tagOrRole ?? '').toLowerCase();
  const typed = type ? RAW_ELEMENT_CONTROLS[`${key}[type=${String(type).toLowerCase()}]`] : undefined;
  const kind = typed ?? RAW_ELEMENT_CONTROLS[key];
  return kind ? BY_KIND.get(kind) : null;
}

/**
 * Control kinds whose every use is an asset of its own, in the asset map named (asset-map@1, engines/asset-map.mjs):
 * a dialog, a pop-up, a banner, a badge and an icon are never a named part of another asset, they are registered in
 * their own map and held. Every other kind (a button, a field, a row, a toolbar or menu that is not changed on its
 * own) is a part of the asset it sits in.
 */
export const CONTROL_ASSET_MAPS = Object.freeze({ dialog: 'dialog', popup: 'popup', banner: 'banner', badge: 'badge', icon: 'icon' });
/** The kinds in CONTROL_ASSET_MAPS. */
export const CONTROL_OWN_ASSETS = Object.freeze(Object.keys(CONTROL_ASSET_MAPS));
/** The asset map a control kind's uses are registered in, or null when the kind is a part of its asset. */
export const controlAssetMap = (kind) => CONTROL_ASSET_MAPS[kind] ?? null;
/** May this control kind be a named part of an asset? (A known kind that is not always an asset of its own.) */
export const isPartControl = (kind) => BY_KIND.has(kind) && !(kind in CONTROL_ASSET_MAPS);

/** Parse a style source: `customize:button` → { source: 'customize', target: 'button' }; `theme` → { source: 'theme' }. */
export function styleSourceOf(style) {
  const [source, target] = String(style ?? '').split(':');
  return CONTROL_STYLE_SOURCES.includes(source) ? (target ? { source, target } : { source }) : null;
}

/**
 * Check the registry against what the repo holds (inputs passed in, so this stays pure):
 *   exports            names exported from framework/react (index.ts)
 *   cssClasses         class names defined in framework/ui/axf.css (without the dot)
 *   customizeTargets   style target names in schemas/customize.json → targets
 *   tokenFamilies      component-tokens@1 family names
 *   kotlinControls     `Axf…` composables found in framework/android (omit to skip)
 *   mapTypes           the asset map type ids (asset-map@1 → types(), omit to skip): every kind that is always an
 *                      asset of its own must have its map
 * Returns a list of plain-English problems (empty = all good).
 */
export function checkControlRegistry({ exports = [], cssClasses = [], customizeTargets = [], tokenFamilies = [], kotlinControls, mapTypes } = {}) {
  const problems = [];
  const ex = new Set(exports), css = new Set(cssClasses), cust = new Set(customizeTargets), fam = new Set(tokenFamilies);
  const kt = kotlinControls ? new Set(kotlinControls) : null;
  const seenKinds = new Set(), seenRaw = new Map();
  for (const e of CONTROL_ELEMENTS) {
    if (!/^[a-z][a-z0-9-]*$/.test(e.kind)) problems.push(`"${e.kind}": an element kind is lower-case kebab`);
    if (seenKinds.has(e.kind)) problems.push(`"${e.kind}" is listed twice`);
    seenKinds.add(e.kind);
    if (!CONTROL_GROUPS.includes(e.group)) problems.push(`${e.kind}: unknown group "${e.group}" (one of ${CONTROL_GROUPS.join(', ')})`);
    if (!ex.has(e.web.component)) problems.push(`${e.kind}: framework/react does not export ${e.web.component}`);
    if (!css.has(e.web.className)) problems.push(`${e.kind}: framework/ui/axf.css defines no .${e.web.className}`);
    const s = styleSourceOf(e.style);
    if (!s) problems.push(`${e.kind}: style "${e.style}" is not one of ${CONTROL_STYLE_SOURCES.join(' | ')}`);
    else if (s.source === 'customize' && !cust.has(s.target)) problems.push(`${e.kind}: customize.json has no style target "${s.target}"`);
    else if (s.source === 'tokens' && !fam.has(s.target)) problems.push(`${e.kind}: component-tokens@1 has no family "${s.target}"`);
    if (kt && e.kotlin && !kt.has(e.kotlin)) problems.push(`${e.kind}: the Kotlin twin ${e.kotlin} is not in framework/android`);
    for (const r of e.replaces) {
      if (seenRaw.has(r)) problems.push(`raw "${r}" is claimed by both ${seenRaw.get(r)} and ${e.kind}`);
      seenRaw.set(r, e.kind);
    }
  }
  for (const [kind, map] of Object.entries(CONTROL_ASSET_MAPS)) {
    if (!BY_KIND.has(kind)) problems.push(`CONTROL_ASSET_MAPS names "${kind}", which is not an element kind`);
    if (mapTypes && !mapTypes.includes(map)) problems.push(`${kind}: always an asset of its own, but there is no "${map}" asset map`);
  }
  return problems;
}
