/**
 * VPS watchdog (view:expected-state): Brett's monitor for the expected-state watchdog (expected-state-watchdog@1,
 * framework/spec/EXPECTED-STATE.md). Read-mostly and live: it re-reads every LIVE_MS while open and on every
 * builds.updated event, with no Refresh button. Tabs (framework TabGroup, id expected-state.tabs):
 *   Allowed vs running   what may run (open builds and their sessions, read from the builds store) beside what the last
 *                        check saw running, each with its verdict
 *   Stopped              everything the watchdog stopped, parked or flagged, why, and what launched it; Undo on a park
 *   Launchers & fixes    the launchers blocked from starting it again and the Fable fix build each one opened
 *   Checks               the last check and every check that found something
 *   List changes         every change to the expected-state list, word for word, who and when
 *   Settings             on/off, dry run, interval, grace, FYI to the phone
 *
 * The same through every other door: REST /api/plugins/build-orchestrator/expected-state/watchdog…, MCP plugin
 * commands expected-state-watchdog*, the CLI `node deploy/expected-state/watchdog.mjs …`, voice / console actions
 * expected-state.* (registerExpectedState); console-control targets view:expected-state, view:expected-state/tab:<id>
 * (TabGroup), setting:expected-state.watchdog.<key>; deep link expected-state.open[:<tab>].
 */
import { useCallback, useEffect, useState } from 'react';
import type { AxfRuntime } from '@console/axf/core';
import { Button, Chip, Note, Section, Switch, TabGroup, TextField, controlRegistry, useRuntime } from '@console/axf/react';
import { onBuildsUpdated } from './live';
import {
  ES_TABS, SETTING_KEYS, SETTING_TITLE, clearBlock, esTab, isEsTab, isSettingKey, loadBlocks, loadGuard, loadGuardLog, loadHistory, loadLog, loadState, loadStatus, onEsTab,
  parseSetting, restoreBuild, saveSetting, showEsTab, statusLine, stopsOf,
  type Block, type Change, type EsTab, type GuardRun, type GuardState, type LogLine, type SettingKey, type Settings, type StateRes, type Status, type Verdict,
} from './expectedStateApi';

const T = 'VPS watchdog';
export const ES_VIEW = 'expected-state';
/** How often the open page re-reads (the watchdog itself checks every 5 to 20 minutes). */
export const LIVE_MS = 15000;
const BY_CONSOLE = 'from the VPS watchdog page';

// ---------------------------------------------------------------- voice / console actions and console-control targets
let cache: Settings | null = null;

export function registerExpectedState(rt: AxfRuntime): void {
  const fail = (e: Error) => rt.toast(e.message, 'danger', T);
  const open = (tab = '') => { rt.navigate(ES_VIEW); if (isEsTab(tab)) showEsTab(tab); };
  rt.actions.register('expected-state.open', ([tab = '']) => open(decodeURIComponent(tab)), { label: 'Open the VPS watchdog (allowed vs running, stopped, launchers, checks, list changes, settings)', params: true, effect: 'navigate' });
  rt.actions.register('expected-state.status', () => { void loadStatus().then((s) => rt.toast(statusLine(s), 'info', T), fail); }, { label: 'VPS watchdog: is it on and what did it last find', effect: 'read' });
  rt.actions.register('expected-state.set', ([key = '', value = '']) => {
    const k = decodeURIComponent(key); const v = decodeURIComponent(value);
    if (!isSettingKey(k) || !v) { rt.toast(`Say a setting (${SETTING_KEYS.join(', ')}) and a value, for example expected-state.set:dryRun:off.`, 'warning', T); return; }
    void saveSetting({ [k]: parseSetting(k, v) }, `voice / console action ${BY_CONSOLE}`).then((r) => { cache = r.settings; rt.toast(`${SETTING_TITLE[k]}: ${String(r.settings[k])}.`, 'success', T); }, fail);
  }, { label: 'VPS watchdog: change a setting (enabled, dryRun, intervalMin, graceSec, notify)', params: true, effect: 'write' });
  rt.actions.register('expected-state.restore', ([build = '']) => {
    const b = decodeURIComponent(build).trim();
    if (!b) { rt.toast('Say which build to bring back, for example expected-state.restore:my-build.', 'warning', T); return; }
    void restoreBuild(b, `undo the watchdog's park ${BY_CONSOLE}`).then((r) => rt.toast(`${r.build} is back (${r.status}). Nothing is put on a list.`, 'success', T), fail);
  }, { label: 'VPS watchdog: undo a park (unarchive the build)', params: true, effect: 'destructive' });
  rt.actions.register('expected-state.clear', ([what = '']) => {
    const w = decodeURIComponent(what).trim();
    if (!w) { rt.toast('Say a block id, a launcher or a thing, for example expected-state.clear:lander-abc123.', 'warning', T); return; }
    void clearBlock(w, `lifted ${BY_CONSOLE}`).then((r) => rt.toast(`Cleared ${r.cleared.join(', ')}: that launcher may start it again.`, 'success', T), fail);
  }, { label: 'VPS watchdog: lift a launcher block (it may start the thing again)', params: true, effect: 'destructive' });

  const reg = controlRegistry(rt);
  reg.register({ address: 'panel:expected-state', kind: 'panel', label: 'VPS watchdog', keywords: ['watchdog', 'expected state', 'allowed', 'running', 'stopped', 'parked', 'launcher', 'vps'], open: () => open(),
    get: () => esTab(), set: (v: unknown) => { const t = String(v); if (isEsTab(t)) open(t); return esTab(); } });
  for (const k of SETTING_KEYS) {
    reg.register({
      address: `setting:expected-state.watchdog.${k}`, kind: 'setting', label: `VPS watchdog: ${SETTING_TITLE[k]}`, keywords: ['watchdog', 'expected state', k],
      get: () => cache?.[k] ?? null,
      set: async (v: unknown) => { cache = (await saveSetting({ [k]: parseSetting(k, v) }, `console control ${BY_CONSOLE}`)).settings; return cache[k]; },
      open: () => open('settings'),
    });
  }
  void loadStatus().then((s) => { cache = s.settings; }, () => { /* the server part may be off: the targets answer null */ });
}

// ---------------------------------------------------------------- the page

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString() : 'never');
const ago = (iso?: string) => { if (!iso) return 'never'; const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 1 ? 'just now' : m < 120 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
const VERDICT: Record<Verdict, { label: string; tone?: 'success' | 'warning' | 'danger' | 'accent' }> = {
  allowed: { label: 'allowed', tone: 'success' }, protected: { label: 'protected', tone: 'success' }, 'not-allowed': { label: 'not allowed', tone: 'danger' },
  grace: { label: 'grace', tone: 'warning' }, 'kill-session': { label: 'stopped', tone: 'danger' }, 'kill-process': { label: 'stopped', tone: 'danger' },
  'park-build': { label: 'parked', tone: 'danger' }, skip: { label: 'reported' },
};
const Mark = ({ v, dry }: { v: Verdict; dry?: boolean }) => { const x = VERDICT[v] ?? { label: v }; return <Chip tone={x.tone}>{dry && /stopped|parked/.test(x.label) ? `would be ${x.label}` : x.label}</Chip>; };

type Data = { state: StateRes; status: Status; log: LogLine[]; blocks: Block[]; history: Change[]; guard: { state: GuardState | null; outbox: number }; guardLog: GuardRun[] };
const none = { state: null, outbox: 0 };

export function ExpectedStatePage() {
  const rt = useRuntime();
  const [tab, setTab] = useState<EsTab>(esTab());
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  useEffect(() => onEsTab(setTab), []);
  const reload = useCallback(() => Promise.all([loadState(), loadStatus(), loadLog(100), loadBlocks(true), loadHistory(100),
    loadGuard().catch(() => none), loadGuardLog(30).catch(() => ({ log: [] as GuardRun[] }))])
    .then(([state, status, log, blocks, history, guard, guardLog]) => { cache = status.settings; setData({ state, status, log: log.log, blocks: blocks.blocks, history: history.history, guard, guardLog: guardLog.log }); setError(''); }, (e: Error) => setError(e.message)), []);
  useEffect(() => {
    void reload();
    const t = window.setInterval(() => { if (document.visibilityState !== 'hidden') void reload(); }, LIVE_MS);
    const off = onBuildsUpdated(() => void reload());
    return () => { window.clearInterval(t); off(); };
  }, [reload]);

  const act = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    try { await fn(); rt.toast(ok, 'success', T); await reload(); } catch (e) { rt.toast((e as Error).message, 'danger', T); } finally { setBusy(''); }
  };
  const restore = (build: string) => {
    void act(`restore:${build}`, () => restoreBuild(build, `undo the watchdog's park ${BY_CONSOLE}`), `${build} is back.`);
  };
  const clear = (b: Block) => {
    void act(`clear:${b.id}`, () => clearBlock(b.id, `lifted ${BY_CONSOLE}`), `Block ${b.id} lifted.`);
  };
  const save = (k: SettingKey, v: boolean | number) => void act(`set:${k}`, () => saveSetting({ [k]: v }, `changed ${BY_CONSOLE}`), `${SETTING_TITLE[k]}: ${String(v)}.`);

  return (
    <div className="fx-stack fx-stack--lg axp-build-orchestrator__es" data-axf-target={`view:${ES_VIEW}`}>
      <header className="fx-pagehead">
        <div>
          <p className="fx-eyebrow">Build orchestrator · expected state</p>
          <h1>VPS watchdog</h1>
          <p className="fx-muted">Only a build that has a build ID and is not complete may run on the VPS, with its sessions. There is no list to keep: the watchdog reads the builds store every 20 minutes and stops what belongs to no such build. The Pipeline Autofixer is never touched. It updates by itself.</p>
        </div>
      </header>
      {error && <p className="axp-build-orchestrator__wd-err" role="alert">{error}</p>}
      {!data ? (!error && <p className="axp-build-orchestrator__wd-muted">Loading…</p>) : (
        <>
          <Summary d={data} />
          <TabGroup<EsTab> id="expected-state.tabs" label="VPS watchdog" value={tab} onChange={(t) => { setTab(t); showEsTab(t); }} tabs={ES_TABS.map((t) => ({ value: t.id, label: t.label }))}>
            {tab === 'running' && <Running d={data} />}
            {tab === 'stopped' && <Stopped d={data} busy={busy} onRestore={restore} />}
            {tab === 'blocks' && <Blocks blocks={data.blocks} busy={busy} onClear={clear} />}
            {tab === 'checks' && <Checks d={data} />}
            {tab === 'changes' && <Changes history={data.history} />}
            {tab === 'settings' && <SettingsTab s={data.status.settings} busy={busy} onSave={save} />}
          </TabGroup>
        </>
      )}
    </div>
  );
}

function Summary({ d }: { d: Data }) {
  const s = d.status.settings; const last = d.status.last;
  const late = last ? Date.now() - Date.parse(last.at) > (s.intervalMin * 2 + 5) * 60000 : true;
  return (
    <div className="oc-wd-chips" role="status" aria-live="polite">
      <Chip tone={s.enabled ? 'success' : 'danger'}>{s.enabled ? 'on' : 'off'}</Chip>
      {s.dryRun && <Chip tone="warning">dry run: stops nothing</Chip>}
      <Chip>every {s.intervalMin} min</Chip>
      <Chip tone={s.enabled && late ? 'danger' : undefined}>last check {ago(last?.at)}{s.enabled && late ? ' (late)' : ''}</Chip>
      <Chip tone={last?.lines?.length ? 'danger' : 'success'}>{last ? (last.lines?.length ? `${last.lines.length} belong to no open build` : 'all belong to a build') : 'no check yet'}</Chip>
      <Chip>{Object.keys(d.status.parked).length} parked</Chip>
      <Chip tone={d.status.blocks.length ? 'accent' : undefined}>{d.status.blocks.length} launcher{d.status.blocks.length === 1 ? "" : "s"} blocked</Chip>
      <Chip>list rev {d.state.state.rev}{d.state.seeded ? '' : ' (seed)'}</Chip>
      {d.guard.state?.watchdogDown && <Chip tone="danger">watchdog down since {when(d.guard.state.watchdogDown)}</Chip>}
      {d.guard.state?.consoleDown && <Chip tone="danger">console down since {when(d.guard.state.consoleDown)}</Chip>}
      {d.guard.state?.diskHigh && <Chip tone="warning">disk high</Chip>}
      {d.guard.state?.loadHigh && <Chip tone="warning">load high</Chip>}
      {d.guard.outbox > 0 && <Chip tone="warning">{d.guard.outbox} alerts held</Chip>}
      <Chip>guard {d.guard.state ? `ran ${ago(d.guard.state.at)}` : 'not run yet'}</Chip>
    </div>
  );
}

function Running({ d }: { d: Data }) {
  const st = d.state.state; const seen = d.status.last?.seen; const dry = Boolean(d.status.last?.dryRun);
  return (
    <div className="axp-build-orchestrator__wd-list">
      <Section title="Allowed to run (read from the builds store)">
        {/* build-id@1 (Nov 30 2026): no hand-kept list. What may run is every build with an ID that is not complete */}
        <ul className="axp-build-orchestrator__wd-rows">
          <li className="is-done"><strong>Open builds</strong> <Chip>build</Chip><div>A build that has a build ID and is not complete, archived or rejected: {d.status.last?.counts?.open ?? 'not counted yet'} on the last check.</div></li>
          <li className="is-done"><strong>Their sessions</strong> <Chip>session</Chip><div>axf-&lt;build ID&gt;--&lt;agent&gt;, a step session of the build, a session its record names, and the lander's fix session for its PR.</div></li>
          <li className="is-done"><strong>The Pipeline Autofixer</strong> <Chip tone="success">protected</Chip><div>Its own session and its canary and fix runs are never touched.</div></li>
        </ul>
        {d.status.last?.storeUnreadableSince ? <Note tone="danger">The watchdog cannot read the builds store since {when(d.status.last.storeUnreadableSince)}: it judges nothing until it can ({d.status.last.storeError || 'the store did not answer'}).</Note> : null}
        {st.store && <p className="axp-build-orchestrator__wd-muted">Builds store {st.store.where}:{st.store.key} should hold {st.store.expectedBuilds} builds (±{st.store.tolerance}).</p>}
      </Section>
      <Section title={`Actually running (seen by the last check, ${ago(d.status.last?.at)})`}>
        {!seen ? <p className="axp-build-orchestrator__wd-muted">The watchdog has not recorded a check with what it saw yet: the next check fills this in.</p> : (
          <ul className="axp-build-orchestrator__wd-rows">
            {seen.sessions.map((x) => <li key={`s:${x.name}`} className={/allowed|protected/.test(x.verdict) ? 'is-done' : 'is-remove'}><strong>{x.name}</strong> <Chip>tmux session</Chip> <Mark v={x.verdict} dry={dry} /><div className="axp-build-orchestrator__wd-muted">started {when(x.createdAt)}{x.launcher ? ` · launched by ${x.launcher}` : ''}</div></li>)}
            {seen.builds.map((b) => <li key={`b:${b.id}`} className={/allowed|protected/.test(b.verdict) ? 'is-done' : 'is-remove'}><strong>{b.id}</strong> <Chip>build · {b.status}</Chip> <Mark v={b.verdict} dry={dry} /></li>)}
            {seen.processes.map((p) => <li key={`p:${p.pid}`} className={/allowed|protected/.test(p.verdict) ? 'is-done' : 'is-remove'}><strong>claude -p {p.pid}</strong> <Chip>{p.session ? `in ${p.session}` : p.container ? 'in a container' : 'no tmux session'}</Chip> <Mark v={p.verdict} dry={dry} /></li>)}
            {!seen.sessions.length && !seen.builds.length && !seen.processes.length && <li className="is-skipped">Nothing of ours was running.</li>}
          </ul>
        )}
        {d.status.last?.store && <p className={d.status.last.store.ok === false || d.status.last.store.jump ? 'axp-build-orchestrator__wd-err' : 'axp-build-orchestrator__wd-muted'}>Builds store holds {d.status.last.store.actual ?? '?'}{d.status.last.store.ok === false || d.status.last.store.jump ? ': flagged' : ''}{d.status.last.store.error ? ` (${d.status.last.store.error})` : ''}.</p>}
      </Section>
    </div>
  );
}

function Stopped({ d, busy, onRestore }: { d: Data; busy: string; onRestore: (b: string) => void }) {
  const stops = stopsOf(d.log);
  const fixOf = (a: { build?: string; session?: string }) => d.blocks.find((b) => b.thing === `build:${a.build}` || b.thing === `session:${a.session}`)?.fix?.build;
  if (!stops.length) return <p className="axp-build-orchestrator__wd-muted">The watchdog has not stopped anything yet.</p>;
  return (
    <ul className="axp-build-orchestrator__wd-rows">
      {stops.map((a, i) => {
        const parked = a.kind === 'park-build' && a.build && d.status.parked[a.build];
        const fix = fixOf(a);
        return (
          <li key={`${a.at}-${a.target}-${i}`} className={a.dryRun ? 'is-skipped' : a.ok === false ? 'is-remove' : 'is-done'}>
            <strong>{a.target}</strong> <Mark v={a.kind === 'store-jump' ? 'skip' : (a.kind as Verdict)} dry={a.dryRun} />{a.ok === false && <> <Chip tone="danger">failed</Chip></>}
            <div>{a.why}{a.from ? ` (was ${a.from})` : ''}</div>
            {a.cause && <div>Launched by <strong>{a.cause.key}</strong>{a.cause.evidence ? `: ${a.cause.evidence}` : ''}</div>}
            {(fix || a.handoff) && <div className="axp-build-orchestrator__wd-muted">{fix ? `Fix build ${fix}` : a.handoff}</div>}
            <div className="axp-build-orchestrator__wd-muted">{when(a.at)}{a.dryRun ? ' · dry run' : ''}{a.error ? ` · ${a.error}` : ''}</div>
            {parked && a.build && <Button id={`expected-state-restore-${a.build}`} size="sm" icon="undo" confirm={`Bring ${a.build} back to the status it was parked from and put it on the expected-state list?`} undoable busy={busy === `restore:${a.build}`} disabled={!!busy} onClick={() => onRestore(a.build ?? '')}>Undo (unarchive)</Button>}
          </li>
        );
      })}
    </ul>
  );
}

function Blocks({ blocks, busy, onClear }: { blocks: Block[]; busy: string; onClear: (b: Block) => void }) {
  if (!blocks.length) return <p className="axp-build-orchestrator__wd-muted">No launcher has been blocked.</p>;
  return (
    <ul className="axp-build-orchestrator__wd-rows">
      {blocks.map((b) => (
        <li key={b.id} className={b.cleared ? 'is-skipped' : 'is-remove'}>
          <strong>{b.launcher.key}</strong> may not start <strong>{b.thing}</strong> again {b.cleared ? <Chip>cleared</Chip> : <Chip tone="danger">blocked</Chip>}
          <div>{b.count}× since {when(b.firstAt)}{b.refused ? ` · ${b.refused} launch${b.refused === 1 ? '' : 'es'} refused` : ''} · last {when(b.lastAt)}</div>
          <div className="axp-build-orchestrator__wd-muted">{b.fix?.build ? `Fix session: build ${b.fix.build} (Fable), opened ${when(b.fix.at)}` : 'No fix build yet'}{b.cleared ? ` · cleared ${when(b.cleared.at)} by ${b.cleared.by}: ${b.cleared.why}` : ''}</div>
          {!b.cleared && <Button id={`expected-state-clear-${b.id}`} size="sm" tone="ghost" icon="x" confirm={`Lift the block on ${b.launcher.key}? It may start ${b.thing} again.`} busy={busy === `clear:${b.id}`} disabled={!!busy} onClick={() => onClear(b)}>Lift block</Button>}
        </li>
      ))}
    </ul>
  );
}

function Checks({ d }: { d: Data }) {
  const last = d.status.last;
  const passes = d.log.filter((p) => p.$axf === 'expected-state-watchdog-run@1' || (!p.$axf && p.actions));
  const other = d.log.filter((p) => p.$axf && p.$axf !== 'expected-state-watchdog-run@1');
  return (
    <div className="axp-build-orchestrator__wd-list">
      <Section title="Last check">
        {last ? (
          <>
            <p>{when(last.at)} · {last.trigger}{last.dryRun ? ' · dry run' : ''}{last.counts ? ` · ${last.counts.sessions} sessions, ${last.counts.processes} claude -p, ${last.counts.active} active builds` : ''}</p>
            {last.lines?.length ? <ul className="axp-build-orchestrator__wd-rows">{last.lines.map((l, i) => <li key={i} className="is-remove">{l}</li>)}</ul> : <p className="axp-build-orchestrator__wd-muted">Everything running was on the list.</p>}
          </>
        ) : <p className="axp-build-orchestrator__wd-muted">No check yet.</p>}
      </Section>
      <Section title="Checks that found something">
        {passes.length ? (
          <ul className="axp-build-orchestrator__wd-rows">
            {passes.map((p) => <li key={p.at} className={p.dryRun ? 'is-skipped' : 'is-remove'}><strong>{when(p.at)}</strong> <Chip>{p.trigger}</Chip>{p.dryRun && <> <Chip>dry run</Chip></>}{p.fyi?.sent && <> <Chip>phone told</Chip></>}{(p.lines ?? []).map((l, i) => <div key={i}>{l}</div>)}</li>)}
          </ul>
        ) : <p className="axp-build-orchestrator__wd-muted">None yet.</p>}
      </Section>
      <Section title="Server and guard (every 2 minutes)">
        {d.guardLog.length ? (
          <ul className="axp-build-orchestrator__wd-rows">
            {d.guardLog.map((g) => (
              <li key={g.at} className={g.events.some((e) => /-down$|-high$/.test(e.kind)) ? 'is-remove' : 'is-done'}>
                <strong>{when(g.at)}</strong>{g.events.map((e) => <span key={e.kind}> <Chip>{e.kind}</Chip></span>)}
                {g.findings.map((x, i) => <div key={`f${i}`}>{x.why}</div>)}
                {(g.lines ?? []).map((l, i) => <div key={`l${i}`} className="axp-build-orchestrator__wd-muted">{l}</div>)}
              </li>
            ))}
          </ul>
        ) : <p className="axp-build-orchestrator__wd-muted">{d.guard.state ? 'Nothing found on the server lately.' : 'The guard has not run yet.'}</p>}
      </Section>
      {other.length > 0 && (
        <Section title="Settings changes and undos">
          <ul className="axp-build-orchestrator__wd-rows">
            {other.map((p, i) => <li key={`${p.at}-${i}`} className="is-skipped"><strong>{when(p.at)}</strong> {p.by}: {p.build ? `restored ${p.build} → ${p.to}` : 'settings'} · {p.why}</li>)}
          </ul>
        </Section>
      )}
    </div>
  );
}

function Changes({ history }: { history: Change[] }) {
  if (!history.length) return <p className="axp-build-orchestrator__wd-muted">The list is still the seed: nobody has changed it.</p>;
  return (
    <ul className="axp-build-orchestrator__wd-rows">
      {history.map((c) => (
        <li key={c.rev} className="is-done">
          <strong>rev {c.rev} · {c.op}</strong> <Chip>{c.source ?? 'cli'}</Chip>
          <div>{c.why}</div>
          {[...(c.added ?? []).map((x) => `+ ${x.kind} ${x.match}`), ...(c.removed ?? []).map((x) => `− ${x.kind} ${x.match}`)].map((l) => <div key={l} className="axp-build-orchestrator__wd-muted">{l}</div>)}
          {c.said && <div className="axp-build-orchestrator__wd-muted">Said: {c.said}</div>}
          <div className="axp-build-orchestrator__wd-muted">{c.by} · {when(c.at)}</div>
        </li>
      ))}
    </ul>
  );
}

function SettingsTab({ s, busy, onSave }: { s: Settings; busy: string; onSave: (k: SettingKey, v: boolean | number) => void }) {
  return (
    <div className="axp-build-orchestrator__wd-fields">
      <Switch label={SETTING_TITLE.enabled} checked={s.enabled} disabled={!!busy} onChange={(v) => onSave('enabled', v)} />
      <Switch label={SETTING_TITLE.dryRun} checked={s.dryRun} disabled={!!busy} onChange={(v) => onSave('dryRun', v)} hint="Stays on until every launcher writes the list before it starts something." />
      <Switch label={SETTING_TITLE.notify} checked={s.notify} disabled={!!busy} onChange={(v) => onSave('notify', v)} />
      <NumberSetting k="intervalMin" value={s.intervalMin} min={5} max={20} busy={busy} onSave={onSave} />
      <NumberSetting k="graceSec" value={s.graceSec} min={0} max={3600} busy={busy} onSave={onSave} />
      <Switch label={SETTING_TITLE.serverWatch} checked={s.serverWatch} disabled={!!busy} onChange={(v) => onSave('serverWatch', v)} />
      <Switch label={SETTING_TITLE.cleanup} checked={s.cleanup} disabled={!!busy || !s.serverWatch} onChange={(v) => onSave('cleanup', v)} hint="Docker build cache, finished build folders older than 3 days, old backups; leftovers of builds not on the list when the load is high; the console when it stops answering." />
      <NumberSetting k="diskPct" value={s.diskPct} min={50} max={99} busy={busy} onSave={onSave} />
      <NumberSetting k="loadFactor" value={s.loadFactor} min={1} max={10} busy={busy} onSave={onSave} />
      {s.at && <p className="axp-build-orchestrator__wd-muted">Last changed {when(s.at)} by {s.by}: {s.why}</p>}
    </div>
  );
}

function NumberSetting({ k, value, min, max, busy, onSave }: { k: SettingKey; value: number; min: number; max: number; busy: string; onSave: (k: SettingKey, v: number) => void }) {
  const [v, setV] = useState(String(value));
  useEffect(() => setV(String(value)), [value]);
  const n = Number(v); const ok = Number.isInteger(n) && n >= min && n <= max;
  return (
    <div className="axp-build-orchestrator__wd-inline">
      <TextField label={SETTING_TITLE[k]} type="number" value={v} onChange={setV} hint={`${min} to ${max}.`} />
      <Button id={`expected-state-save-${k}`} disabled={!!busy || !ok || n === value} busy={busy === `set:${k}`} onClick={() => onSave(k, n)}>Save</Button>
    </div>
  );
}
