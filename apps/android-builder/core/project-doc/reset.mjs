// Reset to defaults, per part. Pure: every function returns a new document and leaves its input alone.

import { ALL_SCREENS } from './schema.mjs';
import { defaultsFor } from './defaults.mjs';
import { PART_PATHS, isPartPath, getAt, setAt } from './parts.mjs';

const assertPart = (partPath) => {
  if (!isPartPath(partPath)) {
    throw new RangeError(`Unknown part "${partPath}". Known parts: ${PART_PATHS.join(', ')}`);
  }
};

/** The default value of one part for this document's boilerplate and name. */
export function partDefault(doc, partPath) {
  assertPart(partPath);
  return getAt(defaultsFor(doc.boilerplate, { name: doc.name }), partPath);
}

const sameValue = (a, b) => {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && sameValue(a[k], b[k]));
};

/** True when the part already holds its default, so a Reset control has nothing to do. */
export const isPartDefault = (doc, partPath) => sameValue(getAt(doc, partPath), partDefault(doc, partPath));

/**
 * Drop shell entries that point at screens, regions or data sources the document no longer has.
 * @returns {{ doc: object, removed: string[] }} the reconciled copy and the paths of what was dropped.
 */
export function reconcileRefs(input) {
  const doc = structuredClone(input);
  const removed = [];
  const screens = new Map(doc.screens.map((s) => [s.id, new Set(s.regions)]));
  const sources = new Set(doc.data.sources.map((s) => s.id));
  const keep = (items, path, ok) => items.filter((item, i) => {
    if (ok(item)) return true;
    removed.push(`${path}[${i}]`);
    return false;
  });
  const liveAction = (item) => item.action.type !== 'navigate' || screens.has(item.action.target);

  const { shell } = doc;
  shell.appMenu.items = keep(shell.appMenu.items, 'shell.appMenu.items', liveAction);
  shell.nav.items = keep(shell.nav.items, 'shell.nav.items', (item) => screens.has(item.screen));
  shell.toolbars = keep(shell.toolbars, 'shell.toolbars', (t) => t.screen === ALL_SCREENS || screens.has(t.screen));
  shell.toolbars.forEach((toolbar) => {
    toolbar.items = keep(toolbar.items, `shell.toolbars.${toolbar.id}.items`, liveAction);
  });
  shell.dataViews = keep(shell.dataViews, 'shell.dataViews',
    (v) => screens.get(v.screen)?.has(v.region) === true && sources.has(v.source));
  shell.settings.sections.forEach((section) => {
    section.items = keep(section.items, `shell.settings.sections.${section.id}.items`,
      (item) => item.type !== 'link' || liveAction(item));
  });
  return { doc, removed };
}

/**
 * Reset one part of a project document to the defaults of its boilerplate.
 *
 * - `partPath` is one of PART_PATHS ("theme", "theme.colors", "shell.nav", "shell.animations.speed", ...).
 *   Resetting a part resets everything inside it.
 * - Returns a new document; the input is not modified.
 * - Locks are for roll, not reset: a locked part can still be reset on request.
 * - Parts refer to each other (a data view names a screen and a data source). After the reset, shell
 *   entries left pointing at something that no longer exists are dropped, so a valid document stays valid.
 *   Use resetPartDetailed to learn what was dropped.
 * - History, snapshots, overrides, features and AI usage are never touched.
 */
export function resetPart(doc, partPath) {
  return resetPartDetailed(doc, partPath).doc;
}

/** resetPart, plus the paths of any shell entries dropped because their target no longer exists. */
export function resetPartDetailed(doc, partPath) {
  const value = partDefault(doc, partPath);
  const next = structuredClone(doc);
  setAt(next, partPath, structuredClone(value));
  return reconcileRefs(next);
}

/** Reset several parts in order. */
export const resetParts = (doc, partPaths) => partPaths.reduce(resetPart, doc);
