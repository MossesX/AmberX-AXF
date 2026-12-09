/*
 * Asset designer: the rules of designed-asset storage in the running app, as pure functions over what the caller
 * hands in (a registry), so the view, the loader and the tests run the same ones. The server keeps the files
 * (server/store.py) and refuses built-in ids on its own; these rules say the same before the server is asked, and
 * also see what only the running app knows (assets other modules registered).
 */

/** The origin every designed asset is registered under (`RegisteredAsset.__origin`). */
export const DESIGNED_ORIGIN = 'asset-designer';
/** Ids the designer's live previews use; never saved. */
export const PREVIEW_PREFIX = 'ad-preview-';

export interface DesignedAsset {
  $axf: 'asset@1';
  type: string;
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  tags?: string[];
  roll?: boolean;
  data: Record<string, unknown>;
}

/** What the rules need from the runtime's asset registry (a test passes a stand-in). */
export interface StoreRegistry {
  register(raw: unknown, source?: 'builtin' | 'app' | 'imported', origin?: string): { ok: boolean; errors: string[] };
  get(type: never, id: string): unknown;
}

export interface RefusedAsset { type: string; id: string; errors: string[] }

/**
 * Why a designed asset may not take this id in the running app, or '' when it may: the id belongs to a built-in
 * asset, to an asset another module registered, or to a live preview. An asset the designer itself registered may
 * be saved again (last save wins).
 */
export function idTaken(registry: StoreRegistry, type: string, id: string): string {
  if (id.startsWith(PREVIEW_PREFIX)) return `Ids starting with ${PREVIEW_PREFIX} are kept for previews.`;
  const held = registry.get(type as never, id) as { __source?: string; __origin?: string } | undefined;
  if (!held || held.__origin === DESIGNED_ORIGIN) return '';
  if (held.__source === 'builtin') return `${id} is a built-in ${type}. Save under another id.`;
  return `${id} is already used by ${held.__origin ?? 'this app'}. Save under another id.`;
}

/** Register designed assets (source `imported`, origin `asset-designer`); answers the ones that were refused and why. */
export function registerDesigned(registry: StoreRegistry, assets: readonly DesignedAsset[]): { registered: number; refused: RefusedAsset[] } {
  const refused: RefusedAsset[] = [];
  let registered = 0;
  for (const a of assets) {
    const taken = idTaken(registry, a.type, a.id);
    const errors = taken ? [taken] : registry.register(a, 'imported', DESIGNED_ORIGIN).errors;
    if (errors.length) refused.push({ type: a.type, id: a.id, errors });
    else registered++;
  }
  return { registered, refused };
}
