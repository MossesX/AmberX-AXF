/**
 * Settings → Plugins → Phone Connect → Overlay menu (overlay-menu@1): the drop-down menu of the phone overlay.
 * Which rows show and their order, and every configurable value of each recorder — how Record call records (both
 * sides via our own capture, or the speaker-mic fallback), and the background video and background audio settings
 * (camera, resolution, fps, bitrate, orientation, mic, save location, max length for video; quality, format, save
 * location, max length and "Record my mic too" for audio). Reads and saves through
 * GET / PUT /api/plugins/phone-connect/overlay-menu/settings; the server holds the values (phoneConnect.overlayMenu.*).
 *
 * The recorder settings are drawn generically from the server's settings catalog, so a new setting the overlay-menu@1
 * contract adds shows up here with no edit: each catalog row renders as a SelectField (enum) or a Switch (boolean),
 * grouped under its recorder by the first segment of its path (callRecord / bgVideo / bgAudio).
 *
 * The item list is open: a row whose id this screen does not know is kept, shown by its id and saved back untouched,
 * and a registered item the stored list lacks is appended (as normSettings in framework/core/overlay-menu.mjs).
 *
 * Every setting carries its level (data-axf-level, for the settings level toolbar) and its console-control@1 address
 * (data-axf-target): `setting:phoneConnect.overlayMenu.items`, `setting:phoneConnect.overlayMenu.item.<id>`, and
 * `setting:phoneConnect.overlayMenu.<path>` for every catalog row (e.g. `.callRecord.mode`, `.bgVideo.fps`).
 *
 * Overlay settings (Brett, Dec 19 2026: "I want to hold down the overlay, I want it to open a settings. Where I can
 * configure everything from its look to its colors to its animations, everything"): the dialog `OverlayLookDialog`
 * (OVERLAY_SETTINGS_DIALOG), opened by holding the overlay on the Overlay menu screen, by its button there and here,
 * and by name (Ctrl+K, voice). Its collapsible sections (Look, Colors, Position, Animations, Behavior) are drawn from
 * the server's catalog (GET overlay-menu/look), so a setting the server adds shows with no edit here: a Switch, a
 * SelectField, a Slider or a colour (a theme colour that follows light and dark, or one of his own). Presets load,
 * save under a name and delete; Reset to default does one section or everything. `overlayLook` is the one store the
 * dialog and the overlay's preview both read, so every change shows on the overlay at once; saves are per key
 * (PUT overlay-menu/look). Addresses: `setting:phoneConnect.overlay.<group>.<name>`,
 * `section:phone-connect.overlay.<group>`, buttons `overlay.settings.reset`, `overlay.settings.reset.<group>`,
 * `overlay.settings.preset.save`, `overlay.settings.preset.delete`.
 *
 * Reaching the phone (Brett, Dec 20 2026: "None of the overlay settings do anything."): every save above is pushed to
 * the paired phone (`pushed` in the answer; it pulls on connect too), and the status line says whether it went. A row
 * the phone says it cannot draw natively yet (`phone.notYet`) says so. `BubbleSwitch` (`setting:phoneConnect.overlayMenu.bubble`,
 * PUT overlay-menu/bubble) shows or hides the bubble on the phone, here and at the top of the dialog; voice, MCP and
 * `axf overlay-menu bubble show|hide` reach the same route.
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { SETTINGS_LEVEL_LABEL, SETTINGS_LEVELS } from '@console/axf/core';
import { Button, Chip, ColorField, Container, IconButton, Note, Section, Segmented, SelectField, Slider, Switch, TextField, useRuntime } from '@console/axf/react';
import { phone } from './client';
import './overlay-menu.css';

const P = 'axp-phone';
const OV = 'axp-phone-connect-overlay'; // overlay-menu.css: the Overlay settings dialog's layout
const ROUTE = 'overlay-menu/settings';
const KEY = 'phoneConnect.overlayMenu';
const SHORT = 'phoneConnect';
const MAX_ITEMS = 32; // overlay-menu@1 LIMITS.items

/** One setting's catalog entry, as the server sends it (overlay-menu@1 SETTINGS). */
export interface SettingDef { path: string; type: 'items' | 'enum' | 'boolean'; values?: string[]; label: string; default: unknown }
export interface CallRecordMode { label: string; records: string; cannot: string }
export interface OverlayMenuItem { id: string; shown: boolean }
/** The normalised settings: items plus the recorders' nested values, open to whatever the contract carries. */
export type OverlayMenuSettings = { items: OverlayMenuItem[] } & Record<string, unknown>;

/** The registered items (overlay-menu@1 ITEMS), in registry order: the row's name and what it does. */
export const OVERLAY_ITEMS: Record<string, { label: string; what: string }> = {
  'mic-mute': { label: 'Mute mic', what: 'Mutes your microphone only. What the phone plays is untouched.' },
  'call-record': { label: 'Record call', what: 'Records a phone call, both sides via our own capture, within the limits below.' },
  'bg-video': { label: 'Background video', what: 'Records video with sound and keeps going with the screen off.' },
  'bg-audio': { label: 'Background audio', what: 'Records what the phone plays, and your mic with it, and keeps going with the screen off.' },
};
const ITEM_IDS = Object.keys(OVERLAY_ITEMS);

/** Recorder settings group under the first segment of their path; this maps that segment to its section. */
const GROUPS: { segment: string; title: string }[] = [
  { segment: 'callRecord', title: 'Record call' },
  { segment: 'bgVideo', title: 'Background video' },
  { segment: 'bgAudio', title: 'Background audio' },
];

export type Level = 'simple' | 'basic' | 'developer' | 'administrator';
const RANK: Level[] = ['simple', 'basic', 'developer', 'administrator'];
/** A setting's level for the level toolbar. The mode, the mic tracks and the camera are everyday; the rest are Basic. */
const LEVEL_OF: Record<string, Level> = {
  items: 'simple', 'items.order': 'basic',
  'callRecord.mode': 'simple', 'bgVideo.camera': 'simple', 'bgVideo.recordMic': 'basic', 'bgAudio.micToo': 'simple',
};
const levelFor = (relPath: string): Level => LEVEL_OF[relPath] ?? 'basic';
const SETTINGS_LEVEL_KEY = 'axf.settings.level';

/** The level picked on the settings level toolbar; nothing when none is stored (then every setting shows). */
function usePickedLevel(): Level | undefined {
  const rt = useRuntime();
  const sub = useMemo(() => (fn: () => void) => rt.settings.onChange(SETTINGS_LEVEL_KEY, fn), [rt]);
  const v = useSyncExternalStore(sub, () => rt.settings.get(SETTINGS_LEVEL_KEY), () => rt.settings.get(SETTINGS_LEVEL_KEY));
  const k = typeof v === 'string' ? (v.trim().toLowerCase() as Level) : undefined;
  return k && RANK.includes(k) ? k : undefined;
}
const shownAt = (level: Level, at: Level | undefined) => !at || RANK.indexOf(level) <= RANK.indexOf(at);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const dig = (o: Record<string, unknown>, path: string): unknown => path.split('.').reduce<unknown>((a, k) => (isObj(a) ? a[k] : undefined), o);
const title = (s: string) => s.replace(/[-_]/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

/**
 * The full settings from whatever the server answered. The server already normalises (overlay-menu@1 normSettings);
 * this trusts its nested `settings`, or the flat `phoneConnect.overlayMenu.*` keys, and makes sure every registered
 * item has a row, the stored order is kept and an unknown id is kept.
 */
export function normOverlaySettings(raw: unknown): OverlayMenuSettings {
  const top = isObj(raw) ? raw : {};
  const nested = isObj(top.settings) ? top.settings : top;
  const read = (path: string) => { const flat = (isObj(top) ? top[`${KEY}.${path}`] : undefined); return flat !== undefined ? flat : dig(nested, path); };
  const items: OverlayMenuItem[] = [];
  const list = read('items');
  for (const row of (Array.isArray(list) ? list : []).slice(0, MAX_ITEMS)) {
    const id = isObj(row) ? row.id : row;
    if (typeof id !== 'string' || !id || items.some((i) => i.id === id)) continue;
    items.push({ id, shown: isObj(row) ? row.shown !== false : true });
  }
  for (const id of ITEM_IDS) if (!items.some((i) => i.id === id)) items.push({ id, shown: true });
  // Keep every nested group the server sent (callRecord, bgVideo, bgAudio …) untouched.
  const out: OverlayMenuSettings = { items };
  for (const [k, v] of Object.entries(nested)) if (k !== 'items' && isObj(v)) out[k] = v;
  return out;
}

/** One setting wrapper: its level for the level toolbar and its console-control address. */
function Setting({ relPath, level, at, children }: { relPath: string; level: Level; at: Level | undefined; children: ReactNode }) {
  if (!shownAt(level, at)) return null;
  return (
    <div className={P} data-axf-level={level} data-axf-setting={`${KEY}.${relPath}`} data-axf-target={`setting:${KEY}.${relPath}`}>
      <div data-axf-target={`setting:${SHORT}.${relPath}`}>{children}</div>
    </div>
  );
}

/** The menu's rows: a switch to show each one and, from Basic up, its place in the order. */
function ItemsEditor({ items, order, show, move }: { items: OverlayMenuItem[]; order: boolean; show: (id: string, shown: boolean) => void; move: (i: number, by: -1 | 1) => void }) {
  return (
    <div>
      {items.map((it, i) => {
        const def = OVERLAY_ITEMS[it.id];
        const name = def?.label ?? it.id;
        return (
          <div key={it.id} className={`${P}__row`} data-axf-level="simple" data-axf-setting={`${KEY}.item.${it.id}`} data-axf-target={`setting:${KEY}.item.${it.id}`}>
            <div className={`${P}__line`}>
              <div className={`${P}__name`}>
                <Switch label={name} hint={def?.what ?? 'An item this console does not know yet. It is kept as it is.'} checked={it.shown} onChange={(on) => show(it.id, on)} />
              </div>
              {!def && <Chip>{it.id}</Chip>}
              {order && (
                <span className={`${P}__line`} role="group" aria-label={`Order of ${name}`} data-axf-level="basic">
                  <IconButton icon="chevron-up" label={`Move ${name} up`} disabled={i === 0} onClick={() => move(i, -1)} />
                  <IconButton icon="chevron-down" label={`Move ${name} down`} disabled={i === items.length - 1} onClick={() => move(i, 1)} />
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
const moved = (items: OverlayMenuItem[], i: number, by: -1 | 1): OverlayMenuItem[] | null => {
  const j = i + by;
  if (j < 0 || j >= items.length) return null;
  const next = [...items];
  const [it] = next.splice(i, 1);
  if (!it) return null;
  next.splice(j, 0, it);
  return next;
};

/** What a save answered about reaching the phone. */
export interface Pushed { sent: boolean; why?: string; held?: boolean; already?: boolean }
export const pushedText = (p: Pushed | undefined): string =>
  !p ? '' : p.sent ? (p.held ? 'Sent: the phone picks it up when it next checks in.' : 'Sent to the phone.') : `Not on the phone yet: ${p.why || 'it is not reachable'}. It gets it when it connects.`;

const BUBBLE_ROUTE = 'overlay-menu/bubble';

/** Show bubble / Hide bubble on the phone: brings a hidden bubble back without force-stopping the app. */
export function BubbleSwitch() {
  const [shown, setShown] = useState<boolean | null>(null);
  const [msg, setMsg] = useState('');
  useEffect(() => { void phone<{ bubble?: boolean }>(ROUTE).then((r) => setShown(r.error ? null : r.bubble !== false)).catch(() => setShown(null)); }, []);
  const set = async (on: boolean) => {
    setShown(on); setMsg('Saving…');
    const r = await phone<{ shown?: boolean; pushed?: Pushed }>(BUBBLE_ROUTE, { shown: on }, 'PUT').catch(() => ({ error: { message: 'The console did not answer.' } }) as { error: { message: string }; shown?: boolean; pushed?: Pushed });
    if (r.error) { setShown(!on); setMsg(`Not saved: ${r.error.message}`); return; }
    setMsg(pushedText(r.pushed));
  };
  if (shown === null) return null;
  return (
    <div className={P} data-axf-level="simple" data-axf-setting={`${KEY}.bubble`} data-axf-target={`setting:${KEY}.bubble`}>
      <Switch label="Show the bubble on the phone" hint="Off hides it; on brings it back, no need to force-stop the app." checked={shown} onChange={(on) => void set(on)} />
      {msg && <span className={`${P}__meta`} role="status">{msg}</span>}
    </div>
  );
}

export function OverlayMenuSettingsPanel() {
  const rt = useRuntime();
  const [s, setS] = useState<OverlayMenuSettings | null>(null);
  const [catalog, setCatalog] = useState<Record<string, SettingDef>>({});
  const [modes, setModes] = useState<Record<string, CallRecordMode>>({});
  const [msg, setMsg] = useState('');
  const [failed, setFailed] = useState('');
  const at = usePickedLevel();

  const load = useCallback(async () => {
    const r = await phone(ROUTE);
    if (r.error) { setFailed(r.error.message); return; }
    setFailed('');
    setS(normOverlaySettings(r));
    if (isObj(r.catalog)) setCatalog(r.catalog as Record<string, SettingDef>);
    const cr = isObj(r.callRecord) && isObj((r.callRecord as Record<string, unknown>).modes) ? (r.callRecord as { modes: Record<string, CallRecordMode> }).modes : {};
    setModes(cr);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const save = async (next: OverlayMenuSettings) => {
    setS(next); setMsg('Saving…');
    const r = await phone(ROUTE, next, 'PUT');
    if (r.error) { setMsg(''); setFailed(`Not saved: ${r.error.message}`); await load(); return; }
    setFailed(''); setMsg(`Saved. ${pushedText((r as { pushed?: Pushed }).pushed)}`.trim()); setS(normOverlaySettings(isObj(r.settings) || Array.isArray(r.items) ? r : next));
  };

  if (!s) return failed ? <Note tone="warning">The overlay menu settings did not load: {failed}</Note> : <p className={`${P}__muted`}>Loading…</p>;

  const move = (i: number, by: -1 | 1) => { const items = moved(s.items, i, by); if (items) void save({ ...s, items }); };
  const show = (id: string, shown: boolean) => void save({ ...s, items: s.items.map((it) => (it.id === id ? { ...it, shown } : it)) });
  // Write one recorder value at its path, keeping the rest of its group.
  const setValue = (path: string, value: unknown) => {
    const [group, name] = path.split('.');
    if (!group || !name) return;
    const cur = isObj(s[group]) ? (s[group] as Record<string, unknown>) : {};
    void save({ ...s, [group]: { ...cur, [name]: value } });
  };
  const order = shownAt('basic', at);

  // Each recorder's settings, grouped by the first path segment, in catalog order.
  const rowsFor = (segment: string) => Object.entries(catalog).filter(([, d]) => d.type !== 'items' && d.path.split('.')[0] === segment);

  const control = (key: string, def: SettingDef) => {
    const rel = key.slice(KEY.length + 1); // e.g. bgVideo.fps
    const value = dig(s, def.path);
    const level = levelFor(rel);
    if (def.type === 'boolean') {
      return (
        <Setting key={key} relPath={rel} level={level} at={at}>
          <Switch label={def.label} checked={value === true} onChange={(on) => setValue(def.path, on)} />
        </Setting>
      );
    }
    const options = (def.values ?? []).map((v) => ({ value: v, label: title(v) }));
    return (
      <Setting key={key} relPath={rel} level={level} at={at}>
        <SelectField className={`${P}__field`} label={def.label} value={typeof value === 'string' ? value : String(def.default ?? '')} options={options}
          onChange={(v) => setValue(def.path, v)} />
      </Setting>
    );
  };

  return (
    <div className={P} data-axf-target="section:phone-connect.overlay-menu">
      <p className={`${P}__muted`}>Pressing the overlay on the phone drops down this menu. Every recorder runs with a visible notification and a Stop button, also with the screen off, and its files land in Media Drop.</p>
      <div className={`${P}__line`}>
        <Button id="overlay.settings.open" size="sm" icon="sliders" title="The overlay's look, colors, position, animations and behavior. Holding the overlay opens the same." onClick={() => rt.openDialog(OVERLAY_SETTINGS_DIALOG)}>Overlay settings</Button>
        <span className={`${P}__meta`}>Hold the overlay to open them: its look, colors, position, animations and behavior.</span>
      </div>
      <BubbleSwitch />

      <Setting relPath="items" level="simple" at={at}>
        <Section title="Menu items">
          <ItemsEditor items={s.items} order={order} show={show} move={move} />
        </Section>
      </Setting>

      {GROUPS.map(({ segment, title: sectionTitle }) => {
        const rows = rowsFor(segment);
        if (!rows.length) return null;
        const anyShown = rows.some(([, d]) => shownAt(levelFor(d.path), at));
        if (!anyShown) return null;
        const mode = segment === 'callRecord' && typeof dig(s, 'callRecord.mode') === 'string' ? modes[dig(s, 'callRecord.mode') as string] : undefined;
        return (
          <Section key={segment} title={sectionTitle}>
            <div className={`${P}__line`}>{rows.map(([key, def]) => control(key, def))}</div>
            {mode && (
              <>
                <Note tone="info"><b>Records:</b> {mode.records}</Note>
                <Note tone="warning"><b>Cannot:</b> {mode.cannot}</Note>
                <p className={`${P}__meta`}>Record call captures both sides with our own helper on the phone — no Cube ACR, no Samsung recorder, no tone to the other side — and the file lands in Media Drop.</p>
              </>
            )}
          </Section>
        );
      })}

      {failed && <Note tone="warning">{failed}</Note>}
      {msg && <span className={`${P}__meta`} role="status">{msg}</span>}
    </div>
  );
}

/* ---------------- Overlay settings: the overlay's own look and feel (overlay-look@1) ---------------- */

export const OVERLAY_SETTINGS_DIALOG = 'phone-connect.overlay-settings';
const LOOK_ROUTE = 'overlay-menu/look';
const SAVE_MS = 150; // a slider being dragged saves once it rests; the overlay follows every step at once

export interface LookDef {
  key: string; path: string; group: string; type: 'enum' | 'boolean' | 'number' | 'color' | 'word'; label: string; hint?: string; level: Level; default: unknown;
  values?: string[]; tokens?: string[]; min?: number; max?: number; step?: number; unit?: string;
}
export interface LookPreset { id: string; label: string; scope: 'all' | 'colors'; builtin: boolean; values: Record<string, unknown> }
export interface LookAnswer {
  prefix: string; flat: Record<string, unknown>; catalog: Record<string, LookDef>; groups: { id: string; label: string; icon: string }[];
  presets: LookPreset[]; preset: string;
  /** What the paired phone said it cannot draw natively yet, by `group.name`. */
  phone?: { paired: boolean; notYet: string[]; reportedAt: string };
  /** Whether the last save reached the phone. */
  pushed?: Pushed;
}
export interface LookState { look: LookAnswer | null; error: string; saving: boolean }

const HEX = /^#[0-9a-f]{6}$/i;
/** A colour setting's value as CSS: a theme colour by its token (it follows the theme, light and dark), or his own. */
export const colorCss = (v: unknown): string => (typeof v === 'string' && HEX.test(v) ? v : `var(--fx-${typeof v === 'string' && /^[a-z][a-z-]*$/.test(v) ? v : 'accent'})`);
/** One overlay setting by `group.name`: the saved value, else its default. */
export function lookValue(look: LookAnswer | null, rel: string): unknown {
  const key = `${look?.prefix ?? 'phoneConnect.overlay'}.${rel}`;
  const v = look?.flat[key];
  return v !== undefined ? v : look?.catalog[key]?.default;
}
/** The settings that are not on their default, by `group.name`. */
export const lookChanged = (look: LookAnswer): string[] => Object.values(look.catalog).filter((d) => look.flat[d.key] !== undefined && look.flat[d.key] !== d.default).map((d) => d.path);

type LookReply = LookAnswer & { ok?: boolean; error?: { message: string } };
let lookState: LookState = { look: null, error: '', saving: false };
const lookSubs = new Set<() => void>();
const emit = (next: Partial<LookState>) => { lookState = { ...lookState, ...next }; lookSubs.forEach((fn) => fn()); };
let pending: Record<string, unknown> = {};
let timer: ReturnType<typeof setTimeout> | undefined;
const failedCall = (): LookReply => ({ error: { message: 'The console did not answer.' } }) as LookReply;
const call = (path: string, body?: unknown, method?: string) => phone<LookAnswer>(path, body, method).catch(failedCall) as Promise<LookReply>;
const take = (r: LookReply): boolean => {
  if (r.error || !r.catalog) { emit({ error: r.error?.message ?? 'The overlay settings did not load.', saving: false }); return false; }
  emit({ look: r, error: '', saving: false });
  return true;
};

/** The overlay's settings as the console holds them: one store for the dialog and the overlay's preview. */
export const overlayLook = {
  subscribe: (fn: () => void) => { lookSubs.add(fn); return () => { lookSubs.delete(fn); }; },
  get: (): LookState => lookState,
  /** Read them again (a change by voice, MCP or the phone shows too). Left alone while a change of his is on its way. */
  async load(): Promise<void> { if (!timer && !lookState.saving) take(await call(LOOK_ROUTE)); },
  /** Change one setting: the overlay follows at once, the save goes out when the control rests. */
  set(rel: string, value: unknown): void {
    const look = lookState.look;
    if (look) emit({ look: { ...look, flat: { ...look.flat, [`${look.prefix}.${rel}`]: value }, preset: '' }, saving: true, error: '' });
    pending[rel] = value;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void overlayLook.flush(), SAVE_MS);
  },
  async flush(): Promise<void> {
    if (timer) clearTimeout(timer);
    timer = undefined;
    const patch = pending;
    pending = {};
    if (!Object.keys(patch).length) return;
    const r = await call(LOOK_ROUTE, patch, 'PUT');
    if (Object.keys(pending).length) return; // a newer change is on its way: its answer is the one to show
    if (!take(r)) { const why = lookState.error; take(await call(LOOK_ROUTE)); emit({ error: `Not saved: ${why}` }); }
  },
  /** One call that answers with the settings as they are after it (reset, a preset). */
  async run(path: string, body: unknown = {}): Promise<boolean> {
    await overlayLook.flush();
    emit({ saving: true });
    return take(await call(`${LOOK_ROUTE}/${path}`, body));
  },
  reset: (group = '') => overlayLook.run('reset', group ? { group } : {}),
  savePreset: (name: string) => overlayLook.run('presets', { name }),
  applyPreset: (id: string) => overlayLook.run(`presets/${encodeURIComponent(id)}/apply`),
  deletePreset: (id: string) => overlayLook.run(`presets/${encodeURIComponent(id)}/delete`),
};

/** The overlay's settings, loaded on first use and live after every change. */
export function useOverlayLook(): LookState {
  const st = useSyncExternalStore(overlayLook.subscribe, overlayLook.get, overlayLook.get);
  useEffect(() => { if (!overlayLook.get().look) void overlayLook.load(); }, []);
  return st;
}

const words = (s: string) => title(s.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase());

/** A colour: one of the theme's colours (it follows light and dark), or one of his own. */
function LookColor({ def, value, set }: { def: LookDef; value: string; set: (v: string) => void }) {
  const custom = HEX.test(value);
  const [draft, setDraft] = useState(custom ? value : '');
  useEffect(() => { if (HEX.test(value)) setDraft(value); }, [value]);
  const options = [...(def.tokens ?? []).map((t) => ({ value: t, label: `Theme: ${words(t)}` })), { value: 'custom', label: 'My own colour…' }];
  return (
    <div className={`${P}__line`}>
      <SelectField className={`${P}__field`} label={def.label} hint={def.hint || undefined} value={custom || draft === 'custom' ? 'custom' : value} options={options}
        onChange={(v) => { if (v === 'custom') setDraft(HEX.test(draft) ? draft : 'custom'); else { setDraft(''); set(v); } }} />
      {(custom || draft !== '') && (
        <ColorField className={`${P}__field`} label={`${def.label}: my own`} value={draft === 'custom' ? '' : draft} hint="A colour as #rrggbb. It stays the same in light and dark."
          error={draft !== 'custom' && draft !== '' && !HEX.test(draft) ? 'Six hex digits, like the picker gives.' : undefined}
          onChange={(v) => { setDraft(v); if (HEX.test(v)) set(v); }} />
      )}
    </div>
  );
}

/** A short id typed by hand (the skin): saved when it is left, or on Enter. */
function LookWord({ def, value, set }: { def: LookDef; value: string; set: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const ok = /^[a-z0-9][a-z0-9._-]{0,63}$/.test(draft);
  const commit = () => { if (ok && draft !== value) set(draft); };
  return (
    <div onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); }}>
      <TextField mono label={def.label} hint={def.hint || undefined} value={draft} error={ok ? undefined : 'Letters, digits, dot, dash and underscore.'} onChange={setDraft} />
    </div>
  );
}

function LookControl({ def, look, at }: { def: LookDef; look: LookAnswer; at: Level | undefined }) {
  if (!shownAt(def.level, at)) return null;
  const value = lookValue(look, def.path);
  const set = (v: unknown) => overlayLook.set(def.path, v);
  let control: ReactNode;
  if (def.type === 'boolean') control = <Switch label={def.label} hint={def.hint || undefined} checked={value === true} onChange={set} />;
  else if (def.type === 'number') control = <Slider label={def.label} value={typeof value === 'number' ? value : Number(def.default)} min={def.min} max={def.max} step={def.step} unit={def.unit} onChange={set} />;
  else if (def.type === 'color') control = <LookColor def={def} value={String(value ?? '')} set={set} />;
  else if (def.type === 'word') control = <LookWord def={def} value={String(value ?? '')} set={set} />;
  else control = <SelectField label={def.label} hint={def.hint || undefined} value={String(value ?? '')} options={(def.values ?? []).map((v) => ({ value: v, label: words(v) }))} onChange={set} />;
  const notYet = look.phone?.notYet.includes(def.path);
  return (
    <div className={`${OV}__setting`} data-kind={def.type} data-axf-level={def.level} data-axf-setting={def.key} data-axf-target={`setting:${def.key}`} data-changed={value !== def.default}>
      {control}
      {notYet && <span className={`${P}__meta`}>This phone cannot draw this one yet: the console's preview shows it.</span>}
    </div>
  );
}

/** Which quick tools the drop-down shows and their order: the menu's own item list (phoneConnect.overlayMenu.items). */
function QuickTools({ at }: { at: Level | undefined }) {
  const [items, setItems] = useState<OverlayMenuItem[] | null>(null);
  const [failed, setFailed] = useState('');
  useEffect(() => { void phone(ROUTE).then((r) => { if (r.error) setFailed(r.error.message); else setItems(normOverlaySettings(r).items); }).catch(() => setFailed('The console did not answer.')); }, []);
  const save = async (next: OverlayMenuItem[]) => {
    setItems(next);
    const r = await phone(ROUTE, { items: next }, 'PUT').catch(() => ({ error: { message: 'The console did not answer.' } }) as Awaited<ReturnType<typeof phone>>);
    setFailed(r.error ? `Not saved: ${r.error.message}` : '');
    if (!r.error) setItems(normOverlaySettings(r).items);
  };
  if (!items) return failed ? <Note tone="warning">{failed}</Note> : null;
  return (
    <div data-axf-level="simple" data-axf-setting={`${KEY}.items`} data-axf-target={`setting:${KEY}.items`}>
      <Section title="Quick tools in the drop-down">
        <p className={`${P}__meta`}>Notifications stays at the top; its switch is above. The rest show in this order.</p>
        <ItemsEditor items={items} order={shownAt('basic', at)} show={(id, shown) => void save(items.map((it) => (it.id === id ? { ...it, shown } : it)))}
          move={(i, by) => { const next = moved(items, i, by); if (next) void save(next); }} />
        {failed && <Note tone="warning">{failed}</Note>}
      </Section>
    </div>
  );
}

/** The Overlay settings dialog: what holding the overlay opens. */
export function OverlayLookDialog() {
  const rt = useRuntime();
  const { look, error, saving } = useOverlayLook();
  const at = usePickedLevel();
  const [name, setName] = useState('');
  useEffect(() => { void overlayLook.load(); }, []);
  if (!look) return error ? <Note tone="warning">The overlay settings did not load: {error}</Note> : <p className={`${P}__muted`}>Loading…</p>;

  const changed = lookChanged(look);
  const loaded = look.presets.find((p) => p.id === look.preset);
  const presetOptions = look.presets.map((p) => ({ value: p.id, label: `${p.label}${p.scope === 'colors' ? ' (colors only)' : ''}${p.builtin ? '' : ' (saved)'}` }));
  const savePreset = async () => { if (name.trim() && await overlayLook.savePreset(name.trim())) setName(''); };

  return (
    <div className={`${P} ${OV}__dialog`} data-axf-target="section:phone-connect.overlay-settings">
      <div className={`${P}__line`}>
        <Segmented<Level> size="sm" label="Level" value={at ?? 'administrator'} options={SETTINGS_LEVELS.map((l) => ({ value: l as Level, label: SETTINGS_LEVEL_LABEL[l] }))} onChange={(l) => rt.settings.set(SETTINGS_LEVEL_KEY, l)} />
        <span className={`${P}__meta`} role="status">{saving ? 'Saving…' : `${changed.length} changed from the default. ${pushedText(look.pushed) || 'Every change goes to the phone.'}`}</span>
      </div>
      <BubbleSwitch />
      {error && <Note tone="warning">{error}</Note>}

      <div data-axf-target="section:phone-connect.overlay.presets">
        <Container title="Presets" icon="star" collapsible>
          <div className={`${P}__line`}>
            <div data-axf-setting="phoneConnect.overlay.preset" data-axf-target="setting:phoneConnect.overlay.preset" className={`${P}__field`}>
              <SelectField label="Preset" hint="A whole look, or only the colors. Loading one replaces what it covers." value={look.preset} empty="My own mix" options={presetOptions}
                onChange={(id) => { if (id) void overlayLook.applyPreset(id); }} />
            </div>
            <TextField className={`${P}__field`} label="Save this look as" placeholder="A name" value={name} onChange={setName} />
          </div>
          <div className={`${P}__line`} role="group" aria-label="Preset actions">
            <Button id="overlay.settings.preset.save" size="sm" tone="primary" icon="save" disabled={!name.trim()} onClick={() => void savePreset()}>Save preset</Button>
            <Button id="overlay.settings.preset.delete" size="sm" tone="quiet" icon="trash" disabled={!loaded || loaded.builtin}
              confirm={`Delete the preset "${loaded?.label ?? ''}"? The overlay keeps its look.`} onClick={() => { if (loaded) void overlayLook.deletePreset(loaded.id); }}>Delete preset</Button>
            <Button id="overlay.settings.reset" size="sm" tone="danger" icon="undo" disabled={!changed.length}
              confirm="Reset every overlay setting to its default? Saved presets stay." onClick={() => void overlayLook.reset()}>Reset to default</Button>
          </div>
        </Container>
      </div>

      {look.groups.map((g, i) => {
        const defs = Object.values(look.catalog).filter((d) => d.group === g.id);
        const shown = defs.filter((d) => shownAt(d.level, at));
        if (!shown.length) return null;
        const n = defs.filter((d) => changed.includes(d.path)).length;
        return (
          <div key={g.id} data-axf-target={`section:phone-connect.overlay.${g.id}`}>
            <Container title={g.label} icon={g.icon} collapsible defaultOpen={i === 0} actions={(
              <>
                {n > 0 && <Chip tone="accent">{n} changed</Chip>}
                <Button id={`overlay.settings.reset.${g.id}`} size="sm" tone="quiet" icon="undo" disabled={!n} title={`Reset ${g.label} to default`}
                  confirm={`Reset the ${g.label} settings to their defaults?`} onClick={() => void overlayLook.reset(g.id)}>Reset</Button>
              </>
            )}>
              <div className={`${OV}__settings`}>{shown.map((d) => <LookControl key={d.key} def={d} look={look} at={at} />)}</div>
              {g.id === 'behavior' && <QuickTools at={at} />}
              {shown.length < defs.length && <p className={`${P}__meta`}>{defs.length - shown.length} more at a higher level.</p>}
            </Container>
          </div>
        );
      })}
    </div>
  );
}
