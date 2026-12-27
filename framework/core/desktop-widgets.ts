/**
 * desktop-widgets@1: widgets on the desktop (Brett, Dec 27 2026, voice: "We're gonna make widgets for the desktop,
 * right? So there's gonna be a new asset type, right? Desktop widgets.").
 *
 * What a widget is, is the contract of the asset type `desktop-widget` (desktop-widget@1,
 * `engines/desktop-widget-rules.mjs`): data, drawn by the framework, no code and no look of its own. This file is the
 * running half:
 *
 *   which there are    the desktop's own (assets of the type, handed in by the host) and the ones every installed app
 *                      and plugin lists in its manifest (`widgets`). One that is for the owner is never a user's. An
 *                      app or plugin that is removed takes its widgets with it: they are gone from the list at once,
 *                      and what the person had saved about them is cleared.
 *   which are on       the widgets attached to the desktop, placed by the framework's widget host engine
 *                      (`engines/widgets.ts`: the desktop is a host like the banner and the toolbar, registered here
 *                      with one side). A widget that starts on is its own attachment; one the person switched on is
 *                      a run-time one; one they switched off is left out.
 *   each person's own  which are on, their sizes, their places (one for a narrow screen, one for a wide one) and
 *                      their settings are one row in the person's own part of the store on axHub (`DESK_WIDGETS_DOC`),
 *                      none while everything is as it started. Two people never see each other's.
 *   what one shows     what its `shows` says, or what its `read` command answers now, made safe to draw. It is read
 *                      again as often as it says. A read that fails, takes too long or answers nonsense is said on
 *                      that widget alone (`problem`): the others are drawn as ever. A read may also answer a small
 *                      card (`icon`, `pages`, `close`, `menu`, `snug`), or that it has nothing to show now (`away`):
 *                      such a widget is not drawn until it has, and stays on in the Widgets list. Whoever changes
 *                      what a widget shows says so (`stale`), and it is read again with the next draw.
 *   commands           everything is a command of the shell (`amberx.widget.*`, `amberx.widgets.*`), so it works by a
 *                      tap, a drag, voice ("add the tips widget", "make the tips widget large", "move the tips widget
 *                      to the top left"), REST and MCP.
 *
 * Where each widget sits on a screen is the engine's (`layoutWidgets`), worked out by the port for the screen it is on
 * from the places kept here: inside the screen, above the dock, never over another.
 *
 * Pure of DOM and files. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { DESKTOP_ADDRESS } from './amberx-desktop';
import type { SettingsAction, SettingsItem } from './amberx-settings';
import { SHELL_STORE_OWNER, ShellError, type AmberxShell, type ShellCommandSpec, type ShellStore, type ShellStoreSource } from './amberx-shell';
import {
  DESKTOP_WIDGET_TYPE, WIDGET_ANCHORS, WIDGET_ANCHOR_LABEL, WIDGET_DESKTOP_OWNER, WIDGET_FORMS, WIDGET_NARROW_BELOW, WIDGET_SIZES, WIDGET_SIZE_IDS,
  normalizePlace, widgetAway, widgetContent, widgetForm,
  type DesktopWidget, type WidgetAnchor, type WidgetContent, type WidgetForm, type WidgetPlace, type WidgetSize,
} from './engines/desktop-widget-rules.mjs';
import type { SettingsLevel } from './engines/settingsui';

export {
  DESKTOP_WIDGET_CONTRACT, DESKTOP_WIDGET_TYPE, WIDGET_ANCHORS, WIDGET_ICONS, WIDGET_SIZES, WIDGET_SIZE_IDS,
  dropCell, fitSize, layoutWidgets, manifestWidgetProblems, normalizeWidget, shippedWidgets, widgetContent, widgetFindings, widgetsFromAssets,
} from './engines/desktop-widget-rules.mjs';
export type { DesktopWidget, WidgetContent, WidgetPlace, WidgetSize } from './engines/desktop-widget-rules.mjs';

export const DESK_WIDGETS_MODULE = 'desktop-widgets@1';
/** Where a person's widgets are kept, relative to the shell's own part of the store (one row on axHub, theirs alone). */
export const DESK_WIDGETS_DOC = 'desk-widgets.json';
/** The desktop as a widget host (the widget host engine): it takes desktop widgets only, on its one side. */
export const DESK_WIDGETS_HOST = Object.freeze({ host: 'amberx-desktop', field: 'widgets', types: Object.freeze([DESKTOP_WIDGET_TYPE]), sides: Object.freeze(['desktop']) });
/** The asset every widget is drawn from (the desktop-widget map), and where a widget is addressed. */
export const DESK_WIDGET_ASSET = 'desktop-widget:amberx.widget';
export const deskWidgetAddress = (id: string) => `${DESKTOP_ADDRESS}/panel:widget-${dashed(id)}`;

/** The commands it adds to the shell (registered as `amberx.<id>`). */
export const DESK_WIDGETS_COMMANDS = Object.freeze({
  list: 'widgets.list', reset: 'widgets.reset', add: 'widget.add', remove: 'widget.remove', size: 'widget.size', move: 'widget.move', set: 'widget.set', read: 'widget.read',
} as const);
const command = (id: string) => `amberx.${id}`;

/** How long a read may take before the widget says it could not be read, and the least time between two reads of one. */
export const WIDGET_READ_MS = 4000;
export const WIDGET_READ_GAP_MS = 2000;

export const WIDGETS_WORDS = Object.freeze({
  none: 'This desktop has no widgets yet. An app or a plugin brings its own.',
  empty: 'Nothing to show right now.',
  slow: 'It took too long to answer.',
  resetConfirm: 'Put the widgets back as they were? Each goes back to where and how it started, with its own settings as they were.',
} as const);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const dashed = (id: string) => id.replace(/[^a-z0-9]+/gi, '-').toLowerCase();

/* ================================================================== what a person has saved */

export interface DeskWidgetsDoc {
  $axf: 'desk-widgets@1';
  /** the ones switched on or off by hand (none = as the widget starts) */
  on: Record<string, boolean>;
  sizes: Record<string, WidgetSize>;
  /** where each was put, on a narrow screen and on a wide one */
  places: Record<WidgetForm, Record<string, WidgetPlace>>;
  /** each widget's own settings, only what differs from its default */
  values: Record<string, Record<string, boolean | string>>;
  /** the widgets placed by hand, the last one placed last: it keeps its cells where two were put on the same ones */
  moved: string[];
}
const WIDGET_KEY = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)?$/;
const DOC_MAX = 100;

/** Any saved value as desk-widgets@1: what is unknown or damaged is left out. Pure. */
export function normalizeDeskWidgets(raw: unknown): DeskWidgetsDoc {
  const r = isObj(raw) ? raw : {};
  const rows = <T>(v: unknown, take: (x: unknown) => T | undefined): Record<string, T> => {
    const out: Record<string, T> = {};
    for (const [k, x] of Object.entries(isObj(v) ? v : {}).slice(0, DOC_MAX)) { const t = WIDGET_KEY.test(k) ? take(x) : undefined; if (t !== undefined) out[k] = t; }
    return out;
  };
  const places = isObj(r.places) ? r.places : {};
  return {
    $axf: 'desk-widgets@1',
    on: rows(r.on, (x) => (typeof x === 'boolean' ? x : undefined)),
    sizes: rows(r.sizes, (x) => ((WIDGET_SIZE_IDS as readonly unknown[]).includes(x) ? (x as WidgetSize) : undefined)),
    places: { narrow: rows(places.narrow, (x) => normalizePlace(x) ?? undefined), wide: rows(places.wide, (x) => normalizePlace(x) ?? undefined) },
    values: rows(r.values, (x) => {
      const v: Record<string, boolean | string> = {};
      for (const [k, y] of Object.entries(isObj(x) ? x : {}).slice(0, 20)) if (typeof y === 'boolean' || (typeof y === 'string' && y.length <= 40)) v[k] = y;
      return Object.keys(v).length ? v : undefined;
    }),
    moved: [...new Set((Array.isArray(r.moved) ? r.moved : []).filter((k): k is string => typeof k === 'string' && WIDGET_KEY.test(k)))].slice(-DOC_MAX),
  };
}
const docEmpty = (d: DeskWidgetsDoc) => ![d.on, d.sizes, d.places.narrow, d.places.wide, d.values].some((x) => Object.keys(x).length);
/** A person's row without anything of one owner's widgets (the owner was removed), or of one widget. Pure. */
export function forgetWidgets(d: DeskWidgetsDoc, gone: (id: string) => boolean): DeskWidgetsDoc {
  const keep = <T>(x: Record<string, T>) => Object.fromEntries(Object.entries(x).filter(([k]) => !gone(k)));
  return { $axf: d.$axf, on: keep(d.on), sizes: keep(d.sizes), places: { narrow: keep(d.places.narrow), wide: keep(d.places.wide) }, values: keep(d.values), moved: d.moved.filter((k) => !gone(k)) };
}

/* ================================================================== the view */

/** An item of a menu, as the desktop's menu has them (desktop-menu@1). */
export interface WidgetMenuItem {
  id: string; label: string; hint?: string; command?: string; args?: Record<string, unknown>;
  on?: boolean; toggle?: true; confirm?: string; items?: WidgetMenuItem[]; separator?: true;
}
/** One widget that is on the desktop, as a port draws it. */
export interface DeskWidgetView {
  id: string; name: string; icon: string;
  /** whose it is, by id and by name (`desktop` = the desktop's own) */
  owner: string; ownerLabel: string;
  address: string;
  /** the size the person picked (the port cuts it down on a screen it does not fit) and the sizes it can be */
  size: WidgetSize; sizes: WidgetSize[];
  /** where the person put it, for each shape of screen (none = the port finds it a free spot) */
  places: Partial<Record<WidgetForm, WidgetPlace>>;
  /** how lately it was placed by hand (0 = never): of two put on the same cells, the higher keeps them */
  rank: number;
  /** what it shows now; null with `problem` when it could not be read, null without when it has nothing to show */
  content: WidgetContent | null;
  /** why it could not be read, in plain words (the widget says it on itself) */
  problem?: string;
  /** the press that reads it again (only one that is read has it) */
  again?: { command: string; args: Record<string, unknown> };
  /** in how many milliseconds it is due to be read again (none = it is not read by the clock) */
  dueMs?: number;
  /** what a hold or a right-click on it offers: its sizes, where to put it, its own settings, Remove */
  menu: WidgetMenuItem[];
}
/** One widget there is, on or not: a line of the Widgets list. */
export interface DeskWidgetListed { id: string; name: string; icon: string; owner: string; ownerLabel: string; on: boolean; startsOn: boolean }
export interface DeskWidgetsView {
  $axf: typeof DESK_WIDGETS_MODULE;
  /** the ones on the desktop, in the order the host engine placed them */
  widgets: DeskWidgetView[];
  /** every widget there is for this person */
  list: DeskWidgetListed[];
  /** anything differs from as it started */
  changed: boolean;
  /** the sizes in cells, and below how many columns a screen is a narrow one (a port lays out with these) */
  cells: typeof WIDGET_SIZES; narrowBelow: number;
  /** the command a drop sends, and the asset every widget is drawn from */
  move: string; asset: string;
  words: typeof WIDGETS_WORDS;
}

/** The desktop menu's Widgets: a switch for each widget there is, then all of them back as they were. Null with none. Pure. */
export function widgetsMenuItem(v: Pick<DeskWidgetsView, 'list' | 'changed'>): WidgetMenuItem | null {
  if (!v.list.length) return null;
  return {
    id: 'widgets', label: 'Widgets', hint: 'What can sit on the desktop beside the icons, each with its switch',
    items: [
      ...v.list.map((w): WidgetMenuItem => ({
        id: `widget-${dashed(w.id)}`, label: w.name, hint: w.on ? `On the desktop. Press to take it off${w.owner === WIDGET_DESKTOP_OWNER ? '' : ` (from ${w.ownerLabel})`}` : `Off. Press to put it on the desktop${w.owner === WIDGET_DESKTOP_OWNER ? '' : ` (from ${w.ownerLabel})`}`,
        command: command(w.on ? DESK_WIDGETS_COMMANDS.remove : DESK_WIDGETS_COMMANDS.add), args: { widget: w.id }, on: w.on, toggle: true,
      })),
      ...(v.changed ? [{ id: 'widgets-sep', label: '', separator: true as const }, { id: 'widgets-reset', label: 'Put the widgets back as they were', hint: 'Each widget goes back to where and how it started', command: command(DESK_WIDGETS_COMMANDS.reset), args: {}, confirm: WIDGETS_WORDS.resetConfirm }] : []),
    ],
  };
}

/** Where the settings and their buttons are addressed, and the fields every setting of Desktop settings shares. */
export interface WidgetsAt {
  setting(key: string): string;
  button(id: string): string;
  base(key: string, level: SettingsLevel, section: 'widgets'): Pick<SettingsItem, 'key' | 'level' | 'shown' | 'address' | 'part'> & Record<string, unknown>;
}

/** Desktop settings → Widgets: a switch for each widget there is (the same as the menu's). Pure. */
export function widgetsSettings(list: readonly DeskWidgetListed[], at: WidgetsAt): SettingsItem[] {
  return list.map((w) => {
    const key = `widget.${dashed(w.id)}`;
    const flip = (on: boolean): SettingsAction => ({ id: `widget-${dashed(w.id)}`, label: on ? `Put ${w.name} on the desktop` : `Take ${w.name} off the desktop`, command: command(on ? DESK_WIDGETS_COMMANDS.add : DESK_WIDGETS_COMMANDS.remove), args: { widget: w.id }, address: at.setting(`desktop.${key}`) });
    const changed = w.on !== w.startsOn;
    return {
      ...at.base(`desktop.${key}`, 'simple', 'widgets'), kind: 'switch', label: w.name, value: w.on, changed, default: w.startsOn ? 'On' : 'Off',
      hint: `${w.on ? 'On the desktop, beside the icons.' : 'Off the desktop.'}${w.owner === WIDGET_DESKTOP_OWNER ? '' : ` It comes with ${w.ownerLabel}.`} Hold down on it (or right-click) for its size and its own settings.`,
      flip: flip(!w.on), ...(changed ? { reset: { ...flip(w.startsOn), id: `reset-widget-${dashed(w.id)}`, label: 'Reset', hint: w.startsOn ? `${w.name} is on the desktop again` : `${w.name} is off the desktop again`, address: at.button(`reset-widget-${dashed(w.id)}`) } } : {}),
    } as unknown as SettingsItem;
  });
}

/* ================================================================== the running half */

export interface DeskWidgetsRunning {
  readonly frame: typeof DESK_WIDGETS_MODULE;
  /** every widget there is for this person, as the contract has it */
  all(): DesktopWidget[];
  view(): Promise<DeskWidgetsView>;
  /** the Widgets list alone (nothing is read for it) */
  list(): Promise<{ list: DeskWidgetListed[]; changed: boolean }>;
  /** what a widget shows changed (its own commands ran): it is read again with the next draw */
  stale(id: string): void;
  dispose(): void;
}

/**
 * The desktop's widgets and their commands. Everything saved is the signed-in person's own row on axHub; what a widget
 * showed last is kept in memory only until it is due again. `own` are the desktop's own widgets (assets of the type),
 * `shipped` the ones the installed apps and plugins list in their manifests, both asked every time. `cards` are
 * widgets of the desktop's own that come and go by themselves (the tips): each says when it is there (its read
 * answers `away` when it is not), so it is in no Widgets list, has no switch and cannot be removed; a person still
 * drags it, sizes it and sets it like any other. `now` and
 * `readMs` are for tests.
 */
export function createDeskWidgets(o: {
  shell: AmberxShell; store?: ShellStoreSource;
  /** whose desktop this is (none = the owner's): a widget for the owner is never a user's */
  who?: 'owner' | 'user';
  own?: () => DesktopWidget[]; shipped?: () => DesktopWidget[]; cards?: () => DesktopWidget[];
  now?: () => number; readMs?: number;
}): DeskWidgetsRunning {
  const { shell } = o;
  const now = o.now ?? Date.now;
  const who = o.who ?? 'owner';
  const { cleanPhrase } = shell.engines.get('console-control-voice');
  // the desktop is a widget host like the banner and the toolbar: the host engine says what is attached to it
  const hosts = shell.engines.get('widgets');
  if (!hosts.hostSpec(DESK_WIDGETS_HOST.host)) hosts.registerHost({ ...DESK_WIDGETS_HOST, types: [...DESK_WIDGETS_HOST.types], sides: [...DESK_WIDGETS_HOST.sides] });
  const side = DESK_WIDGETS_HOST.sides[0]!;

  const store = (): ShellStore | null => (o.store ? o.store(SHELL_STORE_OWNER) ?? null : shell.db ? shell.db.store(SHELL_STORE_OWNER) : null);
  const unavailable = (e: unknown) => (e instanceof ShellError && e.code === 'not_available') || (e as { code?: unknown } | null)?.code === 'unavailable';
  const doc = async (): Promise<DeskWidgetsDoc> => {
    let d: unknown = null;
    try { d = await store()?.value(DESK_WIDGETS_DOC, null); } catch (e) { if (!unavailable(e)) throw e; }
    return normalizeDeskWidgets(d);
  };
  const save = async (next: DeskWidgetsDoc) => {
    const s = store();
    if (!s) throw new ShellError('not_available', 'the store on axHub is not available here: the widgets cannot be saved');
    if (!docEmpty(next)) await s.set(DESK_WIDGETS_DOC, next);
    else if ((await s.value(DESK_WIDGETS_DOC, null)) !== null) await s.delete(DESK_WIDGETS_DOC);
  };

  const listOf = (ask: (() => DesktopWidget[]) | undefined): DesktopWidget[] => { try { return ask?.() ?? []; } catch { return []; } };
  const all = (): DesktopWidget[] => {
    const installed = new Map(shell.apps().map((a) => [a.id, a]));
    const seen = new Set<string>();
    const out: DesktopWidget[] = [];
    for (const w of [...listOf(o.cards).map((x) => ({ ...x, owner: WIDGET_DESKTOP_OWNER })), ...listOf(o.own).map((x) => ({ ...x, owner: WIDGET_DESKTOP_OWNER })), ...listOf(o.shipped).filter((x) => x.owner !== WIDGET_DESKTOP_OWNER && installed.has(x.owner))]) {
      if (seen.has(w.id) || (w.for === 'owner' && who !== 'owner')) continue;
      seen.add(w.id);
      out.push(w);
    }
    return out;
  };
  const ownerLabel = (w: DesktopWidget) => (w.owner === WIDGET_DESKTOP_OWNER ? 'Desktop' : shell.apps().find((a) => a.id === w.owner)?.label ?? w.owner);
  const startsOn = (w: DesktopWidget) => w.starts === 'on';
  /** one that comes and goes by itself: on whatever was saved, in no list */
  const isCard = (w: DesktopWidget) => w.owner === WIDGET_DESKTOP_OWNER && listOf(o.cards).some((c) => c.id === w.id);
  const isOn = (w: DesktopWidget, d: DeskWidgetsDoc) => isCard(w) || (d.on[w.id] ?? startsOn(w));
  const sizeOf = (w: DesktopWidget, d: DeskWidgetsDoc): WidgetSize => (d.sizes[w.id] && w.sizes.includes(d.sizes[w.id]!) ? d.sizes[w.id]! : w.sizes[0]!);
  const valuesOf = (w: DesktopWidget, d: DeskWidgetsDoc): Record<string, boolean | string> => {
    const out: Record<string, boolean | string> = {};
    for (const s of w.settings ?? []) {
      const v = d.values[w.id]?.[s.key];
      out[s.key] = s.type === 'switch' ? (typeof v === 'boolean' ? v : s.default) : (typeof v === 'string' && s.options.some((x) => x.id === v) ? v : s.default);
    }
    return out;
  };
  /** The ones on the desktop, through the host engine: a widget that starts on is the desktop's own attachment, one switched on a run-time one. */
  const placed = (list: DesktopWidget[], d: DeskWidgetsDoc): DesktopWidget[] => {
    const by = new Map(list.map((w) => [w.id, w]));
    const attach = (w: DesktopWidget, i: number) => ({ type: DESKTOP_WIDGET_TYPE, id: w.id, at: side, order: i * 10, origin: w.owner });
    const mine = list.filter((w) => isCard(w) || (startsOn(w) && d.on[w.id] !== false)).map(attach);
    const added = list.filter((w) => !isCard(w) && !startsOn(w) && d.on[w.id] === true).map((w, i) => attach(w, 100 + i));
    const on = hosts.placeHost(DESK_WIDGETS_HOST.host, { [DESK_WIDGETS_HOST.field]: mine }, added, (_t: string, id: string) => by.has(id))[side] ?? [];
    return on.map((p: { id: string }) => by.get(p.id)!).filter(Boolean);
  };
  const changedFrom = (list: DesktopWidget[], d: DeskWidgetsDoc) => list.some((w) => (!isCard(w) && isOn(w, d) !== startsOn(w)) || sizeOf(w, d) !== w.sizes[0] || d.places.narrow[w.id] || d.places.wide[w.id] || Object.keys(d.values[w.id] ?? {}).length);

  /* ---- what each shows: read as often as it says, never more than one read of a widget at a time ---- */

  const known = () => new Set(shell.commands().map((c) => c.id));
  const mayRun = (w: DesktopWidget, id: string) => w.owner === WIDGET_DESKTOP_OWNER || [w.owner, ...(w.family ?? [])].some((own) => id.startsWith(`${own}.`));
  /** Only the presses that work: a row keeps its words without a press that names a command this desktop lacks; such a button is left out. */
  const working = (w: DesktopWidget, c: WidgetContent | null): WidgetContent | null => {
    if (!c) return null;
    const has = known();
    const ok = (id: string | undefined) => !!id && has.has(id) && mayRun(w, id);
    const rows = c.rows?.map((r) => (r.command && !ok(r.command) ? { id: r.id, label: r.label, ...(r.value ? { value: r.value } : {}), ...(r.icon ? { icon: r.icon } : {}) } : r));
    const buttons = c.buttons?.filter((b) => ok(b.command));
    const menu = c.menu?.filter((m) => ok(m.command));
    const next = c.pages?.next && ok(c.pages.next.command) ? c.pages.next : undefined;
    const previous = c.pages?.previous && ok(c.pages.previous.command) ? c.pages.previous : undefined;
    const { rows: _r, buttons: _b, menu: _m, pages: _p, close: _c, snug: _s, ...rest } = c;
    const out: WidgetContent = {
      ...rest, ...(rows?.length ? { rows } : {}), ...(buttons?.length ? { buttons } : {}), ...(menu?.length ? { menu } : {}),
      ...(c.pages && (next || previous) ? { pages: { at: c.pages.at, of: c.pages.of, ...(next ? { next } : {}), ...(previous ? { previous } : {}) } } : {}),
      ...(c.close && ok(c.close.command) ? { close: c.close } : {}),
    };
    if (!Object.keys(out).length) return null;
    return c.snug ? { ...out, snug: true } : out;
  };
  interface Read { at: number; key: string; content: WidgetContent | null; problem?: string; /** it has nothing to show now and is not drawn */ away?: true }
  const reads = new Map<string, Read>();
  const reading = new Map<string, Promise<Read>>();
  const readOne = async (w: DesktopWidget, size: WidgetSize, values: Record<string, boolean | string>): Promise<Read> => {
    const key = JSON.stringify([size, values]);
    if (!w.read) return { at: now(), key, content: working(w, w.shows ?? null) };
    const had = reads.get(w.id);
    const fresh = Math.max(WIDGET_READ_GAP_MS, w.refresh * 1000);
    if (had && had.key === key && now() - had.at < fresh) return had;
    const going = reading.get(`${w.id} ${key}`);
    if (going) return going;
    const read = w.read;
    const ask = (async (): Promise<Read> => {
      let got: Read;
      try {
        if (!mayRun(w, read.command)) throw new Error(`it reads "${read.command}", which is not a command of ${ownerLabel(w)}`);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const slow = new Promise<never>((_ok, no) => { timer = setTimeout(() => no(new Error(WIDGETS_WORDS.slow)), o.readMs ?? WIDGET_READ_MS); });
        const r = await Promise.race([shell.run(read.command, { ...read.args, widget: w.id, size, settings: values }), slow]).finally(() => clearTimeout(timer));
        if (!r.ok) throw new Error(r.message);
        const said = isObj(r.widget) ? r.widget : r;
        got = widgetAway(said) ? { at: now(), key, content: null, away: true } : { at: now(), key, content: working(w, widgetContent(said)) };
      } catch (e) {
        // it is said on this widget alone; what it showed before is not kept, so nothing stale is taken for news
        got = { at: now(), key, content: null, problem: `${w.name} could not be read: ${e instanceof Error ? e.message : String(e)}` };
      }
      reads.set(w.id, got);
      return got;
    })().finally(() => reading.delete(`${w.id} ${key}`));
    reading.set(`${w.id} ${key}`, ask);
    return ask;
  };

  const menuOf = (w: DesktopWidget, d: DeskWidgetsDoc, content: WidgetContent | null = null): WidgetMenuItem[] => {
    const size = sizeOf(w, d);
    const values = valuesOf(w, d);
    const items: WidgetMenuItem[] = [];
    if (w.sizes.length > 1) items.push({ id: 'size', label: 'Size', hint: 'How big it is on the desktop', items: w.sizes.map((s) => ({ id: `size-${s}`, label: WIDGET_SIZES[s].label, command: command(DESK_WIDGETS_COMMANDS.size), args: { widget: w.id, size: s }, on: s === size })) });
    items.push({ id: 'move', label: 'Move to', hint: 'A corner of the desktop, or the middle. A drag puts it anywhere', items: WIDGET_ANCHORS.map((a) => ({ id: `move-${a}`, label: WIDGET_ANCHOR_LABEL[a], command: command(DESK_WIDGETS_COMMANDS.move), args: { widget: w.id, to: a } })) });
    const settings = (w.settings ?? []).map((s): WidgetMenuItem => (s.type === 'switch'
      ? { id: `set-${dashed(s.key)}`, label: s.label, ...(s.hint ? { hint: s.hint } : {}), command: command(DESK_WIDGETS_COMMANDS.set), args: { widget: w.id, key: s.key, value: !values[s.key] }, on: values[s.key] === true, toggle: true }
      : { id: `set-${dashed(s.key)}`, label: s.label, ...(s.hint ? { hint: s.hint } : {}), items: s.options.map((x) => ({ id: `set-${dashed(s.key)}-${x.id}`, label: x.label, command: command(DESK_WIDGETS_COMMANDS.set), args: { widget: w.id, key: s.key, value: x.id }, on: values[s.key] === x.id })) }));
    if (settings.length) items.push({ id: 'settings-sep', label: '', separator: true }, ...settings);
    items.push({ id: 'more-sep', label: '', separator: true });
    // what it shows may bring lines of its own (a card's Don't show these)
    for (const m of content?.menu ?? []) items.push({ id: `own-${dashed(m.id)}`, label: m.label, ...(m.hint ? { hint: m.hint } : {}), command: m.command, args: m.args });
    // (a card says itself when what it shows changed: it has no Read it again)
    if (w.read && !isCard(w)) items.push({ id: 'read', label: 'Read it again', hint: 'Ask for what it shows now', command: command(DESK_WIDGETS_COMMANDS.read), args: { widget: w.id } });
    if (!isCard(w)) items.push({ id: 'remove', label: 'Remove from the desktop', hint: 'It stays in the desktop\'s menu under Widgets, with its place and settings kept', command: command(DESK_WIDGETS_COMMANDS.remove), args: { widget: w.id } });
    return items;
  };

  const listed = (list: DesktopWidget[], d: DeskWidgetsDoc): DeskWidgetListed[] => list.filter((w) => !isCard(w)).map((w) => ({ id: w.id, name: w.name, icon: w.icon, owner: w.owner, ownerLabel: ownerLabel(w), on: isOn(w, d), startsOn: startsOn(w) }));
  const view = async (): Promise<DeskWidgetsView> => {
    const list = all();
    const d = await doc();
    // every widget is read on its own: one that fails or hangs never keeps the others from being drawn
    const drawn = await Promise.all(placed(list, d).map(async (w): Promise<DeskWidgetView | null> => {
      const size = sizeOf(w, d);
      const got = await readOne(w, size, valuesOf(w, d));
      // one that says it has nothing to show now is not on the desktop until it has
      if (got.away) return null;
      const places: Partial<Record<WidgetForm, WidgetPlace>> = {};
      for (const f of WIDGET_FORMS) if (d.places[f][w.id]) places[f] = d.places[f][w.id];
      return {
        id: w.id, name: w.name, icon: w.icon, owner: w.owner, ownerLabel: ownerLabel(w), address: deskWidgetAddress(w.id), size, sizes: [...w.sizes], places, rank: d.moved.indexOf(w.id) + 1,
        content: got.content, ...(got.problem ? { problem: got.problem } : {}),
        ...(w.read ? { again: { command: command(DESK_WIDGETS_COMMANDS.read), args: { widget: w.id } } } : {}),
        ...(w.read && w.refresh > 0 ? { dueMs: Math.max(0, got.at + w.refresh * 1000 - now()) } : {}),
        menu: menuOf(w, d, got.content),
      };
    }));
    const widgets = drawn.filter((w): w is DeskWidgetView => w !== null);
    return { $axf: DESK_WIDGETS_MODULE, widgets, list: listed(list, d), changed: Boolean(changedFrom(list, d)), cells: WIDGET_SIZES, narrowBelow: WIDGET_NARROW_BELOW, move: command(DESK_WIDGETS_COMMANDS.move), asset: DESK_WIDGET_ASSET, words: WIDGETS_WORDS };
  };

  /** The widget a command is about: by its id, else by its name as it was said ("tips", "the tips widget"). */
  const widgetArg = (args: Record<string, unknown>): DesktopWidget => {
    const list = all();
    if (!list.length) throw new ShellError('not_available', WIDGETS_WORDS.none);
    const asked = args.widget ?? args.words;
    const said = cleanPhrase(asked).replace(/^the\s+/, '').replace(/\s+widget$/, '');
    const hit = list.find((w) => w.id === asked) ?? list.find((w) => cleanPhrase(w.name) === said || cleanPhrase(w.name).replace(/\s+widget$/, '') === said || w.id === said)
      ?? (said ? list.filter((w) => cleanPhrase(w.name).startsWith(said)) : []).find((_w, _i, a) => a.length === 1);
    if (!hit) throw new ShellError('not_available', `No widget called "${String(asked ?? '')}": ${list.map((w) => w.name).join(', ')}.`);
    return hit;
  };
  const answer = async (message: string, more: Record<string, unknown> = {}) => ({ ...more, deskWidgets: await view(), message });
  const change = async (fn: (d: DeskWidgetsDoc) => void) => { const d = await doc(); fn(d); await save(d); };
  const moveTo = async (w: DesktopWidget, place: WidgetPlace, forms: readonly WidgetForm[]) => change((d) => { for (const f of forms) d.places[f][w.id] = place; d.moved = [...d.moved.filter((k) => k !== w.id), w.id]; if (!isOn(w, d) && !isCard(w)) { if (startsOn(w)) delete d.on[w.id]; else d.on[w.id] = true; } });
  const resize = async (w: DesktopWidget, size: WidgetSize) => {
    if (!w.sizes.includes(size)) throw new ShellError('invalid', `${w.name} can be ${w.sizes.map((s) => WIDGET_SIZES[s].label).join(', ')}.`);
    await change((d) => { if (size === w.sizes[0]) delete d.sizes[w.id]; else d.sizes[w.id] = size; });
    return answer(`${w.name} is ${WIDGET_SIZES[size].label.toLowerCase()}.`, { widget: w.id, size });
  };
  const anchorOf = (said: unknown): WidgetAnchor | null => {
    const s = cleanPhrase(said).replace(/^(?:to\s+)?(?:the\s+)?/, '').replace(/\s+(?:corner|of the desktop)$/, '').replace(/\s+/g, '-');
    return (WIDGET_ANCHORS as readonly string[]).includes(String(said)) ? (said as WidgetAnchor) : (WIDGET_ANCHORS as readonly string[]).includes(s) ? (s as WidgetAnchor) : s === 'middle' || s === 'centre' ? 'center' : null;
  };

  const at = (fn: string) => `${DESKTOP_ADDRESS}/function:widgets-${fn}`;
  const named = (verbs: string[], tail = '') => verbs.flatMap((v) => [`${v} the * widget${tail}`, `${v} * widget${tail}`]);
  const specs: ShellCommandSpec[] = [
    {
      id: DESK_WIDGETS_COMMANDS.list, label: 'Say which widgets there are', group: 'Desktop', address: at('list'), effect: 'read',
      phrases: ['widgets', 'show the widgets', 'list the widgets', 'what widgets are there', 'desktop widgets', 'which widgets are there'],
      run: async () => {
        const v = await view();
        const on = v.list.filter((w) => w.on).map((w) => w.name);
        const off = v.list.filter((w) => !w.on).map((w) => w.name);
        return { deskWidgets: v, widgets: v.list, message: !v.list.length ? WIDGETS_WORDS.none : `${on.length ? `On the desktop: ${on.join(', ')}.` : 'No widget is on the desktop.'}${off.length ? ` Off: ${off.join(', ')}.` : ''}` };
      },
    },
    {
      id: DESK_WIDGETS_COMMANDS.add, label: 'Put a widget on the desktop', group: 'Desktop', address: at('add'), takes: '{ widget }',
      phrases: [...named(['add', 'show', 'turn on']), 'put the * widget on the desktop'],
      run: async (args) => {
        const w = widgetArg(args);
        if (isCard(w)) throw new ShellError('invalid', `${w.name} comes and goes by itself: it has no switch.`);
        await change((d) => { if (startsOn(w)) delete d.on[w.id]; else d.on[w.id] = true; });
        return answer(`${w.name} is on the desktop.`, { widget: w.id, on: true });
      },
    },
    {
      id: DESK_WIDGETS_COMMANDS.remove, label: 'Take a widget off the desktop', group: 'Desktop', address: at('remove'), takes: '{ widget }',
      phrases: [...named(['remove', 'hide', 'turn off']), 'take the * widget off the desktop', 'take the * widget off'],
      run: async (args) => {
        const w = widgetArg(args);
        if (isCard(w)) throw new ShellError('invalid', `${w.name} comes and goes by itself: its X puts it away.`);
        await change((d) => { if (startsOn(w)) d.on[w.id] = false; else delete d.on[w.id]; });
        // (`said` and `undo`: what a port says back with the one press that takes it back, a command of the shell's own)
        const said = `${w.name} is off the desktop. It is in the desktop's menu under Widgets.`;
        return answer(said, { widget: w.id, on: false, said, undo: { label: 'Put it back', command: DESK_WIDGETS_COMMANDS.add, args: { widget: w.id } } });
      },
    },
    {
      id: DESK_WIDGETS_COMMANDS.size, label: 'Pick the size of a widget', group: 'Desktop', address: at('size'), takes: `{ widget, size: ${WIDGET_SIZE_IDS.join(' | ')} }`,
      phrases: ['widget size *'],
      run: async (args) => {
        // by voice: "widget size tips large" (the size is the last word)
        const tail = cleanPhrase(args.words ?? '').split(' ');
        const size = (typeof args.size === 'string' ? args.size : tail.pop()) as WidgetSize;
        const w = widgetArg(args.widget !== undefined ? args : { words: tail.join(' ') });
        if (!(WIDGET_SIZE_IDS as readonly string[]).includes(size)) throw new ShellError('invalid', `A widget is ${WIDGET_SIZE_IDS.join(', ')}.`);
        return resize(w, size);
      },
    },
    // each size and each spot by its own words: "make the tips widget large", "move the tips widget to the top left"
    ...WIDGET_SIZE_IDS.map((s): ShellCommandSpec => ({
      id: `${DESK_WIDGETS_COMMANDS.size}.${s}`, label: `Make a widget ${WIDGET_SIZES[s].label.toLowerCase()}`, group: 'Desktop', address: at(`size-${s}`), takes: '{ widget }',
      phrases: named(['make'], ` ${s}`),
      run: async (args) => resize(widgetArg(args), s),
    })),
    {
      id: DESK_WIDGETS_COMMANDS.move, label: 'Move a widget on the desktop', group: 'Desktop', address: at('move'), takes: `{ widget, to: ${WIDGET_ANCHORS.join(' | ')} } or { widget, col, row, cols, rows }`,
      phrases: ['widget place *'],
      run: async (args) => {
        const w = widgetArg(args);
        // a drop: the cell, and the grid of the screen it was dropped on (its place for that shape of screen only)
        const cell = normalizePlace({ col: args.col, row: args.row, cols: args.cols, rows: args.rows });
        if (cell && !('anchor' in cell)) { await moveTo(w, cell, [widgetForm(cell.cols)]); return answer(`${w.name} is moved.`, { widget: w.id, place: cell }); }
        const to = anchorOf(args.to);
        if (!to) throw new ShellError('invalid', `A widget goes to a cell of the desktop, or to one of: ${WIDGET_ANCHORS.map((a) => WIDGET_ANCHOR_LABEL[a].toLowerCase()).join(', ')}.`);
        const forms = (WIDGET_FORMS as readonly unknown[]).includes(args.form) ? [args.form as WidgetForm] : WIDGET_FORMS;
        await moveTo(w, { anchor: to }, forms);
        return answer(`${w.name} is at the ${WIDGET_ANCHOR_LABEL[to].toLowerCase()} of the desktop.`, { widget: w.id, place: { anchor: to } });
      },
    },
    ...WIDGET_ANCHORS.map((a): ShellCommandSpec => ({
      id: `${DESK_WIDGETS_COMMANDS.move}.${a}`, label: `Move a widget to the ${WIDGET_ANCHOR_LABEL[a].toLowerCase()} of the desktop`, group: 'Desktop', address: at(`move-${a}`), takes: '{ widget }',
      phrases: [...named(['move', 'put'], ` to the ${WIDGET_ANCHOR_LABEL[a].toLowerCase()}`), ...named(['move', 'put'], ` in the ${WIDGET_ANCHOR_LABEL[a].toLowerCase()}`)],
      run: async (args) => {
        const w = widgetArg(args);
        await moveTo(w, { anchor: a }, WIDGET_FORMS);
        return answer(`${w.name} is at the ${WIDGET_ANCHOR_LABEL[a].toLowerCase()} of the desktop.`, { widget: w.id, place: { anchor: a } });
      },
    })),
    {
      id: DESK_WIDGETS_COMMANDS.set, label: 'Change a setting of a widget', group: 'Desktop', address: at('set'), takes: '{ widget, key, value }',
      phrases: ['widget setting *', 'set widget *'],
      run: async (args) => {
        // by voice: "widget setting tips show me off": the widget's name, then the setting's, then what it is set to
        let said = cleanPhrase(args.words ?? '');
        let w: DesktopWidget;
        if (args.widget !== undefined) w = widgetArg(args);
        else {
          const hit = all().map((x) => ({ x, n: cleanPhrase(x.name).replace(/\s+widget$/, '') })).filter(({ n }) => said === n || said.startsWith(`${n} `)).sort((a, b) => b.n.length - a.n.length)[0];
          if (!hit) throw new ShellError('not_available', `Say the widget's name, its setting, then what to set it to. Widgets: ${all().map((x) => x.name).join(', ') || 'none'}.`);
          w = hit.x; said = said.slice(hit.n.length).replace(/^\s*widget\b/, '').trim();
        }
        const list = w.settings ?? [];
        if (!list.length) throw new ShellError('not_available', `${w.name} has no settings of its own.`);
        const s = list.find((x) => x.key === args.key) ?? list.map((x) => ({ x, n: cleanPhrase(x.label) })).filter(({ n }) => said === n || said.startsWith(`${n} `)).sort((a, b) => b.n.length - a.n.length)[0]?.x;
        if (!s) throw new ShellError('invalid', `${w.name} has these settings: ${list.map((x) => x.label).join(', ')}.`);
        const rest = args.key !== undefined ? '' : said.slice(cleanPhrase(s.label).length).trim();
        let value: boolean | string;
        if (s.type === 'switch') {
          const was = valuesOf(w, await doc())[s.key] === true;
          value = typeof args.value === 'boolean' ? args.value : rest ? !/^(?:off|no|false|hide|stop)\b/.test(rest) : !was;
        } else {
          const opt = s.options.find((x) => x.id === args.value) ?? s.options.find((x) => cleanPhrase(x.label) === rest || x.id === rest);
          if (!opt) throw new ShellError('invalid', `${s.label} is one of: ${s.options.map((x) => x.label).join(', ')}.`);
          value = opt.id;
        }
        await change((d) => {
          const mine = { ...(d.values[w.id] ?? {}) };
          if (value === s.default) delete mine[s.key]; else mine[s.key] = value;
          if (Object.keys(mine).length) d.values[w.id] = mine; else delete d.values[w.id];
        });
        const shown = s.type === 'switch' ? (value ? 'on' : 'off') : s.options.find((x) => x.id === value)!.label;
        return answer(`${w.name}: ${s.label} is ${shown}.`, { widget: w.id, key: s.key, value });
      },
    },
    {
      id: DESK_WIDGETS_COMMANDS.read, label: 'Read a widget again', group: 'Desktop', address: at('read'), effect: 'read', takes: '{ widget }',
      phrases: [...named(['refresh', 'update', 'read']), 'read the * widget again'],
      run: async (args) => {
        const w = widgetArg(args);
        reads.delete(w.id);
        const v = await view();
        const mine = v.widgets.find((x) => x.id === w.id);
        return { deskWidgets: v, widget: w.id, message: !mine ? `${w.name} is not on the desktop.` : mine.problem ?? `${w.name} is read again.` };
      },
    },
    {
      id: DESK_WIDGETS_COMMANDS.reset, label: 'Put the widgets back as they were', group: 'Desktop', address: at('reset'), effect: 'remove',
      phrases: ['put the widgets back', 'put the widgets back as they were', 'reset the widgets'],
      run: async () => {
        const s = store();
        if (!s) throw new ShellError('not_available', 'the store on axHub is not available here: the widgets cannot be saved');
        if ((await s.value(DESK_WIDGETS_DOC, null)) !== null) await s.delete(DESK_WIDGETS_DOC);
        return answer('The widgets are back as they were.');
      },
    },
  ];
  const extended = shell.extend(specs);
  if (!extended.ok) throw new ShellError(extended.code, `the desktop's widgets could not add their commands: ${extended.message}`);

  const offs = [
    shell.on('signed.out', () => { reads.clear(); }),
    // an app or plugin that is removed takes its widgets with it: what this person saved about them goes too
    shell.on('app.uninstalled', (data) => {
      const id = isObj(data) && typeof data.id === 'string' ? data.id : '';
      if (!id) return;
      for (const k of [...reads.keys()]) if (k.startsWith(`${id}.`)) reads.delete(k);
      void (async () => {
        try {
          const d = await doc();
          const next = forgetWidgets(d, (k) => k.startsWith(`${id}.`));
          if (JSON.stringify(next) !== JSON.stringify(d)) await save(next);
        } catch { /* nothing saved to clear, or no store: the widgets are gone from the list either way */ }
      })();
    }),
  ];

  return Object.freeze({
    frame: DESK_WIDGETS_MODULE, all, view,
    list: async () => { const l = all(); const d = await doc(); return { list: listed(l, d), changed: Boolean(changedFrom(l, d)) }; },
    stale: (id: string) => { reads.delete(id); },
    dispose: () => { for (const off of offs) off(); reads.clear(); },
  });
}
