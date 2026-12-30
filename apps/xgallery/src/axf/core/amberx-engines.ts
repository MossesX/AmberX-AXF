/**
 * shell-engines@1: every engine of the framework, run by the AmberX shell (build "AmberX shell", Dec 2026).
 *
 * The shell runs every engine module in `framework/core/engines`: all of them, not a short list. This file is the one
 * place they are loaded; apps and plugins never import an engine themselves and never carry a copy, they take the
 * engines from the shell (`shell.engines`, or the `engines` handle the shell passes to an app or plugin when it
 * starts it). An engine is addressed by its id, which is its file name without the extension (`theme`, `skin-rules`,
 * `console-control`).
 *
 * Kept complete by test (`amberx-shell.test.ts`): the folder is read and every engine module in it must be in
 * `ENGINE_MODULES`, and nothing may be here that is not in the folder. The only modules left out are the ones a
 * retired asset type owns (retired-assets@1, `retiredOwnerOf`): those are archived, not run, and the test works the
 * exception out from the archive engine instead of a list here.
 *
 * Pure (no DOM, no storage, no network), like the engines themselves. Kotlin twin deferred (Android on hold,
 * spec/PORTING.md).
 */
import * as actions from './engines/actions';
import * as agentCardRules from './engines/agent-card-rules.mjs';
import * as alerts from './engines/alerts';
import * as animationRules from './engines/animation-rules.mjs';
import * as appMenusRules from './engines/app-menus-rules.mjs';
import * as appearance from './engines/appearance';
import * as appmenu from './engines/appmenu';
import * as assetMap from './engines/asset-map.mjs';
import * as assetMapRules from './engines/asset-map-rules.mjs';
import * as assetMaps from './engines/asset-maps.mjs';
import * as banner from './engines/banner';
import * as bannerhide from './engines/bannerhide';
import * as bannerwidgets from './engines/bannerwidgets';
import * as behavior from './engines/behavior';
import * as brandRules from './engines/brand-rules.mjs';
import * as brand from './engines/brand';
import * as brandgen from './engines/brandgen.mjs';
import * as cardRules from './engines/card-rules.mjs';
import * as chromeSettingsRules from './engines/chrome-settings-rules.mjs';
import * as chrome from './engines/chrome';
import * as componentTokens from './engines/component-tokens.mjs';
import * as components from './engines/components';
import * as consoleAssets from './engines/console-assets.mjs';
import * as consoleCommands from './engines/console-commands.mjs';
import * as consoleControlRules from './engines/console-control-rules.mjs';
import * as consoleControlVoice from './engines/console-control-voice.mjs';
import * as consoleControl from './engines/console-control';
// @ts-ignore: a plain .mjs engine with no type declarations yet
import * as controlPass from './engines/control-pass.mjs';
import * as controlRegistry from './engines/control-registry.mjs';
import * as controlRules from './engines/control-rules.mjs';
import * as controlTokens from './engines/control-tokens.mjs';
import * as customize from './engines/customize';
import * as defaultSettings from './engines/default-settings.mjs';
import * as demoRules from './engines/demo-rules.mjs';
import * as deskSkin from './engines/desk-skin.mjs';
import * as desktopWidgetRules from './engines/desktop-widget-rules.mjs';
import * as dock from './engines/dock';
import * as embed from './engines/embed';
import * as helpRules from './engines/help-rules.mjs';
import * as help from './engines/help';
import * as hide from './engines/hide';
import * as interfaceEngine from './engines/interface';
import * as layoutRules from './engines/layout-rules.mjs';
import * as layout from './engines/layout';
import * as lookMigration from './engines/look-migration.mjs';
import * as looktokens from './engines/looktokens';
import * as mcp from './engines/mcp';
import * as menufit from './engines/menufit';
import * as navstyleRules from './engines/navstyle-rules.mjs';
import * as navstyle from './engines/navstyle';
import * as page from './engines/page';
import * as panes from './engines/panes';
import * as notifyEngine from './engines/notify-engine.mjs';
import * as notificationStore from './engines/notification-store.mjs';
import * as placement from './engines/placement';
import * as pluginCommands from './engines/plugin-commands.mjs';
import * as plugins from './engines/plugins';
import * as refs from './engines/refs.mjs';
import * as repeat from './engines/repeat';
// @ts-ignore: a plain .mjs engine with no type declarations yet
import * as retiredAssetsArchive from './engines/retired-assets-archive.mjs';
import * as roll from './engines/roll';
import * as roller from './engines/roller';
import * as scaleRules from './engines/scale-rules.mjs';
import * as scale from './engines/scale';
import * as search from './engines/search';
import * as settingsIfaceRules from './engines/settings-iface-rules.mjs';
import * as settingsopen from './engines/settingsopen';
import * as settingsui from './engines/settingsui';
// @ts-ignore: a plain .mjs engine with no type declarations yet
import * as skinAssets from './engines/skin-assets.mjs';
// @ts-ignore: a plain .mjs engine with no type declarations yet
import * as skinConfigRules from './engines/skin-config-rules.mjs';
import * as skinCoverage from './engines/skin-coverage.mjs';
import * as skinModes from './engines/skin-modes.mjs';
import * as skinRules from './engines/skin-rules.mjs';
import * as skinSwitch from './engines/skin-switch.mjs';
import * as skin from './engines/skin';
import * as spacing from './engines/spacing';
import * as swarmRules from './engines/swarm-rules.mjs';
import * as swatches from './engines/swatches';
import * as tapconfirm from './engines/tapconfirm';
import * as theme from './engines/theme';
import * as tokenRegistry from './engines/token-registry.mjs';
import * as toolbarActions from './engines/toolbar-actions';
import * as toolbarMigrate from './engines/toolbar-migrate.mjs';
import * as toolbarRules from './engines/toolbar-rules.mjs';
import * as uac from './engines/uac';
import * as uiDriver from './engines/ui-driver';
import * as widgets from './engines/widgets';
import * as windows from './engines/windows';
import * as work from './engines/work';
import * as xlayout from './engines/xlayout';

export const SHELL_ENGINES_FRAME = 'shell-engines@1';
/** Where the engines live, from the repo root. */
export const ENGINES_DIR = 'framework/core/engines';

/** Every engine module the shell runs, by engine id. */
export const ENGINE_MODULES = Object.freeze({
  actions,
  'agent-card-rules': agentCardRules,
  alerts,
  'animation-rules': animationRules,
  'app-menus-rules': appMenusRules,
  appearance,
  appmenu,
  'asset-map': assetMap,
  'asset-map-rules': assetMapRules,
  'asset-maps': assetMaps,
  banner,
  bannerhide,
  bannerwidgets,
  behavior,
  'brand-rules': brandRules,
  brand,
  brandgen,
  'card-rules': cardRules,
  'chrome-settings-rules': chromeSettingsRules,
  chrome,
  'component-tokens': componentTokens,
  components,
  'console-assets': consoleAssets,
  'console-commands': consoleCommands,
  'console-control-rules': consoleControlRules,
  'console-control-voice': consoleControlVoice,
  'console-control': consoleControl,
  'control-pass': controlPass,
  'control-registry': controlRegistry,
  'control-rules': controlRules,
  'control-tokens': controlTokens,
  customize,
  'default-settings': defaultSettings,
  'demo-rules': demoRules,
  'desk-skin': deskSkin,
  'desktop-widget-rules': desktopWidgetRules,
  dock,
  embed,
  'help-rules': helpRules,
  help,
  hide,
  interface: interfaceEngine,
  'layout-rules': layoutRules,
  layout,
  'look-migration': lookMigration,
  looktokens,
  mcp,
  menufit,
  'navstyle-rules': navstyleRules,
  navstyle,
  'notification-store': notificationStore,
  'notify-engine': notifyEngine,
  page,
  panes,
  placement,
  'plugin-commands': pluginCommands,
  plugins,
  refs,
  repeat,
  'retired-assets-archive': retiredAssetsArchive,
  roll,
  roller,
  'scale-rules': scaleRules,
  scale,
  search,
  'settings-iface-rules': settingsIfaceRules,
  settingsopen,
  settingsui,
  'skin-assets': skinAssets,
  'skin-config-rules': skinConfigRules,
  'skin-coverage': skinCoverage,
  'skin-modes': skinModes,
  'skin-rules': skinRules,
  'skin-switch': skinSwitch,
  skin,
  spacing,
  'swarm-rules': swarmRules,
  swatches,
  tapconfirm,
  theme,
  'token-registry': tokenRegistry,
  'toolbar-actions': toolbarActions,
  'toolbar-migrate': toolbarMigrate,
  'toolbar-rules': toolbarRules,
  uac,
  'ui-driver': uiDriver,
  widgets,
  windows,
  work,
  xlayout,
});

export type ShellEngines = typeof ENGINE_MODULES;
export type EngineId = keyof ShellEngines;

/** Every engine id, sorted. */
export const ENGINE_IDS = Object.freeze(Object.keys(ENGINE_MODULES).sort()) as readonly EngineId[];

export const isEngineId = (id: unknown): id is EngineId => typeof id === 'string' && Object.prototype.hasOwnProperty.call(ENGINE_MODULES, id);

/** The engine id of a file in the engines folder (`skin-rules.mjs`, `skin-rules.d.mts` and `theme.ts` → `skin-rules`, `theme`). */
export const engineIdOfFile = (file: string): string => file.replace(/^.*\//, '').replace(/\.d\.mts$|\.mjs$|\.ts$/, '');

export interface EngineInfo {
  id: EngineId;
  /** what the engine offers: its exported names, sorted */
  exports: string[];
}

/** One engine, described. */
export function engineInfo(id: EngineId): EngineInfo {
  return { id, exports: Object.keys(ENGINE_MODULES[id] as Record<string, unknown>).sort() };
}

/** Every engine the shell runs, described (for the desktop, diagnostics and the plugin contract check). */
export const engineCatalog = (): EngineInfo[] => ENGINE_IDS.map(engineInfo);

/** Asked for an engine the framework does not have. A caller that can live without it uses `find` instead. */
export class EngineNotAvailable extends Error {
  code = 'not_available' as const;
  engine: string;
  constructor(engine: string) {
    super(`engine "${engine}" is not available: the framework has no engine with that id`);
    this.name = 'EngineNotAvailable';
    this.engine = engine;
  }
}

/** The handle apps and plugins get: the shell's engines, read-only. */
export interface EngineHost {
  readonly frame: typeof SHELL_ENGINES_FRAME;
  /** every engine id, sorted */
  readonly ids: readonly EngineId[];
  has(id: string): id is EngineId;
  /** The engine with this id; throws `EngineNotAvailable` for an unknown id. */
  get<K extends EngineId>(id: K): ShellEngines[K];
  /** The engine with this id, or null when the framework has none (never throws). */
  find(id: string): ShellEngines[EngineId] | null;
  /** The ids of the engines exporting this name. */
  providers(exportName: string): EngineId[];
  catalog(): EngineInfo[];
}

/** The one engine host: the same module objects for every caller, so nobody ends up with a copy of its own. */
export const ENGINE_HOST: EngineHost = Object.freeze({
  frame: SHELL_ENGINES_FRAME,
  ids: ENGINE_IDS,
  has: isEngineId,
  get<K extends EngineId>(id: K): ShellEngines[K] {
    if (!isEngineId(id)) throw new EngineNotAvailable(String(id));
    return ENGINE_MODULES[id];
  },
  find: (id: string) => (isEngineId(id) ? ENGINE_MODULES[id] : null),
  providers: (exportName: string) => ENGINE_IDS.filter((id) => Object.prototype.hasOwnProperty.call(ENGINE_MODULES[id], exportName)),
  catalog: engineCatalog,
});
