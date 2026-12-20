/**
 * James's desktop (`home: "desktop"` on the landing page document, server/landing.py): a home screen of app icons
 * (Files, Photos, Videos, ChatGPT setup, Settings, and any links he adds) over a wallpaper he picks. He drags icons to
 * arrange them (drop one on the dock to pin it, on the grid to unpin it), and taps Edit desktop to rename, recolour,
 * pin or remove one, add links and pick the wallpaper. A switch on the page and in settings flips between this
 * desktop and the landing page.
 *
 * Colours are theme colours by name and the wallpaper a theme tint or a picture from Files, so it reads well in every
 * theme, light and dark. Framework controls only (Button, TextField, SelectField, Switch, Container, Note); this
 * plugin's CSS (desktop.css) only lays the grid out. Every action is a command (`function:mcpdesktop.<x>`,
 * registerDesktopActions); every icon tile is a button target and every field a `setting:mcpdesktop.<id>` target.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import type { AxfRuntime } from '@console/axf/core';
import { Button, Container, Icon, Meter, Note, SelectField, Switch, TextField, useControlTargets, useRuntime, type ControlTargetDef } from '@console/axf/react';
import { FILES_VIEW, capBytes, capGb, filesOn, formatBytes, jamesApi, type FileRow, type JamesGallery, type JamesStatus } from './hubFiles';
import { ACCENTS, LANDING_VIEW, LINK_ICONS, landingApi, landingPage, saveNow, type Accent, type Landing } from './landing';
import { DESK_EDITING_ATTR, DESK_ICON_ATTR } from './jamesSpots';
import { LAUNCHER_ATTR } from './shell';
import { viewingAs } from './viewAsJames';
import './desktop.css';

export const DESKTOP_TITLE = 'Desktop';
export const HOMES = ['landing', 'desktop', 'shell'] as const;
export const HOME_LABELS: Record<Home, string> = { landing: 'Landing page', desktop: 'Desktop', shell: 'Shell (everything in one screen)' };
export type Home = (typeof HOMES)[number];
export const WALLPAPERS = ['theme', 'picture'] as const;
export type WallpaperKind = (typeof WALLPAPERS)[number];
export const MAX_ICONS = 24;
const ACCENT_NAMES: Record<Accent, string> = { accent: 'Theme colour', info: 'Blue', success: 'Green', warning: 'Amber', danger: 'Red' };

export interface DesktopIcon { id: string; label: string; icon: string; color: Accent; to: string; pinned: boolean }
export interface Desktop { wallpaper: { kind: WallpaperKind; tone: Accent; picture: string }; icons: DesktopIcon[] }

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const say = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);

/* ---------- what an icon opens, and whether it works here ---------- */

/** Opens an icon: a screen by its view id, a command by its name, or an https address in a new tab. */
export function launch(rt: AxfRuntime, to: string): void {
  if (to.startsWith('view:')) rt.navigate(to.slice(5));
  else if (to.startsWith('action:')) rt.dispatch(to.slice(7));
  else if (to.startsWith('https://')) window.open(to, '_blank', 'noopener,noreferrer');
}
/** An icon shows only while what it opens is there (no dead icons when Files, Gallery or ChatGPT is off). */
export function iconWorks(rt: AxfRuntime, to: string): boolean {
  if (to.startsWith('https://')) return true;
  if (to.startsWith('view:')) { const v = to.slice(5); return v === LANDING_VIEW || v in rt.uiRenderers.views; }
  if (to.startsWith('action:')) return !!rt.actions.get(to.slice(7).split(':')[0] ?? '');
  return false;
}
const toOf = (raw: string): string => {
  const s = raw.trim();
  if (s.startsWith('view:') || s.startsWith('action:') || s.startsWith('https://')) return s;
  if (s.startsWith('http://')) return `https://${s.slice(7)}`;
  return s.includes('.') && !s.includes(' ') ? `https://${s}` : `view:${s}`;
};
const iconId = (label: string, taken: string[]): string => {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'link';
  let id = base; let n = 2;
  while (taken.includes(id)) id = `${base}-${n++}`;
  return id;
};
const findIcon = (d: Desktop, w: string): DesktopIcon | undefined => {
  const k = w.trim().toLowerCase();
  return d.icons.find((x) => x.id === k) ?? d.icons.find((x) => x.label.toLowerCase() === k);
};

/** The icons in their saved order with `id` moved to `index` of the list and pinned or not (a drop). */
export function placeIcon(icons: DesktopIcon[], id: string, index: number, pinned: boolean): DesktopIcon[] {
  const from = icons.findIndex((x) => x.id === id);
  if (from < 0) return icons;
  const out = icons.slice();
  const [it] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(out.length, index)), 0, { ...it!, pinned });
  return out;
}

/* ---------- the desktop's own state: arranging, the icon being edited, the editor draft ---------- */

interface DeskState { editing: boolean; selected: string; draft: Desktop | null }
let desk: DeskState = { editing: false, selected: '', draft: null };
const listeners = new Set<() => void>();
const setDesk = (p: Partial<DeskState>) => { desk = { ...desk, ...p }; for (const l of listeners) l(); };
const useDesk = (): DeskState => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => desk);
const usePage = () => useSyncExternalStore(landingPage.subscribe, landingPage.get);
const savedDesktop = (): Desktop | null => (landingPage.get().saved as (Landing & { desktop?: Desktop }) | null)?.desktop ?? null;
async function currentDesktop(): Promise<Desktop | null> {
  const l = (landingPage.get().saved ?? await landingPage.load()) as (Landing & { desktop?: Desktop }) | null;
  return l?.desktop ?? null;
}

async function saveDesktop(rt: AxfRuntime, d: Desktop, done: string): Promise<boolean> {
  const ok = await saveNow(rt, { desktop: d } as Partial<Landing>, done);
  if (ok && desk.draft) setDesk({ draft: clone(savedDesktop() ?? d) });
  return ok;
}
const HOME_SHOWS: Record<Home, string> = { landing: 'The landing page shows.', desktop: 'The desktop shows.', shell: 'The shell shows: everything in one screen.' };
/**
 * Picks what the page shows: the landing page, the desktop or the shell (saved, so it stays picked). While Brett's
 * admin login is viewing as James (read-only) the pick opens in this browser only and nothing of James's is saved.
 */
export async function setHome(rt: AxfRuntime, home: Home): Promise<boolean> {
  if (await viewingAs.load()) {
    if (!landingPage.get().saved) await landingPage.load();
    if (!landingPage.show(home)) return false;
    rt.toast(`${HOME_SHOWS[home]} Viewing as James: his own pick is not changed.`, 'info', DESKTOP_TITLE);
    return true;
  }
  return saveNow(rt, { home } as Partial<Landing>, HOME_SHOWS[home]);
}
async function editIcons(rt: AxfRuntime, fn: (d: Desktop) => string | void, done: string | (() => string)): Promise<boolean> {
  const cur = await currentDesktop();
  if (!cur) return false;
  const d = clone(cur);
  const problem = fn(d);
  if (problem) { rt.toast(problem, 'warning', DESKTOP_TITLE); return false; }
  return saveDesktop(rt, d, typeof done === 'function' ? done() : done);
}

/* ---------- commands: what buttons, voice and remote callers run ---------- */

export function registerDesktopActions(rt: AxfRuntime): void {
  const open = () => rt.navigate(LANDING_VIEW);
  const named = (w: string, fn: (x: DesktopIcon, d: Desktop) => string | void, done: (x: DesktopIcon) => string) => {
    let hit: DesktopIcon | undefined;
    void editIcons(rt, (d) => { hit = findIcon(d, w); if (!hit) return `No icon "${w}" on the desktop.`; return fn(hit, d); }, () => done(hit!));
  };
  rt.actions.register('mcpdesktop.open', () => { open(); void setHome(rt, 'desktop'); }, { label: 'Desktop: show the desktop (instead of the landing page)', effect: 'write' });
  rt.actions.register('mcpdesktop.landing', () => { open(); void setHome(rt, 'landing'); }, { label: 'Desktop: show the landing page instead', effect: 'write' });
  rt.actions.register('mcpdesktop.toggle', () => {
    void landingPage.load().then((l) => { const h = (l as (Landing & { home?: Home }) | null)?.home ?? 'landing'; open(); void setHome(rt, HOMES[(HOMES.indexOf(h) + 1) % HOMES.length]!); });
  }, { label: 'Desktop: switch to the next launcher (landing page, desktop, shell)', effect: 'write' });
  rt.actions.register('mcpdesktop.home', ([w = '']) => {
    const k = w.trim().toLowerCase();
    const h = (HOMES as readonly string[]).includes(k) ? (k as Home) : HOMES.find((x) => k && HOME_LABELS[x].toLowerCase().startsWith(k));
    if (!h) { rt.toast(`It shows ${HOMES.join(', ')}.`, 'warning', DESKTOP_TITLE); return; }
    open(); void setHome(rt, h);
  }, { label: 'Pick what James sees: landing, desktop or shell', params: true, effect: 'write' });
  rt.actions.register('mcpdesktop.edit', () => { open(); void currentDesktop().then((d) => { if (d) setDesk({ editing: true, draft: clone(d) }); }); }, { label: 'Desktop: edit it (names, colours, pins, links, wallpaper)', effect: 'navigate' });
  rt.actions.register('mcpdesktop.edit-icon', ([...w]) => {
    open();
    void currentDesktop().then((d) => {
      const x = d && findIcon(d, w.join(':'));
      if (!d || !x) { rt.toast(`No icon "${w.join(':')}" on the desktop.`, 'warning', DESKTOP_TITLE); return; }
      setDesk(desk.editing && desk.draft ? { selected: x.id } : { editing: true, draft: clone(d), selected: x.id });
    });
  }, { label: 'Desktop: edit one icon (its name): opens the editor on it', params: true, effect: 'navigate' });
  rt.actions.register('mcpdesktop.done', () => setDesk({ editing: false, draft: null, selected: '' }), { label: 'Desktop: stop editing', effect: 'navigate' });
  rt.actions.register('mcpdesktop.launch', ([...w]) => {
    void currentDesktop().then((d) => { const x = d && findIcon(d, w.join(':')); if (!x) { rt.toast(`No icon "${w.join(':')}" on the desktop.`, 'warning', DESKTOP_TITLE); return; } launch(rt, x.to); });
  }, { label: 'Desktop: open an icon (its name)', params: true, effect: 'navigate' });
  rt.actions.register('mcpdesktop.rename', ([w = '', ...name]) => {
    const to = name.join(':').trim();
    named(w, (x) => { if (!to) return 'Give the icon\'s new name after its old one.'; x.label = to; }, () => `Renamed to ${to}.`);
  }, { label: 'Desktop: rename an icon (its name, then the new name)', params: true, effect: 'write' });
  rt.actions.register('mcpdesktop.recolor', ([w = '', c = '']) => {
    const k = c.trim().toLowerCase();
    const a = (ACCENTS as readonly string[]).includes(k) ? (k as Accent) : ACCENTS.find((x) => k && ACCENT_NAMES[x].toLowerCase() === k);
    named(w, (x) => { if (!a) return `The colour is one of ${ACCENTS.join(', ')}.`; x.color = a; }, (x) => `${x.label} is ${ACCENT_NAMES[a!].toLowerCase()} now.`);
  }, { label: 'Desktop: recolour an icon (its name, then accent, info, success, warning or danger)', params: true, effect: 'write' });
  rt.actions.register('mcpdesktop.pin', ([...w]) => named(w.join(':'), (x) => { x.pinned = true; }, (x) => `${x.label} is pinned to the dock.`), { label: 'Desktop: pin an icon to the dock (its name)', params: true, effect: 'write' });
  rt.actions.register('mcpdesktop.unpin', ([...w]) => named(w.join(':'), (x) => { x.pinned = false; }, (x) => `${x.label} is off the dock.`), { label: 'Desktop: unpin an icon from the dock (its name)', params: true, effect: 'write' });
  rt.actions.register('mcpdesktop.move', ([w = '', at = '']) => {
    const n = Number.parseInt(at, 10);
    named(w, (x, d) => { if (!Number.isFinite(n) || n < 1) return 'Give the place to move it to (1 is first).'; d.icons = placeIcon(d.icons, x.id, n - 1, x.pinned); }, (x) => `${x.label} moved to place ${n}.`);
  }, { label: 'Desktop: move an icon to a place (its name, then 1 for first)', params: true, effect: 'write' });
  rt.actions.register('mcpdesktop.add-link', ([label = '', ...to]) => {
    const where = to.join(':').trim(); const name = label.trim();
    void editIcons(rt, (d) => {
      if (!name || !where) return 'Give the link\'s name, then where it goes (a screen or an https address).';
      if (d.icons.length >= MAX_ICONS) return `At most ${MAX_ICONS} icons on the desktop.`;
      d.icons.push({ id: iconId(name, d.icons.map((x) => x.id)), label: name, icon: 'external', color: 'accent', to: toOf(where), pinned: false });
    }, `${name} added to the desktop.`);
  }, { label: 'Desktop: add a link icon (its name, then a screen or an https address)', params: true, effect: 'write' });
  rt.actions.register('mcpdesktop.remove', ([...w]) => {
    let label = '';
    void editIcons(rt, (d) => { const x = findIcon(d, w.join(':')); if (!x) return `No icon "${w.join(':')}" on the desktop.`; label = x.label; d.icons = d.icons.filter((y) => y !== x); }, () => `${label} removed from the desktop.`).then((ok) => { if (ok) setDesk({ selected: '' }); });
  }, { label: 'Desktop: remove an icon (its name)', params: true, effect: 'destructive' });
  rt.actions.register('mcpdesktop.wallpaper', ([kind = '', ...rest]) => {
    const k = kind.trim().toLowerCase(); const arg = rest.join(':').trim();
    void editIcons(rt, (d) => {
      if (k === 'picture') { if (!arg) return 'Give the picture\'s file name from Files.'; d.wallpaper = { ...d.wallpaper, kind: 'picture', picture: arg }; return; }
      if (k === 'theme') {
        const tone = (arg || d.wallpaper.tone).toLowerCase();
        if (!(ACCENTS as readonly string[]).includes(tone)) return `The wallpaper colour is one of ${ACCENTS.join(', ')}.`;
        d.wallpaper = { ...d.wallpaper, kind: 'theme', tone: tone as Accent }; return;
      }
      return 'The wallpaper is theme (then a colour) or picture (then a file name from Files).';
    }, 'Wallpaper saved.');
  }, { label: 'Desktop: set the wallpaper (theme and a colour, or picture and a file name from Files)', params: true, effect: 'write' });
  rt.actions.register('mcpdesktop.reset', () => {
    void landingApi.get().then((r) => saveDesktop(rt, (r.defaults as Landing & { desktop: Desktop }).desktop, 'The desktop is back to its default icons and wallpaper.'), (e: unknown) => rt.toast(say(e, 'The desktop couldn\'t be read.'), 'danger', DESKTOP_TITLE));
  }, { label: 'Desktop: put the icons and wallpaper back to the defaults', effect: 'destructive' });
}

/* ---------- pieces ---------- */

const tone = (a: Accent): string => `var(--fx-${a})`;
function wallpaperStyle(d: Desktop, url: string): CSSProperties {
  if (d.wallpaper.kind === 'picture' && url) return { backgroundImage: `url("${url}")`, backgroundSize: 'cover', backgroundPosition: 'center' };
  const t = tone(d.wallpaper.tone);
  return { backgroundImage: `linear-gradient(160deg, color-mix(in srgb, ${t} calc(var(--fx-opacity-tint) * 200%), transparent), color-mix(in srgb, ${t} calc(var(--fx-opacity-tint) * 50%), transparent))`, backgroundColor: 'var(--fx-bg)' };
}
function useWallpaper(d: Desktop, tick: number): string {
  const [url, setUrl] = useState('');
  const name = d.wallpaper.kind === 'picture' ? d.wallpaper.picture : '';
  useEffect(() => {
    if (!name) { setUrl(''); return; }
    let live = true; let made = '';
    landingApi.picture('wallpaper').then((b) => { if (!live) return; made = URL.createObjectURL(b); setUrl(made); }, () => { if (live) setUrl(''); });
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [name, tick]);
  return url;
}

interface Drag { id: string; x: number; y: number; moved: boolean; over: { area: 'grid' | 'dock'; index: number } | null }
const SLOP = 6;

/** Where a pointer would drop: the area under it and the place in the whole list (pinned icons count in order too). */
function dropAt(x: number, y: number, icons: DesktopIcon[], dragging: string): Drag['over'] {
  const el = document.elementFromPoint(x, y);
  const area = el?.closest('[data-axp-desk-area]')?.getAttribute('data-axp-desk-area') as 'grid' | 'dock' | undefined;
  if (!area) return null;
  const tile = el?.closest('[data-axp-desk-icon]');
  const on = tile?.getAttribute('data-axp-desk-icon');
  const rest = icons.filter((i) => i.id !== dragging);
  if (on && on !== dragging) {
    const r = tile!.getBoundingClientRect();
    const after = x > r.left + r.width / 2;
    const i = rest.findIndex((t) => t.id === on);
    return { area, index: i + (after ? 1 : 0) };
  }
  // empty space in an area: the end of that area
  const last = rest.map((t, i) => ({ t, i })).filter(({ t }) => t.pinned === (area === 'dock')).pop();
  return { area, index: last ? last.i + 1 : (area === 'dock' ? rest.length : 0) };
}

interface TileProps { x: DesktopIcon; rt: AxfRuntime; d: Desktop; drag: Drag | null; setDrag: (v: Drag | null) => void; editing: boolean; selected: boolean; onPlace: (icons: DesktopIcon[], what: string) => void }
function Tile({ x, rt, d, drag, setDrag, editing, selected, onPlace }: TileProps) {
  const ref = useRef<Drag | null>(null);
  const dragged = useRef(false);
  const update = (v: Drag | null) => { ref.current = v; setDrag(v); };
  const down = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    // a finger drags only while editing (touch-action: none there), so the desktop still scrolls on a phone
    if (e.pointerType === 'touch' && !editing) return;
    dragged.current = false;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    update({ id: x.id, x: e.clientX, y: e.clientY, moved: false, over: null });
  };
  const move = (e: PointerEvent<HTMLButtonElement>) => {
    const g = ref.current;
    if (!g) return;
    const moved = g.moved || Math.abs(e.clientX - g.x) > SLOP || Math.abs(e.clientY - g.y) > SLOP;
    if (moved) e.preventDefault();
    update({ ...g, moved, over: moved ? dropAt(e.clientX, e.clientY, d.icons, x.id) : null });
  };
  const up = () => {
    const g = ref.current;
    update(null);
    if (!g?.moved) return;
    dragged.current = true;
    if (!g.over) return;
    const icons = placeIcon(d.icons, x.id, g.over.index, g.over.area === 'dock');
    if (JSON.stringify(icons) !== JSON.stringify(d.icons)) onPlace(icons, `${x.label} ${g.over.area === 'dock' && !x.pinned ? 'is pinned to the dock' : g.over.area === 'grid' && x.pinned ? 'is off the dock' : 'moved'}.`);
  };
  const key = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    const at = d.icons.findIndex((i) => i.id === x.id) + (e.key === 'ArrowLeft' ? -1 : 1);
    if (at >= 0 && at < d.icons.length) onPlace(placeIcon(d.icons, x.id, at, x.pinned), `${x.label} moved.`);
  };
  const dragging = drag?.id === x.id && drag.moved;
  const target = drag?.moved && drag.id !== x.id && drag.over ? d.icons.filter((i) => i.id !== drag.id)[drag.over.index]?.id === x.id : false;
  return (
    <li className={`axp-hub-landing-desk-cell${editing ? ' is-editing' : ''}${dragging ? ' is-dragging' : ''}${target ? ' is-drop-before' : ''}${selected ? ' is-selected' : ''}`} {...{ [DESK_ICON_ATTR]: x.id, [DESK_EDITING_ATTR]: editing ? 'yes' : 'no' }}>
      <Button tone="quiet" id={`mcpdesktop-icon-${x.id}`} aria-label={editing ? `Edit ${x.label}` : `Open ${x.label}`} title={`${x.label} (drag to arrange; Alt+arrows move it)`}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => update(null)} onKeyDown={key}
        onClick={() => { if (dragged.current) { dragged.current = false; return; } if (editing) setDesk({ selected: selected ? '' : x.id }); else launch(rt, x.to); }}>
        <span className="axp-hub-landing-desk-tile">
          <span className="axp-hub-landing-desk-badge" style={{ color: tone(x.color), backgroundColor: `color-mix(in srgb, ${tone(x.color)} calc(var(--fx-opacity-tint) * 100%), var(--fx-surface))` }}><Icon name={x.icon} /></span>
          <span className="axp-hub-landing-desk-label">{x.label}{x.to.startsWith('https://') && <> <Icon name="external" /></>}</span>
        </span>
      </Button>
    </li>
  );
}

/* ---------- the editor: one icon, links, wallpaper ---------- */

function fieldTarget(id: string, label: string, get: () => unknown, setV: (v: string) => string | void, options?: () => string[]): ControlTargetDef {
  return {
    address: `setting:mcpdesktop.${id}`, kind: 'setting', label, detail: `${DESKTOP_TITLE} · ${options ? 'Choice' : 'Field'}`, icon: options ? 'list' : 'edit',
    keywords: ['desktop', 'launcher', 'home screen', id], can: ['state', 'set', 'focus'],
    get, set: (v) => setV(String(v ?? '').trim()) || undefined,
    state: () => ({ type: options ? 'choice' : 'text', ...(options ? { options: options() } : {}) }),
  };
}
const changeDraft = (fn: (d: Desktop) => void) => { if (!desk.draft) return; const d = clone(desk.draft); fn(d); setDesk({ draft: d }); };

function IconEditor({ x, rt }: { x: DesktopIcon; rt: AxfRuntime }) {
  const change = (fn: (i: DesktopIcon) => void) => changeDraft((d) => { const it = d.icons.find((i) => i.id === x.id); if (it) fn(it); });
  const dead = !iconWorks(rt, x.to);
  useControlTargets([
    fieldTarget('icon-name', 'Icon name', () => x.label, (v) => { if (!v) return 'The name can\'t be empty'; change((i) => { i.label = v; }); }),
    fieldTarget('icon-colour', 'Icon colour', () => x.color, (v) => { if (!(ACCENTS as readonly string[]).includes(v)) return `The colour is one of ${ACCENTS.join(', ')}`; change((i) => { i.color = v as Accent; }); }, () => [...ACCENTS]),
  ], `desk-icon|${x.id}`);
  return (
    <div className="fx-stack" data-axf-target={`row:mcpdesktop/${x.id}`}>
      <div className="fx-row fx-row--wrap">
        <TextField label="Name" value={x.label} onChange={(v) => change((i) => { i.label = v; })} required error={x.label.trim() ? undefined : 'The name can\'t be empty.'} />
        <SelectField label="Colour" value={x.color} options={ACCENTS.map((a) => ({ value: a, label: ACCENT_NAMES[a] }))} onChange={(v) => change((i) => { i.color = v as Accent; })} />
        <SelectField label="Picture" value={x.icon} options={LINK_ICONS.map((ic) => ({ value: ic, label: ic }))} onChange={(v) => change((i) => { i.icon = v; })} />
      </div>
      <TextField label="Opens" value={x.to} onChange={(v) => change((i) => { i.to = v; })} hint="A screen (view:mcp-files), a command (action:mcpgallery.photos) or an https:// address" error={dead && !x.to.startsWith('https://') ? 'That isn\'t in this console, so the icon is hidden.' : undefined} />
      <div className="fx-row fx-row--tight fx-row--wrap">
        <Switch label={`Pin ${x.label || 'this icon'} to the dock`} checked={x.pinned} onChange={(v) => change((i) => { i.pinned = v; })} />
        <Button size="sm" tone="danger" icon="trash" id={`mcpdesktop-remove-${x.id}`} aria-label={`Remove ${x.label}`} onClick={() => { changeDraft((d) => { d.icons = d.icons.filter((i) => i.id !== x.id); }); setDesk({ selected: '' }); }}>Remove</Button>
      </div>
    </div>
  );
}

function DesktopEditor({ d, images }: { d: Desktop; images: string[] }) {
  const rt = useRuntime();
  const s = useDesk();
  const [busy, setBusy] = useState(false);
  const saved = savedDesktop();
  const changed = JSON.stringify(d) !== JSON.stringify(saved);
  const sel = d.icons.find((i) => i.id === s.selected);
  const bad = d.icons.some((i) => !i.label.trim()) || (d.wallpaper.kind === 'picture' && !d.wallpaper.picture);
  const save = async () => {
    setBusy(true);
    const icons = d.icons.map((i) => ({ ...i, label: i.label.trim(), to: toOf(i.to) }));
    await saveDesktop(rt, { ...d, icons }, 'Desktop saved.');
    setBusy(false);
  };
  const pics = [...new Set([...images, ...(d.wallpaper.picture ? [d.wallpaper.picture] : [])])];
  useControlTargets([
    fieldTarget('wallpaper', 'Wallpaper', () => d.wallpaper.kind, (v) => { if (!(WALLPAPERS as readonly string[]).includes(v)) return `The wallpaper is ${WALLPAPERS.join(' or ')}`; changeDraft((x) => { x.wallpaper.kind = v as WallpaperKind; }); }, () => [...WALLPAPERS]),
    fieldTarget('wallpaper-colour', 'Wallpaper colour', () => d.wallpaper.tone, (v) => { if (!(ACCENTS as readonly string[]).includes(v)) return `The colour is one of ${ACCENTS.join(', ')}`; changeDraft((x) => { x.wallpaper.tone = v as Accent; }); }, () => [...ACCENTS]),
    fieldTarget('wallpaper-picture', 'Wallpaper picture', () => d.wallpaper.picture, (v) => changeDraft((x) => { x.wallpaper.picture = v; }), () => pics),
  ], `desk-edit|${pics.length}`);
  return (
    <Container title="Edit the desktop" icon="edit" actions={(
      <div className="fx-row fx-row--tight fx-row--wrap">
        <Button size="sm" tone="primary" icon="check" id="mcpdesktop-save" busy={busy} disabled={!changed || bad} onClick={() => void save()}>Save</Button>
        <Button size="sm" icon="x" id="mcpdesktop-done" confirm={changed ? 'Stop editing? The changes not saved are dropped.' : undefined} onClick={() => setDesk({ editing: false, draft: null, selected: '' })}>Done</Button>
      </div>
    )}>
      <div className="fx-stack fx-stack--lg" data-axf-target="panel:mcpdesktop.editor">
        {sel ? <IconEditor x={sel} rt={rt} /> : <p className="fx-small fx-muted">Tap an icon to rename, recolour, pin or remove it. Drag icons to arrange them; drop one on the dock to pin it.</p>}
        <div className="fx-row fx-row--wrap">
          <Button size="sm" icon="plus" id="mcpdesktop-add-link" disabled={d.icons.length >= MAX_ICONS} onClick={() => { const id = iconId('link', d.icons.map((i) => i.id)); changeDraft((x) => { x.icons.push({ id, label: 'New link', icon: 'external', color: 'accent', to: 'https://', pinned: false }); }); setDesk({ selected: id }); }}>Add a link</Button>
        </div>
        <div className="fx-row fx-row--wrap">
          <SelectField label="Wallpaper" value={d.wallpaper.kind} options={[{ value: 'theme', label: 'Theme colour' }, { value: 'picture', label: 'A picture from Files' }]} onChange={(v) => changeDraft((x) => { x.wallpaper.kind = v as WallpaperKind; })} />
          {d.wallpaper.kind === 'theme' && <SelectField label="Wallpaper colour" value={d.wallpaper.tone} options={ACCENTS.map((a) => ({ value: a, label: ACCENT_NAMES[a] }))} onChange={(v) => changeDraft((x) => { x.wallpaper.tone = v as Accent; })} />}
          {d.wallpaper.kind === 'picture' && <SelectField label="Wallpaper picture" value={d.wallpaper.picture} options={[{ value: '', label: 'Pick a picture' }, ...pics.map((n) => ({ value: n, label: n }))]} onChange={(v) => changeDraft((x) => { x.wallpaper.picture = v; })} error={d.wallpaper.picture ? undefined : 'Pick a picture, or use the theme colour.'} />}
        </div>
        <div className="fx-row fx-row--wrap">
          <p className="fx-small fx-muted">{pics.length ? 'Pictures come from your Files.' : 'Upload a picture on the Files page to use it as the wallpaper.'}</p>
          {filesOn(rt) && <Button size="sm" icon="upload" id="mcpdesktop-upload-picture" onClick={() => { rt.navigate(FILES_VIEW); rt.dispatch('mcpfiles.upload'); }}>Upload a picture</Button>}
        </div>
        <div className="fx-row fx-row--wrap">
          <Button size="sm" tone="danger" icon="undo" id="mcpdesktop-reset" confirm="Put the desktop back to its default icons and wallpaper? Your names, colours, pins and links are replaced." onClick={() => rt.dispatch('mcpdesktop.reset')}>Reset the desktop</Button>
        </div>
      </div>
    </Container>
  );
}

/* ---------- the switch, on every launcher and in settings ---------- */

export function HomeSwitch({ where }: { where: string }) {
  const rt = useRuntime();
  const p = usePage();
  const home = ((p.saved as (Landing & { home?: Home }) | null)?.home ?? 'landing') as Home;
  const [busy, setBusy] = useState(false);
  useControlTargets([
    fieldTarget(`home-${where}`, 'Show', () => home, (v) => { if (!(HOMES as readonly string[]).includes(v)) return `It shows ${HOMES.join(', ')}`; void setHome(rt, v as Home); }, () => [...HOMES]),
  ], `desk-home|${where}|${home}`);
  return <SelectField label="Show" value={home} disabled={busy || !p.saved} options={HOMES.map((h) => ({ value: h, label: HOME_LABELS[h] }))} hint="The landing page, app icons over a wallpaper, or a shell with a menu that opens every page in one screen." onChange={(v) => { setBusy(true); void setHome(rt, v as Home).finally(() => setBusy(false)); }} />;
}

/* ---------- the desktop ---------- */

export function DesktopPage() {
  const rt = useRuntime();
  const p = usePage();
  const s = useDesk();
  const [drag, setDrag] = useState<Drag | null>(null);
  const [images, setImages] = useState<string[]>([]);
  const saved = savedDesktop();
  const d = s.editing && s.draft ? s.draft : saved;
  const url = useWallpaper(saved ?? { wallpaper: { kind: 'theme', tone: 'accent', picture: '' }, icons: [] }, p.tick);
  useEffect(() => { if (s.editing) landingApi.files('name').then((r) => setImages(r.files.filter((f) => f.type.startsWith('image/')).map((f) => f.name)), () => setImages([])); }, [s.editing]);
  if (!d) return <Note tone="warning">The desktop couldn't be read.</Note>;
  const shown = d.icons.filter((i) => s.editing || iconWorks(rt, i.to));
  const grid = shown.filter((i) => !i.pinned);
  const dock = shown.filter((i) => i.pinned);
  // while editing, a drag rearranges the draft (saved with Save); otherwise it is saved at once
  const place = (icons: DesktopIcon[], what: string) => {
    if (s.editing) changeDraft((x) => { x.icons = icons; });
    else void saveDesktop(rt, { ...d, icons }, what);
  };
  const tiles = (list: DesktopIcon[]) => list.map((x) => (
    <Tile key={x.id} x={x} rt={rt} d={d} drag={drag} setDrag={setDrag} editing={s.editing} selected={s.selected === x.id} onPlace={place} />
  ));
  const over = drag?.moved ? drag.over?.area : undefined;
  return (
    <div className="fx-stack fx-stack--lg" {...{ [LAUNCHER_ATTR]: 'desktop' }} data-axf-target="panel:mcpdesktop.page">
      <div className="fx-row fx-row--between fx-row--wrap">
        <HomeSwitch where="desktop" />
        {!s.editing && <Button size="sm" icon="edit" id="mcpdesktop-edit" onClick={() => rt.dispatch('mcpdesktop.edit')}>Edit desktop</Button>}
      </div>
      {s.editing && s.draft && <DesktopEditor d={s.draft} images={images} />}
      <div className="axp-hub-landing-desk" style={wallpaperStyle(d, d.wallpaper.picture === saved?.wallpaper.picture ? url : '')} data-axf-target="panel:mcpdesktop.screen">
        <ul className={`axp-hub-landing-desk-grid${over === 'grid' ? ' is-over' : ''}`} data-axp-desk-area="grid" aria-label="Desktop icons">
          {tiles(grid)}
          {grid.length === 0 && <li className="axp-hub-landing-desk-empty fx-small">Drag an icon here to take it off the dock.</li>}
        </ul>
        <ul className={`axp-hub-landing-desk-dock${over === 'dock' ? ' is-over' : ''}`} data-axp-desk-area="dock" aria-label="Dock (pinned icons)">
          {tiles(dock)}
          {dock.length === 0 && <li className="axp-hub-landing-desk-empty fx-small">Drop an icon here to pin it.</li>}
        </ul>
      </div>
    </div>
  );
}

/* ---------- Brett's console: James's hub (server/hub_files.py, james_router) ---------- */

const JAMES = "James's hub";

/**
 * Brett opens James's hub from his own console: its storage (used, cap, free disk) with the cap and warning level he
 * can change, the latest files, the galleries and what the page shows, all read live from James's pages container
 * with its own console token, so nothing waits on a password or a code from James. Open James's hub goes to his
 * domain, where Brett signs in with his own admin login.
 */
export function JamesHubPanel() {
  const rt = useRuntime();
  const [st, setSt] = useState<JamesStatus | null>(null);
  const [files, setFiles] = useState<FileRow[] | null>(null);
  const [gallery, setGallery] = useState<JamesGallery | null>(null);
  const [page, setPage] = useState<{ title: string; home: Home } | null>(null);
  const [cap, setCap] = useState('');
  const [warn, setWarn] = useState('');
  const [title, setTitle] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState('');
  const load = async () => {
    setBusy('load'); setProblem('');
    try {
      const s = await jamesApi.status();
      setSt(s);
      if (s.storage) { setCap(capGb(s.storage.quota)); setWarn(String(s.storage.warnPercent)); }
      if (s.configured && s.reachable && !s.error) {
        const [f, g, l] = await Promise.allSettled([jamesApi.files('newest'), jamesApi.gallery(), jamesApi.landing()]);
        setFiles(f.status === 'fulfilled' ? f.value.files.slice(0, 8) : null);
        setGallery(g.status === 'fulfilled' ? g.value : null);
        if (l.status === 'fulfilled') { const p = { title: String(l.value.landing.title ?? ''), home: (l.value.landing.home ?? 'landing') as Home }; setPage(p); setTitle(p.title); }
      }
    } catch (e) { setProblem(say(e, "James's hub couldn't be read.")); }
    setBusy('');
  };
  useEffect(() => { void load(); }, []);
  const saveCap = async () => {
    const q = capBytes(cap); const w = Number.parseInt(warn, 10);
    if (q === null) { rt.toast('The cap is a number of GB (empty = no cap).', 'warning', JAMES); return; }
    if (!Number.isFinite(w) || w < 1 || w > 100) { rt.toast('The warning level is a percent from 1 to 100.', 'warning', JAMES); return; }
    setBusy('cap');
    try { const r = await jamesApi.setStorage({ quotaBytes: q, warnPercent: w }); setSt((s) => (s ? { ...s, storage: r.storage } : s)); rt.toast(q ? `James's storage cap is ${formatBytes(q)}.` : "James's storage has no cap now.", 'success', JAMES); }
    catch (e) { rt.toast(say(e, "The cap couldn't be saved."), 'danger', JAMES); }
    setBusy('');
  };
  const savePage = async (patch: { title?: string; home?: Home }, done: string) => {
    setBusy('page');
    try { const r = await jamesApi.saveLanding(patch); setPage({ title: String(r.landing.title ?? ''), home: (r.landing.home ?? 'landing') as Home }); setTitle(String(r.landing.title ?? '')); rt.toast(done, 'success', JAMES); }
    catch (e) { rt.toast(say(e, "James's page couldn't be saved."), 'danger', JAMES); }
    setBusy('');
  };
  useControlTargets([
    fieldTarget('james-cap', "James's storage cap (GB)", () => cap, (v) => setCap(v)),
    fieldTarget('james-warn', "James's storage warning (%)", () => warn, (v) => setWarn(v)),
    fieldTarget('james-title', "James's page title", () => title, (v) => setTitle(v)),
    fieldTarget('james-home', 'What James sees', () => page?.home ?? '', (v) => { if (!(HOMES as readonly string[]).includes(v)) return `It shows ${HOMES.join(', ')}`; void savePage({ home: v as Home }, `James sees the ${HOME_LABELS[v as Home].toLowerCase()}.`); }, () => [...HOMES]),
  ], `james-hub|${page?.home ?? ''}`);
  const s = st?.storage;
  const live = !!st?.configured && !!st.reachable && !st.error;
  return (
    <div className="fx-stack" data-axf-target="panel:mcpdesktop.james">
      <div className="fx-row fx-row--tight fx-row--wrap">
        <Button size="sm" tone="primary" icon="external" id="mcpdesktop-james-open" disabled={!st} onClick={() => { if (st) window.open(st.url, '_blank', 'noopener,noreferrer'); }}>Open James's hub</Button>
        <Button size="sm" icon="refresh" id="mcpdesktop-james-refresh" busy={busy === 'load'} onClick={() => void load()}>Refresh</Button>
      </div>
      {problem && <Note tone="danger">{problem}</Note>}
      {st && !live && <Note tone={st.configured ? 'danger' : 'info'}>{st.error ?? "James's hub didn't answer."}</Note>}
      {!st && !problem && <p className="fx-small fx-muted">Reading James's hub…</p>}
      {live && s && (
        <Container title="Storage" icon="cloud">
          <div className="fx-stack">
            <p className="fx-small">{formatBytes(s.used)} used{s.quota ? ` of ${formatBytes(s.quota)}` : ' (no cap)'} · {s.files} files · {formatBytes(s.free)} free on the disk</p>
            {s.quota > 0 && <Meter value={Math.min(100, (s.used / s.quota) * 100)} done={false} label={`James's storage used: ${Math.round((s.used / s.quota) * 100)}%`} />}
            {s.level !== 'ok' && <Note tone={s.level === 'full' ? 'danger' : 'warning'}>{s.level === 'full' ? 'His storage is full: new uploads are refused.' : `His storage is past ${s.warnPercent}%.`}</Note>}
            <div className="fx-row fx-row--wrap">
              <TextField label="Storage cap (GB)" value={cap} onChange={setCap} hint="Empty = no cap." />
              <TextField label="Warn at (%)" value={warn} onChange={setWarn} />
            </div>
            <div className="fx-row fx-row--wrap">
              <Button size="sm" icon="check" id="mcpdesktop-james-cap-save" busy={busy === 'cap'} onClick={() => void saveCap()}>Save the cap</Button>
            </div>
          </div>
        </Container>
      )}
      {live && (
        <Container title="Latest files" icon="folder">
          {files === null ? <p className="fx-small fx-muted">His files couldn't be read (is Files on in his hub?).</p>
            : files.length === 0 ? <p className="fx-small fx-muted">No files yet.</p>
            : <ul className="fx-stack" aria-label="James's latest files">{files.map((f) => <li key={f.name} className="fx-row fx-row--between fx-small"><span><Icon name="file" /> {f.name}</span><span className="fx-muted">{formatBytes(f.size)}</span></li>)}</ul>}
        </Container>
      )}
      {live && (
        <Container title="Galleries" icon="grid">
          {gallery === null ? <p className="fx-small fx-muted">His galleries couldn't be read (is the gallery on in his hub?).</p>
            : <ul className="fx-stack" aria-label="James's galleries">{[gallery.unsorted, ...gallery.albums].map((a) => <li key={a.id} className="fx-row fx-row--between fx-small"><span><Icon name={a.locked ? 'lock' : 'layers'} /> {a.name}</span><span className="fx-muted">{a.locked ? 'locked with his PIN' : `${a.count ?? 0} items`}</span></li>)}</ul>}
        </Container>
      )}
      {live && page && (
        <Container title="His page" icon="home">
          <div className="fx-stack">
            <SelectField label="What James sees" value={page.home} disabled={busy === 'page'} options={HOMES.map((h) => ({ value: h, label: HOME_LABELS[h] }))} onChange={(v) => void savePage({ home: v as Home }, `James sees the ${HOME_LABELS[v as Home].toLowerCase()}.`)} />
            <TextField label="Page title" value={title} onChange={setTitle} />
            <div className="fx-row fx-row--wrap">
              <Button size="sm" icon="check" id="mcpdesktop-james-title-save" busy={busy === 'page'} disabled={!title.trim() || title === page.title} onClick={() => void savePage({ title: title.trim() }, "James's page title saved.")}>Save the title</Button>
            </div>
          </div>
        </Container>
      )}
    </div>
  );
}
