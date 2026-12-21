/**
 * James's landing page (`view:mcp-landing`): the page james.amberxai.com opens on. He edits it himself, right on the
 * page (Edit page): the title and text, the colour and the backdrop, a logo and a picture from his Files, which links
 * show (his Files page and the ChatGPT setup page by default, more of his own) and which sections show. It saves on
 * the console server it runs in (server/landing.py, through data-store@1), so his edits are his alone and never reach
 * Brett's hub.
 *
 * Colours are theme colours by name (accent, info, success, warning, danger) and backdrops theme surfaces, never a
 * colour value: the page follows every theme, light and dark. Framework controls and engine classes only (Button,
 * TextField, SelectField, Switch, Container, Meter, Note; fx-row, fx-stack), phone first. Every button is a
 * console-control@1 target by itself, every field one this page registers (`setting:mcplanding.<id>`), and every
 * action is a command by name (`function:mcplanding.<x>`, registerLandingActions).
 *
 * The front door (Brett, Dec 20 2026: "I just want it to work in the same field."): on James's own address, a browser
 * signed in neither on his hub nor as admin gets one sign-in box. Its two fields take James's hub login and Brett's
 * admin login alike (server/login_guard.py, landing/front-door): no second tab, link or screen.
 */
import { useCallback, useEffect, useState, useSyncExternalStore, type CSSProperties } from 'react';
import type { AxfRuntime } from '@console/axf/core';
import { Button, Container, Icon, Meter, Note, SelectField, Switch, TextField, useControlTargets, useRuntime, type ControlTargetDef } from '@console/axf/react';
import { LoadingSkeleton } from '@console/emptyState';
import { pluginApi } from '@console/plugins';
import { FILES_VIEW, filesOn, formatBytes, type FileRow, type Storage } from './hubFiles';
import { DesktopPage, HomeSwitch, registerDesktopActions, setHome, type Desktop, type Home } from './desktop';
import { LAUNCHER_ATTR, ShellPage, registerShellActions } from './shell';
import { AdminHome, adminApi, adminOnly } from './adminLog';
import { APP_ATTR } from './app';

export const LANDING_VIEW = 'mcp-landing';
export const LANDING_TITLE = 'Landing page';
const FOLDER = 'hub-landing';
const api = pluginApi(FOLDER, 'The landing page', { tokenHome: 'Home → Console token' });
const say = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);

/* ---------- the page document (mcp-landing@1, server/landing.py) ---------- */

export const ACCENTS = ['accent', 'info', 'success', 'warning', 'danger'] as const;
export const BACKGROUNDS = ['plain', 'surface', 'tint'] as const;
export const SECTIONS = ['welcome', 'picture', 'links', 'files', 'storage'] as const;
export const LINK_ICONS = ['external', 'folder', 'upload', 'sparkles', 'home', 'star', 'cloud', 'file', 'rocket', 'bell', 'grid', 'play', 'settings', 'monitor', 'user', 'chart', 'mic', 'box', 'layers', 'zap'] as const;
export type Accent = (typeof ACCENTS)[number];
export type Background = (typeof BACKGROUNDS)[number];
export type SectionId = (typeof SECTIONS)[number];
const ACCENT_LABELS: Record<Accent, string> = { accent: 'Theme colour', info: 'Blue (info)', success: 'Green (success)', warning: 'Amber (warning)', danger: 'Red (danger)' };
const BACKGROUND_LABELS: Record<Background, string> = { plain: 'Plain', surface: 'Card', tint: 'Tinted with the colour' };
const SECTION_LABELS: Record<SectionId, string> = { welcome: 'Title and text', picture: 'Picture', links: 'Links', files: 'Latest files', storage: 'Storage used' };
const MAX_LINKS = 12;
const SIGN_IN_TITLE = 'Sign in';

export interface LandingLink { id: string; label: string; icon: string; to: string; show: boolean }
export interface Landing {
  title: string; text: string; accent: Accent; background: Background; logo: string; picture: string;
  links: LandingLink[]; sections: Record<SectionId, boolean>; openOn: { hosts: string[]; everywhere: boolean };
  /** What the page shows: the landing page, the desktop launcher (desktop.tsx) or the shell (shell.tsx). */
  home: Home; desktop: Desktop; updatedAt?: string;
}

export const landingApi = {
  get: () => api.call<{ landing: Landing; defaults: Landing }>('landing'),
  save: (patch: Partial<Landing>) => api.put<{ landing: Landing }>('landing', patch),
  reset: () => api.post<{ landing: Landing }>('landing/reset', {}),
  /** James's files and the storage line, read by this plugin's server from Files (503 while Files is off). */
  files: (sort: 'newest' | 'name') => api.call<{ files: FileRow[]; storage: Storage }>(`landing/files?sort=${sort}`),
  picture: (which: 'logo' | 'picture' | 'wallpaper') => api.blob(`landing/picture?which=${which}`, undefined, /^image\//),
};

/* ---------- the page's store: what is saved, the draft being edited ---------- */

interface PageState { saved: Landing | null; draft: Landing | null; editing: boolean; error: string; tick: number }
let state: PageState = { saved: null, draft: null, editing: false, error: '', tick: 0 };
const listeners = new Set<() => void>();
const set = (patch: Partial<PageState>) => { state = { ...state, ...patch }; for (const l of listeners) l(); };
const clone = (l: Landing): Landing => JSON.parse(JSON.stringify(l)) as Landing;
let loading: Promise<Landing | null> | null = null;
/**
 * The launcher shown in this browser only (View as James is read-only, so the pick is never saved there): it stays
 * over what the server says, also when the page is read again, until the page is loaded anew.
 */
let shownHome: Home | null = null;
const shown = (l: Landing): Landing => (shownHome && l.home !== shownHome ? { ...l, home: shownHome } : l);

export const landingPage = {
  get: (): PageState => state,
  subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  load(): Promise<Landing | null> {
    loading ??= landingApi.get().then(
      (r) => { const l = shown(r.landing); set({ saved: l, draft: state.editing && state.draft ? state.draft : null, error: '', tick: state.tick + 1 }); return l; },
      (e: unknown) => { set({ error: say(e, 'The landing page couldn\'t be read.') }); return null; },
    ).finally(() => { loading = null; });
    return loading;
  },
  edit: () => { if (state.saved) set({ editing: true, draft: state.draft ?? clone(state.saved) }); },
  discard: () => set({ editing: false, draft: null }),
  change: (fn: (d: Landing) => void) => { if (!state.draft) return; const d = clone(state.draft); fn(d); set({ draft: d }); },
  saved: (l: Landing, keepEditing = false) => { shownHome = null; set({ saved: l, draft: keepEditing ? clone(l) : null, editing: keepEditing, tick: state.tick + 1 }); },
  /** Show a launcher without saving it (View as James): false when the page hasn't been read yet. */
  show(home: Home): boolean {
    if (!state.saved) return false;
    shownHome = home;
    set({ saved: shown(state.saved), draft: null, editing: false, tick: state.tick + 1 });
    return true;
  },
};
const usePage = (): PageState => useSyncExternalStore(landingPage.subscribe, landingPage.get);

/* ---------- commands: what buttons, menus, voice and remote callers run ---------- */

/**
 * In a hub's own app (James's: app.ts puts APP_ATTR on the page) nobody holds a console token: the hub's sign-in wall
 * is what lets the browser in. A 401 there means the sign-in is gone (it ended, or the admin login signed out), never
 * a missing token, so the page says so and opens the wall's sign-in page instead of asking for a token.
 */
const SIGNED_OUT = 'Your sign-in has ended. Sign in again to carry on.';
const REOPENED = 'axp-hub-landing.reopened';
const REOPEN_EVERY_MS = 30_000;
export function signInEnded(e: unknown): boolean {
  return (e as { status?: number } | null)?.status === 401 && typeof document !== 'undefined' && document.documentElement.hasAttribute(APP_ATTR);
}
/** Open the app again from the start, so the wall shows its sign-in page. At most once in a while: it can never loop. */
export function signInAgain(force = false): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const last = Number(window.sessionStorage.getItem(REOPENED) ?? 0);
    if (!force && Date.now() - last < REOPEN_EVERY_MS) return false;
    window.sessionStorage.setItem(REOPENED, String(Date.now()));
  } catch { /* storage unavailable: the page is opened again all the same */ }
  window.location.assign('/');
  return true;
}

export async function saveNow(rt: AxfRuntime, patch: Partial<Landing>, done: string, keepEditing = false): Promise<boolean> {
  try { const r = await landingApi.save(patch); landingPage.saved(r.landing, keepEditing); rt.toast(done, 'success', LANDING_TITLE); return true; } catch (e) {
    if (signInEnded(e)) { rt.toast(SIGNED_OUT, 'warning', SIGN_IN_TITLE); signInAgain(); return false; }
    rt.toast(say(e, 'The landing page couldn\'t be saved.'), 'danger', LANDING_TITLE); return false;
  }
}
export async function saveDraft(rt: AxfRuntime): Promise<boolean> {
  const d = state.draft;
  if (!d) return false;
  const { updatedAt: _u, ...patch } = d;
  return saveNow(rt, patch, 'Landing page saved.');
}
export async function resetLanding(rt: AxfRuntime): Promise<void> {
  try { const r = await landingApi.reset(); landingPage.saved(r.landing, state.editing); rt.toast('The landing page is back to its defaults.', 'success', LANDING_TITLE); } catch (e) { rt.toast(say(e, 'The reset failed.'), 'danger', LANDING_TITLE); }
}
async function current(): Promise<Landing | null> { return state.saved ?? landingPage.load(); }

/** Opens a link: a console screen by its view id, or an https address in a new tab. */
export function openLink(rt: AxfRuntime, to: string): void {
  if (to.startsWith('view:')) rt.navigate(to.slice(5));
  else if (to.startsWith('https://')) window.open(to, '_blank', 'noopener,noreferrer');
}
/** A link to a screen shows only when that screen is there (no dead links); https links always show. */
export function linkWorks(rt: AxfRuntime, to: string): boolean {
  if (!to.startsWith('view:')) return to.startsWith('https://');
  const v = to.slice(5);
  return v === LANDING_VIEW || v in rt.uiRenderers.views;
}
const linkId = (label: string, taken: string[]): string => {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'link';
  let id = base; let n = 2;
  while (taken.includes(id)) id = `${base}-${n++}`;
  return id;
};
const toOf = (raw: string): string => (raw.startsWith('view:') || raw.startsWith('https://') ? raw : raw.startsWith('http://') ? `https://${raw.slice(7)}` : raw.includes('.') ? `https://${raw}` : `view:${raw}`);

/** True in a hub's own app (James's: app.ts marks the page), where the landing page is the app's start page. */
const inHubApp = (): boolean => typeof document !== 'undefined' && document.documentElement.hasAttribute(APP_ATTR);

/**
 * Open the landing page. Where it is the start page (James's app, or the console reached at one of its addresses) it
 * opens in the main area, past the plugin's "Opens in" pick: a start page in a floating window sits over the Dev
 * Console home, and on a phone the sign-in box and the admin's new-password form read as nothing having happened
 * (Dec 21 2026: James's container had "Opens in: window" stored, so admin / admin seemed to do nothing).
 */
export function openLanding(rt: AxfRuntime, startPage = inHubApp()): void {
  if (startPage) rt.navigateHere(LANDING_VIEW);
  else rt.navigate(LANDING_VIEW);
}

/**
 * Opens the landing page at start when the console runs on one of its hosts (james.amberxai.com by default), and
 * whenever this browser owes the admin's new password (admin / admin was just typed on the hub's sign-in page), also
 * when the page document can't be read: the new-password form must show right away.
 */
let startChecked = false;
function openAtStart(rt: AxfRuntime): void {
  if (startChecked || typeof window === 'undefined') return;
  startChecked = true;
  const start = rt.manifest.startView ?? 'home';
  void Promise.all([landingPage.load(), frontDoorApi.get().catch(() => null)]).then(([l, door]) => {
    const host = window.location.hostname.toLowerCase();
    const here = !!l && (l.openOn.everywhere || l.openOn.hosts.includes(host));
    const owed = !!door?.mustChange;
    if (!here && !owed) {
      // James's app with no page to open: say why instead of leaving the Dev Console's home on screen.
      if (!l && inHubApp()) rt.toast(state.error || 'The landing page couldn\'t be read.', 'danger', LANDING_TITLE);
      return;
    }
    if (rt.getState().view === start || owed) openLanding(rt, true);
  });
}

export function registerLandingActions(rt: AxfRuntime): void {
  const open = () => openLanding(rt);
  const sectionOrLink = async (word: string, show: boolean) => {
    const l = await current();
    if (!l) return;
    const w = word.trim().toLowerCase();
    if ((SECTIONS as readonly string[]).includes(w)) { void saveNow(rt, { sections: { ...l.sections, [w]: show } }, `${SECTION_LABELS[w as SectionId]} ${show ? 'shows' : 'is hidden'}.`); return; }
    const link = l.links.find((x) => x.id === w || x.label.toLowerCase() === w);
    if (!link) { rt.toast(`No section or link "${word}". Sections: ${SECTIONS.join(', ')}.`, 'warning', LANDING_TITLE); return; }
    void saveNow(rt, { links: l.links.map((x) => (x === link ? { ...x, show } : x)) }, `${link.label} ${show ? 'shows' : 'is hidden'}.`);
  };
  rt.actions.register('mcplanding.open', open, { label: 'Open the landing page', effect: 'navigate' });
  rt.actions.register('mcplanding.edit', () => { open(); void current().then(() => landingPage.edit()); }, { label: 'Landing page: edit it on the page', effect: 'navigate' });
  rt.actions.register('mcplanding.discard', () => landingPage.discard(), { label: 'Landing page: stop editing without saving', effect: 'write' });
  rt.actions.register('mcplanding.save', () => void saveDraft(rt), { label: 'Landing page: save the edits', effect: 'write' });
  rt.actions.register('mcplanding.reset', () => void resetLanding(rt), { label: 'Landing page: put it back to its defaults', effect: 'destructive' });
  rt.actions.register('mcplanding.refresh', () => void landingPage.load(), { label: 'Landing page: read it again', effect: 'read' });
  rt.actions.register('mcplanding.set-title', ([...parts]) => void saveNow(rt, { title: parts.join(':') }, 'Title saved.'), { label: 'Landing page: set the title (the words)', params: true, effect: 'write' });
  rt.actions.register('mcplanding.set-text', ([...parts]) => void saveNow(rt, { text: parts.join(':') }, 'Text saved.'), { label: 'Landing page: set the text under the title (the words)', params: true, effect: 'write' });
  rt.actions.register('mcplanding.set-colour', ([word = '']) => {
    const w = word.trim().toLowerCase();
    const a = (ACCENTS as readonly string[]).includes(w) ? (w as Accent) : ACCENTS.find((x) => ACCENT_LABELS[x].toLowerCase().includes(w) && w);
    if (!a) { rt.toast(`The colour is one of ${ACCENTS.join(', ')}.`, 'warning', LANDING_TITLE); return; }
    void saveNow(rt, { accent: a }, 'Colour saved.');
  }, { label: 'Landing page: set the colour (accent, info, success, warning or danger)', params: true, effect: 'write' });
  rt.actions.register('mcplanding.set-background', ([word = '']) => {
    const w = word.trim().toLowerCase();
    if (!(BACKGROUNDS as readonly string[]).includes(w)) { rt.toast(`The background is one of ${BACKGROUNDS.join(', ')}.`, 'warning', LANDING_TITLE); return; }
    void saveNow(rt, { background: w as Background }, 'Background saved.');
  }, { label: 'Landing page: set the background (plain, surface or tint)', params: true, effect: 'write' });
  rt.actions.register('mcplanding.set-logo', ([...parts]) => void saveNow(rt, { logo: parts.join(':') }, 'Logo saved.'), { label: 'Landing page: use a picture from Files as the logo (its name; none clears it)', params: true, effect: 'write' });
  rt.actions.register('mcplanding.set-picture', ([...parts]) => void saveNow(rt, { picture: parts.join(':') }, 'Picture saved.'), { label: 'Landing page: use a picture from Files (its name; none clears it)', params: true, effect: 'write' });
  rt.actions.register('mcplanding.show', ([w = '']) => void sectionOrLink(w, true), { label: 'Landing page: show a section or a link (its name)', params: true, effect: 'write' });
  rt.actions.register('mcplanding.hide', ([w = '']) => void sectionOrLink(w, false), { label: 'Landing page: hide a section or a link (its name)', params: true, effect: 'write' });
  rt.actions.register('mcplanding.link-add', ([label = '', ...to]) => {
    const where = to.join(':').trim();
    if (!label.trim() || !where) { rt.toast('Give the link\'s label, then where it goes (a screen or an https address).', 'warning', LANDING_TITLE); return; }
    void current().then((l) => { if (l) void saveNow(rt, { links: [...l.links, { id: linkId(label, l.links.map((x) => x.id)), label: label.trim(), icon: 'external', to: toOf(where), show: true }] }, `${label.trim()} added.`); });
  }, { label: 'Landing page: add a link (its label, then a screen or an https address)', params: true, effect: 'write' });
  rt.actions.register('mcplanding.link-remove', ([w = '']) => {
    void current().then((l) => {
      const link = l?.links.find((x) => x.id === w || x.label.toLowerCase() === w.toLowerCase());
      if (!l || !link) { rt.toast(`No link "${w}".`, 'warning', LANDING_TITLE); return; }
      void saveNow(rt, { links: l.links.filter((x) => x !== link) }, `${link.label} removed.`);
    });
  }, { label: 'Landing page: remove a link (its name)', params: true, effect: 'destructive' });
  rt.actions.register('mcplanding.sign-in', () => {
    if (frontDoor.submit) frontDoor.submit();
    else { open(); rt.toast('Type your user name and password on the sign-in box first.', 'info', SIGN_IN_TITLE); }
  }, { label: 'Landing page: sign in with the user name and password typed in the sign-in box (James or admin)', effect: 'write' });
  rt.actions.register('mcplanding.sign-in-again', () => void signInAgain(true), { label: "Landing page: open the sign-in page again (after the sign-in ended)", effect: 'navigate' });
  rt.actions.register('mcplanding.settings', () => rt.dispatch('settings.open:hub-landing'), { label: 'Open the landing page settings', effect: 'navigate' });
  registerDesktopActions(rt);
  registerShellActions(rt, setHome);
  openAtStart(rt);
}

/* ---------- fields as console-control targets ---------- */

function fieldTarget(id: string, label: string, get: () => unknown, setV: (v: string) => string | void, options?: () => string[]): ControlTargetDef {
  return {
    address: `setting:mcplanding.${id}`, kind: 'setting', label, detail: `${LANDING_TITLE} · ${options ? 'Choice' : 'Field'}`, icon: options ? 'list' : 'edit',
    keywords: ['landing', 'landing page', 'home page', id], can: ['state', 'set', 'focus'],
    get, set: (v) => setV(String(v ?? '').trim()) || undefined,
    state: () => ({ type: options ? 'choice' : 'text', ...(options ? { options: options() } : {}) }),
  };
}

/* ---------- pieces of the page ---------- */

/** A picture from Files, read with the console token (an <img src> can't send it). */
function useLandingImage(which: 'logo' | 'picture', name: string, tick: number): string {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!name) { setUrl(''); return; }
    let live = true; let made = '';
    landingApi.picture(which).then((b) => { if (!live) return; made = URL.createObjectURL(b); setUrl(made); }, () => { if (live) setUrl(''); });
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [which, name, tick]);
  return url;
}

const accentColor = (a: Accent): string => `var(--fx-${a})`;
function backdrop(l: Landing): CSSProperties {
  const pad: CSSProperties = { padding: 'var(--fx-card-pad)', borderRadius: 'var(--fx-radius-lg)' };
  if (l.background === 'surface') return { ...pad, background: 'var(--fx-surface)', border: 'var(--fx-border-w) solid var(--fx-border)' };
  if (l.background === 'tint') return { ...pad, background: `color-mix(in srgb, ${accentColor(l.accent)} calc(var(--fx-opacity-tint) * 100%), transparent)` };
  return pad;
}

function LatestFiles() {
  const rt = useRuntime();
  const [files, setFiles] = useState<FileRow[] | null>(null);
  const [storage, setStorage] = useState<Storage | null>(null);
  const p = usePage();
  useEffect(() => { landingApi.files('newest').then((d) => { setFiles(d.files.slice(0, 5)); setStorage(d.storage); }, () => { setFiles([]); }); }, [p.tick]);
  const l = p.draft ?? p.saved;
  if (!l) return null;
  return (
    <>
      {l.sections.files && (
        <Container title="Latest files" icon="folder" actions={filesOn(rt) ? <Button size="sm" icon="folder" id="mcplanding-files-open" onClick={() => rt.navigate(FILES_VIEW)}>All files</Button> : undefined}>
          {!files && <LoadingSkeleton rows={2} label="Loading the latest files" />}
          {files && files.length === 0 && <p className="fx-small fx-muted">No files yet.</p>}
          {files && files.length > 0 && (
            <ul className="fx-stack fx-stack--xs">
              {files.map((f) => <li key={f.name} className="fx-row fx-row--between fx-row--wrap"><span className="fx-small">{f.name}</span><span className="fx-small fx-muted">{formatBytes(f.size)}</span></li>)}
            </ul>
          )}
        </Container>
      )}
      {l.sections.storage && storage && (
        <Container title="Storage" icon="cloud">
          <div className="fx-stack fx-stack--xs">
            <span className="fx-small">{formatBytes(storage.used)}{storage.quota ? ` of ${formatBytes(storage.quota)} used` : ' used (no quota)'}</span>
            {storage.quota > 0 && <Meter value={Math.min(100, (storage.used / storage.quota) * 100)} done={false} label={`Storage used: ${Math.round((storage.used / storage.quota) * 100)}%`} />}
          </div>
        </Container>
      )}
    </>
  );
}

function LandingView({ l }: { l: Landing }) {
  const rt = useRuntime();
  const p = usePage();
  const logo = useLandingImage('logo', p.saved?.logo ?? '', p.tick);
  const picture = useLandingImage('picture', p.saved?.picture ?? '', p.tick);
  const links = l.links.filter((x) => x.show && linkWorks(rt, x.to));
  // a draft's new logo or picture shows once it is saved (the server reads it from Files)
  const showLogo = !!l.logo && l.logo === p.saved?.logo && logo;
  const showPicture = l.sections.picture && !!l.picture && l.picture === p.saved?.picture && picture;
  return (
    <div className="fx-stack fx-stack--lg" data-axf-target="panel:mcplanding.view">
      {(l.sections.welcome || showLogo) && (
        <div className="fx-stack" style={backdrop(l)}>
          <div className="fx-row fx-row--wrap">
            {showLogo && <img src={logo} alt={`${l.title} logo`} style={{ height: 'calc(var(--fx-row-h) * 2)', width: 'auto', borderRadius: 'var(--fx-radius-md)' }} />}
            {l.sections.welcome && <h1 style={{ color: accentColor(l.accent), fontSize: 'var(--fx-type-headings-h1)' }}>{l.title}</h1>}
          </div>
          {l.sections.welcome && l.text && <p style={{ whiteSpace: 'pre-line', margin: 0 }}>{l.text}</p>}
        </div>
      )}
      {showPicture && <img src={picture} alt={l.title} style={{ width: '100%', height: 'auto', borderRadius: 'var(--fx-radius-lg)' }} />}
      {l.sections.links && links.length > 0 && (
        <div role="group" aria-label="Links" className="fx-stack">
          {links.map((x) => (
            <Button key={x.id} tone="primary" icon={x.icon} id={`mcplanding-link-${x.id}`} aria-label={x.label} onClick={() => openLink(rt, x.to)}>
              {x.label}{x.to.startsWith('https://') && <> <Icon name="external" /></>}
            </Button>
          ))}
        </div>
      )}
      <LatestFiles />
    </div>
  );
}

/* ---------- the editor, on the page ---------- */

function LinkEditor({ x, i, n, rt }: { x: LandingLink; i: number; n: number; rt: AxfRuntime }) {
  const change = (fn: (l: LandingLink) => void) => landingPage.change((d) => { const it = d.links[i]; if (it) fn(it); });
  const move = (by: number) => landingPage.change((d) => { const [it] = d.links.splice(i, 1); if (it) d.links.splice(i + by, 0, it); });
  const dead = !linkWorks(rt, x.to);
  return (
    <li className="fx-stack fx-stack--xs" data-axf-target={`row:mcplanding/${x.id}`}>
      <div className="fx-row fx-row--wrap">
        <TextField label="Label" value={x.label} onChange={(v) => change((l) => { l.label = v; })} />
        <TextField label="Goes to" value={x.to} onChange={(v) => change((l) => { l.to = v; })} hint="A screen (view:mcp-files) or an https:// address" error={dead && x.to.startsWith('view:') ? 'That screen isn\'t in this console, so the link is hidden.' : undefined} />
        <SelectField label="Icon" value={x.icon} options={LINK_ICONS.map((ic) => ({ value: ic, label: ic }))} onChange={(v) => change((l) => { l.icon = v; })} />
      </div>
      <div className="fx-row fx-row--tight fx-row--wrap">
        <Switch label={`Show ${x.label || 'this link'}`} checked={x.show} onChange={(v) => change((l) => { l.show = v; })} />
        <Button size="sm" icon="chevron-up" id={`mcplanding-link-up-${x.id}`} aria-label={`Move ${x.label} up`} disabled={i === 0} onClick={() => move(-1)}>Up</Button>
        <Button size="sm" icon="chevron-down" id={`mcplanding-link-down-${x.id}`} aria-label={`Move ${x.label} down`} disabled={i === n - 1} onClick={() => move(1)}>Down</Button>
        <Button size="sm" tone="danger" icon="trash" id={`mcplanding-link-remove-${x.id}`} aria-label={`Remove ${x.label}`} onClick={() => landingPage.change((d) => { d.links.splice(i, 1); })}>Remove</Button>
      </div>
    </li>
  );
}

function LandingEditor({ d }: { d: Landing }) {
  const rt = useRuntime();
  const p = usePage();
  const [images, setImages] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { landingApi.files('name').then((r) => setImages(r.files.filter((f) => f.type.startsWith('image/')).map((f) => f.name)), () => setImages([])); }, []);
  const changed = JSON.stringify(d) !== JSON.stringify(p.saved);
  const imgOptions = (cur: string) => [{ value: '', label: 'None' }, ...[...new Set([...images, ...(cur ? [cur] : [])])].map((n) => ({ value: n, label: n }))];
  const save = async () => { setBusy(true); await saveDraft(rt); setBusy(false); };
  useControlTargets([
    fieldTarget('landing-title', 'Title', () => d.title, (v) => { if (!v) return 'The title can\'t be empty'; landingPage.change((x) => { x.title = v; }); }),
    fieldTarget('landing-text', 'Text', () => d.text, (v) => landingPage.change((x) => { x.text = v; })),
    fieldTarget('landing-colour', 'Colour', () => d.accent, (v) => { if (!(ACCENTS as readonly string[]).includes(v)) return `The colour is one of ${ACCENTS.join(', ')}`; landingPage.change((x) => { x.accent = v as Accent; }); }, () => [...ACCENTS]),
    fieldTarget('landing-background', 'Background', () => d.background, (v) => { if (!(BACKGROUNDS as readonly string[]).includes(v)) return `The background is one of ${BACKGROUNDS.join(', ')}`; landingPage.change((x) => { x.background = v as Background; }); }, () => [...BACKGROUNDS]),
    fieldTarget('landing-logo', 'Logo', () => d.logo, (v) => landingPage.change((x) => { x.logo = v; }), () => ['', ...images]),
    fieldTarget('landing-picture', 'Picture', () => d.picture, (v) => landingPage.change((x) => { x.picture = v; }), () => ['', ...images]),
  ], `landing-edit|${images.length}`);
  return (
    <Container title="Edit the landing page" icon="edit" actions={(
      <div className="fx-row fx-row--tight fx-row--wrap">
        <Button size="sm" tone="primary" icon="check" id="mcplanding-save" busy={busy} disabled={!changed || !d.title.trim()} onClick={() => void save()}>Save</Button>
        <Button size="sm" icon="x" id="mcplanding-discard" confirm={changed ? 'Stop editing? The changes not saved are dropped.' : undefined} onClick={() => landingPage.discard()}>Done</Button>
      </div>
    )}>
      <div className="fx-stack fx-stack--lg" data-axf-target="panel:mcplanding.editor">
        <div className="fx-stack">
          <TextField label="Title" value={d.title} onChange={(v) => landingPage.change((x) => { x.title = v; })} required error={d.title.trim() ? undefined : 'The title can\'t be empty.'} />
          <TextField label="Text" rows={4} value={d.text} onChange={(v) => landingPage.change((x) => { x.text = v; })} hint="The words under the title. New lines stay." />
        </div>
        <div className="fx-row fx-row--wrap">
          <SelectField label="Colour" value={d.accent} options={ACCENTS.map((a) => ({ value: a, label: ACCENT_LABELS[a] }))} onChange={(v) => landingPage.change((x) => { x.accent = v as Accent; })} />
          <SelectField label="Background" value={d.background} options={BACKGROUNDS.map((b) => ({ value: b, label: BACKGROUND_LABELS[b] }))} onChange={(v) => landingPage.change((x) => { x.background = v as Background; })} />
        </div>
        <p className="fx-small fx-muted">Colours come from the theme, so the page reads well in light and dark.</p>
        <div className="fx-row fx-row--wrap">
          <SelectField label="Logo" value={d.logo} options={imgOptions(d.logo)} onChange={(v) => landingPage.change((x) => { x.logo = v; })} />
          <SelectField label="Picture" value={d.picture} options={imgOptions(d.picture)} onChange={(v) => landingPage.change((x) => { x.picture = v; })} />
        </div>
        <div className="fx-row fx-row--wrap">
          <p className="fx-small fx-muted">{images.length ? 'Pictures come from your Files.' : 'Upload a picture on the Files page to use it here.'}</p>
          {filesOn(rt) && <Button size="sm" icon="upload" id="mcplanding-upload-picture" onClick={() => rt.dispatch('mcpfiles.upload')}>Upload a picture</Button>}
        </div>
        <fieldset className="fx-stack fx-stack--xs" aria-label="Sections that show">
          <legend className="fx-small fx-muted">Sections that show</legend>
          {SECTIONS.map((s) => <Switch key={s} label={SECTION_LABELS[s]} checked={d.sections[s]} onChange={(v) => landingPage.change((x) => { x.sections[s] = v; })} />)}
        </fieldset>
        <div className="fx-stack">
          <strong className="fx-small">Links</strong>
          <ul className="fx-stack">{d.links.map((x, i) => <LinkEditor key={x.id} x={x} i={i} n={d.links.length} rt={rt} />)}</ul>
          <div className="fx-row fx-row--wrap">
            <Button size="sm" icon="plus" id="mcplanding-link-add" disabled={d.links.length >= MAX_LINKS} onClick={() => landingPage.change((x) => { x.links.push({ id: linkId('link', x.links.map((y) => y.id)), label: 'New link', icon: 'external', to: 'https://', show: true }); })}>Add a link</Button>
          </div>
        </div>
        <div className="fx-row fx-row--wrap">
          <Button size="sm" tone="danger" icon="undo" id="mcplanding-reset" confirm="Put the landing page back to its defaults? Your title, text, colours, pictures and links are replaced." onClick={() => void resetLanding(rt)}>Reset to default</Button>
        </div>
      </div>
    </Container>
  );
}

/* ---------- two-step sign-in (server/login_guard.py): the code prompt, and the set-up James turns on himself ---------- */

export interface TwoStep { user: string; on: boolean; pending: boolean; verified: boolean; recoveryLeft: number; admin: boolean; users?: { username: string; on: boolean }[] }
export const twoStepApi = {
  get: () => api.call<TwoStep>('landing/two-step'),
  start: () => api.post<{ secret: string; uri: string }>('landing/two-step/start', {}),
  turnOn: (code: string) => api.post<{ on: boolean; recovery: string[] }>('landing/two-step/turn-on', { code }),
  verify: (code: string) => api.post<{ verified: boolean; usedRecovery?: boolean; recoveryLeft?: number }>('landing/two-step/verify', { code }),
  turnOff: (code: string, username = '') => api.post<{ on: boolean }>('landing/two-step/turn-off', { code, username }),
};

/** The second step: asked once per hub sign-in when James has two-step on. Wrong codes slow down, then pause. */
function TwoStepPrompt({ done }: { done: () => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async () => {
    setBusy(true); setErr('');
    try { await twoStepApi.verify(code.trim()); done(); } catch (e) { setErr(say(e, 'That code was not accepted.')); }
    setBusy(false);
  };
  return (
    <Container title="Two-step sign-in" icon="shield">
      <div className="fx-stack" data-axf-target="panel:mcplanding.twostep-prompt">
        <Note>Type the 6-digit code from your authenticator app, or one of your recovery codes.</Note>
        <TextField label="Code" value={code} onChange={setCode} autoFocus autoComplete="one-time-code" mono error={err || undefined} />
        <div className="fx-row fx-row--wrap">
          <Button tone="primary" icon="check" id="mcplanding-twostep-verify" busy={busy} disabled={!code.trim()} onClick={() => void go()}>Continue</Button>
        </div>
      </div>
    </Container>
  );
}

/** Turn two-step sign-in on or off for the signed-in hub account (James), and, for Brett's admin login, off for him. */
export function TwoStepSetup() {
  const rt = useRuntime();
  const [s, setS] = useState<TwoStep | null>(null);
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const load = useCallback(() => { void twoStepApi.get().then(setS).catch((e) => setErr(say(e, 'Two-step sign-in is not reachable.'))); }, []);
  useEffect(load, [load]);
  const run = async (fn: () => Promise<void>) => { setBusy(true); setErr(''); try { await fn(); } catch (e) { setErr(say(e, 'That did not work.')); } setBusy(false); load(); };
  if (!s) return err ? <Note tone="danger">{err}</Note> : <LoadingSkeleton rows={2} label="Loading two-step sign-in" />;
  return (
    <Container title="Two-step sign-in" icon="shield">
      <div className="fx-stack" data-axf-target="panel:mcplanding.twostep">
        {!s.user && !s.admin && <Note>Sign in on the hub to set up two-step sign-in for your account.</Note>}
        {s.user && (s.on
          ? <Note tone="success">On for {s.user}: each new sign-in asks for a code from your app. {s.recoveryLeft} recovery codes left.</Note>
          : <Note>Off for {s.user}. Turn it on to be asked for a code from an authenticator app after your password.</Note>)}
        {recovery && (
          <Note tone="warning">Keep these recovery codes somewhere safe; each one works once if you lose your phone: <span className="fx-mono">{recovery.join('  ')}</span></Note>
        )}
        {s.user && !s.on && !setup && (
          <div className="fx-row fx-row--wrap">
            <Button tone="primary" icon="shield" id="mcplanding-twostep-start" busy={busy} onClick={() => void run(async () => { setSetup(await twoStepApi.start()); })}>Turn on two-step sign-in</Button>
          </div>
        )}
        {s.user && !s.on && setup && (
          <>
            <Note>Add this key to your authenticator app (or open the link on your phone), then type the code it shows.</Note>
            <TextField label="Key" value={setup.secret} onChange={() => undefined} mono hint={<a href={setup.uri}>Open in the authenticator app</a>} />
            <TextField label="Code from the app" value={code} onChange={setCode} autoComplete="one-time-code" mono />
            <div className="fx-row fx-row--wrap">
              <Button tone="primary" icon="check" id="mcplanding-twostep-on" busy={busy} disabled={!code.trim()} onClick={() => void run(async () => { const r = await twoStepApi.turnOn(code.trim()); setRecovery(r.recovery); setSetup(null); setCode(''); rt.toast('Two-step sign-in is on.', 'success', 'Two-step sign-in'); })}>Turn on</Button>
              <Button icon="x" id="mcplanding-twostep-cancel" onClick={() => { setSetup(null); setCode(''); }}>Cancel</Button>
            </div>
          </>
        )}
        {s.user && s.on && (
          <>
            <TextField label="Code to turn it off" value={code} onChange={setCode} autoComplete="one-time-code" mono hint="A code from your app, or a recovery code." />
            <div className="fx-row fx-row--wrap">
              <Button tone="danger" icon="x" id="mcplanding-twostep-off" busy={busy} disabled={!code.trim()} confirm="Turn two-step sign-in off? Your password alone will sign you in." onClick={() => void run(async () => { await twoStepApi.turnOff(code.trim()); setCode(''); setRecovery(null); })}>Turn off</Button>
            </div>
          </>
        )}
        {s.admin && (s.users ?? []).filter((u) => u.on).map((u) => (
          <div key={u.username} className="fx-row fx-row--between fx-row--wrap">
            <span>{u.username}: two-step on</span>
            <Button size="sm" tone="danger" icon="x" id={`mcplanding-twostep-admin-off-${u.username}`} busy={busy} confirm={`Turn two-step sign-in off for ${u.username}? Use this when they lost their phone and their recovery codes.`} onClick={() => void run(async () => { await twoStepApi.turnOff('', u.username); })}>Turn off for {u.username}</Button>
          </div>
        ))}
        {err && <Note tone="danger">{err}</Note>}
      </div>
    </Container>
  );
}

/* ---------- the front door: one sign-in box for James's hub login and Brett's admin login ---------- */

export interface FrontDoorStatus { signedIn: boolean; as: 'admin' | 'hub' | ''; user: string; firstLogin: boolean; passwordMin: number; mustChange?: boolean; ticket?: string }
interface FrontDoorAnswer { as: 'admin' | 'hub'; signedIn: boolean; mustChange?: boolean; ticket?: string; next?: string }
export const frontDoorApi = {
  get: () => api.call<FrontDoorStatus>('landing/front-door'),
  login: (username: string, password: string) => api.post<FrontDoorAnswer>('landing/front-door/login', { username, password }),
};
/** What the sign-in command runs: the box on screen sets it, so voice, REST and MCP press the same Sign in. */
const frontDoor: { submit: (() => void) | null } = { submit: null };

/** True on one of the landing page's own addresses (james.amberxai.com by default), where the front door shows. */
async function onLandingHost(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const l = await landingPage.load();
  return !!l && l.openOn.hosts.includes(window.location.hostname.toLowerCase());
}

function FrontDoor({ min, first = '', done }: { min: number; first?: string; done: () => void }) {
  const rt = useRuntime();
  const [user, setUser] = useState('');
  const [pw, setPw] = useState('');
  const [ticket, setTicket] = useState(first); // set already when admin / admin was typed on the hub's sign-in page
  const [pw1, setPw1] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const signIn = async () => {
    if (busy || !user.trim() || !pw) return;
    setBusy(true); setErr('');
    try {
      const r = await frontDoorApi.login(user.trim(), pw);
      setPw('');
      if (r.as === 'admin' && r.mustChange && r.ticket) { setTicket(r.ticket); setBusy(false); return; }
      if (r.as === 'hub') { window.location.assign(r.next || window.location.href); return; } // the wall reads the new hub session
      rt.toast('Signed in as admin.', 'success', SIGN_IN_TITLE);
      done();
    } catch (e) { setErr(say(e, 'That user name and password don\'t match.')); }
    setBusy(false);
  };
  const setAdminPassword = async () => {
    setBusy(true); setErr('');
    try { await adminApi.password({ ticket, password: pw1, confirm: pw2 }); rt.toast('Admin password set. You are signed in as admin.', 'success', SIGN_IN_TITLE); done(); return; } catch (e) {
      setErr(say(e, 'The admin password wasn\'t set.'));
      // The first-sign-in ticket lasts ten minutes. When it has run out, this form can't work any more: back to the
      // sign-in box, with the reason still on screen. (And when the password was set after all, on to the admin panel.)
      const now = await frontDoorApi.get().catch(() => null);
      if (now?.as === 'admin') { done(); return; }
      if (now && !now.mustChange) { setPw1(''); setPw2(''); setTicket(''); }
    }
    setBusy(false);
  };
  useEffect(() => { frontDoor.submit = () => void signIn(); return () => { frontDoor.submit = null; }; });
  useControlTargets([
    fieldTarget('front-door-user', 'Sign in: user name', () => user, (v) => { if (!v) return 'Give a user name'; setUser(v); }),
  ], 'front-door');
  return (
    <div className="fx-stack fx-stack--lg" data-axf-target="panel:mcplanding.front-door">
      <Container title={SIGN_IN_TITLE} icon="user">
        {!ticket && (
          <form className="fx-stack" aria-label={SIGN_IN_TITLE} onSubmit={(e) => { e.preventDefault(); void signIn(); }}>
            <TextField label="User name" value={user} onChange={setUser} autoFocus autoComplete="username" />
            <TextField label="Password" type="password" value={pw} onChange={setPw} autoComplete="current-password" error={err || undefined} />
            <div className="fx-row fx-row--wrap">
              <Button type="submit" tone="primary" icon="user" id="mcplanding-front-door-sign-in" busy={busy} disabled={!user.trim() || !pw}>Sign in</Button>
            </div>
          </form>
        )}
        {ticket && (
          <form className="fx-stack" aria-label="Set the admin password" onSubmit={(e) => { e.preventDefault(); void setAdminPassword(); }}>
            <Note tone="warning">First admin sign-in: set your own admin password now. admin / admin stops working once it is set.</Note>
            <TextField label="New admin password" type="password" value={pw1} onChange={setPw1} autoFocus autoComplete="new-password" hint={`At least ${min} characters, not admin.`} />
            <TextField label="New admin password again" type="password" value={pw2} onChange={setPw2} autoComplete="new-password" error={err || undefined} />
            <div className="fx-row fx-row--wrap">
              <Button type="submit" tone="primary" icon="check" id="mcplanding-front-door-admin-password" busy={busy} disabled={!pw1 || !pw2}>Set admin password</Button>
            </div>
          </form>
        )}
      </Container>
    </div>
  );
}

/* ---------- the page ---------- */

export function LandingPage() {
  const [step, setStep] = useState<'checking' | 'door' | 'admin' | 'ask' | 'ok' | 'ended' | 'failed'>('checking');
  const [min, setMin] = useState(0);
  const [first, setFirst] = useState('');
  const [failed, setFailed] = useState('');
  const check = useCallback(() => {
    const twoStep = () => twoStepApi.get().then((s) => setStep(s.verified ? 'ok' : 'ask')).catch(() => setStep('ok'));
    void frontDoorApi.get().then(async (d) => {
      setMin(d.passwordMin);
      adminOnly.set(d.as === 'admin');
      setFirst(d.mustChange && d.ticket ? d.ticket : '');
      if (d.as === 'admin') setStep('admin'); // walled: the admin login lands on the admin panel, never James's page
      else if (!d.signedIn && (d.mustChange || await onLandingHost())) setStep('door');
      else await twoStep();
    }, (e: unknown) => {
      // Signed out of a hub's app (the sign-in ended, or the admin login signed out): never the page kept in memory,
      // whose buttons the wall would refuse one by one. The wall's sign-in page opens instead.
      if (signInEnded(e)) { adminOnly.set(false); setStep('ended'); signInAgain(); return; }
      // In a hub's app the sign-in check is what decides the page: when it fails, say why (never a blank or the
      // wrong page), with the way back to the sign-in page. Elsewhere (Brett's console) the page shows as before.
      if (inHubApp()) { adminOnly.set(false); setFailed(`Your sign-in couldn't be checked: ${say(e, 'the hub didn\'t answer')}`); setStep('failed'); return; }
      return twoStep();
    });
  }, []);
  useEffect(check, [check]);
  if (step === 'checking') return <LoadingSkeleton rows={4} label="Loading the landing page" />;
  if (step === 'door') return <FrontDoor key={first} min={min} first={first} done={check} />;
  if (step === 'admin') return <AdminHome done={check} />;
  if (step === 'ask') return <TwoStepPrompt done={() => setStep('ok')} />;
  if (step === 'ended') return <SignedOut />;
  if (step === 'failed') return <SignedOut message={failed} />;
  return <LandingPageBody />;
}

/** Shown when the sign-in is gone (or couldn't be checked) and the sign-in page didn't open by itself. */
function SignedOut({ message = SIGNED_OUT }: { message?: string }) {
  const rt = useRuntime();
  return (
    <div className="fx-stack" data-axf-target="panel:mcplanding.signed-out">
      <Note tone="warning" icon="user">{message}</Note>
      <div className="fx-row fx-row--wrap">
        <Button tone="primary" icon="user" id="mcplanding-sign-in-again" onClick={() => rt.dispatch('mcplanding.sign-in-again')}>Sign in again</Button>
      </div>
    </div>
  );
}

function LandingPageBody() {
  const p = usePage();
  useEffect(() => { void landingPage.load(); }, []);
  const l = p.editing && p.draft ? p.draft : p.saved;
  if (p.error && !p.saved) return <Note tone="danger">{p.error}</Note>;
  if (!l) return <LoadingSkeleton rows={4} label="Loading the landing page" />;
  if (p.saved?.home === 'desktop' && !p.editing) return <DesktopPage />;
  if (p.saved?.home === 'shell' && !p.editing) return <ShellPage />;
  return (
    <div className="fx-stack fx-stack--lg" {...{ [LAUNCHER_ATTR]: 'landing' }} data-axf-target="panel:mcplanding.page">
      {!p.editing && (
        <div className="fx-row fx-row--between fx-row--wrap">
          <HomeSwitch where="landing" />
          <Button size="sm" icon="edit" id="mcplanding-edit" onClick={() => landingPage.edit()}>Edit page</Button>
        </div>
      )}
      {p.editing && p.draft && <LandingEditor d={p.draft} />}
      {p.editing && <TwoStepSetup />}
      <LandingView l={l} />
    </div>
  );
}

/* ---------- settings: where the console opens on the landing page ---------- */

export function LandingSettingsPanel({ where = 'settings' }: { where?: string } = {}) {
  const rt = useRuntime();
  const p = usePage();
  const [hosts, setHosts] = useState('');
  const [everywhere, setEverywhere] = useState(false);
  const [busy, setBusy] = useState(false);
  const sync = useCallback((l: Landing) => { setHosts(l.openOn.hosts.join(', ')); setEverywhere(l.openOn.everywhere); }, []);
  useEffect(() => { void landingPage.load().then((l) => { if (l) sync(l); }); }, [sync]);
  const list = hosts.split(/[,\s]+/).map((h) => h.trim().toLowerCase()).filter(Boolean);
  const save = async () => { setBusy(true); const ok = await saveNow(rt, { openOn: { hosts: list, everywhere } }, 'Landing page settings saved.'); if (ok && state.saved) sync(state.saved); setBusy(false); };
  useControlTargets([
    fieldTarget(where === 'settings' ? 'landing-hosts' : `landing-hosts-${where}`, 'Open on these addresses', () => hosts, (v) => setHosts(v)),
  ], `landing-hosts|${where}`);
  if (p.error && !p.saved) return <Note tone="danger">{p.error}</Note>;
  if (!p.saved) return <LoadingSkeleton rows={2} label="Loading the landing page settings" />;
  return (
    <div className="fx-stack">
      <HomeSwitch where={where} />
      <TextField label="Open on these addresses" value={hosts} onChange={setHosts} hint="Host names, separated by commas. The console opens on the landing page when it is reached at one of them." />
      <Switch label="Open on the landing page everywhere" checked={everywhere} onChange={setEverywhere} hint="Whatever address the console is reached at." />
      <div className="fx-row fx-row--wrap">
        <Button tone="primary" icon="check" id={where === 'settings' ? 'mcplanding-settings-save' : `mcplanding-settings-save-${where}`} busy={busy} onClick={() => void save()}>Save landing page settings</Button>
        <Button icon="edit" id={where === 'settings' ? 'mcplanding-settings-edit' : `mcplanding-settings-edit-${where}`} onClick={() => rt.dispatch('mcplanding.edit')}>Edit the landing page</Button>
      </div>
    </div>
  );
}
