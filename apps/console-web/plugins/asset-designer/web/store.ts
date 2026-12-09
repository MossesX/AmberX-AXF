/*
 * Asset designer: the web side of designed-asset storage. Designed assets are standard asset@1 files kept by the
 * console server in the plugin's data folder (server/store.py); this module lists, saves and deletes them and
 * registers them into the runtime (`rt.registry.register(asset, 'imported', 'asset-designer')`), so a designed
 * asset can be picked wherever its type is. `loadDesigned(rt)` runs once when the plugin registers; the designer
 * calls `saveDesigned` / `deleteDesigned`. Built-in ids (and ids another module registered) are refused before the
 * server is asked, and the server refuses built-ins again.
 */
import type { AxfRuntime } from '@console/axf/core';
import { pluginApi } from '@console/plugins';

import { DESIGNED_ORIGIN, idTaken, registerDesigned, type DesignedAsset, type StoreRegistry } from './storeRules';

export { DESIGNED_ORIGIN, PREVIEW_PREFIX, idTaken, registerDesigned, type DesignedAsset, type RefusedAsset, type StoreRegistry } from './storeRules';

export const STORE_FOLDER = 'asset-designer';

export interface SaveResult { asset: DesignedAsset; created: boolean }

/** What the store needs from the runtime. */
export interface StoreRuntime { registry: StoreRegistry }

const api = pluginApi(STORE_FOLDER, 'The asset designer');
const path = (type: string, id: string) => `assets/${encodeURIComponent(type)}/${encodeURIComponent(id)}`;

/** Every designed asset the server holds (optionally one type). */
export async function listDesigned(type?: string): Promise<DesignedAsset[]> {
  const r = await api.call<{ items: DesignedAsset[] }>(type ? `assets?type=${encodeURIComponent(type)}` : 'assets');
  return Array.isArray(r.items) ? r.items : [];
}

export const getDesigned = async (type: string, id: string): Promise<DesignedAsset> => (await api.call<{ asset: DesignedAsset }>(path(type, id))).asset;

/** The ids of a type's built-in assets, as the server sees them (framework, console and plugin files). */
export const builtinIds = async (type: string): Promise<string[]> => (await api.call<{ ids: string[] }>(`builtin/${encodeURIComponent(type)}`)).ids;

let loading: Promise<void> | null = null;
/**
 * Register every saved designed asset into the runtime, once per page load (the plugin's `register(rt)` calls it).
 * A failed load (server part off, no token yet) is retried on the next call. When the look comes from a saved
 * appearance, it is re-applied so an id it names now resolves.
 */
export function loadDesigned(rt: AxfRuntime): Promise<void> {
  loading ??= (async () => {
    try {
      const { registered } = registerDesigned(rt.registry, await listDesigned());
      if (registered) rt.refreshFromSaved();
    } catch {
      loading = null;
    }
  })();
  return loading;
}

/** Save a designed asset on the server (validated there, built-in ids refused) and register what was stored. */
export async function saveDesigned(rt: StoreRuntime, asset: DesignedAsset): Promise<SaveResult> {
  const taken = idTaken(rt.registry, asset.type, asset.id);
  if (taken) throw new Error(taken);
  const r = await api.post<SaveResult>('assets', { asset });
  const reg = rt.registry.register(r.asset, 'imported', DESIGNED_ORIGIN);
  if (!reg.ok) throw new Error(`Saved, but this app could not load it: ${reg.errors[0] ?? 'not valid'}`);
  return r;
}

/**
 * Delete a designed asset on the server. The registry has no removal, so the asset stays available in this page
 * until the next load; it is not offered again after that.
 */
export async function deleteDesigned(type: string, id: string): Promise<void> {
  await api.del(path(type, id));
}
