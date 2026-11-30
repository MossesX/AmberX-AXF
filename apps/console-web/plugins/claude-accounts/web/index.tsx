/**
 * Claude accounts: the page, Settings → Plugins → Claude accounts, and the banner chip (tap = the switch dialog). It only
 * ever sees account names, roles, email + plan, and each account's limit, jobs and cost. Switch, Save, Sign in and Remove
 * ask the server, which sends one held axHub call; the change happens when Brett's approval clears it. A worker account
 * only runs headless jobs: the console stays on the active account.
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Chip, Container, Icon, Note, PageToolbar, SelectField, TabGroup, TextField, useRuntime, useToolbarHandlers } from '@console/axf/react';
import type { AxfRuntime } from '@console/axf/core';
import type { AxfWebLibrary } from '@console/axf/react/library';
import { pluginFetch } from '@console/plugins';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { appMenu } from './menu';
import { JobRouting, ROUTING_ASSETS, loadRouting, useApiAccounts } from './routing';
import { SWITCHES_ASSETS, Switches } from './switches';
import './claude-accounts.css';

const ID = 'ai.amberx.axf.console.claude-accounts';
const FOLDER = 'claude-accounts';
const VIEW = 'claude-accounts';
const DIALOG = 'claude-accounts.switch';
const POLL_MS = 60000;
const ASSET_ID = 'claude-account';
const COUNTER = 'claude-accounts.active';
const NAME = /^[a-z0-9-]{1,32}$/;
export const JOB_ROUTING = 'axf.job-routing@1';
const services = () => ((globalThis as { __axfWebServices?: Record<string, unknown> }).__axfWebServices ??= {});

type Op = 'use' | 'save' | 'signin' | 'remove';
type Role = 'interactive' | 'worker' | 'saved' | 'api-worker' | 'api-off';
interface Run { session: string; name: string; agent?: string; model?: string; at: string; end: string; exit: number | null; costUsd: number }
interface Account {
  name: string; active: boolean; email: string; plan: string; type: string; kind: 'subscription' | 'api'; role: Role; label: string; hasKey: boolean;
  limited: { until: string; kind: string; reason: string } | null; running: string[]; queued: number; building: number; queue: number;
  runsToday: number; costToday: number; costWeek: number; recent: Run[];
  spend: { day: number; week: number; dayCap: number; weekCap: number; state: 'ok' | 'warn' | 'capped'; why: string } | null;
}
interface Pending { op: Op; name: string; by: string }
interface OneOption { name: string; label: string; email: string; plan: string; active: boolean; limited: Account['limited'] }
/** GET build-account: the one account the console and every build use ('' = off). */
interface One { buildAccount: string; active: string; consoleMatches: boolean; known: boolean; pending: Pending | null; options: OneOption[] }
interface View {
  ok: boolean; ready: boolean; why: string; accounts: Account[]; active: string; login: { email?: string; plan?: string };
  loginChanged: boolean; pending: Pending | null; note: string; one?: One | null;
}

/* ---------------- data: one poll shared by the chip and the screens ---------------- */

let shared: View | null = null;
const listeners = new Set<(v: View | null) => void>();
function publish(v: View | null) { shared = v; for (const l of listeners) l(v); }

async function loadOne(): Promise<One | null> {
  const r = await pluginFetch(FOLDER, 'build-account');
  return r.ok ? ((await r.json()) as One) : null;
}

async function load(): Promise<void> {
  const [r, one] = await Promise.all([pluginFetch(FOLDER, 'accounts'), loadOne().catch(() => null)]);
  const j = (await r.json()) as View & { detail?: string };
  if (!r.ok || !j.ok) throw new Error(j.detail || `HTTP ${r.status}`);
  publish({ ...j, one });
}

async function pickOne(name: string): Promise<string> {
  const r = await pluginFetch(FOLDER, 'build-account', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
  const j = (await r.json().catch(() => ({}))) as { ok?: boolean; message?: string; detail?: string };
  await load().catch(() => undefined);
  if (!r.ok || !j.ok) throw new Error(j.detail || j.message || `HTTP ${r.status}`);
  return j.message ?? '';
}

async function ask(op: Op | 'role', name: string, role?: Role): Promise<string> {
  const r = await pluginFetch(FOLDER, op, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, role }) });
  const j = (await r.json().catch(() => ({}))) as { ok?: boolean; message?: string; detail?: string };
  await load().catch(() => undefined);
  if (!r.ok || !j.ok) throw new Error(j.detail || j.message || `HTTP ${r.status}`);
  return j.message ?? '';
}

function useAccounts() {
  const [view, setView] = useState<View | null>(shared);
  const [error, setError] = useState('');
  const refresh = useCallback(() => load().then(() => setError(''), (e: Error) => setError(e.message)), []);
  useEffect(() => {
    listeners.add(setView);
    void refresh();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, POLL_MS);
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => { listeners.delete(setView); clearInterval(t); window.removeEventListener('focus', onFocus); };
  }, [refresh]);
  return { view, error, refresh };
}

/* ---------------- one account: the dropdown (banner dialog, Settings, page) ---------------- */

const optionLabel = (o: OneOption) => [o.label || o.name, o.label ? o.name : '', o.email, o.plan, o.active ? 'console now' : '', o.limited ? 'out now' : ''].filter(Boolean).join(' · ');

function OneAccount() {
  const { view, error } = useAccounts();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; bad: boolean } | null>(null);
  const one = view?.one;
  if (error) return <Note tone="danger">Claude accounts unavailable: {error}</Note>;
  if (!one) return <p className="axp-ca-help">Reading the accounts on the VPS…</p>;
  const pick = (name: string) => {
    setBusy(true); setSaid(null);
    pickOne(name).then((text) => setSaid({ text, bad: false }), (e: Error) => setSaid({ text: e.message, bad: true })).finally(() => setBusy(false));
  };
  return (
    <div className="fx-stack axp-ca-one" data-build-account={one.buildAccount || 'off'}>
      <SelectField label="One Claude account" value={one.buildAccount} empty="Off: every worker takes builds" disabled={busy}
        options={one.options.map((o) => ({ value: o.name, label: optionLabel(o) }))} onChange={pick}
        hint="The console and every VPS build use this account; every other account is off for builds. Used from the next build on; running builds keep theirs." />
      {one.buildAccount && !one.known && <Note tone="warning">{one.buildAccount} isn't saved on the VPS any more: builds wait until you pick another account.</Note>}
      {one.buildAccount && !one.consoleMatches && <Note tone="warning">The console is still on {one.active}{one.pending?.op === 'use' && one.pending.name === one.buildAccount ? `: the switch to ${one.buildAccount} is waiting for your approval.` : `. Pick ${one.buildAccount} again to ask for the switch.`}</Note>}
      {said && <Note tone={said.bad ? 'danger' : 'info'}>{said.text}</Note>}
    </div>
  );
}

/* ---------------- the list and the save form ---------------- */

const when = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const usd = (n: number) => `$${n.toFixed(2)}`;

function usageLine(a: Account): string {
  const jobs = a.building ? [`${a.running.length}/${a.building} running`, `${a.queued ?? 0}/${a.queue} waiting`] : a.running.length ? [`${a.running.length} running`] : [];
  const caps = a.spend && (a.spend.dayCap || a.spend.weekCap) ? [`caps ${a.spend.dayCap ? usd(a.spend.dayCap) : 'none'}/day · ${a.spend.weekCap ? usd(a.spend.weekCap) : 'none'}/week`] : [];
  return [...jobs, `${a.runsToday} run${a.runsToday === 1 ? '' : 's'} today`, `${usd(a.costToday)} today`, `${usd(a.costWeek)} this week`, ...caps].join(' · ');
}

const ROLE_CHIP: Record<Role, string> = { interactive: 'Console', worker: 'Worker', saved: 'Stopped', 'api-worker': 'API worker', 'api-off': 'API · not used' };

function Row({ a, view, onDone, manage }: { a: Account; view: View; onDone: (m: string, bad?: boolean) => void; manage: boolean }) {
  const [busy, setBusy] = useState(false);
  const waiting = view.pending?.name === a.name;
  const sub = [a.email, a.plan].filter(Boolean).join(' · ');
  const run = (p: Promise<string>) => { setBusy(true); p.then((m) => onDone(m), (e: Error) => onDone(e.message, true)).finally(() => setBusy(false)); };
  const isWorker = a.role === 'worker';
  const isApi = a.kind === 'api' || a.type === 'api-key';
  const held = busy || !!view.pending;
  return (
    <div className="axp-ca-row" data-account={a.name}>
      <div className="axp-ca-row__who">
        <b>{a.label || a.name}</b>{a.label && <span className="axp-ca-row__sub"> · {a.name}</span>}
        {sub && <p className="axp-ca-row__sub">{sub}</p>}
        <p className="axp-ca-row__sub">{usageLine(a)}</p>
      </div>
      <div className="axp-ca-row__actions">
      {a.active ? <Chip tone="success"><Icon name="check" size={12} /> Console</Chip> : <Chip tone={isWorker || a.role === 'api-worker' ? 'accent' : undefined}>{ROLE_CHIP[a.role] ?? a.role}</Chip>}
      {isApi && a.hasKey === false && <Chip tone="warning">No key</Chip>}
      {a.limited && <Chip tone="warning">Out until {when(a.limited.until)}</Chip>}
      {a.spend && a.spend.state !== 'ok' && <Chip tone={a.spend.state === 'capped' ? 'danger' : 'warning'}>{a.spend.state === 'capped' ? 'Capped' : 'Near cap'}</Chip>}
      {waiting && <Chip tone="warning">Waiting for approval</Chip>}
      {!a.active && !isApi && <Button tone="primary" icon="refresh" busy={busy} disabled={held} onClick={() => run(ask('use', a.name))}>Switch</Button>}
      {manage && !a.active && !isApi && <Button icon="user" busy={busy} disabled={busy} onClick={() => run(ask('role', a.name, isWorker ? 'saved' : 'worker'))}>{isWorker ? 'Stop worker' : 'Make worker'}</Button>}
      {manage && !isApi && <Button icon="key" busy={busy} disabled={held} onClick={() => run(ask('signin', a.name))}>Sign in</Button>}
      {manage && !a.active && a.hasKey !== false && <Button tone="danger" icon="trash" busy={busy} disabled={held || a.running.length > 0} confirm={`Set ${a.name} aside? Its saved login moves out of the list. Nothing is deleted.`} onClick={() => run(ask('remove', a.name))}>Remove</Button>}
      </div>
    </div>
  );
}

function AccountList({ view, error, manage = false }: { view: View | null; error: string; manage?: boolean }) {
  const [said, setSaid] = useState<{ text: string; bad: boolean } | null>(null);
  const done = (text: string, bad = false) => setSaid({ text, bad });
  if (error) return <Note tone="danger">Claude accounts unavailable: {error}</Note>;
  if (!view) return <p className="axp-ca-help">Reading the accounts on the VPS…</p>;
  return (
    <div className="fx-stack">
      {!view.ready && <Note tone="warning">Can't read the VPS host: {view.why}</Note>}
      {view.loginChanged && <Note tone="warning">Claude on the VPS is signed in as {view.login.email}, which isn't {view.active}. Save this login under its own name before you switch, or the switch writes it over {view.active}.</Note>}
      {view.ready && !view.accounts.length && <p className="axp-ca-help">No accounts saved yet.</p>}
      <div>{view.accounts.map((a) => <Row key={a.name} a={a} view={view} onDone={done} manage={manage} />)}</div>
      {said && <Note tone={said.bad ? 'danger' : 'info'}>{said.text}</Note>}
      <p className="axp-ca-help">{view.note}</p>
    </div>
  );
}

function SaveForm({ view }: { view: View | null }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; bad: boolean } | null>(null);
  const valid = NAME.test(name);
  const exists = !!view?.accounts.some((a) => a.name === name);
  const go = () => {
    setBusy(true); setSaid(null);
    ask('save', name).then((text) => { setSaid({ text, bad: false }); setName(''); }, (e: Error) => setSaid({ text: e.message, bad: true })).finally(() => setBusy(false));
  };
  return (
    <div className="fx-stack">
      <div className="axp-ca-save">
        <TextField label="Save current login as…" value={name} hint="Lower-case letters, digits and dashes, up to 32." disabled={busy} onChange={(v) => setName(v.trim().toLowerCase())} />
        <Button tone="primary" icon="save" busy={busy} disabled={busy || !valid || !!view?.pending} confirm={exists ? `Replace the saved login ${name}?` : undefined} onClick={go}>Save</Button>
      </div>
      {name && !valid && <Note tone="warning">That name won't do: lower-case letters, digits and dashes only.</Note>}
      {said && <Note tone={said.bad ? 'danger' : 'info'}>{said.text}</Note>}
    </div>
  );
}

function AddHelp() {
  const rt = useRuntime();
  return (
    <div className="fx-stack">
      <p className="axp-ca-help">To add an account: Terminal &gt; VPS host &gt; claude &gt; /login, then Save current login as… right away, before you switch.</p>
      <div><Button icon="terminal" onClick={() => rt.dispatch('terminal.claude')}>New Claude Code terminal</Button></div>
    </div>
  );
}

function Accounts({ manage = false }: { manage?: boolean }) {
  const { view, error } = useAccounts();
  return <AccountList view={view} error={error} manage={manage} />;
}

function AddWorker({ view }: { view: View | null }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; bad: boolean } | null>(null);
  const valid = NAME.test(name);
  const exists = !!view?.accounts.some((a) => a.name === name);
  const go = async () => {
    setBusy(true); setSaid(null);
    try {
      setSaid({ text: await ask('signin', name), bad: false });
      setName('');
    } catch (e) { setSaid({ text: (e as Error).message, bad: true }); }
    setBusy(false);
  };
  return (
    <div className="fx-stack">
      <p className="axp-ca-help">The console stays on the active account. Every other saved subscription login is a worker: each new job goes to the least busy one, and when one hits its limit the job moves to the next.</p>
      <p className="axp-ca-help">Sign in runs in that account's own folder, so the active login isn't touched. It opens in the Terminal once approved, and the new account takes jobs as soon as it is saved.</p>
      <div className="axp-ca-save">
        <TextField label="New account name" value={name} hint="Lower-case letters, digits and dashes, up to 32." disabled={busy} onChange={(v) => setName(v.trim().toLowerCase())} />
        <Button tone="primary" icon="key" busy={busy} disabled={busy || !valid || exists || !!view?.pending} onClick={() => void go()}>Add and sign in</Button>
      </div>
      {name && exists && <Note tone="warning">{name} already exists: tap Sign in on its row.</Note>}
      {said && <Note tone={said.bad ? 'danger' : 'info'}>{said.text}</Note>}
    </div>
  );
}

function WorkerRuns({ view }: { view: View | null }) {
  const runs = (view?.accounts ?? []).flatMap((a) => a.recent.map((r) => ({ ...r, account: a.name }))).sort((x, y) => (x.at < y.at ? 1 : -1)).slice(0, 10);
  if (!runs.length) return <p className="axp-ca-help">No headless runs recorded yet.</p>;
  return (
    <div>
      {runs.map((r) => (
        <div key={`${r.session}-${r.account}-${r.at}`} className="axp-ca-row">
          <div className="axp-ca-row__who">
            <b>{r.name}</b>
            <p className="axp-ca-row__sub">{[r.account, r.agent, when(r.at)].filter(Boolean).join(' · ')}</p>
          </div>
          <Chip tone={r.end ? (r.exit ? 'warning' : undefined) : 'accent'}>{r.end ? (r.exit ? `Exit ${r.exit}` : 'Finished') : 'Running'}</Chip>
          <span>{usd(r.costUsd)}</span>
        </div>
      ))}
    </div>
  );
}

function Workers() {
  const { view } = useAccounts();
  return <AddWorker view={view} />;
}

function Runs() {
  const { view } = useAccounts();
  return <WorkerRuns view={view} />;
}

function Save() {
  const { view } = useAccounts();
  return <div className="fx-stack"><SaveForm view={view} /><AddHelp /></div>;
}

/** The page's tabs (console-control@1 `tab:claude-accounts.tabs=accounts | switches`; deep link view:claude-accounts/tab:switches). */
type PageTab = 'accounts' | 'switches';
const tabListeners = new Set<(t: PageTab) => void>();
let pageTab: PageTab = 'accounts';
/** Open a page tab from outside the page (the claude-accounts.switches action, a deep link). */
export function showTab(rt: AxfRuntime, t: PageTab) { pageTab = t; tabListeners.forEach((f) => f(t)); rt.navigate(VIEW); }

function Page() {
  const { refresh } = useAccounts();
  const [tab, setTabState] = useState<PageTab>(() => {
    const fromHash = /tab[:=]switches/.test(globalThis.location?.hash ?? '') ? 'switches' : '';
    return (fromHash || pageTab) as PageTab;
  });
  useEffect(() => { const f = (t: PageTab) => setTabState(t); tabListeners.add(f); return () => { tabListeners.delete(f); }; }, []);
  const setTab = (t: PageTab) => { pageTab = t; setTabState(t); };
  // the Claude accounts toolbar (page-toolbar@1, assets/toolbar/claude-accounts.json)
  const rt = useRuntime();
  const go = (cls: string) => { document.querySelector(`.${cls}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return { section: cls.replace('axp-claude-accounts__', '') }; };
  useToolbarHandlers(VIEW, {
    'claude-accounts.switch': () => { rt.openDialog(DIALOG); return { dialog: DIALOG }; },
    'claude-accounts.refresh': async () => { await refresh(); return { refreshed: true }; },
    'claude-accounts.routing': () => go('axp-claude-accounts__routing'),
    'claude-accounts.workers': () => go('axp-claude-accounts__workers'),
    'claude-accounts.runs': () => go('axp-claude-accounts__runs'),
    'claude-accounts.switches': () => { setTab('switches'); return { tab: 'switches' }; },
  });
  return (
    <div className="fx-stack fx-stack--lg">
      <header className="fx-pagehead">
        <div>
          <p className="fx-eyebrow">Plugins · Claude accounts</p>
          <h1>Claude accounts</h1>
          <p className="fx-muted">One account runs the console; every other subscription login runs headless jobs, and API keys take only the jobs a routing rule sends them. Every switch, save, sign-in or removal waits for your approval.</p>
        </div>
        <Button size="sm" tone="ghost" icon="refresh" onClick={() => void refresh()}>Refresh</Button>
      </header>
      <PageToolbar view="claude-accounts" />
      <TabGroup<PageTab> id="claude-accounts.tabs" label="Claude accounts" value={tab} onChange={setTab}
        tabs={[{ value: 'accounts', label: 'Accounts', icon: 'key' }, { value: 'switches', label: 'Switches', icon: 'shuffle' }]}>
        {tab === 'switches'
          ? <Container title="Account switches" icon="shuffle" className="axp-claude-accounts__switches-box"><Switches /></Container>
          : <div className="fx-stack fx-stack--lg">
            <Container title="One account" icon="check"><OneAccount /></Container>
            <Container title="Accounts" icon="key"><Accounts manage /></Container>
            <Container title="Job routing" icon="shuffle" className="axp-claude-accounts__routing"><JobRouting /></Container>
            <Container title="Add a worker account" icon="user" className="axp-claude-accounts__workers"><Workers /></Container>
            <Container title="Recent headless runs" icon="clock" className="axp-claude-accounts__runs"><Runs /></Container>
            <Container title="Add an account" icon="plus"><Save /></Container>
          </div>}
      </TabGroup>
    </div>
  );
}

/** The banner chip: a framework status widget naming the active account; tap = the switch dialog. */
function paint(rt: AxfRuntime, v: View | null) {
  if (!v?.active) { rt.setBadge(COUNTER, 0); rt.detachFromBanner(`status:${ASSET_ID}`); return; }
  const only = v.one?.buildAccount ?? '';
  const label = `Claude: ${only || v.active}${only ? ' · only' : ''}${v.pending || (only && only !== v.active) ? ' · waiting' : ''}`;
  rt.registry.register({
    $axf: 'asset@1', type: 'status', id: ASSET_ID, name: 'Claude account', version: '0.1.0', author: 'Claude accounts plugin',
    description: 'The Claude account on the VPS (· only: the one account the console and every build use). Tap to pick it.', tags: ['claude', 'status'],
    data: { counter: COUNTER, onLabel: label, offLabel: label, onTone: v.pending || (only && only !== v.active) ? 'warning' : 'accent', offTone: 'muted', dot: true, link: 'claude-accounts.switch' },
  }, 'app', ID);
  rt.setBadge(COUNTER, 1);
  rt.attachToBanner({ type: 'status', id: ASSET_ID, at: 'left', order: 21, origin: ID });
}

export const plugin: AxfWebLibrary = {
  id: ID,
  label: 'Claude accounts',
  version: '0.1.0',
  appMenu,
  provides: [JOB_ROUTING],
  register(rt) {
    // capability axf.job-routing@1 (web): the Job routing panel (or some of its sections) and the live API account list,
    // so the Build orchestrator's settings edit the same API limits and rules without importing this folder
    services()[JOB_ROUTING] = { version: 1, JobRouting, useApiAccounts, open: () => rt.dispatch(`settings.open:${VIEW}`) };
    rt.actions.register('claude-accounts.open', () => rt.dispatch(`settings.open:${VIEW}`), { label: 'Claude accounts settings' });
    rt.actions.register('claude-accounts.switch', () => rt.openDialog(DIALOG, {}), { label: 'Switch Claude account' });
    rt.actions.register('claude-accounts.routing', () => rt.dispatch(`settings.open:${VIEW}`), { label: 'Claude job routing settings' });
    rt.actions.register('claude-accounts.one-account', () => rt.openDialog(DIALOG, {}), { label: 'Pick the one Claude account' });
    // account-switch@1: API overflow (claudeAccounts.apiOverflow), the same POST settings the REST API, MCP and voice use
    const overflow = (on: boolean) => () => { void pluginFetch(FOLDER, 'settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ apiOverflow: on }) }); };
    rt.actions.register('claude-accounts.overflow-on', overflow(true), { label: 'Turn Claude API overflow on' });
    rt.actions.register('claude-accounts.overflow-off', overflow(false), { label: 'Turn Claude API overflow off' });
    rt.actions.register('claude-accounts.switches', () => showTab(rt, 'switches'), { label: 'Claude account switches' });
    // the Job routing layouts are settings assets (the UI Review options): in the registry, so the asset library lists them
    for (const a of [...ROUTING_ASSETS, ...SWITCHES_ASSETS]) rt.registry.register(a as Parameters<typeof rt.registry.register>[0], 'app', ID);
    void loadRouting().catch(() => undefined);
    listeners.add((v) => paint(rt, v));
    const tick = () => { if (document.visibilityState === 'visible') void load().catch(() => undefined); };
    tick();
    setInterval(tick, POLL_MS);
  },
  views: { 'claude-accounts': { title: 'Claude accounts', icon: 'key', render: () => <Page /> } },
  nav: { label: 'AI & agents', items: [{ id: VIEW, label: 'Claude accounts', icon: 'key', view: VIEW }] },
  dialogs: { [DIALOG]: { title: 'Claude account', icon: 'key', searchable: false, render: () => <div className="fx-stack"><OneAccount /><Accounts /></div> } },
  settingsTabs: [{ id: VIEW, label: 'Claude accounts', icon: 'key', order: 13, parent: 'plugins', description: 'One Claude account for the console, the rest headless workers; API accounts and job routing rules with spend caps; usage per account.' }],
  settingsPanels: [
    { id: 'claude-accounts.one-account', tab: VIEW, title: 'One account', icon: 'check', order: 0, render: () => <OneAccount /> },
    { id: 'claude-accounts.list', tab: VIEW, title: 'Accounts', icon: 'key', order: 1, render: () => <Accounts manage /> },
    { id: 'claude-accounts.switches', tab: VIEW, title: 'Account switches', icon: 'shuffle', order: 2, render: () => <Switches layout="compact" /> },
    { id: 'claude-accounts.routing', tab: VIEW, title: 'Job routing', icon: 'shuffle', order: 2, render: () => <JobRouting /> },
    { id: 'claude-accounts.workers', tab: VIEW, title: 'Add a worker account', icon: 'user', order: 3, render: () => <Workers /> },
    { id: 'claude-accounts.runs', tab: VIEW, title: 'Recent headless runs', icon: 'clock', order: 3, render: () => <Runs /> },
    { id: 'claude-accounts.add', tab: VIEW, title: 'Add an account', icon: 'plus', order: 4, render: () => <Save /> },
    { id: 'claude-accounts.lifecycle', tab: VIEW, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> },
  ],
};
