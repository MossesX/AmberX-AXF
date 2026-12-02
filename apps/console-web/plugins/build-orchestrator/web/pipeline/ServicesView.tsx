/**
 * The Pipeline screen's Services view: one card per service the pipeline is made of.
 *
 * Every card: what the service does, its state (running, on, off, failed, missing), its schedule, its last run and
 * how it ended, its next run, the tail of its log, and its switch: Turn on / Turn off / Run now. The switch is the
 * services action route (POST pipeline-service/<id>; the same as REST POST /api/pipeline/service/<id>, the MCP
 * command pipeline-service-act, `axf pipeline service <id> on|off|run` and voice). Turn off asks first.
 *
 * Two cards carry their settings:
 *   lander     the lander's settings form, the size cap first (the lander's own writer, deploy/lander/settings.mjs)
 *   check-in   the overnight check-in's settings (deploy/claude-loop/loop.mjs)
 *
 * Deep links: view:pipeline/tab:pipeline.view=services/panel:service.<id> is a card (pipeline.show:services:service.<id>
 * brings it into view); a lander setting is setting:lander.<key> on the lander card.
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Chip, Note, Section, SelectField, Switch, TextField, useControlTargets, useRuntime } from '@console/axf/react';
import { actOnService, ageText, clockText, loadCheckIn, loadLanderSettings, saveCheckIn, saveLanderSettings, type CheckInAnswer, type LanderForm, type LanderKey, type Service, type ServiceActionId, type Snapshot } from './api';
import { PIPELINE_VIEW } from './intent';

export const serviceAddress = (id: string) => `view:${PIPELINE_VIEW}/tab:pipeline.view=services/panel:service.${id}`;
export const serviceElementId = (id: string) => `axp-pipeline-service-${id.replace(/[^\w-]/g, '-')}`;
const STATE: Record<Service['state'], { word: string; tone?: 'accent' | 'success' | 'warning' | 'danger' }> = {
  running: { word: 'Running', tone: 'accent' }, on: { word: 'On', tone: 'success' }, off: { word: 'Off', tone: 'warning' },
  failed: { word: 'Failed', tone: 'danger' }, missing: { word: 'Not installed', tone: 'danger' }, unknown: { word: 'Unknown' },
};
const RESULT: Record<string, string> = { ok: 'worked', failed: 'failed', running: 'still running', unknown: 'result unknown' };
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function ServicesView({ s, live, focus, onActed }: { s: Snapshot; live: boolean; focus: string; onActed?: () => void }) {
  const services = s.services;
  useControlTargets((services ?? []).map((x) => ({
    address: serviceAddress(x.id), kind: 'panel' as const, label: `${x.label} (service)`, detail: `Pipeline services · ${STATE[x.state]?.word ?? x.state}`,
    keywords: ['pipeline', 'service', x.id, x.unit, x.state], element: () => document.getElementById(serviceElementId(x.id)),
    get: () => x.state, state: () => ({ id: x.id, state: x.state, enabled: x.enabled, lastRun: x.lastRun, nextRun: x.nextRun, live }),
    open: () => { document.getElementById(serviceElementId(x.id))?.scrollIntoView({ block: 'start' }); },
  })), (services ?? []).map((x) => `${x.id}:${x.state}`).join('|'));
  // "open it there": service.<id> brings that card into view
  useEffect(() => {
    const id = /^service\.(.+)$/.exec(focus)?.[1];
    if (id) document.getElementById(serviceElementId(id))?.scrollIntoView({ block: 'start' });
  }, [focus, services?.length]);
  if (!services) return <Note tone="warning">The services could not be read on this host. The VPS writes them with the pipeline status every minute.</Note>;
  return (
    <div className="axp-pipeline-services" role="list" aria-label="The pipeline's services">
      {services.map((x) => <ServiceCard key={x.id} x={x} live={live} focused={focus === `service.${x.id}`} onActed={onActed} />)}
    </div>
  );
}

function ServiceCard({ x, live, focused, onActed }: { x: Service; live: boolean; focused: boolean; onActed?: () => void }) {
  const rt = useRuntime();
  const [busy, setBusy] = useState<ServiceActionId | ''>('');
  const st = STATE[x.state] ?? STATE.unknown;
  const act = useCallback((action: ServiceActionId) => {
    setBusy(action);
    void actOnService(x.id, action).then(
      (r) => { rt.toast(r.say || `${x.label}: ${action}`, 'success', 'Pipeline'); onActed?.(); },
      (e: unknown) => rt.toast(errorText(e), 'warning', 'Pipeline'),
    ).finally(() => setBusy(''));
  }, [x.id, x.label, rt, onActed]);
  const off = x.state === 'off' || x.enabled === false;
  const can = x.state !== 'missing' && x.state !== 'unknown';
  const last = x.lastRun;
  const lastAge = last ? ageText(Math.max(0, (Date.now() - Date.parse(last.at)) / 1000)) : '';
  return (
    <article id={serviceElementId(x.id)} role="listitem" className={`axp-pipeline-service is-${x.state}${focused ? ' is-focused' : ''}`} data-service={x.id} aria-label={`${x.label}: ${st.word}`}>
      <header className="axp-pipeline-service__head">
        <div className="axp-pipeline-service__title">
          <h2>{x.label}</h2>
          <p className="fx-muted">{x.about || x.unit}</p>
        </div>
        <Chip tone={live ? st.tone : undefined}>{st.word}</Chip>
      </header>
      <dl className="axp-pipeline-service__facts">
        <dt>Last run</dt><dd>{last ? <>{clockText(last.at)}{lastAge && live ? ` (${lastAge} ago)` : ''} · <span className={last.result === 'failed' ? 'axp-pipeline-service__bad' : undefined}>{RESULT[last.result] ?? last.result}{last.result === 'failed' && last.exit != null ? ` (exit ${last.exit})` : ''}</span></> : 'never'}</dd>
        <dt>Next run</dt><dd>{x.nextRun ? clockText(x.nextRun) : off ? 'not while it is off' : 'not known'}</dd>
        <dt>Schedule</dt><dd>{x.schedule || 'not known'}</dd>
        <dt>Unit</dt><dd><code>{x.unit}</code></dd>
      </dl>
      {x.state === 'missing' && <Note tone="warning">It is not installed on the VPS. The next deploy installs it.</Note>}
      {can && (
        <div className="axp-pipeline-service__actions" role="group" aria-label={`${x.label}: switch`}>
          {off
            ? <Button id={`service-${x.id}-on`} size="sm" tone="primary" icon="play" busy={busy === 'on'} disabled={!!busy} onClick={() => act('on')}>Turn on</Button>
            : <Button id={`service-${x.id}-off`} size="sm" icon="pause" confirm={`Turn ${x.label} off? It stays off until it is turned on again.`} undoable busy={busy === 'off'} disabled={!!busy} onClick={() => act('off')}>Turn off</Button>}
          <Button id={`service-${x.id}-run`} size="sm" icon="zap" busy={busy === 'run'} disabled={!!busy} onClick={() => act('run')}>Run now</Button>
        </div>
      )}
      {x.id === 'lander' && <LanderSettingsForm />}
      {x.id === 'check-in' && <CheckInSettingsForm onSaved={onActed} />}
      {!['lander', 'check-in'].includes(x.id) && x.settings?.cli && <p className="fx-muted axp-pipeline-service__where">Settings: <code>{x.settings.cli}</code></p>}
      <Section title="Log tail">
        {x.log.lines.length ? <pre className="axp-pipeline-detail__log" tabIndex={0} aria-label={`The last lines of ${x.label}'s log`}>{x.log.lines.join('\n')}</pre> : <p className="fx-muted">No log lines can be read.</p>}
      </Section>
    </article>
  );
}

// ------------------------------------------------------------------ the lander's settings (the size cap first)

const shown = (v: unknown): string => (Array.isArray(v) ? v.join(' | ') : typeof v === 'boolean' ? (v ? 'on' : 'off') : v == null ? '' : String(v));
const rangeHint = (k: LanderKey) => `${k.help}${k.min !== undefined && k.max !== undefined ? ` ${k.min} to ${k.max}.` : ''}`;

function LanderSettingsForm() {
  const rt = useRuntime();
  const [form, setForm] = useState<LanderForm | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
  useEffect(() => { let off = false; void loadLanderSettings().then((f) => { if (!off) setForm(f); }, (e: unknown) => { if (!off) setError(errorText(e)); }); return () => { off = true; }; }, []);
  const save = useCallback((patch: Record<string, unknown>) => {
    setBusy(true); setError('');
    void saveLanderSettings(patch).then(
      (f) => { setForm(f); setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k]) => !(k in patch)))); rt.toast(`Lander: saved ${Object.keys(patch).join(', ')}. It reads them on its next tick.`, 'success', 'Pipeline'); },
      (e: unknown) => setError(errorText(e)),
    ).finally(() => setBusy(false));
  }, [rt]);
  if (!form) return error ? <Note tone="warning">The lander's settings could not be read: {error}</Note> : <p className="fx-muted">Reading the lander's settings…</p>;
  const changed = Object.entries(draft).filter(([k, v]) => v !== shown(form.settings[k]));
  const keys = all ? form.keys : form.keys.slice(0, 2);
  return (
    <Section title="Lander settings" aside={<Button size="sm" tone="quiet" aria-expanded={all} onClick={() => setAll((v) => !v)}>{all ? 'Show fewer' : `Show all ${form.keys.length}`}</Button>}>
      {error && <Note tone="danger">{error}</Note>}
      <div className="axp-pipeline-service__form">
        {keys.map((k) => {
          const value = form.settings[k.key];
          const id = `lander-setting-${k.key}`;
          if (k.type === 'bool') return <div key={k.key} id={id} data-setting={`lander.${k.key}`}><Switch label={k.label} hint={k.help} checked={value === true} disabled={busy} onChange={(v) => save({ [k.key]: v })} /></div>;
          if (k.type === 'choice') return <div key={k.key} id={id} data-setting={`lander.${k.key}`}><SelectField label={k.label} hint={k.help} value={shown(value)} options={(k.options ?? []).map((o) => ({ value: o, label: o }))} disabled={busy} onChange={(v) => save({ [k.key]: v })} /></div>;
          return (
            <div key={k.key} id={id} data-setting={`lander.${k.key}`}>
              <TextField label={k.label} type={k.type === 'int' || k.type === 'number' ? 'number' : 'text'} value={draft[k.key] ?? shown(value)} disabled={busy}
                hint={k.type === 'list' ? `${k.help} One line, names separated by " | ".` : rangeHint(k)} onChange={(v) => setDraft((d) => ({ ...d, [k.key]: v }))} />
            </div>
          );
        })}
      </div>
      {changed.length > 0 && (
        <div className="axp-pipeline-service__actions">
          <Button id="lander-settings-save" size="sm" tone="primary" icon="save" busy={busy} onClick={() => save(Object.fromEntries(changed))}>Save {changed.length === 1 ? '1 change' : `${changed.length} changes`}</Button>
          <Button id="lander-settings-revert" size="sm" tone="quiet" disabled={busy} onClick={() => { setDraft({}); setError(''); }}>Put back</Button>
        </div>
      )}
    </Section>
  );
}

// ------------------------------------------------------------------ the overnight check-in's settings

function CheckInSettingsForm({ onSaved }: { onSaved?: () => void }) {
  const rt = useRuntime();
  const [st, setSt] = useState<CheckInAnswer | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { let off = false; void loadCheckIn().then((r) => { if (!off) setSt(r); }, (e: unknown) => { if (!off) setError(errorText(e)); }); return () => { off = true; }; }, []);
  const save = useCallback((patch: Record<string, unknown>) => {
    setBusy(true); setError('');
    void saveCheckIn(patch).then(
      () => loadCheckIn().then((r) => { setSt(r); setDraft({}); rt.toast('Overnight check-in: saved.', 'success', 'Pipeline'); onSaved?.(); }),
      (e: unknown) => setError(errorText(e)),
    ).finally(() => setBusy(false));
  }, [rt, onSaved]);
  if (!st) return error ? <Note tone="warning">The check-in's settings could not be read: {error}</Note> : <p className="fx-muted">Reading the check-in's settings…</p>;
  const v = st.settings; const L = st.labels; const lim = st.limits;
  const num = (k: 'everyMin' | 'timeLimitMin') => (
    <TextField label={L[k] ?? k} type="number" value={draft[k] ?? String(v[k])} disabled={busy} hint={lim[k] ? `${lim[k]![0]} to ${lim[k]![1]}.` : undefined} onChange={(x) => setDraft((d) => ({ ...d, [k]: x }))} />
  );
  const changed = Object.entries(draft).filter(([k, x]) => x !== String(v[k as keyof typeof v] ?? ''));
  return (
    <Section title="Check-in settings">
      {error && <Note tone="danger">{error}</Note>}
      {st.session && <p className="fx-muted">A check-in is running now: <code>{st.session}</code></p>}
      <div className="axp-pipeline-service__form">
        <Switch label={L.checkinOn ?? 'Overnight check-in on'} hint="It checks the pipeline and repairs what it can. It never queues or starts a build." checked={v.checkinOn} disabled={busy} onChange={(on) => save({ checkinOn: on })} />
        {num('everyMin')}
        <SelectField label={L.claudeModel ?? 'Model'} value={v.claudeModel} options={st.models.map((m) => ({ value: m, label: m }))} disabled={busy} onChange={(m) => save({ claudeModel: m })} />
        <TextField label={L.claudeAccount ?? 'Claude account'} value={draft.claudeAccount ?? v.claudeAccount} disabled={busy} hint="Empty: the account with the most room." onChange={(x) => setDraft((d) => ({ ...d, claudeAccount: x }))} />
        {num('timeLimitMin')}
      </div>
      {changed.length > 0 && (
        <div className="axp-pipeline-service__actions">
          <Button id="check-in-settings-save" size="sm" tone="primary" icon="save" busy={busy} onClick={() => save(Object.fromEntries(changed.map(([k, x]) => [k, k === 'claudeAccount' ? x : Number(x)])))}>Save {changed.length === 1 ? '1 change' : `${changed.length} changes`}</Button>
          <Button id="check-in-settings-revert" size="sm" tone="quiet" disabled={busy} onClick={() => { setDraft({}); setError(''); }}>Put back</Button>
        </div>
      )}
    </Section>
  );
}
