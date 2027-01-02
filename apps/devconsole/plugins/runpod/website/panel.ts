/**
 * The Website beside another tab: RunPod's real site next to Pods, Lessons or the chat, or popped out into its own
 * window. Brett can watch what Claude does on the site while he reads the tab it is for.
 *
 *   const panel = createWebsitePanel({ run, windows: () => desktopWindows });
 *   usePanel(panel);
 *   await showWebsiteBeside('lessons')          // the export the rest of the app uses (the chat, the lessons)
 *   panel.popOut()                              // its own window, the desktop's shared one (framework/libs/windows)
 *   panel.dock()                                // back beside the tab it was with
 *   panel.asTab()                               // the Website tab itself
 *   panel.close()
 *   panel.layout(narrow)                        // 'side' (wide) | 'drawer' (a phone: from the bottom) | 'window' | 'tab' | 'closed'
 *   mountWebsitePanel(host, { panel, website, client, narrow })   // draws it where the app keeps room for it
 *
 * Where it sits:
 *   - wide: a side panel at the end of the tab, the tab keeping the rest of the width; it can be made wider or
 *     narrower (three widths, a tap on its edge or the keys); the tab never scrolls sideways because of it
 *   - a phone: a drawer from the bottom over the tab, half or most of the screen; pulled down (or its handle tapped
 *     twice) it closes, pulled up it takes most of the screen
 *   - popped out: a floating window of the desktop's own (lib-windows, `Windows.open`): the same title bar, moves,
 *     full screen and voice as every window. Closing that window puts the Website back beside its tab
 *
 * Every press is a command (`runpod.website.beside|popout|dock|astab|panel.close|panel.size`), so it works by a tap,
 * by voice, REST and MCP alike. Nothing is stored: where the panel is lives only while the app runs (the window's own
 * size and place are the window library's, kept on axHub by the desktop).
 */
import type { BusRun } from '../tabs/contract';
import { mountViewer, WEBSITE_TAB, WEBSITE_TITLE, type BrowserClient, type Timers, type Website } from './viewer';
import type { Highlighter } from './highlight';

/**
 * The part of the desktop's window layer (lib-windows, handed in through `windows`) this panel uses. A plugin imports
 * no framework file, so the shape it needs is written here; the desktop's own `Windows` fits it.
 */
export interface WindowHandle {
  readonly id: string;
  focus(): void;
  close(): boolean;
}
export interface WindowOpenSpec {
  id: string;
  app: { id: string; name: string; icon: string };
  address: string;
  content: (body: any, win: WindowHandle) => void;
  onClose: () => boolean;
  userCaused: boolean;
}
export interface Windows {
  open(spec: WindowOpenSpec): WindowHandle;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type Rec = Record<string, any>;

export type PanelWhere = 'closed' | 'beside' | 'window' | 'tab';
export type PanelLayout = 'closed' | 'side' | 'drawer' | 'window' | 'tab';
/** How much room it takes: of the width beside a tab (wide), of the height over it (a phone's drawer). */
export type PanelSize = 'small' | 'half' | 'large';
export const PANEL_SIZES: readonly PanelSize[] = Object.freeze(['small', 'half', 'large']);
/** The share of the room each size takes, beside a tab and in a drawer. */
export const PANEL_SHARE: Readonly<Record<PanelSize, { side: number; drawer: number }>> = Object.freeze({
  small: { side: 0.34, drawer: 0.4 }, half: { side: 0.5, drawer: 0.6 }, large: { side: 0.66, drawer: 0.9 },
});
/** The window's id when popped out (`<app>--<n>`, the window library's form for another window of an app). */
export const PANEL_WINDOW = 'runpod--website';
export const WEBSITE_PANEL = 'runpod.website.panel';

export const PANEL_COMMAND_IDS = Object.freeze({
  beside: 'website.beside', popOut: 'website.popout', dock: 'website.dock', asTab: 'website.astab',
  close: 'website.panel.close', size: 'website.panel.size',
} as const);

const APP_ADDRESS = 'view:amberx-desktop/panel:runpod';
const PANEL_ADDRESS = `${APP_ADDRESS}/panel:website`;
const cmd = (local: string) => `runpod.${local}`;

export interface PanelAnswer { ok: boolean; said: string; code?: string; [k: string]: unknown }
export interface PanelState { where: PanelWhere; beside: string | null; size: PanelSize }

/** Where the panel is drawn, from where it is and how wide the page is. Pure. */
export function panelLayout(s: Pick<PanelState, 'where' | 'beside'>, narrow: boolean): PanelLayout {
  if (s.where === 'closed') return 'closed';
  if (s.where === 'window') return 'window';
  if (s.where === 'tab') return 'tab';
  if (!s.beside || s.beside === WEBSITE_TAB) return 'tab';
  return narrow ? 'drawer' : 'side';
}

export interface WebsitePanel {
  state(): PanelState;
  layout(narrow: boolean): PanelLayout;
  /** beside this tab (its id); on a phone, a drawer from the bottom */
  showBeside(tab: string, o?: { size?: PanelSize }): Promise<PanelAnswer>;
  /** its own window (the desktop's window library); without one here it stays beside and says so */
  popOut(): PanelAnswer;
  /** back from its window, beside the tab it was with */
  dock(): PanelAnswer;
  /** the Website tab itself */
  asTab(): Promise<PanelAnswer>;
  close(): PanelAnswer;
  size(s: PanelSize | 'bigger' | 'smaller'): PanelAnswer;
  /** the page@1 blocks of the panel's own bar (what it shows, by itself, in the app's page) */
  blocks(o?: { narrow?: boolean }): Rec[];
  onChange(fn: (s: PanelState) => void): () => void;
  /** the window it is in, when popped out */
  window(): WindowHandle | null;
  /** what draws the website into a popped-out window's body (mountWebsitePanel sets it; null = none) */
  drawWith(fn: DrawInto | null): void;
}
export type DrawInto = (body: any, win: WindowHandle) => (() => void) | void;

export function createWebsitePanel(o: {
  run?: BusRun;
  /** the desktop's window layer (lib-windows): what a pop out opens in */
  windows?: () => Windows | null | undefined;
  /** draws the website into the popped-out window's body (mountWebsitePanel hands this in) */
  drawInto?: DrawInto;
  log?: (line: string) => void;
} = {}): WebsitePanel {
  let st: PanelState = { where: 'closed', beside: null, size: 'half' };
  let last: string | null = null;
  let win: WindowHandle | null = null;
  let undraw: (() => void) | null = null;
  let drawer: DrawInto | null = o.drawInto ?? null;
  const listeners = new Set<(s: PanelState) => void>();
  const set = (patch: Partial<PanelState>) => { st = { ...st, ...patch }; for (const f of [...listeners]) { try { f(st); } catch { /* a listener never stops the panel */ } } };
  const closeWindow = () => {
    const w = win; win = null;
    try { undraw?.(); } catch { /* gone */ }
    undraw = null;
    try { w?.close(); } catch { /* gone */ }
  };

  const p: WebsitePanel = {
    state: () => st,
    layout: (narrow) => panelLayout(st, narrow),
    async showBeside(tab, so = {}) {
      const t = String(tab ?? '').trim();
      if (!t) return { ok: false, code: 'bad_tab', said: 'Say which tab the website goes beside.' };
      if (t === WEBSITE_TAB) return p.asTab();
      await o.run?.(cmd('tab.show'), { tab: t }).catch(() => undefined);
      if (win) closeWindow();
      last = t;
      set({ where: 'beside', beside: t, ...(so.size && PANEL_SIZES.includes(so.size) ? { size: so.size } : {}) });
      return { ok: true, said: 'The website is beside the tab. On a phone it opens from the bottom.', where: 'beside', beside: t };
    },
    popOut() {
      const layer = o.windows?.() ?? null;
      if (!layer) return { ok: false, code: 'not_available', said: 'A window cannot be opened here, so the website stays where it is.' };
      if (win) { win.focus(); return { ok: true, said: 'The website is in its own window.', where: 'window' }; }
      const from = st.beside ?? last;
      let opened: WindowHandle;
      try {
        opened = layer.open({
          id: PANEL_WINDOW,
          app: { id: 'runpod', name: `RunPod ${WEBSITE_TITLE}`, icon: 'cloud' },
          address: `${PANEL_ADDRESS}/window`,
          content: (body, w) => { const u = drawer?.(body, w); undraw = typeof u === 'function' ? u : null; },
          onClose: () => {
            // the window's own ✕ (or voice): the website goes back beside the tab it came from
            try { undraw?.(); } catch { /* gone */ }
            undraw = null; win = null;
            set(from ? { where: 'beside', beside: from } : { where: 'closed', beside: null });
            return true;
          },
          userCaused: true,
        });
      } catch (e) {
        o.log?.(`the website window did not open: ${String((e as Error)?.message ?? e).slice(0, 120)}`);
        return { ok: false, code: 'failed', said: 'The window did not open, so the website stays where it is.' };
      }
      win = opened;
      if (from) last = from;
      set({ where: 'window' });
      return { ok: true, said: 'The website is in its own window. Close the window to put it back beside the tab.', where: 'window' };
    },
    dock() {
      if (st.where !== 'window') return { ok: true, said: st.where === 'beside' ? 'The website is already beside the tab.' : 'The website is not in a window.' };
      closeWindow();
      if (last) { set({ where: 'beside', beside: last }); return { ok: true, said: 'The website is back beside the tab.', where: 'beside', beside: last }; }
      set({ where: 'closed', beside: null });
      return { ok: true, said: 'The window is closed.', where: 'closed' };
    },
    async asTab() {
      if (win) closeWindow();
      await o.run?.(cmd('tab.show'), { tab: WEBSITE_TAB }).catch(() => undefined);
      set({ where: 'tab', beside: null });
      return { ok: true, said: 'The website is in its own tab.', where: 'tab' };
    },
    close() {
      if (st.where === 'closed') return { ok: true, said: 'The website panel is not open.' };
      if (win) closeWindow();
      set({ where: 'closed', beside: null });
      return { ok: true, said: 'The website panel is closed. The site keeps running; open it again from the Website tab.', where: 'closed' };
    },
    size(s) {
      const i = PANEL_SIZES.indexOf(st.size);
      const next = s === 'bigger' ? PANEL_SIZES[Math.min(PANEL_SIZES.length - 1, i + 1)]! : s === 'smaller' ? PANEL_SIZES[Math.max(0, i - 1)]! : s;
      if (!PANEL_SIZES.includes(next)) return { ok: false, code: 'bad_size', said: 'The panel is small, half or large.' };
      set({ size: next });
      return { ok: true, said: `The website panel is ${next === 'half' ? 'half the room' : next}.`, size: next };
    },
    blocks(bo = {}) { return panelBlocks(st, !!bo.narrow); },
    onChange(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    window: () => win,
    drawWith(fn) { drawer = fn; },
  };
  return p;
}

/** The panel's bar as page@1 blocks: what it is beside, and its presses. Pure. */
export function panelBlocks(s: PanelState, narrow: boolean): Rec[] {
  const lay = panelLayout(s, narrow);
  if (lay === 'closed' || lay === 'tab') return [];
  const I = PANEL_COMMAND_IDS;
  const act = (id: string, label: string, local: string, more: Rec = {}): Rec => ({ id, label, command: cmd(local), address: `${PANEL_ADDRESS}/button:${id}`, ...more });
  const items: Rec[] = lay === 'window'
    ? [act('dock', 'Put back', I.dock, { icon: 'dock', hint: 'Back beside the tab it was with' })]
    : [
        act('popout', 'Pop out', I.popOut, { icon: 'window', hint: 'Its own window, to move and size as you like' }),
        act('astab', 'Open as a tab', I.asTab, { icon: 'expand', hint: 'The Website tab itself' }),
        ...(narrow ? [] : [
          act('smaller', 'Narrower', I.size, { icon: 'minus', args: { size: 'smaller' }, hint: 'Give the tab more room', ...(s.size === 'small' ? { disabled: 'It is as narrow as it goes' } : {}) }),
          act('bigger', 'Wider', I.size, { icon: 'plus', args: { size: 'bigger' }, hint: 'Give the website more room', ...(s.size === 'large' ? { disabled: 'It is as wide as it goes' } : {}) }),
        ]),
        act('close', 'Close', I.close, { icon: 'x', hint: 'Close the panel; the site keeps running' }),
      ];
  return [{ kind: 'toolbar', id: 'website-panel-bar', label: 'Website panel', groups: [{ label: 'Website', items }] }];
}

/* ------------------------------------------------------------------ the commands */

export type PanelRun = (args: Rec, o?: { run?: BusRun }) => Promise<PanelAnswer>;
export function panelCommands(p: WebsitePanel): Record<string, PanelRun> {
  const I = PANEL_COMMAND_IDS;
  const s = (v: unknown) => (typeof v === 'string' ? v : '').trim();
  return {
    [I.beside]: (a) => p.showBeside(s(a.tab ?? a.words).replace(/^(?:show\s+)?(?:the\s+)?website\s+(?:beside|next to|with)\s+(?:the\s+)?/i, '').replace(/\s+tab$/i, '') || p.state().beside || 'pods', { size: a.size }),
    [I.popOut]: async () => p.popOut(),
    [I.dock]: async () => p.dock(),
    [I.asTab]: () => p.asTab(),
    [I.close]: async () => p.close(),
    [I.size]: async (a) => p.size((s(a.size) || (/small|narrow|less/i.test(s(a.words)) ? 'smaller' : 'bigger')) as any),
  };
}

let shared: WebsitePanel | null = null;
/** The app's one panel (set by the app). */
export const usePanel = (p: WebsitePanel | null): void => { shared = p; };
export const currentPanel = (): WebsitePanel | null => shared;

/**
 * Show the website beside this tab: for the other parts of the app (the chat, the lessons). Wide, a side panel;
 * on a phone, a drawer from the bottom. With no panel here it answers so, without breaking anything.
 */
export async function showWebsiteBeside(tab: string, o: { panel?: WebsitePanel | null; size?: PanelSize } = {}): Promise<PanelAnswer> {
  const p = o.panel ?? shared;
  if (!p) return { ok: false, code: 'not_available', said: 'The website panel is not here. Open the Website tab instead.' };
  return p.showBeside(tab, { size: o.size });
}

/* ------------------------------------------------------------------ drawn */

/**
 * Draws the panel on `host` (the room the app keeps beside its tab, or over it on a phone): its bar (the toolbar's
 * presses, each running its command through `run`), and the live website (mountViewer). Popped out, the website
 * moves into the window's body and the panel's place is empty. Layout only: sizes are shares of the room and the
 * theme's spacing tokens, the controls are the framework's (`fx-btn`). Answers the remover.
 */
export function mountWebsitePanel(host: any, o: {
  panel: WebsitePanel; website: Website; client: Pick<BrowserClient, 'stream'>; narrow(): boolean;
  run(command: string, args?: Rec): unknown; document?: any; timers?: Timers; highlighter?: Highlighter | null; url?: any;
}): { remove(): void; draw(): void } {
  const doc = o.document ?? host.ownerDocument;
  const box = doc.createElement('aside');
  box.className = 'axp-runpod-panel';
  box.setAttribute('aria-label', 'RunPod\'s site, beside the tab');
  box.setAttribute('data-axf-target', PANEL_ADDRESS);
  box.style.display = 'none';
  box.style.flexDirection = 'column';
  box.style.gap = 'var(--fx-space)';
  box.style.minWidth = '0';
  box.style.overflow = 'hidden';
  const grip = doc.createElement('button');
  grip.className = 'fx-btn fx-btn--quiet axp-runpod-panel__grip';
  grip.setAttribute('aria-label', 'Drag up or down to size the website; tap to switch between half and most of the screen');
  grip.setAttribute('data-axf-target', `${PANEL_ADDRESS}/grip`);
  grip.style.touchAction = 'none';
  grip.style.alignSelf = 'stretch';
  const bar = doc.createElement('div');
  bar.className = 'axp-runpod-panel__bar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Website panel');
  bar.setAttribute('data-axf-toolbar', 'runpod-website-panel');
  bar.style.display = 'flex';
  bar.style.flexWrap = 'wrap';
  bar.style.gap = 'var(--fx-space)';
  bar.style.alignItems = 'center';
  const title = doc.createElement('strong');
  title.className = 'axp-runpod-panel__title';
  title.textContent = WEBSITE_TITLE;
  title.style.flex = '1 1 auto';
  bar.append(title);
  const body = doc.createElement('div');
  body.className = 'axp-runpod-panel__body';
  body.style.flex = '1 1 auto';
  body.style.minHeight = '0';
  body.style.overflow = 'auto';
  box.append(grip, bar, body);
  host.append(box);

  let viewer: { remove(): void } | null = null;
  let where: any = null;
  const mount = (into: any) => {
    if (viewer && where === into) return;
    viewer?.remove();
    viewer = mountViewer(into, { website: o.website, client: o.client, document: doc, timers: o.timers, highlighter: o.highlighter, ...(o.url ? { url: o.url } : {}) });
    where = into;
  };
  const unmount = () => { viewer?.remove(); viewer = null; where = null; };

  // the pop out draws into the window's body; closing it puts the viewer back here
  const drawInto = (wbody: any) => { mount(wbody); return () => { if (where === wbody) unmount(); }; };
  o.panel.drawWith(drawInto);

  const buttons = new Map<string, any>();
  function drawBar(blocks: Rec[]) {
    const items: Rec[] = blocks[0]?.groups?.[0]?.items ?? [];
    for (const [id, b] of buttons) if (!items.some((i) => i.id === id)) { b.remove(); buttons.delete(id); }
    for (const it of items) {
      let b = buttons.get(it.id);
      if (!b) {
        b = doc.createElement('button');
        b.className = 'fx-btn fx-btn--quiet';
        b.addEventListener('click', () => { if (!b.disabled) o.run(b.getAttribute('data-axf-command'), JSON.parse(b.getAttribute('data-axf-args') || '{}')); });
        buttons.set(it.id, b);
        bar.append(b);
      }
      b.textContent = it.label;
      b.title = it.disabled ? String(it.disabled) : String(it.hint ?? it.label);
      b.setAttribute('aria-label', it.label);
      b.setAttribute('data-axf-target', it.address);
      b.setAttribute('data-axf-command', it.command);
      b.setAttribute('data-axf-args', JSON.stringify(it.args ?? {}));
      b.disabled = !!it.disabled;
    }
  }

  function draw() {
    const narrow = !!o.narrow();
    const s = o.panel.state();
    const lay = panelLayout(s, narrow);
    box.setAttribute('data-axf-panel', lay);
    drawBar(o.panel.blocks({ narrow }));
    const st = box.style;
    if (lay === 'closed' || lay === 'tab') { st.display = 'none'; if (where === body) unmount(); return; }
    st.display = 'flex';
    if (lay === 'window') { st.display = 'none'; return; } // the window's body has it
    mount(body);
    grip.style.display = lay === 'drawer' ? 'block' : 'none';
    const share = PANEL_SHARE[s.size];
    if (lay === 'side') {
      st.position = 'relative'; st.inset = ''; st.left = ''; st.right = ''; st.bottom = '';
      st.flex = `0 0 ${Math.round(share.side * 100)}%`;
      st.maxWidth = `${Math.round(share.side * 100)}%`;
      st.height = '100%'; st.maxHeight = '';
      st.borderInlineStart = 'var(--fx-border-w) solid var(--fx-border)';
      st.borderTop = '';
      st.padding = 'var(--fx-space)';
      st.background = 'var(--fx-surface)';
      st.zIndex = '';
    } else {
      // a phone: a drawer from the bottom, over the tab, the tab still showing above it
      st.position = 'fixed'; st.left = '0'; st.right = '0'; st.bottom = '0';
      st.flex = ''; st.maxWidth = '100%';
      st.height = `${Math.round(share.drawer * 100)}dvh`; st.maxHeight = '100dvh';
      st.borderInlineStart = '';
      st.borderTop = 'var(--fx-border-w) solid var(--fx-border)';
      st.borderTopLeftRadius = 'var(--fx-radius-lg)'; st.borderTopRightRadius = 'var(--fx-radius-lg)';
      st.padding = 'var(--fx-space)';
      st.paddingBottom = 'calc(var(--fx-space) + env(safe-area-inset-bottom))';
      st.background = 'var(--fx-surface)';
      st.zIndex = '2';
    }
  }

  // the drawer's grip: drag up = bigger, down = smaller, down past the smallest = closed; a tap = half / large
  let drag: { y: number; moved: boolean } | null = null;
  const view = () => doc.defaultView?.innerHeight || 1;
  const offs: Array<() => void> = [];
  const on = (el: any, ev: string, fn: (e: any) => void) => { el.addEventListener(ev, fn); offs.push(() => el.removeEventListener(ev, fn)); };
  on(grip, 'pointerdown', (e) => { grip.setPointerCapture?.(e.pointerId); drag = { y: e.clientY, moved: false }; });
  on(grip, 'pointermove', (e) => { if (drag && Math.abs(e.clientY - drag.y) > view() * 0.02) drag.moved = true; });
  on(grip, 'pointerup', (e) => {
    const d = drag; drag = null;
    if (!d) return;
    const share = (d.y - e.clientY) / view();
    if (!d.moved) { o.run(cmd(PANEL_COMMAND_IDS.size), { size: o.panel.state().size === 'large' ? 'half' : 'large' }); return; }
    if (share > 0.1) o.run(cmd(PANEL_COMMAND_IDS.size), { size: 'bigger' });
    else if (share < -0.1) o.run(cmd(o.panel.state().size === 'small' ? PANEL_COMMAND_IDS.close : PANEL_COMMAND_IDS.size), { size: 'smaller' });
  });
  on(grip, 'keydown', (e) => {
    if (e.key === 'ArrowUp') { e.preventDefault?.(); o.run(cmd(PANEL_COMMAND_IDS.size), { size: 'bigger' }); }
    if (e.key === 'ArrowDown') { e.preventDefault?.(); o.run(cmd(PANEL_COMMAND_IDS.size), { size: 'smaller' }); }
    if (e.key === 'Escape') { e.preventDefault?.(); o.run(cmd(PANEL_COMMAND_IDS.close), {}); }
  });
  const offChange = o.panel.onChange(() => draw());
  draw();
  return {
    draw,
    remove() { offChange(); offs.forEach((f) => f()); unmount(); for (const b of buttons.values()) b.remove(); buttons.clear(); box.remove(); o.panel.drawWith(null); },
  };
}
