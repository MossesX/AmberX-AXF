/**
 * AmberX AXF build engine — programmatic API.
 * The CLI (frame.mjs) is a thin wrapper; the same functions can be driven
 * from an HTTP API, a browser UI, an SSH session or an MCP server.
 */
import { installLibrary } from './libraries.mjs';
import { brandAssetErrors } from '../core/engines/brand-rules.mjs';
import { isScaleType, scaleErrors, scaleSchemaProperties } from '../core/engines/scale-rules.mjs';
import { isLayoutType, layoutErrors, layoutSchemaProperties } from '../core/engines/layout-rules.mjs';
import { helpErrors } from '../core/engines/help-rules.mjs';
import { navStyleErrors, navStyleSchemaProperties } from '../core/engines/navstyle-rules.mjs';
import { AGENT_CARD_TYPE, agentCardErrors, agentCardSchemaProperties } from '../core/engines/agent-card-rules.mjs';
import { CARD_TYPE, cardErrors, cardSchemaProperties } from '../core/engines/card-rules.mjs';
import { DESKTOP_WIDGET_TYPE, desktopWidgetErrors, desktopWidgetSchemaProperties } from '../core/engines/desktop-widget-rules.mjs';
import { toolbarErrors, toolbarItemSchema, toolbarSchemaProperties } from '../core/engines/toolbar-rules.mjs';
import { toolbarMigrationErrors } from '../core/engines/toolbar-migrate.mjs';
import { partsErrors as skinPartsErrors } from '../core/engines/skin-coverage.mjs';
import { skinChromeErrors } from '../core/engines/skin-rules.mjs';
import { CHROME_FIELDS, CHROME_TYPES } from '../core/engines/chrome-settings-rules.mjs';
import { DEMO_TYPES, demoAssetErrors, demoSchemaProperties } from '../core/engines/demo-rules.mjs';
import { jsonSchemas as uiReviewJsonSchemas, REGISTRY as UI_REVIEW_REGISTRY } from '../core/ui-review-schema.mjs';
import { jsonSchemas as sessionJsonSchemas, REGISTRY as SESSION_REGISTRY } from '../core/session-schema.mjs';
import { MODEL_POLICY } from '../core/model-policy.mjs';
import { SWARM, jsonSchemas as swarmJsonSchemas } from '../core/engines/swarm-rules.mjs';
import { REGISTRY as DEPLOY_LOG_REGISTRY, jsonSchemas as deployLogJsonSchemas } from '../core/deploy-log.mjs';
import { REGISTRY as HOST_SERVICES_REGISTRY, jsonSchemas as hostServicesJsonSchemas, modeJsonSchema as hostServiceModeJsonSchema } from '../core/host-services.mjs';
import { consoleControlRegistry, jsonSchemas as consoleControlJsonSchemas } from '../core/engines/console-control-rules.mjs';
import { REGISTRY as PHONE_CONNECT_REGISTRY, jsonSchemas as phoneConnectJsonSchemas } from '../core/phone-connect.mjs';
import { skinConfigSchema, skinConfigSnapshot, skinConfigTree } from '../core/engines/skin-config-rules.mjs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { applyOptions, readOptions, resolveOptions } from './build-options.mjs';
import { enforceDefaults } from './build-defaults.mjs';
import { PROJECT_MANIFEST_FILE, checkProject, requireProject } from './project.mjs';
import { writeCopies as writeChromeSettingsCopies } from './chrome-settings.mjs';
import { APP_MENU_KINDS, APP_MENU_LABELS, menuDefaultId } from '../core/engines/app-menus-rules.mjs';
import { failureMessage, loadRules, rulesFor } from '../core/framework-rules.mjs';
import { runCheck as runRuleCheck } from '../core/rules-checks.mjs';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FRAMEWORK_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

export const spec = readJson(join(FRAMEWORK_DIR, 'schemas/asset-types.json'));
/** The style targets skins and the customize engine draw with (skin-coverage@1). */
const customizeSpec = readJson(join(FRAMEWORK_DIR, 'schemas/customize.json'));
/** Port-specific asset types (android first) layered on the shared spec. They are optional slots: validation never requires them. */
const ANDROID_SPEC = join(FRAMEWORK_DIR, 'schemas/asset-types.android.json');
if (existsSync(ANDROID_SPEC)) {
  for (const [id, t] of Object.entries(readJson(ANDROID_SPEC).types)) spec.types[id] ??= { ...t, optional: true };
}
/** Asset types only the AmberX shell draws (desktop-widget first), layered the same way: validated and given a schema, never shared. */
const AMBERX_SPEC = join(FRAMEWORK_DIR, 'schemas/asset-types.amberx.json');
if (existsSync(AMBERX_SPEC)) {
  for (const [id, t] of Object.entries(readJson(AMBERX_SPEC).types)) spec.types[id] ??= { ...t, optional: true };
}
export const structure = readJson(join(FRAMEWORK_DIR, 'schemas/app-structure.json'));

/* ------------------------------------------------------------------ */
/* templates — each template dir carries a template.json describing     */
/* what to bake, where assets go and the app structure it produces      */
/* ------------------------------------------------------------------ */

export function listTemplates() {
  const dir = join(FRAMEWORK_DIR, 'templates');
  return readdirSync(dir).filter((d) => existsSync(join(dir, d, 'template.json'))).map((d) => ({ id: d, ...readJson(join(dir, d, 'template.json')) }));
}

export function templateInfo(id) {
  const file = join(FRAMEWORK_DIR, 'templates', id, 'template.json');
  if (!existsSync(file)) throw new Error(`Unknown template "${id}". Templates: ${listTemplates().map((t) => t.id).join(', ')}`);
  const t = readJson(file);
  return {
    id,
    label: t.label ?? id,
    kind: t.kind ?? 'app',
    targets: t.targets ?? ['web'],
    bake: t.bake ?? [],
    bakeInto: t.bakeInto ?? 'src/axf',
    assetsDir: t.assetsDir ?? 'src/assets',
    structure: t.structure ?? structure.entries,
    tokens: t.tokens ?? {},
    /** extra asset folders (relative to framework/) merged on top of framework/assets — port-specific types live there */
    extraAssets: t.extraAssets ?? [],
    next: t.next ?? '',
  };
}
export const defaults = readJson(join(FRAMEWORK_DIR, 'defaults.json'));
/** Non-slot defaults for every new app (framework/app-defaults.json, app-defaults@1): `hidden` = chrome hidden by default. */
export const appDefaults = (() => { const f = join(FRAMEWORK_DIR, 'app-defaults.json'); return existsSync(f) ? readJson(f) : { hidden: [] }; })();
export const FRAMEWORK_VERSION = spec.frameworkVersion;

/** Directories of the framework that the react-ts template bakes into every new app (template.json → bake). */
const BAKED = ['core', 'react', 'ui', 'schemas'];

/* ------------------------------------------------------------------ */
/* validation — mirrors core/validate.ts, driven by the same spec      */
/* ------------------------------------------------------------------ */

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

export function validateAsset(raw) {
  const errors = [];
  if (!isObj(raw)) return { ok: false, errors: ['Asset must be a JSON object'] };
  for (const k of spec.envelope.required) if (!(k in raw)) errors.push(`Missing envelope field "${k}"`);
  if (raw.$axf !== spec.envelope.frame) errors.push(`"$axf" must be "${spec.envelope.frame}"`);
  const ts = spec.types[raw.type];
  if (!ts) return { ok: false, errors: [...errors, `Unknown asset type "${raw.type}"`] };
  if (typeof raw.id !== 'string' || !new RegExp(spec.envelope.idPattern).test(raw.id)) errors.push(`"id" must match ${spec.envelope.idPattern}`);
  if (typeof raw.name !== 'string' || !raw.name.trim()) errors.push('"name" must be a non-empty string');
  if (!isObj(raw.data)) return { ok: false, errors: [...errors, '"data" must be an object'] };
  for (const k of ts.required) if (!(k in raw.data)) errors.push(`data.${k} is required for ${raw.type}`);
  for (const [k, allowed] of Object.entries(ts.enums ?? {})) {
    if (k in raw.data && !allowed.includes(raw.data[k])) errors.push(`data.${k} must be one of: ${allowed.join(', ')}`);
  }
  for (const [k, keys] of Object.entries(ts.nested ?? {})) {
    if (isObj(raw.data[k])) for (const nk of keys) if (!(nk in raw.data[k])) errors.push(`data.${k}.${nk} is required`);
  }
  if (raw.type === 'layout' && 'slots' in raw.data) errors.push(...validateSlots(raw.data.slots));
  if (raw.type === 'layout' && 'repeat' in raw.data) errors.push(...validateRepeat(raw.data.repeat));
  if (raw.type === 'app-menu' && Array.isArray(raw.data.menus)) {
    raw.data.menus.forEach((m, i) => {
      if (!isObj(m)) return;
      if ('order' in m && (typeof m.order !== 'number' || !Number.isFinite(m.order))) errors.push(`data.menus[${i}].order must be a number`);
      if ('items' in m) errors.push(...validateMenuItems(m.items, `data.menus[${i}].items`));
    });
  }
  if (raw.type === 'context-menu' && isObj(raw.data.targets)) {
    for (const [t, items] of Object.entries(raw.data.targets)) errors.push(...validateMenuItems(items, `data.targets.${t}`));
  }
  // skin@1 — mirrors skinErrors in core/engines/skin.ts (check-skin.mts keeps them equal)
  if (raw.type === 'skin') errors.push(...skinErrors(raw.data));
  // design-package@1 — mirrors designPackageErrors in core/engines/designpackage.ts (theme ids + extras slot rules)
  if (raw.type === 'design-package') {
    const ID = /^[a-z0-9][a-z0-9-]*$/;
    for (const t of DESIGN_THEMES) if (typeof raw.data[t] !== 'string' || !ID.test(raw.data[t])) errors.push(`data.${t} must be a ${t} asset id`);
    const x = raw.data.extras;
    if ('extras' in raw.data && !isObj(x)) errors.push('data.extras must be an object');
    if (isObj(x)) {
      if ('slots' in x && !isObj(x.slots)) errors.push('data.extras.slots must be an object (asset type → asset id)');
      if (isObj(x.slots)) for (const [t, id] of Object.entries(x.slots)) {
        if (DESIGN_THEMES.includes(t)) errors.push(`data.extras.slots.${t}: ${t} is one of the package's own themes`);
        else if (['uac-policy', 'design-package', 'appearance-package'].includes(t)) errors.push(`data.extras.slots.${t}: a package never sets ${t}`);
        else if (typeof id !== 'string' || !ID.test(id)) errors.push(`data.extras.slots.${t} must be an asset id`);
      }
      if ('spacing' in x && !['tight', 'compact', 'regular'].includes(x.spacing)) errors.push('data.extras.spacing must be tight, compact or regular');
    }
  }
  // style-package@1 — mirrors stylePackageErrors in core/engines/stylepackage.ts (check-style-packages.mts keeps them equal)
  if (raw.type === 'style-package') {
    const ID = /^[a-z0-9][a-z0-9-]{1,47}$/;
    const MEMBERS = spec.types['style-package']?.members ?? [];
    const d = raw.data;
    if (!isObj(d.slots)) errors.push('data.slots must be an object of control type → asset id');
    else {
      const entries = Object.entries(d.slots);
      if (!entries.length) errors.push('data.slots must name at least one control');
      for (const [t, id] of entries) {
        if (!MEMBERS.includes(t)) errors.push(`data.slots.${t}: not a style-package member (${MEMBERS.join(', ')})`);
        else if (typeof id !== 'string' || !ID.test(id)) errors.push(`data.slots.${t} must be an asset id`);
      }
    }
    if ('tone' in d && (typeof d.tone !== 'string' || !/^[a-z][a-z-]{1,23}$/.test(d.tone))) errors.push('data.tone must be one lowercase word');
  }
  // interface@1 — mirrors interfaceErrors in core/engines/interface.ts (check-interface.mts keeps them equal)
  if (raw.type === 'interface') {
    const ID = /^[a-z0-9][a-z0-9-]*$/;
    const NEVER = ['uac-policy', 'interface', 'design-package', 'appearance-package', ...DESIGN_THEMES];
    const d = raw.data;
    if (typeof d.design !== 'string' || !ID.test(d.design)) errors.push('data.design must be a design-package asset id');
    if (d.branding !== undefined && (typeof d.branding !== 'string' || !ID.test(d.branding))) errors.push('data.branding must be a branding asset id');
    if (d.slots !== undefined) {
      if (!isObj(d.slots)) errors.push('data.slots must be an object (asset type → asset id)');
      else for (const [t, v] of Object.entries(d.slots)) {
        if (NEVER.includes(t)) errors.push(`data.slots.${t}: ${DESIGN_THEMES.includes(t) ? 'the themes come from the design package' : `an interface never sets ${t}`}`);
        else if (!ID.test(t)) errors.push(`data.slots.${t}: not an asset type name`);
        else if (typeof v !== 'string' || !ID.test(v)) errors.push(`data.slots.${t} must be an asset id`);
      }
    }
    if (d.spacing !== undefined && !['tight', 'compact', 'regular'].includes(d.spacing)) errors.push('data.spacing must be tight, compact or regular');
    if (d.hidden !== undefined && (!isObj(d.hidden) || Object.values(d.hidden).some((v) => typeof v !== 'boolean'))) errors.push('data.hidden must map asset types to true / false');
    if (d.settings !== undefined && !isObj(d.settings)) errors.push('data.settings must be an object');
    if (d.tab !== undefined && (!isObj(d.tab) || typeof d.tab.label !== 'string')) errors.push('data.tab must be { label, icon? }');
  }
  // behavior-theme@1 — mirrors behaviorErrors in core/engines/behavior.ts (check-design-package.mts keeps the lists equal)
  if (raw.type === 'behavior-theme') errors.push(...behaviorErrors(raw.data));
  // typography@1 / density@1 / sizing@1: ONE validator shared with core (core/engines/scale-rules.mjs)
  errors.push(...scaleErrors(raw.type, raw.data));
  // layout tokens (every layout parameter is a token): ONE validator shared with core (core/engines/layout-rules.mjs)
  errors.push(...layoutErrors(raw.type, raw.data));
  // help@1: ONE validator shared with core (core/engines/help-rules.mjs)
  errors.push(...helpErrors(raw.type, raw.data));
  // nav-style@1: ONE validator shared with core and control@1 (core/engines/navstyle-rules.mjs)
  if (raw.type === 'nav-style') errors.push(...navStyleErrors(raw.data).map((e) => `data.${e}`));
  // agent-card@1: ONE validator shared with core (core/engines/agent-card-rules.mjs)
  errors.push(...agentCardErrors(raw.type, raw.data));
  // card@1: ONE validator shared with core (core/engines/card-rules.mjs)
  errors.push(...cardErrors(raw.type, raw.data));
  // desktop-widget@1: ONE validator shared with core (core/engines/desktop-widget-rules.mjs)
  errors.push(...desktopWidgetErrors(raw.type, raw.data));
  // page-toolbar@1: ONE validator shared with core (core/engines/toolbar-rules.mjs); both toolbar shapes
  errors.push(...toolbarErrors(raw.type, raw.data));
  // toolbar-list@1 → page-toolbar@1 (core/engines/toolbar-migrate.mjs): the migrated asset is valid and draws the same
  errors.push(...toolbarMigrationErrors(raw.type, raw.data));
  // demonstration@1 / book@1 / clip@1 / docs@1: ONE validator shared with core (core/engines/demo-rules.mjs)
  errors.push(...demoAssetErrors(raw.type, raw.data));
  // brand types (logo-mark, animated-logo, icon-pack, branding): ONE validator shared with core (core/engines/brand-rules.mjs)
  errors.push(...(brandAssetErrors(raw.type, raw.data) ?? []));
  const host = hostSpec(raw.type);
  if (host && host.field in raw.data) errors.push(...validateHostAttachments(raw.type, raw.data[host.field]));
  if (raw.type === 'uac-policy' && Array.isArray(raw.data.roles) && !raw.data.roles.some((r) => r.id === raw.data.defaultRole)) {
    errors.push('data.defaultRole must reference a role id');
  }
  return { ok: errors.length === 0, errors };
}

/* skin@1 — mirrors core/engines/skin.ts (check-skin.mts keeps the messages equal). */
const SKIN_THEMES = { layoutTheme: 'layout', colorTheme: 'color-theme', styleTheme: 'style-theme' };
const SKIN_NEVER = ['uac-policy', 'help', 'skin', 'design-package', 'interface'];
export function skinErrors(d) {
  const isO = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
  const ID = /^[a-z0-9][a-z0-9-]*$/;
  if (!isO(d)) return ['data must be an object'];
  const errors = [];
  for (const [k, t] of Object.entries(SKIN_THEMES)) if (typeof d[k] !== 'string' || !ID.test(d[k])) errors.push(`data.${k} must be a ${t} asset id`);
  if ('behaviorTheme' in d && (typeof d.behaviorTheme !== 'string' || !ID.test(d.behaviorTheme))) errors.push('data.behaviorTheme must be a behavior-theme asset id');
  if (!isO(d.assets)) errors.push('data.assets must be an object (slot → asset id)');
  else for (const [t, id] of Object.entries(d.assets)) {
    if (SKIN_NEVER.includes(t) || Object.values(SKIN_THEMES).includes(t)) errors.push(`data.assets.${t}: a skin never sets ${t} here`);
    else if (typeof id !== 'string' || !ID.test(id)) errors.push(`data.assets.${t} must be an asset id`);
  }
  if ('iconPack' in d && (typeof d.iconPack !== 'string' || !ID.test(d.iconPack))) errors.push('data.iconPack must be an icon-pack asset id');
  errors.push(...skinPartsErrors(d.parts, spec.types, customizeSpec.targets));
  if ('preview' in d && !isO(d.preview)) errors.push('data.preview must be an object');
  if ('extras' in d) {
    const x = d.extras;
    if (!isO(x)) errors.push('data.extras must be an object');
    else {
      if ('spacing' in x && !['tight', 'compact', 'regular'].includes(x.spacing)) errors.push('data.extras.spacing must be tight, compact or regular');
      if ('hidden' in x && (!isO(x.hidden) || Object.values(x.hidden).some((v) => typeof v !== 'boolean'))) errors.push('data.extras.hidden must map asset types to true / false');
      if ('settings' in x && !isO(x.settings)) errors.push('data.extras.settings must be an object');
    }
  }
  errors.push(...skinChromeErrors(d.chrome));
  return errors;
}

/* behavior-theme@1 + design-package@1 — mirrors core/engines/behavior.ts and designpackage.ts (kept equal by check-design-package.mts). */
export const DESIGN_THEMES = ['style-theme', 'color-theme', 'layout', 'behavior-theme'];
export const BEHAVIOR_ENUMS = {
  'motion.speed': ['theme', 'instant', 'fast', 'normal', 'slow', 'relaxed'],
  'motion.easing': ['standard', 'emphasized', 'linear', 'spring', 'bounce'],
  'motion.reduced': ['system', 'always', 'never'],
  'motion.entrance': ['theme', 'none', 'fade', 'rise', 'scale'],
  'motion.swatches': ['wave', 'ripple', 'pop', 'off'],
  'motion.skinSwitch': ['ripple', 'sweep', 'fade', 'off'],
  'motion.picker': ['fan', 'pop', 'off'],
  'interaction.hover': ['theme', 'none', 'tint', 'lift', 'glow', 'underline'],
  'interaction.press': ['theme', 'none', 'shrink', 'darken', 'ripple'],
  'interaction.focusRing': ['auto', 'always', 'never'],
  'interaction.cursor': ['auto', 'pointer'],
  'windows.dialogOpen': ['asset', 'none', 'fade', 'scale', 'slide-up', 'slide-down'],
  'windows.backdrop': ['asset', 'dim', 'blur', 'none'],
  'windows.popupOpen': ['asset', 'none', 'fade', 'scale', 'slide'],
  'windows.drawerOpen': ['asset', 'slide', 'fade', 'none'],
  'windows.stack': ['cascade', 'center', 'remember'],
  'windows.minimize': ['cursor', 'dock', 'none'],
  'feedback.toastPosition': ['asset', 'top', 'bottom', 'top-right', 'bottom-right', 'top-left', 'bottom-left'],
  'feedback.sound': ['off', 'subtle', 'full'],
  'feedback.vibration': ['off', 'light', 'strong'],
  'feedback.confirmDelete': ['always', 'risky', 'never'],
};
export const BEHAVIOR_RANGES = {
  'motion.animSpeed': [25, 400],
  'motion.animIntensity': [0, 100],
  'interaction.longPressMs': [250, 1500],
  'interaction.doubleTapMs': [150, 700],
  'interaction.dragThreshold': [0, 24],
  'windows.snapGrid': [0, 48],
  'feedback.toastMs': [0, 20000],
};
export const BEHAVIOR_SWITCHES = ['windows.snap', 'windows.closeOnBackdrop', 'windows.closeOnEscape', 'feedback.busyCursor'];
function behaviorErrors(data) {
  if (!isObj(data)) return ['data must be an object'];
  const errors = [];
  const grp = (g) => (isObj(data[g]) ? data[g] : {});
  for (const g of ['motion', 'interaction', 'windows', 'feedback']) if (g in data && !isObj(data[g])) errors.push(`data.${g} must be an object`);
  for (const [path, allowed] of Object.entries(BEHAVIOR_ENUMS)) {
    const [g, f] = path.split('.');
    if (f in grp(g) && !allowed.includes(grp(g)[f])) errors.push(`data.${path} must be one of ${allowed.join(', ')}`);
  }
  for (const [path, [min, max]] of Object.entries(BEHAVIOR_RANGES)) {
    const [g, f] = path.split('.');
    const v = grp(g)[f];
    if (f in grp(g) && (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max)) errors.push(`data.${path} must be a number from ${min} to ${max}`);
  }
  for (const path of BEHAVIOR_SWITCHES) {
    const [g, f] = path.split('.');
    if (f in grp(g) && typeof grp(g)[f] !== 'boolean') errors.push(`data.${path} must be true or false`);
  }
  return errors;
}

/* Menu items — mirrors validateMenuItems / parseChecked in core/engines/appmenu.ts (asset-types.json → menuItems). */
/** JSON Schema of one menu item (recursive through `items`), for the generated editor schemas. */
export function menuItemSchema() {
  return {
    type: 'object', required: ['id'],
    properties: {
      id: { type: 'string' }, label: { type: 'string' }, icon: { type: 'string' }, action: { type: 'string' }, shortcut: { type: 'string' }, requires: { type: 'string' },
      separator: { type: 'boolean' }, items: { type: 'array', items: { $ref: '#/$defs/menuItem' } },
      provider: { type: 'string', minLength: 1, description: MENU_SPEC.optional_fields.provider },
      badge: { type: 'string', minLength: 1, description: MENU_SPEC.optional_fields.badge },
      checked: { type: 'string', pattern: `^(${MENU_SPEC.checkedKinds.join('|')}):.+$`, description: MENU_SPEC.optional_fields.checked },
      order: { type: 'number', description: MENU_SPEC.optional_fields.order },
      before: { type: 'string', minLength: 1 }, after: { type: 'string', minLength: 1 },
      place: { enum: ['toolbar'], description: MENU_SPEC.optional_fields.place },
    },
  };
}
const MENU_SPEC = spec.menuItems;
export function parseChecked(binding) {
  if (typeof binding !== 'string') return null;
  const i = binding.indexOf(':');
  if (i <= 0) return null;
  const kind = binding.slice(0, i);
  const ref = binding.slice(i + 1);
  return MENU_SPEC.checkedKinds.includes(kind) && ref ? { kind, ref } : null;
}
export function validateMenuItems(items, path, depth = 0) {
  if (!Array.isArray(items)) return [`${path} must be a list of menu items`];
  const errors = [];
  items.forEach((o, i) => {
    const p = `${path}[${i}]`;
    if (!isObj(o)) { errors.push(`${p} must be a menu item object`); return; }
    for (const k of ['provider', 'badge', 'before', 'after']) if (k in o && (typeof o[k] !== 'string' || !o[k])) errors.push(`${p}.${k} must be a non-empty string`);
    if ('checked' in o && (typeof o.checked !== 'string' || !parseChecked(o.checked))) errors.push(`${p}.checked must be one of: ${MENU_SPEC.checkedKinds.map((k) => `${k}:<ref>`).join(', ')}`);
    if ('order' in o && (typeof o.order !== 'number' || !Number.isFinite(o.order))) errors.push(`${p}.order must be a number`);
    if ('place' in o && o.place !== 'toolbar') errors.push(`${p}.place must be "toolbar"`);
    if ('provider' in o && 'items' in o) errors.push(`${p} has both provider and items (a live list fills its own)`);
    if ('items' in o) {
      if (depth + 1 >= MENU_SPEC.maxDepth) errors.push(`${p}.items is deeper than ${MENU_SPEC.maxDepth} levels`);
      else errors.push(...validateMenuItems(o.items, `${p}.items`, depth + 1));
    }
  });
  return errors;
}

/* Widget hosts — mirrors hostSpec / validateHostAttachments in core/engines/widgets.ts (banner.attach, toolbar.widgets). */
const WIDGET_TYPES = Object.keys(spec.types).filter((t) => spec.types[t].widget === true);
const ATTACHABLE_TYPES = Object.keys(spec.types).filter((t) => spec.types[t].attachable === true);
export function hostSpec(type) {
  const t = spec.types[type];
  if (!t) return undefined;
  if (t.attach) return { host: type, field: 'attach', types: t.attach.types ?? ATTACHABLE_TYPES, sides: t.attach.sides ?? [] };
  if (t.widgets) return { host: type, field: 'widgets', types: WIDGET_TYPES, sides: t.widgets.sides ?? [] };
  return undefined;
}
export function validateHostAttachments(type, list) {
  const h = hostSpec(type);
  if (!h) return [];
  if (!Array.isArray(list)) return [`data.${h.field} must be a list`];
  const errors = [];
  list.forEach((a, i) => {
    const p = `data.${h.field}[${i}]`;
    if (!isObj(a)) { errors.push(`${p} must be an object {type, id, at}`); return; }
    if (typeof a.type !== 'string' || !h.types.includes(a.type)) errors.push(`${p}.type must be one of: ${h.types.join(', ')}`);
    if (typeof a.id !== 'string' || !a.id) errors.push(`${p}.id must be an asset id`);
    if (typeof a.at !== 'string' || !h.sides.includes(a.at)) errors.push(`${p}.at must be one of: ${h.sides.join(', ')}`);
    if ('order' in a && (typeof a.order !== 'number' || !Number.isFinite(a.order))) errors.push(`${p}.order must be a number`);
  });
  return errors;
}

/** Layout slot contract — mirrors validateSlots in core/validate.ts. */
export function validateSlots(slots) {
  const regions = spec.types.layout.slots.regions;
  if (!isObj(slots)) return ['data.slots must be an object'];
  const errors = [];
  for (const [r, types] of Object.entries(slots)) {
    if (!regions.includes(r)) { errors.push(`data.slots.${r} is not a layout region (one of: ${regions.join(', ')})`); continue; }
    if (!Array.isArray(types)) { errors.push(`data.slots.${r} must be a list of asset types`); continue; }
    for (const t of types) if (typeof t !== 'string' || !spec.types[t]) errors.push(`data.slots.${r} accepts unknown asset type "${String(t)}"`);
  }
  return errors;
}

/** Repeating slots (layout.repeat); same messages as validateRepeat in core/validate.ts and AssetValidator.kt. */
export function validateRepeat(repeat) {
  const { slots: { regions }, repeat: { styles, maxColumns } } = spec.types.layout;
  if (!Array.isArray(repeat)) return ['data.repeat must be a list of repeating slots'];
  const errors = [];
  const seen = new Set();
  const whole = (v, min, max = Infinity) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
  repeat.forEach((r, i) => {
    const at = `data.repeat[${i}]`;
    if (!isObj(r)) { errors.push(`${at} must be an object`); return; }
    if (typeof r.id !== 'string' || !r.id.trim()) errors.push(`${at}.id must be a non-empty string`);
    else if (seen.has(r.id)) errors.push(`${at}.id "${r.id}" is used twice`);
    else seen.add(r.id);
    if (typeof r.dataSet !== 'string' || !r.dataSet.trim()) errors.push(`${at}.dataSet must be a non-empty string`);
    if ('region' in r && !regions.includes(r.region)) errors.push(`${at}.region is not a layout region (one of: ${regions.join(', ')})`);
    if ('style' in r && !styles.includes(r.style)) errors.push(`${at}.style must be one of: ${styles.join(', ')}`);
    if ('columns' in r && !whole(r.columns, 1, maxColumns)) errors.push(`${at}.columns must be a whole number from 1 to ${maxColumns}`);
    if ('max' in r && !whole(r.max, 0)) errors.push(`${at}.max must be a whole number, 0 or more`);
    if ('fallback' in r) {
      const f = r.fallback;
      if (!isObj(f)) errors.push(`${at}.fallback must be an object`);
      else {
        if ('type' in f && (typeof f.type !== 'string' || !spec.types[f.type])) errors.push(`${at}.fallback.type is unknown asset type "${String(f.type)}"`);
        if ('id' in f && typeof f.id !== 'string') errors.push(`${at}.fallback.id must be a string`);
        if ('label' in f && typeof f.label !== 'string') errors.push(`${at}.fallback.label must be a string`);
      }
    }
  });
  return errors;
}

/** Load every *.json asset under a directory (expects <dir>/<type>/<id>.json). */
/**
 * Framework assets a new app can start from, per asset type: [{ id, name, description }]. Includes the
 * template's extra assets (e.g. android/assets for Android apps) when a template is given.
 */
export function listFrameworkAssets(template) {
  const dirs = [join(FRAMEWORK_DIR, 'assets')];
  if (template) for (const extra of templateInfo(template).extraAssets) dirs.push(join(FRAMEWORK_DIR, extra));
  const out = {};
  for (const d of dirs) for (const a of loadAssets(d)) {
    if (!a.result.ok || !a.raw) continue;
    (out[a.raw.type] ??= []).push({ id: a.raw.id, name: a.raw.name ?? a.raw.id, description: a.raw.description ?? '' });
  }
  for (const t of Object.keys(out)) out[t].sort((x, y) => x.name.localeCompare(y.name));
  return out;
}

/** Default-asset picks for `init` ({ type: id }): every pick must name an asset the new app will actually ship. */
export function checkSlotPicks(slots, template, designed = []) {
  if (!slots || typeof slots !== 'object' || Array.isArray(slots)) throw new Error('slots must be an object of { assetType: assetId }');
  const known = listFrameworkAssets(template);
  const out = {};
  for (const [type, id] of Object.entries(slots)) {
    if (id === undefined || id === null || id === '') continue;
    if (typeof id !== 'string') throw new Error(`slots.${type} must be an asset id`);
    if (!known[type] && !spec.types[type]) throw new Error(`slots: unknown asset type "${type}"`);
    if (!(known[type] ?? []).some((a) => a.id === id) && !designed.some((a) => a.type === type && a.id === id)) throw new Error(`slots: no ${type} asset "${id}"`);
    out[type] = id;
  }
  return out;
}

export function loadAssets(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const type of readdirSync(dir)) {
    const tdir = join(dir, type);
    if (!statSync(tdir).isDirectory()) continue;
    for (const f of readdirSync(tdir).filter((f) => f.endsWith('.json'))) {
      const file = join(tdir, f);
      let raw;
      try {
        raw = readJson(file);
      } catch (e) {
        out.push({ file, raw: null, result: { ok: false, errors: [`Invalid JSON: ${e.message}`] } });
        continue;
      }
      const result = validateAsset(raw);
      if (result.ok && raw.type !== type) result.errors.push(`File is in "${type}/" but declares type "${raw.type}"`);
      if (result.ok && raw.id !== basename(f, '.json')) result.errors.push(`File name should be "${raw.id}.json"`);
      result.ok = result.errors.length === 0;
      out.push({ file, raw, result });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 16);
const TEXT = /(\.(json|tsx?|jsx?|mjs|css|html|md|txt|gitignore|kts?|xml|pro|properties|toml|sh|py|ya?ml)|(^|[\\/])Dockerfile)$/;

/** Token values are free text (an app named "Notes & Todo"): escape them for the file they land in, so the generated
 * app still compiles. Android string resources: XML entities + Android's own quote rules; Kotlin/Java string literals:
 * backslash, quote and `$` (template strings); JSON is written by the engine itself, not through tokens. */
export function tokenEscaper(file) {
  if (/\.xml$/i.test(file)) return (v) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"').replace(/^@/, '\\@').replace(/^\?/, '\\?');
  if (/\.(kt|kts|java)$/i.test(file)) return (v) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$').replace(/\r?\n/g, ' ');
  return (v) => v;
}

const ktStr = (v) => tokenEscaper('x.kt')(String(v ?? ''));

function copyTemplate(src, dest, tokens) {
  for (const file of walk(src)) {
    // `src/main/kotlin/app/…` in a template lands at the app's real package path.
    // `<name>.tpl` lands as `<name>`: a template's own tests (`page.test.ts.tpl`) only run once they are in an app
    const rel = relative(src, file).replace(/\.tpl$/, '').replace(/^_(gitignore|dockerignore)$/, '.$1').replace(/^(app\/src\/main\/kotlin\/)app\//, (_, pre) => pre + (tokens.APPLICATION_ID ?? 'app').replace(/\./g, '/') + '/');
    const target = join(dest, rel);
    mkdirSync(dirname(target), { recursive: true });
    if (TEXT.test(file.replace(/\.tpl$/, '')) || basename(file).startsWith('_')) {
      let text = readFileSync(file, 'utf8');
      const esc = tokenEscaper(file);
      for (const [k, v] of Object.entries(tokens)) text = text.replaceAll(`{{${k}}}`, esc(String(v)));
      writeFileSync(target, text);
    } else cpSync(file, target);
  }
}

export const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'axf-app';

/* ------------------------------------------------------------------ */
/* init                                                                */
/* ------------------------------------------------------------------ */

/**
 * Initialize a new AmberX AXF app: copy the template, bake the framework runtime
 * and every starter asset into it, write the manifest and lock file, then
 * validate the result. Every app starts from the exact same asset set, so
 * apps left on defaults look identical.
 */
/**
 * Designed assets an app ships with (banner / toolbar designers, …): asset@1 documents written into the
 * app's own assets folder before the slot picks are checked, so a pick may name one of them. Each is validated like a
 * framework asset; ids must not collide with a framework starter of the same type.
 */
export function checkDesignedAssets(assets) {
  if (assets === undefined || assets === null) return [];
  if (!Array.isArray(assets) || assets.length > 40) throw new Error('assets must be a list of up to 40 asset@1 documents');
  const seen = new Set();
  return assets.map((raw, i) => {
    const r = validateAsset(raw);
    if (!r.ok) throw new Error(`assets[${i}]: ${r.errors.join('; ')}`);
    const key = `${raw.type}/${raw.id}`;
    if (seen.has(key)) throw new Error(`assets[${i}]: ${key} is listed twice`);
    seen.add(key);
    if (existsSync(join(FRAMEWORK_DIR, 'assets', raw.type, `${raw.id}.json`))) throw new Error(`assets[${i}]: ${key} is a framework starter; give the designed asset its own id`);
    if (JSON.stringify(raw).length > 200_000) throw new Error(`assets[${i}]: ${key} is over 200 KB`);
    return raw;
  });
}

/** The hub's https origin (http only for localhost): a plain origin, no path, no credentials. */
export function hubOrigin(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { return null; }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '10.0.2.2';
  if ((u.protocol !== 'https:' && !(local && u.protocol === 'http:')) || u.username || u.password || u.pathname !== '/' || u.search || u.hash) return null;
  return u.origin;
}

/** Developer app flag (`--developer [hub]`, manifest `developer: { hub }`): true = the default hub; a string = that hub; off = none. */
export const DEFAULT_HUB = 'https://axhub.amberxai.com';
export function resolveDeveloper(v) {
  if (v === undefined || v === null || v === false || v === 'off' || v === '') return null;
  if (v === true || v === 'on') return { hub: DEFAULT_HUB };
  const raw = typeof v === 'object' ? v.hub : v;
  const hub = hubOrigin(raw);
  if (!hub) throw new Error(`developer: the hub must be an https origin, e.g. ${DEFAULT_HUB}`);
  return { hub };
}

/** Chrome hidden by default for a new app: the request's own list when given, else framework/app-defaults.json (+ the boilerplate's). */
export function resolveHidden(hidden, bp) {
  const list = hidden !== undefined && hidden !== null ? hidden : [...(appDefaults.hidden ?? []), ...(bp?.hidden ?? [])];
  if (!Array.isArray(list) || list.some((t) => typeof t !== 'string')) throw new Error('hidden must be a list of asset types');
  for (const t of list) if (!spec.types[t]?.hideable) throw new Error(`hidden: "${t}" is not a hideable type (${Object.keys(spec.types).filter((k) => spec.types[k].hideable).join(', ')})`);
  return [...new Set(list)];
}

export function init({ dir, name = 'AXF App', id, template = 'react-ts', targets, applicationId, modules = [], boilerplate, libraries = [], options = {}, slots = {}, hidden, assets: designedAssets, developer, project = {}, log = () => {} }) {
  const dev = resolveDeveloper(developer);
  const dest = resolve(dir);
  if (existsSync(dest) && readdirSync(dest).length) throw new Error(`Target directory is not empty: ${dest}`);
  const tpl = templateInfo(template);
  const tplDir = join(FRAMEWORK_DIR, 'templates', template);
  const appId = id ?? slugify(name);
  targets ??= tpl.targets;
  const pkg = applicationId ?? `ai.amberx.axf.${appId.replace(/-/g, '')}`;
  const bp = boilerplate ? loadBoilerplate(boilerplate) : null;
  const designed = checkDesignedAssets(designedAssets);
  const hiddenSlots = resolveHidden(hidden, bp);
  const picks = checkSlotPicks(slots, template, designed);
  if (bp) { modules = [...new Set([...modules, ...(bp.modules ?? [])])]; libraries = [...(bp.libraries ?? []).map((l) => (typeof l === 'string' ? { library: l } : l)), ...libraries]; }
  const tokens = { APP_NAME: name, APP_ID: appId, APPLICATION_ID: pkg, FRAMEWORK_VERSION, AXF_MODULES: JSON.stringify(modules), ...tpl.tokens };

  log(`• copying template "${template}"`);
  copyTemplate(tplDir, dest, tokens);
  const tplJson = join(dest, 'template.json');
  if (existsSync(tplJson)) rmSync(tplJson);

  let files = {};
  if (tpl.bake.length) {
    log(`• baking framework runtime into ${tpl.bakeInto}`);
    const frameDir = join(dest, tpl.bakeInto);
    for (const part of tpl.bake) cpSync(join(FRAMEWORK_DIR, part), join(frameDir, part), { recursive: true });
    files = Object.fromEntries(walk(frameDir).map((f) => [relative(dest, f), sha(f)]));
  }

  log(`• baking starter assets into ${tpl.assetsDir}`);
  const assets = loadAssets(join(FRAMEWORK_DIR, 'assets'));
  const bad = assets.filter((a) => !a.result.ok);
  if (bad.length) throw new Error(`Framework assets failed validation:\n${bad.map((b) => `  ${b.file}: ${b.result.errors.join('; ')}`).join('\n')}`);
  cpSync(join(FRAMEWORK_DIR, 'assets'), join(dest, tpl.assetsDir), { recursive: true });
  for (const extra of tpl.extraAssets) if (existsSync(join(FRAMEWORK_DIR, extra))) cpSync(join(FRAMEWORK_DIR, extra), join(dest, tpl.assetsDir), { recursive: true });
  if (designed.length) {
    log(`• writing ${designed.length} designed asset(s)`);
    for (const a of designed) {
      const d = join(dest, tpl.assetsDir, a.type);
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, `${a.id}.json`), JSON.stringify(a, null, 2) + '\n');
    }
  }

  // Build options (--wrap-groups …): every option is written at its default unless given, so new builds
  // start from the registry defaults even when the framework's own starter assets differ.
  const buildOptions = resolveOptions(options);
  applyOptions(join(dest, tpl.assetsDir), buildOptions, log);

  // chrome-settings@1 (Brett, Nov 4 2026): every app gets its own copy of each shared chrome settings interface
  // (tab-group, toolbar, banner, nav-menu, app-menu, context-menu), following the default until edited.
  {
    const appId = id ?? (String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'app');
    const copies = writeChromeSettingsCopies(join(dest, tpl.assetsDir, 'settings'), { id: appId, name });
    log(`• writing ${copies.written.length} chrome settings interface(s) for ${appId}`);
    if (copies.bad.length) throw new Error(`chrome settings copies: ${copies.bad.join('; ')}`);
  }

  // app-menus@1: a web app ships its own locked default nav + app menu (default-<app>-nav / -appmenu), copied from
  // the shared default it would otherwise point at; the manifest names them. Android twin deferred (PORTING.md).
  const ownMenus = tpl.kind === 'web-app' ? writeOwnMenus(join(dest, tpl.assetsDir), appId, name, { ...defaults, ...(bp?.defaults ?? {}), ...picks }, log) : {};

  log('• writing axf.manifest.json');
  const manifest = {
    $axf: 'manifest@1',
    app: { id: appId, name, version: '0.1.0' },
    framework: { version: FRAMEWORK_VERSION, template },
    initializedAt: new Date().toISOString(),
    targets,
    startView: bp?.screens?.[0]?.id ?? 'home',
    defaults: { ...defaults, ...(bp?.defaults ?? {}), ...picks, ...ownMenus },
    hidden: hiddenSlots,
    ...(dev ? { developer: dev } : {}),
    options: buildOptions,
    structure: tpl.structure.map(({ path, purpose }) => ({ path, purpose })),
  };
  if (bp) manifest.boilerplate = { id: bp.id, name: bp.name, category: bp.category, screens: bp.screens, features: bp.features ?? [] };
  if (targets.includes('android')) manifest.android = { applicationId: pkg, scheme: 'axf', modules, minSdk: 26, targetSdk: 35 };
  // The build engine's default rules for apps (build-defaults@1, kind "app"): filled here, refused when a rule requires more.
  const appDefaults = enforceDefaults('app', manifest, 'axf.manifest.json');
  Object.assign(manifest, appDefaults.value);
  for (const f of appDefaults.filled) log(`  build default: ${f.field} = ${JSON.stringify(f.value)} (${f.rule})`);
  const manifestText = JSON.stringify(manifest, null, 2) + '\n';
  writeFileSync(join(dest, 'axf.manifest.json'), manifestText);
  // Android apps also carry the manifest inside the APK assets so the kernel can read it at runtime.
  if (tpl.kind === 'android-app') {
    const inApk = join(dest, dirname(tpl.assetsDir), 'axf.manifest.json');
    mkdirSync(dirname(inApk), { recursive: true });
    writeFileSync(inApk, manifestText);
  }

  if (bp) applyBoilerplate(dest, tpl, bp, log);

  // Project manifest (project-manifest@1): every template ships one; fill in this app's identity and repo.
  // The build engine never loads or compiles a project without a validated manifest.
  log(`• writing ${PROJECT_MANIFEST_FILE}`);
  writeProjectManifest(dest, { name, appId, template, targets, project });

  // Pre-build configuration: libraries chosen in the console / boilerplate are installed with their parameters.
  const installed = [];
  for (const l of libraries) {
    log(`• installing library ${l.library}`);
    installed.push(installLibrary({ dir: dest, library: l.library, params: l.params ?? {}, log }));
  }

  log('• writing axf.lock.json');
  writeFileSync(join(dest, 'axf.lock.json'), JSON.stringify({ framework: FRAMEWORK_VERSION, template, files }, null, 2) + '\n');
  if (tpl.kind !== 'android-app') mkdirSync(join(dest, 'public'), { recursive: true });

  const report = validateApp(dest);
  if (!report.ok) throw new Error(`Initialized app failed validation:\n${report.errors.join('\n')}`);
  // build rule app-defaults: a compiled app always has its landing screen and its settings interface
  const appDefs = appDefaultsReport(dest);
  if (appDefs.missing.length) throw new Error(`Initialized app is missing an app default:\n${appDefs.missing.map((x) => `  ${x.need}: ${x.message}`).join('\n')}`);
  assetConformance(dest, log);
  return { dir: dest, manifest: installed.length ? readJson(join(dest, 'axf.manifest.json')) : manifest, assets: assets.length, bakedFiles: Object.keys(files).length, libraries: installed.map((i) => ({ library: i.library, config: i.config })), report, next: tpl.next };
}

/** Writes an app's own default nav + app menu (app-menus@1) into `assetsDir`; returns `{ <type>: <own id> }`. */
function writeOwnMenus(assetsDir, appId, label, picked, log = () => {}) {
  const out = {};
  for (const [kind, type] of Object.entries(APP_MENU_KINDS)) {
    const id = menuDefaultId(appId, kind);
    const srcFile = join(assetsDir, type, `${picked[type]}.json`);
    if (!existsSync(srcFile)) throw new Error(`app-menus@1: no ${type} "${picked[type]}" to copy into ${id}`);
    const src = readJson(srcFile);
    const asset = {
      $axf: 'asset@1', type, id,
      name: `${label} ${APP_MENU_LABELS[kind]} (default)`,
      version: '1.0.0',
      description: `${label}'s own default ${APP_MENU_LABELS[kind]}, locked until another one built for ${appId} is picked (app-menus@1). Started from "${src.id}".`,
      author: src.author ?? 'AmberX AXF',
      tags: [...new Set(['default', 'app-menus@1', `app:${appId}`, ...(Array.isArray(src.tags) ? src.tags : [])])],
      data: { ...src.data, builtFor: `app:${appId}` },
    };
    // axf-data: not data (build-time generator: the new app's own menu assets)
    writeFileSync(join(assetsDir, type, `${id}.json`), JSON.stringify(asset, null, 2) + '\n');
    out[type] = id;
  }
  log(`• writing ${Object.keys(out).length} own default menu(s) (app-menus@1)`);
  return out;
}

/* ------------------------------------------------------------------ */
/* create-app: every new app is born with the app shell                */
/* ------------------------------------------------------------------ */

/**
 * The app shell every app made by `axf create-app` has (framework-rules: landing-and-settings-screens,
 * app-menu-only-what-it-needs, light-and-dark-themes, framework-default-theme, every-action-is-a-command):
 *   landing    manifest startView is a view the app registers      loading   a loading screen (src/views/Loading.tsx)
 *   settings   lib-settings installed                              appMenu   its own default app menu + nav, named in the manifest
 *   themes     the default colour theme and its light / dark pair (theme-switch) both ship
 *   commands   a voice-command registry (src/commands.ts) registered at start-up
 */
/** The template that carries the app shell (Android twin deferred: framework/spec/PORTING.md). */
export const APP_SHELL_TEMPLATE = 'react-ts';
export const APP_SHELL_NEEDS = Object.freeze(['landing', 'loading', 'settings', 'appMenu', 'themes', 'commands']);

export function appShellReport(dir) {
  const root = resolve(dir);
  const base = appDefaultsReport(root);
  if (!base.applies) return { ...base, needs: APP_SHELL_NEEDS };
  const m = readJson(join(root, 'axf.manifest.json'));
  const tpl = templateInfo(m.framework?.template ?? 'react-ts');
  if (tpl.kind !== 'web-app') return { ...base, applies: false, why: `the app shell template is web only (${tpl.kind}: Android twin deferred)`, needs: APP_SHELL_NEEDS };
  const missing = [...base.missing];
  const src = (f) => { const p = join(root, 'src', f); return existsSync(p) ? readFileSync(p, 'utf8') : ''; };
  const assets = join(root, tpl.assetsDir);
  const has = (type, id) => typeof id === 'string' && existsSync(join(assets, type, `${id}.json`));
  const d = m.defaults ?? {};
  if (!/data-axf-shell="loading"/.test(src('views/Loading.tsx')) || !/<Loading\s*\/>/.test(src('App.tsx'))) missing.push({ need: 'loading', message: 'no loading screen (src/views/Loading.tsx shown by App.tsx)' });
  for (const [kind, type] of Object.entries(APP_MENU_KINDS)) {
    const id = menuDefaultId(m.app?.id ?? '', kind);
    if (d[type] !== id || !has(type, id)) missing.push({ need: 'appMenu', message: `manifest defaults["${type}"] is not the app's own ${id}` });
  }
  const sw = has('theme-switch', d['theme-switch']) ? readJson(join(assets, 'theme-switch', `${d['theme-switch']}.json`)).data ?? {} : {};
  if (!has('color-theme', d['color-theme']) || !has('color-theme', sw.light) || !has('color-theme', sw.dark) || ![sw.light, sw.dark].includes(d['color-theme'])) missing.push({ need: 'themes', message: `default colour theme "${d['color-theme']}" has no light / dark pair (theme-switch "${d['theme-switch']}")` });
  if (!/export const commands\b/.test(src('commands.ts')) || !/registerCommands\(/.test(src('main.tsx'))) missing.push({ need: 'commands', message: 'no voice-command registry (src/commands.ts registered in main.tsx)' });
  return { ...base, missing, needs: APP_SHELL_NEEDS };
}

/** `axf create-app`: init on the app-shell template (react-ts), refused unless the new app has the whole shell. */
export function createApp(opts) {
  const template = opts.template ?? APP_SHELL_TEMPLATE;
  if (template !== APP_SHELL_TEMPLATE) throw new Error(`create-app builds from the app-shell template "${APP_SHELL_TEMPLATE}" (other templates: axf init --template ${template})`);
  const res = init({ ...opts, template });
  const shell = appShellReport(res.dir);
  if (shell.missing.length) throw new Error(`New app is missing part of the app shell:\n${shell.missing.map((x) => `  ${x.need}: ${x.message}`).join('\n')}`);
  return { ...res, shell };
}

/* ------------------------------------------------------------------ */
/* create-plugin: a new AmberX plugin (or app) from the plugin template */
/* ------------------------------------------------------------------ */

/**
 * `axf create-plugin`: a new AmberX plugin (amberx-plugin@1) from `framework/templates/amberx-plugin`. With no `app`
 * it stands as its own app on the desktop, so this is also how a new app for the desktop is made.
 *
 * What every new one is born with (Brett, Dec 31 2026), and what `pluginShapeReport` checks:
 *   manifest        plugin.json (amberx-plugin@1) whose id is the folder's name, and its code file
 *   frame           it draws no frame of its own: the window, its title bar and every dialog are the window and dialog
 *                   library's (framework/libs/windows); the manifest says what goes in the title bar (the default
 *                   banner title bar: logo and name, clock, account icon, gear) and the smallest its window may be
 *   settingsStyle   it starts with the default settings style (Agent X) or one of the seven it names, and draws no
 *                   settings screen
 *   noLevel         no setting names a level
 *   noOpensIn       no "where it opens" setting or key
 *   commands        every action is a command with spoken phrases, and the manifest's commands are the code's
 * The whole contract (framework/core/amberx-plugin-contract.ts) is held by its own test, which makes one from here.
 */
export const PLUGIN_TEMPLATE = 'amberx-plugin';
export const PLUGIN_TEMPLATE_FILE = 'plugin-template.json';
export const PLUGIN_SHAPE_NEEDS = Object.freeze(['manifest', 'frame', 'settingsStyle', 'noLevel', 'noOpensIn', 'commands']);
const PLUGIN_ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const PLUGIN_CODE_RE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
/** What reads as a frame or a settings screen of its own in a plugin's code. */
const OWN_FRAME_RE = /<dialog\b|role=["'](?:dialog|alertdialog)["']|\bwindow\.open\s*\(|\b(?:show|open)Modal\s*\(|title-?bar/i;
const OPENS_IN_RE = /^(?:opens?(?:In)?|placement|whereItOpens)$/i;
const TITLE_BAR_DEFAULT_SLOTS = Object.freeze({ left: ['logo-name'], middle: [], right: ['clock', 'account', 'gear'] });

/** The plugin template's own description: its files, its default icon and settings style, and the seven styles. */
export function pluginTemplateInfo() {
  const t = readJson(join(FRAMEWORK_DIR, 'templates', PLUGIN_TEMPLATE, PLUGIN_TEMPLATE_FILE));
  return { id: PLUGIN_TEMPLATE, ...t, settingsStyles: (t.settingsStyles ?? []).map((x) => ({ ...x })) };
}

/** The settings styles a new app or plugin picks from, the default first. */
export const settingsStyles = () => pluginTemplateInfo().settingsStyles;

/** What a plugin folder is missing of what every new one is born with (`missing` empty = all there). */
export function pluginShapeReport(dir) {
  const root = resolve(dir);
  const tpl = pluginTemplateInfo();
  const missing = [];
  const miss = (need, message) => missing.push({ need, message });
  const file = join(root, 'plugin.json');
  let m = null;
  try { m = readJson(file); } catch { /* reported below */ }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { dir: root, needs: PLUGIN_SHAPE_NEEDS, missing: [{ need: 'manifest', message: 'no plugin.json that reads as an object' }] };
  if (m.$axf !== 'amberx-plugin@1') miss('manifest', '$axf is not "amberx-plugin@1"');
  if (m.id !== basename(root)) miss('manifest', `id "${m.id}" is not the name of its folder ("${basename(root)}")`);
  const entry = typeof m.entry === 'string' ? m.entry : 'index.ts';
  const code = existsSync(join(root, entry)) ? readFileSync(join(root, entry), 'utf8') : null;
  if (code === null) miss('manifest', `its code file ${entry} is not there`);

  const files = walk(root).filter((f) => PLUGIN_CODE_RE.test(f) && !/\.test\.[a-z]+$/.test(f));
  for (const f of files) {
    const sign = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1').match(OWN_FRAME_RE);
    if (sign) miss('frame', `${relative(root, f)} draws a frame of its own (${sign[0].trim()}): the window, its title bar and every dialog come from ${tpl.frame}`);
  }
  const bar = m.titleBar;
  if (bar !== undefined && (!bar || typeof bar !== 'object' || Array.isArray(bar) || ['left', 'middle', 'right'].some((k) => bar[k] !== undefined && !Array.isArray(bar[k])))) miss('frame', 'titleBar says what goes in each slot: { left, middle, right }, each a list');
  const size = m.window?.minSize;
  if (m.window !== undefined && (!size || !['w', 'h'].some((k) => Number.isInteger(size[k])))) miss('frame', 'window.minSize is the smallest size in px: { "w": 320, "h": 240 }');

  const styles = tpl.settingsStyles.map((x) => x.id);
  if (m.settingsStyle !== undefined && !styles.includes(m.settingsStyle)) miss('settingsStyle', `settingsStyle "${m.settingsStyle}" does not exist; it is one of: ${styles.join(', ')}`);
  const commands = Array.isArray(m.commands) ? m.commands : [];
  for (const c of commands) if (/^(?:settings|preferences|options)(?:\.|$)/.test(c?.id ?? '')) miss('settingsStyle', `command "${c.id}" is a settings screen of its own: list the settings and the framework makes the page`);

  const settings = Array.isArray(m.settings) ? m.settings : [];
  for (const x of settings) if (x && typeof x === 'object' && 'level' in x) miss('noLevel', `setting "${x.key}" names a level: a new setting has none`);
  for (const k of Object.keys(m)) if (OPENS_IN_RE.test(k)) miss('noOpensIn', `"${k}": there is no setting for where it opens`);
  for (const x of settings) if (OPENS_IN_RE.test(String(x?.key ?? '').split('.').pop())) miss('noOpensIn', `setting "${x.key}": there is no setting for where it opens`);

  if (!commands.length) miss('commands', 'it has no command: every action is a command in plugin.json');
  for (const c of commands) {
    if (!Array.isArray(c?.phrases) || !c.phrases.length) miss('commands', `command "${c?.id}" has no spoken phrase`);
    if (code !== null && !new RegExp(`(?:^|[\\s{,])['"]?${String(c?.id).replace(/[.]/g, '\\.')}['"]?\\s*:`, 'm').test(code)) miss('commands', `command "${c?.id}" has nothing to run in ${entry}`);
  }
  return { dir: root, id: m.id, manifest: m, needs: PLUGIN_SHAPE_NEEDS, missing };
}

/**
 * `axf create-plugin <dir>`: the folder's name is the plugin's id. `app` = the app it belongs to (none = it stands as
 * its own app); `settingsStyle` = one of the seven (none = the default, Agent X); `icon` = a name from the framework's
 * icon name list. Refused unless the new plugin has everything `pluginShapeReport` asks for.
 */
export function createPlugin({ dir, name, app, audience, settingsStyle, icon, description, model, log = () => {} } = {}) {
  if (!dir) throw new Error('create-plugin needs the folder to make (its name is the plugin\'s id)');
  const dest = resolve(dir);
  const id = basename(dest);
  if (!PLUGIN_ID_RE.test(id) || id === 'amberx') throw new Error(`"${id}" cannot be a plugin's id: the folder's name is its id (lower case letters, digits and dashes; "amberx" is the shell's own)`);
  if (existsSync(dest) && readdirSync(dest).length) throw new Error(`Target directory is not empty: ${dest}`);
  if (app !== undefined && (!PLUGIN_ID_RE.test(String(app)) || app === id)) throw new Error(`--app is the id of the app it belongs to ("${app}" is not one)`);
  if (audience !== undefined && !['owner', 'everyone'].includes(audience)) throw new Error('--audience is owner or everyone');
  if (audience !== undefined && app !== undefined) throw new Error('a plugin of an app is for whoever its app is for: --audience is for one that stands on its own');
  const tpl = pluginTemplateInfo();
  const styles = tpl.settingsStyles.map((x) => x.id);
  const style = settingsStyle ?? tpl.settingsStyle;
  if (!styles.includes(style)) throw new Error(`Settings style "${style}" does not exist. Pick one of: ${styles.join(', ')}`);
  const label = String(name ?? id.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ')).trim();
  if (!label) throw new Error('--name is its name on screen');
  const spoken = label.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim() || id.replace(/-/g, ' ');
  const tokens = {
    PLUGIN_ID: id, PLUGIN_NAME: label, PLUGIN_SPOKEN: spoken, PLUGIN_ICON: String(icon ?? tpl.icon), SETTINGS_STYLE: style,
    PLUGIN_DESCRIPTION: String(description ?? `${label}: what it does, in one line.`),
    SETTINGS_STYLES: tpl.settingsStyles.map((x) => `- \`${x.id}\`: ${x.label}${x.id === tpl.settingsStyle ? ' (the default)' : ''}`).join('\n'),
  };
  const fill = (v) => (typeof v === 'string' ? Object.entries(tokens).reduce((t, [k, x]) => t.replaceAll(`{{${k}}}`, x), v) : Array.isArray(v) ? v.map(fill) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)])) : v);

  const tplDir = join(FRAMEWORK_DIR, 'templates', PLUGIN_TEMPLATE);
  log(`• copying template "${PLUGIN_TEMPLATE}"`);
  mkdirSync(dest, { recursive: true });
  // its page test (edit-pages@1) is not its code: it reaches the framework's core where it is now, from the new folder
  const rel = relative(dest, join(FRAMEWORK_DIR, 'core')).split(sep).join('/');
  const core = rel.startsWith('.') || rel.startsWith('/') ? rel : `./${rel}`;
  for (const f of tpl.files) {
    if (f === 'plugin.json') continue;
    // the id is a slug and the rest lands in a document, so nothing here can break the code file
    const text = readFileSync(join(tplDir, f), 'utf8');
    // `<name>.tpl` lands as `<name>`: its page test only runs once it is in the new plugin
    writeFileSync(join(dest, f.replace(/\.tpl$/, '')), /\.md$/.test(f) ? fill(text) : text.replaceAll('{{PLUGIN_ID}}', id).replaceAll('{{FRAMEWORK_CORE}}', core));
  }
  // the manifest is written as JSON, never through text tokens: a name with a quote in it stays a name
  const manifest = fill(readJson(join(tplDir, 'plugin.json')));
  const out = {};
  for (const [k, v] of Object.entries(manifest)) {
    out[k] = v;
    if (k === 'icon') { if (app !== undefined) out.app = String(app); else out.audience = audience ?? 'owner'; }
  }
  if (model) out.builtWith = { model: String(model), builtAt: new Date().toISOString().slice(0, 10) };
  writeFileSync(join(dest, 'plugin.json'), JSON.stringify(out, null, 2) + '\n'); // axf-data: not data (a new plugin's manifest, made once from the template)

  const shape = pluginShapeReport(dest);
  if (shape.missing.length) throw new Error(`New plugin is missing part of what every plugin is born with:\n${shape.missing.map((x) => `  ${x.need}: ${x.message}`).join('\n')}`);
  log(`• ${id}: no frame of its own (${tpl.frame}), the default title bar, settings style "${style}"`);
  return { dir: dest, id, manifest: out, shape, settingsStyle: style, settingsStyles: tpl.settingsStyles, next: tpl.next };
}

/* ------------------------------------------------------------------ */
/* framework rules on one app (framework-rules@1)                       */
/* ------------------------------------------------------------------ */

const runCheck = (script, dir) => {
  const r = spawnSync(process.execPath, [join(FRAMEWORK_DIR, script), dir], { encoding: 'utf8' });
  return r.status === 0 ? [] : [(r.stdout || r.stderr || `${script} failed`).trim().split('\n').filter((l) => /\S/.test(l)).slice(0, 6).join('\n    ')];
};
const shellMissing = (shell, ...needs) => shell.missing.filter((x) => needs.includes(x.need)).map((x) => `${x.need}: ${x.message}`);
/** The app's own files (relative paths), without what is baked or built into it (src/axf, node_modules, dist, build). */
const appFiles = (root, rel = '') => readdirSync(join(root, rel), { withFileTypes: true }).flatMap((e) => {
  const p = rel ? `${rel}/${e.name}` : e.name;
  if (e.isDirectory()) return /^(node_modules|dist|build|\.git)$/.test(e.name) || p === 'src/axf' ? [] : appFiles(root, p);
  return e.isFile() ? [p] : [];
});

/**
 * What each framework rule (framework/schemas/framework-rules.json, by id) checks on ONE app folder: the repo-wide CI
 * checks a rule names scan the repo; these answer the same question for an app made by `axf create-app` anywhere.
 * Each probe returns its findings ([] = kept). A rule without a probe here is not checked on an app (open list).
 */
export const APP_RULE_PROBES = Object.freeze({
  'framework-engines-only': ({ root }) => runCheck('cli/check-controls.mjs', join(root, 'src')),
  'token-driven-styling': ({ root }) => runCheck('cli/check-theme.mjs', root),
  'light-and-dark-themes': ({ shell }) => shellMissing(shell, 'themes'),
  'framework-default-theme': ({ manifest }) => {
    const d = manifest.defaults ?? {};
    return ['color-theme', 'theme-switch'].filter((t) => d[t] !== defaults[t]).map((t) => `manifest defaults["${t}"] is "${d[t]}", not the framework default "${defaults[t]}"`);
  },
  'landing-and-settings-screens': ({ shell }) => shellMissing(shell, 'landing', 'loading', 'settings'),
  'app-menu-only-what-it-needs': ({ shell }) => shellMissing(shell, 'appMenu'),
  'every-action-is-a-command': ({ root, shell }) => {
    const out = shellMissing(shell, 'commands');
    const read = (f) => { const p = join(root, 'src', f); return existsSync(p) ? readFileSync(p, 'utf8') : ''; };
    const cmds = new Set([...read('commands.ts').matchAll(/\baction:\s*['"]([^'"]+)['"]/g)].map((m) => m[1]));
    for (const m of read('actions.ts').matchAll(/\bon\(\s*['"]([^'"]+)['"]/g))
      if (!cmds.has(m[1])) out.push(`action "${m[1]}" (src/actions.ts) has no command in src/commands.ts`);
    return out;
  },
  'own-dropdowns-and-popups': ({ root }) => {
    const files = appFiles(root).sort();
    const tree = { files, read: (p) => { try { return readFileSync(join(root, p), 'utf8'); } catch { return ''; } }, changed: null, changedHow: '', ci: [], inCi: false, base: () => null };
    const r = runRuleCheck('rule-own-pickers', { tree, rows: [{ id: 'own-dropdowns-and-popups', state: 'on' }] });
    return r.findings.map((f) => `${f.where}${f.line ? `:${f.line}` : ''}: ${f.what}`);
  },
  // edit-pages@1: the app's screen is a page@1 document (src/page.ts) whose every block has an id and a name; the
  // full check (each draw through editPageProblems) is the app's own src/page.test.ts, this reads the source only
  'every-screen-editable': ({ root, manifest }) => {
    const p = join(root, 'src', 'page.ts');
    if (!existsSync(p)) return ['src/page.ts is missing: the app\'s screen is not a page@1 document, so edit mode has nothing to pick (start from `axf create-app`)'];
    const out = pageSourceProblems(readFileSync(p, 'utf8')).map((m) => `src/page.ts:${m}`);
    const fixed = manifest.edit?.fixed;
    if (fixed !== undefined && !Array.isArray(fixed)) out.push('axf.manifest.json edit.fixed is not a list of { piece, reason }');
    for (const [i, f] of (Array.isArray(fixed) ? fixed : []).entries())
      if (typeof f?.piece !== 'string' || !f.piece.trim() || typeof f?.reason !== 'string' || !f.reason.trim()) out.push(`axf.manifest.json edit.fixed[${i}] needs a piece (its id) and a reason`);
    return out;
  },
});

/**
 * Every object literal in a page's source that has a `kind` (a block) but no `id`, or no name (`title` or `label`):
 * "<line>: a <kind> block has no id". Reads the source as text (strings, template literals and comments skipped);
 * an object with a spread (`...x`) may get its keys from it and is left alone.
 */
function pageSourceProblems(src) {
  const out = [];
  const stack = [];
  const lineAt = (i) => src.slice(0, i).split('\n').length;
  const top = () => stack[stack.length - 1];
  const endSeg = () => { const o = top(); if (o && o.type === '{') { o.segs.push(o.cur.trim()); o.cur = ''; } };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const o = top();
    const put = (t) => { if (o && o.type === '{') o.cur += t; };
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i < 0) break; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2) + 1; if (i <= 0) break; continue; }
    if (c === '\'' || c === '"' || c === '`') {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
      put(src.slice(i, j + 1)); i = j; continue;
    }
    if (c === '{' || c === '[' || c === '(') {
      put('_');
      stack.push({ type: c, start: i, segs: [], cur: '' });
      continue;
    }
    if (c === '}' || c === ']' || c === ')') {
      const done = stack.pop();
      if (done?.type === '{') {
        done.segs.push(done.cur.trim());
        const keys = new Set(); let spread = false;
        for (const s of done.segs) {
          if (s.startsWith('...')) spread = true;
          const m = /^([A-Za-z_$][\w$]*)\s*(:|$)/.exec(s) || /^['"]([\w$-]+)['"]\s*:/.exec(s);
          if (m) keys.add(m[1]);
        }
        const kind = done.segs.map((s) => /^kind\s*:\s*['"]([^'"]+)['"]/.exec(s)).find(Boolean);
        if (kind && !spread) {
          if (!keys.has('id')) out.push(`${lineAt(done.start)}: a ${kind[1]} block has no id`);
          if (!keys.has('title') && !keys.has('label')) out.push(`${lineAt(done.start)}: a ${kind[1]} block has no name (title or label)`);
        }
      }
      continue;
    }
    if (c === ',' && o && o.type === '{') { endSeg(); continue; }
    put(c);
  }
  return out;
}

/**
 * Every framework rule that is on and covers an app (scopes all / ui / app) and has an app probe, run on `dir`:
 * { applies, rules: [{ rule, n, title, ok, findings, message? }], broken: [...], ok }. `doc` = a rules document
 * (default: the file), so a rule switched off is not enforced. `message` is failureMessage's plain words.
 */
export function appRulesReport(dir, { doc = loadRules() } = {}) {
  const root = resolve(dir);
  const shell = appShellReport(root);
  if (!shell.applies) return { dir: root, applies: false, why: shell.why, rules: [], broken: [], ok: true };
  const manifest = readJson(join(root, 'axf.manifest.json'));
  const ctx = { root, shell, manifest };
  const rules = rulesFor(doc, ['ui', 'app']).filter((r) => APP_RULE_PROBES[r.id]).map((r) => {
    const findings = APP_RULE_PROBES[r.id](ctx);
    const item = { rule: r.id, n: r.n, title: r.title, text: r.text, check: `app-rules:${r.id}`, what: 'on this app', run: `node framework/cli/axf.mjs app-rules ${dir}` };
    return { rule: r.id, n: r.n, title: r.title, ok: !findings.length, findings, ...(findings.length ? { message: failureMessage(item, findings.join('; ')) } : {}) };
  });
  const broken = rules.filter((r) => !r.ok);
  return { dir: root, applies: true, app: manifest.app?.id ?? '', rules, broken, ok: !broken.length };
}

/**
 * Asset conformance gate (Brett, Oct 31 2026; shared rule "Handwritten code conforms to the asset system"): what the
 * build system generates (templates, boilerplates, library templates) is never handwritten by default, so it must take
 * every look value from the asset tokens. Runs check-theme.mjs on the generated code (its baked src/axf is skipped)
 * and refuses to finish on any finding (file:line + the token to use). AXF_SKIP_CONFORM=1 skips it (tests only).
 */
export function assetConformance(dest, log = () => {}) {
  if (process.env.AXF_SKIP_CONFORM === '1') return;
  log('• checking asset conformance (check-theme)');
  const r = spawnSync(process.execPath, [join(FRAMEWORK_DIR, 'cli/check-theme.mjs'), dest], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`Generated code does not conform to the asset system:\n${(r.stdout || r.stderr || '').trim()}`);
}

/** Where `dir` sits inside a git repo whose root has a project manifest: { repo: "owner/name", path }. */
function enclosingRepo(dir) {
  let d = dirname(dir);
  while (d !== dirname(d)) {
    const f = join(d, PROJECT_MANIFEST_FILE);
    if (existsSync(f) && existsSync(join(d, '.git'))) {
      try { const m = readJson(f); if (m.repo?.owner && m.repo?.name) return { repo: `${m.repo.owner}/${m.repo.name}`, path: relative(d, dir).split('\\').join('/') }; } catch { /* not readable */ }
    }
    d = dirname(d);
  }
  return null;
}

/**
 * Fills in the template's project.manifest.json (or writes one when a template has none). `project` overrides:
 * { name, displayName, description, kind, owner, repoName, repoExists, visibility, shared, platforms }.
 */
export function writeProjectManifest(dest, { name, appId, template, targets = [], project = {} }) {
  const file = join(dest, PROJECT_MANIFEST_FILE);
  const m = existsSync(file) ? readJson(file) : { $manifest: 'project-manifest@1', kind: 'app', status: 'active', version: '0.1.0', framework: { relation: 'built-on' }, repo: { host: 'github' }, data: { shared: [] } };
  const owner = project.owner ?? m.repo?.owner ?? 'MossesX';
  const repoName = project.repoName ?? appId;
  const exists = project.repoExists ?? false;
  const inside = enclosingRepo(dest);
  m.name = project.name ?? appId;
  m.displayName = project.displayName ?? name;
  m.description = project.description ?? m.description ?? '';
  if (project.kind) m.kind = project.kind;
  m.platforms = project.platforms ?? (targets.length ? targets.filter((t) => ['web', 'android', 'desktop', 'server', 'python', 'ios', 'cli'].includes(t)) : m.platforms);
  m.framework = { ...m.framework, relation: m.framework?.relation ?? 'built-on', version: FRAMEWORK_VERSION, template, appManifest: 'axf.manifest.json' };
  m.repo = { ...m.repo, host: m.repo?.host ?? 'github', owner, name: repoName, exists, visibility: project.visibility ?? m.repo?.visibility ?? 'private', ...(exists ? { url: `https://github.com/${owner}/${repoName}`, defaultBranch: 'main' } : {}) };
  if (!exists && m.repo.url) delete m.repo.url;
  m.location = inside ?? { repo: `${owner}/${repoName}`, path: '.' };
  m.data = { shared: project.shared ?? m.data?.shared ?? [] };
  m.owners = m.owners?.length ? m.owners : [owner];
  m.created = new Date().toISOString().slice(0, 10);
  writeFileSync(file, JSON.stringify(m, null, 2) + '\n');
  return m;
}

/* ------------------------------------------------------------------ */
/* build options on an existing app (axf options)                      */
/* ------------------------------------------------------------------ */

/**
 * Read or change build options on an existing app (or the framework's own assets with framework: true).
 * Writes the tokens into the app's assets and records the values in axf.manifest.json.
 */
export function appOptions({ dir = '.', framework = false, options = {}, log = () => {} } = {}) {
  requireProject(framework ? join(FRAMEWORK_DIR, '..') : dir, 'changed');
  const dirs = framework ? [join(FRAMEWORK_DIR, 'assets')] : [join(resolve(dir), appTemplate(resolve(dir)).assetsDir)];
  if (!framework && !existsSync(dirs[0])) throw new Error(`No AXF assets at ${dirs[0]} — is ${dir} an AXF app?`);
  const changed = [];
  for (const d of dirs) changed.push(...applyOptions(d, options, log));
  const values = readOptions(dirs[0]);
  if (!framework && Object.keys(options).length) {
    const root = resolve(dir);
    for (const mPath of [join(root, 'axf.manifest.json'), join(root, dirname(appTemplate(root).assetsDir), 'axf.manifest.json')]) {
      if (!existsSync(mPath)) continue;
      const m = readJson(mPath);
      m.options = { ...(m.options ?? {}), ...values };
      writeFileSync(mPath, JSON.stringify(m, null, 2) + '\n');
    }
  }
  return { options: values, changed: changed.map((f) => relative(framework ? FRAMEWORK_DIR : resolve(dir), f)) };
}

/* ------------------------------------------------------------------ */
/* validate                                                            */
/* ------------------------------------------------------------------ */

/** `app/src/main/kotlin/app/…` placeholder paths → the app's real package path (Android apps). */
export function pkgPath(root, p) {
  const mPath = join(root, 'axf.manifest.json');
  const pkg = existsSync(mPath) ? readJson(mPath).android?.applicationId : null;
  return pkg ? p.replace(/^app\/src\/main\/kotlin\/app(\/|$)/, `app/src/main/kotlin/${pkg.replace(/\./g, '/')}$1`) : p;
}

export function appTemplate(root) {
  const mPath = join(root, 'axf.manifest.json');
  const id = existsSync(mPath) ? readJson(mPath).framework?.template : undefined;
  try { return templateInfo(id ?? 'react-ts'); } catch { return templateInfo('react-ts'); }
}

/** Every folder an app registers assets from: the baked shared set, its own, its overrides (those that exist). */
export function appAssetDirs(root, tpl = appTemplate(root)) {
  const base = dirname(tpl.assetsDir);
  return [join(root, base, 'axf/assets'), join(root, tpl.assetsDir), join(root, base, 'assets-overrides')].filter((d, i) => i === 1 || existsSync(d));
}

export function validateApp(dir) {
  const root = resolve(dir);
  const errors = [];
  const warnings = [];
  // The build rule: a project is only loaded or compiled with a validated manifest.
  const project = checkProject(root);
  for (const e of project.validation.errors) errors.push(`${PROJECT_MANIFEST_FILE}: ${e.message} [${e.rule}]`);
  for (const w of project.validation.warnings) warnings.push(`${PROJECT_MANIFEST_FILE}: ${w.message} [${w.rule}]`);
  const tpl = appTemplate(root);
  for (const e of tpl.structure) {
    const p = join(root, pkgPath(root, e.path));
    // Android sources may sit in the package folder (what init writes) or in the template's plain `app/` folder
    // (apps made before init mapped it, e.g. the Android console): either is the same file.
    if (!existsSync(p) && !existsSync(join(root, e.path))) (e.required ? errors : warnings).push(`missing ${e.kind} ${relative(root, p)}`);
  }
  // An app that ships the shared set (framework/cli/shared-assets.mjs) has it baked at src/axf/assets, its own assets in
  // src/assets and the shared ids it tunes in src/assets-overrides: together they are what it registers.
  const assets = appAssetDirs(root, tpl).flatMap((d) => loadAssets(d));
  for (const a of assets) if (!a.result.ok) errors.push(`${relative(root, a.file)}: ${a.result.errors.join('; ')}`);
  const byType = {};
  for (const a of assets) if (a.result.ok) (byType[a.raw.type] ??= new Set()).add(a.raw.id);
  for (const [t, ts] of Object.entries(spec.types)) if (!ts.optional && !byType[t]?.size) errors.push(`slot "${t}" has no assets`);

  const mPath = join(root, 'axf.manifest.json');
  if (existsSync(mPath)) {
    const m = readJson(mPath);
    for (const [t, id] of Object.entries(m.defaults ?? {})) {
      if (!byType[t]?.has(id)) errors.push(`manifest default ${t} → "${id}" does not exist`);
    }
    if (m.hidden !== undefined && (!Array.isArray(m.hidden) || m.hidden.some((t) => typeof t !== 'string'))) errors.push('manifest "hidden" must be a list of asset types');
    for (const t of Array.isArray(m.hidden) ? m.hidden : []) if (!spec.types[t]?.hideable) errors.push(`manifest hidden "${t}" is not a hideable type`);
    if (m.developer !== undefined && (typeof m.developer !== 'object' || m.developer === null || !hubOrigin(m.developer.hub))) errors.push('manifest "developer" must be { hub: "https://…" } (a plain https origin)');
    if (m.framework?.version !== FRAMEWORK_VERSION) warnings.push(`app targets framework ${m.framework?.version}, engine is ${FRAMEWORK_VERSION}`);
  }
  const lPath = join(root, 'axf.lock.json');
  if (existsSync(lPath)) {
    const lock = readJson(lPath);
    for (const [rel, hash] of Object.entries(lock.files ?? {})) {
      const p = join(root, rel);
      if (!existsSync(p)) errors.push(`baked file removed: ${rel}`);
      else if (sha(p) !== hash) warnings.push(`baked file modified: ${rel}`);
    }
  }
  return { ok: errors.length === 0, errors, warnings, assets: assets.length, project: project.manifest?.name ?? null };
}

/* ------------------------------------------------------------------ */
/* app defaults: landing screen + settings interface                   */
/* ------------------------------------------------------------------ */

/**
 * Every app the build engine compiles gets a landing screen and a settings interface (build rule app-defaults).
 * Read from the app itself, never from what a session says it did:
 *   landing   manifest `startView` names a view the app registers (its own sources, or a screen its boilerplate made)
 *   settings  web apps install lib-settings (`axf/libs/settings`); Android apps register `SettingsModule(...)`
 * Apps on a template the engine doesn't own (e.g. android-webview-shell, which wraps another app) are not compiled by
 * it: `applies: false` with the reason.
 */
export const APP_DEFAULT_NEEDS = Object.freeze(['landing', 'settings']);
const SOURCE_EXT = /\.(tsx?|jsx?|mjs|kt)$/;
function appSources(root, kind) {
  const base = kind === 'android-app' ? join(root, 'app/src/main/kotlin') : join(root, 'src');
  if (!existsSync(base)) return [];
  const baked = join(root, 'src/axf');
  const out = [];
  const visit = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'build' && p !== baked) visit(p); }
      else if (SOURCE_EXT.test(e.name)) out.push(p);
    }
  };
  visit(base);
  return out;
}
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function appDefaultsReport(dir) {
  const root = resolve(dir);
  const mPath = join(root, 'axf.manifest.json');
  if (!existsSync(mPath)) return { dir: root, applies: false, why: 'no axf.manifest.json', missing: [] };
  const m = readJson(mPath);
  const template = m.framework?.template ?? 'react-ts';
  let tpl;
  try { tpl = templateInfo(template); } catch { return { dir: root, app: m.app?.id ?? '', template, applies: false, why: `template "${template}" is not one the build engine compiles`, missing: [] }; }
  if (tpl.kind !== 'web-app' && tpl.kind !== 'android-app') return { dir: root, app: m.app?.id ?? '', template, applies: false, why: `template kind ${tpl.kind} is not an app`, missing: [] };
  const text = appSources(root, tpl.kind).map((f) => readFileSync(f, 'utf8')).join('\n');
  const missing = [];
  const start = typeof m.startView === 'string' ? m.startView.trim() : '';
  if (!start) missing.push({ need: 'landing', message: 'axf.manifest.json has no startView (the landing screen)' });
  else {
    const screens = (m.boilerplate?.screens ?? []).map((s) => s?.id);
    const inSource = new RegExp(`['"\`]${reEsc(start)}['"\`]|(^|[\\s{,])${reEsc(start)}\\s*:`, 'm').test(text);
    if (!inSource && !screens.includes(start)) missing.push({ need: 'landing', message: `startView "${start}" is not a view the app registers` });
  }
  const settings = tpl.kind === 'android-app' ? /\bSettingsModule\s*\(/ : /axf\/libs\/settings['"]/;
  if (!settings.test(text)) missing.push({ need: 'settings', message: tpl.kind === 'android-app' ? 'the app does not register SettingsModule (lib-settings)' : 'the app does not install lib-settings (axf/libs/settings)' });
  return { dir: root, app: m.app?.id ?? '', template, applies: true, missing };
}

/* ------------------------------------------------------------------ */
/* new-asset & schemas                                                 */
/* ------------------------------------------------------------------ */

export function newAsset({ dir, type, id, from, name }) {
  if (!spec.types[type]) throw new Error(`Unknown type "${type}". Types: ${Object.keys(spec.types).join(', ')}`);
  const root = resolve(dir);
  if (existsSync(join(root, 'axf.manifest.json'))) requireProject(root, 'changed');
  const assetsDir = existsSync(join(root, 'axf.manifest.json')) ? join(root, appTemplate(root).assetsDir) : join(root, 'src/assets');
  const source = from ? join(assetsDir, type, `${from}.json`) : null;
  const base = source && existsSync(source) ? readJson(source) : loadAssets(assetsDir).find((a) => a.raw?.type === type)?.raw;
  if (!base) throw new Error(`No ${type} asset to start from.`);
  const asset = { ...base, id, name: name ?? id.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()), version: '0.1.0', author: undefined };
  const r = validateAsset(asset);
  if (!r.ok) throw new Error(r.errors.join('; '));
  const target = join(assetsDir, type, `${id}.json`);
  if (existsSync(target)) throw new Error(`${relative(process.cwd(), target)} already exists`);
  writeFileSync(target, JSON.stringify(asset, null, 2) + '\n');
  return target;
}

/** skin@1 properties beyond the required list: the colour pair (skin-modes@1), behaviourTheme, and the chrome block (chrome-settings@1 kinds). */
function skinSchemaProperties() {
  const id = { type: 'string', pattern: '^[a-z0-9][a-z0-9-]*$' };
  const fields = Object.fromEntries(CHROME_TYPES.map((kind) => [kind, { type: 'object', description: `${kind} under this skin: the settings interface its dialog renders through (axf.chrome.settings.${kind}) and field overrides per instance (axf.chrome.${kind}.<instance>, this kind's chrome-settings@1 fields only).`, properties: { interface: id, instances: { type: 'object', additionalProperties: { type: 'object', properties: Object.fromEntries((CHROME_FIELDS[kind] ?? []).map((f) => [f.key, f.kind === 'toggle' ? { type: 'boolean' } : f.kind === 'number' ? { type: 'number', ...(f.min !== undefined ? { minimum: f.min } : {}), ...(f.max !== undefined ? { maximum: f.max } : {}) } : Array.isArray(f.options) ? { enum: f.options } : {}])) } } }, additionalProperties: false }]));
  return {
    colorThemes: { type: 'object', description: "The skin's light and dark colour themes (skin-modes@1); colorTheme is one of the two.", required: ['light', 'dark'], properties: { light: id, dark: id } },
    behaviorTheme: id,
    chrome: { type: 'object', description: 'Chrome settings the skin puts in force per chrome-settings@1 kind; lands in the composed look\'s settings after extras.settings.', properties: fields, additionalProperties: false },
  };
}

/** Emit JSON Schema files (for editor autocompletion) from the type spec. */
export function writeSchemas(outDir = join(FRAMEWORK_DIR, 'schemas/json')) {
  mkdirSync(outDir, { recursive: true });
  const written = [];
  for (const [type, ts] of Object.entries(spec.types)) {
    const props = Object.fromEntries(ts.required.map((k) => [k, ts.enums?.[k] ? { enum: ts.enums[k] } : ts.nested?.[k] ? { type: 'object', required: ts.nested[k] } : {}]));
    // Menu items (asset-types.json → menuItems): a recursive definition for editors, where menu items appear.
    const menuItem = { $ref: '#/$defs/menuItem' };
    if (type === 'app-menu') props.menus = { type: 'array', items: { type: 'object', required: ['id', 'label', 'items'], properties: { id: { type: 'string' }, label: { type: 'string' }, order: { type: 'number' }, items: { type: 'array', items: menuItem } } } };
    if (type === 'context-menu') props.targets = { type: 'object', required: ts.nested?.targets ?? [], additionalProperties: { type: 'array', items: menuItem } };
    // scale assets (typography, density, sizing): every group optional, fields typed + ranged from the shared registry
    if (isScaleType(type)) Object.assign(props, scaleSchemaProperties(type));
    if (type === 'nav-style') Object.assign(props, navStyleSchemaProperties());
    // layout: every token field typed + ranged from the shared registry (the required list stays the grid)
    if (isLayoutType(type)) Object.assign(props, layoutSchemaProperties());
    if (type === AGENT_CARD_TYPE) Object.assign(props, agentCardSchemaProperties());
    if (type === CARD_TYPE) Object.assign(props, cardSchemaProperties());
    if (type === DESKTOP_WIDGET_TYPE) Object.assign(props, desktopWidgetSchemaProperties());
    // page-toolbar@1: scope, groups (items through $defs.toolbarItem) and overflow
    if (type === 'toolbar') Object.assign(props, toolbarSchemaProperties());
    if (DEMO_TYPES.includes(type)) Object.assign(props, demoSchemaProperties(type));
    // skin@1: the light / dark pair every skin ships (skin-modes@1), the behaviour section, the chrome block (chrome-settings@1 kinds)
    const required = type === 'skin' ? [...ts.required, 'colorThemes'] : ts.required;
    if (type === 'skin') Object.assign(props, skinSchemaProperties());
    const $defs = type === 'app-menu' || type === 'context-menu' ? { menuItem: menuItemSchema() } : type === 'toolbar' ? { toolbarItem: toolbarItemSchema() } : undefined;
    const schema = {
      ...($defs ? { $defs } : {}),
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      $id: `axf/${type}.schema.json`,
      title: `AmberX AXF ${ts.label} asset`,
      type: 'object',
      required: spec.envelope.required,
      properties: {
        $axf: { const: spec.envelope.frame },
        type: { const: type },
        id: { type: 'string', pattern: spec.envelope.idPattern },
        name: { type: 'string', minLength: 1 },
        version: { type: 'string' },
        description: { type: 'string' },
        data: { type: 'object', required, properties: props },
      },
    };
    const f = join(outDir, `${type}.schema.json`);
    writeFileSync(f, JSON.stringify(schema, null, 2) + '\n');
    written.push(f);
  }
  // ui-review-item@1 / ui-review-group@1: JSON Schemas + the registry snapshot the Python server reads
  for (const [n, schema] of Object.entries(uiReviewJsonSchemas())) { const f = join(outDir, n); writeFileSync(f, JSON.stringify(schema, null, 2) + '\n'); written.push(f); }
  const reg = join(FRAMEWORK_DIR, 'schemas/ui-review.json');
  writeFileSync(reg, JSON.stringify(UI_REVIEW_REGISTRY, null, 2) + '\n'); written.push(reg);
  // session@1 (Chat viewer): JSON Schema + the registry snapshot (redaction patterns included) the Python server reads
  for (const [n, schema] of Object.entries(sessionJsonSchemas())) { const f = join(outDir, n); writeFileSync(f, JSON.stringify(schema, null, 2) + '\n'); written.push(f); }
  const sreg = join(FRAMEWORK_DIR, 'schemas/session.json');
  writeFileSync(sreg, JSON.stringify(SESSION_REGISTRY, null, 2) + '\n'); written.push(sreg);
  // model-policy@1: which models work may run on (Opus or Fable, never Sonnet), the snapshot Python readers use
  const mreg = join(FRAMEWORK_DIR, 'schemas/model-policy.json');
  writeFileSync(mreg, JSON.stringify(MODEL_POLICY, null, 2) + '\n'); written.push(mreg);
  // agent swarm contracts (agent@1 … swarm-run@1): JSON Schemas + the registry snapshot (core/engines/swarm-rules.mjs)
  for (const [n, schema] of Object.entries(swarmJsonSchemas())) { const f = join(outDir, n); writeFileSync(f, JSON.stringify(schema, null, 2) + '\n'); written.push(f); }
  const swreg = join(FRAMEWORK_DIR, 'schemas/swarm.json');
  writeFileSync(swreg, JSON.stringify(SWARM, null, 2) + '\n'); written.push(swreg);
  // deploy-log@1: JSON Schemas + the registry snapshot Python readers use
  for (const [n, schema] of Object.entries(deployLogJsonSchemas())) { const f = join(outDir, n); writeFileSync(f, JSON.stringify(schema, null, 2) + '\n'); written.push(f); }
  const dreg = join(FRAMEWORK_DIR, 'schemas/deploy-log.json'); writeFileSync(dreg, JSON.stringify(DEPLOY_LOG_REGISTRY, null, 2) + '\n'); written.push(dreg);
  // host-services@1: the console's server-side parts as systemd services on the VPS host (host-service@1 manifest, host-service-state@1, host-error@1) + the registry snapshot
  // axf-data: not data (build-time generator: the JSON Schemas)
  for (const [n, schema] of Object.entries(hostServicesJsonSchemas())) { const f = join(outDir, n); writeFileSync(f, JSON.stringify(schema, null, 2) + '\n'); written.push(f); }
  // axf-data: not data (build-time generator: the registry snapshot)
  const hsreg = join(FRAMEWORK_DIR, 'schemas/host-service.json'); writeFileSync(hsreg, JSON.stringify(HOST_SERVICES_REGISTRY, null, 2) + '\n'); written.push(hsreg);
  // host-service-mode@1: the mode file (container / shadow / host per service) the console and every host runner read before a tick
  // axf-data: not data (build-time generator: the mode file schema)
  const hsmode = join(FRAMEWORK_DIR, 'schemas/host-service-mode.json'); writeFileSync(hsmode, JSON.stringify(hostServiceModeJsonSchema(), null, 2) + '\n'); written.push(hsmode);
  // console-control@1: one address + ten verbs for everything the console shows (address, command, result, targets) + the registry snapshot
  for (const [n, schema] of Object.entries(consoleControlJsonSchemas())) { const f = join(outDir, n); writeFileSync(f, JSON.stringify(schema, null, 2) + '\n'); written.push(f); }
  const ccreg = join(FRAMEWORK_DIR, 'schemas/console-control.json'); writeFileSync(ccreg, JSON.stringify(consoleControlRegistry(), null, 2) + '\n'); written.push(ccreg);
  // phone-connect@1: the phone as a paired device (phone-device, phone-pairing, phone-command, phone-result) + the registry snapshot the plugin's Python server reads
  for (const [n, schema] of Object.entries(phoneConnectJsonSchemas())) { const f = join(outDir, n); writeFileSync(f, JSON.stringify(schema, null, 2) + '\n'); written.push(f); }
  const pcreg = join(FRAMEWORK_DIR, 'schemas/phone-connect.json'); writeFileSync(pcreg, JSON.stringify(PHONE_CONNECT_REGISTRY, null, 2) + '\n'); written.push(pcreg);
  // skin-config@1: what the AI may change when it makes a skin. The tree comes from the shared registry (never the
  // port extensions) and the style targets, so the schema enumerates every category, group, option and limit.
  const skinTree = skinConfigTree(readJson(join(FRAMEWORK_DIR, 'schemas/asset-types.json')), customizeSpec, SKIN_NEVER);
  const scf = join(outDir, 'skin-config.schema.json'); writeFileSync(scf, JSON.stringify(skinConfigSchema(skinTree), null, 2) + '\n'); written.push(scf);
  const screg = join(FRAMEWORK_DIR, 'schemas/skin-config.json'); writeFileSync(screg, JSON.stringify(skinConfigSnapshot(skinTree), null, 2) + '\n'); written.push(screg);
  return written;
}

/* ------------------------------------------------------------------ */
/* Android modules & demo apps (driven by the Dev Console)              */
/* ------------------------------------------------------------------ */

export const ANDROID_DIR = join(FRAMEWORK_DIR, 'android');

/**
 * Scaffold a new framework library module `lib-<name>` in framework/android from the android-module
 * template and register it in settings.gradle.kts. The module is a placeholder AxfModule until built out.
 */
export function newModule({ name, label, capabilities = [], dependsOn = [], compose = true, log = () => {} }) {
  const slug = slugify(name);
  const moduleName = slug.startsWith('lib-') || slug.startsWith('axf-') ? slug : `lib-${slug}`;
  const pkgName = moduleName.replace(/^(lib|axf)-/, '').replace(/-/g, '.');
  const dest = join(ANDROID_DIR, moduleName);
  if (existsSync(dest)) throw new Error(`Module ${moduleName} already exists`);
  const className = pkgName.split('.').map((p) => p.replace(/\b\w/g, (c) => c.toUpperCase())).join('') + 'Module';
  const tokens = {
    MODULE_NAME: moduleName, PACKAGE: `ai.amberx.axf.${pkgName}`, CLASS_NAME: className, LABEL: label ?? name,
    MODULE_ID: `ai.amberx.axf.${pkgName}`, PLUGIN: compose ? 'axf.android.compose.library' : 'axf.android.library',
    CAPABILITIES: capabilities.map((c) => `Capability("${c}")`).join(', '),
    DEPENDS_ON: dependsOn.map((d) => `"${d}"`).join(', '),
    FRAMEWORK_VERSION,
  };
  log(`• scaffolding ${moduleName}`);
  copyTemplate(join(FRAMEWORK_DIR, 'templates/android-module'), dest, tokens);
  rmSync(join(dest, 'template.json'), { force: true });
  // Kotlin sources live under a package path: move the placeholder file.
  const srcTpl = join(dest, 'src/main/kotlin/Module.kt');
  if (existsSync(srcTpl)) {
    const pkgDir = join(dest, 'src/main/kotlin', ...tokens.PACKAGE.split('.'));
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(join(pkgDir, `${className}.kt`), readFileSync(srcTpl, 'utf8'));
    rmSync(srcTpl);
  }
  const settings = join(ANDROID_DIR, 'settings.gradle.kts');
  const text = readFileSync(settings, 'utf8');
  if (!text.includes(`":${moduleName}"`)) writeFileSync(settings, text.trimEnd() + `\ninclude(":${moduleName}")\n`);
  return { dir: dest, moduleName, moduleId: tokens.MODULE_ID, className };
}

/** Create a demo app `apps/demo-<lib>` that showcases one library (what the Dev Console's library picker does). */
export function newDemoApp({ library, name, dir, log = () => {} }) {
  const slug = slugify(library).replace(/^lib-/, '');
  const target = dir ?? join(FRAMEWORK_DIR, '..', 'apps', `demo-${slug}`);
  const moduleId = library.startsWith('ai.amberx.') ? library : `ai.amberx.axf.${slug.replace(/-/g, '.')}`;
  return init({ dir: target, name: name ?? `AXF Demo — ${slug}`, id: `demo-${slug}`, template: 'android-compose', targets: ['android'], modules: [moduleId], log });
}

export function listModules() {
  const settings = readFileSync(join(ANDROID_DIR, 'settings.gradle.kts'), 'utf8');
  return [...settings.matchAll(/include\("(:[^"]+)"\)/g)].map((m) => m[1].slice(1)).map((name) => {
    const readme = join(ANDROID_DIR, name, 'README.md');
    const first = existsSync(readme) ? readFileSync(readme, 'utf8').split('\n').find((l) => l && !l.startsWith('#'))?.trim() ?? '' : '';
    // Modules this one builds on: its Gradle `project(":x")` dependencies (a designer highlights them when one is picked).
    const gradle = join(ANDROID_DIR, name, 'build.gradle.kts');
    const dependsOn = existsSync(gradle) ? [...new Set([...readFileSync(gradle, 'utf8').matchAll(/project\(\s*"(:[^"]+)"\s*\)/g)].map((m) => m[1].slice(1)).filter((d) => d !== name))] : [];
    return { name, kind: name.startsWith('lib-') ? 'library' : name.startsWith('axf-') ? 'framework' : 'other', description: first, dependsOn };
  });
}

/* ------------------------------------------------------------------ */
/* boilerplates                                                        */
/* ------------------------------------------------------------------ */

export const BOILERPLATES_DIR = join(FRAMEWORK_DIR, 'boilerplates');

export function listBoilerplates() {
  const idx = join(BOILERPLATES_DIR, 'index.json');
  return existsSync(idx) ? readJson(idx).items : [];
}

export function loadBoilerplate(id) {
  const file = join(BOILERPLATES_DIR, id, 'boilerplate.json');
  if (!existsSync(file)) throw new Error(`Unknown boilerplate "${id}". Available: ${listBoilerplates().map((b) => b.id).join(', ')}`);
  return readJson(file);
}

/** Writes a nav-menu asset for the boilerplate's screens and a placeholder view per screen into a fresh app. */
function applyBoilerplate(dest, tpl, bp, log) {
  log(`• applying boilerplate "${bp.id}" (${(bp.screens ?? []).length} screens)`);
  const nav = {
    $axf: 'asset@1', type: 'nav-menu', id: `${bp.id}-nav`, name: `${bp.name} navigation`, version: '0.1.0',
    description: `Generated from the ${bp.id} boilerplate.`, author: 'AmberX AXF build engine', tags: ['boilerplate'],
    data: { style: 'list', header: bp.name, sections: [{ label: null, items: (bp.screens ?? []).map((s) => ({ id: s.id, label: s.label, icon: iconFor(s.kind), view: s.id })) }] },
  };
  const navDir = join(dest, tpl.assetsDir, 'nav-menu');
  mkdirSync(navDir, { recursive: true });
  writeFileSync(join(navDir, `${nav.id}.json`), JSON.stringify(nav, null, 2) + '\n');
  const m = readJson(join(dest, 'axf.manifest.json'));
  m.defaults['nav-menu'] = nav.id;
  writeFileSync(join(dest, 'axf.manifest.json'), JSON.stringify(m, null, 2) + '\n');
  if (tpl.kind === 'android-app') {
    writeFileSync(join(dest, dirname(tpl.assetsDir), 'axf.manifest.json'), JSON.stringify(m, null, 2) + '\n');
    const viewsDir = join(dest, pkgPath(dest, 'app/src/main/kotlin/app/views'));
    mkdirSync(viewsDir, { recursive: true });
    const pkg = m.android?.applicationId ?? 'app';
    for (const s of bp.screens ?? []) {
      const cls = s.id.replace(/(^|-)(\w)/g, (_, __, c) => c.toUpperCase()) + 'View';
      if (existsSync(join(viewsDir, `${cls}.kt`))) continue;
      writeFileSync(join(viewsDir, `${cls}.kt`), `package ${pkg}.views\n\nimport androidx.compose.runtime.Composable\nimport ai.amberx.axf.ui.components.PlaceholderScreen\n\n/** ${s.label} — "${s.kind}" screen from the ${bp.id} boilerplate. Replace the placeholder with the real screen. */\n@Composable\nfun ${cls}() {\n    PlaceholderScreen("${ktStr(s.label)}", message = "Boilerplate screen (${ktStr(s.kind)}). Build it here.")\n}\n`);
    }
    const screens = (bp.screens ?? []).map((s) => { const cls = s.id.replace(/(^|-)(\w)/g, (_, __, c) => c.toUpperCase()) + 'View'; return `"${s.id}" to { ${cls}() }`; });
    const main = join(dest, pkgPath(dest, 'app/src/main/kotlin/app/MainActivity.kt'));
    if (existsSync(main)) {
      let text = readFileSync(main, 'utf8');
      text = text.replace('AppShell(views = mapOf("home" to { HomeView() }))', `AppShell(views = mapOf(${screens.join(', ')}))`).replace(`import ${pkg}.views.HomeView`, `import ${pkg}.views.*`);
      writeFileSync(main, text);
    }
  }
}

function iconFor(kind) {
  return { 'list-detail': 'list', dashboard: 'grid', wizard: 'chevron-right', settings: 'settings', feed: 'layers', editor: 'edit', player: 'play', map: 'map', chat: 'users', profile: 'user', landing: 'home', custom: 'box' }[kind] ?? 'box';
}
