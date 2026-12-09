// @ts-nocheck: a Node test, not part of the console's build
/* Self-test for the storage rules (node --experimental-strip-types web/storeRules.test.mts). */
import assert from 'node:assert/strict';
import { DESIGNED_ORIGIN, PREVIEW_PREFIX, idTaken, registerDesigned, type DesignedAsset, type StoreRegistry } from './storeRules.ts';

type Held = DesignedAsset & { __source: string; __origin?: string };
function registry(seed: Held[] = []): StoreRegistry & { held: Map<string, Held> } {
  const held = new Map(seed.map((a) => [`${a.type}/${a.id}`, a]));
  return {
    held,
    get: (type: never, id: string) => held.get(`${type as string}/${id}`),
    register(raw, source = 'builtin', origin) {
      const a = raw as DesignedAsset;
      if (!a.data || typeof a.data !== 'object') return { ok: false, errors: ['data is required'] };
      held.set(`${a.type}/${a.id}`, { ...a, __source: source, ...(origin ? { __origin: origin } : {}) });
      return { ok: true, errors: [] };
    },
  };
}
const asset = (type: string, id: string, extra: Partial<DesignedAsset> = {}): DesignedAsset => ({ $axf: 'asset@1', type, id, name: id, version: '1.0.0', data: {}, ...extra });

const reg = registry([
  { ...asset('nav-menu', 'amberx-main'), __source: 'builtin' },
  { ...asset('color-theme', 'my-roll'), __source: 'imported', __origin: 'theme-manager' },
  { ...asset('toolbar', 'mine'), __source: 'imported', __origin: DESIGNED_ORIGIN },
]);

assert.equal(idTaken(reg, 'nav-menu', 'new-menu'), '', 'a free id may be taken');
assert.match(idTaken(reg, 'nav-menu', 'amberx-main'), /built-in nav-menu/, 'a built-in id is refused');
assert.match(idTaken(reg, 'color-theme', 'my-roll'), /already used by theme-manager/, "another module's id is refused");
assert.equal(idTaken(reg, 'toolbar', 'mine'), '', 'a designed asset may be saved again');
assert.equal(idTaken(reg, 'toolbar', 'amberx-main'), '', 'ids are per type');
assert.match(idTaken(reg, 'toolbar', `${PREVIEW_PREFIX}toolbar`), /previews/, 'preview ids are never saved');

const r = registerDesigned(reg, [
  asset('nav-menu', 'side-one'),
  asset('nav-menu', 'amberx-main', { name: 'Hijack' }),
  asset('toolbar', 'mine', { name: 'Mine, again' }),
  { ...asset('layout', 'broken'), data: undefined as never },
]);
assert.equal(r.registered, 2, 'valid, free ids are registered');
assert.deepEqual(r.refused.map((x) => `${x.type}/${x.id}`), ['nav-menu/amberx-main', 'layout/broken'], 'a built-in id and an invalid asset are refused');
assert.equal(reg.held.get('nav-menu/side-one')?.__origin, DESIGNED_ORIGIN, 'registered under the designer origin');
assert.equal(reg.held.get('nav-menu/side-one')?.__source, 'imported', 'registered as imported');
assert.equal(reg.held.get('nav-menu/amberx-main')?.name, 'amberx-main', 'the built-in asset is untouched');
assert.equal(reg.held.get('toolbar/mine')?.name, 'Mine, again', 'last save wins for a designed asset');
console.log('asset-designer store rules: all checks passed');
