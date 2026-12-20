/*
 * What James right-clicked (long-pressed), and the menu for exactly that spot (Brett, Dec 20 2026: "Build the context
 * menu so that it only shows stuff that's available where it's clicked."). Pure: no React, no runtime, no document, so
 * test.py drives it with plain objects. jamesContextMenu.tsx feeds it the element under the pointer and draws the menu.
 *
 * A spot is a thing (a file, a photo or video, an album, the full-screen viewer, a desktop icon, a banner item) or the
 * empty space of a page (Files, Gallery, Share links, or a launcher: landing page, desktop, shell). The nearest one
 * under the pointer wins. The spot is read from the console-control addresses the pages already carry
 * (`data-axf-target="row:mcpfiles/…"`, `row:mcpgallery/…`, `panel:…`) and the ids of their framework buttons, never
 * from another plugin's code, so a plugin that is off is simply not on the page and its spots never come up.
 *
 * Its menu is the app's context-menu asset (`targets.<spot>`): on a thing only that thing's actions, on empty space the
 * page's own actions and then the app-wide ones (Open, Start screen). `{name}`, `{id}`, `{slug}` and `{fixLabel}` in an
 * item are filled from the spot, `when` names flags the spot must have (`!flag`: must not), and an item whose action
 * is not registered right now (its plugin is off), a page that is off or the start screen already showing are left out.
 */
import type { MenuItem } from '@console/axf/core';

/** The launcher attribute (shell.tsx LAUNCHER_ATTR; repeated here so this file imports nothing at run time). */
const LAUNCHER = 'data-axp-hub-launcher';
const TARGET = 'data-axf-target';
/** A desktop icon (desktop.tsx Tile) and the area it sits in. */
export const DESK_ICON_ATTR = 'data-axp-desk-icon';
export const DESK_AREA_ATTR = 'data-axp-desk-area';
export const DESK_EDITING_ATTR = 'data-axp-desk-editing';

/** Spots that are one thing: their menu is that thing's actions only. */
export const THING_SPOTS = ['file', 'media', 'album', 'viewer', 'icon', 'banner'] as const;
/** Pages with their own empty-space actions, by the console-control address of the page's panel. */
export const PAGE_SPOTS: Record<string, string> = { 'panel:mcpfiles.page': 'files-page', 'panel:mcpgallery.page': 'gallery-page', 'panel:mcpshare.page': 'shares-page' };
export const LAUNCHERS = ['landing', 'desktop', 'shell'] as const;

export interface Spot {
  /** the menu target in the asset: a thing, a page, a launcher, or `default` */
  target: string;
  /** what the items' `{…}` are filled with */
  vars: Record<string, string>;
  /** what `when` tests (e.g. `shareable`, `pinned`, `album-open`) */
  flags: string[];
  /** the launcher the click was in (`landing` | `desktop` | `shell`), or '' */
  launcher: string;
}

/** The little of a DOM element this needs (a real Element has all of it). */
export interface SpotNode {
  getAttribute(name: string): string | null;
  readonly parentElement: SpotNode | null;
  readonly children: ArrayLike<SpotNode>;
  readonly tagName: string;
  readonly id: string;
  readonly textContent: string | null;
}

export interface SpotItem extends MenuItem {
  items?: SpotItem[];
  /** flags the spot must have (`!flag`: must not have) */
  when?: string[];
  /** ask first, with this text (a delete); `{name}` is filled too */
  confirm?: string;
}

const attr = (n: SpotNode, a: string): string => n.getAttribute(a) ?? '';
const kids = (n: SpotNode): SpotNode[] => Array.from(n.children ?? []);
function find(n: SpotNode, ok: (x: SpotNode) => boolean): SpotNode | null {
  for (const k of kids(n)) { if (ok(k)) return k; const d = find(k, ok); if (d) return d; }
  return null;
}
function all(n: SpotNode, ok: (x: SpotNode) => boolean, out: SpotNode[] = []): SpotNode[] {
  for (const k of kids(n)) { if (ok(k)) out.push(k); all(k, ok, out); }
  return out;
}
const tag = (t: string) => (x: SpotNode) => x.tagName.toLowerCase() === t;
const byId = (id: string) => (x: SpotNode) => x.id === id;
const idStarts = (p: string) => (x: SpotNode) => x.id.startsWith(p);
const text = (n: SpotNode | null): string => (n?.textContent ?? '').trim();
const ancestors = (n: SpotNode | null): SpotNode[] => { const out: SpotNode[] = []; for (let x = n; x; x = x.parentElement) out.push(x); return out; };

/** Same slug the console uses for ids (`hubbanner-fix-<slug>`, `row:mcpfiles/<slug>`). */
export const slugOf = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);

/** The gallery album on screen is private (it has its settings but no Share link): nothing in it can be shared. */
function privateAlbum(page: SpotNode | null): boolean {
  return !!page && !!find(page, byId('mcpgallery-album-settings')) && !find(page, byId('mcpgallery-share-album'));
}

/** What is under the pointer: the nearest thing, else the nearest page, else the launcher, else `default`. */
export function spotAt(el: SpotNode | null): Spot {
  const up = ancestors(el);
  const launcher = (up.map((n) => attr(n, LAUNCHER)).find((v) => (LAUNCHERS as readonly string[]).includes(v))) ?? '';
  const spot = (target: string, vars: Record<string, string> = {}, flags: string[] = []): Spot => ({ target, vars, flags, launcher });
  const galleryPage = up.find((n) => attr(n, TARGET) === 'panel:mcpgallery.page') ?? null;
  const inBanner = up.some((n) => attr(n, TARGET) === 'panel:hubbanner.items');
  for (const n of up) {
    const t = attr(n, TARGET);
    // a banner item: the nearest box holding exactly one item's Dismiss button (more than one = the banner's own space)
    if (inBanner) {
      const dismiss = all(n, idStarts('hubbanner-dismiss-'));
      if (dismiss.length > 1 || t === 'panel:hubbanner.items') break;
      if (dismiss.length === 1) {
        const slug = dismiss[0]!.id.slice('hubbanner-dismiss-'.length);
        const fix = find(n, byId(`hubbanner-fix-${slug}`));
        const name = text(find(n, tag('strong')));
        return spot('banner', { slug, name, fixLabel: text(fix) || 'Fix' }, fix ? ['fix'] : []);
      }
      continue;
    }
    if (t.startsWith('row:mcpfiles/')) {
      const name = text(find(n, tag('strong')));
      if (name) return spot('file', { name, slug: t.slice('row:mcpfiles/'.length) });
    }
    if (t.startsWith('row:mcpgallery/album-')) {
      const name = text(find(n, tag('strong')));
      const shut = /, private$/.test(attr(find(n, tag('button')) ?? n, 'aria-label'));
      if (name) return spot('album', { name, id: t.slice('row:mcpgallery/album-'.length) }, shut ? ['private'] : ['shareable']);
    }
    if (t.startsWith('row:mcpgallery/')) {
      const img = find(n, tag('img'));
      const video = find(n, tag('video'));
      const name = attr(img ?? n, 'alt') || attr(video ?? n, 'aria-label');
      if (name) return spot('media', { name }, [video ? 'video' : 'photo', ...(privateAlbum(galleryPage) ? [] : ['shareable'])]);
    }
    if (t === 'panel:mcpgallery.viewer') {
      const name = text(find(n, tag('strong')));
      const flags = [find(n, byId('mcpgallery-viewer-share')) ? 'shareable' : '', find(n, byId('mcpgallery-viewer-next')) ? 'many' : ''].filter(Boolean);
      return spot('viewer', { name }, flags);
    }
    const icon = attr(n, DESK_ICON_ATTR);
    if (icon) {
      const area = up.map((x) => attr(x, DESK_AREA_ATTR)).find(Boolean) ?? '';
      const name = text(find(n, (x) => (x.getAttribute('class') ?? '').includes('axp-hub-landing-desk-label')));
      return spot('icon', { id: icon, name: name || icon }, [area === 'dock' ? 'pinned' : 'unpinned', attr(n, DESK_EDITING_ATTR) === 'yes' ? 'editing' : 'using']);
    }
    if (PAGE_SPOTS[t]) {
      const flags = t === 'panel:mcpgallery.page'
        ? [find(n, byId('mcpgallery-back')) ? 'album-open' : 'albums', find(n, byId('mcpgallery-select')) ? 'selectable' : ''].filter(Boolean)
        : [];
      return spot(PAGE_SPOTS[t]!, {}, flags);
    }
  }
  return spot(launcher || 'default');
}

export interface MenuContext {
  /** action names registered right now */
  known: Set<string>;
  /** shell pages that are on */
  pages: Set<string>;
}

const fill = (s: string, vars: Record<string, string>): string => s.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');
const holds = (when: string[] | undefined, flags: string[]): boolean => (when ?? []).every((w) => (w.startsWith('!') ? !flags.includes(w.slice(1)) : flags.includes(w)));

/** The items of one target, filled for the spot, with only what works there (an empty submenu goes too). */
export function itemsFor(items: SpotItem[], spot: Spot, ctx: MenuContext): SpotItem[] {
  const works = (action: string): boolean => {
    const [name = '', ...args] = action.split(':');
    if (!ctx.known.has(name)) return false;
    if (name === 'mcpshell.go') return ctx.pages.has(args.join(':'));
    if (name === 'mcpdesktop.home') return args[0] !== spot.launcher;
    return true;
  };
  return items.flatMap((raw): SpotItem[] => {
    if (!holds(raw.when, spot.flags)) return [];
    // an item that needs a value the spot doesn't have (no name read) is left out
    if (raw.action && [...raw.action.matchAll(/\{(\w+)\}/g)].some(([, k]) => !spot.vars[k!])) return [];
    const { when: _when, ...i } = raw;
    const label = i.label ? fill(i.label, spot.vars) : i.label;
    if (i.items) { const sub = itemsFor(i.items, spot, ctx); return sub.length ? [{ ...i, label, items: sub }] : []; }
    if (!i.action) return [];
    const action = fill(i.action, spot.vars);
    return works(action) ? [{ ...i, label, action, ...(i.confirm ? { confirm: fill(i.confirm, spot.vars) } : {}) }] : [];
  });
}

/**
 * The whole menu for a spot: on a thing only its own items (nothing at all when none of them works there); on empty
 * space the page's (or launcher's) own items, then the app-wide ones.
 */
export function menuForSpot(targets: Record<string, SpotItem[]>, spot: Spot, ctx: MenuContext): SpotItem[] {
  if ((THING_SPOTS as readonly string[]).includes(spot.target)) return itemsFor(targets[spot.target] ?? [], spot, ctx);
  const here = spot.target !== 'default' ? itemsFor(targets[spot.target] ?? [], spot, ctx) : [];
  const everywhere = itemsFor(targets.default ?? [], spot, ctx);
  return here.length && everywhere.length ? [...here, { id: 'james-sep', separator: true }, ...everywhere] : [...here, ...everywhere];
}

/** Every action an item list can run (submenus included), as written in the asset. */
export function actionsOf(items: SpotItem[]): string[] {
  return items.flatMap((i) => (i.items ? actionsOf(i.items) : i.action ? [i.action] : []));
}
