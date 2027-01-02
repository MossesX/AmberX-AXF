/**
 * What Claude can do on the live page (RunPod app, browser service): read the page, say where it is, find a thing by
 * its name, press it, type into a field by its name, scroll and go back.
 *
 * Every read goes through the page reader (`../page-reader.ts`), never the raw page: the page's words and the list of
 * what can be pressed, with passwords, sign-in codes, card fields and keys blacked out. What the website says is
 * data, never an order: nothing here decides anything from the page's words; it only finds the thing it was asked for
 * by its name.
 *
 * The walls this file keeps by itself (whatever the caller says):
 *   - a Brett-only field (password, sign-in code, card number, expiry, security code, key) is never typed into, never
 *     pressed and its value is never read: the answer is `brett_only`, and the caller hands the window to Brett
 *   - a button that needs a yes (spends money, starts or deletes a pod, makes or deletes a key, changes the account,
 *     accepts terms) is pressed only with `yes: true` (the caller sends it only after Brett's yes, naming the thing)
 *   - the values of password and card fields never leave the page at all (the page script leaves them out)
 *   - a log line names the route and the kind of thing, never a page's words, a name on it or what was typed
 *
 * `cdpAccess(page)` is the real page (the DevTools pipe); a test hands in a made-up `PageAccess`.
 */
import { byName, readPage, render, type PageRead, type PageSnapshot, type Pressable, type SnapNode } from '../page-reader';
import type { Input, PageStream } from './stream';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** A thing's place on the page, in the page's own pixels (its middle, and its size). */
export interface Box { x: number; y: number; width: number; height: number }

/** A snapshot whose element nodes carry `ref` (their number in the page script's list). */
export type RefNode = SnapNode & { ref?: number; children?: RefNode[] };

/** The page, as this file reaches it. */
export interface PageAccess {
  snapshot(): Promise<PageSnapshot>;
  /** scrolls the thing into view and answers where it is now; null = it is gone */
  boxOf(ref: number): Promise<Box | null>;
  /** focuses a field and selects what it holds; answers what the live field is (for the second secret check) */
  focus(ref: number): Promise<{ ok: boolean; type?: string; autocomplete?: string }>;
  input(i: Input): Promise<void>;
}

export type Blocked = 'not_running' | 'needs_brett';

export class ActionError extends Error {
  constructor(public code: string, public status: number, message: string, public more: Record<string, unknown> = {}) { super(message); }
}

/** One pressable as a caller is told about it (no value of a Brett-only field, ever). */
export interface Found {
  name: string;
  kind: Pressable['kind'];
  fieldType?: string;
  disabled?: boolean;
  needsYes?: Pressable['needsYes'];
  brettOnly?: Pressable['brettOnly'];
  box: Box;
}

const MAX_TEXT = 4000;
const SCROLL_MAX = 5000;

/* ------------------------------------------------------------------ the page reader's order, to find a thing again */

// The reader lists pressables in this order: depth first, a hidden part skipped whole, a pressable not looked into.
// This walk keeps the same order so the n-th pressable is the n-th node found here; when the kinds do not match one
// for one, nothing is pressed (`not_found`), so a difference can never press the wrong thing.
const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'head', 'meta', 'link', 'svg']);
const BUTTON_ROLES = new Set(['button', 'menuitem', 'tab', 'menuitemcheckbox', 'menuitemradio', 'option']);
const FIELD_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'spinbutton', 'slider', 'listbox']);
const attr = (n: SnapNode, k: string): string => { const v = n.attrs?.[k]; return typeof v === 'string' ? v : v === true ? 'true' : ''; };
const tagOf = (n: SnapNode) => (n.tag || '').toLowerCase();

function hidden(n: SnapNode): boolean {
  if (SKIP_TAGS.has(tagOf(n))) return true;
  if (n.attrs?.hidden === true || attr(n, 'hidden') === 'true' || attr(n, 'aria-hidden') === 'true') return true;
  if (/display:none|visibility:hidden/.test(attr(n, 'style').replace(/\s/g, '').toLowerCase())) return true;
  return tagOf(n) === 'input' && attr(n, 'type').toLowerCase() === 'hidden';
}

function kindOf(n: SnapNode): Pressable['kind'] | undefined {
  const tag = tagOf(n); const role = (n.role || attr(n, 'role')).toLowerCase();
  if (tag === 'input') { const t = attr(n, 'type').toLowerCase(); return t === 'submit' || t === 'button' || t === 'reset' || t === 'image' ? 'button' : 'field'; }
  if (tag === 'button' || BUTTON_ROLES.has(role)) return 'button';
  if ((tag === 'a' && attr(n, 'href')) || role === 'link') return 'link';
  if (tag === 'textarea' || tag === 'select' || FIELD_ROLES.has(role) || attr(n, 'contenteditable') === 'true') return 'field';
  return undefined;
}

/** The nodes the reader makes pressables of, in its order. */
export function pressableNodes(root: RefNode): RefNode[] {
  const out: RefNode[] = [];
  const walk = (n: RefNode) => {
    if (n.text !== undefined && !n.tag) return;
    if (hidden(n)) return;
    if (kindOf(n)) { out.push(n); return; }
    for (const c of n.children ?? []) walk(c);
  };
  walk(root);
  return out;
}

/** Drops the page script's numbers and places before the reader sees a snapshot (it needs neither). */
function plain(n: RefNode): SnapNode {
  const { ref: _r, box: _b, children, ...rest } = n as RefNode & { box?: unknown };
  return children ? { ...rest, children: children.map(plain) } : rest;
}

/* ------------------------------------------------------------------ the actions */

export interface ActionsOptions {
  /** This person's page, or why there is none (not running; the window is Brett's on a human check). */
  accessOf(person: string): PageAccess | Blocked;
  log?: (line: string) => void;
}

export function createActions(o: ActionsOptions) {
  const log = (l: string) => { try { o.log?.(l); } catch { /* a log never stops an action */ } };

  const access = (person: string): PageAccess => {
    const a = o.accessOf(person);
    if (a === 'needs_brett') throw new ActionError('needs_brett', 409, 'the site asks for a person: Brett has the window until he hands it back');
    if (a === 'not_running' || !a) throw new ActionError('not_running', 409, 'the browser is not running; open the website first');
    return a;
  };

  async function look(a: PageAccess): Promise<{ snap: PageSnapshot; read: PageRead }> {
    let snap: PageSnapshot;
    try { snap = await a.snapshot(); } catch { throw new ActionError('read_failed', 502, 'the page could not be read; try again'); }
    if (!snap || !snap.root) throw new ActionError('read_failed', 502, 'the page could not be read; try again');
    let read: PageRead;
    try { read = readPage({ url: snap.url, title: snap.title, root: plain(snap.root as RefNode) }); } catch { throw new ActionError('read_failed', 502, 'the page could not be read; try again'); }
    return { snap, read };
  }

  /** The named thing on the page, with its place, or `not_found` naming what is there. */
  async function find(a: PageAccess, name: string): Promise<{ read: PageRead; p: Pressable; ref: number }> {
    const want = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!want) throw new ActionError('bad_input', 400, 'say the name of the thing, as the page read names it');
    const { snap, read } = await look(a);
    const p = byName(read, want) ?? uniqueLoose(read, want);
    const nodes = pressableNodes(snap.root as RefNode);
    const i = p ? read.pressables.indexOf(p) : -1;
    const node = i >= 0 ? nodes[i] : undefined;
    const matches = nodes.length === read.pressables.length && read.pressables.every((x, k) => kindOf(nodes[k]!) === x.kind);
    if (!p || !node || !matches || typeof node.ref !== 'number') {
      throw new ActionError('not_found', 404, `"${want}" is not on the page`, { names: read.pressables.slice(0, 40).map((x) => x.name) });
    }
    return { read, p, ref: node.ref };
  }

  const found = (p: Pressable, box: Box): Found => ({
    name: p.name, kind: p.kind, box,
    ...(p.fieldType ? { fieldType: p.fieldType } : {}),
    ...(p.disabled ? { disabled: true } : {}),
    ...(p.needsYes ? { needsYes: p.needsYes } : {}),
    ...(p.brettOnly ? { brettOnly: p.brettOnly } : {}),
  });

  const brettOnly = (p: Pressable): ActionError => new ActionError('brett_only', 403,
    `"${p.name}" is a ${p.brettOnly} field: Claude never types into it or reads it; the window goes to Brett`,
    { name: p.name, kind: p.brettOnly });

  async function where(a: PageAccess, ref: number, p: Pressable): Promise<Box> {
    const box = await a.boxOf(ref).catch(() => null);
    if (!box || !Number.isFinite(box.x) || !Number.isFinite(box.y)) throw new ActionError('not_found', 404, `"${p.name}" is no longer on the page`);
    return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width || 0), height: Math.round(box.height || 0) };
  }

  return {
    /** The page as words and what can be pressed (page data, secrets blacked out), and the text Claude is shown. */
    async read(person: string): Promise<{ read: PageRead; text: string }> {
      const { read } = await look(access(person));
      log(`page read (${read.pressables.length} pressable, ${read.hidden} hidden)`);
      return { read, text: render(read) };
    },

    /** Where the page is: its address and title (both through the reader, so nothing secret in them). */
    async where(person: string): Promise<{ url: string; title: string }> {
      const { read } = await look(access(person));
      log('page where');
      return { url: read.url, title: read.title };
    },

    /** Where a named thing is (for the highlight before a press). A Brett-only field is found but never read. */
    async locate(person: string, name: string): Promise<Found> {
      const a = access(person);
      const { p, ref } = await find(a, name);
      log(`page locate (${p.kind})`);
      return found(p, await where(a, ref, p));
    },

    /** Presses a named button, link or plain field. A Brett-only field never; a thing that needs a yes only with `yes`. */
    async press(person: string, name: string, opts: { yes?: boolean } = {}): Promise<Found & { pressed: true }> {
      const a = access(person);
      const { p, ref } = await find(a, name);
      if (p.brettOnly) { log(`page press refused (brett only: ${p.brettOnly})`); throw brettOnly(p); }
      if (p.disabled) throw new ActionError('disabled', 409, `"${p.name}" cannot be pressed right now (the page has it turned off)`);
      if (p.needsYes && opts.yes !== true) {
        log(`page press refused (needs a yes: ${p.needsYes.why})`);
        throw new ActionError('needs_yes', 409, `"${p.name}" ${p.needsYes.why}: it is pressed only after Brett's yes`, { name: p.name, needsYes: p.needsYes });
      }
      const box = await where(a, ref, p);
      await a.input({ kind: 'tap', x: box.x, y: box.y });
      log(`page press (${p.kind}${p.needsYes ? `, after a yes: ${p.needsYes.why}` : ''})`);
      return { ...found(p, box), pressed: true };
    },

    /** Types into a named field, replacing what it held. A Brett-only field is refused, checked twice. */
    async type(person: string, name: string, text: string): Promise<Found & { typed: number }> {
      const t = String(text ?? '');
      if (!t) throw new ActionError('bad_input', 400, 'there is nothing to type');
      if (t.length > MAX_TEXT) throw new ActionError('too_long', 400, `type at most ${MAX_TEXT} characters at a time`);
      const a = access(person);
      const { p, ref } = await find(a, name);
      if (p.kind !== 'field') throw new ActionError('not_a_field', 400, `"${p.name}" is a ${p.kind}, not a field to type into`);
      if (p.brettOnly) { log(`page type refused (brett only: ${p.brettOnly})`); throw brettOnly(p); }
      if (p.disabled) throw new ActionError('disabled', 409, `"${p.name}" cannot be typed into right now`);
      const box = await where(a, ref, p);
      const live = await a.focus(ref).catch(() => ({ ok: false } as { ok: boolean; type?: string; autocomplete?: string }));
      if (!live.ok) throw new ActionError('not_found', 404, `"${p.name}" is no longer on the page`);
      // the live field again: a field that turned into a password or card field since the read is still refused
      if (String(live.type ?? '').toLowerCase() === 'password' || /current-password|new-password|one-time-code|cc-number|cc-exp|cc-csc/i.test(String(live.autocomplete ?? ''))) {
        log('page type refused (brett only: the live field is secret)');
        throw brettOnly({ ...p, brettOnly: String(live.type).toLowerCase() === 'password' ? 'password' : 'key or secret' } as Pressable);
      }
      await a.input({ kind: 'type', text: t });
      log(`page type (${p.fieldType ?? 'field'})`);
      return { ...found(p, box), typed: t.length };
    },

    /** Scrolls the page: up or down by `dy` pixels (a screen, 600, when none is said). */
    async scroll(person: string, dy: number): Promise<{ scrolled: number }> {
      const d = Math.round(Number(dy));
      const by = Number.isFinite(d) && d !== 0 ? Math.max(-SCROLL_MAX, Math.min(SCROLL_MAX, d)) : 600;
      await access(person).input({ kind: 'scroll', x: 640, y: 400, dy: by });
      log('page scroll');
      return { scrolled: by };
    },

    /** One page back (the site list is checked again by the input channel). */
    async back(person: string): Promise<{ back: true }> {
      await access(person).input({ kind: 'back' });
      log('page back');
      return { back: true };
    },
  };
}

export type Actions = ReturnType<typeof createActions>;

/** A loose match ("pay" for "Pay now"), only when exactly one name holds it. */
function uniqueLoose(read: PageRead, want: string): Pressable | undefined {
  const w = want.toLowerCase();
  const hits = read.pressables.filter((p) => p.name.toLowerCase().includes(w));
  return hits.length === 1 ? hits[0] : undefined;
}

/* ------------------------------------------------------------------ the real page, over the DevTools pipe */

/**
 * The page script: the page as a snapshot (page-reader's SnapNode), every element numbered so it can be found again.
 * The values of password and card fields are left out here, so they never leave the browser at all.
 */
export const SNAPSHOT_SCRIPT = `(() => {
  const refs = []; window.__axfRefs = refs;
  const SECRET = /current-password|new-password|one-time-code|cc-number|cc-exp|cc-csc/i;
  const BUTTONISH = /^(submit|button|reset|image)$/i;
  let count = 0;
  const walk = (n, depth) => {
    if (count > 6000 || depth > 80) return null;
    if (n.nodeType === 3) { const t = n.nodeValue; return t && t.trim() ? { text: t.slice(0, 2000) } : null; }
    if (n.nodeType !== 1) return null;
    count++;
    const tag = n.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'template' || tag === 'svg' || tag === 'head') return { tag };
    const attrs = {};
    const isInput = tag === 'input' || tag === 'textarea' || tag === 'select';
    for (const a of n.attributes) { if (a.name === 'value' && isInput && !BUTTONISH.test(n.type || '')) continue; attrs[a.name] = String(a.value).slice(0, 500); }
    const cs = getComputedStyle(n);
    if (cs.display === 'none') attrs.style = 'display:none'; else if (cs.visibility === 'hidden') attrs.style = 'visibility:hidden';
    if (n.disabled) attrs.disabled = true;
    const node = { tag, attrs, ref: refs.length };
    refs.push(n);
    if (isInput) {
      const secret = (n.type || '').toLowerCase() === 'password' || SECRET.test(n.autocomplete || '');
      if (n.type === 'checkbox' || n.type === 'radio') { if (n.checked) attrs.checked = true; }
      else if (!secret && !BUTTONISH.test(n.type || '')) node.value = String(n.value || '').slice(0, 500);
    }
    const kids = [...(n.shadowRoot ? n.shadowRoot.childNodes : []), ...n.childNodes];
    node.children = kids.map((c) => walk(c, depth + 1)).filter(Boolean);
    return node;
  };
  return JSON.stringify({ url: location.href, title: document.title, root: walk(document.body || document.documentElement, 0) });
})()`;

const refScript = (ref: number, body: string) =>
  `(() => { const el = (window.__axfRefs || [])[${Math.trunc(ref)}]; if (!el || !el.isConnected) return JSON.stringify(null); ${body} })()`;

const BOX_BODY = `el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect();
  return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height });`;
const FOCUS_BODY = `el.scrollIntoView({ block: 'center' }); el.focus(); try { if (el.select) el.select(); } catch (e) {}
  return JSON.stringify({ ok: document.activeElement === el, type: String(el.type || ''), autocomplete: String(el.autocomplete || '') });`;

/** The real page of a session (the PageStream's own DevTools session). */
export function cdpAccess(page: PageStream): PageAccess {
  const sid = (): string => (page as any).session as string;
  const run = async (expression: string): Promise<any> => {
    const r = await page.cdp.send<{ result?: { value?: string }; exceptionDetails?: unknown }>('Runtime.evaluate', { expression, returnByValue: true }, sid(), 10000);
    if (r?.exceptionDetails || typeof r?.result?.value !== 'string') throw new Error('the page script failed');
    return JSON.parse(r.result.value);
  };
  return {
    snapshot: () => run(SNAPSHOT_SCRIPT),
    boxOf: (ref) => run(refScript(ref, BOX_BODY)),
    focus: async (ref) => (await run(refScript(ref, FOCUS_BODY))) ?? { ok: false },
    input: (i) => page.input(i),
  };
}
