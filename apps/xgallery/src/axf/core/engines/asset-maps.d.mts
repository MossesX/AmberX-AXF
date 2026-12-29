/** Types for asset-maps.mjs (asset-maps@1): the framework's maps, one per asset type, and the map of maps a skin reads. */

import type { AssetMaps, AssetMapsDocument, MapOfMaps, AssetMapTypeRow } from './asset-map.mjs';
import type { RegistryToken } from './token-registry.mjs';

export const ASSET_MAPS_CONTRACT: 'asset-maps@1';
/** The maps every framework set must have (app … badge, token), in map-of-maps order. */
export const REQUIRED_MAPS: readonly string[];

type AssetTypesSpec = Record<string, { label?: string } & Record<string, unknown>>;
type Tokens = readonly (RegistryToken | Record<string, unknown>)[];

export function mapForAssetType(maps: AssetMaps, assetType: string): string;

export interface FrameworkAssetEntry { map: string; id: string; label: string; owner: 'framework'; asset: { type: string; id: string } }
export function frameworkAssetEntries(maps: AssetMaps, assets: readonly unknown[]): { entries: FrameworkAssetEntry[]; skipped: { asset: string; why: string }[] };

export function createFrameworkMaps(opts?: { assetTypes?: AssetTypesSpec; tokens?: Tokens; assets?: readonly unknown[]; from?: AssetMapsDocument }): {
  maps: AssetMaps;
  problems: string[];
  skipped: { asset: string; why: string }[];
};

export function mapOfMapsErrors(mom: unknown, opts?: { assetTypes?: AssetTypesSpec; tokens?: Tokens }): string[];

export interface SkinReadPart { ref: string; label: string; tokens: string[] }
export interface SkinReadAsset { ref: string; label: string; owner: string; in: string; holds: string[]; tokens: string[]; parts: SkinReadPart[] }
export interface SkinReadToken { ref: string; label: string; element: string | null; state: string; scheme: string }
export interface SkinRead { $axf: 'asset-maps@1'; maps: MapOfMaps['maps']; read: Record<string, Array<SkinReadAsset | SkinReadToken>> }
export function skinRead(maps: AssetMaps, opts?: { maps?: readonly string[]; tokens?: boolean }): SkinRead;

export function skinRefErrors(maps: AssetMaps, refs: readonly string[]): string[];

export type { AssetMapTypeRow };
