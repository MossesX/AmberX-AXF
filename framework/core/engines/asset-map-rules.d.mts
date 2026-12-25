/** Types for asset-map-rules.mjs (asset-map-rules@1): the check that everything drawn is a mapped asset and every asset type has its map. */

import type { AssetMaps, MapOfMaps } from './asset-map.mjs';
import type { RegistryToken } from './token-registry.mjs';

export const ASSET_MAP_RULES_CONTRACT: 'asset-map-rules@1';

export type DrawnKindId = 'app' | 'page' | 'settings-page' | 'dialog' | 'popup' | 'menu' | 'nav-menu' | 'logo' | 'icon' | 'banner' | 'badge';

/** What counts as drawing one kind of interface in code, and the maps an asset of it may be in. */
export interface DrawnKind {
  kind: DrawnKindId;
  /** plain words: "a dialog" */
  label: string;
  /** the asset maps an asset of this kind may be registered in (the first is where a new one goes) */
  maps: readonly string[];
  /** control-registry@1 kinds that draw it */
  controls: readonly string[];
  classes: readonly string[];
  attrs: readonly string[];
  tags: readonly string[];
  roles: readonly string[];
  skipTags: readonly string[];
  named: string;
  /** may be a named part of the asset it sits in instead of an asset of its own */
  asPart: boolean;
}
export const DRAWN_KINDS: readonly DrawnKind[];

/** A source file a drawing can be in (script or page; never a test, a type file or a stylesheet). */
export function isDrawingFile(path: string): boolean;

/** The hooks of a selector's last step (the element itself). */
export function selectorHooks(selector: unknown): { classes: string[]; ids: string[]; attrs: string[] };

/** The asset refs a line names (`data-axf-asset="…"`, `axf-asset: …`). */
export function namedAssets(line: string): string[];

export interface SourceFile { path: string; text: string }

export interface DrawnFinding {
  kind: DrawnKindId;
  label: string;
  maps: string[];
  file: string;
  /** 1-based */
  line: number;
  /** what gave it away: "class fx-dialog", "<svg>", "role dialog" */
  signal: string;
  text: string;
  /** the whole thing in plain words, with the file and line and what to do */
  problem: string;
}

/** Every piece drawn in code that no map answers for (empty = everything drawn is a mapped asset). */
export function drawnInCode(opts?: { files?: readonly SourceFile[]; maps?: AssetMaps }): DrawnFinding[];

type AssetTypesSpec = Record<string, { label?: string } & Record<string, unknown>>;
type Tokens = readonly (RegistryToken | Record<string, unknown>)[];
interface MapInputs { maps?: AssetMaps; mapOfMaps?: MapOfMaps | unknown; assetTypes?: AssetTypesSpec; tokens?: Tokens }

/** What is wrong with the map of maps (empty = sound): an asset type with no map, a required map missing, a broken ref. */
export function assetTypeMapErrors(opts?: MapInputs): string[];

/** The whole check, as CI runs it. */
export function checkAssetMapRules(opts?: MapInputs & { files?: readonly SourceFile[] }): {
  ok: boolean;
  problems: string[];
  findings: DrawnFinding[];
  maps: string[];
};
