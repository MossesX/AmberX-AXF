/**
 * console-assets@1: every screen of the new console (apps/devconsole on the AmberX shell) as mapped assets
 * (Build Studio rule "Every interface is an asset, in the skins' asset map", Dec 2026).
 *
 * Nothing on the console's screen is decided in the code that draws it: each screen is an entry here, registered into
 * its type's map through asset-map@1 (asset-map.mjs), so a skin reads it from the map of maps and can restyle and
 * rearrange it with no code edits. Assets are only as fine as they need to be:
 *
 *   app            the Dev Console itself
 *   pages          the desktop, a window (its frame), the coming-soon screen inside a window, the skin preview, the
 *                  selection matrix (the landing screen of edit mode: check the tweaks, land them) and the sandbox
 *                  screens (where the sandbox stands, the build waiting for an answer, the reviews, the history)
 *   settings page  every app's settings screen (amberx-app-settings@1), its Appearance section included: its sections,
 *                  their order, their labels and the words on each setting come from this entry (`meta.sections`,
 *                  `meta.text`), which `amberx-settings.ts` reads instead of drawing it in code
 *   dialog         the skin preview's sample dialog
 *   pop-up         what the shell says back (the toast)
 *   toolbars       only those changed on their own (each carries its own Toolbars settings id): the dock, the edit bar,
 *                  the settings level bar, the changes bar of the selection matrix, the skin preview's bar and its
 *                  Back to desktop corner
 *   icons, badges  always assets of their own, even inside another asset: the app tile art, the shell's glyphs, the
 *                  dock's open dot and the state chip of a logged tweak
 *
 * Everything else inside an asset (fields, labels, rows, buttons, sections) is a named part of its entry. Each entry's
 * `meta.selector` is the hook the drawing code already stamps (`data-axf-*`), `meta.address` the console-control@1
 * address it answers to; ids are given here once and never change (asset-map@1 keeps renamed ids working under `was`).
 *
 * Pure: no IO. `registerConsoleAssets(maps)` registers them into a set of maps (createAssetMaps / createFrameworkMaps),
 * `consoleAssetEntries()` hands them out as data. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */

import { assetRef } from './asset-map.mjs';
import { DESKTOP_WIDGET_MAP } from './desktop-widget-rules.mjs';
import { DEFAULT_SETTINGS_KNOWN, DEFAULT_SETTINGS_LAYOUT, defaultSettingsLayoutOf, defaultSettingsPartId, defaultSettingsParts, fillSettingsText } from './default-settings.mjs';

export const CONSOLE_ASSETS_CONTRACT = 'console-assets@1';
/** The maps of the asset types only this shell draws (asset-types.amberx.json): one map each, in the map of maps. */
/** The title bar's map (desktop-titlebar@1, core/desktop-titlebar.ts names the same one): every window's banner is drawn from a title-bar asset. */
export const TITLE_BAR_MAP = Object.freeze({ id: 'title-bar', label: 'Title bar', plural: 'Title bars', assetTypes: Object.freeze(['title-bar']) });
/** The window frame's map (window-frame@1, libs/windows names the same one): every window is drawn in a window-frame asset by the window and dialog library. */
export const WINDOW_FRAME_MAP = Object.freeze({ id: 'window-frame', label: 'Window frame', plural: 'Window frames', assetTypes: Object.freeze(['window-frame']) });
export const CONSOLE_OWN_MAPS = Object.freeze([DESKTOP_WIDGET_MAP, TITLE_BAR_MAP, WINDOW_FRAME_MAP]);
/** The app these screens belong to (apps/devconsole/app.manifest.json). */
export const CONSOLE_APP = 'devconsole';

const SHELL = 'shell';
const APP = `app:${CONSOLE_APP}`;
const SANDBOX = 'plugin:sandbox';
const RULES = 'plugin:rules';
const BUILD_STUDIO = 'plugin:build-studio';
const SKINS = 'plugin:skins';

/** The refs of the console's own assets, by what they are (a drawing port names these, never a literal). */
export const CONSOLE_ASSET_REFS = Object.freeze({
  app: assetRef('app', CONSOLE_APP),
  desktop: assetRef('page', 'amberx.desktop'),
  window: assetRef('page', 'amberx.window'),
  comingSoon: assetRef('page', 'amberx.coming-soon'),
  skinPreview: assetRef('page', 'amberx.skin-preview'),
  landing: assetRef('page', 'amberx.edit-landing'),
  sandbox: assetRef('page', 'sandbox.status'),
  sandboxReview: assetRef('page', 'sandbox.review'),
  sandboxReviews: assetRef('page', 'sandbox.reviews'),
  sandboxHistory: assetRef('page', 'sandbox.history'),
  rules: assetRef('page', 'rules.screen'),
  settings: assetRef('settings-page', 'amberx.app-settings'),
  skinSample: assetRef('dialog', 'amberx.skin-preview-sample'),
  widget: assetRef('desktop-widget', 'amberx.widget'),
  titleBar: assetRef('title-bar', 'amberx.titlebar'),
  windowFrame: assetRef('window-frame', 'amberx.window-frame'),
  toast: assetRef('popup', 'amberx.toast'),
  dock: assetRef('toolbar', 'amberx.dock'),
  editBar: assetRef('toolbar', 'amberx.edit-bar'),
  levelBar: assetRef('toolbar', 'amberx.settings-level'),
  changesBar: assetRef('toolbar', 'amberx.edit-changes'),
  skinBar: assetRef('toolbar', 'amberx.skin-preview-bar'),
  skinBack: assetRef('toolbar', 'amberx.skin-preview-back'),
  skinSampleBar: assetRef('toolbar', 'amberx.skin-preview-sample-bar'),
  tileArt: assetRef('icon', 'amberx.tile-art'),
  glyphs: assetRef('icon', 'amberx.glyphs'),
  dockDot: assetRef('badge', 'amberx.dock-dot'),
  dockCount: assetRef('badge', 'amberx.dock-count'),
  tweakState: assetRef('badge', 'amberx.tweak-state'),
  rowMenu: assetRef('popup', 'rules.row-menu'),
  rule: assetRef('page', 'rules.rule'),
  newRule: assetRef('page', 'rules.new'),
  settingsPlace: assetRef('page', 'amberx.settings-place'),
  settingsSearch: assetRef('toolbar', 'amberx.settings-search'),
  contextMenu: assetRef('popup', 'amberx.context-menu'),
  // page@1 (engines/page.ts): the page of any plugin, drawn from what the plugin answers; its dialog, its badges
  pluginPage: assetRef('page', 'amberx.plugin-page'),
  pageDialog: assetRef('dialog', 'amberx.page-dialog'),
  pageBadge: assetRef('badge', 'amberx.page-badge'),
  pageStatus: assetRef('badge', 'amberx.page-status'),
  pageCount: assetRef('badge', 'amberx.page-count'),
  // Build Studio's page and its dialogs
  buildStudio: assetRef('page', 'build-studio.screen'),
  buildStudioSlots: assetRef('dialog', 'build-studio.slots'),
  buildStudioModels: assetRef('dialog', 'build-studio.models'),
  buildStudioQueueFull: assetRef('dialog', 'build-studio.queue-full'),
  buildStudioStepNew: assetRef('dialog', 'build-studio.step-new'),
  buildStudioStepMove: assetRef('dialog', 'build-studio.step-move'),
  buildStudioPause: assetRef('dialog', 'build-studio.pause'),
  buildStudioColumns: assetRef('dialog', 'build-studio.columns'),
  // the Skin Manager's page and its dialogs (amberx-skin-library@1)
  skinsPage: assetRef('page', 'skins.screen'),
  skinsLook: assetRef('dialog', 'skins.look'),
  skinsEdit: assetRef('dialog', 'skins.edit'),
  skinsAsk: assetRef('dialog', 'skins.ask'),
});
const R = CONSOLE_ASSET_REFS;

/** A part: `[id, label, control]` or `[id, label, control, element]` (element when no control draws it). */
const parts = (...rows) => rows.map(([id, label, control, element]) => ({ id, label, ...(control ? { control } : {}), ...(element ? { element } : {}) }));

/**
 * The settings screen's layout and words (amberx-app-settings@1): the default settings interface every app gets
 * (default-settings@1, default-settings.mjs: Appearance, Notifications, About, Reset). amberx-settings.ts builds the
 * screen from this and nothing else, so a skin (or an asset change) can reorder, rename or regroup it.
 */
export const APP_SETTINGS_LAYOUT = DEFAULT_SETTINGS_LAYOUT;

/** `{app}` (and any other `{name}`) filled in from `vars`; a name with no value stays as it is. */
export const fillText = fillSettingsText;

/** The part id of a settings section, or of a setting in it (the map's names for them). */
export const settingsPartId = defaultSettingsPartId;

const settingsParts = (layout) => parts(...defaultSettingsParts(layout));

/** Every asset of the console, in the order a skin lists them. */
const ENTRIES = Object.freeze([
  /* ---------------- the app ---------------- */
  {
    map: 'app', id: CONSOLE_APP, label: 'Dev Console', owner: APP,
    holds: [R.desktop, R.dock, R.window, R.settings, R.toast, R.sandbox],
    meta: { selector: '#amberx-desktop', address: 'desktop' },
  },

  /* ---------------- pages ---------------- */
  {
    map: 'page', id: 'amberx.desktop', label: 'Desktop', owner: SHELL, in: R.app,
    parts: parts(['icons', 'Apps', 'container'], ['tile', 'App tile', 'button'], ['tile-label', 'App name', 'label'],
      ['offers', 'Apps to install', 'container'], ['offer', 'Install an app', 'button'], ['empty', 'Nothing installed', null, 'empty-state'],
      ['away', 'The shell did not answer', null, 'empty-state'], ['loading', 'Icons on their way, as grey shapes', null, 'status'],
      ['signed-out', 'Signed out, or not allowed', null, 'empty-state'], ['state-title', 'What happened, in a word', 'heading'], ['state-text', 'What it means', 'text'],
      ['try-now', 'Ask the shell again', 'button'], ['load-again', 'Load the page again (through the sign-in)', 'link'],
      ['widgets', 'Widgets, over the wallpaper', 'container']),
    holds: [R.tileArt, R.skinPreview, R.settingsPlace, R.widget],
    meta: { selector: '#amberx-view', address: 'desktop' },
  },
  {
    // the Settings place (settings-page@1): every app and plugin, each with the way to its settings page
    map: 'page', id: 'amberx.settings-place', label: 'Every settings page', owner: SHELL, in: R.desktop,
    parts: parts(['heading', 'Settings', 'heading'], ['back', 'Back to desktop', 'button'], ['hint', 'How a page opens', 'text'],
      ['row', 'An app or a plugin', 'container'], ['name', 'Its name', 'label'], ['words', 'What it lists', 'text'], ['open', 'Open its settings', 'button'],
      ['empty', 'Nothing installed', null, 'empty-state']),
    holds: [R.tileArt, R.glyphs],
    meta: { selector: '[data-axf-settings-place]', address: 'desktop/tab:screen=settings' },
  },
  {
    map: 'page', id: 'amberx.window', label: 'App window', owner: SHELL, in: R.desktop,
    parts: parts(['title-bar', 'Title bar', null, 'window'], ['lights', 'Window buttons', 'container'], ['home', 'Back to the desktop', 'icon-button'],
      ['close', 'Close', 'icon-button'], ['minimize', 'Minimize', 'icon-button'], ['maximize', 'Maximize or restore', 'icon-button'],
      ['name', 'App name', 'label'], ['settings', 'Settings', 'icon-button'], ['pin', 'Pin to the dock', 'icon-button'],
      ['menubar', 'App menu bar', 'menubar'], ['nav', 'App navigation', 'nav-menu'], ['body', 'Window body', 'container'],
      // an app's screen that failed, or that he may not see: what happened, what the screen said, and the way on
      ['error', 'The screen could not be shown', null, 'empty-state'], ['not-allowed', 'He may not see this screen', null, 'empty-state'], ['error-detail', 'What the screen said', 'text'],
      ['try-again', 'Ask for the screen again', 'button'], ['back-to-desktop', 'Back to the desktop', 'button']),
    holds: [R.tileArt, R.glyphs, R.windowFrame, R.titleBar, R.editBar, R.comingSoon, R.settings, R.landing, R.rules, R.pluginPage],
    meta: { selector: '[data-axf-window]', address: 'desktop/panel:{app}' },
  },
  {
    map: 'page', id: 'amberx.coming-soon', label: 'Coming soon', owner: SHELL, in: R.window,
    parts: parts(['heading', 'App name', 'heading'], ['text', 'What is coming', 'text'], ['back', 'Back to the desktop', 'button']),
    holds: [R.tileArt],
    meta: { selector: '.amberx-blank', address: 'desktop/panel:{app}' },
  },
  {
    map: 'page', id: 'amberx.skin-preview', label: 'Skin preview', owner: SHELL, in: R.desktop,
    parts: parts(['heading', 'Skin name', 'heading'], ['skins', 'Preset skins', 'choice-grid'], ['side', 'Light or dark', 'segmented'],
      ['text', 'Sample text', 'text'], ['link', 'Sample link', 'link'], ['fields', 'Sample fields', 'section'], ['field', 'Sample field', 'field'],
      ['rows', 'Sample rows', 'section'], ['menu', 'Sample menu', 'menubar'], ['tabs', 'Sample tabs', 'tab-group'], ['cards', 'Sample cards', 'card']),
    holds: [R.skinBar, R.skinBack, R.skinSampleBar, R.skinSample, R.glyphs],
    meta: { selector: '[data-axf-skin-preview]', address: 'desktop/view:skins' },
  },
  {
    map: 'page', id: 'amberx.edit-landing', label: 'Changes to land', owner: SHELL, in: R.window,
    parts: parts(['heading', 'Title', 'heading'], ['hint', 'What to do', 'text'], ['list', 'Logged changes', 'container'],
      ['row', 'A logged change', 'container'], ['check', 'Land this one', 'checkbox'], ['when', 'Where and when', 'text']),
    holds: [R.changesBar, R.tweakState],
    meta: { selector: '[data-axf-matrix]', address: 'desktop/panel:{app}/view:changes' },
  },
  {
    map: 'page', id: 'sandbox.status', label: 'Sandbox', owner: SANDBOX, in: R.app,
    parts: parts(['heading', 'Sandbox', 'heading'], ['where', 'Sandbox or live', null, 'status'], ['note', 'What the sandbox is', 'note'],
      ['branch', 'Copy from branch', 'text'], ['pending', 'Reset waiting', 'note'], ['last', 'Last reset', 'text'],
      ['reset', 'Make a fresh test copy', 'button'], ['cancel', 'Cancel the reset', 'button'], ['open', 'Open the sandbox', 'link']),
    holds: [R.sandboxReview, R.sandboxHistory, R.sandboxReviews],
    meta: { selector: '[data-axf-page="sandbox"]', address: 'desktop/panel:sandbox/tab:page=sandbox' },
  },
  {
    map: 'page', id: 'sandbox.review', label: 'Build waiting for an answer', owner: SANDBOX, in: R.sandbox,
    parts: parts(['heading', 'Build', 'heading'], ['changed', 'What changed', 'text'], ['proof', 'Proof it works', 'text'],
      ['files', 'Files', 'text'], ['queued', 'Builds queued', null, 'status'], ['approve', 'Approve', 'button'], ['deny', 'Deny', 'button'],
      ['note', 'Why it is denied', 'text-field'], ['empty', 'Nothing waiting', null, 'empty-state']),
    meta: { selector: '[data-axf-page="sandbox"] [data-axf-section="review"]', address: 'desktop/panel:sandbox/tab:page=sandbox/section:review' },
  },
  {
    map: 'page', id: 'sandbox.reviews', label: 'Builds approved and denied', owner: SANDBOX, in: R.sandbox,
    parts: parts(['heading', 'Reviews', 'heading'], ['list', 'Reviews', 'table'], ['row', 'A review', 'table-row'], ['empty', 'None yet', null, 'empty-state']),
    meta: { selector: '[data-axf-page="sandbox"] [data-axf-section="reviews"]', address: 'desktop/panel:sandbox/tab:page=sandbox/section:reviews' },
  },
  {
    map: 'page', id: 'sandbox.history', label: 'Sandbox history', owner: SANDBOX, in: R.sandbox,
    parts: parts(['heading', 'History', 'heading'], ['list', 'Resets', 'table'], ['row', 'A reset', 'table-row'], ['clear', 'Clear the history', 'button'],
      ['empty', 'None yet', null, 'empty-state']),
    meta: { selector: '[data-axf-page="sandbox"] [data-axf-section="history"]', address: 'desktop/panel:sandbox/tab:page=sandbox/section:history' },
  },

  {
    // panes@1: the top line and its numbers, then the search and filters, the list (the filters in use as chips above it) and the opened rule side by side; pages and a sheet on a phone
    // the list: one grid for the header and every row (tick, grip, number and name, what it applies to, state, checked, last result, switch, menu); a bar over ticked rows
    map: 'page', id: 'rules.screen', label: 'Rules', owner: RULES, in: R.window,
    parts: parts(['top', 'Are we good?', 'section'], ['status', 'Good, broken or not known', null, 'status'], ['line', 'How the rules stand', 'text'], ['to-broken', 'To what is broken', 'button'],
      ['number', 'A number', 'button'], ['filters', 'Filters', 'section'], ['search', 'Search the rules', 'field'], ['search-clear', 'Clear the search', 'icon-button'],
      ['filter', 'A filter and what it would leave', 'button'], ['view', 'A saved view', 'button'], ['view-delete', 'Delete a saved view', 'icon-button'], ['view-name', 'Name for a view', 'field'], ['view-save', 'Save this view', 'button'],
      ['chips', 'Filters in use', 'section'], ['chip', 'A filter in use', 'button'], ['clear', 'Clear all filters', 'button'], ['mark', 'A word the search found', 'text'], ['hit', 'Where the search found it', 'text'], ['list', 'Rules', 'section'], ['row', 'A rule', 'table-row'],
      ['head', 'Column names', 'table-row'], ['tick-all', 'Tick every rule shown', 'checkbox'], ['tick', 'Tick a rule', 'checkbox'], ['grip', 'Drag to move', 'icon-button'], ['open', 'Number and name', 'button'],
      ['applies', 'What it applies to', 'text'], ['checked', 'Checked or Words only', 'text'], ['last', 'Last result and when', 'text'], ['switch', 'On or not', 'switch'],
      ['more', 'More for this rule', 'icon-button'],
      ['ticked', 'What to do with the ticked rules', 'toolbar'], ['ticked-action', 'On, Watch or Off for them all', 'button'], ['untick-all', 'Untick all', 'button'], ['row-height', 'Compact or comfortable rows', 'button'],
      ['state', 'On, Watch or Off', null, 'status'], ['rule', 'The opened rule', 'section'], ['splitter', 'Resize edge', null, 'divider'],
      ['fold', 'Fold a part away', 'button'], ['show-filters', 'Show the filters', 'icon-button'], ['back', 'Back to the rules', 'button'],
      ['close', 'Close the rule', 'icon-button'], ['sheet', 'Filters sheet', null, 'dialog'], ['empty', 'Nothing to show', null, 'empty-state'],
      // every state: no rules or nothing found (what happened, what it means, the way on), rows on their way as grey shapes, the shell away
      ['empty-title', 'No rules yet, or Nothing found', 'heading'], ['empty-text', 'What it means and what to do', 'text'], ['empty-action', 'The way on: New rule, Show every rule', 'button'],
      ['loading', 'Rows on their way, as grey shapes', null, 'status'], ['away', 'Offline, or the shell does not answer', 'note'], ['try-now', 'Ask the shell again', 'button'], ['store-retry', 'Ask the rules store again', 'button'],
      ['notice', 'The store cannot be reached', 'note'], ['undo', 'Take the last change back', 'button'], ['new-rule', 'Start a new rule', 'button'],
      ['ask', 'A change that waits for his answer', 'note'], ['ask-words', 'What it would have stopped, or what is no longer protected', 'text'], ['ask-go', 'Yes', 'button'], ['ask-keep', 'No, leave it', 'button']),
    holds: [R.rowMenu, R.rule, R.newRule],
    meta: { selector: '[data-axf-screen="rules"]', address: 'desktop/panel:rules/view:rules' },
  },
  {
    // the opened rule (beside the list on a computer, its own page on a phone), top to bottom: its name, state and switch; what it says; why; a good and a bad example;
    // how to fix it; what a build reads; its checks; the builds that passed or broke it; who changed what. Two versions side by side; edited in place with Save and Cancel under it
    map: 'page', id: 'rules.rule', label: 'The opened rule', owner: RULES, in: R.rules,
    parts: parts(['name', 'Its name', 'heading'], ['meta', 'What it applies to and who owns it', 'text'], ['edit', 'Edit it here', 'button'], ['state', 'On, Watch or Off, in a word', null, 'status'], ['does', 'What that state does', 'text'],
      ['state-pick', 'On, Watch and Off, each with its word, its colour and what it does', 'segmented'], ['state-option', 'One state', 'button'], ['since', 'Since when, and who put it there', 'text'], ['state-undo', 'Take the state change back', 'button'],
      ['watching', 'What it would have stopped while on Watch', 'section'], ['switch', 'On or not', 'switch'], ['previous', 'Previous rule', 'button'], ['next', 'Next rule', 'button'],
      ['section', 'A part: what it says, why, an example, the fix', 'section'], ['section-label', 'The name of a part', 'heading'], ['prose', 'The words of a part', 'text'], ['none', 'Nothing written yet', 'text'],
      ['reads', 'What a build reads', 'text'], ['warning', 'Rules that disagree with it', 'note'], ['check', 'A check and how it did last', 'table-row'], ['result', 'Passed, broke it or would have', null, 'status'],
      ['build', 'A build that passed or broke it', 'table-row'], ['build-link', 'To that build', 'link'], ['when', 'When', 'text'], ['show-all', 'Show all of a long list', 'button'],
      ['version', 'Who changed what and when', 'table-row'], ['what-changed', 'Compare a version with the one before', 'button'], ['compare-now', 'Compare a version with now', 'button'], ['restore', 'Restore an older version', 'button'],
      ['compare', 'Two versions side by side', 'section'], ['compare-pick', 'Pick a version', 'select'], ['compare-cell', 'One side of a part that differs', 'text'], ['gone', 'Words that went', 'text'], ['new', 'Words that are new', 'text'], ['compare-close', 'Close the comparison', 'button'],
      ['field', 'A part being edited', 'field'], ['scope', 'What it applies to, picked', 'button'], ['preview', 'What a build will read, as it is typed', 'section'],
      ['edit-bar', 'Save or cancel', 'toolbar'], ['save', 'Save', 'button'], ['cancel', 'Cancel', 'button'], ['unsaved', 'Changes that are not saved', 'note'], ['notice', 'The store cannot be reached', 'note'],
      ['loading', 'A rule on its way, as grey shapes', null, 'status']),
    meta: { selector: '[data-axf-screen="rules"] .fx-panes__doc' },
  },

  {
    // adding a rule (where an opened rule would be; its own page on a phone): one short form, what a build will read beside it as it is typed, what it runs into
    // under it, Save and Discard under the part. Import and Export are in its tools; a picked file is shown here first (what it would add and change), then yes or no
    map: 'page', id: 'rules.new', label: 'A new rule', owner: RULES, in: R.rules,
    parts: parts(['note', 'Nothing changes until it is saved', 'text'], ['field', 'Its name, what it says, why', 'field'], ['hint', 'What a field is for', 'text'], ['preview', 'What a build will read, as it is typed', 'section'],
      ['scope', 'What it applies to, picked', 'button'], ['state-pick', 'The state it starts in: On, Watch or Off, each with what it does', 'segmented'], ['state-option', 'One state', 'button'],
      ['warnings', 'What it runs into, as it is typed', 'section'], ['warning', 'A rule that says the same or the opposite, or a parked plan that goes against it', 'note'], ['warning-link', 'To that rule or plan', 'link'], ['later', 'What can be added after', 'text'],
      ['bar', 'Save or discard', 'toolbar'], ['save', 'Save rule', 'button'], ['discard', 'Discard, or close', 'button'], ['import', 'Import rules from a file', 'button'], ['export', 'Export the rules as a file', 'button'],
      ['import-name', 'The file being looked at', 'heading'], ['import-words', 'What it would do, in a sentence', 'text'], ['import-problem', 'What is wrong with the file', 'note'], ['import-new', 'A rule it would add', 'table-row'],
      ['import-change', 'A rule it would change: now beside the file', 'table-row'], ['gone', 'Words that would go', 'text'], ['new', 'Words that would be new', 'text'], ['show-all', 'Show all of a long list', 'button'],
      ['import-bar', 'Bring the file in, or not', 'toolbar'], ['import-apply', 'Bring the rules in', 'button'], ['import-cancel', 'Cancel', 'button']),
    meta: { selector: '[data-axf-screen="rules"] [data-axf-asset="page:rules.new"]' },
  },

  {
    // page@1: the page a plugin (or an app) answers with `<id>.screen`, drawn from that answer and nothing else. Its own
    // navigation is a bar with drop-downs (a named part: it is changed with the page), then its blocks in order
    map: 'page', id: 'amberx.plugin-page', label: 'A plugin\'s page', owner: SHELL, in: R.window,
    parts: parts(['nav', 'The page\'s navigation: a bar with drop-downs', 'nav-menu'], ['nav-entry', 'An entry of it', 'button'], ['nav-menu', 'What an entry drops down', 'menu'],
      ['body', 'The page under its navigation', 'container'], ['head', 'Title and what the page is', 'section'], ['title', 'Title', 'heading'], ['text', 'A paragraph', 'text'],
      ['note', 'Something to know, with its presses', 'note'], ['toolbar', 'A group of presses, filters and a search', 'toolbar'], ['caption', 'What a group of presses is', 'label'],
      ['filter', 'A press that is on or off', 'button'], ['search', 'A search', 'field'], ['pick', 'A pick of one', 'select'],
      ['badges', 'A row of status badges', 'container'], ['grid', 'Rows in columns', 'table'], ['column', 'A column, sorted by a press', 'button'], ['row', 'A row', 'table-row'],
      ['open', 'Open the row in place', 'button'], ['more', 'More for the row', 'icon-button'], ['detail', 'What an open row shows', 'section'], ['meter', 'Done of total', null, 'status'],
      ['facts', 'Names and what they say', 'section'], ['section', 'A card that holds more', 'card'], ['fold', 'Fold a card', 'button'],
      ['form', 'Fields and the presses that send them', 'section'], ['field', 'A field', 'field'], ['check', 'A tick box', 'checkbox'], ['press', 'A press', 'button'],
      ['empty', 'Nothing here, or nothing found', null, 'empty-state'], ['count', 'How many are shown', 'text'], ['show-more', 'Show more rows', 'button'],
      ['skins', 'Skin cards in their groups', 'container'], ['skin-card', 'A skin card: its picture, name, line, marks and presses', 'card'], ['skin-picture', 'A small desktop drawn in that skin', 'container'],
      ['skin-look', 'One skin bigger, light and dark: a window, a table, a menu, a dialog, fields and icons', 'container'], ['skin-menu', 'The bigger look\'s sample menu', 'menu']),
    holds: [R.pageDialog, R.pageBadge, R.pageStatus, R.pageCount, R.contextMenu, R.glyphs],
    meta: { selector: '[data-axf-page]', address: 'desktop/panel:{app}/tab:page={plugin}' },
  },
  {
    // Build Studio (page@1): a nav bar with drop-downs in place of tabs; Plans (the new plan line, filters, the grid, a plan
    // opening in place with its editor and its steps), the Orchestrator (the step slots as badges, the builds), Testing
    // (the test lane, the runs, the Fix Library), the Archive, and who drives and the brake under Settings
    map: 'page', id: 'build-studio.screen', label: 'Build Studio', owner: BUILD_STUDIO, in: R.pluginPage,
    parts: parts(['nav', 'Plans, Orchestrator, Testing, Archive, Settings', 'nav-menu'], ['driver-note', 'Who drives the builds', 'note'], ['paused-note', 'The pipeline is paused', 'note'],
      ['new-plan', 'The new plan line', 'section'], ['plan-filters', 'Status, type and app filters, the search', 'toolbar'], ['plans', 'The plans', 'table'], ['plan', 'A plan or a build', 'table-row'],
      ['plan-editor', 'Name, notes, type, app, priority, model', 'section'], ['plan-kind', 'Kind of build', 'toolbar'], ['steps', 'Its steps, as rows that open', 'table'], ['step', 'A step', 'table-row'],
      ['step-add', 'The new step line', 'section'], ['plan-actions', 'Send, recall, model, archive, remove', 'container'],
      ['by-app', 'The apps with their plans', 'table'], ['apps', 'The app list', 'table'], ['new-app', 'The new app line', 'section'],
      ['slots', 'The step slots, one badge each', 'container'], ['build-filters', 'Status filters, pause and resume', 'toolbar'], ['builds', 'The builds in the order they run', 'table'],
      ['build-facts', 'Status, times, lane, model, PR, CI', 'section'], ['history', 'What happened to a build', 'table'], ['queue', 'The queue in order', 'table'],
      ['test-builds', 'The test lane', 'table'], ['test-runs', 'The test runs', 'table'], ['run-events', 'What happened in a run', 'table'],
      ['new-fix', 'The new fix line', 'section'], ['fix-search', 'Search the Fix Library', 'toolbar'], ['fixes', 'The Fix Library', 'table'], ['fix', 'A fix: its name, what fails, what fixes it', 'section'],
      ['archive-search', 'Search and filter the archive', 'toolbar'], ['archive', 'The archive', 'table'], ['archived', 'An archived plan, read only', 'section'],
      ['driver', 'Who drives, and the switch', 'note'], ['driver-log', 'Hand-overs', 'table'], ['pipeline', 'The pipeline', 'section'], ['brake', 'The brake\'s numbers', 'section'],
      ['brake-log', 'Changes to the numbers', 'table'], ['statuses', 'The statuses and who moves them', 'table']),
    holds: [R.buildStudioSlots, R.buildStudioModels, R.buildStudioQueueFull, R.buildStudioStepNew, R.buildStudioStepMove, R.buildStudioPause, R.buildStudioColumns],
    meta: { selector: '[data-axf-page="build-studio"]', address: 'desktop/panel:devconsole/tab:page=build-studio' },
  },

  /* ---------------- the settings page (every app's) ---------------- */
  {
    map: 'settings-page', id: 'amberx.app-settings', label: 'App settings', owner: SHELL, in: R.window,
    parts: settingsParts(APP_SETTINGS_LAYOUT),
    holds: [R.levelBar],
    meta: { selector: '[data-axf-settings]', address: 'desktop/panel:{app}/tab:screen=settings', layout: APP_SETTINGS_LAYOUT },
  },

  /* ---------------- dialogs and pop-ups ---------------- */
  {
    map: 'dialog', id: 'amberx.skin-preview-sample', label: 'Sample dialog', owner: SHELL, in: R.skinPreview,
    parts: parts(['heading', 'Title', 'heading'], ['body', 'Message', 'text'], ['close', 'Close', 'button'], ['primary', 'Primary action', 'button']),
    holds: [R.glyphs],
    meta: { selector: '.fx-dialog', address: 'desktop/view:skins/dialog:sample' },
  },
  {
    // a window's title bar (desktop-titlebar@1): the banner every window is drawn with, from a title-bar asset; what
    // sits in its slots is the app's own and live, its look is the skin's title bar and window buttons parts
    map: 'title-bar', id: 'amberx.titlebar', label: 'A window\'s title bar', owner: SHELL, in: R.window,
    parts: parts(['bar', 'The bar', null, 'window'], ['window-buttons', 'Close, Minimize and Maximize', 'container'],
      ['left', 'Left slot', 'container'], ['middle', 'Middle slot', 'container'], ['right', 'Right slot', 'container'],
      ['logo', 'The app\'s logo', null, 'icon'], ['name', 'The app\'s name', 'label'], ['title', 'The changing title', 'label'],
      ['badge', 'A status badge', null, 'status'], ['count', 'A count', null, 'status'], ['progress', 'Progress', null, 'status'],
      ['clock', 'The clock', 'text'], ['search', 'A search box', 'container'], ['button', 'A button', 'button'], ['menu', 'A menu', 'button'],
      ['widget', 'A banner widget', 'container'], ['account', 'The account icon', 'icon-button'], ['gear', 'Settings', 'icon-button'],
      ['more', 'What did not fit', 'icon-button']),
    meta: { selector: '[data-axf-titlebar]', address: 'desktop' },
  },
  {
    // a window's frame (window-frame@1, libs/windows): the one frame every window is drawn in, from a window-frame
    // asset; what is inside is the app's own, its look is the skin's window edge part
    map: 'window-frame', id: 'amberx.window-frame', label: 'A window\'s frame', owner: SHELL, in: R.window,
    parts: parts(['frame', 'The frame', null, 'window'], ['body', 'What the app shows', 'container'],
      ['edge', 'An edge to resize by', 'container'], ['corner', 'A corner to resize by', 'container']),
    meta: { selector: '[data-axf-window-frame]', address: 'desktop' },
  },
  {
    // a widget on the desktop (desktop-widget@1): every widget is drawn from this one asset, over the wallpaper,
    // beside the icons and under every window; what it shows is data, its look is the skin's
    map: 'desktop-widget', id: 'amberx.widget', label: 'A widget on the desktop', owner: SHELL, in: R.desktop,
    parts: parts(['frame', 'Its box', 'container'], ['head', 'Its top line', 'container'], ['icon', 'Its icon', null, 'icon'], ['name', 'Its name', 'heading'], ['more', 'Its menu', 'icon-button'],
      ['text', 'Its words', 'text'], ['number', 'Its number', 'text'], ['number-label', 'What the number counts', 'label'], ['state', 'Its state, as a word', null, 'status'],
      ['rows', 'Its rows', 'container'], ['row', 'A row', 'section'], ['row-label', 'A row\'s words', 'text'], ['row-value', 'A row\'s value', 'text'], ['row-press', 'A row\'s press', 'button'], ['rest', 'How many more rows there are', 'text'],
      ['buttons', 'Its buttons', 'container'], ['button', 'A button', 'button'],
      ['empty', 'Nothing to show', null, 'empty-state'], ['problem', 'It could not be read', null, 'empty-state'], ['again', 'Read it again', 'button'],
      // a card (the tips are the first): which of its pages it is on, the one before and the next, and its X
      ['count', 'Which page it is on', 'text'], ['previous', 'The one before', 'icon-button'], ['next', 'The next one', 'icon-button'], ['close', 'Its X', 'icon-button']),
    holds: [R.glyphs],
    meta: { selector: '[data-axf-widget]', address: 'desktop/panel:widget-{widget}' },
  },
  {
    // the Skin Manager (page@1): the skin in use, a skin tried on with Keep and Put it back, search and the side,
    // every skin as a card with a live picture, and (the owner) what a new account starts with
    map: 'page', id: 'skins.screen', label: 'Skins', owner: SKINS, in: R.pluginPage,
    parts: parts(['head', 'The skin in use, Back to the default', 'section'], ['trying', 'A skin tried on, Keep and Put it back', 'note'], ['tools', 'Search, Light, Dark, Follow the device, hidden', 'toolbar'],
      ['list', 'Every skin, in groups', 'container'], ['card', 'A skin card', 'card'], ['everybody', 'What a new account starts with', 'section']),
    holds: [R.skinsLook, R.skinsEdit, R.skinsAsk],
    meta: { selector: '[data-axf-page="skins"]', address: 'desktop/panel:skins' },
  },
  {
    map: 'dialog', id: 'skins.look', label: 'A skin, bigger', owner: SKINS, in: R.skinsPage,
    parts: parts(['look', 'Light and dark side by side', 'container'], ['facts', 'Its themes and style', 'section'], ['desk', 'What it sets on the desktop', 'section'], ['use', 'Use', 'button'], ['try', 'Try on', 'button'], ['copy', 'Make a copy', 'button']),
    meta: { selector: '[data-axf-page-dialog="look"]', address: 'desktop/panel:skins/panel:look' },
  },
  {
    map: 'dialog', id: 'skins.edit', label: 'Change a copy', owner: SKINS, in: R.skinsPage,
    parts: parts(['look', 'Its live picture', 'container'], ['parts', 'Name, main color, corners, spacing, table rows, icon style, wallpaper', 'section'], ['resets', 'Reset a part, or every part', 'container'], ['use', 'Use it', 'button'], ['delete', 'Delete', 'button']),
    meta: { selector: '[data-axf-page-dialog="edit"]', address: 'desktop/panel:skins/panel:edit' },
  },
  {
    map: 'dialog', id: 'skins.ask', label: 'Delete a copy?', owner: SKINS, in: R.skinsPage,
    parts: parts(['text', 'What goes, and the skin the desktop goes back to', 'text'], ['delete', 'Delete', 'button'], ['keep', 'Keep it', 'button']),
    meta: { selector: '[data-axf-page-dialog="ask"]', address: 'desktop/panel:skins/panel:ask' },
  },
  {
    // the dialog of a page@1 page, over the screen: its title, its blocks, its presses and its close
    map: 'dialog', id: 'amberx.page-dialog', label: 'A page\'s dialog', owner: SHELL, in: R.pluginPage,
    parts: parts(['heading', 'Title', 'heading'], ['close', 'Close', 'icon-button'], ['text', 'What it is about', 'text'], ['body', 'Its blocks', 'container'], ['actions', 'Its presses', 'container']),
    holds: [R.glyphs, R.pageStatus],
    meta: { selector: '[data-axf-page-dialog]', address: 'desktop/panel:{app}/tab:page={plugin}/panel:{dialog}' },
  },
  {
    // every step slot in a grid: the tapped one open, in focus and flashing; a row opens to everything about that run
    map: 'dialog', id: 'build-studio.slots', label: 'Step slots', owner: BUILD_STUDIO, in: R.buildStudio,
    parts: parts(['text', 'How many are in use', 'text'], ['slots', 'Every slot', 'table'], ['slot', 'A slot', 'table-row'], ['facts', 'Everything about the run in it', 'section'],
      ['result', 'What it said last', 'text'], ['open-build', 'Open the build', 'button'], ['keep', 'Let it keep going', 'button'], ['stop', 'Stop this step', 'button']),
    meta: { selector: '[data-axf-page-dialog="slots"]', address: 'desktop/panel:devconsole/tab:page=build-studio/panel:slots' },
  },
  {
    map: 'dialog', id: 'build-studio.models', label: 'Model assignment', owner: BUILD_STUDIO, in: R.buildStudio,
    parts: parts(['text', 'What the splitter suggests', 'text'], ['build', 'For the whole build', 'toolbar'], ['steps', 'For each step', 'section'], ['step', 'A step\'s model', 'select'], ['done', 'Done', 'button']),
    meta: { selector: '[data-axf-page-dialog="models"]', address: 'desktop/panel:devconsole/tab:page=build-studio/panel:models' },
  },
  {
    // the little pop-up of a full queue: raise the limit and queue, or cancel
    map: 'dialog', id: 'build-studio.queue-full', label: 'Queue full', owner: BUILD_STUDIO, in: R.buildStudio,
    parts: parts(['text', 'What was not queued', 'text'], ['limit', 'The queue limit', 'field'], ['raise', 'Raise and queue', 'button'], ['cancel', 'Cancel', 'button']),
    meta: { selector: '[data-axf-page-dialog="queue-full"]', address: 'desktop/panel:devconsole/tab:page=build-studio/panel:queue-full' },
  },
  {
    map: 'dialog', id: 'build-studio.step-new', label: 'New step', owner: BUILD_STUDIO, in: R.buildStudio,
    parts: parts(['title', 'The step', 'field'], ['text', 'What to do', 'field'], ['add', 'Add step', 'button'], ['cancel', 'Cancel', 'button']),
    meta: { selector: '[data-axf-page-dialog="step-new"]', address: 'desktop/panel:devconsole/tab:page=build-studio/panel:step-new' },
  },
  {
    map: 'dialog', id: 'build-studio.step-move', label: 'Move a step to another plan', owner: BUILD_STUDIO, in: R.buildStudio,
    parts: parts(['text', 'Which step goes', 'text'], ['to', 'The plan it goes to', 'select'], ['move', 'Move it', 'button'], ['cancel', 'Cancel', 'button'], ['none', 'No plan can take it', null, 'empty-state']),
    meta: { selector: '[data-axf-page-dialog="step-move"]', address: 'desktop/panel:devconsole/tab:page=build-studio/panel:step-move' },
  },
  {
    map: 'dialog', id: 'build-studio.pause', label: 'Pause the pipeline', owner: BUILD_STUDIO, in: R.buildStudio,
    parts: parts(['text', 'What a pause does', 'text'], ['why', 'Why', 'field'], ['pause', 'Pause the pipeline', 'button'], ['cancel', 'Cancel', 'button']),
    meta: { selector: '[data-axf-page-dialog="pause"]', address: 'desktop/panel:devconsole/tab:page=build-studio/panel:pause' },
  },
  {
    map: 'dialog', id: 'build-studio.columns', label: 'Columns of the plans and the builds', owner: BUILD_STUDIO, in: R.buildStudio,
    parts: parts(['text', 'What it is for', 'text'], ['column', 'A column, shown or not', 'checkbox'], ['reset', 'Show every column', 'button'], ['done', 'Done', 'button']),
    meta: { selector: '[data-axf-page-dialog="columns"]', address: 'desktop/panel:devconsole/tab:page=build-studio/panel:columns' },
  },
  {
    map: 'popup', id: 'amberx.toast', label: 'What the shell said', owner: SHELL, in: R.app,
    parts: parts(['text', 'Message', 'text'], ['undo', 'Take it back', 'button']),
    meta: { selector: '#amberx-toasts .fx-toast' },
  },
  {
    // the right-click menu of a desktop icon, a window's title bar and a plugin's nav entry: only what works there
    map: 'popup', id: 'amberx.context-menu', label: 'Right-click menu', owner: SHELL, in: R.app,
    parts: parts(['item', 'A press in it', 'button'], ['submenu', 'A group of presses', 'menu']),
    meta: { selector: '[data-axf-ctxmenu]' },
  },
  {
    // a rule's menu: the same on its ⋯ button, a right-click, the menu key and a hold-down; its groups are submenus
    map: 'popup', id: 'rules.row-menu', label: 'A rule\'s menu', owner: RULES, in: R.rules,
    parts: parts(['item', 'A press in it', 'button'], ['submenu', 'A group of presses', 'menu'], ['check', 'The state it is in', 'text']),
    meta: { selector: '[data-axf-screen="rules"] .fx-panes__menu' },
  },

  /* ---------------- toolbars changed on their own ---------------- */
  {
    map: 'toolbar', id: 'amberx.dock', label: 'Dock', owner: SHELL, in: R.desktop,
    parts: parts(['desktop', 'Desktop', 'button'], ['edit', 'Edit mode', 'button'], ['skins', 'Skins', 'button'],
      ['settings', 'Settings', 'button'], ['separator', 'Separator', 'divider'], ['apps', 'Pinned and open apps', 'container'], ['app', 'An app', 'button']),
    holds: [R.tileArt, R.dockDot, R.dockCount],
    meta: { selector: '#amberx-dock', address: 'desktop/toolbar:dock' },
  },
  {
    map: 'toolbar', id: 'amberx.edit-bar', label: 'Edit bar', owner: SHELL, in: R.window,
    parts: parts(['title', 'What is being edited', 'text'], ['layout', 'Where the navigation sits', 'segmented'], ['change', 'A change', 'button'],
      ['name', 'New name', 'text-field'], ['hidden', 'Hidden pieces', 'button'], ['changes', 'Changes', 'button'], ['reset-all', 'Reset all', 'button'],
      ['done', 'Done', 'button']),
    meta: { selector: '[data-axf-edit-bar]', address: 'desktop/panel:{app}/toolbar:edit' },
  },
  {
    // the search of a settings page (settings-page@1): what is typed filters every section; beside it, only what differs
    map: 'toolbar', id: 'amberx.settings-search', label: 'Settings search', owner: SHELL, in: R.settings,
    parts: parts(['search', 'Search settings', 'field'], ['changed', 'Changed only', 'button']),
    meta: { selector: '[data-axf-toolbar$="-settings-search"]', address: 'desktop/panel:{app}/tab:screen=settings/toolbar:search' },
  },
  {
    map: 'toolbar', id: 'amberx.settings-level', label: 'Settings level', owner: SHELL, in: R.settings,
    parts: parts(['level', 'A level', 'button']),
    meta: { selector: '[data-axf-toolbar$="-settings-level"]', address: 'desktop/panel:{app}/tab:screen=settings/toolbar:level' },
  },
  {
    map: 'toolbar', id: 'amberx.edit-changes', label: 'Changes bar', owner: SHELL, in: R.landing,
    parts: parts(['checked', 'How many are checked', 'text'], ['check-all', 'Check all', 'button'], ['uncheck-all', 'Uncheck all', 'button'],
      ['land', 'Land the checked ones', 'button'], ['cancel', 'Cancel', 'button'], ['close', 'Close', 'button']),
    meta: { selector: '[data-axf-toolbar$="-changes"]' },
  },
  {
    map: 'toolbar', id: 'amberx.skin-preview-bar', label: 'Skin preview bar', owner: SHELL, in: R.skinPreview,
    parts: parts(['previous', 'Previous skin', 'button'], ['skin', 'The skin tried on', 'text'], ['next', 'Next skin', 'button'],
      ['side', 'Light or dark', 'segmented'], ['use', 'Use this skin', 'button'], ['close', 'Close the preview', 'button']),
    meta: { selector: '[data-axf-toolbar="skin-preview"]' },
  },
  {
    map: 'toolbar', id: 'amberx.skin-preview-back', label: 'Leave the skin preview', owner: SHELL, in: R.skinPreview,
    parts: parts(['back', 'Back to desktop', 'button']),
    meta: { selector: '[data-axf-toolbar="skin-preview-back"]' },
  },
  {
    map: 'toolbar', id: 'amberx.skin-preview-sample-bar', label: 'Sample toolbar', owner: SHELL, in: R.skinPreview,
    parts: parts(['group', 'A group of choices', 'segmented'], ['button', 'A button', 'button']),
    meta: { selector: '[data-axf-toolbar="skin-preview-sample"]' },
  },

  /* ---------------- icons and badges: always assets of their own ---------------- */
  {
    map: 'icon', id: 'amberx.tile-art', label: 'App tile', owner: SHELL, in: R.desktop,
    meta: { selector: '.amberx-art', tones: ['accent', 'info', 'success', 'warning', 'danger', 'sea', 'ember', 'plum', 'system', 'offer'] },
  },
  {
    map: 'icon', id: 'amberx.glyphs', label: 'Shell glyphs', owner: SHELL, in: R.app,
    meta: { selector: '.fx-icon', glyphs: ['grid', 'home', 'settings', 'star', 'plus', 'x'] },
  },
  {
    map: 'badge', id: 'amberx.dock-dot', label: 'Open app dot', owner: SHELL, in: R.dock,
    meta: { selector: '.amberx-dock__dot' },
  },
  {
    // how many windows of one app are open, on its dock icon (desktop-dock@1: the same window more than once)
    map: 'badge', id: 'amberx.dock-count', label: 'Windows open', owner: SHELL, in: R.dock,
    meta: { selector: '.amberx-dock__count' },
  },
  {
    // a status badge of a page (a step slot): its name, what it says or what it is doing scrolling across, animated as its status
    map: 'badge', id: 'amberx.page-badge', label: 'A status badge', owner: SHELL, in: R.pluginPage,
    meta: { selector: '.fx-statusbadge', tones: ['accent', 'success', 'warning', 'danger'], anims: ['waiting', 'splitting', 'building', 'ci', 'fixing', 'merging', 'landed', 'running', 'failed'] },
  },
  {
    // a word in a pill on a page: a status, a kind. The word is always there; the tone and the animation only help
    map: 'badge', id: 'amberx.page-status', label: 'A status, in a word', owner: SHELL, in: R.pluginPage,
    meta: { selector: ':is([data-axf-page], [data-axf-page-dialog]) .fx-chip', tones: ['accent', 'success', 'warning', 'danger', 'muted'], anims: ['waiting', 'splitting', 'building', 'ci', 'fixing', 'merging', 'landed', 'running', 'failed'] },
  },
  {
    // a count beside a name: on an entry of a page's navigation, on a card
    map: 'badge', id: 'amberx.page-count', label: 'A count', owner: SHELL, in: R.pluginPage,
    meta: { selector: '[data-axf-count]' },
  },
  {
    map: 'badge', id: 'amberx.tweak-state', label: 'Where a change stands', owner: SHELL, in: R.landing,
    meta: { selector: '[data-axf-change] .fx-chip', states: ['logged', 'asked', 'running', 'ci', 'merged'] },
  },
]);

const clone = (v) => JSON.parse(JSON.stringify(v));

/** The console's assets as entries to register (fresh copies: changing one never changes this table). */
export const consoleAssetEntries = () => ENTRIES.map(clone);

/** The entry a ref names (`page:amberx.desktop`), or null. */
export function consoleAsset(ref) {
  const hit = ENTRIES.find((e) => assetRef(e.map, e.id) === ref);
  return hit ? clone(hit) : null;
}

/**
 * Register every console asset into `maps` (an asset-map@1 engine). Answers what register answered:
 * `{ ok, problems }`; nothing is registered when it is not ok.
 */
export function registerConsoleAssets(maps) {
  // the shell's own asset types (framework/schemas/asset-types.amberx.json) are in no shared registry, so their maps
  // are defined here, before anything lands in them; defining one again the same way changes nothing
  for (const map of CONSOLE_OWN_MAPS) {
    if (maps.types().some((t) => t.id === map.id)) continue;
    const r = maps.defineMap({ ...map, assetTypes: [...map.assetTypes] });
    if (!r.ok) return { ok: false, problems: r.problems };
  }
  return maps.register(consoleAssetEntries());
}

/**
 * The settings layout a settings-page asset carries (`meta.layout`), checked by the default settings interface's
 * own rules (default-settings@1): sections with ids and labels, every known key once, a left-out key put back.
 * Anything else falls back to APP_SETTINGS_LAYOUT, so a broken asset never leaves an app without its settings.
 * `known` = the setting keys a port can draw.
 */
export function settingsLayoutOf(entry, known) {
  return defaultSettingsLayoutOf(entry, known ?? DEFAULT_SETTINGS_KNOWN);
}
