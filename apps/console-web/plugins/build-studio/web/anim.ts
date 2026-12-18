/**
 * Status animations and menu contributions, read by Build Studio (never hard-coded here; Brett, Dec 18 2026: "Don't make
 * the badges part of the plugin though." … "If I remove the plugin, I don't want stale menu items.").
 *
 * 1. Animations: Build Studio asks the capability `axf.status-animations@1` (a browser service another plugin provides,
 *    found by capability name, never by folder) for the attributes that make a badge, a slots-dialog row or a grid row
 *    animate as a status. No provider (uninstalled, off, not loaded) = no attributes: plain badges, nothing animates.
 * 2. Menus: Build Studio's right-click menus take contributions (`build-studio.menus@1`, generic, for any plugin):
 *    `contributeMenu(id, fn)` adds items for a target (a status's badge or row, or a page's own menu) and returns the
 *    removal. The status-animations provider's own items (its per-status and page entries) are folded in the same
 *    way, so they come and go with it and no dead item ever stays behind.
 *
 * Pure data and DOM attributes only: no React, so test.mts runs it under Node.
 */
import type { MenuItem } from '@console/axf/core';

export const ANIM_SERVICE = 'axf.status-animations@1';
export const ANIM_EVENT = 'axf:status-animations';
export const MENUS_SERVICE = 'build-studio.menus@1';
export type AnimSurface = 'badge' | 'dialog' | 'grid';

/** The part of the provider Build Studio reads (the provider's client contract, version 1). */
interface AnimProvider {
  version: 1;
  attrs(status: string, surface: AnimSurface): Record<string, string>;
  items(status: string): MenuItem[];
  pageItems(): MenuItem[];
  statuses(): { id: string; label: string; group: string; on: boolean; summary: string }[];
  registerJump(j: { id: string; label: string; jump: (status: string) => void }): () => void;
}

type Services = Record<string, unknown>;
const services = (): Services => ((globalThis as { __axfWebServices?: Services }).__axfWebServices ??= {});

/** The live provider, or null while it is uninstalled, off or not loaded. */
export function animProvider(): AnimProvider | null {
  const s = services()[ANIM_SERVICE] as AnimProvider | undefined;
  return s && s.version === 1 && typeof s.attrs === 'function' ? s : null;
}

/** `build:<status>` / `step:<status>`: the provider's status keys. */
export const buildKey = (status: string) => `build:${status}`;
export const stepKey = (status: string) => `step:${status}`;

/** The attributes that make an element animate as `status` on `surface`; `{}` when no provider answers. */
export function animAttrs(status: string | null | undefined, surface: AnimSurface): Record<string, string> {
  if (!status) return {};
  try { return { ...(animProvider()?.attrs(status, surface) ?? {}) }; } catch { return {}; }
}

/** Runs `fn` whenever the animations load, change or go away. Returns the removal. */
export function onAnimations(fn: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(ANIM_EVENT, fn);
  return () => window.removeEventListener(ANIM_EVENT, fn);
}

/** Loads the provider if it is installed and on but not loaded yet (plugins load lazily). Not installed = nothing. */
export function ensureAnimations(rt: { actions: { get(id: string): unknown }; dispatch(spec: string): boolean }): void {
  if (animProvider()) return;
  const load = `${ANIM_SERVICE.split('@')[0]!.replace(/^axf\./, '')}.load`;
  if (rt.actions.get(load)) rt.dispatch(load);
}

/**
 * Sets the provider's attributes on rendered grid rows (`[data-axf-row]` inside `[data-axf-grid="<grid>"]`): the
 * framework grid draws the row element, so its status is put on after each render. Attributes of a status the row no
 * longer has (or of a provider that went away) are taken off.
 */
export function paintGridRows(root: ParentNode | null | undefined, grid: string, statusOf: (rowId: string) => string | null, surface: AnimSurface = 'grid'): void {
  if (!root) return;
  const rows = root.querySelectorAll<HTMLElement>(`[data-axf-grid="${grid}"] [data-axf-row]`);
  rows.forEach((el) => {
    const want = animAttrs(statusOf(el.getAttribute('data-axf-row') ?? ''), surface);
    const had = (el.getAttribute('data-bs-anim-keys') ?? '').split(' ').filter(Boolean);
    for (const k of had) if (!(k in want)) el.removeAttribute(k);
    for (const [k, v] of Object.entries(want)) if (el.getAttribute(k) !== v) el.setAttribute(k, v);
    const keys = Object.keys(want).join(' ');
    if (keys) el.setAttribute('data-bs-anim-keys', keys); else el.removeAttribute('data-bs-anim-keys');
  });
}

/* ---------------------------------------------------------------- menu contributions (build-studio.menus@1) */

/** What a menu was opened on: one status (a badge, a slots-dialog row, a grid row) or a page's own menu. */
export type MenuTarget = { kind: 'status'; status: string } | { kind: 'page'; page: string };
export type MenuContributor = (target: MenuTarget) => MenuItem[];

const contributors = new Map<string, MenuContributor>();

/** Adds a plugin's items to Build Studio's menus; returns the removal (call it when the plugin goes). */
export function contributeMenu(id: string, fn: MenuContributor): () => void {
  contributors.set(id, fn);
  return () => { if (contributors.get(id) === fn) contributors.delete(id); };
}

/** Every contributed item for a target: registered contributors, then the animations provider's own items. */
export function contributedItems(target: MenuTarget): MenuItem[] {
  const out: MenuItem[] = [];
  for (const fn of contributors.values()) { try { out.push(...(fn(target) ?? [])); } catch { /* a broken contributor adds nothing */ } }
  const p = animProvider();
  if (p) {
    try { out.push(...(target.kind === 'status' ? p.items(target.status) : p.pageItems()) ?? []); } catch { /* nothing */ }
  }
  return out;
}

/** The contribution point as a browser service, so a plugin reaches it by capability name (never by folder). */
export function provideMenus(): () => void {
  const svc = { version: 1 as const, contribute: contributeMenu, items: contributedItems };
  services()[MENUS_SERVICE] = svc;
  return () => { if (services()[MENUS_SERVICE] === svc) delete services()[MENUS_SERVICE]; };
}
