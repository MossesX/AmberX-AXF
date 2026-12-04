import type { AxfRuntime } from './axf/core';
import { go } from './shell/router';
import { SCREENS } from './shell/screens';

/**
 * Handlers bound to the action vocabulary. The mockup has nothing behind it, so the only actions are the screens
 * themselves: `go.<screen>` opens a screen from any asset (a menu, a toolbar, a context menu).
 */
export function registerActions(axf: AxfRuntime) {
  for (const s of SCREENS) axf.actions.register(`go.${s.meta.id}`, () => go(s.meta.id), { label: s.meta.title });
}
