/** Types for asset-map.mjs (asset-map@1): the one engine every asset map goes through. */

import type { RegistryToken } from './token-registry.mjs';

export const ASSET_MAP_CONTRACT: 'asset-map@1';
export const ASSET_MAPS_CONTRACT: 'asset-maps@1';
export const ASSET_ID: RegExp;
export const ASSET_ID_MAX: number;
export const MAP_TYPE_ID: RegExp;
export const ASSET_OWNER: RegExp;
export const TOKEN_MAP_TYPE: 'token';

/** One kind of asset and the map its assets are in. */
export interface AssetMapType {
  id: string;
  label: string;
  plural: string;
  /** always an asset of its own, even inside another asset: held, never a part */
  standalone: boolean;
  /** the control-registry@1 kind that draws an asset of this map */
  control: string | null;
  /** the token-map@1 element whose tokens style it */
  element: string | null;
  /** the asset@1 types whose assets land in this map */
  assetTypes: readonly string[];
  idPattern: 'asset' | 'token';
  /** `generated` = made from another engine's table, read-only */
  source: 'registered' | 'generated';
}
export const ASSET_MAP_TYPES: readonly AssetMapType[];

/** A named piece inside an asset: not an asset of its own, but a skin can restyle and rearrange it. */
export interface AssetMapPart {
  id: string;
  label: string;
  control: string | null;
  element: string | null;
  /** the part of `element` in the token map ('' = the element itself) */
  part: string;
  /** tokens of its own, besides the element's */
  tokens: string[];
  /** the ids it had before a rename: they keep working */
  was: string[];
}

/** One asset in a map. The same shape in every map. */
export interface AssetMapEntry {
  id: string;
  map: string;
  label: string;
  /** framework | shell | app:<id> | plugin:<id> | lib:<id> */
  owner: string;
  control: string | null;
  element: string | null;
  /** the asset@1 file that carries it */
  asset: { type: string; id: string } | null;
  /** the asset it is inside (`<map>:<id>`), '' = none */
  in: string;
  parts: AssetMapPart[];
  /** the assets it shows inside it (`<map>:<id>`): icons, logos, banners, badges, dialogs, pop-ups */
  holds: string[];
  was: string[];
  /** facts only this map has (the token map: element, part, prop, state, area, kind, fills, level, scheme) */
  meta: Record<string, unknown>;
}

/** What a build hands to register(): the id, the label and the parts; the engine fills in the rest. */
export type AssetMapEntryInput = { map: string; id: string; label: string; owner?: string; control?: string; element?: string; asset?: { type: string; id: string }; in?: string; parts?: Array<Partial<AssetMapPart> & { id: string; label: string }>; holds?: string[]; was?: string[]; meta?: Record<string, unknown> };

export interface AssetMapTypeRow { id: string; label: string; plural: string; standalone: boolean; control: string | null; element: string | null; assetTypes: string[]; source: 'registered' | 'generated'; count: number }
export interface AssetMap extends Omit<AssetMapTypeRow, 'id'> { $axf: 'asset-map@1'; map: string; entries: readonly AssetMapEntry[] }
export interface MapOfMaps { $axf: 'asset-maps@1'; maps: AssetMapTypeRow[] }
export interface AssetMapsDocument { $axf: 'asset-maps@1'; types: AssetMapType[]; maps: Record<string, AssetMapEntry[]>; renamed: Record<string, Record<string, string>> }
export interface AssetRef { map: string; id: string; part: string }
export interface MapResult { ok: boolean; problems: string[] }
export interface MapFilter { owner?: string; in?: string; element?: string; q?: string }

export function assetRef(map: string, id: string, part?: string): string;
export function parseAssetRef(ref: unknown): AssetRef | null;
export function normalizeMapType(raw: unknown): AssetMapType | null;
export function mapTypeErrors(raw: unknown, known?: readonly AssetMapType[]): string[];
export function normalizeMapEntry(raw: unknown, type?: AssetMapType | null): AssetMapEntry;
export function ownerPrefix(owner: string): string;
export function mapEntryErrors(raw: unknown, type: AssetMapType | null | undefined, ctx?: { assetTypes?: readonly string[] | null }): string[];

export interface AssetMaps {
  readonly contract: 'asset-map@1';
  defineMap(raw: Partial<AssetMapType> & { id: string; label: string }): MapResult & { type?: AssetMapType };
  adoptAssetTypes(spec: Record<string, { label?: string } & Record<string, unknown>>): MapResult & { added: string[] };
  register(raw: AssetMapEntryInput | AssetMapEntryInput[], opts?: { owner?: string }): MapResult & { refs: string[] };
  removeOwner(owner: string): MapResult & { removed: string[] };
  map(id: string, filter?: MapFilter): AssetMap | null;
  mapOfMaps(): MapOfMaps;
  types(): AssetMapType[];
  get(ref: string | Partial<AssetRef>): AssetMapEntry | null;
  resolve(ref: string | Partial<AssetRef>): { ref: string; entry: AssetMapEntry; part: AssetMapPart | null } | null;
  has(ref: string | Partial<AssetRef>): boolean;
  partsOf(ref: string): readonly AssetMapPart[];
  holdsOf(ref: string): AssetMapEntry[];
  tokensOf(ref: string): string[];
  within(ref: string): AssetMapEntry[];
  check(): string[];
  document(): AssetMapsDocument;
  load(doc: unknown): MapResult & { refs: string[] };
  version(): number;
}

export function createAssetMaps(opts?: { tokens?: readonly (RegistryToken | Record<string, unknown>)[]; from?: AssetMapsDocument }): AssetMaps;
export function assetMapDrift(before: unknown, after: unknown, opts?: { owners?: readonly string[] }): { ok: boolean; gone: string[]; maps: string[]; problems: string[] };
export function assetMapErrors(doc: unknown): string[];
