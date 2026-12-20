/**
 * Phone Connect → Overlay menu (overlay-menu@1, framework/spec/OVERLAY-MENU.md): the console's side of the drop-down
 * menu on the phone overlay. Four items today (mic mute, call record, background video, background audio), each with
 * its live state, when it entered it, its last file and one button; a later item the phone reports shows as one more row.
 *
 * Everything comes from the server: GET overlay-menu (state + whether the phone is online), GET capabilities (what the
 * call-record button can and cannot record), POST overlay-menu/command { command } for every button, the same command
 * names as MCP, the CLI and voice. A recorder start sent from here is `confirm`: the phone asks first.
 *
 * Notifications sit at the very top, above the items (Brett, Dec 19 2026): one row with a badge of how many he has
 * not seen; a tap expands the list in place, newest first, times in Eastern. Each notification is one line that
 * expands to its full text, and carries its own buttons right there: Approve / Deny on an approval, the countdown
 * with Deny on a veto, a question's or an alert's own buttons. A tap on one is answered exactly as in its pop-up
 * (Popup.tsx): approvals and vetoes through the hub's deciding seams, the rest by the tap itself (personOnly on the
 * server). Opening the list marks them seen; Dismiss takes one off, Clear all the rest (GET overlay-menu/notifications,
 * POST …/seen, …/{id}/dismiss, …/clear; the buttons POST popups/{id}/answer).
 *
 * The overlay itself is drawn at the top, from its own settings (overlay-look@1, OverlayMenuSettings.tsx `overlayLook`):
 * its shape, size, icon, colours, where it sits and how its drop-down opens. A tap on it drops its menu down, as on the
 * phone; holding it (Brett, Dec 19 2026: "I want to hold down the overlay, I want it to open a settings"), a right-click
 * or the Overlay settings button opens the Overlay settings dialog, and every change there redraws it at once.
 * Addresses: `row:overlay/preview`, `button:overlay.preview` (the overlay: tap), `button:overlay.settings.open`.
 *
 * Three looks, one setting (`phone-connect.overlayMenu.look`, assets/container/overlay-menu-*.json): rows, cards, remote.
 * Addresses (console-control@1): `view:phone-connect-overlay-menu`, rows `row:overlay/<item id>`, buttons
 * `button:overlay.<mic|call-record|bg-video|bg-audio>.toggle`, `button:overlay.menu.open`, `button:overlay.refresh`;
 * notifications: `row:overlay/notifications`, `button:overlay.notifications.toggle`, `button:overlay.notifications.clear`,
 * each one `row:overlay/notification/<id>` with `button:overlay.notification.<id>.expand`, `.dismiss` and `.<its button id>`.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { Button, Chip, Container, Icon, IconButton, Note, PageToolbar, usePublishPageState, useRuntime, useToolbarHandlers } from '@console/axf/react';
import { formatCountdown, vetoHost } from '@console/axf/libs/hub/veto';
import { approvalsHost } from '@console/axf/libs/approvals/react';
import { phone } from './client';
import { colorCss, lookValue, overlayLook, OVERLAY_SETTINGS_DIALOG, useOverlayLook } from './OverlayMenuSettings';
import { decide, openTarget, type Popup, type PopupApproval, type PopupButton, type PopupRelay } from './Popup';
import './overlay-menu.css';

export const OVERLAY_VIEW = 'phone-connect-overlay-menu';
export const LOOK_KEY = 'phone-connect.overlayMenu.look';
export const LOOKS = ['rows', 'cards', 'remote'] as const;
export type Look = (typeof LOOKS)[number];

const P = 'axp-phone-connect-overlay';
const POLL_MS = 5000;

type ItemState = 'off' | 'starting' | 'on' | 'error' | 'unavailable';
interface Item { id: string; state: ItemState; since: string; file: string; reason: string; label?: string; reasonLabel?: string; shown?: boolean }
interface PhoneRef { name?: string; online?: boolean; presence?: string }
interface MenuAnswer {
  online?: boolean; presence?: string; supported?: boolean; device?: PhoneRef | null; phone?: PhoneRef | null;
  state?: { at?: string; open?: boolean; items?: Item[] } | null; items?: Item[];
}
interface ModeText { label?: string; records?: string; cannot?: string }
interface CapsAnswer {
  callRecord?: { mode?: string; note?: string; records?: string; cannot?: string; modes?: Record<string, ModeText>; never?: string[] } | null;
}

/** One notification of the menu's Notifications row (server/overlay_menu.py note_view): a pop-up, as a list row. */
export interface Notice {
  id: string; kind: Popup['kind']; title: string; line: string; text: string; details: string; at: string; time: string;
  state: Popup['state']; open: boolean; waiting: boolean; seen: boolean; buttons: PopupButton[]; decides: 'hub' | 'tap';
  expiresAt: string; outcome: string; source: string; priority: string; approval?: PopupApproval;
}
interface NotesAnswer { count?: number; unseen?: number; waiting?: number; items?: Notice[] }

/** The notification as the pop-up the deciding seams read (Popup.tsx `decide`). */
export function noticePopup(n: Notice): Popup {
  return { id: n.id, kind: n.kind, title: n.title, message: n.text, details: n.details, buttons: n.buttons, default: '', timeoutSeconds: 0,
    expiresAt: n.expiresAt, state: n.state, answer: null, source: n.source, at: n.at, approval: n.approval };
}
/** Seconds left on an open veto's countdown. */
export const secondsLeft = (n: Notice, now: number) => Math.max(0, Math.round((Date.parse(n.expiresAt) - now) / 1000));

/** What the console needs to draw a known item; the names and command words are the contract's (OVERLAY-MENU.md). */
interface Known { label: string; onLabel: string; icon: string; command: string; kind: 'switch' | 'recorder'; start: string; stop: string; what: string }
const KNOWN: Record<string, Known> = {
  'mic-mute': { label: 'Mute mic', onLabel: 'Mic muted', icon: 'mic', command: 'mic', kind: 'switch', start: 'Mute mic', stop: 'Unmute mic', what: 'Mutes your microphone only. What the phone plays is untouched.' },
  'call-record': { label: 'Record call', onLabel: 'Recording call', icon: 'smartphone', command: 'call-record', kind: 'recorder', start: 'Record call', stop: 'Stop call recording', what: 'Records a phone call, within the limits below.' },
  'bg-video': { label: 'Background video', onLabel: 'Recording video', icon: 'eye', command: 'bg-video', kind: 'recorder', start: 'Start video', stop: 'Stop video', what: 'Video with sound; keeps going with the screen off.' },
  'bg-audio': { label: 'Background audio', onLabel: 'Recording audio', icon: 'play', command: 'bg-audio', kind: 'recorder', start: 'Start audio', stop: 'Stop audio', what: 'What the phone plays and your mic together; keeps going with the screen off.' },
};
const ORDER = Object.keys(KNOWN);
const REASON: Record<string, string> = {
  'no-permission': 'Android permission not granted',
  'needs-phone-tap': 'Android only lets this start from a tap on the phone',
  'consent-required': 'Android\'s capture prompt needs a yes on the phone',
  'no-call': 'No phone call is in progress',
  'samsung-recorder-missing': 'This firmware has no Samsung in-call recorder',
  busy: 'Another recording holds the microphone',
  'camera-busy': 'Another app holds the camera',
  'storage-full': 'The phone is out of storage',
  'service-killed': 'Android stopped the recording service',
  'not-supported': 'This phone build cannot do this',
  failed: 'It failed',
  'speaker-off': 'Speakerphone is off: only your own voice is being recorded',
  'mic-muted': 'The mic is muted: the mic track is silent',
  'media-only': 'Mic track is off: only what the phone plays is being recorded',
};
/** Shown only when the server sends no note of its own: the contract's words for the default mode. */
const CALL_NOTE = {
  records: 'Your voice, and the other person only while the call is on speakerphone (the mic hears the speaker).',
  cannot: 'With speakerphone off, on the earpiece, a headset or Bluetooth, the other person is not recorded. The call stream itself is never recorded.',
};

const known = (it: Item): Known => KNOWN[it.id] ?? { label: it.label || it.id, onLabel: 'On', icon: 'box', command: it.id, kind: 'recorder', start: 'Start', stop: 'Stop', what: '' };
const running = (it: Item) => it.state === 'on' || it.state === 'starting';
const fileName = (f: string) => f.split('/').pop() ?? f;
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function ago(iso: string, now: number): string {
  const min = Math.max(0, Math.floor((now - Date.parse(iso)) / 60000));
  return min < 1 ? 'just now' : min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}
/** The command a button sends: explicit, never a blind toggle, so a stale screen cannot flip the wrong way. */
export function commandFor(it: Item): string {
  const k = known(it);
  if (k.kind === 'switch') return `overlay.${k.command}.${it.state === 'on' ? 'unmute' : 'mute'}`;
  return `overlay.${k.command}.${running(it) ? 'stop' : 'start'}`;
}
/** Every known item, in menu order, then whatever else the phone reports; a missing one shows as unavailable. */
function rowsOf(items: Item[] | undefined): Item[] {
  const got = new Map((items ?? []).map((i) => [i.id, i] as const));
  return [...ORDER.map((id) => got.get(id) ?? { id, state: 'unavailable' as const, since: '', file: '', reason: 'not-supported' }), ...(items ?? []).filter((i) => !KNOWN[i.id])];
}

function useLook(): Look {
  const rt = useRuntime();
  const v = useSyncExternalStore((fn) => rt.settings.subscribe(fn), () => rt.settings.get(LOOK_KEY), () => undefined);
  return (LOOKS as readonly string[]).includes(String(v)) ? (v as Look) : 'rows';
}

function StateChip({ it }: { it: Item }) {
  const k = known(it);
  if (it.state === 'on') return <Chip tone={k.kind === 'switch' ? 'warning' : 'accent'}>{k.onLabel}</Chip>;
  if (it.state === 'starting') return <Chip tone="accent">Starting…</Chip>;
  if (it.state === 'error') return <Chip tone="danger">Error</Chip>;
  if (it.state === 'unavailable') return <Chip>Unavailable</Chip>;
  return <Chip>Off</Chip>;
}

/** Since when, the file, and the reason or caution word in plain words. */
function Meta({ it, now }: { it: Item; now: number }) {
  const reason = it.reason ? it.reasonLabel || REASON[it.reason] || it.reason : '';
  const since = it.since ? `${it.state === 'off' ? 'Off' : it.state === 'on' ? 'On' : it.state === 'starting' ? 'Starting' : it.state === 'error' ? 'Failed' : 'Unavailable'} since ${clock(it.since)} (${ago(it.since, now)})` : '';
  return (
    <div className={`${P}__meta`}>
      {since && <span>{since}</span>}
      {it.file && <span title={it.file}>{it.state === 'on' ? 'Recording to' : 'Last file'}: <span className="fx-mono">{fileName(it.file)}</span></span>}
      {reason && <span className={`${P}__reason`}>{reason}</span>}
      {!since && !it.file && !reason && <span>{known(it).what}</span>}
    </div>
  );
}

function ItemButton({ it, online, busy, send }: { it: Item; online: boolean; busy: string; send: (it: Item) => void }) {
  const k = known(it);
  const on = running(it);
  // a stop always goes through while the phone is online; a start needs the item to be usable
  const disabled = !online || (!on && it.state === 'unavailable');
  return (
    <Button id={`overlay.${k.command}.toggle`} size="sm" tone={on ? (k.kind === 'switch' ? 'primary' : 'danger') : 'neutral'} icon={on && k.kind === 'recorder' ? 'pause' : k.icon}
      disabled={disabled} busy={busy === it.id} aria-pressed={it.state === 'on'} onClick={() => send(it)}>
      {on ? k.stop : k.start}
    </Button>
  );
}

function Row({ it, now, children }: { it: Item; now: number; children?: ReactNode }) {
  const k = known(it);
  return (
    <div className={`${P}__row${it.state === 'unavailable' ? ' is-unavailable' : ''}`} data-axf-target={`row:overlay/${it.id}`} data-state={it.state}>
      <div className={`${P}__head`}>
        <Icon name={k.icon} />
        <b className={`${P}__name`}>{k.label}</b>
        <StateChip it={it} />
      </div>
      <Meta it={it} now={now} />
      {children && <div className={`${P}__act`}>{children}</div>}
    </div>
  );
}

/** What kind of notification it is, as a chip; an open veto carries its countdown. */
function NoticeChip({ n, now }: { n: Notice; now: number }) {
  if (n.kind === 'veto') return <Chip tone={n.open ? 'danger' : undefined}>{n.open ? `Veto · runs in ${formatCountdown(secondsLeft(n, now))}` : 'Veto'}</Chip>;
  if (n.kind === 'approval') return <Chip tone={n.open ? 'warning' : undefined}>Approval</Chip>;
  if (n.kind === 'custom') return <Chip tone={n.open ? 'accent' : undefined}>Question</Chip>;
  return n.priority === 'urgent' || n.priority === 'high' ? <Chip tone="warning">{n.priority}</Chip> : null;
}

interface NoticeRowProps {
  n: Notice; now: number; fresh: boolean; expanded: boolean; busy: string; problem: string;
  toggle: (id: string) => void; press: (n: Notice, b: PopupButton) => void; dismiss: (n: Notice) => void;
}

/** One notification: a line that expands to its full text; its own buttons right there while it is open. */
function NoticeRow({ n, now, fresh, expanded, busy, problem, toggle, press, dismiss }: NoticeRowProps) {
  const more = !!(n.text || n.details || n.outcome);
  return (
    <div className={`${P}__notice${fresh ? ' is-new' : ''}`} data-axf-target={`row:overlay/notification/${n.id}`} data-kind={n.kind} data-state={n.state}>
      <div className={`${P}__noticehead`}>
        <Button id={`overlay.notification.${n.id}.expand`} className={`${P}__noticeline${expanded ? ' is-open' : ''}`} tone="quiet" icon={expanded ? 'chevron-down' : 'chevron-right'}
          aria-expanded={expanded} disabled={!more} title={expanded ? 'Show less' : 'Show all of it'} onClick={() => toggle(n.id)}>
          {n.line}
        </Button>
        {fresh && <Chip tone="accent">new</Chip>}
        <NoticeChip n={n} now={now} />
        <span className={`${P}__noticetime`}>{n.time}</span>
        {!n.waiting && <IconButton id={`overlay.notification.${n.id}.dismiss`} icon="x" label="Dismiss" disabled={!!busy} onClick={() => dismiss(n)} />}
      </div>
      {expanded && (
        <div className={`${P}__noticebody`}>
          {n.text && <p>{n.text}</p>}
          {n.details && <p className="fx-muted">{n.details}</p>}
          {!n.open && n.outcome && <p className="fx-muted">{n.outcome}</p>}
          {n.source && n.kind === 'custom' && <p className="fx-muted">From {n.source}</p>}
        </div>
      )}
      {problem && <Note tone="warning">{problem}</Note>}
      {n.open && n.buttons.length > 0 && (
        <div className={`${P}__noticeact`} role="group" aria-label={`${n.title}: actions`}>
          {n.buttons.map((b) => (
            <Button key={b.id} id={`overlay.notification.${n.id}.${b.id}`} size="sm" tone={b.style} busy={busy === `${n.id}:${b.id}`} disabled={!!busy} onClick={() => press(n, b)}>{b.label}</Button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Press and hold: `onHold` runs once the press has lasted `ms`; a right-click (and a touch long-press that the browser
 * turns into one) counts as a hold too. `held()` is true for the click that follows a hold, so that click is not a tap.
 */
export function useHold(ms: number, onHold: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const was = useRef(false);
  const stop = () => { if (timer.current) clearTimeout(timer.current); timer.current = undefined; };
  useEffect(() => stop, []);
  const fire = () => { stop(); if (!was.current) { was.current = true; onHold(); } };
  return {
    held: () => { const h = was.current; was.current = false; return h; },
    handlers: {
      onPointerDown: (e: PointerEvent) => { if (e.button > 0) return; was.current = false; stop(); timer.current = setTimeout(fire, ms); },
      onPointerUp: stop, onPointerLeave: stop, onPointerCancel: stop,
      onContextMenu: (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); fire(); was.current = false; },
      onKeyDown: (e: KeyboardEvent) => { if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); fire(); was.current = false; } },
    },
  };
}

const SPEED: Record<string, number> = { slow: 2.5, normal: 1.25, fast: 0.6 };

/**
 * The overlay as its settings draw it. A tap drops its menu down; a hold opens the Overlay settings. Every value is a
 * setting: the enums select a rule in overlay-menu.css, the colours and numbers arrive as the stage's own variables.
 */
function OverlayPreview({ tools, unseen, settings }: { tools: Item[]; unseen: number; settings: () => void }) {
  const { look } = useOverlayLook();
  const v = (rel: string) => lookValue(look, rel);
  const str = (rel: string) => String(v(rel) ?? '');
  const num = (rel: string, d: number) => (typeof v(rel) === 'number' ? (v(rel) as number) : d);
  const startAs = str('behavior.startAs');
  const [open, setOpen] = useState(false);
  useEffect(() => { if (startAs) setOpen(startAs === 'expanded'); }, [startAs]);
  const hold = useHold(num('behavior.longPressMs', 500), settings);
  if (!look) return null;

  const animated = v('animations.enabled') === true;
  const shape = str('look.shape');
  const vars = {
    '--axp-ov-bg': colorCss(v('colors.background')), '--axp-ov-icon': colorCss(v('colors.icon')), '--axp-ov-border': colorCss(v('colors.border')),
    '--axp-ov-badge': colorCss(v('colors.badge')), '--axp-ov-badge-text': colorCss(v('colors.badgeText')), '--axp-ov-dot': colorCss(v('colors.recordingDot')),
    '--axp-ov-menu-bg': colorCss(v('colors.menuBackground')), '--axp-ov-menu-text': colorCss(v('colors.menuText')), '--axp-ov-menu-muted': colorCss(v('colors.menuMuted')),
    '--axp-ov-menu-border': colorCss(v('colors.menuBorder')), '--axp-ov-button': colorCss(v('colors.button')), '--axp-ov-button-text': colorCss(v('colors.buttonText')),
    '--axp-ov-accent': colorCss(v('colors.accent')), '--axp-ov-alpha': num('look.opacity', 90) / 100, '--axp-ov-blur': num('look.blur', 0),
    '--axp-ov-speed': SPEED[str('animations.speed')] ?? SPEED.normal,
  } as CSSProperties;
  return (
    <div className={`${P}__stage`} style={vars} data-axf-target="row:overlay/preview" data-anchor={str('position.anchor')} data-margin={str('position.margin')} data-side={str('position.menuSide')}>
      <div className={`${P}__overlay`}>
        {/* the phone's overlay, drawn (data-fx-row: no control chrome of its own; its look is the overlay's settings) */}
        <button type="button" data-fx-row className={`${P}__bubble`} data-axf-target="button:overlay.preview" aria-expanded={open} aria-label="The overlay. Tap: drop its menu down. Hold: overlay settings."
          title="Tap: drop the menu down. Hold: overlay settings." data-shape={shape} data-size={str('look.size')} data-rounding={str('look.rounding')} data-background={str('look.background')}
          data-border={str('look.border')} data-shadow={str('look.shadow')} onClick={() => { if (!hold.held()) setOpen((o) => !o); }} {...hold.handlers}>
          <Icon name={str('look.icon') || 'smartphone'} />
          {shape !== 'bubble' && v('look.showLabel') === true && <span>Phone Connect</span>}
          {unseen > 0 && <span className={`${P}__badge`} data-pulse={animated && v('animations.badgePulse') === true}>{unseen}</span>}
          {v('behavior.recordingDot') === true && <span className={`${P}__dot`} data-pulse={animated && v('animations.recordingPulse') === true} />}
        </button>
        {open && (
          <div className={`${P}__drop`} role="list" aria-label="The overlay's drop-down" data-anim={animated ? str('animations.open') : 'none'} data-width={str('look.menuWidth')} data-density={str('look.menuDensity')}>
            {v('behavior.showNotifications') === true && (
              <div role="listitem" className={`${P}__tool`}><Icon name="bell" /><span className={`${P}__toolname`}>Notifications</span>{unseen > 0 && <span className={`${P}__badge`}>{unseen}</span>}</div>
            )}
            {tools.map((it) => (
              <div key={it.id} role="listitem" className={`${P}__tool`} data-on={it.state === 'on'}>
                <Icon name={known(it).icon} /><span className={`${P}__toolname`}>{it.state === 'on' ? known(it).onLabel : known(it).label}</span>
                <span className={`${P}__toolbtn`}>{running(it) ? 'Stop' : 'Start'}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function OverlayMenuView() {
  const rt = useRuntime();
  const look = useLook();
  const [menu, setMenu] = useState<MenuAnswer | null>(null);
  const [caps, setCaps] = useState<CapsAnswer | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState<{ tone: 'info' | 'warning'; text: string } | null>(null);
  const [busy, setBusy] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const [notes, setNotes] = useState<NotesAnswer | null>(null);
  const [notesOpen, setNotesOpen] = useState(false);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [noteBusy, setNoteBusy] = useState('');
  const [problems, setProblems] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const [r, n] = await Promise.all([
      phone<MenuAnswer>('overlay-menu').catch(() => ({ error: { code: 'offline', message: 'The console did not answer.', retryable: true } }) as Awaited<ReturnType<typeof phone<MenuAnswer>>>),
      phone<NotesAnswer>('overlay-menu/notifications').catch(() => null),
    ]);
    if (r.error) setErr(r.error.message); else { setMenu(r); setErr(''); }
    if (n && !n.error) setNotes(n);
    setNow(Date.now());
    void overlayLook.load(); // a change made by voice, MCP or the CLI redraws the overlay too
  }, []);
  useEffect(() => {
    void load();
    void phone<CapsAnswer>('capabilities').then((r) => { if (!r.error) setCaps(r); }).catch(() => undefined);
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  const run = async (id: string, command: string, sent: string) => {
    setBusy(id);
    const r = await phone<{ message?: string }>('overlay-menu/command', { command }).catch(() => ({ error: { code: 'offline', message: 'The console did not answer.', retryable: true } }) as Awaited<ReturnType<typeof phone<{ message?: string }>>>);
    setMsg(r.error ? { tone: 'warning', text: r.error.message } : { tone: 'info', text: r.message || sent });
    setBusy('');
    await load();
  };
  const send = (it: Item) => {
    const command = commandFor(it);
    void run(it.id, command, command.endsWith('.start') ? `${known(it).label}: sent. The phone asks you first, then starts.` : `${known(it).label}: sent.`);
  };

  const openMenu = () => void run('menu', 'overlay.menu.open', 'The menu is open on the phone.');
  const openSettings = useCallback(() => rt.openDialog(OVERLAY_SETTINGS_DIALOG), [rt]);

  // ---- notifications: the row at the top
  const list = notes?.items ?? [];
  const unseen = notes?.unseen ?? 0;
  /** One notifications call; its answer is the list as it stands now. A refusal is said on the row it was about. */
  const noteCall = async (path: string, about = '') => {
    const r = await phone<NotesAnswer>(path, {}).catch(() => ({ error: { code: 'offline', message: 'The console did not answer.', retryable: true } }) as Awaited<ReturnType<typeof phone<NotesAnswer>>>);
    if (r.error) { if (about) setProblems((p) => ({ ...p, [about]: r.error!.message })); else setMsg({ tone: 'warning', text: r.error.message }); } else setNotes(r);
    return !r.error;
  };
  const toggleNotes = () => { if (notesOpen) setFresh(new Set()); setNotesOpen(!notesOpen); };
  // the list being open is seeing them (the ones there, and any that arrive while it is open): the badge goes down,
  // and the ones that were new stay marked "new" until it is closed
  const news = notesOpen ? list.filter((n) => !n.seen).map((n) => n.id).join(' ') : '';
  useEffect(() => {
    if (!news) return;
    const ids = news.split(' ');
    setFresh((was) => new Set([...was, ...ids]));
    void phone<NotesAnswer>('overlay-menu/notifications/seen', { ids }).then((r) => { if (!r.error) setNotes(r); }).catch(() => undefined);
  }, [news]);
  const toggleNotice = (id: string) => setExpanded((was) => { const next = new Set(was); if (!next.delete(id)) next.add(id); return next; });
  const dismiss = async (n: Notice) => {
    setNoteBusy(`${n.id}:dismiss`);
    await noteCall(`overlay-menu/notifications/${encodeURIComponent(n.id)}/dismiss`, n.id);
    setNoteBusy('');
  };
  const clearAll = async () => {
    setNoteBusy('clear');
    await noteCall('overlay-menu/notifications/clear');
    setNoteBusy('');
  };
  /** A tap on a notification's own button: decided by the hub for an approval or veto, else the tap is the answer. */
  const press = async (n: Notice, b: PopupButton) => {
    setNoteBusy(`${n.id}:${b.id}`);
    let relay: PopupRelay | undefined;
    if (n.decides === 'hub') relay = await decide(noticePopup(n), b.id, { vetoAct: vetoHost().act, approvalDecide: approvalsHost().decide });
    const r = await phone<{ popup?: Popup }>(`popups/${encodeURIComponent(n.id)}/answer`, { button: b.id, ...(relay ? { relay } : {}) })
      .catch(() => ({ error: { code: 'offline', message: 'The console did not answer.', retryable: true } }) as Awaited<ReturnType<typeof phone<{ popup?: Popup }>>>);
    const problem = r.error ? r.error.message : relay && !relay.ok ? relay.message || 'axHub did not take it. Nothing was decided.' : '';
    setProblems((p) => ({ ...p, [n.id]: problem }));
    setNoteBusy('');
    await load();
    if (!problem && n.decides === 'tap' && b.target) openTarget(rt, b.target);
  };
  // an open veto's countdown moves every second while the list is open (the reads stay on their slower beat)
  const counting = notesOpen && list.some((n) => n.kind === 'veto' && n.open);
  useEffect(() => {
    if (!counting) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [counting]);

  const who = menu?.device ?? menu?.phone ?? null;
  const online = !!(menu?.online ?? who?.online);
  usePublishPageState(OVERLAY_VIEW, { online, look, notifications: unseen });
  useToolbarHandlers(OVERLAY_VIEW, {
    'overlay.menu.open': () => { openMenu(); return { sent: 'overlay.menu.open' }; },
    'overlay.refresh': () => { void load(); return { refreshed: true }; },
    'overlay.settings.open': () => { openSettings(); return { opened: OVERLAY_SETTINGS_DIALOG }; },
  });
  const items = rowsOf(menu?.state?.items ?? menu?.items);
  const cr = caps?.callRecord ?? null;
  const mode = cr?.mode ? cr.modes?.[cr.mode] : undefined;
  const records = cr?.records ?? mode?.records ?? (cr?.note ? '' : CALL_NOTE.records);
  const cannot = cr?.cannot ?? mode?.cannot ?? (cr?.note ? '' : CALL_NOTE.cannot);

  const notesBlock = (
    <div className={`${P}__notes`} data-axf-target="row:overlay/notifications" data-open={notesOpen}>
      <div className={`${P}__noteshead`}>
        <Button id="overlay.notifications.toggle" className={`${P}__notestoggle`} tone="ghost" icon="bell" aria-expanded={notesOpen}
          title={notesOpen ? 'Close the list' : 'Show every notification'} onClick={toggleNotes}>
          Notifications
        </Button>
        {unseen > 0 && <Chip tone="accent"><span aria-label={`${unseen} not seen`}>{unseen}</span></Chip>}
        {!!notes?.waiting && <Chip tone="warning">{notes.waiting} waiting for you</Chip>}
        <Icon name={notesOpen ? 'chevron-up' : 'chevron-down'} />
        {notesOpen && list.some((n) => !n.waiting) && (
          <Button id="overlay.notifications.clear" size="sm" tone="quiet" icon="trash" busy={noteBusy === 'clear'} disabled={!!noteBusy}
            confirm="Clear every notification from the list? The ones still waiting for your answer stay." onClick={() => void clearAll()}>
            Clear all
          </Button>
        )}
      </div>
      {notesOpen && (
        <div className={`${P}__noteslist`}>
          {list.length === 0 && <p className="fx-muted">{notes ? 'Nothing here. New notifications, approvals and vetoes show up at the top.' : 'Loading…'}</p>}
          {list.map((n) => (
            <NoticeRow key={n.id} n={n} now={now} fresh={fresh.has(n.id)} expanded={expanded.has(n.id)} busy={noteBusy} problem={problems[n.id] ?? ''}
              toggle={toggleNotice} press={(x, b) => void press(x, b)} dismiss={(x) => void dismiss(x)} />
          ))}
          {(notes?.count ?? 0) > list.length && <p className="fx-muted">Showing the newest {list.length} of {notes?.count}.</p>}
        </div>
      )}
    </div>
  );

  return (
    <div className={`fx-stack fx-stack--lg ${P} ${P}--${look}`} data-axf-target={`view:${OVERLAY_VIEW}`} data-look={look} aria-busy={!menu && !err}>
      <header className="fx-pagehead">
        <div>
          <p className="fx-eyebrow">Phone Connect</p>
          <h1>Overlay menu</h1>
          <p className="fx-muted">The drop-down on the phone overlay: mute your mic, record a call, record video or audio with the screen off. The same buttons, from here.</p>
        </div>
      </header>

      <div className={`${P}__phone`} data-axf-target="row:overlay/phone">
        <Icon name="smartphone" />
        <b className={`${P}__name`}>{who?.name || (menu ? 'No phone paired' : 'Phone')}</b>
        <Chip tone={!menu ? undefined : online ? 'success' : 'warning'}>{!menu ? '…' : menu.presence ?? who?.presence ?? (online ? 'online' : 'offline')}</Chip>
        {menu?.state?.open && <Chip tone="accent">menu open</Chip>}
      </div>
      {/* the page toolbar asset (assets/toolbar/phone-connect-overlay-menu.json); the same two buttons by hand until it is loaded */}
      <PageToolbar view={OVERLAY_VIEW} label="Overlay menu actions" className={`${P}__bar`} fallback={(
        <div className={`${P}__bar`} role="toolbar" aria-label="Overlay menu actions">
          <Button id="overlay.menu.open" size="sm" icon="chevron-down" disabled={!online} busy={busy === 'menu'} onClick={openMenu}>Open phone menu</Button>
          <Button id="overlay.refresh" size="sm" tone="ghost" icon="refresh" onClick={() => void load()}>Refresh</Button>
        </div>
      )} />

      <Container title="The overlay" icon="layers" actions={<Button id="overlay.settings.open" size="sm" icon="sliders" onClick={openSettings}>Overlay settings</Button>}>
        <OverlayPreview tools={(menu?.items ?? items).filter((it) => it.shown !== false)} unseen={unseen} settings={openSettings} />
        <p className="fx-muted">Tap it to drop its menu down. Hold it to open its settings: look, colors, position, animations and behavior. On the phone it is the same press.</p>
      </Container>

      {err && <Note tone="warning">{err}</Note>}
      {menu && !online && <Note tone="warning">The phone is offline, so the buttons wait. This is the last state it reported{menu.state?.at ? ` (${clock(menu.state.at)})` : ''}.</Note>}
      {menu?.supported === false && <Note tone="info">This phone build does not have the overlay menu yet. Update the Phone Connect app.</Note>}
      {msg && <Note tone={msg.tone}>{msg.text}</Note>}

      {look === 'cards' && <Container className={`${P}__card`}>{notesBlock}</Container>}
      {look === 'cards' ? (
        <div className={`${P}__grid`}>
          {items.map((it) => (
            <Container key={it.id} className={`${P}__card`}>
              <Row it={it} now={now}><ItemButton it={it} online={online} busy={busy} send={send} /></Row>
            </Container>
          ))}
        </div>
      ) : look === 'remote' ? (
        <Container title="On the phone's overlay" icon="smartphone">
          {notesBlock}
          <div className={`${P}__pad`} role="toolbar" aria-label="Overlay menu items">
            {items.map((it) => <ItemButton key={it.id} it={it} online={online} busy={busy} send={send} />)}
          </div>
          <div className={`${P}__list`}>
            {items.map((it) => <Row key={it.id} it={it} now={now} />)}
          </div>
        </Container>
      ) : (
        <Container title="On the phone's overlay" icon="smartphone">
          {notesBlock}
          <div className={`${P}__list`}>
            {items.map((it) => <Row key={it.id} it={it} now={now}><ItemButton it={it} online={online} busy={busy} send={send} /></Row>)}
          </div>
        </Container>
      )}

      <Container title="What Record call can and cannot record" icon="info">
        <div className={`${P}__note`} data-axf-target="row:overlay/call-record-note">
          {cr?.note && <p>{cr.note}</p>}
          {records && <p><b>Records:</b> {records}</p>}
          {cannot && <p><b>Does not record:</b> {cannot}</p>}
          {!!cr?.never?.length && <ul>{cr.never.map((n) => <li key={n}>{n}</li>)}</ul>}
          <p className="fx-muted">Recording with the screen off always shows a notification on the phone with a Stop action. A start sent from the console is asked on the phone first.</p>
        </div>
      </Container>
    </div>
  );
}
