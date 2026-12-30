import type { AxfRuntime } from './axf/core';
import { navigate } from './lib/router';
import { VIEWS } from './lib/views';

/**
 * Handlers bound to the action vocabulary. Every screen with a fixed address (in the nav or not: Library, Favorites)
 * is reachable from any asset (a menu, a toolbar, a context menu) as `go.<view id>`; feature actions are registered by
 * the screens that own them.
 */
export function registerActions(axf: AxfRuntime) {
  axf.actions.register('help.about', () => axf.openDialog('about'), { label: 'About' });
  for (const v of VIEWS) {
    if (!/[:*]/.test(v.path)) axf.actions.register(`go.${v.id}`, () => navigate(v.path), { label: v.title });
  }
}
