/**
 * Settings → Plugins → Phone Connect → Overlay menu (overlay-menu@1): the drop-down menu of the phone overlay.
 * Which rows show and their order, the call record mode with what it can and cannot record, the background video
 * camera and quality, and "Record my mic too" for background audio. Reads and saves through
 * GET / PUT /api/plugins/phone-connect/overlay-menu/settings; the server holds the values (phoneConnect.overlayMenu.*).
 *
 * The item list is open: a row whose id this screen does not know is kept, shown by its id and saved back untouched,
 * and a registered item the stored list lacks is appended (as normSettings in framework/core/overlay-menu.mjs).
 *
 * Every setting carries its level (data-axf-level, for the settings level toolbar) and its console-control@1 address
 * (data-axf-target): `setting:phoneConnect.overlayMenu.items`, `setting:phoneConnect.overlayMenu.item.<id>`,
 * `setting:phoneConnect.overlayMenu.callRecord.mode`, `.bgVideo.camera`, `.bgVideo.quality`, `.bgAudio.micToo`, and the
 * short forms `setting:phoneConnect.callRecord.mode`, `setting:phoneConnect.bgVideo.camera`,
 * `setting:phoneConnect.bgVideo.quality`, `setting:phoneConnect.bgAudio.micToo` on the wrapper around each.
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Chip, IconButton, Note, Section, SelectField, Switch, useRuntime } from '@console/axf/react';
import { phone } from './client';

const P = 'axp-phone';
const ROUTE = 'overlay-menu/settings';
const KEY = 'phoneConnect.overlayMenu';
const SHORT = 'phoneConnect';
const MAX_ITEMS = 32; // overlay-menu@1 LIMITS.items

export type CallRecordMode = 'speaker-mic' | 'open-samsung-recorder';
export interface OverlayMenuItem { id: string; shown: boolean }
export interface OverlayMenuSettings {
  items: OverlayMenuItem[];
  callRecord: { mode: CallRecordMode };
  bgVideo: { camera: 'back' | 'front'; quality: '720p' | '1080p' | '4k' };
  bgAudio: { micToo: boolean };
}

/** The registered items (overlay-menu@1 ITEMS), in registry order: the row's name and what it does. */
export const OVERLAY_ITEMS: Record<string, { label: string; what: string }> = {
  'mic-mute': { label: 'Mute mic', what: 'Mutes your microphone only. What the phone plays is untouched.' },
  'call-record': { label: 'Record call', what: 'Records a phone call, within the limits of the mode below.' },
  'bg-video': { label: 'Background video', what: 'Records video with sound and keeps going with the screen off.' },
  'bg-audio': { label: 'Background audio', what: 'Records what the phone plays, and your mic with it, and keeps going with the screen off.' },
};
const ITEM_IDS = Object.keys(OVERLAY_ITEMS);

/** What the call record button can and cannot record: the words of overlay-menu@1 CALL_RECORD, the same on the phone menu. */
export const CALL_RECORD: Record<CallRecordMode, { label: string; records: string; cannot: string }> = {
  'speaker-mic': {
    label: 'Speaker and mic',
    records: 'Your voice, and the other person only while the call is on speakerphone (the mic hears the speaker).',
    cannot: 'With speakerphone off, on the earpiece, a headset or Bluetooth, the other person is not recorded. The call stream itself is never recorded.',
  },
  'open-samsung-recorder': {
    label: 'Samsung\'s call recorder',
    records: 'Both sides, by Samsung\'s own recorder in the Phone app, where this firmware has it. You tap Record there.',
    cannot: 'The button only brings the call screen forward. It cannot press Record, cannot tell whether Samsung is recording and never gets the file (it stays in Samsung\'s Recordings).',
  },
};
const MODES = Object.keys(CALL_RECORD) as CallRecordMode[];
const CAMERAS = [{ value: 'back', label: 'Back camera' }, { value: 'front', label: 'Front camera' }];
const QUALITIES = [{ value: '720p', label: '720p (smallest files)' }, { value: '1080p', label: '1080p' }, { value: '4k', label: '4K (largest files)' }];

export type Level = 'simple' | 'basic' | 'developer' | 'administrator';
const RANK: Level[] = ['simple', 'basic', 'developer', 'administrator'];
/** Every overlay menu setting's level (what the level toolbar shows at Simple, Basic, Developer; Administrator = all). */
export const LEVELS: Record<string, Level> = {
  items: 'simple', 'items.order': 'basic', 'callRecord.mode': 'simple', 'bgAudio.micToo': 'simple', 'bgVideo.camera': 'basic', 'bgVideo.quality': 'basic',
};
const SETTINGS_LEVEL_KEY = 'axf.settings.level';

/** The level picked on the settings level toolbar; nothing when none is stored (then every setting shows). */
function usePickedLevel(): Level | undefined {
  const rt = useRuntime();
  const sub = useMemo(() => (fn: () => void) => rt.settings.onChange(SETTINGS_LEVEL_KEY, fn), [rt]);
  const v = useSyncExternalStore(sub, () => rt.settings.get(SETTINGS_LEVEL_KEY), () => rt.settings.get(SETTINGS_LEVEL_KEY));
  const k = typeof v === 'string' ? (v.trim().toLowerCase() as Level) : undefined;
  return k && RANK.includes(k) ? k : undefined;
}
const shownAt = (k: string, at: Level | undefined) => !at || RANK.indexOf(LEVELS[k] ?? 'administrator') <= RANK.indexOf(at);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const dig = (o: Record<string, unknown>, path: string): unknown => path.split('.').reduce<unknown>((a, k) => (isObj(a) ? a[k] : undefined), o);

/**
 * The full settings from whatever the server answered (the nested object, the flat phoneConnect.overlayMenu.* keys, or
 * either under `settings`): defaults filled, the stored order kept, unknown ids kept, missing registered items appended.
 */
export function normOverlaySettings(raw: unknown): OverlayMenuSettings {
  const top = isObj(raw) ? raw : {};
  const src = isObj(top.settings) ? top.settings : top;
  const read = (path: string) => { const flat = src[`${KEY}.${path}`]; return flat !== undefined ? flat : dig(src, path); };
  const pick = <T extends string>(path: string, values: readonly T[], dflt: T): T => { const v = read(path); return values.includes(v as T) ? (v as T) : dflt; };
  const items: OverlayMenuItem[] = [];
  const list = read('items');
  for (const row of (Array.isArray(list) ? list : []).slice(0, MAX_ITEMS)) {
    const id = isObj(row) ? row.id : row;
    if (typeof id !== 'string' || !id || items.some((i) => i.id === id)) continue;
    items.push({ id, shown: isObj(row) ? row.shown !== false : true });
  }
  for (const id of ITEM_IDS) if (!items.some((i) => i.id === id)) items.push({ id, shown: true });
  const mic = read('bgAudio.micToo');
  return {
    items,
    callRecord: { mode: pick('callRecord.mode', MODES, 'speaker-mic') },
    bgVideo: { camera: pick('bgVideo.camera', ['back', 'front'] as const, 'back'), quality: pick('bgVideo.quality', ['720p', '1080p', '4k'] as const, '1080p') },
    bgAudio: { micToo: typeof mic === 'boolean' ? mic : true },
  };
}

/** One setting: its level for the level toolbar and its two console-control addresses (short form outside, full key inside). */
function Setting({ k, short, at, children }: { k: string; short?: string; at: Level | undefined; children: ReactNode }) {
  if (!shownAt(k, at)) return null;
  const inner = <div className={P} data-axf-level={LEVELS[k] ?? 'administrator'} data-axf-setting={`${KEY}.${k}`} data-axf-target={`setting:${KEY}.${k}`}>{children}</div>;
  return short ? <div data-axf-target={`setting:${SHORT}.${short}`}>{inner}</div> : inner;
}

export function OverlayMenuSettingsPanel() {
  const [s, setS] = useState<OverlayMenuSettings | null>(null);
  const [msg, setMsg] = useState('');
  const [failed, setFailed] = useState('');
  const at = usePickedLevel();

  const load = useCallback(async () => {
    const r = await phone(ROUTE);
    if (r.error) { setFailed(r.error.message); return; }
    setFailed(''); setS(normOverlaySettings(r));
  }, []);
  useEffect(() => { void load(); }, [load]);

  const save = async (next: OverlayMenuSettings) => {
    setS(next); setMsg('Saving…');
    const r = await phone(ROUTE, next, 'PUT');
    if (r.error) { setMsg(''); setFailed(`Not saved: ${r.error.message}`); await load(); return; }
    setFailed(''); setMsg('Saved'); setS(normOverlaySettings(isObj(r.settings) || Array.isArray(r.items) ? r : next));
  };

  if (!s) return failed ? <Note tone="warning">The overlay menu settings did not load: {failed}</Note> : <p className={`${P}__muted`}>Loading…</p>;

  const move = (i: number, by: -1 | 1) => {
    const j = i + by;
    if (j < 0 || j >= s.items.length) return;
    const items = [...s.items];
    const [moved] = items.splice(i, 1);
    if (!moved) return;
    items.splice(j, 0, moved);
    void save({ ...s, items });
  };
  const show = (id: string, shown: boolean) => void save({ ...s, items: s.items.map((it) => (it.id === id ? { ...it, shown } : it)) });
  const mode = CALL_RECORD[s.callRecord.mode];
  const order = shownAt('items.order', at);

  return (
    <div className={P} data-axf-target="section:phone-connect.overlay-menu">
      <p className={`${P}__muted`}>Pressing the overlay on the phone drops down this menu. Every recorder runs with a visible notification and a Stop button, also with the screen off.</p>

      <Setting k="items" at={at}>
        <Section title="Menu items">
          <div>
            {s.items.map((it, i) => {
              const def = OVERLAY_ITEMS[it.id];
              const name = def?.label ?? it.id;
              return (
                <div key={it.id} className={`${P}__row`} data-axf-level={LEVELS.items} data-axf-setting={`${KEY}.item.${it.id}`} data-axf-target={`setting:${KEY}.item.${it.id}`}>
                  <div className={`${P}__line`}>
                    <div className={`${P}__name`}>
                      <Switch label={name} hint={def?.what ?? 'An item this console does not know yet. It is kept as it is.'} checked={it.shown} onChange={(on) => show(it.id, on)} />
                    </div>
                    {!def && <Chip>{it.id}</Chip>}
                    {order && (
                      <span className={`${P}__line`} role="group" aria-label={`Order of ${name}`} data-axf-level={LEVELS['items.order']}>
                        <IconButton icon="chevron-up" label={`Move ${name} up`} disabled={i === 0} onClick={() => move(i, -1)} />
                        <IconButton icon="chevron-down" label={`Move ${name} down`} disabled={i === s.items.length - 1} onClick={() => move(i, 1)} />
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </Section>
      </Setting>

      <Setting k="callRecord.mode" short="callRecord.mode" at={at}>
        <Section title="Call record">
          <SelectField className={`${P}__field`} label="How the Record call button records" value={s.callRecord.mode}
            options={MODES.map((m) => ({ value: m, label: m === 'open-samsung-recorder' ? 'Open Samsung\'s call recorder' : 'Speaker plus mic' }))}
            onChange={(v) => void save({ ...s, callRecord: { mode: v as CallRecordMode } })} />
          <Note tone="info"><b>Records:</b> {mode.records}</Note>
          <Note tone="warning"><b>Cannot:</b> {mode.cannot}</Note>
          <p className={`${P}__meta`}>Android gives no app either side of the call itself, and screen or media capture leaves call audio out. No setting changes that.</p>
        </Section>
      </Setting>

      {(shownAt('bgVideo.camera', at) || shownAt('bgVideo.quality', at)) && (
        <Section title="Background video">
          <div className={`${P}__line`}>
            <Setting k="bgVideo.camera" short="bgVideo.camera" at={at}>
              <SelectField className={`${P}__field`} label="Camera" value={s.bgVideo.camera} options={CAMERAS}
                onChange={(v) => void save({ ...s, bgVideo: { ...s.bgVideo, camera: v as OverlayMenuSettings['bgVideo']['camera'] } })} />
            </Setting>
            <Setting k="bgVideo.quality" short="bgVideo.quality" at={at}>
              <SelectField className={`${P}__field`} label="Quality" value={s.bgVideo.quality} options={QUALITIES}
                onChange={(v) => void save({ ...s, bgVideo: { ...s.bgVideo, quality: v as OverlayMenuSettings['bgVideo']['quality'] } })} />
            </Setting>
          </div>
        </Section>
      )}

      <Setting k="bgAudio.micToo" short="bgAudio.micToo" at={at}>
        <Section title="Background audio">
          <Switch label="Record my mic too" hint="On: what the phone plays and your microphone, together. Off: only what the phone plays. Only this switch sets it; no command can."
            checked={s.bgAudio.micToo} onChange={(micToo) => void save({ ...s, bgAudio: { micToo } })} />
        </Section>
      </Setting>

      {failed && <Note tone="warning">{failed}</Note>}
      {msg && <span className={`${P}__meta`} role="status">{msg}</span>}
    </div>
  );
}
