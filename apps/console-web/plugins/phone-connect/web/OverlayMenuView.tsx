/**
 * Phone Connect → Overlay menu (overlay-menu@1, framework/spec/OVERLAY-MENU.md): the console's side of the drop-down
 * menu on the phone overlay. Four items today (mic mute, call record, background video, background audio), each with
 * its live state, when it entered it, its last file and one button; a later item the phone reports shows as one more row.
 *
 * Everything comes from the server: GET overlay-menu (state + whether the phone is online), GET capabilities (what the
 * call-record button can and cannot record), POST overlay-menu/command { command } for every button, the same command
 * names as MCP, the CLI and voice. A recorder start sent from here is `confirm`: the phone asks first.
 *
 * Three looks, one setting (`phone-connect.overlayMenu.look`, assets/container/overlay-menu-*.json): rows, cards, remote.
 * Addresses (console-control@1): `view:phone-connect-overlay-menu`, rows `row:overlay/<item id>`, buttons
 * `button:overlay.<mic|call-record|bg-video|bg-audio>.toggle`, `button:overlay.menu.open`, `button:overlay.refresh`.
 */
import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Button, Chip, Container, Icon, Note, PageToolbar, usePublishPageState, useRuntime, useToolbarHandlers } from '@console/axf/react';
import { phone } from './client';
import './overlay-menu.css';

export const OVERLAY_VIEW = 'phone-connect-overlay-menu';
export const LOOK_KEY = 'phone-connect.overlayMenu.look';
export const LOOKS = ['rows', 'cards', 'remote'] as const;
export type Look = (typeof LOOKS)[number];

const P = 'axp-phone-connect-overlay';
const POLL_MS = 5000;

type ItemState = 'off' | 'starting' | 'on' | 'error' | 'unavailable';
interface Item { id: string; state: ItemState; since: string; file: string; reason: string; label?: string; reasonLabel?: string }
interface PhoneRef { name?: string; online?: boolean; presence?: string }
interface MenuAnswer {
  online?: boolean; presence?: string; supported?: boolean; device?: PhoneRef | null; phone?: PhoneRef | null;
  state?: { at?: string; open?: boolean; items?: Item[] } | null; items?: Item[];
}
interface ModeText { label?: string; records?: string; cannot?: string }
interface CapsAnswer {
  callRecord?: { mode?: string; note?: string; records?: string; cannot?: string; modes?: Record<string, ModeText>; never?: string[] } | null;
}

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

export function OverlayMenuView() {
  const look = useLook();
  const [menu, setMenu] = useState<MenuAnswer | null>(null);
  const [caps, setCaps] = useState<CapsAnswer | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState<{ tone: 'info' | 'warning'; text: string } | null>(null);
  const [busy, setBusy] = useState('');
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    const r = await phone<MenuAnswer>('overlay-menu').catch(() => ({ error: { code: 'offline', message: 'The console did not answer.', retryable: true } }) as Awaited<ReturnType<typeof phone<MenuAnswer>>>);
    if (r.error) setErr(r.error.message); else { setMenu(r); setErr(''); }
    setNow(Date.now());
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

  const who = menu?.device ?? menu?.phone ?? null;
  const online = !!(menu?.online ?? who?.online);
  usePublishPageState(OVERLAY_VIEW, { online, look });
  useToolbarHandlers(OVERLAY_VIEW, {
    'overlay.menu.open': () => { openMenu(); return { sent: 'overlay.menu.open' }; },
    'overlay.refresh': () => { void load(); return { refreshed: true }; },
  });
  const items = rowsOf(menu?.state?.items ?? menu?.items);
  const cr = caps?.callRecord ?? null;
  const mode = cr?.mode ? cr.modes?.[cr.mode] : undefined;
  const records = cr?.records ?? mode?.records ?? (cr?.note ? '' : CALL_NOTE.records);
  const cannot = cr?.cannot ?? mode?.cannot ?? (cr?.note ? '' : CALL_NOTE.cannot);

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
          <Button id="overlay.menu.open" size="sm" icon="chevron-down" disabled={!online} busy={busy === 'menu'} onClick={openMenu}>Open menu on phone</Button>
          <Button id="overlay.refresh" size="sm" tone="ghost" icon="refresh" onClick={() => void load()}>Refresh</Button>
        </div>
      )} />

      {err && <Note tone="warning">{err}</Note>}
      {menu && !online && <Note tone="warning">The phone is offline, so the buttons wait. This is the last state it reported{menu.state?.at ? ` (${clock(menu.state.at)})` : ''}.</Note>}
      {menu?.supported === false && <Note tone="info">This phone build does not have the overlay menu yet. Update the Phone Connect app.</Note>}
      {msg && <Note tone={msg.tone}>{msg.text}</Note>}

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
          <div className={`${P}__pad`} role="toolbar" aria-label="Overlay menu items">
            {items.map((it) => <ItemButton key={it.id} it={it} online={online} busy={busy} send={send} />)}
          </div>
          <div className={`${P}__list`}>
            {items.map((it) => <Row key={it.id} it={it} now={now} />)}
          </div>
        </Container>
      ) : (
        <Container title="On the phone's overlay" icon="smartphone">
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
