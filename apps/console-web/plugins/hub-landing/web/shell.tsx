/**
 * James's shell (`home: "shell"` on the landing page document, server/landing.py): everything in one screen. A nav
 * menu (Files, Media → Photos and Videos, ChatGPT setup, Settings) opens each page in the shell's main area without
 * leaving it: a top bar with a dropdown for Media on wide screens, a drawer behind a menu button on the phone. The
 * page you are on is lit in the nav and named above the main area. Every page stays mounted once opened (only hidden
 * while another shows), so its state survives switching. A page that opens another console screen of the shell
 * (Photos sets the gallery to photos and opens it, a page's "All files" button) is caught and shown in the shell
 * instead (captureInShell). The same switch as the desktop picks it (landing page, desktop or shell) and it is saved.
 *
 * There is no application menu bar on any of James's launchers (Brett, Dec 18 2026): the nav menu is the only menu
 * bar, and shell.css takes the console's menu bar off the frame while a launcher is on screen (data-axp-hub-launcher).
 * Right-click menus stay. Framework controls and engine classes only (Button, MenuList, fx-nav, fx-popover); shell.css
 * only lays things out. Every action is a command (`function:mcpshell.<x>`, registerShellActions).
 */
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import type { AxfRuntime, MenuItem } from '@console/axf/core';
import { Icon, IconButton, MenuList, Note, useAxfState, useRuntime } from '@console/axf/react';
import { LANDING_VIEW, LandingSettingsPanel, landingPage, type Landing } from './landing';
import { useAdminOnly } from './adminLog';
import './shell.css';

export const SHELL_TITLE = 'Shell';
/** The attribute every launcher's root carries; shell.css hides the console's menu bar while one is on screen. */
export const LAUNCHER_ATTR = 'data-axp-hub-launcher';

export interface ShellPageDef {
  id: string; label: string; icon: string;
  /** The console screen it shows in the main area (none = the shell draws it itself: Settings). */
  view?: string;
  /** A command run when it is picked (sets the gallery to photos or videos); the screen it opens is caught. */
  run?: string;
  /** The nav group it sits under (a dropdown on wide screens, a submenu in the drawer). */
  group?: string;
}
export const SHELL_GROUPS: Record<string, { label: string; icon: string }> = { media: { label: 'Media', icon: 'grid' } };
export const SHELL_PAGES: readonly ShellPageDef[] = [
  { id: 'files', label: 'Files', icon: 'folder', view: 'mcp-files' },
  { id: 'photos', label: 'Photos', icon: 'grid', view: 'mcp-gallery', run: 'mcpgallery.photos', group: 'media' },
  { id: 'videos', label: 'Videos', icon: 'play', view: 'mcp-gallery', run: 'mcpgallery.videos', group: 'media' },
  { id: 'chatgpt', label: 'ChatGPT setup', icon: 'sparkles', view: 'mcp-chatgpt' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
];
const SETTINGS_KEY = 'shell:settings';
/** What a page mounts as: pages on the same screen (Photos and Videos) share one mounted copy. */
const keyOf = (p: ShellPageDef): string => p.view ?? `shell:${p.id}`;

/** A page shows only while what it shows is there (no dead nav items when Files, Gallery or ChatGPT is off). */
export function pageWorks(rt: AxfRuntime, p: ShellPageDef): boolean {
  return !p.view || p.view in rt.uiRenderers.views;
}
export const shellPages = (rt: AxfRuntime): ShellPageDef[] => SHELL_PAGES.filter((p) => pageWorks(rt, p));
const findPage = (w: string): ShellPageDef | undefined => {
  const k = w.trim().toLowerCase();
  return SHELL_PAGES.find((p) => p.id === k) ?? SHELL_PAGES.find((p) => p.label.toLowerCase() === k);
};

/* ---------- the shell's own state: the page shown, the pages mounted, the drawer and the dropdown ---------- */

interface ShellState { page: string; mounted: string[]; drawer: boolean; drop: string }
let shell: ShellState = { page: '', mounted: [], drawer: false, drop: '' };
const listeners = new Set<() => void>();
const setShell = (p: Partial<ShellState>) => { shell = { ...shell, ...p }; for (const l of listeners) l(); };
export const shellState = { get: (): ShellState => shell, subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; } };
const useShell = (): ShellState => useSyncExternalStore(shellState.subscribe, shellState.get);
const mount = (key: string): string[] => (shell.mounted.includes(key) ? shell.mounted : [...shell.mounted, key]);

const homeIs = (h: string): boolean => (landingPage.get().saved as (Landing & { home?: string }) | null)?.home === h;
/** True while the shell is what James sees (the landing view, saved as shell, not being edited). */
export const shellShowing = (rt: AxfRuntime): boolean => rt.getState().view === LANDING_VIEW && homeIs('shell') && !landingPage.get().editing;

/** Shows a page in the shell's main area (opening the shell when it isn't on screen). */
export function showPage(rt: AxfRuntime, p: ShellPageDef): void {
  setShell({ page: p.id, mounted: mount(keyOf(p)), drawer: false, drop: '' });
  if (rt.getState().view !== LANDING_VIEW) rt.navigate(LANDING_VIEW);
  // the command opens its screen; captureInShell brings it back into the shell
  if (p.run && rt.actions.get(p.run)) rt.dispatch(p.run);
}

/**
 * While the shell is on screen, a page that opens one of the shell's screens (rt.navigate) stays in the shell: the
 * view change is caught as it happens and turned back, so the shell (and every page it keeps mounted) never unmounts.
 */
let captureOn = false;
export function captureInShell(rt: AxfRuntime): void {
  if (captureOn) return;
  captureOn = true;
  let last = rt.getState().view;
  rt.subscribe(() => {
    const v = rt.getState().view;
    const was = last;
    last = v;
    if (was !== LANDING_VIEW || v === was || !homeIs('shell') || landingPage.get().editing) return;
    const cur = SHELL_PAGES.find((p) => p.id === shell.page);
    const p = cur?.view === v ? cur : SHELL_PAGES.find((x) => x.view === v);
    if (!p) return;
    setShell({ page: p.id, mounted: mount(keyOf(p)), drawer: false, drop: '' });
    last = LANDING_VIEW;
    rt.navigate(LANDING_VIEW);
  });
}

/* ---------- commands: what the nav, voice and remote callers run ---------- */

export function registerShellActions(rt: AxfRuntime, setHome: (rt: AxfRuntime, home: 'shell') => Promise<boolean>): void {
  const open = () => rt.navigate(LANDING_VIEW);
  rt.actions.register('mcpshell.open', () => { open(); if (!homeIs('shell')) void setHome(rt, 'shell'); }, { label: 'Shell: show everything in one screen (instead of the landing page or the desktop)', effect: 'write' });
  rt.actions.register('mcpshell.go', ([...w]) => {
    const p = findPage(w.join(':'));
    if (!p || !pageWorks(rt, p)) { rt.toast(`No page "${w.join(':')}" in the shell. Pages: ${shellPages(rt).map((x) => x.label).join(', ')}.`, 'warning', SHELL_TITLE); return; }
    if (!homeIs('shell')) void setHome(rt, 'shell');
    showPage(rt, p);
  }, { label: 'Shell: open a page in it (files, photos, videos, chatgpt or settings)', params: true, effect: 'navigate' });
  rt.actions.register('mcpshell.menu', () => { open(); setShell({ drawer: !shell.drawer, drop: '' }); }, { label: 'Shell: open or close the menu (the drawer on the phone)', effect: 'navigate' });
  rt.actions.register('mcpshell.where', () => {
    const p = SHELL_PAGES.find((x) => x.id === shell.page);
    rt.toast(shellShowing(rt) && p ? `You're on ${p.group ? `${SHELL_GROUPS[p.group]?.label} › ` : ''}${p.label}.` : 'The shell isn\'t on screen.', 'info', SHELL_TITLE);
  }, { label: 'Shell: say which page is open', effect: 'read' });
  captureInShell(rt);
}

/* ---------- the nav: a top bar with dropdowns, or a drawer ---------- */

interface NavEntry { id: string; label: string; icon: string; page?: ShellPageDef; kids?: ShellPageDef[] }
/** The nav in order: pages, and a group where pages share one (only pages that work, groups with something in them). */
function navEntries(pages: ShellPageDef[]): NavEntry[] {
  const out: NavEntry[] = [];
  for (const p of pages) {
    if (!p.group) { out.push({ id: p.id, label: p.label, icon: p.icon, page: p }); continue; }
    const g = out.find((e) => e.id === p.group);
    if (g) g.kids!.push(p);
    else out.push({ id: p.group, label: SHELL_GROUPS[p.group]?.label ?? p.group, icon: SHELL_GROUPS[p.group]?.icon ?? 'box', kids: [p] });
  }
  return out;
}
const menuItems = (entries: NavEntry[]): MenuItem[] => entries.map((e) => (e.kids
  ? { id: `shell-${e.id}`, label: e.label, icon: e.icon, items: e.kids.map((k) => ({ id: `shell-${k.id}`, label: k.label, icon: k.icon, action: `mcpshell.go:${k.id}` })) }
  : { id: `shell-${e.id}`, label: e.label, icon: e.icon, action: `mcpshell.go:${e.id}` })) as MenuItem[];

/** Closes the open dropdown or drawer on a press outside it. */
function useOutside(on: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!on) return;
    const out = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) close(); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('pointerdown', out);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('pointerdown', out); window.removeEventListener('keydown', esc); };
  }, [on, close]);
  return ref;
}
const closeAll = () => setShell({ drawer: false, drop: '' });

function TopBar({ entries, page }: { entries: NavEntry[]; page: ShellPageDef | undefined }) {
  const rt = useRuntime();
  const s = useShell();
  const ref = useOutside(!!s.drop, closeAll);
  return (
    <div ref={ref} className="axp-hub-landing-shell-bar">
      <nav className="fx-nav fx-nav--list" data-orient="horizontal" aria-label="Shell menu" data-axf-nav="mcp-shell">
        <div className="fx-nav__section">
          {entries.map((e) => {
            const here = e.page ? e.page.id === page?.id : !!e.kids?.some((k) => k.id === page?.id);
            if (!e.kids) return (
              <button key={e.id} type="button" className={`fx-nav__item${here ? ' is-active' : ''}`} aria-current={here ? 'page' : undefined} data-axf-target={`button:mcpshell.${e.id}`} onClick={() => showPage(rt, e.page!)}>
                <Icon name={e.icon} size={17} /><span className="fx-nav__text">{e.label}</span>
              </button>
            );
            const open = s.drop === e.id;
            return (
              <div key={e.id} className="axp-hub-landing-shell-group">
                <button type="button" className={`fx-nav__item${here ? ' is-active' : ''}`} aria-haspopup="menu" aria-expanded={open} data-axf-target={`button:mcpshell.${e.id}`} onClick={() => setShell({ drop: open ? '' : e.id })}>
                  <Icon name={e.icon} size={17} /><span className="fx-nav__text">{e.label}{here && page ? ` › ${page.label}` : ''}</span><Icon name="chevron-down" size={14} />
                </button>
                {open && (
                  <div className="fx-popover axp-hub-landing-shell-drop" role="group" aria-label={e.label}>
                    <MenuList items={menuItems(e.kids!.map((k) => ({ id: k.id, label: k.label, icon: k.icon, page: k })))} onDone={closeAll} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </nav>
    </div>
  );
}

function Drawer({ entries, page }: { entries: NavEntry[]; page: ShellPageDef | undefined }) {
  const s = useShell();
  const ref = useOutside(s.drawer, closeAll);
  const group = page?.group ? SHELL_GROUPS[page.group]?.label : '';
  return (
    <div ref={ref} className="axp-hub-landing-shell-bar">
      <div className="fx-row fx-row--tight">
        <IconButton icon={s.drawer ? 'x' : 'menu'} label={s.drawer ? 'Close the menu' : 'Open the menu'} aria-expanded={s.drawer} data-axf-target="button:mcpshell.menu" onClick={() => setShell({ drawer: !s.drawer, drop: '' })} />
        <strong>{group ? `${group} › ` : ''}{page?.label ?? SHELL_TITLE}</strong>
      </div>
      {s.drawer && (
        <div className="fx-popover axp-hub-landing-shell-drawer" role="dialog" aria-label="Shell menu">
          <MenuList items={menuItems(entries)} onDone={closeAll} />
        </div>
      )}
    </div>
  );
}

/* ---------- the shell ---------- */

function MountedPage({ k }: { k: string }): ReactNode {
  const rt = useRuntime();
  if (k === SETTINGS_KEY) return <LandingSettingsPanel where="shell" />;
  const v = rt.uiRenderers.views[k];
  return v ? (v.render() as ReactNode) : <Note tone="warning">This page isn't in this console any more.</Note>;
}

export function ShellPage() {
  const rt = useRuntime();
  useAxfState();
  const s = useShell();
  const pages = shellPages(rt);
  const page = pages.find((p) => p.id === s.page) ?? pages[0];
  const narrow = 'data-fx-narrow' in rt.viewportAttrs();
  const walled = useAdminOnly();
  // the first page shows at once (Photos and Videos run their command when picked)
  useEffect(() => { if (page && !shell.mounted.includes(keyOf(page))) setShell({ page: page.id, mounted: mount(keyOf(page)) }); }, [page]);
  // walled: signed in only as admin, the shell draws none of James's pages (Files, Media, ChatGPT, Settings)
  if (walled) return <Note>Signed in as admin: James's pages aren't shown to the admin login. Open the landing page for the admin panel.</Note>;
  if (!page) return <Note tone="warning">Nothing to show in the shell yet: Files, the Gallery and the ChatGPT setup are all off.</Note>;
  const entries = navEntries(pages);
  const showing = keyOf(page);
  const live = s.mounted.filter((k) => k === SETTINGS_KEY || k in rt.uiRenderers.views);
  return (
    <div className="axp-hub-landing-shell" {...{ [LAUNCHER_ATTR]: 'shell' }} data-axf-target="panel:mcpshell.page">
      {narrow ? <Drawer entries={entries} page={page} /> : <TopBar entries={entries} page={page} />}
      <main className="axp-hub-landing-shell-main" aria-label={page.label}>
        {!narrow && <p className="fx-small fx-muted" aria-live="polite">{page.group ? `${SHELL_GROUPS[page.group]?.label} › ` : ''}{page.label}</p>}
        {live.map((k) => (
          <section key={k} hidden={k !== showing} aria-label={k === showing ? page.label : undefined} data-axf-target={`panel:mcpshell.${k.replace(/[^a-z0-9-]/g, '-')}`}>
            <MountedPage k={k} />
          </section>
        ))}
      </main>
    </div>
  );
}
