/**
 * Settings → Plugins → Phone Connect: pair a phone (one-time code), the paired phones (presence, watch, url policy,
 * revoke / forget: the owner's taps), per-feature switches, and the recent commands. Every value comes from the server
 * (GET status / devices / settings / commands); every button calls the same route as MCP phone_connect_* and `axf phone`.
 * Each paired phone shows its app version against the current one; an older one is warned about with a Send install link
 * button (the open-url route, the console's Apps page).
 * A phone whose key the console refused shows as "disconnected" with a Re-pair button (status.link, server/service.py).
 * Sign-in (2.0): each phone says how it signs in (through axHub, or with a device key); Features holds "How a phone signs
 * in" (`setting:phone-connect.signIn`), where the records are, and the sites the phone is connected to.
 * Addresses (console-control@1): the tab row `tab-group:phone-connect.tabs`, rows `row:device/<id>` and `row:command/<id>`,
 * switches `setting:phone-connect.feature.<name>`; buttons register themselves through the framework Button.
 * The section 'Overlay menu' (the phone overlay's drop-down, overlay-menu@1) is its own panel: OverlayMenuSettings.tsx.
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Chip, Container, Note, Section, SelectField, Switch, TabGroup, TextField } from '@console/axf/react';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { FOLDER, phone, type Device, type Feature, type SignInMode, type Status } from './client';
import { OverlayMenuSettingsPanel } from './OverlayMenuSettings';
import './phone-connect.css';

const P = 'axp-phone';
const POLL_MS = 5000;
type Tab = 'pair' | 'phones' | 'features' | 'activity'; // axf-not-plugin:activity (a tab of this panel)
interface Cmd { id: string; command: string; status: string; at: string; from: { kind: string; who: string; via?: string }; result: { ok: boolean; error?: { code: string; message: string } } | null }

const when = (iso: string) => (iso ? new Date(iso).toLocaleString() : 'never');
const tone = (d: Device): 'success' | 'warning' | 'danger' | undefined => (d.state === 'revoked' ? 'danger' : d.online ? 'success' : d.state === 'paired' ? 'warning' : undefined);

export function useStatus(): { st: Status | null; err: string; reload: () => Promise<void> } {
  const [st, setSt] = useState<Status | null>(null);
  const [err, setErr] = useState('');
  const reload = useCallback(async () => {
    const r = await phone<Status>('status');
    if (r.error) setErr(r.error.message); else { setSt(r); setErr(''); }
  }, []);
  useEffect(() => {
    void reload();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void reload(); }, POLL_MS);
    return () => clearInterval(t);
  }, [reload]);
  return { st, err, reload };
}

function PairPane({ st, reload }: { st: Status | null; reload: () => Promise<void> }) {
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const p = st?.pairing ?? null;
  const run = async (path: string) => {
    setBusy(true);
    const r = await phone(path, {});
    setMsg(r.error ? r.error.message : '');
    setBusy(false);
    await reload();
  };
  return (
    <div className={P}>
      <p className={`${P}__muted`}>Pair the Phone Connect app: tap New code, then type the code in the app. The app claims it with your own axHub sign-in, so no session can pair a phone for you.</p>
      {p ? (
        <div className={P} data-axf-target="row:pairing/current">
          <div className={`${P}__code`} aria-label="Pairing code">{p.code}</div>
          <p className={`${P}__muted`}>Valid for {Math.max(0, Math.ceil(p.secondsLeft / 60))} more min, once.</p>
          <div className={`${P}__line`}>
            <Button icon="refresh" busy={busy} onClick={() => void run('pair/start')}>New code</Button>
            <Button tone="ghost" icon="x" busy={busy} onClick={() => void run('pair/cancel')}>Cancel code</Button>
            <Button tone="ghost" icon="copy" onClick={() => void navigator.clipboard?.writeText(p.code)}>Copy code</Button>
          </div>
        </div>
      ) : (
        <div className={`${P}__line`}>
          <Button tone="primary" icon="smartphone" busy={busy} onClick={() => void run('pair/start')}>New code</Button>
        </div>
      )}
      {msg && <Note tone="warning">{msg}</Note>}
    </div>
  );
}

/** A phone as the server shows it: its app version next to the current one (server/service.py `app_release`). */
type PhoneRow = Device & { appLatest?: string; appOutdated?: boolean };
interface AppRelease { version: string; published: string; ready: boolean; url: string; where: string }

function DeviceRow({ d, app, reload }: { d: PhoneRow; app: AppRelease | null; reload: () => Promise<void> }) {
  const [msg, setMsg] = useState('');
  const [sending, setSending] = useState(false);
  const sendLink = async () => {
    if (!app) return;
    setSending(true);
    const r = await phone<{ message?: string }>('open-url', { url: app.url, deviceId: d.deviceId });
    setSending(false);
    setMsg(r.error ? r.error.message : `Install link sent. ${r.message ?? ''}`);
  };
  const [allow, setAllow] = useState(d.urlPolicy.allowlist.join(', '));
  const act = async (path: string, body: unknown = {}) => {
    const r = await phone(`devices/${encodeURIComponent(d.deviceId)}/${path}`, body);
    setMsg(r.error ? r.error.message : '');
    await reload();
  };
  const rec = d.capabilityState['recorder@1'] as { running?: boolean; session?: string } | undefined;
  return (
    <div className={`${P}__row`} data-axf-target={`row:device/${d.deviceId}`}>
      <div className={`${P}__line`}>
        <b className={`${P}__name`}>{d.name}</b>
        <Chip tone={tone(d)}>{d.presence}</Chip>
        {rec?.running && <Chip tone="accent">recording</Chip>}
        {d.state === 'paired' && d.signIn && (d.signIn.kind === 'axhub'
          ? <Chip tone="success">axHub sign-in · {d.signIn.user}</Chip>
          : <Chip>device key</Chip>)}
        {d.state === 'paired' && d.appLatest && (d.appOutdated
          ? <Chip tone="warning">app {d.appVersion || '?'} · update to {d.appLatest}</Chip>
          : <Chip tone="success">app {d.appVersion} · up to date</Chip>)}
      </div>
      {d.state === 'paired' && d.appOutdated && app && (
        <Note tone="warning">
          This phone runs Phone Connect {d.appVersion || 'an unknown version'}; the current one is {app.version}.{' '}
          {app.ready
            ? `Get it from ${app.where} and install it over the old one; it keeps its pairing.`
            : `${app.version} is not on the console's Apps page yet (it lands with the next green build of main); the phone gets the install link by itself when it is.`}
        </Note>
      )}
      {d.state === 'paired' && d.appOutdated && app?.ready && (
        <div className={`${P}__line`}>
          <Button size="sm" tone="primary" icon="download" busy={sending} disabled={!d.online} onClick={() => void sendLink()}>Send install link</Button>
        </div>
      )}
      <div className={`${P}__meta`}>{d.deviceId} · app {d.appVersion || '?'} · paired {when(d.pairedAt)} · last seen {when(d.lastSeenAt)}{d.token ? ` · token ${d.token.prefix}…` : ''}</div>
      {d.state === 'paired' && (
        <>
          <div className={`${P}__line`}>
            <Switch label="Watch (keep the link open)" checked={d.watch.on} onChange={(on) => void act('settings', { watch: { on } })} />
            <Switch label="Ring on new approvals" checked={d.watch.ring} onChange={(ring) => void act('settings', { watch: { ring } })} />
          </div>
          <div className={`${P}__line`}>
            <SelectField className={`${P}__field`} label="Pages it may open" value={d.urlPolicy.mode}
              options={[{ value: 'own', label: 'Only my own sites (amberxai.com)' }, { value: 'allowlist', label: 'My own sites + these' }, { value: 'any', label: 'Any https site' }]}
              onChange={(mode) => void act('settings', { urlPolicy: { mode } })} />
            {d.urlPolicy.mode === 'allowlist' && (
              <TextField className={`${P}__field`} label="Sites (comma separated)" value={allow} onChange={setAllow}
                hint="Host names, e.g. github.com" />
            )}
            {d.urlPolicy.mode === 'allowlist' && (
              <Button size="sm" onClick={() => void act('settings', { urlPolicy: { allowlist: allow.split(',').map((h) => h.trim().toLowerCase()).filter(Boolean) } })}>Save sites</Button>
            )}
          </div>
        </>
      )}
      <div className={`${P}__line`}>
        {d.state === 'paired' && <Button size="sm" tone="danger" icon="x" confirm={`Revoke ${d.name}? Its token stops working at once; pair it again with a new code.`} onClick={() => void act('revoke')}>Revoke</Button>}
        <Button size="sm" tone="ghost" icon="trash" confirm={`Forget ${d.name}? Its record goes; the app has to pair again.`} onClick={() => void act('forget')}>Forget</Button>
      </div>
      {msg && <Note tone="warning">{msg}</Note>}
    </div>
  );
}

function PhonesPane({ app, reload }: { app: AppRelease | null; reload: () => Promise<void> }) {
  const [list, setList] = useState<PhoneRow[] | null>(null);
  const load = useCallback(async () => { const r = await phone<{ devices: PhoneRow[] }>('devices'); setList(r.devices ?? []); await reload(); }, [reload]);
  useEffect(() => { void load(); const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, POLL_MS); return () => clearInterval(t); }, [load]);
  if (!list) return <p className={`${P}__muted`}>Loading…</p>;
  if (!list.length) return <p className={`${P}__muted`}>No phone is paired yet. Open Pair for a code.</p>;
  return <div>{list.map((d) => <DeviceRow key={d.deviceId} d={d} app={app} reload={load} />)}</div>;
}

/** The console's axHub owner sign-in as the server tells it: set or not, as whom, from where. Never the password. */
interface HubSignInState { set: boolean; user: string; source: '' | 'settings' | 'env'; canSave: boolean }
type FeatureSettings = { features: Record<string, boolean>; catalog: Record<string, Feature>; layout?: string; signIn?: SignInMode; hubSignIn?: HubSignInState };
const layoutOf = (s: FeatureSettings) => s.layout ?? 'tabs';

/**
 * The console's axHub owner sign-in: what the approvals watcher reads the hub with, so approvals waiting on axHub reach
 * the phone with no console open. Typed here by Brett only (the server takes it from his signed-in browser, never a
 * session); it goes to the console's credential store and is never sent back: only whether it is set, and as whom.
 */
function HubSignIn({ value, reload }: { value?: HubSignInState; reload: () => Promise<void> }) {
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const send = async (what: 'save' | 'clear') => {
    setBusy(what);
    const r = await phone<{ hubSignIn?: HubSignInState & { message?: string } }>('settings', { hubSignIn: what === 'clear' ? { clear: true } : { user, password } });
    setBusy('');
    setPassword('');
    setMsg(r.error ? { text: r.error.message, ok: false } : { text: r.hubSignIn?.message ?? 'Saved.', ok: true });
    if (!r.error) setUser('');
    await reload();
  };
  return (
    <div className={P}>
      <h3 className="fx-eyebrow">axHub sign-in</h3>
      <div className={`${P}__line`}>
        <Chip tone={value?.set ? 'success' : 'warning'}>{value?.set ? `Signed in as ${value.user}` : 'Not set'}</Chip>
        {value?.set && value.source === 'env' ? <span className={`${P}__muted`}>From the console's own env file.</span> : null}
      </div>
      <p className={`${P}__muted`}>The console reads what waits on axHub with this axHub admin account, so approvals and veto countdowns pop on your phone with no console open. Only you can set it, here; it is kept in the console's credential store and never shown again.</p>
      {value?.canSave === false ? <Note tone="warning">This console has no credential store, so it can't be saved here.</Note> : (
        <>
          <TextField className={`${P}__field`} label="axHub user" value={user} onChange={setUser} autoComplete="username" name="axhub-relay-user" placeholder={value?.set ? value.user : 'an axHub admin account'} />
          <TextField className={`${P}__field`} label="Password" type="password" value={password} onChange={setPassword} autoComplete="current-password" name="axhub-relay-password" />
          <div className={`${P}__line`}>
            <Button tone="primary" icon="check" busy={busy === 'save'} disabled={!!busy || !user.trim() || !password} onClick={() => void send('save')}>Save sign-in</Button>
            {value?.set && value.source === 'settings' ? (
              <Button tone="ghost" icon="x" busy={busy === 'clear'} disabled={!!busy} confirm="Remove the console's axHub sign-in? New approvals stop reaching the phone." onClick={() => void send('clear')}>Remove</Button>
            ) : null}
          </div>
        </>
      )}
      {msg ? <Note tone={msg.ok ? 'success' : 'warning'}>{msg.text}</Note> : null}
    </div>
  );
}

/**
 * How a phone signs in (server/axhub_auth.py): through axHub, so the phone keeps no key and no data, or also with the
 * device key an older app was paired with. Below it: where the records are, and every site the phone is connected to.
 */
function PhoneSignInBlock({ mode, st, onMode }: { mode: SignInMode; st: Status | null; onMode: (m: SignInMode) => Promise<void> }) {
  const si = st?.signIn;
  return (
    <div className={P}>
      <h3 className="fx-eyebrow">Phone sign-in</h3>
      <div className={`${P}__line`}>
        <Chip tone={si?.phone?.kind === 'axhub' ? 'success' : si?.phone ? 'warning' : undefined}>
          {si?.phone?.kind === 'axhub' ? `Signed in through axHub as ${si.phone.user}` : si?.phone ? 'This phone still uses a device key' : 'No phone paired'}
        </Chip>
        {st?.storage ? <Chip tone={st.storage.onAxHub ? 'success' : undefined}>{st.storage.onAxHub ? 'Records on axHub' : 'Records moving to axHub'}</Chip> : null}
      </div>
      <div data-axf-target="setting:phone-connect.signIn">
        <SelectField label="How a phone signs in" value={mode}
          hint="Through axHub, the phone keeps no key and no data: your axHub sign-in is its proof, and signing out on axHub ends the link."
          options={[{ value: 'either', label: 'axHub sign-in, or the device key of an older app' }, { value: 'axhub', label: 'axHub sign-in only (device keys stop working)' }]}
          onChange={(m) => void onMode(m as SignInMode)} />
      </div>
      {st?.storage ? <p className={`${P}__muted`}>{st.storage.message}</p> : null}
      {st?.sites?.length ? (
        <div className={`${P}__line`} data-axf-target="row:phone-connect/sites">
          <span className={`${P}__muted`}>Connected to</span>
          {st.sites.map((s) => <Chip key={s.id}>{s.title}</Chip>)}
        </div>
      ) : null}
    </div>
  );
}

function FeaturesPane({ st }: { st: Status | null }) {
  const [s, setS] = useState<FeatureSettings | null>(null);
  const watcher = st?.approvals;
  const load = useCallback(async () => { const r = await phone<FeatureSettings>('settings'); if (!r.error) setS(r); }, []);
  useEffect(() => { void load(); }, [load]);
  if (!s) return <p className={`${P}__muted`}>Loading…</p>;
  return (
    <div className={P}>
      {Object.entries(s.catalog).map(([k, f]) => (
        <div key={k} data-axf-target={`setting:phone-connect.feature.${k}`}>
          <Switch label={f.label} hint={f.description} checked={s.features[k] !== false}
            onChange={async (on) => { await phone('settings', { features: { [k]: on } }); await load(); }} />
        </div>
      ))}
      <div data-axf-target="setting:phone-connect.layout">
        <SelectField label="Layout of this tab" value={layoutOf(s)} options={[{ value: 'tabs', label: 'Tabs' }, { value: 'stacked', label: 'One page' }, { value: 'split', label: 'Phone on top, the rest in tabs' }]}
          onChange={async (layout) => { await phone('settings', { layout }); await load(); }} />
      </div>
      {s.features.approval !== false && watcher && !watcher.ok && <Note tone="warning">New approvals are not reaching the phone: {watcher.message}</Note>}
      <PhoneSignInBlock mode={s.signIn ?? 'either'} st={st} onMode={async (signIn) => { await phone('settings', { signIn }); await load(); }} />
      <HubSignIn value={s.hubSignIn} reload={load} />
      <p className={`${P}__muted`}>New axHub approvals and veto countdowns pop up on the phone with Approve and Deny, also while no console is open. Approve and Deny are never commands: an approval on the phone is decided only by your tap there.</p>
    </div>
  );
}

function ActivityPane() {
  const [list, setList] = useState<Cmd[] | null>(null);
  const load = useCallback(async () => { const r = await phone<{ commands: Cmd[] }>('commands?limit=30'); setList(r.commands ?? []); }, []);
  useEffect(() => { void load(); const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, POLL_MS); return () => clearInterval(t); }, [load]);
  if (!list) return <p className={`${P}__muted`}>Loading…</p>;
  if (!list.length) return <p className={`${P}__muted`}>Nothing sent to the phone yet.</p>;
  return (
    <div>
      {list.map((c) => (
        <div key={c.id} className={`${P}__row`} data-axf-target={`row:command/${c.id}`}>
          <div className={`${P}__line`}>
            <b className={`${P}__name`}>{c.command}</b>
            <Chip tone={c.status === 'done' ? 'success' : c.status === 'failed' ? 'danger' : undefined}>{c.status}</Chip>
          </div>
          <div className={`${P}__meta`}>{when(c.at)} · from {c.from.who} ({c.from.via ?? c.from.kind}){c.result?.error ? ` · ${c.result.error.message}` : ''}</div>
        </div>
      ))}
    </div>
  );
}

/** Deep links (console actions phone.tab / phone.device, console_show row:device/<id>): which tab, which row to show. */
const SHOW_EVENT = 'axp-phone:show';
let pending: { tab: Tab; device?: string } | null = null;
export const TABS: Tab[] = ['pair', 'phones', 'features', 'activity']; // axf-not-plugin:activity
export function showInPanel(tab: Tab, device?: string): void {
  pending = { tab, device };
  globalThis.dispatchEvent(new CustomEvent(SHOW_EVENT));
}

type Layout = 'tabs' | 'stacked' | 'split';
const PANES: Record<Tab, string> = { pair: 'Pair a phone', phones: 'Phones', features: 'Features', activity: 'Activity' };

export function PhoneConnectPanel() {
  const { st, err, reload } = useStatus();
  const [layout, setLayout] = useState<Layout>('tabs');
  useEffect(() => { void phone<{ layout?: Layout }>('settings').then((r) => { if (r.layout) setLayout(r.layout); }); }, []);
  const [tab, setTab] = useState<Tab>(pending?.tab ?? 'pair');
  const [focus, setFocus] = useState(pending?.device ?? '');
  useEffect(() => {
    const take = () => { if (pending) { setTab(pending.tab); setFocus(pending.device ?? ''); pending = null; } };
    take();
    globalThis.addEventListener(SHOW_EVENT, take);
    return () => globalThis.removeEventListener(SHOW_EVENT, take);
  }, []);
  const pane = (t: Tab) => (t === 'pair' ? <PairPane st={st} reload={reload} /> : t === 'phones' ? <PhonesPane app={(st as (Status & { app?: AppRelease }) | null)?.app ?? null} reload={reload} /> : t === 'features' ? <FeaturesPane st={st} /> : <ActivityPane />);
  const link = st?.link;
  const [repairing, setRepairing] = useState(false);
  // "tap to re-pair": a fresh code, shown on the Pair tab; the phone's own screen says the same and waits for it
  const repair = async () => { setRepairing(true); await phone('pair/start', {}); await reload(); setTab('pair'); setRepairing(false); };
  useEffect(() => {
    if (!focus) return;
    const t = setTimeout(() => document.querySelector(`[data-axf-target="row:device/${CSS.escape(focus)}"]`)?.scrollIntoView({ block: 'center' }), 300);
    return () => clearTimeout(t);
  }, [focus, tab]);
  return (
    <div className={P}>
      <div className={`${P}__line`}>
        <b className={`${P}__name`}>{st?.device ? st.device.name : 'No phone paired'}</b>
        <Chip tone={link?.state === 'disconnected' ? 'danger' : st?.online ? 'success' : st?.paired ? 'warning' : undefined}>{link?.state === 'disconnected' ? 'disconnected' : st?.presence ?? '…'}</Chip>
      </div>
      {link?.state === 'disconnected' && (
        <div className={P} data-axf-target="row:link/disconnected">
          <Note tone="danger">{link.message}</Note>
          <div className={`${P}__line`}>
            <Button tone="primary" icon="smartphone" busy={repairing} onClick={() => void repair()}>Re-pair</Button>
            <span className={`${P}__meta`}>Refused {link.rejected?.count ?? 1} time(s), last {when(link.rejected?.at ?? '')}. On the phone: open Phone Connect and type the new code.</span>
          </div>
        </div>
      )}
      {err && <Note tone="warning">{err}</Note>}
      {layout === 'stacked' ? (
        TABS.map((t) => <Section key={t} title={PANES[t]}>{pane(t)}</Section>)
      ) : layout === 'split' ? (
        <>
          <Section title={st?.paired ? PANES.phones : PANES.pair}>{pane(st?.paired ? 'phones' : 'pair')}</Section>
          <TabGroup<Tab> id="phone-connect.tabs" label="Phone Connect" value={tab === 'activity' ? 'activity' : 'features'} onChange={setTab} /* axf-not-plugin:activity */
            tabs={[{ value: 'features', label: 'Features', icon: 'sliders' }, { value: 'activity', label: 'Activity', icon: 'activity' }]}> {/* axf-not-plugin:activity (a tab of this panel) */}
            {pane(tab === 'activity' ? 'activity' : 'features')} {/* axf-not-plugin:activity (a tab of this panel) */}
          </TabGroup>
        </>
      ) : (
        <TabGroup<Tab> id="phone-connect.tabs" label="Phone Connect" value={tab} onChange={setTab}
          tabs={[{ value: 'pair', label: 'Pair', icon: 'smartphone' }, { value: 'phones', label: 'Phones', icon: 'list', badge: st?.devices ?? 0 },
            { value: 'features', label: 'Features', icon: 'sliders' }, { value: 'activity', label: 'Activity', icon: 'activity' }]}> {/* axf-not-plugin:activity (a tab of this panel) */}
          {pane(tab)}
        </TabGroup>
      )}
    </div>
  );
}

export const panels = [
  { id: 'phone-connect.panel', tab: FOLDER, title: 'Phone Connect', icon: 'smartphone', order: 1, render: () => <Container title="Phone Connect" icon="smartphone"><PhoneConnectPanel /></Container> },
  { id: 'phone-connect.overlay-menu', tab: FOLDER, title: 'Overlay menu', icon: 'list', order: 2, render: () => <Container title="Overlay menu" icon="list"><OverlayMenuSettingsPanel /></Container> },
  { id: 'phone-connect.lifecycle', tab: FOLDER, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> },
];
