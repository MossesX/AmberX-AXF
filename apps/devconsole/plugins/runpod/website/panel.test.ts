/**
 * The Website beside another tab (website/panel.ts): a side panel when wide, a drawer from the bottom on a phone,
 * popped out into the desktop's own window.
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/website/panel.test.ts
 *
 * Made-up answers only: a made-up browser service, a made-up window layer (the calls of framework/libs/windows'
 * `Windows` the panel uses) and a made-up page. Nothing reaches RunPod or a real browser.
 *
 * Fails when:
 *   - wide, the website is not a side panel beside the tab (the tab keeping the rest), or can push the page sideways
 *   - on a phone, it is not a drawer from the bottom, or its grip does not size it and pull it closed
 *   - Pop out does not open a window of the desktop's window layer with the live website in it, or closing that
 *     window does not put the website back beside its tab
 *   - "show the website beside this tab" (the export the chat uses) does not, or breaks with no panel here
 *   - the panel's bar is not valid page@1, a piece cannot be picked in edit mode, a press is not a command, or an
 *     action does not work by voice
 */
import { pageProblems } from '../../../../../framework/core/engines/page';
import { editPageProblems } from '../../../../../framework/core/edit-pages';
import { ICON_NAMES } from '../../../../../framework/core/icon-names';
import {
  createWebsitePanel, currentPanel, mountWebsitePanel, panelCommands, panelLayout, showWebsiteBeside, usePanel,
  PANEL_COMMAND_IDS, PANEL_WINDOW,
} from './panel';
import { createWebsite, WEBSITE_TAB, type BrowserClient, type SessionView } from './viewer';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
let passed = 0;
let failed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 600)}` : ''}`);
};

class El {
  children: El[] = []; parent: El | null = null; style: Record<string, string> = {}; attrs: Record<string, string> = {}; textContent = '';
  value = ''; src = ''; className = ''; tabIndex = -1; alt = ''; draggable = true; naturalWidth = 0; naturalHeight = 0; onload: null | (() => void) = null;
  disabled = false; title = '';
  listeners = new Map<string, Array<(e: any) => void>>();
  rect = { left: 0, top: 0, width: 0, height: 0 };
  constructor(public tag: string, public ownerDocument: any) {}
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  getAttribute(k: string) { return this.attrs[k] ?? null; }
  append(...c: El[]) { for (const x of c) { x.remove(); x.parent = this; this.children.push(x); } }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((x) => x !== this); this.parent = null; }
  addEventListener(ev: string, fn: (e: any) => void) { this.listeners.set(ev, [...(this.listeners.get(ev) ?? []), fn]); }
  removeEventListener(ev: string, fn: (e: any) => void) { this.listeners.set(ev, (this.listeners.get(ev) ?? []).filter((f) => f !== fn)); }
  fire(ev: string, e: any = {}) { for (const f of this.listeners.get(ev) ?? []) f({ target: this, preventDefault() { /* made up */ }, ...e }); }
  focus() { /* made up */ }
  setPointerCapture() { /* made up */ }
  getBoundingClientRect() { return this.rect; }
}
const madeUpDocument = () => { const d: any = { defaultView: { innerHeight: 900 } }; d.createElement = (t: string) => new El(t, d); return d; };
const find = (el: El, pred: (e: El) => boolean): El | null => { if (pred(el)) return el; for (const c of el.children) { const f = find(c, pred); if (f) return f; } return null; };

function madeUpService() {
  const session: SessionView = { state: 'running', address: 'https://console.runpod.io/' };
  const client: BrowserClient = {
    session: async () => ({ ok: true, data: session }), start: async () => ({ ok: true, data: session }),
    input: async () => ({ ok: true, data: session }), handBack: async () => ({ ok: true, data: session }), forget: async () => ({ ok: true, data: {} }),
    stream: async () => ({ ok: false, code: 'unreachable', message: 'no picture in this test' }),
  };
  return client;
}

/** The calls of lib-windows' `Windows` the panel uses: open, and the window's close. */
function madeUpWindows(doc: any) {
  const opened: any[] = [];
  const layer: any = {
    opened,
    open(spec: any) {
      const body = new El('div', doc);
      const w: any = { id: spec.id, body, node: new El('section', doc), bar: new El('div', doc), closed: false, focused: 0, spec, focus() { w.focused++; }, close() { if (w.closed) return true; if (spec.onClose?.() === false) return false; w.closed = true; return true; } };
      if (typeof spec.content === 'function') spec.content(body, w);
      opened.push(w);
      return w;
    },
  };
  return layer;
}

async function placement() {
  check('beside a tab: a side panel when wide, a drawer from the bottom on a phone', panelLayout({ where: 'beside', beside: 'pods' }, false) === 'side' && panelLayout({ where: 'beside', beside: 'lessons' }, true) === 'drawer');
  check('beside its own tab it is just the Website tab', panelLayout({ where: 'beside', beside: WEBSITE_TAB }, false) === 'tab');
  check('popped out it is a window, phone or wide', panelLayout({ where: 'window', beside: 'pods' }, true) === 'window' && panelLayout({ where: 'window', beside: 'pods' }, false) === 'window');

  const runs: Array<[string, any]> = [];
  const p = createWebsitePanel({ run: async (c, a) => { runs.push([c, a]); return { ok: true } as any; } });
  const r = await p.showBeside('pods');
  check('showing it beside Pods puts Pods in view with the website beside it', r.ok && p.state().where === 'beside' && p.state().beside === 'pods' && runs.some(([c, a]) => c === 'runpod.tab.show' && a.tab === 'pods'), { r, runs });
  const popNo = p.popOut();
  check('with no window layer here, Pop out says so and the website stays beside the tab', !popNo.ok && popNo.code === 'not_available' && p.state().where === 'beside');
  const ownTab = await p.showBeside(WEBSITE_TAB);
  check('beside the Website tab itself is the Website tab', ownTab.ok && p.state().where === 'tab');
  const bad = await p.showBeside('');
  check('with no tab named it asks which', !bad.ok && bad.code === 'bad_tab');

  // the bar, phone and wide
  await p.showBeside('lessons');
  const cmds = panelCommands(p);
  for (const narrow of [true, false]) {
    const where = narrow ? 'phone' : 'wide';
    const blocks = p.blocks({ narrow });
    const doc = { $axf: 'page@1', kind: 'page', screen: 'runpod', title: 'RunPod', address: 'view:amberx-desktop/panel:runpod', asset: 'page:runpod', ...(narrow ? { narrow: true } : {}), blocks };
    check(`${where}: the panel's bar is valid page@1`, !pageProblems(doc as any).length, pageProblems(doc as any));
    check(`${where}: every piece can be picked in edit mode`, !editPageProblems(doc as any).length, editPageProblems(doc as any));
    const items = blocks[0]?.groups?.[0]?.items ?? [];
    const notCmd = items.filter((i: any) => !String(i.command).startsWith('runpod.') || !cmds[String(i.command).slice('runpod.'.length)]);
    check(`${where}: every press is one of the panel's commands`, items.length >= 3 && !notCmd.length, notCmd);
    const icons = items.filter((i: any) => i.icon && !(ICON_NAMES as readonly string[]).includes(i.icon));
    check(`${where}: every icon is one of the framework's`, !icons.length, icons.map((i: any) => i.icon));
    check(`${where}: Pop out, Open as a tab and Close are there`, ['popout', 'astab', 'close'].every((id) => items.some((i: any) => i.id === id)), items.map((i: any) => i.id));
  }
  check('wide, it can be made wider or narrower; on a phone the drawer\'s grip does that', p.blocks({}).some((b) => b.groups[0].items.some((i: any) => i.id === 'bigger')) && !p.blocks({ narrow: true })[0].groups[0].items.some((i: any) => i.id === 'bigger'));
  const sz = p.size('bigger');
  check('Wider: from half to large', sz.ok && p.state().size === 'large');
  p.size('bigger');
  check('and no further than large (the button says so)', p.state().size === 'large' && p.blocks({})[0].groups[0].items.find((i: any) => i.id === 'bigger').disabled);
  p.size('half');
}

async function drawn() {
  const doc = madeUpDocument();
  const client = madeUpService();
  const website = createWebsite({ client });
  await website.refresh();
  const layer = madeUpWindows(doc);
  let narrow = false;
  const p = createWebsitePanel({ windows: () => layer });
  const cmds = panelCommands(p);
  const run = (c: string, a: any = {}) => cmds[c.replace(/^runpod\./, '')]?.(a);
  const host = new El('div', doc);
  const m = mountWebsitePanel(host, { panel: p, website, client, narrow: () => narrow, run, document: doc, url: { createObjectURL: () => 'blob:1', revokeObjectURL: () => undefined } });
  const box = host.children[0]!;
  check('closed, the panel takes no room', box.style.display === 'none' && box.attrs['data-axf-panel'] === 'closed');

  // wide: a side panel
  await p.showBeside('pods');
  check('wide: a side panel at the end of the tab, the tab keeping the rest', box.attrs['data-axf-panel'] === 'side' && box.style.display === 'flex' && box.style.position === 'relative' && box.style.flex === '0 0 50%' && box.style.maxWidth === '50%', box.style);
  check('wide: it never pushes the page sideways (it shrinks, its inside scrolls)', box.style.minWidth === '0' && box.style.overflow === 'hidden');
  check('the live website is in it', !!find(box, (e) => e.className === 'axp-runpod-live'));
  const bar = find(box, (e) => e.attrs.role === 'toolbar')!;
  check('its bar is a toolbar with a name and a settings id', !!bar && bar.attrs['aria-label'] === 'Website panel' && !!bar.attrs['data-axf-toolbar']);
  const wider = find(bar, (e) => e.tag === 'button' && e.attrs['aria-label'] === 'Wider')!;
  wider.fire('click');
  await new Promise((r) => setImmediate(r));
  check('a tap on Wider makes it wider', p.state().size === 'large' && box.style.flex === '0 0 66%', box.style.flex);
  check('every button is the framework\'s and has a console-control address', bar.children.filter((e) => e.tag === 'button').every((b) => /\bfx-btn\b/.test(b.className) && /panel:website\/button:/.test(b.attrs['data-axf-target'] ?? '')));
  check('no hard-coded sizes or colours on it', !/#[0-9a-f]{3,8}\b|\d+px|\d+rem/i.test(Object.values(box.style).join(' ')), box.style);

  // a phone: a drawer from the bottom
  narrow = true;
  p.size('half');
  m.draw();
  check('on a phone: a drawer from the bottom over the tab, about half the screen', box.attrs['data-axf-panel'] === 'drawer' && box.style.position === 'fixed' && box.style.bottom === '0' && box.style.left === '0' && box.style.right === '0' && box.style.height === '60dvh', box.style);
  const grip = box.children[0]!;
  check('the drawer has a grip to pull it, with words a screen reader reads', grip.style.display === 'block' && /Drag up or down/.test(grip.attrs['aria-label'] ?? ''));
  check('the phone\'s bar has no Wider or Narrower (the grip does that)', !find(bar, (e) => e.attrs['aria-label'] === 'Wider' && e.parent === bar));
  grip.fire('pointerdown', { pointerId: 1, clientY: 500 });
  grip.fire('pointerup', { pointerId: 1, clientY: 500 });
  await new Promise((r) => setImmediate(r));
  check('a tap on the grip opens it to most of the screen', p.state().size === 'large' && box.style.height === '90dvh', box.style.height);
  grip.fire('pointerdown', { pointerId: 1, clientY: 200 });
  grip.fire('pointermove', { pointerId: 1, clientY: 500 });
  grip.fire('pointerup', { pointerId: 1, clientY: 500 });
  await new Promise((r) => setImmediate(r));
  check('pulled down, it gets smaller', p.state().size === 'half');
  p.size('small');
  grip.fire('pointerdown', { pointerId: 1, clientY: 200 });
  grip.fire('pointermove', { pointerId: 1, clientY: 600 });
  grip.fire('pointerup', { pointerId: 1, clientY: 600 });
  await new Promise((r) => setImmediate(r));
  check('pulled down from its smallest, it closes', p.state().where === 'closed' && box.style.display === 'none');
  await p.showBeside('lessons');
  grip.fire('keydown', { key: 'Escape' });
  await new Promise((r) => setImmediate(r));
  check('by keyboard: Escape on the grip closes it', p.state().where === 'closed');

  // pop out
  narrow = false;
  await p.showBeside('lessons');
  const pop = await run(`runpod.${PANEL_COMMAND_IDS.popOut}`);
  const w = layer.opened[0];
  check('Pop out opens a window of the desktop\'s window layer', pop?.ok && w?.id === PANEL_WINDOW && w.spec.app.id === 'runpod' && p.state().where === 'window', { pop, w: w?.spec });
  check('the live website moves into the window, and the panel beside the tab takes no room', !!find(w.body, (e) => e.className === 'axp-runpod-live') && !find(box, (e) => e.className === 'axp-runpod-live') && box.style.display === 'none');
  const again = p.popOut();
  check('Pop out again brings the same window to the front (never two)', again.ok && layer.opened.length === 1 && w.focused === 1);
  w.close();
  check('closing the window puts the website back beside the tab it was with', p.state().where === 'beside' && p.state().beside === 'lessons' && !!find(box, (e) => e.className === 'axp-runpod-live') && !find(w.body, (e) => e.className === 'axp-runpod-live'));
  p.popOut();
  const w2 = layer.opened[1];
  const back = p.dock();
  check('Put back (by voice too) closes the window and the website is beside the tab again', back.ok && w2.closed && p.state().where === 'beside' && p.state().beside === 'lessons');
  const asTab = await p.asTab();
  check('Open as a tab: the Website tab itself, the panel gone', asTab.ok && p.state().where === 'tab' && box.style.display === 'none');

  m.remove();
  check('removed, the panel leaves nothing', host.children.length === 0);
}

async function exportAndVoice() {
  usePanel(null);
  const none = await showWebsiteBeside('lessons');
  check('"show the website beside this tab" with no panel here says so, and breaks nothing', !none.ok && none.code === 'not_available');
  const p = createWebsitePanel({});
  usePanel(p);
  const r = await showWebsiteBeside('lessons');
  check('"show the website beside this tab" (what the chat uses) shows it beside Lessons', r.ok && currentPanel() === p && p.state().beside === 'lessons');
  const cmds = panelCommands(p);
  const v = await cmds[PANEL_COMMAND_IDS.beside]!({ words: 'show the website beside the pods tab' });
  check('by voice: "show the website beside the pods tab"', v.ok && p.state().beside === 'pods', { v, s: p.state() });
  const n = await cmds[PANEL_COMMAND_IDS.size]!({ words: 'make the website panel smaller' });
  check('by voice: "make the website panel smaller"', n.ok && p.state().size === 'small', p.state());
  const c = await cmds[PANEL_COMMAND_IDS.close]!({});
  check('by voice: "close the website panel"', c.ok && p.state().where === 'closed');
  for (const [id, fn] of Object.entries(cmds)) {
    const a = await fn({});
    if (typeof a.said !== 'string' || !a.said) check(`${id} has words to say`, false, a);
  }
  usePanel(null);
}

async function main() {
  await placement();
  await drawn();
  await exportAndVoice();
  console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ RunPod Website panel: ${passed} checks`);
  if (failed) proc.exit(1);
}

void main().catch((e) => { console.error(e); proc.exit(1); });
