import type { AxfRuntime } from './axf/core';
import { navigate } from './lib/router';
import { NAV_VIEWS } from './lib/views';

/**
 * Handlers bound to the action vocabulary. Every screen listed in the nav is reachable from any asset (a menu, a
 * toolbar, a context menu) as `go.<view id>`; feature actions are registered by the screens that own them.
 */
export function registerActions(axf: AxfRuntime) {
  axf.actions.register('help.about', () => axf.openDialog('about'), { label: 'About' });
  for (const v of NAV_VIEWS) axf.actions.register(`go.${v.id}`, () => navigate(v.path), { label: v.title });
}
